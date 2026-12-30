// The nightly Windows run (plan OQ-40, Phase 6e.2). An item's gates run on Linux only; once a
// night, honuware, knottyyoga, CommunityFinder and the creator app are built and tested on Windows from `master`,
// with the UIs' Windows tests and this repo's own (the owner, 12/16/2026), at the lowest priority in the build queue, one after another, so
// Windows stays an option for you.
//
//   node --experimental-strip-types nightly/windows.mts [--repos hw,ky,cf,hwui,cs] [--dry-run]
//
// Each repo builds in its own long-lived worktree, `<worktrees>\<short>\night` (made the first
// night, detached at `master`, so its build stays incremental and your checkout is never touched).
// For each repo it writes one line in the work vault's Night report: passed, failed, or didn't run
// because nothing merged since the last night or the queue never started a gate (tried again the next night). A failure becomes a work item at `2 High`, with the
// failing tests or the compiler's errors and the commits since the last green night, and a held
// notification, so it's in the 9 AM summary.
//
// The tick starts it once a night from 1 AM (plan 10.3). For testing (C2) every location can be
// moved: --vault, --state, --held (the kernel's outbox), --worktree ky=<folder>,
// --ref <branch>, --gates <gate,...>, --force (run even when nothing merged).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOwner, stateFolder, workVaultFolder, worktreesFolder } from '../core/src/owner.ts';
import { appendNightResult } from '../checks/shared/night.mts';
import type { NightResult } from '../checks/shared/night.mts';
import { outboxPath } from '../core/src/paths.ts';
import { createWorkItem, openItem, writeNote } from './work-item.mts';

export const CHECK = 'Windows build and tests';
export const PRIORITY = 5; // Someday: the lowest in the queue
export const ITEM_PRIORITY = '2 High';

export interface NightRepo { repo: string; short: string; gates: string[]; ui?: string }

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), '..');


export interface RepoNote { name: string; short: string; folder: string; project: string; main: string }

/** A repo note's properties (Repos\<name>.md): its short name, folder, project and main branch. */
export function readRepoNote(vault: string, name: string): RepoNote {
  const text = readFileSync(join(vault, 'Repos', `${name}.md`), 'utf8');
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const get = (key: string) => (new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(front)?.[1] ?? '').trim().replace(/^"(.*)"$/, '$1');
  return { name, short: get('short_name'), folder: get('folder'), project: get('project').replace(/^\[\[(.*)\]\]$/, '$1'), main: get('main_branch') || 'master' };
}

/**
 * The night's repos and gates: the group `nightly-win` in the repo notes' tables of groups, in the order it's written
 * there (a library before the apps that build on it; each repo's server gate, then its UI's). A gate is the repo's whose
 * note has its script, under a heading of its name; `missing` has the ones no note has a script for, each with the first
 * note that names it.
 */
export function nightRepos(vault: string): { repos: NightRepo[]; missing: { gate: string; namedIn: string }[] } {
  const folder = join(vault, 'Repos');
  const notes = readdirSync(folder).filter((f) => f.endsWith('.md')).sort().map((f) => ({ name: f.slice(0, -3), text: readFileSync(join(folder, f), 'utf8') }));
  const gates = new Map<string, string>();
  for (const { name, text } of notes) for (const row of text.matchAll(/^\|\s*`nightly-win`\s*\|([^|]*)\|/gm)) for (const g of row[1].matchAll(/`([\w-]+)`/g)) if (!gates.has(g[1])) gates.set(g[1], name);
  const repos = new Map<string, NightRepo>();
  const missing: { gate: string; namedIn: string }[] = [];
  for (const [gate, namedIn] of gates) {
    const owner = notes.find(({ text }) => new RegExp(`^#{3,5} ${gate}\\s*$`, 'm').test(text));
    if (!owner) { missing.push({ gate, namedIn }); continue; }
    const { short } = readRepoNote(vault, owner.name);
    const r = repos.get(owner.name) ?? { repo: owner.name, short, gates: [] };
    r.gates.push(gate);
    if (gate.includes('ui-')) r.ui = /^ui_folder:[ \t]*(\S.*?)\s*$/m.exec(owner.text)?.[1] ?? '.';
    repos.set(owner.name, r);
  }
  return { repos: [...repos.values()], missing };
}

export interface RepoState { lastRun?: string; lastGreen?: string; lastRunAt?: string; uiLock?: string }
export type State = Record<string, RepoState>;

export function readState(path: string): State {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as State : {};
}

/** What the run does for a repo tonight: skip it (nothing merged since the last run) or run it. */
export function decide(state: RepoState | undefined, commit: string, force = false): { run: boolean; why: string } {
  if (!force && state?.lastRun && state.lastRun === commit) return { run: false, why: `nothing merged since the last night run on \`${commit.slice(0, 7)}\`` };
  return { run: true, why: state?.lastRun ? `master moved from \`${state.lastRun.slice(0, 7)}\`` : 'first night run' };
}

/** `started`: false when the queue never got to it (it gave up waiting for the machine, say): that says nothing about the code. */
export interface GateRun { gate: string; result: string; log: string; exitCode: number; failed: boolean; started: boolean }

/**
 * `wst gate`'s output: the log path line, then the result line last. The queue prints the log line for every gate it
 * ran, so a refusal without one is a gate that never started, and why is on stderr (12/22: ky-ui-win waited three
 * hours for memory, and the "Waiting for the machine" line was filed as a failure nobody could fix).
 */
export function readGateOutput(gate: string, stdout: string, exitCode: number, stderr = ''): GateRun {
  const lines = stdout.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const log = /^\s*log: (.+?) \([\d.]+ min\)$/m.exec(stdout)?.[1] ?? '';
  const last = lines[lines.length - 1] ?? `${gate}: no output`;
  const started = exitCode === 0 || !!log || /: FAILED: /.test(last);
  const why = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? last;
  return { gate, result: started ? last : `${gate} never started: ${why}`, log, exitCode, failed: started && (exitCode !== 0 || /: FAILED: /.test(last)), started };
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

const GTEST_FAILED = /^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*?)?(?: \(\d+ ms\))?\r?$/;

/** The lines GoogleTest printed for each failed test, from its first error to its FAILED line: the item's stage may not have the log. */
function gtestMessages(text: string, max = 40): string[] {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!GTEST_FAILED.test(line) || !line.endsWith(' ms)')) return;
    let from = i;
    let first = i;
    while (from > 0 && i - from < 30 && !/^\[ *[A-Z=-]+ *\] /.test(lines[from - 1])) {
      from -= 1;
      if (/: error: |: Failure$/.test(lines[from])) first = from;
    }
    out.push(...lines.slice(first, i).filter((l) => l.trim()).slice(0, 12).map((l) => l.slice(0, 300)));
  });
  return out.slice(0, max);
}

/**
 * What failed, from a gate's log: the compiler's and linker's errors (MSVC), else the failing tests' names, at most
 * `max` lines with no repeats, then what GoogleTest said of them.
 */
export function failureDetails(log: string, max = 12): string[] {
  const text = log.replace(ANSI, '');
  const compiler = [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /\berror (C|LNK)\d{4}\b|: fatal error\b|\berror MSB\d+\b/.test(l)))];
  if (compiler.length) return compiler.slice(0, max);
  const gtest = [...new Set(text.split('\n').map((l) => GTEST_FAILED.exec(l)).filter((m) => m !== null).map((m) => `test ${m[1]}`))];
  const karma = [...new Set([...text.matchAll(/^\S.*?\) (.+?) FAILED\r?$/gm)].map((m) => m[1].trim()).filter((n) => !n.startsWith('Executed ')).map((n) => `spec ${n}`))];
  const vitest = [...new Set([...text.matchAll(/^\s*(?:FAIL|×)\s+(.+)$/gm)].map((m) => `test ${m[1].trim()}`))];
  const node = [...new Set([...text.matchAll(/^\s*not ok \d+ - (.+?)\r?$/gm)].map((m) => `test ${m[1]}`))];
  const failed = [...gtest, ...karma, ...vitest, ...node];
  if (failed.length) return [...failed.slice(0, max), ...gtestMessages(text)];
  const steps = [...text.matchAll(/^STEP (\S+) exit=(-?\d+)\r?$/gm)].filter((m) => m[2] !== '0').map((m) => `step ${m[1]} exited ${m[2]}`);
  return steps.slice(0, max);
}

export function itemName(repo: string, date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `Windows nightly ${repo} ${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/** The section a failure's work item starts with: what failed, where its logs are, and the commits that could have caused it. */
export function failureSection(repo: string, commit: string, runs: GateRun[], details: Record<string, string[]>, commits: string[], lastGreen?: string): string {
  const lines = ['## What failed on Windows', '',
    `The nightly Windows run (plan 6e.2) on \`master\` at \`${commit.slice(0, 7)}\` failed. An item's gates run on Linux only, so this is the first time these commits were built and tested on Windows. Fix it on this item's branch, with its Linux gates green. An item can't run the Windows gates: the next nightly run after the merge does.`, ''];
  for (const run of runs) {
    lines.push(`- \`${run.gate}\`: ${run.result}`);
    if (run.log) lines.push(`  - log: \`${run.log}\``);
  }
  for (const run of runs.filter((r) => r.failed)) {
    const found = details[run.gate] ?? [];
    lines.push('', `### ${run.gate}: ${found.length ? 'the first errors' : 'no error lines found in the log; read it'}`);
    if (found.length) lines.push('', '```text', ...found, '```');
  }
  lines.push('', lastGreen ? `### Commits since the last green night (\`${lastGreen.slice(0, 7)}\`)` : '### Commits (no green night recorded yet: the last ten)', '');
  lines.push(...(commits.length ? commits.map((c) => `- \`${c.slice(0, 7)}\`${c.slice(7)}`) : ['- none found']));
  return lines.join('\n');
}

/**
 * A notice in the kernel's outbox (core\src\notify.ts): the tick sends it once, or in quiet hours holds it
 * for the 9 AM summary, which counts it as an "other change" and the Queue view lists it.
 */
export function holdNotification(outbox: string, item: string, text: string, at: Date): void {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}T${p(at.getHours())}:${p(at.getMinutes())}:${p(at.getSeconds())}`;
  mkdirSync(join(outbox, '..'), { recursive: true });
  appendFileSync(outbox, JSON.stringify({ at: stamp, item, key: `nightWindows:${item}`, text }) + '\n');
}

function git(folder: string, args: string[]): string {
  const r = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${folder} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export interface Options {
  vault: string; state: string; held: string; ref?: string; repos?: string[]; gates?: string[];
  worktrees: Record<string, string>; force: boolean; dryRun: boolean; now?: () => Date;
  /** Runs one gate through the queue (tests replace it): `wst gate`'s output and exit code. */
  runGate?: (gate: string, folder: string) => { stdout: string; stderr?: string; status: number };
}

export function runGateThroughQueue(gate: string, folder: string): { stdout: string; stderr: string; status: number } {
  const g = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', join(TOOLS, 'core', 'src', 'wst.ts'), 'gate', gate, '--stream', folder, '--priority', String(PRIORITY)],
    // windowsHide: the tick starts this run with no console, so a child without it opens a window on the owner's desktop (12/19).
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return { stdout: g.stdout ?? '', stderr: g.stderr ?? '', status: g.status ?? 1 };
}

export function parseOptions(argv: string[]): Options {
  const value = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const worktrees: Record<string, string> = {};
  argv.forEach((a, i) => { if (a === '--worktree') { const [short, folder] = (argv[i + 1] ?? '').split('='); if (short && folder) worktrees[short] = folder; } });
  return {
    vault: value('vault') ?? workVaultFolder(),
    state: value('state') ?? join(stateFolder(), 'nightly'),
    held: value('held') ?? outboxPath(),
    ref: value('ref'), repos: value('repos')?.split(','), gates: value('gates')?.split(','),
    worktrees, force: argv.includes('--force'), dryRun: argv.includes('--dry-run'),
  };
}

/** The night worktree: made detached at the ref the first night; a slot's stream.json is never replaced; a night worktree's is written each night, so `wst gate` runs it at priority 5 and with the processors owner.config gives a build now. */
function prepareWorktree(note: RepoNote, folder: string, commit: string, log: (l: string) => void): void {
  if (!existsSync(folder)) {
    log(`  making the night worktree ${folder}`);
    git(note.folder, ['worktree', 'add', '--detach', folder, commit]);
  } else {
    // --force: the night worktree holds nothing of anyone's. From 12/15 to 12/18 files git only thought changed (their line
    // endings) made a plain checkout refuse, and every night stopped here before knottyyoga's build, silently.
    git(folder, ['checkout', '--detach', '--force', '--quiet', commit]);
  }
  const streamFile = join(folder, 'stream.json');
  if (!existsSync(streamFile) || (JSON.parse(readFileSync(streamFile, 'utf8').replace(/^\uFEFF/, '')) as { slot?: string }).slot === 'night') {
    writeFileSync(streamFile, JSON.stringify({ name: 'night', slot: 'night', repo: note.name, priority: PRIORITY, repos: { [note.name]: folder }, honuwareCoDev: false, cpus: loadOwner().machine.cpus_per_build }, null, 2));
  }
}

function lockHash(folder: string): string {
  const lock = join(folder, 'package-lock.json');
  return existsSync(lock) ? createHash('sha256').update(readFileSync(lock)).digest('hex').slice(0, 16) : '';
}

export async function runNight(o: Options, log: (l: string) => void = console.log): Promise<number> {
  const now = o.now ?? (() => new Date());
  const statePath = join(o.state, 'windows.json');
  const state = readState(statePath);
  let failures = 0;
  const night = nightRepos(o.vault);
  // A run of some repos or gates, by hand, is only about those.
  for (const { gate, namedIn } of o.repos || o.gates ? [] : night.missing) {
    // As below: it's told where the owner looks, and every other gate still runs.
    const why = `the group nightly-win names ${gate}, and no note in ${join(o.vault, 'Repos')} has a script under a heading of that name`;
    failures++;
    log(`${gate} can't run: ${why}`);
    if (o.dryRun) continue;
    const note = readRepoNote(o.vault, namedIn);
    let commit = 'none';
    try { commit = git(note.folder, ['rev-parse', `${o.ref ?? note.main}^{commit}`]); } catch { /* the line is about the note, not a commit */ }
    appendNightResult(o.vault, { check: `${CHECK}: ${gate}`, repo: namedIn, commit, status: 'failed', summary: `couldn't run: ${why}.`, finding: "none, it's the repo note that needs a change." }, now());
    holdNotification(o.held, `Windows nightly ${gate}`, `Windows nightly: ${gate} couldn't run: ${why}.`, now());
  }
  const repos = night.repos.filter((r) => !o.repos || o.repos.some((x) => x === r.repo || x === r.short));
  for (const r of repos) {
    const note = readRepoNote(o.vault, r.repo);
    const folder = o.worktrees[note.short] ?? join(worktreesFolder(), note.short, 'night');
    const ref = o.ref ?? note.main;
    const commit = git(note.folder, ['rev-parse', `${ref}^{commit}`]);
    const short = commit.slice(0, 7);
    const choice = decide(state[r.repo], commit, o.force);
    log(`${r.repo} at ${ref} (${short}): ${choice.run ? 'run' : "didn't run"}: ${choice.why}`);
    if (!choice.run) {
      if (!o.dryRun) appendNightResult(o.vault, { check: CHECK, repo: r.repo, commit, status: "didn't run", summary: `${choice.why}.` }, now());
      continue;
    }
    const gates = r.gates.filter((g) => !o.gates || o.gates.includes(g));
    if (o.dryRun) { log(`  would run, at priority ${PRIORITY}, in ${folder}: ${gates.map((g) => `wst gate ${g}`).join(', then ')}`); continue; }
    try {
      prepareWorktree(note, folder, commit, log);
    } catch (e) {
      // The tick starts this run with no output to read: what stopped it goes where the owner looks, and the next repo still runs.
      const why = ((e as Error).message || String(e)).split(/\r?\n/).filter(Boolean).slice(0, 3).join(' ');
      failures++;
      log(`  couldn't run: ${why}`);
      appendNightResult(o.vault, { check: CHECK, repo: r.repo, commit, status: 'failed', summary: `couldn't run: ${why}` }, now());
      holdNotification(o.held, `Windows nightly ${r.repo}`, `Windows nightly: ${r.repo} couldn't run on ${short}: ${why.slice(0, 160)}`, now());
      continue;
    }
    if (r.ui && gates.some((g) => g.includes('ui-'))) {
      const ui = resolve(folder, r.ui);
      const hash = lockHash(ui);
      if (existsSync(join(ui, 'package.json')) && (!existsSync(join(ui, 'node_modules')) || state[r.repo]?.uiLock !== hash)) {
        log(`  npm ci in ${ui}`);
        const ci = spawnSync('cmd', ['/c', 'npm ci'], { cwd: ui, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
        if (ci.status !== 0) log(`  npm ci failed (exit ${ci.status}); the UI gate will say how`);
        else state[r.repo] = { ...state[r.repo], uiLock: hash };
      }
    }
    const runs: GateRun[] = [];
    for (const gate of gates) {
      log(`  wst gate ${gate} --stream ${folder} --priority ${PRIORITY}`);
      const g = (o.runGate ?? runGateThroughQueue)(gate, folder);
      const run = readGateOutput(gate, g.stdout, g.status, g.stderr);
      log(`  ${run.result}`);
      runs.push(run);
    }
    const failed = runs.filter((x) => x.failed);
    const notStarted = runs.filter((x) => !x.started);
    // With a gate that never started, the commit isn't done with: the next night runs it, moved or not.
    const repoState: RepoState = { ...state[r.repo], ...(notStarted.length ? {} : { lastRun: commit }), lastRunAt: now().toISOString() };
    const result: NightResult = { check: CHECK, repo: r.repo, commit, status: failed.length ? 'failed' : notStarted.length ? "didn't run" : 'passed', summary: runs.map((x) => x.result).join('; ') };
    if (notStarted.length) holdNotification(o.held, `Windows nightly ${r.repo}`, `Windows nightly: ${r.repo} wasn't all tested on ${short}: ${notStarted.map((x) => x.result).join('; ').slice(0, 200)}. The next night tries again.`, now());
    if (!failed.length) {
      if (!notStarted.length) repoState.lastGreen = commit;
    } else {
      failures++;
      const details: Record<string, string[]> = {};
      for (const x of failed) details[x.gate] = x.log && existsSync(x.log) ? failureDetails(readFileSync(x.log, 'utf8')) : [];
      const lastGreen = state[r.repo]?.lastGreen;
      const range = lastGreen ? [`${lastGreen}..${commit}`, '--max-count=30'] : [commit, '--max-count=10'];
      let commits: string[] = [];
      try { commits = git(folder, ['log', '--format=%H %s', ...range]).split(/\r?\n/).filter(Boolean).map((l) => `${l.slice(0, 40)} ${l.slice(41)}`); } catch { /* history unreadable: listed as none */ }
      const open = openItem(o.vault, `Windows nightly ${r.repo} `);
      if (open) {
        result.finding = `[[${open}]] (still open)`;
        log(`  ${open} is still open: not making another`);
      } else {
        const name = itemName(r.repo, now());
        createWorkItem({
          vault: o.vault, name, project: note.project, repo: r.repo, priority: ITEM_PRIORITY, queued: now(),
          plan: `**Plan:** none: the nightly Windows run on \`master\` failed (plan 6e.2, OQ-40). What failed is below.`,
          touches: `**Touches:** repos: ${r.repo} · hot files: none · migration: none · depends on: nothing`,
          body: failureSection(r.repo, commit, runs, details, commits.map((c) => `${c.slice(0, 7)} ${c.slice(41)}`), lastGreen),
        });
        result.finding = `[[${name}]]`;
        const first = Object.values(details).flat()[0];
        holdNotification(o.held, name, `Windows nightly: ${r.repo} failed on ${short}${first ? ` (${first.slice(0, 120)})` : ''}. Work item ${name}, ${ITEM_PRIORITY}.`, now());
        log(`  made the work item ${name} (${ITEM_PRIORITY})`);
      }
    }
    const written = appendNightResult(o.vault, result, now());
    log(`  Night report: ${written.entry}`);
    state[r.repo] = repoState;
    mkdirSync(o.state, { recursive: true });
    writeNote(statePath, JSON.stringify(state, null, 2));
  }
  return failures ? 1 : 0;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  runNight(parseOptions(process.argv.slice(2))).then((code) => { process.exitCode = code; }, (error) => { console.error((error as Error).message); process.exitCode = 2; });
}
