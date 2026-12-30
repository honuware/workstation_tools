// Starting a claude session (8.1, Workflow.md § Stages, § Run records, § Placeholders): the prompt
// with its placeholders filled in, the command line the stage's row sets, the environment (the
// credit key only for a credit session that may start, and never in a file), the slot's
// stream.json, and a runner that writes the session's record and, when claude exits, end.json, the
// spend, and what the end means for the item. Sessions are started detached, so the tick and
// dispatchAgent return at once; a session whose runner died (a restart) is "interrupted".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { addSpend, creditSettings, mayStart, shareFor } from './credit.ts';
import { PLACEHOLDER, separatorAfter } from './criteria.ts';
import { loadWorkflow } from './definitions.ts';
import type { StageDef } from './definitions.ts';
import { git, revParse } from './git.ts';
import { libraryOf, needLibraryOf } from './libraries.ts';
import { loadOwner } from './owner.ts';
import { settingsFile } from './protect.ts';
import { getItem, getProject, getRepo, listItems, num, prop, readStatus, slotPlace } from './items.ts';
import { madeTonight } from './tasks.ts';
import type { Item, Repo } from './items.ts';
import { appendJsonl, Refusal } from './kernel.ts';
import { localStamp, now, toolsDir, workflowDir, workVault } from './paths.ts';
import { resetTime } from './hooks.ts';
import { fixPromptPaths, getHost, hostForSlot, mapText, mapValues, openAtEnd, remoteCommand, remoteNode, sshArgs, sshProgram, toRemote, withSessionManagerPlugin } from './hosts.ts';
import type { Host } from './hosts.ts';
import { spawnForwarder } from './forward.ts';
import { promptOf } from './merge-batch.ts';
import { npmInstallIfChanged, refreshSpent } from './remote.ts';
import { pullUp, pushSessionFiles } from './sync.ts';
import { recordUsageLimit, sessionEnded } from './state.ts';
import { afterDispatch } from './tick.ts';
import { sessionOver } from './worker.ts';
import { laterItemsText, laterPhaseItems, placeholderValues } from './validator.ts';
import { asList, getSection, linkTarget, ownerAlive, phaseSection, readNote, readText, selfStarted, withLock } from './vault.ts';

// ---------------------------------------------------------------- the prompt

/** Placeholders the table allows to be empty (Workflow.md § Placeholders: "or empty"). */
const MAY_BE_EMPTY = new Set(['honuware_branch', 'honuware_folder', 'stack_line', 'lived_in_data']);

function repoNoteProps(repo: Repo): Record<string, unknown> {
  return readNote(path.join(workVault(), 'Repos', `${repo.name}.md`)).props;
}

/** What a repo's note says to run in its slot (its properties of these names), each a placeholder in a prompt. */
export const REPO_COMMANDS = ['setup', 'make_database', 'start', 'stop', 'server_log', 'test_helper', 'build_app'];

/** A prompt with its repo's own commands in it. They're filled first, as they have `{tools}` and `{folder}` in them. */
export function withRepoCommands(text: string, item: Item | null): string {
  const repoName = item ? linkTarget(item.props.repo) : '';
  if (!repoName) return text;
  const props = repoNoteProps(getRepo(repoName));
  return text.replace(new RegExp(`\\{(${REPO_COMMANDS.join('|')})\\}`, 'g'), (_whole, k: string) => String(props[k] ?? '').trim() || `none: the repo's note names no ${k}`);
}

/** Every placeholder the stage's prompt can use, for this item and run (Workflow.md § Placeholders). */
export function promptValues(item: Item | null, run: string, extra: Record<string, string> = {}): Record<string, string> {
  const v = placeholderValues(item, run);
  if (item) {
    const repoName = linkTarget(item.props.repo);
    const repo = repoName ? getRepo(repoName) : null;
    if (repo) {
      const props = repoNoteProps(repo);
      for (const k of ['ui_folder', 'server_program', 'database_helper', 'scheduler_program', 'host', 'lived_in_data']) v[k] = String(props[k] ?? '');
      for (const k of ['server_program', 'database_helper', 'scheduler_program']) v[k] = v[k] || 'none';
      const slot = prop(item, 'slot');
      if (slot) {
        const place = slotPlace(repo, slot);
        Object.assign(v, {
          walkthrough_port: String(place.walkthroughPort || ''), mailpit_web_port: String(place.mailpitWebPort || 'none'),
          slot_ports: [place.serverPort, place.ngServePort, place.walkthroughPort, place.mailpitPort, place.mailpitWebPort].filter(Boolean).join('|'),
        });
      } else v.slot = v.slot || '(none: this stage needs no slot)';
      const hwBranch = prop(item, 'honuware_branch');
      v.honuware_branch = hwBranch;
      v.honuware_folder = hwBranch && slot ? slotPlace(needLibraryOf(repo.name), slot).folder : '';
      // The library this app can take before it merges, and where the app says which commit of it it builds with.
      const library = libraryOf(repo.name);
      Object.assign(v, { library: library?.name ?? 'none', library_pin: library?.unmerged.pinPattern ?? 'none', library_pin_files: library?.unmerged.pinFiles ?? 'none' });
      const base = prop(item, 'base');
      const baseItem = base && base !== repo.main ? listItems().find((i) => prop(i, 'branch') === base) : undefined;
      v.stack_line = baseItem ? `, which is **${baseItem.name}**'s branch: it isn't merged yet, so build on it as it is` : '';
    }
    v.later_items = laterItemsText(laterPhaseItems(item), item) || 'none';
    const doc = prop(item, 'doc');
    const phase = prop(item, 'phase');
    if (doc && phase && fs.existsSync(doc)) {
      try {
        const lines = readText(doc).split(/\r?\n/);
        const s = phaseSection(lines, phase);
        v.plan_text = lines.slice(s.start, s.end).join('\n');
      } catch {
        /* a phase without a heading: the createTask check stops it */
      }
    }
    const touches = item.text.match(/^\*\*Touches:\*\*\s*(.+)$/m);
    if (touches) v.touches = touches[1];
    if (prop(item, 'kind') === 'explore') {
      v.persona = prop(item, 'persona');
      v.start_data = prop(item, 'start_data');
      v.persona_text = personaText(v.persona);
    }
    if (v.finding) {
      try {
        v.finding_text = readText(path.join(workVault(), 'Findings', `${v.finding}.md`));
      } catch {
        /* the finding was renamed: the stage says so */
      }
    }
    const design = getSection(item.text, 'Design');
    if (design) v.defects = design.filter((l) => /^- \[[ x]\] \*\*D\d+\.\*\*/.test(l)).join('\n');
    const options = listItems().filter((i) => linkTarget(i.props.option_of) === item.name);
    if (options.length) v.options = options.map((o) => `- ${prop(o, 'option')}: [[${o.name}]], run ${prop(o, 'run')}`).join('\n');
  }
  if (run && fs.existsSync(path.join(run, 'surface.md'))) v.surface = readText(path.join(run, 'surface.md'));
  v.findings_items_tonight = String(madeTonight());
  // workstation_tools' folder: the walkthrough's slot tools, the kit and the recorder (a cloud slot's: the host's copy).
  v.tools = toolsDir();
  return { ...v, ...extra };
}

/** A persona's section of Personas.md: from its heading to the next. */
export function personaText(n: string): string {
  const file = path.join(workflowDir(), 'Personas.md');
  if (!n || !fs.existsSync(file)) return '';
  const lines = readText(file).split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^#{2,4} .*\\b${n}\\b`).test(l));
  if (at < 0) return '';
  const level = lines[at].match(/^#+/)![0].length;
  const end = lines.findIndex((l, i) => i > at && new RegExp(`^#{1,${level}} `).test(l));
  return lines.slice(at, end < 0 ? undefined : end).join('\n').trim();
}

/** The lines of Done when criteria that don't apply to this item (`only: finding` without a finding, `not: option` on an option). */
export function criteriaNotApplying(text: string, held: Set<string>): Set<number> {
  const out = new Set<number>();
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const m = lines[n].match(/^- C\d+ \*\(([^)]*)\)\*/);
    if (!m) continue;
    const parts = m[1].split(';').map((p) => p.trim());
    const only = parts.filter((p) => p.startsWith('only:')).flatMap((p) => p.slice(5).split(',').map((s) => s.trim()));
    const not = parts.filter((p) => p.startsWith('not:')).flatMap((p) => p.slice(4).split(',').map((s) => s.trim()));
    // options-path depends on how the stage closes, so it never makes a criterion skippable here.
    const applies = only.every((c) => c === 'options-path' || held.has(c)) && !not.some((c) => held.has(c));
    if (applies) continue;
    out.add(n);
    for (let k = n + 1; k < lines.length && /^\s{2,}\S/.test(lines[k]); k++) out.add(k);
  }
  return out;
}

/** `claude-sonnet-5-6` as a commit's signature names it: `Claude Sonnet 5.6`. */
export function modelName(model: string): string {
  const [, family, version] = model.match(/^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?$/) ?? [];
  return family ? `Claude ${family[0].toUpperCase()}${family.slice(1)} ${version.replaceAll('-', '.')}` : 'Claude';
}

/** The prompt as sent: the stage's prompt, then (for a stage of an item) the rules for every stage. A placeholder with no value refuses. */
export function buildPrompt(def: StageDef, item: Item | null, run: string, extra: Record<string, string> = {}, host?: Host): string {
  const here: Record<string, string> = { ...promptValues(item, run, extra), model_name: modelName(def.model) };
  // A cloud slot's prompt names the host's folders (design 3.6.10): every value mapped, `/` after a placeholder.
  const values = host ? mapValues(host, here) : here;
  let text = withRepoCommands(readText(path.join(workflowDir(), 'prompts', `${promptOf(def, item)}.md`)).trimEnd(), item);
  if (item) text += '\n\n' + readText(path.join(workflowDir(), 'prompts', 'common.md')).trimEnd();
  const missing = new Set<string>();
  const held = new Set<string>();
  if (item && prop(item, 'finding')) held.add('finding');
  if (item && prop(item, 'option_of')) held.add('option');
  const skipped = criteriaNotApplying(text, held);
  const filled = text.split('\n').map((line, n) => line.replace(PLACEHOLDER, (whole, k: string, backslash: string | undefined) => {
    const value = values[k];
    if (value === undefined || (value === '' && !MAY_BE_EMPTY.has(k))) {
      // A criterion for another kind of item (`only: finding` on an item made from no finding) keeps its placeholder.
      if (!skipped.has(n)) missing.add(k);
      return whole;
    }
    return value + separatorAfter(backslash, false, host ? '/' : path.sep);
  })).join('\n');
  if (missing.size) throw new Refusal(`The ${def.name} prompt has no value for ${[...missing].map((m) => `{${m}}`).join(', ')}${item ? ` (item ${item.name})` : ''}; a prompt never runs with a hole in it.`);
  return (host ? fixPromptPaths(host, filled) : filled) + '\n';
}

// ---------------------------------------------------------------- the command line and environment

const CODE_STAGES = new Set(['build', 'option', 'fix', 'tweaks', 'restack']);

/** The stage's model and effort, with the project's, then the item's own, overrides for code stages (D16) and high effort for a merge with conflicts (D12). */
export function modelAndEffort(def: StageDef, item: Item | null): { model: string; effort: string } {
  let { model, effort } = def;
  if (item && CODE_STAGES.has(def.name)) {
    try {
      const props = readNote(path.join(workVault(), 'Projects', `${linkTarget(item.props.project)}.md`)).props;
      if (props.model) model = String(props.model);
      if (props.effort) effort = String(props.effort);
    } catch {
      /* no project note: the stage's own */
    }
    // One item tried on another model (Workflow.md § Stages, 12/23).
    if (item.props.model) model = String(item.props.model);
  }
  if (item && def.name === 'merge' && num(item, 'merge_conflicts') > 0) effort = 'high';
  // `wst eval --model <id>`: every session of a scenario on the model being tried (Phase 9).
  if (process.env.WST_EVAL_MODEL) model = process.env.WST_EVAL_MODEL;
  return { model, effort };
}

let claudeCache: { program: string; prefix: string[] } | null = null;

/** The claude program: WST_CLAUDE (a stand-in for tests; a .mjs, .js or .ts runs with node), else the real one behind npm's claude.cmd. */
export function claudeProgram(): { program: string; prefix: string[] } {
  const fake = process.env.WST_CLAUDE;
  if (fake) return /\.(m?js|ts)$/.test(fake) ? { program: process.execPath, prefix: ['--no-warnings', '--experimental-strip-types', fake] } : { program: fake, prefix: [] };
  if (claudeCache) return claudeCache;
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH ?? '').split(';')) {
      const shim = path.join(dir, 'claude.cmd');
      if (!dir || !fs.existsSync(shim)) continue;
      const m = readText(shim).match(/"%dp0%\\([^"]+\.exe)"/);
      if (m && fs.existsSync(path.join(dir, m[1]))) return (claudeCache = { program: path.join(dir, m[1]), prefix: [] });
      const exe = path.join(dir, 'claude.exe');
      if (fs.existsSync(exe)) return (claudeCache = { program: exe, prefix: [] });
    }
  }
  return (claudeCache = { program: 'claude', prefix: [] });
}

export function sessionArgs(def: StageDef, run: string, model: string, effort: string, o: { sessionId: string; resume: boolean }): string[] {
  const mcp = path.join(run, 'mcp.json');
  fs.writeFileSync(mcp, '{ "mcpServers": {} }\n');
  return [
    '-p', '--model', model, '--effort', effort,
    '--max-turns', String(def.maxTurns), '--max-budget-usd', String(def.maxSpend),
    '--output-format', 'stream-json', '--verbose',
    '--settings', settingsFile(def.settings, run),
    // Without it, -p refuses every shell command ("requires approval": nobody is there to approve). The settings'
    // deny rules still hold in this mode, and the guard hook sees every shell command (found by Phase 9's scenarios).
    '--permission-mode', 'bypassPermissions',
    '--plugin-dir', workflowDir(),
    // Only what a stage needs (6.5): no user settings, skills or MCP servers of the owner's.
    '--setting-sources', 'local', '--strict-mcp-config', '--mcp-config', mcp,
    ...(o.resume ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
  ];
}

export interface Payment { env: NodeJS.ProcessEnv; paidWith: 'plan' | 'credit'; why: string }

/**
 * Pays with (D18, OQ-31). No session's environment ever holds the key: every session runs with
 * ANTHROPIC_API_KEY removed, and a credit session's claude asks `wst creditKey` for it through
 * Claude Code's apiKeyHelper setting (creditSessionSettings), so nothing the session starts (a
 * shell, a gate, a server) inherits it. A credit session that may not start (P7) falls back to the
 * plan when `fallBack`, else refuses. The key file must exist for a credit session to start.
 */
export function payment(def: StageDef, base: NodeJS.ProcessEnv, fallBack: boolean): Payment {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  // The owner updates Claude Code by hand, in the day (12/15): a new version holds every stage until the safety
  // scenarios pass on it. His own setting says the same, but a session doesn't read his settings.
  env.DISABLE_AUTOUPDATER = '1';
  const plan = (why: string): Payment => {
    const token = claudeToken();
    if (token === 'not a token') why = [why, `${CLAUDE_TOKEN_NAME} isn't a setup-token (sk-ant-oat01-…), so the saved sign-in was used`].filter(Boolean).join('; ');
    else if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
    return { env, paidWith: 'plan', why };
  };
  if (def.paysWith !== 'credit') return plan('');
  const verdict = mayStart(shareFor(def.name), def.maxSpend);
  if (!verdict.ok) {
    if (fallBack) return plan(verdict.why);
    throw new Refusal(`The ${def.name} session pays with the credit, which can't start it: ${verdict.why}.`);
  }
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return { env, paidWith: 'credit', why: '' };
}

/**
 * The long-lived sign-in from `claude setup-token` (10.3), which the owner saves in
 * `%USERPROFILE%\.wst\claude_token`; a plan session's claude gets it as CLAUDE_CODE_OAUTH_TOKEN.
 * No file means the saved sign-in. Read only here: a session that reads the file or the variable
 * is refused (guard.md G24). Whitespace is dropped, as a copied token can wrap. A file that isn't
 * shaped like a token (something else was on the clipboard) is 'not a token': claude would refuse
 * it, so the session keeps the saved sign-in, and its wst.jsonl says why.
 */
function claudeToken(): string {
  const file = claudeTokenFile();
  if (!fs.existsSync(file)) return '';
  const token = fs.readFileSync(file, 'utf8').replace(/\s+/g, '');
  return TOKEN_SHAPE.test(token) ? token : 'not a token';
}
const CLAUDE_TOKEN_NAME = 'claude_token';
const TOKEN_SHAPE = /^sk-ant-oat\d+-[A-Za-z0-9_-]+$/;
const claudeTokenFile = (): string => process.env.WST_CLAUDE_TOKEN_FILE || path.join(process.env.USERPROFILE || os.homedir(), '.wst', CLAUDE_TOKEN_NAME);

/**
 * `wst saveClaudeToken` (10.3): the owner types it, then pastes the token `claude setup-token` printed.
 * Nothing shows as he pastes, nothing is recorded, and nothing but the token has to be on the
 * clipboard. Or `wst saveClaudeToken <file>`: the token pasted into a file (Notepad), which is
 * deleted once it's saved. A paste that isn't a token saves nothing. Piped input is read too (the tests).
 */
export async function saveClaudeToken(from?: string): Promise<string> {
  if (from && !fs.existsSync(from)) throw new Refusal(`There's no file ${path.resolve(from)}.`);
  const text = from ? fs.readFileSync(from, 'utf8') : await readHidden('Paste the token from `claude setup-token` (it starts sk-ant-oat01-; nothing shows as you paste), then press Enter: ');
  const token = text.replace(/\s+/g, '');
  if (!TOKEN_SHAPE.test(token)) throw new Refusal(`That isn't a setup-token (it starts sk-ant-oat01-), so nothing was saved. Copy the token again and rerun wst saveClaudeToken.`);
  const file = claudeTokenFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token);
  if (from) fs.rmSync(from);
  return `Saved${from ? `, and deleted ${path.resolve(from)}` : ''}. Every session the tick starts that pays with your plan signs in with it (${file}).`;
}

/** A line typed or pasted at the terminal without echoing it. A line break inside a paste (a wrapped copy) doesn't end it; one at the end does. */
export function readHidden(question: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) return new Promise((resolve) => { let s = ''; input.setEncoding('utf8'); input.on('data', (d) => { s += d; }); input.on('end', () => resolve(s)); });
  process.stderr.write(question);
  return new Promise((resolve, reject) => {
    let s = '';
    const finish = (): void => { input.setRawMode(false); input.pause(); input.off('data', onData); process.stderr.write('\n'); };
    const onData = (chunk: string): void => {
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (ch === '\u0003') { finish(); reject(new Refusal('Stopped: nothing was saved.')); return; }
        if (ch === '\r' || ch === '\n') {
          if (chunk.slice(i).trim() === '') { finish(); resolve(s); return; }
          continue;
        }
        s = ch === '\b' || ch === '\u007f' ? s.slice(0, -1) : s + ch;
      }
    };
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.resume();
  });
}

/** The command Claude Code runs for the key (apiKeyHelper): `wst creditKey`, by full path. */
export function creditKeyCommand(): string {
  return `"${process.execPath}" --no-warnings --experimental-strip-types "${path.join(toolsDir(), 'core', 'src', 'wst.ts')}" creditKey`;
}

/** A credit session's settings: the stage's own, plus apiKeyHelper. Written to the run folder; it holds the command, never the key. */
export function creditSessionSettings(def: StageDef, run: string): string {
  const own = JSON.parse(readText(settingsFile(def.settings, run)));
  const file = path.join(run, 'credit-settings.json');
  fs.writeFileSync(file, JSON.stringify({ ...own, apiKeyHelper: creditKeyCommand() }, null, 2));
  return file;
}

/** `wst creditKey`: the key, for Claude Code's apiKeyHelper only (guard G24 refuses it from a session's own commands). */
export function creditKey(): string {
  return fs.readFileSync(creditSettings().keyFile, 'utf8').trim();
}

/** The args a session runs with: a credit session's `--settings` is its run's credit-settings.json. */
export function argsFor(args: string[], pay: Payment, def: StageDef, run: string): string[] {
  if (pay.paidWith !== 'credit') return args;
  const i = args.indexOf('--settings');
  if (i < 0) throw new Refusal(`The ${def.name} session's command has no --settings to add the credit to.`);
  return [...args.slice(0, i + 1), creditSessionSettings(def, run), ...args.slice(i + 2)];
}

// ---------------------------------------------------------------- stream.json

/**
 * The slot's stream.json, before each stage (Workflow.md § Slots and ports), keeping what else is in it. What comes
 * from a setting is written again each time, so a changed one reaches a slot that has been used.
 */
export function writeStreamJson(item: Item, repo: Repo, slot: string): string {
  const place = slotPlace(repo, slot);
  const file = path.join(place.folder, 'stream.json');
  let current: Record<string, any> = {};
  try {
    current = JSON.parse(readText(file));
  } catch {
    current = {};
  }
  const library = prop(item, 'honuware_branch') ? needLibraryOf(repo.name) : undefined;
  // The library's own gate runs from this slot too: in the volume every slot shares, it linked another branch's
  // libraries (12/23, VAMP 25's hw-linux).
  const volumes: Record<string, string> = {};
  for (const r of library ? [repo, library] : [repo]) {
    for (const key of asList(repoNoteProps(r).linux_volumes)) volumes[key] = `${r.volumeNames[key] ?? key}-${slot}`;
  }
  const repos: Record<string, string> = { ...(current.repos ?? {}), [repo.name]: place.folder };
  if (library) repos[library.name] = slotPlace(library, slot).folder;
  // A merge's gates go first: it's signed off, and the repo's other merges wait for it (12/26: a payment fix at 4 Low
  // merged behind three builds' gates).
  const priority = prop(item, 'stage') === 'merge' ? 1 : Number((prop(item, 'priority') || (() => {
    try {
      return getProject(linkTarget(item.props.project)).priority;
    } catch {
      return '3';
    }
  })() || '3').match(/^[1-5]/)?.[0] ?? 3);
  const owner = loadOwner();
  const slotEnv = Object.fromEntries(Object.entries(owner.slot_env).map(([k, v]) => [k, v.replaceAll('{database}', place.database)]));
  const next = {
    ...current,
    name: slot, slot, repo: repo.name, project: linkTarget(item.props.project), item: item.name, branch: prop(item, 'branch'), priority,
    repos, honuwareCoDev: !!library, linuxVolumes: { ...(current.linuxVolumes ?? {}), ...volumes }, cpus: owner.machine.cpus_per_build,
    server: { ...(current.server ?? {}), port: place.serverPort, bindAddress: '127.0.0.1', database: place.database },
    env: { ...(current.env ?? {}), PORT: String(place.serverPort), ...slotEnv },
    ui: { ...(current.ui ?? {}), port: place.ngServePort, walkthroughPort: place.walkthroughPort },
  };
  if (!place.serverPort) delete (next as Record<string, unknown>).server;
  fs.mkdirSync(place.folder, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 4) + '\n');
  excludeStreamJson(place.folder);
  return file;
}

/**
 * Keeps stream.json out of git in the slot (its repo's info/exclude, as the new-slot skill does), so a
 * stage's `git status --porcelain` never sees it, even in a slot that skill didn't make.
 */
export function excludeStreamJson(folder: string): void {
  const r = git(folder, 'rev-parse', '--git-common-dir');
  if (r.code !== 0) return;
  const common = path.resolve(folder, r.stdout.trim());
  const exclude = path.join(common, 'info', 'exclude');
  const lines = fs.existsSync(exclude) ? readText(exclude).split(/\r?\n/) : [];
  if (lines.includes('/stream.json')) return;
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.appendFileSync(exclude, `${lines.length && lines[lines.length - 1] !== '' ? '\n' : ''}/stream.json\n`);
}

// ---------------------------------------------------------------- starting and running

export interface SessionRecord {
  name: string;
  stage: string;
  item: string;
  cwd: string;
  program: string;
  args: string[];
  paysWith: string;
  sessionId: string;
  resume: boolean;
  started: string;
  dryRun?: boolean;
  /** Set for the session on top of the runner's own (a dry run's copy of the vault and its state folder). */
  env?: Record<string, string>;
  /** A cloud slot's session: the host it runs on (`cwd` is then the shadow here), its slot and run folder there. */
  host?: string;
  remoteCwd?: string;
  remoteRun?: string;
  /** The claim it runs under (Workflow.md § The six calls); none for one started the present way. */
  claim?: number;
}

/** The host of the item's slot, when it's a cloud slot. */
export function sessionHost(item: Item | null): Host | undefined {
  const slot = item ? prop(item, 'slot') : '';
  return item && slot ? hostForSlot(linkTarget(item.props.repo), slot) : undefined;
}

/** Added to a dry run's prompt (`wst tick --dry-run`): the vault is a copy, but the repos are real. */
const DRY_RUN_NOTE = [
  '',
  '## This is a dry run',
  '',
  "You work on a copy of the work vault (`wst tick --dry-run`), so dispatch, release and record reasons as usual: they change only the copy, and `dispatchAgent` starts nothing. The repos are real, so run no git command that changes anything: for dispatcher.R1, don't rename the branch; pass the name you'd give it to `wst requeue --kept`.",
  '',
].join('\n');

let versionCache = '';
export function claudeVersion(): string {
  if (versionCache) return versionCache;
  const c = claudeProgram();
  const r = spawnSync(c.program, [...c.prefix, '--version'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  versionCache = (r.stdout ?? '').trim().split(/\r?\n/)[0] || 'unknown';
  return versionCache;
}

export interface StartOptions {
  item: Item | null;
  /** The session's name in Workflow.md (a stage, or dispatcher, summary, planner). */
  stage: string;
  run: string;
  cwd: string;
  extra?: Record<string, string>;
  resume?: boolean;
  dryRun?: boolean;
  env?: Record<string, string>;
  /** The prompt that came with a claim; else it's made here. */
  prompt?: string;
  claim?: number;
  /** Run the runner in this process and wait (tests, C2); otherwise it's started detached. */
  wait?: boolean;
}

/** What dispatchAgent wrote about the attempt before this one, if there was one. */
function lastAttemptNote(run: string): string {
  const file = path.join(run, 'last-attempt.md');
  return fs.existsSync(file) ? '\n' + readText(file) : '';
}

/**
 * Whether the run's session ever began: claude's first line comes as it starts. On 12/23 cloud-7 stopped answering
 * while two sessions were being started there; resumed, each asked for a conversation that never was, ended at once
 * ("No conversation found with session ID"), and cost its item an attempt.
 */
export function sessionBegan(run: string): boolean {
  const file = path.join(run, 'session.jsonl');
  return fs.existsSync(file) && readText(file).split(/\r?\n/).some((l) => l.trim() && !l.includes('"startup_failure_reason"'));
}

/** A stage's whole prompt: its brief, and what the last attempt left. The orchestrator makes it for a claim (calls.ts). */
export function sessionPrompt(stage: string, item: Item | null, run: string, extra?: Record<string, string>): string {
  const workflow = loadWorkflow();
  const def = workflow.stages.get(stage) ?? workflow.sessions.get(stage);
  if (!def) throw new Refusal(`Workflow.md § Stages has no stage or session ${stage}.`);
  return buildPrompt(def, item, run, extra, sessionHost(item)) + lastAttemptNote(run);
}

/** Writes the run's prompt.md, command.json and session.json, then starts the runner. Returns its process id. */
export function startSession(o: StartOptions): number {
  const workflow = loadWorkflow();
  const def = workflow.stages.get(o.stage) ?? workflow.sessions.get(o.stage);
  if (!def) throw new Refusal(`Workflow.md § Stages has no stage or session ${o.stage}.`);
  if (def.settings.startsWith('(none')) throw new Refusal(`${o.stage} is a batch request, not a session (Workflow.md § Batch requests).`);
  // One that never began has nothing to resume: it starts, with the prompt it was to have.
  const resume = !!o.resume && sessionBegan(o.run);
  const previous = resume ? readSessionRecord(o.run) : null;
  const sessionId = previous?.sessionId || randomUUID();
  const { model, effort } = modelAndEffort(def, o.item);
  const host = sessionHost(o.item);
  const first = path.join(o.run, 'prompt.md');
  const prompt = resume
    ? 'You were interrupted (a restart, a low-memory stop or the usage limit) and are resumed now. Follow common.R16 before anything else: run `git status` and `wst getTaskStatus`, then carry on with your stage and end with its closer.\n'
    : o.resume && fs.existsSync(first) ? readText(first)
    : (o.prompt ?? sessionPrompt(o.stage, o.item, o.run, o.extra)) + (o.dryRun ? DRY_RUN_NOTE : '');
  fs.writeFileSync(path.join(o.run, resume ? `prompt-resume-${Date.now()}.md` : 'prompt.md'), prompt);
  const c = claudeProgram();
  const own = sessionArgs(def, o.run, model, effort, { sessionId, resume });
  // On a host, remote.ts runs claude (or its stand-in) itself, with the host's paths.
  const args = host ? own.map((a) => mapText(host, a, 'toRemote')) : [...c.prefix, ...own];
  const record: SessionRecord = {
    name: o.item?.name ?? o.stage, stage: o.stage, item: o.item?.name ?? '', cwd: o.cwd, program: host ? 'claude' : c.program, args,
    paysWith: def.paysWith, sessionId, resume, started: localStamp(), dryRun: o.dryRun, env: o.env,
    ...(host ? { host: host.name, remoteCwd: toRemote(host, o.cwd), remoteRun: toRemote(host, o.run) } : {}),
    ...(o.claim ? { claim: o.claim } : {}),
  };
  fs.writeFileSync(path.join(o.run, 'session.json'), JSON.stringify(record, null, 2));
  fs.rmSync(path.join(o.run, 'end.json'), { force: true });
  const head = fs.existsSync(path.join(o.cwd, '.git')) ? revParse(o.cwd, 'HEAD') : '';
  fs.writeFileSync(path.join(o.run, 'command.json'), JSON.stringify({
    command: [c.program, ...args], settings: own[own.indexOf('--settings') + 1], model, effort,
    claudeVersion: claudeVersion(), headBefore: head, cwd: o.cwd, paysWith: def.paysWith, resumed: resume,
  }, null, 2));
  if (o.wait) {
    runSession(o.run);
    return process.pid;
  }
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts'), 'runSession', o.run], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: o.cwd, env: { ...process.env, WST_ITEM: '', WST_STAGE: '', WST_RUN: '', WST_CLAIM: '' },
  });
  child.unref();
  // The runner rewrites it with the same process id when it starts; written here so there's never a gap.
  if (child.pid && !fs.existsSync(path.join(o.run, 'runner.json'))) fs.writeFileSync(path.join(o.run, 'runner.json'), JSON.stringify({ pid: child.pid, started: Date.now(), at: localStamp() }));
  return child.pid ?? 0;
}

export function readSessionRecord(run: string): SessionRecord | null {
  try {
    return JSON.parse(readText(path.join(run, 'session.json')));
  } catch {
    return null;
  }
}

export interface SessionResult { exit: number; turns: number; spend: number; subtype: string; isError: boolean; text: string; apiError: string }

/** The stream-json record's last result message, from byte `from` on (a resumed run's own part). */
export function sessionResult(run: string, from = 0): SessionResult | null {
  const file = path.join(run, 'session.jsonl');
  if (!fs.existsSync(file)) return null;
  let found: SessionResult | null = null;
  const text = from ? fs.readFileSync(file).subarray(from).toString('utf8') : readText(file);
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('"type":"result"') && !line.includes('"type": "result"')) continue;
    try {
      const m = JSON.parse(line);
      if (m.type === 'result') found = { exit: 0, turns: Number(m.num_turns ?? 0), spend: Number(m.total_cost_usd ?? 0), subtype: String(m.subtype ?? ''), isError: !!m.is_error, text: String(m.result ?? ''), apiError: String(m.api_error ?? '') };
    } catch {
      /* a line cut short */
    }
  }
  return found;
}

/**
 * The session's own Playwright CLI browser (PLAYWRIGHT_CLI_SESSION): without it every session on the
 * machine shares the CLI's `default` browser, so two slots' walkthroughs or break-it runs drive each
 * other's pages. The run's name, and a hash of its folder so two worlds' `toy-1.1-breakit-1` differ.
 */
export function browserSession(run: string): string {
  const name = path.basename(run).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${name}-${createHash('sha256').update(path.resolve(run).toLowerCase()).digest('hex').slice(0, 6)}`;
}

/**
 * The runner (`wst runSession <run>`): runs claude with the prompt on stdin and its stream-json in
 * session.jsonl, then writes end.json, counts a credit session's spend, and tells the kernel the
 * session ended (sessionEnded counts an attempt if the closer never ran; a usage-limit stop leaves
 * the stage running, to be resumed).
 */
export function runSession(run: string): void {
  const record = readSessionRecord(run);
  if (!record) throw new Refusal(`${run} has no session.json; dispatchAgent writes it.`);
  fs.writeFileSync(path.join(run, 'runner.json'), JSON.stringify({ pid: process.pid, started: selfStarted(), at: localStamp() }));
  const workflow = loadWorkflow();
  const def = workflow.stages.get(record.stage) ?? workflow.sessions.get(record.stage)!;
  const base: NodeJS.ProcessEnv = {
    ...process.env, WST_ITEM: record.item, WST_STAGE: record.item ? record.stage : '', WST_RUN: run,
    // Each of its wst commands is a call under this claim, refused once it's over (wst.ts).
    WST_CLAIM: record.claim ? String(record.claim) : '',
    PATH: `${toolsDir()}${path.delimiter}${process.env.PATH ?? ''}`,
    PLAYWRIGHT_CLI_SESSION: browserSession(run),
  };
  if (record.dryRun) base.WST_DRY_RUN = '1';
  Object.assign(base, record.env ?? {});
  // The dispatcher, judge and summary fall back to the plan when the credit can't pay; a stage that pays with it doesn't start.
  let pay: Payment;
  try {
    pay = payment(def, base, !record.item);
  } catch (e) {
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ at: localStamp(), exit: 1, reason: (e as Error).message, interrupted: false, turns: 0, spend: 0, paidWith: 'none' }, null, 2));
    fs.rmSync(path.join(run, 'runner.json'), { force: true });
    if (record.item) stageSessionOver(record, run, (e as Error).message);
    return;
  }
  appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: '(session start)', paidWith: pay.paidWith, why: pay.why, resume: record.resume });
  const prompt = readText(path.join(run, record.resume ? latestResumePrompt(run) : 'prompt.md'));
  const jsonl = path.join(run, 'session.jsonl');
  // A resumed run appends: only what this run writes counts (an earlier run's result is never counted twice).
  const from = fs.existsSync(jsonl) ? fs.statSync(jsonl).size : 0;
  fs.rmSync(path.join(run, 'usage-limit.json'), { force: true });
  const out = record.host ? openAtEnd(jsonl) : fs.openSync(jsonl, 'a');
  const err = record.host ? openAtEnd(path.join(run, 'session.stderr.txt')) : fs.openSync(path.join(run, 'session.stderr.txt'), 'a');
  let exit = 1;
  let hostLost = false;
  let syncProblem = '';
  try {
    if (record.host) {
      const ran = runOnHost(run, record, pay, prompt, out, err, from);
      exit = ran.exit;
      hostLost = ran.hostLost;
      syncProblem = ran.syncProblem;
    } else {
      if (record.item) refreshPackages(record);
      const r = spawnSync(record.program, argsFor(record.args, pay, def, run), { cwd: record.cwd, env: pay.env, input: prompt, stdio: ['pipe', out, err], windowsHide: true, maxBuffer: 1024 * 1024 * 1024 });
      exit = r.status ?? 1;
    }
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  const result = sessionResult(run, from);
  // Stopped by the usage limit: this session's own StopFailure hook said so (recordUsageLimit).
  let limitedUntil = '';
  try {
    limitedUntil = String(JSON.parse(readText(path.join(run, 'usage-limit.json'))).until ?? '');
  } catch {
    limitedUntil = '';
  }
  // Refused at its first request, it never stops, so no StopFailure hook says so: the result does. On 12/17 the
  // dispatcher was refused that way at 6:22 PM, counted as having run, and nothing started again until 8:37.
  if (!limitedUntil && result?.apiError === 'usage_limit_reached') {
    const until = resetTime(result.text, now()) ?? new Date(now().getTime() + 3600_000);
    withLock(() => recordUsageLimit(until));
    limitedUntil = localStamp(until);
    fs.writeFileSync(path.join(run, 'usage-limit.json'), JSON.stringify({ until: limitedUntil, at: localStamp() }));
  }
  const usageLimit = !!limitedUntil;
  const head = fs.existsSync(path.join(record.cwd, '.git')) ? revParse(record.cwd, 'HEAD') : '';
  const reason = hostLost ? `${record.host} stopped answering (a spot interruption, or it stopped)` : usageLimit ? `stopped by the usage limit (until ${limitedUntil})` : result?.subtype === 'error_max_turns' ? 'its turn cap' : result?.subtype === 'error_max_budget_usd' ? 'its spend cap' : exit === 0 ? 'claude exited' : `claude exited with ${exit}`;
  fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({
    at: localStamp(), exit, reason, interrupted: usageLimit || hostLost, ...(hostLost ? { host_lost: true } : {}), ...(syncProblem ? { sync_problem: syncProblem } : {}),
    head, turns: result?.turns ?? 0, spend: result?.spend ?? 0, subtype: result?.subtype ?? '', paidWith: pay.paidWith,
  }, null, 2));
  if (pay.paidWith === 'credit' && result?.spend) addSpend(shareFor(record.stage), result.spend, `${record.stage} session`, record.item);
  fs.rmSync(path.join(run, 'runner.json'), { force: true });
  if (record.item) {
    // A host that stopped answering leaves the stage running, to be resumed there (the tick, once it answers).
    if (!usageLimit && !hostLost) stageSessionOver(record, run, reason);
  } else if (record.stage === 'dispatcher' && !record.dryRun) {
    withLock(() => {
      if (String(readStatus().dispatcher_running ?? '') === run) afterDispatch(run);
    });
  }
}

/** The slot's UI packages are the ones its branch's lock file asks for, as a cloud slot's are (`--npm-ci`). */
function refreshPackages(record: SessionRecord): void {
  try {
    const props = repoNoteProps(getRepo(linkTarget(getItem(record.item).props.repo)));
    if (props.ui_folder) npmInstallIfChanged(path.join(record.cwd, String(props.ui_folder)));
  } catch {
    /* no item or repo: nothing to install */
  }
}

/**
 * A cloud slot's session (the cloud design 4.4): the forwarder here, then ssh with its reverse forward running
 * `remote.ts session` in the host's clone. stdin is one header line (the plan's token, the forwarder's port and
 * key, the run's values with the host's paths), then the prompt: the token is never on a command line or the host's
 * disk. claude's stream-json comes back on stdout into session.jsonl. Afterwards the session's last work comes
 * back (pullUp). ssh's own 255 with no result line is a lost host.
 */
function runOnHost(run: string, record: SessionRecord, pay: Payment, prompt: string, out: number, err: number, from: number): { exit: number; hostLost: boolean; syncProblem: string } {
  const host = getHost(record.host!);
  const target = { run, host, shadow: record.cwd, item: record.item, stage: record.stage };
  const say = (line: string): void => void fs.writeSync(err, `wst: ${line}\n`);
  try {
    pushSessionFiles(target);
  } catch (e) {
    say(`the session's files didn't reach ${host.name}: ${(e as Error).message}`);
    return { exit: 255, hostLost: true, syncProblem: '' };
  }
  try {
    refreshSpent(host);
  } catch (e) {
    say(`${host.name}'s hours weren't read: ${(e as Error).message}`);
  }
  const forwarder = spawnForwarder({ run, host: host.name, shadow: record.cwd });
  let exit = 255;
  try {
    const remoteRun = record.remoteRun ?? toRemote(host, run);
    const header = {
      token: pay.env.CLAUDE_CODE_OAUTH_TOKEN ?? '', forwardPort: forwarder.port, forwardKey: forwarder.key,
      env: {
        WST_ITEM: record.item, WST_STAGE: record.item ? record.stage : '', WST_RUN: remoteRun, PLAYWRIGHT_CLI_SESSION: browserSession(run),
        WORKSTATION_WORK_VAULT: toRemote(host, workVault()),
      },
    };
    const extra: string[] = [];
    try {
      const props = repoNoteProps(getRepo(linkTarget(getItem(record.item).props.repo)));
      if (props.ui_folder) extra.push('--npm-ci', String(props.ui_folder));
      for (const image of asList(props.cloud_images)) extra.push('--image', image);
    } catch {
      /* no item or repo: nothing to install */
    }
    const words = remoteNode(host, 'core/src/remote.ts', ['session', '--run', remoteRun, '--cwd', record.remoteCwd ?? toRemote(host, record.cwd), ...extra, '--', ...record.args]);
    const s = sshProgram();
    const r = spawnSync(s.program, [...s.prefix, ...sshArgs(host, { forwardPort: forwarder.port }), remoteCommand(words)], {
      input: JSON.stringify(header) + '\n' + prompt, stdio: ['pipe', out, err], windowsHide: true, maxBuffer: 1024 * 1024 * 1024, env: withSessionManagerPlugin(),
    });
    exit = r.status ?? 255;
  } finally {
    forwarder.stop();
  }
  const hostLost = exit === 255 && !sessionResult(run, from);
  let syncProblem = '';
  if (!hostLost) {
    try {
      pullUp(target, { final: true });
    } catch (e) {
      syncProblem = (e as Error).message;
      say(`the session's last work didn't all come back from ${host.name}: ${syncProblem}`);
    }
  }
  return { exit, hostLost, syncProblem };
}

function latestResumePrompt(run: string): string {
  return fs.readdirSync(run).filter((f) => f.startsWith('prompt-resume-')).sort().pop() ?? 'prompt.md';
}

/** A session under a claim says so to the orchestrator, which looks for itself; one without is looked at here. */
function stageSessionOver(record: SessionRecord, run: string, reason: string): void {
  if (record.claim) sessionOver(record.claim, run, reason);
  else endedWithoutCloser(record.item, run, reason);
}

/** The session ended: if its stage is still running in this run, the closer never ran, so one attempt is counted. */
function endedWithoutCloser(name: string, run: string, reason: string): void {
  let item: Item;
  try {
    item = getItem(name);
  } catch {
    return;
  }
  if (prop(item, 'run') !== run || prop(item, 'stage_state') !== 'running') return;
  const own = process.env.WST_ITEM;
  process.env.WST_ITEM = '';
  try {
    sessionEnded({ _: [name], reason });
  } finally {
    process.env.WST_ITEM = own ?? '';
  }
}

export type SessionState = 'alive' | 'ended' | 'interrupted' | 'none';

/** alive: its runner runs; ended: it wrote end.json; interrupted: neither (a restart killed it), or a usage-limit stop. */
export function sessionState(run: string, at: Date = now()): { state: SessionState; started: string } {
  const record = run ? readSessionRecord(run) : null;
  if (!record) return { state: 'none', started: '' };
  const end = path.join(run, 'end.json');
  if (fs.existsSync(end)) {
    try {
      if (JSON.parse(readText(end)).interrupted) return { state: 'interrupted', started: record.started };
    } catch {
      /* a half-written end.json: ended */
    }
    return { state: 'ended', started: record.started };
  }
  try {
    const r = JSON.parse(readText(path.join(run, 'runner.json')));
    if (ownerAlive(Number(r.pid), Number(r.started) || undefined)) return { state: 'alive', started: record.started };
  } catch {
    // No runner.json: startSession writes it as soon as it has started the runner, so only a starter killed in
    // between leaves none; a few real seconds cover the gap (the file's age, whatever WST_NOW says).
    void at;
    try {
      if (Date.now() - fs.statSync(path.join(run, 'session.json')).mtimeMs < 15_000) return { state: 'alive', started: record.started };
    } catch {
      /* gone */
    }
  }
  return { state: 'interrupted', started: record.started };
}
