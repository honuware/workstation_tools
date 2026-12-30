// A whole item, from queued to completed, with each stage a real session's process: the runner, a stand-in claude that
// does the stage's part with git and wst, the queue's gates, and the kernel's push to a scratch bare remote. For the
// workflow scenarios of the six calls (six-calls-*.test.ts), which run it both ways of starting a stage.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect } from 'vitest';
import { claimsDir, readClaim } from '../claims.ts';
import type { Claim } from '../claims.ts';
import { readGateRows } from '../gates.ts';
import { getItem, num, prop } from '../items.ts';
import type { Item } from '../items.ts';
import { parseArgs } from '../kernel.ts';
import { dispatchAgent } from '../state.ts';
import { ownerAlive, setProperties } from '../vault.ts';
import { makeWorld, writeItemNote } from './world.ts';
import type { World } from './world.ts';

export const ITEM = 'Greeting 1';
export const BRANCH = 'claude/ky/greeting-1';
const WST = path.join(import.meta.dirname, '..', 'wst.ts');
const NODE = ['--no-warnings', '--experimental-strip-types', WST];

/** The world, with two gates that really look: they pass only when greeting.txt says hi, each with its own count. */
export function greetingWorld(): World {
  const w = makeWorld({ gates: 'app-item' });
  const note = path.join(w.vault, 'Repos', 'app.md');
  // Ports nothing real uses, as item.test.ts does.
  const text = fs.readFileSync(note, 'utf8').replace('server_port: 18080', 'server_port: 28081').replace('ng_serve_port: 4200', 'ng_serve_port: 24200')
    .replace('main_branch: master', 'main_branch: master\nhost: github');
  // This platform's script only: with both, the queue here takes the Windows one wherever it runs.
  const script = (tests: number): string[] => (process.platform === 'win32'
    ? ['```bat', '@echo off', 'findstr /b "hi" greeting.txt >nul || (echo [  FAILED  ] 1 test, listed below:& echo [  FAILED  ] Greeting.SaysHi& echo [==========] 1 tests from 1 test suite ran. ^(1 ms total^)& exit /b 1)', `echo [==========] ${tests} tests from 1 test suite ran. (1 ms total)`, `echo [  PASSED  ] ${tests} tests.`, '```']
    : ['```sh', `if ! grep -q '^hi' greeting.txt; then echo '[  FAILED  ] 1 test, listed below:'; echo '[  FAILED  ] Greeting.SaysHi'; echo '[==========] 1 tests from 1 test suite ran. (1 ms total)'; exit 1; fi`, `echo '[==========] ${tests} tests from 1 test suite ran. (1 ms total)'`, `echo '[  PASSED  ] ${tests} tests.'`, '```']);
  const gate = (name: string, tests: number): string[] => ['', `#### ${name}`, '', ...script(tests), ''];
  fs.writeFileSync(note, [text, '### The gates', '', '| Gate | Result label | Notes |', '|---|---|---|', '| `app-win` | `app Windows` | |', '| `app-linux` | `app Linux` | |', ...gate('app-win', 3), ...gate('app-linux', 4)].join('\n'));
  writeItemNote(w, ITEM, { walkthrough: 'none' });
  standIn(w);
  process.env.WST_NO_START = '';
  return w;
}

/** What each stage's session does. `more` replaces a stage's part (the body of a function), for a scenario's own. */
export function standIn(w: World, more: Record<string, string> = {}): void {
  const stages: Record<string, string> = {
    build: `
      git('checkout', '-q', ...(git('branch', '--list', branch) ? [branch] : ['-b', branch, prop('base_commit')]));
      fs.writeFileSync('greeting.txt', 'hi\\n');
      git('commit', '-q', '-am', 'Say hi');
      edit(doc, (t) => t.replace('- [ ] Change it.', '- [x] Change it. *As built:* greeting.txt says hi.'));
      section('Hand-over', '**Build, 12/30/2026:** the greeting says hi (7.9 "Change it").');
      must('gate', 'app-item');
      must('requestReview');`,
    review: `
      fs.writeFileSync(path.join(run, 'findings.md'), 'Nothing found.\\n');
      must('submitReview', '--findings-file', path.join(run, 'findings.md'));`,
    merge: `
      git('checkout', '-q', '--detach', 'master');
      git('merge', '-q', '--no-ff', '-m', 'Merge ' + branch, branch);
      must('gate', 'app-item');
      const merge = git('rev-parse', 'HEAD');
      const lines = wst('getGateResults', '--commit', 'HEAD').stdout.split(/\\r?\\n/).filter((l) => /passed/.test(l)).map((l) => '  - ' + l.trim().replace(/^.*?\\): /, ''));
      const d = new Date();
      const link = 'obsidian://open?vault=' + encodeURIComponent(path.basename(${JSON.stringify(w.vault)})) + '&file=' + encodeURIComponent(e.WST_ITEM);
      const summary = ['**Completed ' + (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear() + '** (' + e.WST_ITEM + ', merged as \`' + merge.slice(0, 7) + "\`; [the work item's note](" + link + ')):',
        '- Built: The greeting says hi (7.9 "Change it")', '- Choices made without asking: none.', '- Code review: none.', '- Your tweaks: none.', '- Gates on the merged tree:', ...lines].join('\\n');
      edit(doc, (t) => t.replace('\\n\\n## Phase 7.10', '\\n\\n' + summary + '\\n\\n## Phase 7.10'));
      git('-C', repo, 'merge', '-q', '--ff-only', merge);
      must('submitMerge');`,
    ci: `
      const pushed = prop('pushed_commit');
      say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'gh run list --commit ' + pushed + ' --json databaseId,status,conclusion' } }] } });
      section('CI', '- 12/30/2026 3:10 PM · [pipeline 1](https://ci.invalid/runs/1) · green');
      git('-C', repo, 'branch', '-q', '-D', branch);
      must('submitCi', '--state', 'green');`,
    ...more,
  };
  const file = path.join(w.root, 'stand-in-claude.mjs');
  fs.writeFileSync(file, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { spawnSync } from 'node:child_process';",
    "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
    "fs.readFileSync(0, 'utf8');",
    'const e = process.env;',
    `const branch = ${JSON.stringify(BRANCH)}, doc = ${JSON.stringify(w.doc)}, repo = ${JSON.stringify(w.repo)}, root = ${JSON.stringify(w.root)}, run = e.WST_RUN;`,
    "const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
    `const wst = (...a) => { const r = spawnSync(process.execPath, [...${JSON.stringify(NODE)}, ...a], { encoding: 'utf8', env: e, windowsHide: true }); fs.appendFileSync(path.join(root, 'said.jsonl'), JSON.stringify({ stage: e.WST_STAGE, wst: a, code: r.status, out: r.stdout + r.stderr }) + '\\n'); return r; };`,
    "const end = () => { say({ type: 'result', subtype: 'success', num_turns: 3, total_cost_usd: 0 }); process.exit(0); };",
    // A refused closer ends the session, as its budget would; the scenario then sees what became of the item.
    "const must = (...a) => { if (wst(...a).status) end(); };",
    "const git = (...a) => { const r = spawnSync('git', a, { encoding: 'utf8', windowsHide: true }); if (r.status) throw new Error('git ' + a.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };",
    `const note = () => ['Active', 'Queued', 'For you'].map((f) => path.join(${JSON.stringify(w.vault)}, f, e.WST_ITEM + '.md')).find((f) => fs.existsSync(f));`,
    "const prop = (k) => new RegExp('^' + k + ': *\"?([^\"\\\\r\\\\n]*)', 'm').exec(fs.readFileSync(note(), 'utf8'))?.[1] ?? '';",
    "const edit = (f, change) => fs.writeFileSync(f, change(fs.readFileSync(f, 'utf8')));",
    "const section = (h, body) => edit(note(), (t) => { const re = new RegExp('(^## ' + h + '\\\\r?\\\\n)([\\\\s\\\\S]*?)(?=^## |(?![\\\\s\\\\S]))', 'm'); return re.test(t) ? t.replace(re, (m, a) => a + '\\n' + body + '\\n\\n') : t + '\\n## ' + h + '\\n\\n' + body + '\\n'; });",
    'const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
    `const stages = {${Object.entries(stages).map(([name, body]) => `${JSON.stringify(name)}: () => {${body}\n}`).join(',\n')}};`,
    'try { stages[e.WST_STAGE]?.(); } catch (x) { process.stderr.write(String(x.stack)); }',
    'end();',
  ].join('\n'));
  process.env.WST_CLAUDE = file;
}

const breathe = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Starts the item's next stage as the dispatcher does. Returns its runner's process id. */
export function start(...more: string[]): number {
  const out = dispatchAgent(parseArgs([ITEM, ...more])).join('\n');
  const pid = Number(/\(runner (\d+)\)/.exec(out)?.[1]);
  if (!pid) throw new Error(`No session started: ${out}`);
  return pid;
}

/** Waits for a runner's process to go, which is after its last write, without holding the test's worker. */
export async function ended(pid: number): Promise<void> {
  for (const until = Date.now() + 120_000; ownerAlive(pid, undefined); await breathe(100)) {
    if (Date.now() > until) throw new Error(`The runner ${pid} didn't end in 2 minutes.`);
  }
}

export async function until(what: string, there: () => boolean): Promise<void> {
  for (const stop = Date.now() + 60_000; !there(); await breathe(50)) if (Date.now() > stop) throw new Error(`${what} didn't happen in a minute.`);
}

/** The owner signs it off. */
export function signOff(): void {
  const file = getItem(ITEM).path;
  fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { signed_off: true }));
}

/** `wst` as a process of its own: a session's of `stage` when one is named, under `claim` when there is one. */
export function wst(cwd: string, as: { stage?: string; run?: string; claim?: number }, ...argv: string[]): { code: number; out: string } {
  const env = { ...process.env, WST_ITEM: as.stage ? ITEM : '', WST_STAGE: as.stage ?? '', WST_RUN: as.run ?? '', WST_CLAIM: as.claim ? String(as.claim) : '' };
  const r = spawnSync(process.execPath, [...NODE, ...argv], { cwd, encoding: 'utf8', env, windowsHide: true });
  return { code: r.status ?? -1, out: r.stdout + r.stderr };
}

/** Every wst call the stand-in made, and what it was told. */
export function said(w: World): { stage: string; wst: string[]; code: number; out: string }[] {
  const file = path.join(w.root, 'said.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
}

const COUNTS = ['attempts', 'gate_runs', 'resumes', 'judge_sendbacks', 'review_rounds', 'ci_checks', 'findings'];
/** Where the item is, with every count the kernel keeps of it. */
export const standing = (item: Item): Record<string, unknown> => ({
  status: prop(item, 'status'), stage: prop(item, 'stage'), stage_state: prop(item, 'stage_state'), slot: prop(item, 'slot'), ...Object.fromEntries(COUNTS.map((c) => [c, num(item, c)])),
});

/** For a failing check's message: what the last run's session and the stand-in said. */
export const why = (w: World): string => {
  const run = prop(getItem(ITEM), 'run');
  const files = ['end.json', 'session.stderr.txt'].map((f) => path.join(run, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8'));
  return [...files, ...said(w).slice(-4).map((s) => JSON.stringify(s))].join('\n');
};

/** For an afterEach: the environment as makeWorld's tests expect it. */
export function tidy(): void {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
  for (const k of ['WST_SIX_CALLS', 'WST_CLAUDE', 'WST_CLAIM']) delete process.env[k];
  process.env.WST_NO_START = '1';
}

// ---------------------------------------------------------------- the whole way

export const STAGES = ['build', 'review', 'merge', 'ci'] as const;
/** The setting when a stage starts, and what it's changed to while the stage's session runs. */
export type Way = Record<(typeof STAGES)[number], [string, string]>;
export const always = (setting: string): Way => ({ build: [setting, setting], review: [setting, setting], merge: [setting, setting], ci: [setting, setting] });

/** The claims that are over, in order. */
export const closed = (): Claim[] => {
  const dir = path.join(claimsDir(), 'closed');
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => readClaim(Number(f.replace('.json', '')))!).sort((a, b) => a.number - b.number) : [];
};

export interface Told { w: World; after: Record<string, unknown>; gates: unknown[]; verdicts: Record<string, string[]>; pushed: string[] }

/** The item from queued to completed. Returns what the kernel recorded of it, without what differs by the clock. */
export async function wholeWay(way: Way): Promise<Told> {
  const w = greetingWorld();
  const after: Record<string, unknown> = {};
  const verdicts: Record<string, string[]> = {};
  for (const stage of STAGES) {
    if (stage === 'merge') signOff();
    process.env.WST_SIX_CALLS = way[stage][0];
    const pid = start();
    const run = prop(getItem(ITEM), 'run');
    expect(path.basename(run)).toMatch(new RegExp(`-${stage}-1$`));
    expect(JSON.parse(fs.readFileSync(path.join(run, 'session.json'), 'utf8')).claim !== undefined, `${stage} under a claim`).toBe(way[stage][0] === '2');
    process.env.WST_SIX_CALLS = way[stage][1];
    await ended(pid);
    const item = getItem(ITEM);
    const next = { build: 'review', review: 'review', merge: 'ci', ci: 'ci' }[stage];
    expect(prop(item, 'stage'), `after ${stage}: ${why(w)}`).toBe(next);
    expect(prop(item, 'stage_state'), `after ${stage}: ${why(w)}`).not.toBe('running');
    after[stage] = standing(item);
    verdicts[stage] = fs.readFileSync(path.join(run, 'verdicts.jsonl'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)).map((v) => `${v.id} ${v.ok}`);
  }
  // By the commit's place in the item's story, as its name holds the time.
  const commits = [...new Set(readGateRows(ITEM).map((r) => r.commit))];
  const gates = readGateRows(ITEM).map((r) => ({ gate: r.gate, passed: r.passed, line: r.line, branch: r.branch, commit: commits.indexOf(r.commit), reportedBy: r.reportedBy }));
  return { w, after, gates, verdicts, pushed: w.git(w.remote, 'log', '--topo-order', '--format=%s', 'master').split('\n') };
}
