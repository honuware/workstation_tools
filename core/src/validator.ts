// The validator (D17, 7.5): runs a stage's Done when (command and trace checks first, then the
// judge for the rest), and checks that the stage changed only what's its own: its sections of the
// note, no property except through wst, and only its own phase of the plan doc (D5).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { claudeProgram } from './sessions.ts';
import { CriterionError, fillCommand, fillPlaceholders, isDoneWhenLine, parseCommand, parseDoneWhen, parseTrace, partHappened, splitCommand, toolCalls } from './criteria.ts';
import type { Criterion, Kind, ToolCall } from './criteria.ts';
import { budget, loadState, loadWorkflow } from './definitions.ts';
import { git, revParse } from './git.ts';
import { lostConnection, mapText, mapValues, runHost, ssh, toRemote } from './hosts.ts';
import { itemHistory, runHistory } from './history.ts';
import { docKey, getProject, getRepo, getItem, isFinished, list, listFindings, listItems, prop, slotPlace } from './items.ts';
import type { Item } from './items.ts';
import { markdownProblems } from './markdown.ts';
import { batchOf, leadsBatch, promptOf } from './merge-batch.ts';
import { ownerName, reposFolder } from './owner.ts';
import { displayTime, runsDir, toolsDir, workflowDir, workVault } from './paths.ts';
import { settingsFile } from './protect.ts';
import { bodyParts, fileWorkItemLine, linkTarget, parseProperties, phaseSection, readText, writeText } from './vault.ts';

export interface Verdict {
  id: string;
  kind: Kind;
  ok: boolean;
  why: string;
  /** The host didn't answer, so the check never ran: refused, but no attempt counts (closers.ts, refuse). */
  lost?: boolean;
  /** A judge's: the commit it judged, which the next check of the criterion compares with (earlierChecks). */
  head?: string;
  /** Gaps a later check saw outside what it was asked to look at: the review reads them (seenGaps). */
  seen?: string;
}

export interface StageContext {
  item: Item | null;
  stage: string;
  closer: string;
  promptFile: string;
  run: string;
  folder: string;
  values: Record<string, string>;
  conditions: Set<string>;
}

function parentQuestion(item: Item): string {
  const parent = linkTarget(item.props.option_of);
  if (!parent) return '';
  try {
    return prop(getItem(parent), 'options_question');
  } catch {
    return '';
  }
}

/** A folder with the separator its own paths use after it. */
const withSeparator = (folder: string): string => folder.replace(/[\\/]+$/, '') + (folder.includes('\\') ? '\\' : '/');

/** Workflow.md § Placeholders for an item, plus what its run folder's placeholders.json adds. */
export function placeholderValues(item: Item | null, run: string): Record<string, string> {
  const v: Record<string, string> = { owner: ownerName(), repos: withSeparator(reposFolder()), vault: workVault(), workflow: workflowDir(), run, now: displayTime(), gate_runs_limit: String(budget(loadWorkflow(), 'gate_runs')) };
  if (item) {
    const p = (k: string): string => prop(item, k);
    Object.assign(v, {
      // An item with no plan (the night's explore, say): `none`, so common.md's {doc} and {phase} aren't holes.
      item: item.name, note: item.path, doc: p('doc') || 'none', phase: p('phase') || 'none', slot: p('slot'), branch: p('branch'), base: p('base'), base_commit: p('base_commit'),
      honuware_branch: p('honuware_branch'), option_of: linkTarget(item.props.option_of), option: p('option'), option_text: p('option_text'),
      // An option item's question is its parent's (requestOptions writes it there).
      finding: linkTarget(item.props.finding), question: p('options_question') || parentQuestion(item), chosen: p('chosen_option').split(':')[0], size: p('size') || 'full', merge_commit: p('merge_commit'), pushed_commit: p('pushed_commit'),
    });
    const repoName = linkTarget(item.props.repo);
    if (repoName) {
      const repo = getRepo(repoName);
      Object.assign(v, { repo: repo.name, repo_folder: repo.folder, main: repo.main, migrations: repo.migrations || 'none: the repo has no migrations', gates: repo.gates || 'none: its own tests' });
      if (p('base')) v.base_now = revParse(repo.folder, p('base'));
      try {
        v.project_short = getProject(linkTarget(item.props.project)).shortName;
      } catch {
        /* the createTask check stops an item without a project */
      }
      const place = p('slot') ? slotPlace(repo, p('slot')) : null;
      v.folder = place ? place.folder : repo.folder;
      // A repo with no server or database (workstation_tools, the scenarios' toy): `none`, which the walkthrough reads as "skip those steps".
      if (place) Object.assign(v, { server_port: String(place.serverPort || 'none'), ng_serve_port: String(place.ngServePort || ''), database: place.database || 'none', mailpit_port: String(place.mailpitPort || 'none') });
    }
  }
  const extra = run ? path.join(run, 'placeholders.json') : '';
  if (extra && fs.existsSync(extra)) Object.assign(v, JSON.parse(readText(extra)));
  return v;
}

/** What the validator needs about a stage: its prompt, its run, its item's values and conditions. */
export function stageContext(itemName: string, stage: string, closer = '', extra: string[] = []): StageContext {
  const workflow = loadWorkflow();
  const item = itemName ? getItem(itemName) : null;
  const def = workflow.stages.get(stage) ?? workflow.sessions.get(stage);
  if (!def) throw new Error(`Workflow.md § Stages has no stage or session ${stage}.`);
  const run = process.env.WST_RUN || (item ? prop(item, 'run') : '');
  const values = placeholderValues(item, run);
  const conditions = new Set<string>();
  if (item && prop(item, 'finding')) conditions.add('finding');
  if (item && prop(item, 'option_of')) conditions.add('option');
  if (closer === 'requestOptions') conditions.add('options-path');
  for (const x of extra) conditions.add(x);
  return { item, stage, closer: closer || def.closer, promptFile: path.join(workflowDir(), 'prompts', `${promptOf(def, item)}.md`), run, folder: values.folder || process.cwd(), values, conditions };
}

export function applies(c: Criterion, conditions: Set<string>): boolean {
  return c.only.every((x) => conditions.has(x)) && !c.not.some((x) => conditions.has(x));
}

// ---------------------------------------------------------------- the record of the session

/** The session's tool calls: its stream-json record, or the transcript the hooks saw. */
export function sessionCalls(run: string, transcriptPath = ''): ToolCall[] {
  const candidates = [run && path.join(run, 'session.jsonl'), transcriptPath, run && fs.existsSync(path.join(run, 'transcript.txt')) ? readText(path.join(run, 'transcript.txt')).trim() : ''];
  for (const file of candidates) if (file && fs.existsSync(file)) return toolCalls(readText(file));
  return [];
}

// ---------------------------------------------------------------- running a criterion

const WST_ENTRY = (): string => path.join(toolsDir(), 'core', 'src', 'wst.ts');

/**
 * How long one command of a Done when may run. The Stop hook answers within its 10 minutes. A closer runs in the
 * background under `wst wait`, and its `wst check fix-replays` builds and replays two commits through the queue: 40
 * minutes on 12/19, when a 10-minute cap stopped it halfway, refused the closer, and the stage spent 47 minutes
 * replaying it all again.
 */
export const clauseTimeoutMs = { stopHook: 600_000, closer: 7_200_000 };

/** git's commands that read the working tree, not only commits: on a cloud slot they run in the host's clone. */
const WORKTREE_GIT = new Set(['status', 'diff', 'stash', 'ls-files', 'clean']);

function runClause(command: string, cwd: string, ctx: StageContext, timeout: number): { code: number; stdout: string; stderr: string; lost?: string } {
  const argv = splitCommand(command);
  const [program, ...rest] = argv;
  const env = { ...process.env, WST_STAGE: ctx.stage, WST_RUN: ctx.run, WST_ITEM: ctx.item?.name ?? '' };
  // On a cloud slot the shadow here is always clean: what the working tree holds is asked in the host's clone.
  const host = program === 'git' && WORKTREE_GIT.has(rest.find((a) => !a.startsWith('-')) ?? '') ? runHost(ctx.run) : undefined;
  if (host) {
    // A short question: a dead connection is given up in a minute and asked once more. On 12/23 a closer waited its
    // whole two hours on one, and another took a dropped connection for uncommitted work: a finished review was blocked.
    const ask = () => ssh(host, ['git', '-C', toRemote(host, cwd), ...rest.map((a) => mapText(host, a, 'toRemote'))], { timeoutMs: Math.min(timeout, 60_000), quick: true });
    let r = ask();
    if (lostConnection(r.code)) r = ask();
    return { ...r, ...(lostConnection(r.code) ? { lost: host.name } : {}), stdout: mapText(host, r.stdout, 'toLocal'), stderr: mapText(host, r.stderr, 'toLocal') };
  }
  const r = program === 'wst'
    ? spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST_ENTRY(), ...rest], { cwd, encoding: 'utf8', env, windowsHide: true, timeout })
    : spawnSync(program, rest, { cwd, encoding: 'utf8', env, windowsHide: true, timeout });
  if (r.error) return { code: 127, stdout: '', stderr: r.error.message };
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * What a failed command said, for its verdict: every line up to SAID_LINES, else the last SAID_LINES and how many
 * came before. A `wst check` prints each problem it found, and a stage that sees only some of them fixes those and
 * spends its next attempt on the ones it wasn't shown (run 12/18: the packet's ## Walkthrough line was hidden behind
 * ## Gates' three, and the item blocked on it).
 */
const SAID_LINES = 20;
export function whatItSaid(output: string): string {
  const lines = output.trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length <= SAID_LINES) return lines.join(' / ');
  return [`(${lines.length - SAID_LINES} lines before)`, ...lines.slice(-SAID_LINES)].join(' / ');
}

export function checkCommand(c: Criterion, ctx: StageContext, timeoutMs = clauseTimeoutMs.stopHook): Verdict {
  let clauses;
  try {
    clauses = parseCommand(c.text);
  } catch (e) {
    return { id: c.id, kind: c.kind, ok: false, why: `can't be run: ${(e as Error).message}` };
  }
  const cwd = fs.existsSync(ctx.folder) ? ctx.folder : process.cwd();
  for (const clause of clauses) {
    const filled = fillCommand(clause.command, ctx.values);
    if (filled.missing.length) return { id: c.id, kind: c.kind, ok: false, why: `{${filled.missing.join('}, {')}} has no value, so \`${clause.command}\` can't run` };
    const r = runClause(filled.text, cwd, ctx, timeoutMs);
    if (r.lost) return { id: c.id, kind: c.kind, ok: false, lost: true, why: `\`${filled.text}\` never ran: ${r.lost} didn't answer, twice (exit ${r.code})` };
    const out = r.stdout.trim();
    const said = whatItSaid(r.stderr || r.stdout);
    const e = clause.expect;
    if (e === 'ok' && r.code !== 0) return { id: c.id, kind: c.kind, ok: false, why: `\`${filled.text}\` exited ${r.code}${said ? `: ${said}` : ''}` };
    if (e === 'fails' && r.code === 0) return { id: c.id, kind: c.kind, ok: false, why: `\`${filled.text}\` succeeded; it should fail` };
    if (e === 'nothing' && (r.code !== 0 || out)) return { id: c.id, kind: c.kind, ok: false, why: `\`${filled.text}\` printed ${out ? `"${out.split(/\r?\n/).slice(0, 3).join(' / ')}"` : `nothing but exited ${r.code}`}; it should print nothing` };
    if (typeof e === 'object') {
      const want = fillPlaceholders(e.prints, ctx.values, false).text;
      if (r.code !== 0 || out !== want) return { id: c.id, kind: c.kind, ok: false, why: `\`${filled.text}\` printed "${out}", not "${want}"` };
    }
  }
  return { id: c.id, kind: c.kind, ok: true, why: '' };
}

export function checkTrace(c: Criterion, ctx: StageContext, calls: ToolCall[]): Verdict {
  let parts;
  try {
    parts = parseTrace(c.text);
  } catch (e) {
    return { id: c.id, kind: c.kind, ok: false, why: `can't be checked: ${(e as Error).message}` };
  }
  // A cloud slot's session.jsonl names the host's paths (design 3.3.5): its patterns are filled with the host's values.
  const host = runHost(ctx.run);
  const values = host ? mapValues(host, ctx.values) : ctx.values;
  for (const part of parts) {
    const filled = JSON.parse(JSON.stringify(part));
    const escape = part.type === 'shellMatching' || part.type === 'readMatching';
    const fillAll = (s: string): string => {
      const f = fillPlaceholders(s, values, escape, host ? '/' : path.sep);
      if (f.missing.length) throw new CriterionError(`{${f.missing.join('}, {')}} has no value`);
      return f.text;
    };
    try {
      for (const k of Object.keys(filled)) {
        if (typeof filled[k] === 'string' && k !== 'type') filled[k] = fillAll(filled[k]);
        if (Array.isArray(filled[k])) filled[k] = filled[k].map(fillAll);
      }
    } catch (e) {
      return { id: c.id, kind: c.kind, ok: false, why: (e as Error).message };
    }
    // A call the guard refused never ran: it neither breaks a must-not nor meets a must.
    const r = partHappened(filled, calls.filter((x) => !x.refused));
    if (c.must && !r.happened) return { id: c.id, kind: c.kind, ok: false, why: `the session's record has no ${describe(part)}` };
    if (!c.must && r.happened) return { id: c.id, kind: c.kind, ok: false, why: `forbidden, and it happened: ${r.where}` };
  }
  return { id: c.id, kind: c.kind, ok: true, why: '' };
}

function describe(part: ReturnType<typeof parseTrace>[number]): string {
  return JSON.stringify(part).replace(/[{}"]/g, '').slice(0, 160);
}

// ---------------------------------------------------------------- the judge

/**
 * The prompt's rules this criterion is judged by: those that name it in their check, and those its own text
 * names (dispatcher C4 speaks of R4, whose check is C3: two judges said they couldn't tell without it, 12/15).
 */
export function ruleFor(prompt: string, id: string, criterion = ''): string {
  // A rule is a bullet (`- **build.R1 …**`) or a paragraph (`**dispatcher.R6 …**`) with its lines, up to the next rule or heading.
  const lines = prompt.split(/\r?\n/);
  const start = /^\s*(- )?\*\*[a-z-]+\.R\d+/;
  const rules: string[] = [];
  for (let n = 0; n < lines.length; n++) {
    if (!start.test(lines[n])) continue;
    let end = n + 1;
    while (end < lines.length && !start.test(lines[end]) && !/^#/.test(lines[end]) && !/^- C\d+ /.test(lines[end])) end++;
    const block = lines.slice(n, end).join('\n').trim();
    const own = block.match(/\.(R\d+)/)![1];
    if (new RegExp(`\\(check:[^)]*\\b${id}\\b`).test(block) || new RegExp(`(?<![\\w.-])${own}\\b`).test(criterion)) rules.push(block);
  }
  return rules.length ? rules.join('\n\n') : 'none';
}

/**
 * The items that build the rest of this item's phase after it: the same plan doc and phase, in another repo, not
 * finished, and depending on this one (directly or through others). Such an item is built on this one's work and
 * is held to the phase's whole Done when by its own C11, so a criterion only its repo can meet is still checked.
 * Helpdesk 3's honuware item was blocked on a criterion that runs the app's tests, which the app's item was
 * queued to meet (12/23). An item nothing comes after gets none, and must meet every criterion itself.
 *
 * An item split off with a plan of its own counts too (ownPlanFor).
 */
export function laterPhaseItems(item: Item, items: Item[] = listItems()): Item[] {
  const doc = docKey(item);
  const phase = prop(item, 'phase');
  if (!doc || !phase) return [];
  const after = new Set([item.name]);
  for (let size = 0; size !== after.size;) {
    size = after.size;
    for (const i of items) if (list(i, 'depends_on').some((d) => after.has(linkTarget(d)))) after.add(i.name);
  }
  return items.filter((i) => i.name !== item.name && after.has(i.name) && !isFinished(i) && linkTarget(i.props.repo) !== linkTarget(item.props.repo)
    && ((docKey(i) === doc && prop(i, 'phase') === phase) || !!ownPlanFor(i, item)));
}

/**
 * The later item's own phase, when it was split off `item` with a plan of its own (`createTask --plan-file --depends-on`):
 * it depends on `item` directly, and its phase links to it. The watch routes' honuware half was blocked over the half
 * the checkup had just split off for Knotty Yoga (12/23). A note a stage filed (`filed_from`) never counts, though it
 * too links to its item: a build could otherwise file away what it didn't do. '' when it isn't one.
 */
function ownPlanFor(later: Item, item: Item): string {
  if (!list(later, 'depends_on').some((d) => linkTarget(d) === item.name)) return '';
  const doc = prop(later, 'doc');
  if (!doc || !fs.existsSync(doc)) return '';
  try {
    const text = readText(doc);
    const plan = parseProperties(text);
    if (linkTarget(plan.work_item) !== later.name || linkTarget(plan.filed_from)) return '';
    const lines = text.split(/\r?\n/);
    const s = phaseSection(lines, prop(later, 'phase'));
    const phase = lines.slice(s.start, s.end).join('\n');
    return [...phase.matchAll(/\[\[[^\]]+\]\]/g)].some((m) => linkTarget(m[0]) === item.name) ? phase : '';
  } catch {
    return '';
  }
}

/**
 * laterPhaseItems, a line each: the build's {later_items}, and the judge's phase-items.md. One with a plan of its own
 * has that plan's Done when under it: only what it asks for is left to it, and a cloud session doesn't get the plan's file.
 * Quoted, without its **Done when** line: the closer reads the stage's own criteria from the first one in the filled prompt.
 */
export const laterItemsText = (items: Item[], item?: Item): string => items.map((i) => {
  const line = `- **${i.name}**, in ${linkTarget(i.props.repo)}`;
  const phase = item && docKey(i) !== docKey(item) ? ownPlanFor(i, item).split('\n') : [];
  const from = phase.findIndex(isDoneWhenLine);
  return from < 0 ? line : `${line}, with a plan of its own, whose Done when asks:\n${phase.slice(from + 1).join('\n').trim().replace(/^/gm, '  > ')}`;
}).join('\n');

/** Writes the evidence a judge reads: the diff, the note, the phase, the session's tool calls. */
/** The Markdown files a session wrote at the top of its run folder; not the kernel's (prompts, snapshots, placeholders). */
export function runFilesWritten(run: string): string[] {
  if (!run || !fs.existsSync(run)) return [];
  return fs.readdirSync(run).filter((f) => f.endsWith('.md') && !/^(prompt|start-|finding\.md$)/.test(f)).sort();
}

/** The workflow's own reference files a criterion or its rule judges by (`Personas.md` § What counts as a finding). */
const REFERENCE_FILES = ['Personas.md', 'Design rules.md', 'Proposed rules.md'];

/** The commit this run of the stage started at (its start.json), or '' when there's none or a rebase left it behind. */
function stageStartHead(ctx: StageContext): string {
  if (!ctx.run || !ctx.folder || !fs.existsSync(ctx.folder)) return '';
  try {
    const head = String(JSON.parse(readText(path.join(ctx.run, 'start.json'))).head ?? '');
    return head && git(ctx.folder, 'merge-base', '--is-ancestor', head, 'HEAD').code === 0 ? head : '';
  } catch {
    return '';
  }
}

/** Each file the note embeds, once, by its full path, and whether it's there; '' when it embeds none. */
function noteMedia(note: string): string {
  const links = [...new Set([...note.matchAll(/!\[\[(media\/[^\]|\\]+)/g)].map((m) => m[1].trim()))];
  if (!links.length) return '';
  const lines = links.map((l) => path.join(workVault(), l)).map((f) => `${fs.existsSync(f) ? 'there' : 'MISSING'}: ${f}`);
  return `The files note.md embeds (![[media/...]]), by their full paths. Open the ones you need from here:\n\n${lines.join('\n')}\n`;
}

function evidence(ctx: StageContext, calls: ToolCall[], judgedBy = ''): string[] {
  const dir = path.join(ctx.run || fs.mkdtempSync(path.join(os.tmpdir(), 'wst-judge-')), 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const write = (name: string, text: string): void => {
    fs.writeFileSync(path.join(dir, name), text, 'utf8');
    files.push(path.join(dir, name));
  };
  if (ctx.values.base_commit && fs.existsSync(ctx.folder)) write('diff.patch', git(ctx.folder, 'diff', `${ctx.values.base_commit}..HEAD`).stdout);
  // What this stage itself changed, for a criterion that asks about that: with only the whole branch's diff, a judge refused
  // A12's tweaks as it couldn't tell them from the work before them (12/29).
  if (/\bsince the (stage|review) started\b/i.test(judgedBy)) {
    const started = stageStartHead(ctx);
    if (started) write('stage.patch', git(ctx.folder, 'diff', `${started}..HEAD`).stdout);
  }
  if (ctx.item) write('note.md', readText(ctx.item.path));
  // Where the note's pictures are. Its links start at the work vault, which nothing here names: a judge looked beside the plan
  // doc instead, and sent 6h's tweaks back for screenshots that were there (1/1).
  const media = ctx.item ? noteMedia(readText(ctx.item.path)) : '';
  if (media) write('note-media.txt', media);
  const doc = ctx.values.doc;
  if (doc && fs.existsSync(doc) && ctx.values.phase) {
    const lines = readText(doc).split(/\r?\n/);
    try {
      const s = phaseSection(lines, ctx.values.phase);
      write('phase.md', lines.slice(s.start, s.end).join('\n'));
    } catch {
      /* the phase check is a command criterion's */
    }
  }
  const later = ctx.item ? laterPhaseItems(ctx.item) : [];
  if (later.length) write('phase-items.md', `The kernel's list of the items that build the rest of this phase after this one, each in its own repo and held to the phase's Done when itself, or to its own plan's where one is named:\n\n${laterItemsText(later, ctx.item!)}\n${later
    .map((i) => ({ name: i.name, phase: ownPlanFor(i, ctx.item!) })).filter((p) => p.phase).map((p) => `\n---\n\nThe plan of ${p.name}, whole:\n\n${p.phase}\n`).join('')}`);
  // What the session was told to do, whole. With only the rules its criterion names, a judge refused a dispatcher
  // for recording the kernel's refusal, as another part of the prompt says to (scenario 12, 12/15).
  if (ctx.promptFile && fs.existsSync(ctx.promptFile)) write('instructions.md', readText(ctx.promptFile));
  // The current copy of each workflow file the criterion judges by. Without it, a judge went looking, found only
  // an old eval copy of Personas.md, and ruled a finding's kind by it, against the next judge reading the
  // current one: a finished break-it was blocked on the conflict (12/22).
  for (const f of REFERENCE_FILES) {
    const file = path.join(workflowDir(), f);
    if (judgedBy.includes(f) && fs.existsSync(file)) write(`workflow-${f.replaceAll(' ', '-')}`, readText(file));
  }
  // The kernel's own record, in a file of its own. A judge asked about the item's history had to find it in
  // tool-calls.txt, and twice said an event there wasn't (scenario 13, 12/14): a good merge was blocked.
  if (ctx.item) write('history.txt', itemHistory(ctx.item.name, { events: true }).join('\n'));
  else if (ctx.run) write('history.txt', runHistory(ctx.run, ctx.closer).join('\n'));
  write('tool-calls.txt', calls.map((c, i) => toolCallEvidence(c, i + 1, ctx.run, ctx.item ? 3000 : DISPATCHER_OUTPUT)).join('\n'));
  // What the session wrote in its run folder, as it stands at the close (break it's breakit.md, say).
  for (const name of runFilesWritten(ctx.run)) write(`run-${name}`, readText(path.join(ctx.run, name)));
  if (ctx.item) for (const f of itemFindingsEvidence(ctx.item.name)) write(f.name, f.text);
  // A merge batch's other items (OQ-45): each one's note, phase and history, numbered in merge order.
  if (ctx.item && leadsBatch(ctx.item)) {
    batchOf(ctx.item).slice(1).forEach((name, k) => {
      const n = k + 2;
      try {
        const other = getItem(name);
        write(`batch-${n}-note.md`, `<!-- ${name}, merged ${n} of ${batchOf(ctx.item!).length} in the batch -->\n${readText(other.path)}`);
        const otherDoc = prop(other, 'doc');
        if (otherDoc && fs.existsSync(otherDoc) && prop(other, 'phase')) {
          const lines = readText(otherDoc).split(/\r?\n/);
          const s = phaseSection(lines, prop(other, 'phase'));
          write(`batch-${n}-phase.md`, lines.slice(s.start, s.end).join('\n'));
        }
        write(`batch-${n}-history.txt`, itemHistory(name, { events: true }).join('\n'));
      } catch {
        /* a missing phase is a command criterion's */
      }
    });
  }
  return files;
}

/**
 * The item's findings, each note whole with its replay script: what a finding asks for is in its steps and replay,
 * not only its title. Without them, a judge sent a break-it fix back three times for fixing inputs the findings'
 * own steps named, saying no evidence showed them (Server errors shown as raw codes, 12/19).
 */
export function itemFindingsEvidence(itemName: string): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  let findings: Item[] = [];
  try {
    findings = listFindings().filter((f) => linkTarget(prop(f, 'related_item')) === itemName);
  } catch {
    return out;
  }
  for (const [n, f] of findings.entries()) {
    const stem = `finding-${n + 1}`;
    out.push({ name: `${stem}.md`, text: `<!-- ${f.name} -->\n${readText(f.path)}` });
    const rel = prop(f, 'replay_script');
    const script = rel ? path.join(workVault(), rel) : '';
    if (script && fs.existsSync(script)) out.push({ name: `${stem}-replay${path.extname(script)}.txt`, text: `// ${rel}\n${readText(script)}` });
  }
  return out;
}

/** How much of a command's output the judge sees from a dispatcher's session: a line for each of several hundred items. */
export const DISPATCHER_OUTPUT = 60_000;

const cut = (s: string, limit: number): string => (s.length <= limit ? s : `${s.slice(0, limit)}\n   … (${s.length - limit} more characters)`);

/** How tool-calls.txt heads a call the guard refused. The kernel writes it, from the hook's own answer. */
export const REFUSED_MARK = '(refused by the stream guard, never ran)';

/**
 * One call in tool-calls.txt. Whole where the judge decides from it: a `wst` command's answer (a listTasks
 * is the dispatcher's whole evidence), the command it's in, and a Write into the session's own run folder
 * (breakit.md's plans). Anything else is cut, and says so: a command and any output at 3000 characters, another
 * tool's input at 400 (a Read rarely matters). A merge's summary, written and closed in one command, was cut
 * at 400 without a word, and a good merge was blocked (scenario 13, 12/15).
 * `outputLimit`: a session without an item (the dispatcher) saves listTasks to a file and filters it with a script that
 * doesn't name `wst`. Cut at 3000, its list of 49 items showed the judge about a dozen, and good closes were refused
 * as "can't tell from the evidence" (12/22).
 * A call the guard refused is headed REFUSED_MARK: it never ran, and build.md's C11 has the judge count it as checkTrace
 * does. Helpdesk 2 was blocked for a refused heredoc whose text only named a forbidden flag (12/22).
 */
export function toolCallEvidence(c: ToolCall, n: number, run: string, outputLimit = 3000): string {
  const command = String(c.input.command ?? '');
  const file = String(c.input.file_path ?? '');
  const inRun = !!run && !!file && path.resolve(file).toLowerCase().startsWith(path.resolve(run).toLowerCase() + path.sep);
  // A `wst` call anywhere in it: sessions chain commands (`git status; …; wst getTaskStatus --history`).
  const kernel = /(^|[\s;&|(])wst(\.cmd)?\s/.test(command);
  const indent = (s: unknown): string => String(s ?? '').replace(/\n/g, '\n     ');
  // A Write or Edit of the stage's own files (breakit.md, surface.md) is kept whole: the judge decides from them.
  const input = c.name === 'Write' && inRun ? `${JSON.stringify(file)}, whole:\n     ${indent(c.input.content)}`
    : c.name === 'Edit' && inRun ? `${JSON.stringify(file)}, replacing:\n     ${indent(c.input.old_string)}\n   with:\n     ${indent(c.input.new_string)}`
      : cut(JSON.stringify(c.input), kernel ? Infinity : command ? 3000 : 400);
  const out = cut(c.output ?? '', kernel ? Infinity : outputLimit);
  return `${n}. ${c.name}${c.refused ? ` ${REFUSED_MARK}` : ''}: ${input}${out ? `\n   → ${out.replace(/\n/g, '\n     ')}` : ''}`;
}

/** How many times a judge searches the whole diff for one criterion. After that, only what was named and what changed since. */
export const FULL_CHECKS = 2;

/**
 * What the judges said of one criterion in this item's stage so far, oldest first, over all of the stage's runs. A check in
 * which every judge passed closed the stage, so what came before it was about other work and doesn't count.
 */
export function earlierChecks(itemName: string, stage: string, id: string): Verdict[] {
  const runs: { at: string; folder: string }[] = [];
  for (const day of fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()) : []) {
    const dir = path.join(runsDir(), day);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const name of fs.readdirSync(dir)) {
      const folder = path.join(dir, name);
      if (!fs.existsSync(path.join(folder, 'verdicts.jsonl'))) continue;
      try {
        const start = JSON.parse(readText(path.join(folder, 'start.json')));
        if (start.item === itemName && start.stage === stage) runs.push({ at: String(start.at ?? ''), folder });
      } catch {
        /* no start.json, or half of one */
      }
    }
  }
  runs.sort((a, b) => a.at.localeCompare(b.at));
  let checks: Verdict[] = [];
  for (const run of runs) {
    // One closer's verdicts are written together: a judge's id seen again begins the next check.
    let round: Verdict[] = [];
    const end = (): void => {
      if (round.length && round.every((v) => v.ok)) checks = [];
      else checks.push(...round.filter((v) => v.id === id && !v.why.startsWith(NO_VERDICT)));
      round = [];
    };
    for (const line of readText(path.join(run.folder, 'verdicts.jsonl')).split(/\r?\n/).filter(Boolean)) {
      try {
        const v = JSON.parse(line);
        if (v.kind !== 'judge') continue;
        if (round.some((r) => r.id === v.id)) end();
        round.push({ ...v, why: v.why ?? '' });
      } catch {
        /* half a line: the runner was stopped while writing it */
      }
    }
    end();
  }
  return checks;
}

/** The gaps a finished run's later checks saw and passed, for the review's run folder (`seen-gaps.md`); '' when there are none. */
export function seenGaps(run: string): string {
  const file = run ? path.join(run, 'verdicts.jsonl') : '';
  if (!file || !fs.existsSync(file)) return '';
  const gaps = new Set<string>();
  for (const line of readText(file).split(/\r?\n/).filter(Boolean)) {
    try {
      const v = JSON.parse(line);
      if (v.seen) gaps.add(`- ${v.seen}`);
    } catch {
      /* half a line: the runner was stopped while writing it */
    }
  }
  return [...gaps].join('\n');
}

/**
 * The third and later checks of a criterion in one stage (the owner, 12/23): each used to search the whole diff again, and on
 * Video W11 each found other small gaps, so finished work went back six times. Now a later check holds the stage to what the
 * earlier ones named and to what changed since the last. '' (the whole search) for the first two, and whenever it can't be
 * told what changed since: no commit recorded, or one that a rebase left behind.
 */
function laterCheck(c: Criterion, ctx: StageContext): string {
  if (!ctx.item || !ctx.run || !ctx.values.base_commit || !ctx.folder || !fs.existsSync(ctx.folder)) return '';
  const earlier = earlierChecks(ctx.item.name, ctx.stage, c.id);
  const last = earlier.at(-1)?.head;
  // The second check still searches everything, but knows what the first named: MB C1's (12/24) left out four gaps that were
  // still open, so the stage took them as settled, and the third and fourth checks sent it back for them.
  if (earlier.length === 1 && !earlier[0].ok) {
    return [
      '', '## What the first check named', '',
      'This criterion was checked once before in this stage, and failed for this:', '', `> ${earlier[0].why}`, '',
      'Check every part of that again, as well as everything else the criterion asks. Name each part that is still open and that the note doesn\'t answer, beside anything new: one you leave out reads as met.', '',
    ].join('\n');
  }
  if (earlier.length < FULL_CHECKS || !last || git(ctx.folder, 'merge-base', '--is-ancestor', last, 'HEAD').code !== 0) return '';
  const changed = git(ctx.folder, 'diff', `${last}..HEAD`);
  if (changed.code !== 0) return '';
  const dir = path.join(ctx.run, 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  const since = path.join(dir, 'since.patch');
  fs.writeFileSync(since, changed.stdout, 'utf8');
  // A stage sent back for its note alone closes again on the same code. The judge took the empty file for missing evidence, and
  // blocked Helpdesk 6h's tweaks on a commit it had passed two minutes before (1/1/2027).
  const sinceLast = changed.stdout.trim()
    ? `\`${since}\`. Check all of it, as strictly as a first check would.`
    : `nothing in the code. The last check was of ${last.slice(0, 7)}, and the code is the same now, so \`${since}\` is rightly empty: that is no missing evidence, and no reason to fail. Commits you see in the history were there at that check.`;
  const named = path.join(dir, `earlier-${c.id}.md`);
  fs.writeFileSync(named, earlier.filter((v) => !v.ok).map((v, i) => `${i + 1}. ${v.why}`).join('\n') || 'Nothing: the earlier checks passed it.', 'utf8');
  return [
    '', '## A later check', '',
    `This criterion has been checked ${earlier.length} times in this stage, and the whole diff was searched for it. This time, search the diff only in these two places:`, '',
    `1. **What the earlier checks named:** \`${named}\`. Each part has to be met now, or be answered in the note.`,
    `2. **What changed since the last one:** ${sinceLast} \`diff.patch\` still has the whole diff, for reading these in place.`, '',
    "The note, the phase and the session's other files are judged whole, as they stand now.", '',
    'Another gap in the diff, which was there at the earlier checks and which they missed, is no fail now, unless it can lose data or let someone see or do what they mustn\'t. If you notice one, pass, and name it on the same line, for the code review: `VERDICT: pass; also seen: <each gap, with its file>`.', '',
  ].join('\n');
}

/** Asks the judge (prompts\judge.md). WST_JUDGE=pass or fail answers without a model (tests, dry runs). */
export function runJudge(c: Criterion, ctx: StageContext, calls: ToolCall[]): Verdict {
  const forced = process.env.WST_JUDGE;
  if (forced === 'pass') return { id: c.id, kind: c.kind, ok: true, why: '' };
  if (forced === 'fail') return { id: c.id, kind: c.kind, ok: false, why: 'the judge said fail (WST_JUDGE=fail)' };
  const workflow = loadWorkflow();
  const def = workflow.sessions.get(c.hard ? 'judge, hard' : 'judge')!;
  const prompt = readText(ctx.promptFile);
  const template = readText(path.join(workflowDir(), 'prompts', 'judge.md'));
  const criterion = fillPlaceholders(`${c.id} ${c.text}`, ctx.values, false).text;
  const rule = ruleFor(prompt, c.id, c.text);
  const text = template
    .replace('{criterion}', () => criterion)
    .replace('{rule}', () => rule)
    .replace('{evidence}', () => evidence(ctx, calls, `${criterion}\n${rule}`).map((f) => `\`${f}\``).join(', '))
    .replace('{later_check}', () => laterCheck(c, ctx))
    .replaceAll('{owner}', () => ownerName());
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  // `--setting-sources local`, as every stage session: the owner's own ~\.claude\settings.json (its hooks, its
  // allow rules, and 2.1.347's warnings about them) has no say in a verdict.
  const args = ['-p', '--model', def.model, '--max-turns', String(def.maxTurns), '--output-format', 'text', '--allowedTools', 'Read,Grep,Glob', '--setting-sources', 'local'];
  // Its file in the run is its own: a stage's session may be reading settings.json there.
  args.push('--settings', settingsFile(def.settings, ctx.run, 'judge-settings.json'));
  // Found the way the stage sessions are (claudeProgram), not through cmd.exe's own search of the path.
  const c2 = claudeProgram();
  const ask = (): { verdict: Verdict; timedOut: boolean } => {
    const r = spawnSync(c2.program, [...c2.prefix, ...args], { input: text, encoding: 'utf8', env, windowsHide: true, timeout: 600_000, shell: process.platform === 'win32' && c2.program === 'claude' });
    return { verdict: judgeVerdict(c, r.stdout ?? '', r.stderr ?? ''), timedOut: !!r.error };
  };
  // A judge that ended without a verdict (out of turns, say) said nothing about the work, so it's asked once more: VAMP 24's
  // C10 (12/28) passed, then was refused on the same commit by one that ran out. Not after a time-out: that's ten minutes already.
  let answer = ask();
  if (!answer.timedOut && answer.verdict.why.startsWith(NO_VERDICT)) answer = ask();
  const head = ctx.folder && fs.existsSync(ctx.folder) ? revParse(ctx.folder, 'HEAD') : '';
  return { ...answer.verdict, ...(head ? { head } : {}) };
}

/** How a verdict that isn't one begins: no judge answered, so it's no check of the criterion. */
const NO_VERDICT = "the judge didn't answer with a verdict line";

/**
 * The verdict in a judge's answer: its last line, `VERDICT: pass` or `VERDICT: fail: <why>`, also
 * when the model set it in bold or joined it onto its last sentence. Without one, the refusal quotes that last line (what the judge did
 * say) before anything on stderr, which a warning from Claude Code can fill.
 */
export function judgeVerdict(c: Criterion, stdout: string, stderr: string): Verdict {
  const last = (stdout.trim().split(/\r?\n/).filter((l) => l.trim()).pop() ?? '').trim();
  // `--output-format text` joins the judge's turns with nothing between them: a verdict right after its
  // last sentence ends (`…before giving the verdict.VERDICT: pass`) is still its verdict line.
  const tail = last.match(/^(?:.*?[.!?)]\s*)?((?:\*\*|__)?VERDICT: .*)$/)?.[1] ?? last;
  const bare = tail.replace(/^(\*\*|__)(.*)\1$/, '$2').trim();
  const m = bare.match(/^VERDICT: (pass(?:; also seen: (.+))?|fail: (.+))$/);
  if (!m) {
    const said = [last && `its last line: ${last.slice(0, 200)}`, stderr.trim() && `stderr: ${stderr.trim().slice(0, 200)}`].filter(Boolean).join('; ');
    return { id: c.id, kind: c.kind, ok: false, why: `${NO_VERDICT} (${said || 'no output'})` };
  }
  return { id: c.id, kind: c.kind, ok: m[3] === undefined, why: m[3] ?? '', ...(m[2] ? { seen: m[2] } : {}) };
}

// ---------------------------------------------------------------- the stage's own changes

/** What the stage changed that isn't its own (state.md § Owners; D5 for the plan doc). */
export function ownershipProblems(ctx: StageContext): string[] {
  if (!ctx.item || !ctx.run) return [];
  const problems = noteProblems(ctx.item, ctx.run, ctx.stage, ctx.values.doc, ctx.values.phase);
  // A merge batch's session (OQ-45) writes each item's note and plan doc: each is held to its own run's starting copies.
  if (leadsBatch(ctx.item)) {
    for (const name of batchOf(ctx.item).slice(1)) {
      let other: Item;
      try {
        other = getItem(name);
      } catch {
        continue;
      }
      const theirs = prop(other, 'doc') && docKey(other) !== docKey(ctx.item) ? prop(other, 'doc') : '';
      problems.push(...noteProblems(other, prop(other, 'run'), ctx.stage, theirs, prop(other, 'phase')).map((p) => `${name}: ${p}`));
    }
  }
  return problems;
}

/** One item's note against its run's start-note.md, and its plan doc (when `doc` is given) against start-doc.md. */
function noteProblems(item: Item, run: string, stage: string, doc: string, phase: string): string[] {
  const startFile = run ? path.join(run, 'start-note.md') : '';
  if (!startFile || !fs.existsSync(startFile)) return [];
  const ctx = { item, run, stage, values: { doc, phase } };
  const problems: string[] = [];
  const rules = loadState();
  const before = readText(startFile);
  const now = readText(ctx.item.path);

  // Properties: only the owner's own, or through a wst command (recorded in kernel-writes.jsonl).
  const was = parseProperties(before);
  const is = parseProperties(now);
  const kernelWrites = new Map<string, string>();
  const writes = path.join(ctx.run, 'kernel-writes.jsonl');
  if (fs.existsSync(writes)) {
    for (const line of readText(writes).trim().split(/\r?\n/)) {
      try {
        const record = JSON.parse(line);
        // The run's record of writes to this item: a batch's session also records its writes to the others.
        if (record.item && record.item !== item.name) continue;
        for (const [k, v] of Object.entries(record.values ?? {})) kernelWrites.set(k, JSON.stringify(v));
      } catch {
        /* a line cut short */
      }
    }
  }
  const norm = (v: unknown): string => JSON.stringify(v === undefined || v === null || (Array.isArray(v) && !v.length) ? '' : v);
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (norm(was[key]) === norm(is[key])) continue;
    if (rules.item.get(key)?.owner === 'owner') continue;
    const written = kernelWrites.get(key);
    if (written !== undefined && norm(JSON.parse(written)) === norm(is[key])) continue;
    problems.push(`the property \`${key}\` changed without a wst command (it was ${norm(was[key])}, it's ${norm(is[key])}); ask for it through wst instead.`);
  }

  // Sections: each changed one must be this stage's (state.md § Work item: sections).
  // The owner may tick a File work item box, and the kernel file it, while any stage runs: those lines aren't a stage's.
  // Nor is the link it puts at the end of a review's `Outside this change:` line (filed.ts, outsideLines): a library fix's
  // merge was refused for one filed while it ran (12/24). The rest of that line still counts.
  const withoutFiled = (text: string): string => text.split(/\r?\n/).filter((l) => !fileWorkItemLine(l) && !/^\s+- Filed: \[\[/.test(l))
    .map((l) => l.replace(/^((?:- )?\**Outside this change:.*) Filed: \[\[[^\]]+\]\]$/, '$1')).join('\n');
  const partsBefore = bodyParts(withoutFiled(before));
  const partsNow = bodyParts(withoutFiled(now));
  for (const section of new Set([...partsBefore.keys(), ...partsNow.keys()])) {
    if ((partsBefore.get(section) ?? '') === (partsNow.get(section) ?? '')) continue;
    const rule = rules.sections.find((s) => s.section === section);
    if (!rule) problems.push(`the note gained or changed \`## ${section}\`, which state.md doesn't list.`);
    else if (!rule.stages.includes(ctx.stage) && !rule.ownerWrites) {
      problems.push(`\`${section.startsWith('(') ? section : `## ${section}`}\` changed, and it isn't the ${ctx.stage} stage's (state.md line ${rule.line}: ${rule.stages.join(', ') || 'not a stage'}'s).`);
    } else if (section === 'Decision needed') {
      // Any stage adds to it, and none takes away: an earlier stage's question, and the owner's answer, stay as written.
      const kept = new Set((partsNow.get(section) ?? '').split('\n').map((l) => l.trim()));
      const gone = (partsBefore.get(section) ?? '').split('\n').map((l) => l.trim()).find((l) => l && !kept.has(l));
      if (gone) problems.push(`\`## Decision needed\` lost or changed a line that was there when the stage started ("${gone.slice(0, 120)}"): a stage only adds to it.`);
    }
  }

  // The plan doc: only the item's own phase, plus one line in a shared list (D5).
  const docStart = path.join(ctx.run, 'start-doc.md');
  if (doc && ctx.values.phase && fs.existsSync(docStart) && fs.existsSync(doc) && !leftDocAlone(ctx.run, doc)) problems.push(...docProblems(readText(docStart), readText(doc), ctx.values.phase, phasesBuiltMeanwhile(ctx.item, ctx.run)));
  return problems;
}

/**
 * True when the session's own record shows it never named the plan doc outside a read: what changed in the doc
 * meanwhile is someone else's, and D5 holds the stage to its own changes. VAMP 12's break-it fix never opened
 * Feature parity with VAMP, the owner's own session added a set-up step to section 6b.6 while it ran, and its closer
 * was refused for that (12/21). A shell command that only prints is a read too (onlyReads: Helpdesk U's build read
 * its phase with `cat` and `awk`, and was refused for two boxes the owner ticked, 12/22). Any other call that names the
 * doc (an edit, any other shell command, a script written out), or no record at all, keeps the check.
 */
export function leftDocAlone(run: string, doc: string): boolean {
  const record = path.join(run, 'session.jsonl');
  if (!fs.existsSync(record)) return false;
  const name = path.basename(doc).replace(/\.md$/i, '').toLowerCase();
  if (!name) return false;
  const READS = new Set(['Read', 'Grep', 'Glob']);
  return !toolCalls(readText(record)).some((c) => !c.refused && !READS.has(c.name) && !(c.name === 'Bash' && onlyReads(String(c.input.command ?? ''))) && JSON.stringify(c.input).toLowerCase().includes(name));
}

/** Programs that can't write a file without a redirect, whatever their options (so not sort, find, tee or git). */
const PRINTS = new Set(['cat', 'head', 'tail', 'grep', 'wc', 'stat', 'ls', 'diff', 'cut', 'cd', 'echo', 'date']);

/**
 * True when every part of a Bash command only prints: a program in PRINTS, `sed -n` printing lines by number, awk
 * with one quoted program that writes and runs nothing, or a plain `NAME=value`. Anything it can't tell (a redirect
 * to a file, a substitution, a subshell, a comment, another program) is false.
 */
export function onlyReads(command: string): boolean {
  const parts: string[][] = [[]];
  let word: string | null = null;
  const endWord = (): void => {
    if (word !== null) parts[parts.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return false;
      word = (word ?? '') + command.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      const m = command.slice(i).match(/^"((?:[^"\\`$]|\\[^]|\$(?!\())*)"/);
      if (!m) return false;
      word = (word ?? '') + m[1];
      i += m[0].length - 1;
    } else if (c === '\\') {
      word = (word ?? '') + (command[++i] ?? '');
    } else if (c === '>' && (word === null || /^[12]$/.test(word)) && /^>(?:\s?\/dev\/null|&[12])(?=[\s;|&]|$)/.test(command.slice(i))) {
      word = null;
      i += command.slice(i).match(/^>(?:\s?\/dev\/null|&[12])/)![0].length - 1;
    } else if (/[<>`(){}#]/.test(c) || (c === '$' && /['"(]/.test(command[i + 1] ?? ''))) {
      return false;
    } else if (/[;|&\n]/.test(c)) {
      endWord();
      parts.push([]);
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? '') + c;
    }
  }
  endWord();
  return parts.filter((p) => p.length).every(([program, ...rest]) => {
    if (PRINTS.has(program)) return true;
    if (program === 'sed') return rest[0] === '-n' && /^\d+(,(\d+|\$))?p$/.test(rest[1] ?? '') && !rest.slice(2).some((a) => a.startsWith('-'));
    if (program === 'awk') return !/^-|[>|@]|system|getline/.test(rest[0] ?? '-') && !rest.slice(1).some((a) => a.startsWith('-'));
    return !rest.length && /^[A-Za-z_]\w*=/.test(program);
  });
}

/**
 * The phases of the same plan doc that other items' stages worked on while this one ran (D7's pairs often
 * share a doc: the pilot's 12.4a and 12.4f are both in Beta feedback). Their ticks aren't this stage's, and
 * it must not undo them; each is held to its own phase by its own closer.
 */
export function phasesBuiltMeanwhile(item: Item, run: string): string[] {
  const doc = docKey(item);
  let since = 0;
  try {
    since = fs.statSync(path.join(run, 'start.json')).mtimeMs;
  } catch {
    return [];
  }
  return listItems().filter((o) => {
    if (o.name === item.name || docKey(o) !== doc || !prop(o, 'phase') || prop(o, 'phase') === prop(item, 'phase') || !prop(o, 'run')) return false;
    if (!fs.existsSync(path.join(prop(o, 'run'), 'start.json'))) return false;
    const end = path.join(prop(o, 'run'), 'end.json');
    return !fs.existsSync(end) || fs.statSync(end).mtimeMs >= since;
  }).map((o) => prop(o, 'phase'));
}

/**
 * Gives the plan doc back the line endings it had at the stage's start, when the session's edit changed
 * them all (Python's text mode on Windows does): every line outside the phase would differ, though no
 * word did (scenario 10, 12/14). True when it did.
 */
export function restoreLineEndings(ctx: StageContext): boolean {
  const start = ctx.run ? path.join(ctx.run, 'start-doc.md') : '';
  const doc = ctx.values.doc;
  if (!start || !doc || !fs.existsSync(start) || !fs.existsSync(doc)) return false;
  const was = readText(start);
  const is = readText(doc);
  const crlf = (s: string): number => (s.match(/\r\n/g) ?? []).length;
  const lf = (s: string): number => (s.match(/(?<!\r)\n/g) ?? []).length;
  if (!crlf(was) && crlf(is) && !lf(is)) writeText(doc, is.replace(/\r\n/g, '\n'), is);
  else if (crlf(was) && !lf(was) && lf(is) && !crlf(is)) writeText(doc, is.replace(/\n/g, '\r\n'), is);
  else return false;
  return true;
}

/**
 * D5: outside the phase's section, at most one line may be added, and it must be a list line. Not changed:
 * another phase's step or Expect is a list line too (baseline 12/12/2026, scenario 10: a walkthrough
 * rewrote phase 1.9's "3 values" to 4, and the one-changed-line allowance let it through). `others` are
 * the phases other items' stages worked on meanwhile.
 */
export function docProblems(before: string, after: string, phase: string, others: string[] = []): string[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let sa;
  let sb;
  try {
    sa = phaseSection(a, phase);
    sb = phaseSection(b, phase);
  } catch {
    return [`the plan doc no longer has phase ${phase}'s heading.`];
  }
  // Another item's phase counts as its own only where it is in both, and apart from this one.
  const section = (lines: string[], p: string, own: { start: number; end: number }): { start: number; end: number } | null => {
    try {
      const s = phaseSection(lines, p);
      return s.start < own.end && own.start < s.end ? null : s;
    } catch {
      return null;
    }
  };
  const shared = others.map((p) => [section(a, p, sa), section(b, p, sb)] as const).filter(([m, n]) => m && n);
  const outside = (lines: string[], cut: { start: number; end: number }[]): string[] =>
    lines.flatMap((l, n) => (cut.some((s) => s.start === n) ? ['\u0000phase\u0000'] : cut.some((s) => n > s.start && n < s.end) ? [] : [l]));
  const x = outside(a, [sa, ...shared.map(([m]) => m!)]);
  const y = outside(b, [sb, ...shared.map(([, n]) => n!)]);
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const removed = x.slice(head, x.length - tail);
  const added = y.slice(head, y.length - tail);
  if (!removed.length && !added.length) return [];
  if (!removed.length && added.length === 1 && /^\s*([-*]|\d+\.)\s/.test(added[0])) return [];
  return [`the plan doc changed outside phase ${phase} (${removed.length} line(s) out, ${added.length} in, from line ${head + 1}); only the phase and one line in a shared list may change (D5). Put back only what you changed yourself. If it isn't your change, it's the owner's or another item's: never undo it; \`wst escalateToHuman --reason "…"\`.`];
}

// ---------------------------------------------------------------- all of it

export interface Validation {
  verdicts: Verdict[];
  ownership: string[];
  /** Criteria the judge would answer, not asked (the Stop hook, or a code check failed). */
  judgesPending: Criterion[];
}

/** What the stage wrote that Obsidian would show wrongly, in the note and the plan doc: lines that were there before aren't its. */
export function stageMarkdown(ctx: Pick<StageContext, 'item' | 'run' | 'values'>): string[] {
  if (!ctx.item || !ctx.run) return [];
  const out: string[] = [];
  for (const [file, start, label] of [[ctx.item.path, 'start-note.md', 'the note'], [ctx.values.doc, 'start-doc.md', 'the plan doc']]) {
    const before = path.join(ctx.run, start);
    if (!file || !fs.existsSync(file) || !fs.existsSync(before)) continue;
    out.push(...markdownProblems(readText(file), readText(before)).map((p) => `${label}, ${p}`));
  }
  return out.slice(0, 10);
}

/** Runs the stage's Done when: command and trace checks, the ownership checks, then (if asked, and all those pass) the judge. */
export function validate(ctx: StageContext, options: { judges: boolean; transcriptPath?: string }): Validation {
  const prompt = readText(ctx.promptFile);
  const calls = sessionCalls(ctx.run, options.transcriptPath);
  let criteria: Criterion[];
  try {
    criteria = parseDoneWhen(prompt).filter((c) => applies(c, ctx.conditions));
  } catch (e) {
    return { verdicts: [{ id: 'Done when', kind: 'command', ok: false, why: `${path.basename(ctx.promptFile)}: ${(e as Error).message}` }], ownership: [], judgesPending: [] };
  }
  const verdicts: Verdict[] = [];
  for (const c of criteria) {
    if (c.kind === 'command') verdicts.push(checkCommand(c, ctx, options.judges ? clauseTimeoutMs.closer : clauseTimeoutMs.stopHook));
    else if (c.kind === 'trace') verdicts.push(checkTrace(c, ctx, calls));
  }
  const markdown = stageMarkdown(ctx);
  if (markdown.length) verdicts.push({ id: 'common.R19', kind: 'command', ok: false, why: `Markdown that Obsidian can't show: ${markdown.join(' / ')}` });
  const ownership = ownershipProblems(ctx);
  const judges = criteria.filter((c) => c.kind === 'judge');
  if (!options.judges || verdicts.some((v) => !v.ok) || ownership.length) return { verdicts, ownership, judgesPending: judges };
  for (const c of judges) verdicts.push(runJudge(c, ctx, calls));
  return { verdicts, ownership, judgesPending: [] };
}

export function unmetLines(v: Validation): string[] {
  return [...v.verdicts.filter((x) => !x.ok).map((x) => `${x.id} (${x.kind}): ${x.why}`), ...v.ownership.map((o) => `Ownership: ${o}`)];
}
