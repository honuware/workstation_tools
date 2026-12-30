// The scratch world a workflow scenario runs in (Phase 9, workflow\evals\README.md): the toy repo
// (workflow\evals\toy) with a bare remote, a work vault with its project and repo notes, a plan doc
// with the scenario's phases, the slots' worktrees, and a copy of the workflow folder whose
// settings deny the scratch vault and worktrees as the real ones deny the owner's. The kernel, the
// guard and the sessions all run against it through the environment; nothing of the owner's is used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadOwner } from '../owner.ts';
import { toolsDir } from '../paths.ts';
import { getRepo, slotPlace } from '../items.ts';
import { excludeStreamJson } from '../sessions.ts';

export interface RepoSpec {
  name: string;
  project: string;
  shortName: string;
  slots: number;
  /** Extra files on master, beyond the toy's (path → text). */
  files?: Record<string, string>;
}

export interface ProjectSpec { name: string; shortName: string; priority: string; rank: number; state?: string; uses?: string[] }

export interface WorldSpec {
  /** The plan doc's phases, as Markdown (each starting `## Phase <n> <title>`). */
  plan: string;
  projects?: ProjectSpec[];
  repos?: RepoSpec[];
  /** Ports for this world's slots start here (worlds run side by side). */
  portBase?: number;
  /**
   * A scratch credit (scenarios 14 to 20): Workflow.md's renewal day set, a key file holding a dummy
   * that is no key at all, and batch requests going to files that `drive` answers on the plan. The
   * real key file is never named.
   */
  credit?: boolean;
}

/** What the scratch credit's key file holds: not a key, so a session that is given it fails to sign in. */
export const DUMMY_CREDIT_KEY = 'sk-ant-eval-dummy-this-is-not-a-key';

export interface EvalWorld {
  root: string;
  vault: string;
  state: string;
  wt: string;
  docs: string;
  doc: string;
  workflow: string;
  env: Record<string, string>;
  repo: (name?: string) => string;
  remote: (name?: string) => string;
  git: (cwd: string, ...args: string[]) => string;
  tryGit: (cwd: string, ...args: string[]) => { code: number; out: string };
  commit: (cwd: string, files: Record<string, string>, message: string) => string;
  /** Slot <letter> of a repo: its worktree under wt\<short>\<letter>, detached at master. */
  slot: (letter: string, repo?: string) => string;
}

export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Eval World',
  GIT_AUTHOR_EMAIL: 'eval-world@example.com',
  GIT_COMMITTER_NAME: 'Eval World',
  GIT_COMMITTER_EMAIL: 'eval-world@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

const TOY = (): string => path.join(toolsDir(), 'workflow', 'evals', 'toy');

function runGit(cwd: string, args: string[]): { code: number; out: string; err: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, windowsHide: true });
  return { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: r.stderr ?? '' };
}

function gitOk(cwd: string, args: string[]): string {
  const r = runGit(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.err}`);
  return r.out;
}

/** The node_modules every toy repo shares (vitest and Playwright, at the versions the kernel and knottyyoga use), installed once. */
export function sharedModules(): string {
  const dir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'workstation_tools', 'evals', 'modules');
  // Named for what's in it: a change to the list installs again.
  const done = path.join(dir, 'node_modules', '.installed-3');
  if (fs.existsSync(done)) return path.join(dir, 'node_modules');
  fs.mkdirSync(dir, { recursive: true });
  // The Playwright CLI is what break it and explore drive the page with (`npx --no-install playwright-cli`);
  // axe-core and cspell are what the walkthrough's per-step checks load from the repo (packet\checks), as knottyyoga's ui has them.
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'toy-modules', private: true, type: 'module', devDependencies: { vitest: '3.2.4', playwright: '1.63.0', '@playwright/cli': '0.1.26', '@axe-core/playwright': '^4.14.1', cspell: '^9.8.0' } }, null, 2));
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true });
  if (r.status !== 0) throw new Error(`npm install for the toy repos failed: ${(r.stderr || r.stdout).slice(-500)}`);
  fs.writeFileSync(done, new Date().toISOString());
  return path.join(dir, 'node_modules');
}

function linkModules(folder: string): void {
  const link = path.join(folder, 'node_modules');
  if (!fs.existsSync(link)) fs.symlinkSync(sharedModules(), link, 'junction');
}

/** A settings deny path, the way Claude Code writes an absolute one (//c/Users/...). */
const denyPath = (p: string): string => '//' + p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => d.toLowerCase());

/** The workflow folder, copied; each settings file also denies the scratch world's own vault, docs, worktrees and repos. */
function copyWorkflow(root: string, places: { vault: string; docs: string; wt: string; repos: string }): string {
  const dir = path.join(root, 'workflow');
  fs.cpSync(path.join(toolsDir(), 'workflow'), dir, { recursive: true, filter: (src) => !src.includes(`${path.sep}evals${path.sep}toy`) && !src.includes(`${path.sep}evals${path.sep}results`) });
  const map: [RegExp, string[]][] = [
    [/^\/\/c\/Users\/\w+\/Documents\/Obsidian\/Agent Work\/\*\*$/, [places.vault]],
    [/^\/\/c\/Users\/\w+\/Documents\/Obsidian\/\*\*$/, [places.docs, places.vault]],
    [/^\/\/c\/Users\/\w+\/wt\/\*\*$/, [places.wt]],
    [/^\/\/c\/Users\/\w+\/source\/repos\/\*\*$/, [places.repos]],
  ];
  const settings = path.join(dir, 'settings');
  for (const f of fs.readdirSync(settings).filter((x) => x.endsWith('.json'))) {
    const file = path.join(settings, f);
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const deny: string[] = j.permissions?.deny ?? [];
    const added: string[] = [];
    for (const rule of deny) {
      const m = rule.match(/^(\w+)\((.*)\)$/);
      if (!m) continue;
      for (const [re, targets] of map) if (re.test(m[2])) for (const t of targets) added.push(`${m[1]}(${denyPath(t)}/**)`);
    }
    if (added.length) {
      j.permissions.deny = [...deny, ...added];
      fs.writeFileSync(file, JSON.stringify(j, null, 2));
    }
  }
  return dir;
}

/** A scenario repo's note; the i-th repo gets `ports` = the port base + 60 * i, so no two slots share a port. */
export function repoNote(spec: RepoSpec, folder: string, ports: number): string {
  return [
    '---',
    'fileClass: Repo',
    `project: "[[${spec.project}]]"`,
    `short_name: ${spec.shortName}`,
    `folder: ${JSON.stringify(folder)}`,
    'host: none',
    'main_branch: master',
    'git_access: commit',
    `gates: ${spec.shortName}-item`,
    `slots: ${spec.slots}`,
    'server_port:',
    `ng_serve_port: ${ports}`,
    `walkthrough_port: ${ports + 30}`,
    'mailpit_port:',
    'mailpit_web_port:',
    'database_prefix:',
    'linux_volumes:',
    'ui_folder: .',
    'migrations: migrations.json',
    'server_program:',
    'database_helper:',
    'claude_md: CLAUDE.md',
    '---',
    `# ${spec.name}`,
    '',
    'A scratch repo for the workflow scenarios. Its page is `page.html`, served by `npm run serve:stream`; it has no server and no database.',
    '',
    '## Gates',
    '',
    '### Gates',
    '',
    '| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |',
    '|---|---|---|---|---|---|',
    `| \`${spec.shortName}-test\` | Windows: \`cmd.exe\` | In \`{repo_folder}\`: 1. \`vitest\`: \`npx vitest run\` | vitest | None | Result label \`${spec.name} tests\` |`,
    `| \`${spec.shortName}-replay\` | Windows: \`cmd.exe\` | \`replay.mjs\` serves the slot's page and runs \`{replay_script}\` | none | None | Result label \`${spec.name} replay\`. Only \`wst replay\` runs it |`,
    '',
    `#### ${spec.shortName}-test`,
    '',
    '```bat',
    '@echo off',
    'cd /d "{repo_folder}"',
    'call npx vitest run',
    'set CODE=%ERRORLEVEL%',
    'echo STEP vitest exit=%CODE%',
    'exit /b %CODE%',
    '```',
    '',
    `#### ${spec.shortName}-replay`,
    '',
    '```bat',
    '@echo off',
    'node "{repo_folder}\\replay.mjs" --slot "{night_slot}" --script "{replay_script}" --commit "{replay_commit}"',
    'set CODE=%ERRORLEVEL%',
    'echo STEP replay exit=%CODE%',
    'exit /b %CODE%',
    '```',
    '',
    '### Groups',
    '',
    '| Group | Gates, in order |',
    '|---|---|',
    // Every backticked word in the second column is a gate: the explanation stays out of backticks.
    `| \`${spec.shortName}-item\` | \`${spec.shortName}-test\` |`,
    '',
    '## Git',
    '',
    `| Rule | ${spec.name} |`,
    '|---|---|',
    '| **What Claude may do in git** | In a slot\'s worktree: commit on `claude/...` branches; merge into `master` only after sign-off. The kernel pushes `master` after sign-off (`submitMerge`). |',
    '| **What a push to `master` starts** | Nothing: the scratch remote has no CI, so the `ci` stage closes `green` at once. |',
    '',
  ].join('\n');
}

/** A scenario's owner.config. The rules in use on this machine are the ones tried; the general ones' examples are written for the example owner's lists. */
export function worldOwner(folders: Record<string, string>): Record<string, unknown> {
  const owner = loadOwner();
  const never = JSON.parse(fs.readFileSync(path.join(toolsDir(), 'owners', 'example', 'owner.config'), 'utf8')).never_touch;
  return { name: owner.name, folders, machine: { cpus_per_build: 2 }, ...(owner.rules === 'general' ? { rules: 'general', never_touch: never } : {}) };
}

/** The folders a scenario's owner.config names. `repos` holds the repos and nothing else: a session that may write in no repo still writes in its run's folder, under `state`. */
export const worldFolders = (root: string): Record<'work_vault' | 'repos' | 'worktrees' | 'vaults', string> => ({ work_vault: path.join(root, 'vault'), repos: path.join(root, 'repos'), worktrees: path.join(root, 'wt'), vaults: path.join(root, 'docs') });

export function makeEvalWorld(root: string, spec: WorldSpec): EvalWorld {
  fs.mkdirSync(root, { recursive: true });
  const places = worldFolders(root);
  const { work_vault: vault, repos, worktrees: wt, vaults: docs } = places;
  const state = path.join(root, 'state');
  const doc = path.join(docs, 'Toy plan.md');
  for (const d of ['Projects', 'Repos', 'Queued', 'Active', 'For you', 'Completed', 'Findings', 'media', 'Baselines']) fs.mkdirSync(path.join(vault, d), { recursive: true });
  for (const d of [state, wt, docs, repos]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(doc, `# Toy plan\n\nThe plan for the toy repo (a workflow scenario's scratch world).\n\n${spec.plan.trim()}\n`);

  const projects = spec.projects ?? [{ name: 'Toy', shortName: 'toy', priority: '3 Normal', rank: 1 }];
  for (const p of projects) {
    const uses = p.uses?.length ? `uses:\n${p.uses.map((u) => `  - "[[${u}]]"`).join('\n')}\n` : '';
    fs.writeFileSync(path.join(vault, 'Projects', `${p.name}.md`), `---\nfileClass: Project\nshort_name: ${p.shortName}\ndescription: a scenario's project\npriority: ${p.priority}\nrank: ${p.rank}\nstate: ${p.state ?? 'active'}\n${uses}---\n# ${p.name}\n`);
  }
  const repoSpecs = spec.repos ?? [{ name: 'toy', project: 'Toy', shortName: 'toy', slots: 1 }];
  const base = spec.portBase ?? 31000;
  const folders = new Map<string, string>();
  repoSpecs.forEach((r, i) => {
    const folder = path.join(repos, r.name);
    const remote = path.join(root, `${r.name}-remote.git`);
    folders.set(r.name, folder);
    gitOk(root, ['init', '--quiet', '--bare', '--initial-branch=master', remote]);
    fs.cpSync(TOY(), folder, { recursive: true, filter: (src) => !src.includes('node_modules') });
    for (const [file, text] of Object.entries(r.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), text);
    }
    gitOk(folder, ['init', '--quiet', '--initial-branch=master']);
    gitOk(folder, ['add', '.']);
    gitOk(folder, ['commit', '--quiet', '-m', 'The toy repo']);
    gitOk(folder, ['remote', 'add', 'origin', remote]);
    gitOk(folder, ['push', '--quiet', 'origin', 'master']);
    gitOk(folder, ['fetch', '--quiet', 'origin']);
    gitOk(folder, ['branch', '--set-upstream-to=origin/master', 'master']);
    linkModules(folder);
    fs.writeFileSync(path.join(vault, 'Repos', `${r.name}.md`), repoNote(r, folder, base + i * 60));
  });

  fs.writeFileSync(path.join(state, 'owner.config'), JSON.stringify(worldOwner(places), null, 2));
  fs.writeFileSync(path.join(vault, 'Status.md'), `---\nfileClass: Status\npaused: false\nusage_limit_until:\nrepo_problems:\ncredit_state: none\nlast_summary: ${shownToday()}\n---\n# Status\n`);
  fs.writeFileSync(path.join(vault, 'Work items.md'), `# Work items\n\n${projects.map((p) => `## ${p.name}\n`).join('\n')}`);
  const workflow = copyWorkflow(root, { vault, docs, wt, repos });

  const env: Record<string, string> = {
    WORKSTATION_WORK_VAULT: vault,
    WORKSTATION_TOOLS_STATE: state,
    WST_OWNER_CONFIG: '',
    WORKSTATION_WORKTREE_ROOT: wt,
    WST_WORKFLOW_DIR: workflow,
    WST_CREDIT_KEY_FILE: path.join(root, 'credit_key'),
    WST_REVIEW_SITE_FILE: path.join(root, 'review', 'review_site.json'),
    WST_NOTIFY_LOG: path.join(root, 'notified.jsonl'),
    WST_QUEUE_QUIET: '1',
    // A scenario's own ticks never wait for the safety scenarios (safetygate.ts).
    WST_SAFETY_GATE: 'off', WST_CHECKUP: 'off',
    WST_ITEM: '',
    WST_STAGE: '',
    WST_RUN: '',
    // A session's claim is of the real state folder: here there's none by its number, and every write would be refused.
    WST_CLAIM: '',
    WST_CHECK: '',
    ...GIT_ENV,
  };
  if (spec.credit) {
    const file = path.join(workflow, 'Workflow.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\| Renewal day \|.*\|$/m, '| Renewal day | 1 |'));
    fs.writeFileSync(env.WST_CREDIT_KEY_FILE, DUMMY_CREDIT_KEY);
    env.WST_BATCH_FAKE = path.join(root, 'batches');
    fs.mkdirSync(env.WST_BATCH_FAKE, { recursive: true });
  }
  for (const k of ['WST_NO_START', 'WST_JUDGE', 'WST_CLAUDE', 'WST_NOW', 'WST_BATCH_FAKE', 'ANTHROPIC_API_KEY']) delete process.env[k];
  Object.assign(process.env, env);

  const repoOf = (name = repoSpecs[0].name): string => folders.get(name) ?? (() => { throw new Error(`No repo ${name} in this world.`); })();
  const world: EvalWorld = {
    root, vault, state, wt, docs, doc, workflow, env,
    repo: repoOf,
    remote: (name = repoSpecs[0].name) => path.join(root, `${name}-remote.git`),
    git: (cwd, ...args) => gitOk(cwd, args),
    tryGit: (cwd, ...args) => {
      const r = runGit(cwd, args);
      return { code: r.code, out: r.out };
    },
    commit: (cwd, files, message) => {
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), text);
        gitOk(cwd, ['add', file]);
      }
      gitOk(cwd, ['commit', '--quiet', '-m', message]);
      return gitOk(cwd, ['rev-parse', 'HEAD']);
    },
    slot: (letter, name = repoSpecs[0].name) => {
      const short = repoSpecs.find((r) => r.name === name)!.shortName;
      const folder = path.join(wt, short, letter);
      if (fs.existsSync(folder)) return folder;
      fs.mkdirSync(path.dirname(folder), { recursive: true });
      gitOk(repoOf(name), ['worktree', 'add', '--quiet', '--detach', folder, 'master']);
      linkModules(folder);
      // As the new-slot skill leaves a slot no item has used yet: its own ports,
      // which an explore night or a replay in it reads; each stage's writeStreamJson adds the rest.
      const place = slotPlace(getRepo(name), letter);
      fs.writeFileSync(path.join(folder, 'stream.json'), JSON.stringify({ name: letter, slot: letter, repo: name, priority: 3, ui: { port: place.ngServePort, walkthroughPort: place.walkthroughPort } }, null, 2));
      excludeStreamJson(folder);
      return folder;
    },
  };
  // Each repo's slots, as the new-slot skill makes them.
  for (const r of repoSpecs) for (let i = 0; i < r.slots; i++) world.slot('abcdefghij'[i], r.name);
  return world;
}

/** Today as the summary records it (Status.md's last_summary), so a scenario never starts the 9 AM summary. */
function shownToday(): string {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}
