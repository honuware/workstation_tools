// A scratch world for the kernel's tests: a work vault, a state folder, a worktree root, a git repo
// with a bare "origin", and a plan doc, all in a temporary folder. The real workflow folder is used
// (its tables are what the kernel reads), and nothing outside the temporary folder is touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { workflowDir } from '../paths.ts';

export interface World {
  root: string;
  vault: string;
  state: string;
  wt: string;
  remote: string;
  repo: string;
  doc: string;
  env: Record<string, string>;
  git: (cwd: string, ...args: string[]) => string;
  commit: (cwd: string, file: string, text: string, message: string) => string;
  /** Writes a gate result line for the item on a commit (results.log's columns). */
  gate: (item: string, commit: string, gateName: string, passed: boolean) => void;
  /** Adds the slot's worktree (wt\ky\<slot>), detached at master. */
  slot: (letter: string) => string;
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Kernel Test',
  GIT_AUTHOR_EMAIL: 'kernel-test@example.com',
  GIT_COMMITTER_NAME: 'Kernel Test',
  GIT_COMMITTER_EMAIL: 'kernel-test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

function runGit(cwd: string, args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The owner of a test's world: the first owner's settings, with the world's own folders, and no repo for a cloud host, as its vault has only `app`. */
export function writeOwner(state: string, folders: { work_vault: string; repos: string; worktrees: string }, more: Record<string, unknown> = {}): void {
  const kept = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'owners', 'first-owner', 'owner.config'), 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(state, 'owner.config'), JSON.stringify({ ...kept, folders, cloud_repos: [], ...more }, null, 2));
}

export const PHASE_DOC = [
  '# A plan',
  '',
  '## Phase 7.9 A small change',
  '',
  'Change the greeting.',
  '',
  '- [ ] Change it.',
  '',
  '**Done when**',
  '- C1 *(command)* `git status`',
  '',
  '## Phase 7.10 Another',
  '',
  'Nothing.',
  '',
  '**Done when**',
  '- C1 *(command)* `git status`',
  '',
].join('\n');

/** Makes the world and points the kernel at it (process.env). */
export function makeWorld(options: { gates?: string } = {}): World {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-world-'));
  const vault = path.join(root, 'vault');
  const state = path.join(root, 'state');
  const wt = path.join(root, 'wt');
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  const doc = path.join(root, 'docs', 'Plan.md');
  for (const d of ['Projects', 'Repos', 'Queued', 'Active', 'For you', 'Completed', 'Findings', 'media']) fs.mkdirSync(path.join(vault, d), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  writeOwner(state, { work_vault: vault, repos: root, worktrees: wt });
  fs.mkdirSync(path.dirname(doc), { recursive: true });
  fs.writeFileSync(doc, PHASE_DOC);

  fs.writeFileSync(path.join(vault, 'Projects', 'Knotty.md'), '---\nfileClass: Project\nshort_name: ky\ndescription: test\npriority: 3 Normal\nrank: 1\nstate: active\n---\n# Knotty\n');
  const gates = options.gates ?? '';
  fs.writeFileSync(
    path.join(vault, 'Repos', 'app.md'),
    [
      '---',
      'fileClass: Repo',
      'project: "[[Knotty]]"',
      'short_name: ky',
      `folder: ${JSON.stringify(repo)}`,
      'main_branch: master',
      `gates: ${gates}`,
      'server_port: 18080',
      'ng_serve_port: 4200',
      'walkthrough_port: 4300',
      'mailpit_port: 21115',
      'mailpit_web_port: 28115',
      'database_prefix: stream_ky',
      'migrations: migrations.txt',
      'slots: 2',
      'live_site_pages:',
      '  - https://www.knottyyoga.com/',
      '  - https://www.knottyyoga.com/sitemap.xml',
      '  - https://www.knottyyoga.com/api/health',
      '---',
      '# app',
      '',
      // Before Gates: tests append gate rows and scripts to the end of the note.
      '## Git',
      '',
      '| Rule | app |',
      '|---|---|',
      '| **What Claude may do in git** | Commit on `claude/...` branches; the kernel pushes `master` after sign-off. |',
      '| **What a push to `master` starts** | Nothing. |',
      '',
      '## Gates',
      '',
      '### Groups',
      '',
      '| Group | Gates, in order |',
      '|---|---|',
      '| `app-item` | `app-win`, `app-linux` |',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(vault, 'Status.md'), '---\npaused: false\nusage_limit_until:\nrepo_problems:\ncredit_state: none\n---\n# Status\n');

  runGit(root, ['init', '--bare', '--initial-branch=master', remote]);
  runGit(root, ['init', '--initial-branch=master', repo]);
  fs.writeFileSync(path.join(repo, 'greeting.txt'), 'hello\n');
  fs.writeFileSync(path.join(repo, 'migrations.txt'), '"0001_start",\n');
  runGit(repo, ['add', '.']);
  runGit(repo, ['commit', '-m', 'start']);
  runGit(repo, ['remote', 'add', 'origin', remote]);
  runGit(repo, ['push', 'origin', 'master']);
  runGit(repo, ['fetch', 'origin']);

  const env: Record<string, string> = {
    WORKSTATION_WORK_VAULT: vault,
    WORKSTATION_TOOLS_STATE: state,
    // The world's own, in its state folder (writeOwner).
    WST_OWNER_CONFIG: '',
    WORKSTATION_WORKTREE_ROOT: wt,
    WST_JUDGE: 'pass',
    WST_ITEM: '',
    WST_STAGE: '',
    WST_RUN: '',
    // A session's claim is of the real state folder: here there's none by its number, and every write would be refused.
    WST_CLAIM: '',
    WST_CHECK: '',
    // Scripted: dispatchAgent doesn't start sessions (a test that wants one sets WST_CLAUDE and clears this),
    // the queue doesn't wait for the machine, the credit key and the phone are the world's own.
    WST_NO_START: '1',
    WST_QUEUE_QUIET: '1',
    WST_SAFETY_GATE: 'off',
    WST_CREDIT_KEY_FILE: path.join(root, 'credit_key'),
    WST_CLAUDE_TOKEN_FILE: path.join(root, 'claude_token'),
    WST_PLATFORM_TOKEN_FILE: path.join(root, 'platform_requests.json'),
    WST_REVIEW_SITE_FILE: path.join(root, 'review', 'review_site.json'),
    WST_NOTIFY_LOG: path.join(root, 'notified.jsonl'),
    ...GIT_ENV,
  };
  Object.assign(process.env, env);

  const world: World = {
    root, vault, state, wt, remote, repo, doc, env,
    git: (cwd, ...args) => runGit(cwd, args),
    commit: (cwd, file, text, message) => {
      fs.writeFileSync(path.join(cwd, file), text);
      runGit(cwd, ['add', file]);
      runGit(cwd, ['commit', '-m', message]);
      return runGit(cwd, ['rev-parse', 'HEAD']);
    },
    gate: (item, commit, gateName, passed) => {
      const file = path.join(state, 'queue', 'results.log');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const started = new Date().toISOString().slice(0, 19);
      fs.appendFileSync(file, [started, 'a', gateName, passed ? '0' : '1', '1', `${gateName}: ${passed ? '10 passed' : '1 failed'}`, 'log.txt', item, 'claude/ky/x', commit].join('\t') + '\n');
    },
    slot: (letter) => {
      const folder = path.join(wt, 'ky', letter);
      fs.mkdirSync(path.dirname(folder), { recursive: true });
      runGit(repo, ['worktree', 'add', '--detach', folder, 'master']);
      return folder;
    },
  };
  return world;
}

export const TEST_CREDIT_KEY = 'sk-ant-test-not-a-real-key';

/** The credit the tests' numbers were worked out for, whatever Mason sets in the real Workflow.md. */
const TEST_CREDIT: [RegExp, string][] = [
  [/^\| Monthly amount \(USD\) \|.*\|$/m, '| Monthly amount (USD) | 100 |'],
  [/^\| per-item checks \| \d+ \|/m, '| per-item checks | 60 |'],
  [/^\| explore \| \d+ \|/m, '| explore | 30 |'],
  [/^\| daily \| \d+ \|/m, '| daily | 5 |'],
  [/^\| kept back \| \d+ \|/m, '| kept back | 5 |'],
];

/**
 * A world with the credit set up: a copy of the workflow folder whose Workflow.md has a renewal day
 * and the 100 USD credit the tests expect, and a credit key file. The caller deletes
 * WST_WORKFLOW_DIR afterwards.
 */
export function creditWorld(renewalDay = 1, options: { gates?: string } = {}): World {
  const w = makeWorld(options);
  const dir = path.join(w.root, 'workflow');
  fs.cpSync(path.join(import.meta.dirname, '..', '..', '..', 'workflow'), dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  let text = fs.readFileSync(file, 'utf8').replace(/^\| Renewal day \|.*\|$/m, `| Renewal day | ${renewalDay} |`);
  for (const [from, to] of TEST_CREDIT) text = text.replace(from, to);
  fs.writeFileSync(file, text);
  process.env.WST_WORKFLOW_DIR = dir;
  w.env.WST_WORKFLOW_DIR = dir;
  fs.writeFileSync(path.join(w.root, 'credit_key'), TEST_CREDIT_KEY + '\n');
  return w;
}

/** How the first owner's library is taken unmerged, as its repo note says it. */
export const CO_DEV_PROPERTIES = [
  'library_label: honuware', 'unmerged_define: FETCHCONTENT_SOURCE_DIR_HONUWARE', 'unmerged_mount: /honuware', 'unmerged_variable: HONUWARE_SRC_DIR',
  'pin_pattern: (GIT_TAG|_PIN)', "pin_files: '*CMakeLists.txt'", 'volume_names:', '  - honuware=honuware-linux-build', '',
].join('\n');

/** The same with the apps that build on it: what makes a repo note a library's. */
export const libraryProperties = (usedBy: string[]): string => `library: true\nused_by:\n${usedBy.map((u) => `  - ${u}\n`).join('')}${CO_DEV_PROPERTIES}`;

/** A repo note with a library's properties and no more, for a test that asks only what the library's name leads to. */
export function writeLibraryNote(world: World, folder: string, usedBy: string[], name = 'server_components'): void {
  fs.writeFileSync(path.join(world.vault, 'Repos', `${name}.md`), `---\nfileClass: Repo\nproject: "[[Knotty]]"\nshort_name: hw\nfolder: ${JSON.stringify(folder)}\nmain_branch: master\nslots: 3\n${libraryProperties(usedBy)}---\n# ${name}\n`);
}

/**
 * Adds server_components to the world: its own project (Honuware, short name hw, so its branches are claude/hw/...),
 * a checkout with one commit, and a bare remote it's pushed to. The repo note is app's, with its folder and names.
 */
export function addLibrary(world: World, usedBy: string[] = ['app']): { folder: string; remote: string } {
  const folder = path.join(world.root, 'library');
  const remote = path.join(world.root, 'library.git');
  runGit(world.root, ['init', '--quiet', '--bare', '--initial-branch=master', remote]);
  runGit(world.root, ['init', '--quiet', '--initial-branch=master', folder]);
  world.commit(folder, 'CMakeLists.txt', 'project(server_components)\n', 'start');
  runGit(folder, ['remote', 'add', 'origin', remote]);
  runGit(folder, ['push', '--quiet', 'origin', 'master']);
  runGit(folder, ['fetch', '--quiet', 'origin']);
  fs.writeFileSync(path.join(world.vault, 'Projects', 'Honuware.md'), '---\nfileClass: Project\nshort_name: hw\ndescription: test\npriority: 3 Normal\nrank: 2\nstate: active\n---\n# Honuware\n');
  const note = fs.readFileSync(path.join(world.vault, 'Repos', 'app.md'), 'utf8');
  fs.writeFileSync(path.join(world.vault, 'Repos', 'server_components.md'), note
    .replace(/^folder: .*$/m, `folder: ${JSON.stringify(folder)}`).replace('short_name: ky', 'short_name: hw').replace('project: "[[Knotty]]"', 'project: "[[Honuware]]"')
    .replace('database_prefix: stream_ky', 'database_prefix: stream_hw').replace(/^# app$/m, '# server_components')
    .replace('slots: 2\n', `slots: 2\n${libraryProperties(usedBy)}`));
  return { folder, remote };
}

/** Writes a work item note directly (as createTask would), with the given properties. */
export function writeItemNote(world: World, name: string, props: Record<string, unknown>, folder = 'Queued'): string {
  const template = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'workflow', 'templates', 'Work item.md'), 'utf8');
  const lines = template.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  const front = lines.slice(1, end);
  const set = (k: string, v: unknown): void => {
    const text = Array.isArray(v) ? (v.length ? `${k}:\n${v.map((x) => `  - ${JSON.stringify(x)}`).join('\n')}` : `${k}:`) : v === '' || v === undefined || v === null ? `${k}:` : `${k}: ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`;
    const at = front.findIndex((l) => l === `${k}:` || l.startsWith(`${k}: `));
    if (at >= 0) front.splice(at, 1, text);
    else front.push(text);
  };
  const defaults = { project: '[[Knotty]]', repo: '[[app]]', doc: world.doc, phase: '7.9', status: 'queued', queued: '2026-12-11T09:00:00' };
  for (const [k, v] of Object.entries({ ...defaults, ...props })) set(k, v);
  const body = lines.slice(end + 1).join('\n').replace('{{title}}', name).replace('{{phase}}', String(props.phase ?? '7.9')).replace('{{doc_name}}', 'Plan').replace('{{doc_link}}', 'x').replace('{{touches}}', 'repos: app');
  const file = path.join(world.vault, folder, `${name}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ['---', ...front, '---', body].join('\n'));
  return file;
}

/** One of Workflow.md's 1-or-0 settings at 0, in a copy of the workflow folder. The caller deletes WST_WORKFLOW_DIR afterwards. */
export function settingOff(w: World, name: string): void {
  const dir = path.join(w.root, 'workflow-off');
  fs.cpSync(workflowDir(), dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(`| \`${name}\` | 1 |`)) throw new Error(`Workflow.md has no setting ${name} at 1.`);
  fs.writeFileSync(file, text.replace(`| \`${name}\` | 1 |`, `| \`${name}\` | 0 |`));
  process.env.WST_WORKFLOW_DIR = dir;
}
