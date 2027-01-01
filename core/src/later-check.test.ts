// A judge's third and later checks of a criterion hold the stage to what was named and what changed since (Mason, 12/23:
// Video W11 was sent back six times, each time for other small gaps in code that hadn't changed).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDoneWhen } from './criteria.ts';
import type { Item } from './items.ts';
import { earlierChecks, judgeVerdict, runJudge, seenGaps } from './validator.ts';
import type { StageContext, Verdict } from './validator.ts';

let root = '';
let repo = '';
const saved: Record<string, string | undefined> = {};
const ENV = ['WORKSTATION_TOOLS_STATE', 'WORKSTATION_WORK_VAULT', 'WST_CLAUDE', 'WST_JUDGE'];
const c = parseDoneWhen('## Done when\n- C7 *(judge)* Every changed behaviour has a test.')[0];
const at = '2026-12-23T20:00:00';

const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' }).trim();
function commit(file: string): string {
  fs.writeFileSync(path.join(repo, file), `${file}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', file);
  return git('rev-parse', 'HEAD');
}
const judged = (ok: boolean, why = '', head = '', id = 'C7'): Record<string, unknown> => ({ at, closer: 'requestReview', id, kind: 'judge', ok, why, ...(head ? { head } : {}) });
/** A run folder of Toy 1's, as the kernel leaves it. */
function runFolder(n: number, verdicts: Record<string, unknown>[], start: Record<string, unknown> = {}): string {
  const dir = path.join(root, 'state', 'runs', '2026-12-23', `toy-1-build-${n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'start.json'), JSON.stringify({ item: 'Toy 1', stage: 'build', at: `2026-12-23T1${n}:00:00`, ...start }));
  fs.writeFileSync(path.join(dir, 'verdicts.jsonl'), verdicts.map((v) => `${JSON.stringify(v)}\n`).join(''));
  return dir;
}
/** Asks a judge that answers `says`; what it was asked, and its verdict. */
function ask(run: string, base: string, says = 'VERDICT: pass', criterion = c): { asked: string; verdict: Verdict } {
  const seen = path.join(root, 'stdin.txt');
  const fake = path.join(root, 'fake-claude.mjs');
  fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, 'utf8'));\nprocess.stdout.write(${JSON.stringify(`${says}\n`)});\n`);
  process.env.WST_CLAUDE = fake;
  const prompt = path.join(root, 'prompt.md');
  fs.writeFileSync(prompt, '# Build\n');
  const note = path.join(root, 'Toy 1.md');
  fs.writeFileSync(note, '# Toy 1\n');
  const ctx: StageContext = { item: { name: 'Toy 1', path: note, props: {} } as unknown as Item, stage: 'build', closer: 'requestReview', promptFile: prompt, run, folder: repo, values: { base_commit: base }, conditions: new Set() };
  const verdict = runJudge(criterion, ctx, []);
  return { asked: fs.readFileSync(seen, 'utf8'), verdict };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-later-check-'));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.WORKSTATION_TOOLS_STATE = path.join(root, 'state');
  process.env.WORKSTATION_WORK_VAULT = path.join(root, 'vault');
  delete process.env.WST_JUDGE;
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git('init', '-q');
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a judge that ends without a verdict', () => {
  /** Asks a judge that gives these answers, one a time; how often it was asked, and the verdict. */
  function askInTurn(...answers: string[]): { times: number; verdict: Verdict } {
    const count = path.join(root, 'count.txt');
    fs.writeFileSync(count, '');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.readFileSync(0);\nconst n = fs.readFileSync(${JSON.stringify(count)}, 'utf8').length;\nfs.appendFileSync(${JSON.stringify(count)}, 'x');\nprocess.stdout.write(${JSON.stringify(answers)}[n] ?? 'asked too often');\n`);
    process.env.WST_CLAUDE = fake;
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Build\n');
    const verdict = runJudge(c, { item: null, stage: 'build', closer: 'requestReview', promptFile: prompt, run: runFolder(1, []), folder: '', values: {}, conditions: new Set() }, []);
    return { times: fs.readFileSync(count, 'utf8').length, verdict };
  }
  const silent = 'Error: Reached max turns (20)';

  it('is asked once more, and that answer counts, pass or fail', () => {
    expect(askInTurn(silent, 'VERDICT: pass')).toMatchObject({ times: 2, verdict: { ok: true } });
    expect(askInTurn(silent, 'VERDICT: fail: no test')).toMatchObject({ times: 2, verdict: { ok: false, why: 'no test' } });
  });
  it('still refuses when the second one gives none either', () => {
    const { times, verdict } = askInTurn(silent, silent, 'VERDICT: pass');
    expect(times).toBe(2);
    expect(verdict.ok).toBe(false);
    expect(verdict.why).toMatch(/didn't answer with a verdict line/);
  });
  it('is never asked again after a real verdict', () => {
    expect(askInTurn('VERDICT: fail: no test', 'VERDICT: pass')).toMatchObject({ times: 1, verdict: { ok: false, why: 'no test' } });
  });
});

describe('a criterion about the diff since the stage started', () => {
  const c5 = parseDoneWhen('## Done when\n- C5 *(judge)* The diff since the stage started does what the ticked lines ask, and nothing they don\'t.')[0];

  it("gives the judge the stage's own diff beside the whole one (A12's tweaks, 12/29)", () => {
    const base = commit('base.txt');
    const head = commit('before.txt');
    const run = runFolder(1, [], { head });
    commit('tweak.txt');
    expect(ask(run, base, undefined, c5).asked).toContain('stage.patch`');
    const own = fs.readFileSync(path.join(run, 'evidence', 'stage.patch'), 'utf8');
    expect(own).toContain('tweak.txt');
    expect(own).not.toContain('before.txt');
    expect(fs.readFileSync(path.join(run, 'evidence', 'diff.patch'), 'utf8')).toContain('before.txt');
  });

  it("gives none to another criterion, or when a rebase left the stage's start behind", () => {
    const base = commit('base.txt');
    const head = commit('before.txt');
    const other = runFolder(1, [], { head });
    ask(other, base);
    expect(fs.existsSync(path.join(other, 'evidence', 'stage.patch'))).toBe(false);
    git('reset', '-q', '--hard', base);
    commit('other.txt');
    const rebased = runFolder(2, [], { head });
    ask(rebased, base, undefined, c5);
    expect(fs.existsSync(path.join(rebased, 'evidence', 'stage.patch'))).toBe(false);
  });
});

describe('a later check of a criterion', () => {
  it('searches the whole diff twice, then what was named and what changed since the last check', () => {
    const base = commit('base.txt');
    const first = commit('one.txt');
    const second = commit('two.txt');
    const run = runFolder(1, []);
    expect(ask(run, base).asked).not.toContain('A later check');
    expect(ask(run, base).asked).not.toContain('What the first check named');
    runFolder(1, [judged(false, 'no test of one', first)]);
    const again = ask(run, base).asked;
    expect(again).not.toContain('A later check');
    // MB C1, 12/24: the second check left out gaps the first had named, and the later ones sent the stage back for them.
    expect(again).toContain('## What the first check named');
    expect(again).toContain('> no test of one');
    runFolder(1, [judged(true, '', first), judged(false, 'y', '', 'C8')]);
    expect(ask(run, base).asked).not.toContain('What the first check named');
    runFolder(1, [judged(false, 'no test of one', first)]);

    // The second check was in the stage's next run: its rounds count together.
    const next = runFolder(2, [judged(false, 'no test of two', second)]);
    commit('three.txt');
    const { asked, verdict } = ask(next, base);
    expect(asked).toContain('## A later check');
    expect(asked).toContain('checked 2 times');
    const since = fs.readFileSync(path.join(next, 'evidence', 'since.patch'), 'utf8');
    expect(since).toContain('three.txt');
    expect(since).not.toContain('two.txt');
    expect(fs.readFileSync(path.join(next, 'evidence', 'diff.patch'), 'utf8')).toContain('one.txt');
    expect(fs.readFileSync(path.join(next, 'evidence', 'earlier-C7.md'), 'utf8')).toBe('1. no test of one\n2. no test of two');
    expect(verdict).toMatchObject({ ok: true, head: git('rev-parse', 'HEAD') });
  });

  it('says so when no code changed since the last check, rather than leave an empty patch unexplained (Helpdesk 6h, 1/1/2027)', () => {
    const base = commit('base.txt');
    const first = commit('one.txt');
    const second = commit('two.txt');
    const run = runFolder(1, [judged(false, 'no test of one', first), judged(true, '', second), judged(false, 'x', second, 'C8')]);
    const { asked } = ask(run, base);
    expect(fs.readFileSync(path.join(run, 'evidence', 'since.patch'), 'utf8')).toBe('');
    expect(asked).toContain('## A later check');
    expect(asked).toContain(`nothing in the code. The last check was of ${second.slice(0, 7)}`);
    expect(asked).toContain('What the earlier checks named');
    expect(asked).not.toContain('Check all of it');
    commit('three.txt');
    const changed = ask(run, base).asked;
    expect(changed).toContain('Check all of it, as strictly as a first check would');
    expect(changed).not.toContain('nothing in the code');
  });

  it("searches the whole diff when it can't tell what changed since", () => {
    const base = commit('base.txt');
    const old = commit('one.txt');
    expect(ask(runFolder(1, [judged(false, 'a'), judged(false, 'b')]), base).asked).not.toContain('A later check');
    // A rebase left the judged commit behind.
    git('reset', '-q', '--hard', base);
    commit('other.txt');
    const { asked } = ask(runFolder(1, [judged(false, 'a', old), judged(false, 'b', old)]), base);
    expect(asked).not.toContain('A later check');
    expect(asked).not.toContain('{later_check}');
  });

  it("counts only this item's checks in this stage since it last closed, and no answer that wasn't a verdict", () => {
    runFolder(1, [judged(false, 'before the close'), judged(true, '', '', 'C8'), judged(true), judged(true, '', '', 'C8')]);
    runFolder(2, [judged(false, 'mine'), { at, id: 'C1', kind: 'command', ok: true, why: '' }, judged(true, '', '', 'C8'), judged(false, "the judge didn't answer with a verdict line (no output)"), judged(false, 'x', '', 'C8')]);
    runFolder(3, [judged(false, "another stage's")], { stage: 'fix' });
    runFolder(4, [judged(false, "another item's")], { item: 'Toy 2' });
    expect(earlierChecks('Toy 1', 'build', 'C7').map((v) => v.why)).toEqual(['mine']);
    // Passed, while another criterion sent the stage back: a check of it all the same.
    runFolder(5, [judged(true), judged(false, 'y', '', 'C8')]);
    expect(earlierChecks('Toy 1', 'build', 'C7').map((v) => v.ok)).toEqual([false, true]);
  });
});

describe('a small gap a later check passes', () => {
  it('is a pass with its gaps, and a fail stays a fail', () => {
    expect(judgeVerdict(c, 'VERDICT: pass; also seen: no test of a tooltip (a.cpp)', '')).toMatchObject({ ok: true, why: '', seen: 'no test of a tooltip (a.cpp)' });
    expect(judgeVerdict(c, 'VERDICT: pass', '')).toEqual({ id: 'C7', kind: 'judge', ok: true, why: '' });
    expect(judgeVerdict(c, 'VERDICT: fail: no test; also seen: more', '')).toMatchObject({ ok: false, why: 'no test; also seen: more' });
    expect(judgeVerdict(c, 'VERDICT: pass, mostly', '').ok).toBe(false);
  });

  it('is listed once for the review', () => {
    const run = runFolder(1, [{ ...judged(true), seen: 'no test of a tooltip' }, { ...judged(true), seen: 'no test of a tooltip' }, judged(true)]);
    expect(seenGaps(run)).toBe('- no test of a tooltip');
    expect(seenGaps(runFolder(2, [judged(true)]))).toBe('');
    expect(seenGaps('')).toBe('');
  });
});
