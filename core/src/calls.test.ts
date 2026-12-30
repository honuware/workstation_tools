// The orchestrator's answers to the six calls (calls.ts; Workflow.md § The six calls): who gets which stage, what a
// number that's over is told, what a worker may send, and what becomes of a stage whose worker goes.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answer, askFor, byCalls, claimsReport, replaceClaims, takeBackLate, workers } from './calls.ts';
import type { Answer, Call, Work, WorkerInfo } from './calls.ts';
import { claimsDir, closeClaim, openClaims, readClaim } from './claims.ts';
import { readGateRows } from './gates.ts';
import { getItem, list, num, prop } from './items.ts';
import { parseArgs } from './kernel.ts';
import { resultsLog, rulesDir, workflowDir } from './paths.ts';
import { dispatchAgent, prepareSlot } from './state.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { inZone } from './testing/zone.ts';
import { readText, setProperties } from './vault.ts';

let w: World;
const NOW = new Date();
const later = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);
const LAPTOP: WorkerInfo = { name: 'laptop', slots: { app: ['a', 'b'] }, merges: false, memoryGB: 16, docker: true };
const PC: WorkerInfo = { name: 'pc', slots: { app: ['a', 'b', 'c'] }, merges: true, memoryGB: 64, docker: true };

/** The setting six_calls (or another whole-number budget), in a copy of the workflow folder. */
function setBudget(name: string, value: number): void {
  // A folder of its own each time: the kernel reads one once (definitions.ts).
  const dir = path.join(w.root, `workflow-${name}-${value}`);
  fs.cpSync(workflowDir(), dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(new RegExp(`(\\| \`${name}\` \\| )\\d+ \\|`), `$1${value} |`));
  process.env.WST_WORKFLOW_DIR = dir;
}

const ok = (a: Answer): Extract<Answer, { ok: true }> => {
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return a as Extract<Answer, { ok: true }>;
};
const refused = (a: Answer): Extract<Answer, { ok: false }> => {
  expect(a.ok, JSON.stringify(a)).toBe(false);
  return a as Extract<Answer, { ok: false }>;
};
const join = (worker: WorkerInfo): void => void ok(answer({ call: 'join', worker, holding: [] }, NOW));
const ask = (item: string, ...more: string[]): void => askFor(item, parseArgs([item, ...more]), NOW);
/** The laptop joins, asks for the item, and gets it. */
function claimed(item: string, worker = LAPTOP): Work {
  join(worker);
  ask(item);
  const a = ok(answer({ call: 'claim', worker: worker.name, holding: [] }, NOW));
  expect(a.work, JSON.stringify(a)).toBeDefined();
  return a.work!;
}

/** Everything a refused call may not change: every note, and the state folder with the claims, runs and results. */
function everything(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const root of [w.vault, w.state]) {
    for (const f of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const full = path.join(root, f);
      if (fs.statSync(full).isFile() && !/\.lock$/.test(f)) out[full] = fs.readFileSync(full, 'utf8');
    }
  }
  return out;
}

beforeEach(() => {
  w = makeWorld({ gates: 'app-item' });
  writeItemNote(w, 'Beta 1', { rank: 1 });
});
afterEach(() => {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
  for (const k of ['WST_SIX_CALLS', 'WST_CLAIM', 'WST_WORKFLOW_DIR']) delete process.env[k];
});

describe('the setting', () => {
  it('is on the present way as it comes: no item starts through the calls, marked or not', () => {
    writeItemNote(w, 'Beta 2', { six_calls: true });
    expect(byCalls(getItem('Beta 1'))).toBe(false);
    expect(byCalls(getItem('Beta 2'))).toBe(false);
    dispatchAgent(parseArgs(['Beta 2']));
    expect(getItem('Beta 2').props).toMatchObject({ stage: 'build', stage_state: 'running' });
    expect(fs.existsSync(claimsDir())).toBe(false);
  });

  it('at 1 takes the items marked for it, and at 2 every one', () => {
    writeItemNote(w, 'Beta 2', { six_calls: true });
    setBudget('six_calls', 1);
    expect([byCalls(getItem('Beta 1')), byCalls(getItem('Beta 2'))]).toEqual([false, true]);
    dispatchAgent(parseArgs(['Beta 1']));
    expect(openClaims()).toEqual([]);
    dispatchAgent(parseArgs(['Beta 2']));
    expect(openClaims().map((c) => c.item)).toEqual(['Beta 2']);
    setBudget('six_calls', 2);
    expect(byCalls(getItem('Beta 1'))).toBe(true);
  });
});

describe('join and claim', () => {
  it('give the chosen stage with all a worker needs, and write it down with its number and time limit', () => {
    process.env.WST_NO_START = '';
    const work = claimed('Beta 1');
    expect(work).toMatchObject({ claim: 1, item: 'Beta 1', stage: 'build', resume: false, host: '', slot: { repo: 'app', slot: 'a', branch: 'claude/ky/beta-1' }, limits: { maxTurns: expect.any(Number), maxSpendUsd: expect.any(Number) } });
    expect(work.rules).toBe(readText(path.join(rulesDir(), 'guard.md')));
    expect(work.brief).toMatch(/Beta 1/);
    expect(work.brief).not.toMatch(/\{(item|doc|branch|run)\}/);
    expect(getItem('Beta 1').props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'running', slot: 'a', run: work.run });
    const claim = readClaim(1)!;
    expect(claim).toMatchObject({ worker: 'laptop', item: 'Beta 1', stage: 'build', run: work.run, slot: 'a', state: 'open', until: work.until });
    expect(new Date(claim.until).getTime() - new Date(claim.at).getTime()).toBe(15 * 60_000);
    // It's taken: there's nothing more, for anyone.
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [1] }, NOW))).toEqual({ ok: true, lines: ['nothing now'], settled: [] });
  });

  it('refuse a worker that never joined, and keep what each said of itself', () => {
    ask('Beta 1');
    expect(refused(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW))).toEqual({ ok: false, why: "laptop hasn't joined.", over: [] });
    join(LAPTOP);
    join(PC);
    expect(workers()).toMatchObject({ laptop: { memoryGB: 16, merges: false }, pc: { slots: { app: ['a', 'b', 'c'] } } });
  });

  it("leave what doesn't suit the worker for another: its slots, and merges", () => {
    join({ ...LAPTOP, slots: { app: [] } });
    ask('Beta 1');
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW))).toMatchObject({ lines: ['nothing now'], settled: [] });
    expect(getItem('Beta 1').props.status).toBe('queued');
    join(PC);
    expect(ok(answer({ call: 'claim', worker: 'pc', holding: [] }, NOW)).work?.item).toBe('Beta 1');

    w.git(w.repo, 'branch', 'claude/ky/beta-2');
    writeItemNote(w, 'Beta 2', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', signed_off: true, branch: 'claude/ky/beta-2', base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'For you');
    join(LAPTOP);
    ask('Beta 2');
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW)).work).toBeUndefined();
    expect(getItem('Beta 2').props.status).toBe('for-you');
  });

  it.each(['merge', 'ci'])("leave a %s that waits to start again for the machine that pushes", (stage) => {
    w.git(w.repo, 'branch', 'claude/ky/beta-2');
    writeItemNote(w, 'Beta 2', { status: 'active', stage, stage_state: 'pending', signed_off: true, branch: 'claude/ky/beta-2', base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'Active');
    join({ ...LAPTOP, slots: { app: ['a', 'b', 'c'] } });
    ask('Beta 2');
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW))).toMatchObject({ lines: ['nothing now'], settled: [] });
    expect(getItem('Beta 2').props.stage_state).toBe('pending');
    join(PC);
    expect(ok(answer({ call: 'claim', worker: 'pc', holding: [] }, NOW)).work).toMatchObject({ item: 'Beta 2', stage });
  });

  it('say what became of one that needs no worker after all: a resume past the limit blocks the item', () => {
    const work = claimed('Beta 1');
    fs.writeFileSync(path.join(work.run, 'session.json'), JSON.stringify({ stage: 'build', item: 'Beta 1', started: 'x' }));
    fs.writeFileSync(path.join(work.run, 'end.json'), JSON.stringify({ interrupted: true }));
    fs.writeFileSync(getItem('Beta 1').path, setProperties(readText(getItem('Beta 1').path), { resumes: 3 }));
    ask('Beta 1', '--resume');
    const a = ok(answer({ call: 'claim', worker: 'laptop', holding: [1] }, NOW));
    expect(a.work).toBeUndefined();
    expect(a.settled).toEqual([{ item: 'Beta 1', lines: ['Beta 1 is blocked: the build stage stopped 3 times.'], refused: false }]);
    expect(getItem('Beta 1').props.status).toBe('blocked');
  });

  it("settle what can't start after all, and go on to the next", () => {
    writeItemNote(w, 'Beta 2', {});
    writeItemNote(w, 'Beta 3', { status: 'active', stage: 'build', stage_state: 'running', run: 'x' }, 'Active');
    join(LAPTOP);
    askFor('Beta 3', parseArgs(['Beta 3']), later(-2));
    askFor('Beta 2', parseArgs(['Beta 2']), later(-1));
    const a = ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW));
    expect(a.settled).toEqual([{ item: 'Beta 3', lines: [expect.stringMatching(/already running/)], refused: true }]);
    expect(a.work?.item).toBe('Beta 2');
  });

  it("forget a choice nobody took in a claim's time: it's out of date", () => {
    join(LAPTOP);
    askFor('Beta 1', parseArgs(['Beta 1']), later(-16));
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, NOW)).work).toBeUndefined();
    expect(fs.readdirSync(path.join(claimsDir(), 'asked'))).toEqual([]);
  });
});

describe('an old claim number', () => {
  /** Every call that changes something, made under claim `n` by `worker`. */
  const calls = (n: number, worker: WorkerInfo): Record<string, Call> => ({
    join: { call: 'join', worker: { ...worker, memoryGB: 1 }, holding: [n] },
    claim: { call: 'claim', worker: worker.name, holding: [n] },
    'still here': { call: 'here', worker: worker.name, claim: n },
    command: { call: 'command', worker: worker.name, claim: n, argv: ['requestReview'] },
    upload: { call: 'upload', worker: worker.name, claim: n, files: [{ area: 'run', name: 'session.jsonl', data: 'eA==' }], gates: [{ gate: 'app-win', commit: 'abcdef1', passed: true, line: 'app-win: 1 passed' }] },
    finish: { call: 'finish', worker: worker.name, claim: n, reason: 'done' },
    'give up': { call: 'give-up', worker: worker.name, claim: n, how: 'not-started', reason: 'no room' },
  });
  const NAMES = ['join', 'claim', 'still here', 'command', 'upload', 'finish', 'give up'];

  it.each(NAMES)('is refused by %s, which changes nothing', (name) => {
    claimed('Beta 1');
    writeItemNote(w, 'Beta 2', {});
    ask('Beta 2');
    // Taken back, and the stage is another worker's now, in the same item.
    expect(takeBackLate(later(16))).toHaveLength(1);
    askFor('Beta 1', parseArgs(['Beta 1']), later(16));
    join(PC);
    const again = ok(answer({ call: 'claim', worker: 'pc', holding: [] }, later(16))).work!;
    expect(again.claim).toBe(2);
    const before = everything();
    const a = refused(answer(calls(1, LAPTOP)[name], later(17)));
    expect(a.over).toEqual([1]);
    expect(a.why).toMatch(/^Claim 1 \(Beta 1's build\) is over: laptop wasn't heard from after /);
    expect(everything()).toEqual(before);
  });

  it.each(NAMES)("is refused by %s from a worker whose claim it isn't", (name) => {
    claimed('Beta 1');
    join(PC);
    const before = everything();
    expect(refused(answer(calls(1, PC)[name], NOW))).toMatchObject({ over: [1], why: "Claim 1 is laptop's, not pc's." });
    expect(everything()).toEqual(before);
  });

  it('is named alone when others in the same call hold', () => {
    claimed('Beta 1');
    writeItemNote(w, 'Beta 2', {});
    ask('Beta 2');
    expect(ok(answer({ call: 'claim', worker: 'laptop', holding: [1] }, NOW)).work?.claim).toBe(2);
    closeClaim(readClaim(1)!, 'replaced', 'started again');
    expect(refused(answer({ call: 'join', worker: LAPTOP, holding: [1, 2] }, NOW)).over).toEqual([1]);
  });
});

describe('still here, and a command', () => {
  it("move the claim's time limit on", () => {
    claimed('Beta 1');
    ok(answer({ call: 'here', worker: 'laptop', claim: 1 }, later(10)));
    expect(takeBackLate(later(20))).toEqual([]);
    ok(answer({ call: 'command', worker: 'laptop', claim: 1, argv: ['gate'] }, later(20)));
    expect(takeBackLate(later(34))).toEqual([]);
    expect(takeBackLate(later(36))).toHaveLength(1);
  });
});

describe('upload', () => {
  const send = (o: Partial<Extract<Call, { call: 'upload' }>>): Answer => answer({ call: 'upload', worker: 'laptop', claim: 1, ...o }, NOW);
  const data = Buffer.from('hello').toString('base64');

  it("puts the session's record in its run and the pictures in the item's media", () => {
    const work = claimed('Beta 1');
    ok(send({ files: [{ area: 'run', name: 'session.jsonl', data }, { area: 'run', name: 'logs/app-win.log', data }, { area: 'media', name: 'run-1/a1-greeting.png', data }] }));
    expect(readText(path.join(work.run, 'session.jsonl'))).toBe('hello');
    expect(readText(path.join(work.run, 'logs', 'app-win.log'))).toBe('hello');
    expect(readText(path.join(w.vault, 'media', 'Beta 1', 'run-1', 'a1-greeting.png'))).toBe('hello');
    expect(readClaim(1)?.uploads).toEqual(['run/session.jsonl', 'run/logs/app-win.log', 'media/run-1/a1-greeting.png']);
  });

  it("refuses what isn't a worker's to send, and then takes none of it", () => {
    const work = claimed('Beta 1');
    const start = readText(path.join(work.run, 'start.json'));
    for (const f of [['run', 'verdicts.jsonl'], ['run', 'start.json'], ['run', 'wst.jsonl'], ['run', '../x/session.jsonl'], ['run', 'logs/../start.json'], ['media', 'a.png'], ['media', 'run-1/../../x.png'], ['media', 'run-1/x.exe'], ['vault', 'session.jsonl']] as const) {
      const a = refused(send({ files: [{ area: 'run', name: 'session.jsonl', data }, { area: f[0] as 'run', name: f[1], data }] }));
      expect(a.why, f[1]).toBe(`${f[0]}/${f[1]} isn't a file a worker sends.`);
      expect(a.over).toEqual([]);
    }
    expect(fs.existsSync(path.join(work.run, 'session.jsonl'))).toBe(false);
    expect(readText(path.join(work.run, 'start.json'))).toBe(start);
    expect(refused(send({ files: [{ area: 'run', name: 'end.json' }] })).why).toBe("run/end.json was named without its contents, and isn't here.");
  });

  it("writes a gate it reports as its word, and refuses one that isn't the item's or has no commit", () => {
    claimed('Beta 1');
    ok(send({ gates: [{ gate: 'app-win', commit: 'abcdef1234', passed: true, line: 'app-win:\t9 passed\n' }, { gate: 'app-linux', commit: 'abcdef1234', passed: false, line: 'app-linux: 1 failed' }] }));
    expect(readGateRows('Beta 1')).toMatchObject([
      { gate: 'app-win', passed: true, commit: 'abcdef1234', branch: 'claude/ky/beta-1', line: 'app-win: 9 passed (reported by laptop)', reportedBy: 'laptop' },
      { gate: 'app-linux', passed: false, line: 'app-linux: 1 failed (reported by laptop)', reportedBy: 'laptop' },
    ]);
    const log = readText(resultsLog());
    expect(refused(send({ gates: [{ gate: 'other', commit: 'abcdef1', passed: true, line: 'x' }] })).why).toBe("other isn't one of Beta 1's gates.");
    expect(refused(send({ gates: [{ gate: 'app-win', commit: 'HEAD\tx', passed: true, line: 'x' }] })).why).toMatch(/isn't a commit/);
    expect(readText(resultsLog())).toBe(log);
  });
});

describe('finish', () => {
  it("counts an attempt when the note doesn't show a closer ran, whatever the worker says", () => {
    claimed('Beta 1');
    // The worker's process may have a session's environment: this is still the kernel's own doing.
    process.env.WST_ITEM = 'Beta 9';
    const a = ok(answer({ call: 'finish', worker: 'laptop', claim: 1, reason: 'all done, it passed' }, NOW));
    expect(process.env.WST_ITEM).toBe('Beta 9');
    expect(a.lines.join('\n')).toMatch(/attempt 1 of 3/);
    expect(getItem('Beta 1').props).toMatchObject({ stage: 'build', stage_state: 'pending', attempts: 1 });
    expect(readClaim(1)).toMatchObject({ state: 'finished', why: 'its session ended (all done, it passed)' });
  });

  it('changes nothing in the item when its closer ran', () => {
    claimed('Beta 1');
    const file = getItem('Beta 1').path;
    fs.writeFileSync(file, setProperties(readText(file), { stage: 'review', stage_state: 'pending' }));
    const text = readText(file);
    expect(ok(answer({ call: 'finish', worker: 'laptop', claim: 1, reason: 'exit 0' }, NOW)).lines).toEqual(['Beta 1: its build had closed.']);
    expect(readText(file)).toBe(text);
    expect(readClaim(1)?.state).toBe('finished');
  });
});

describe('give up', () => {
  it('before anything started leaves the item as it was, with no run and no attempt', () => {
    const before = getItem('Beta 1').props;
    const work = claimed('Beta 1');
    ok(answer({ call: 'give-up', worker: 'laptop', claim: 1, how: 'not-started', reason: 'no disk' }, NOW));
    const after = getItem('Beta 1').props;
    const filled = (p: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== '' && v !== undefined && !(Array.isArray(v) && !v.length)));
    expect(filled(after)).toEqual(filled(before));
    expect(fs.existsSync(work.run)).toBe(false);
    expect(readClaim(1)).toMatchObject({ state: 'given-up', why: 'no disk' });
    // And it can be claimed again at once.
    expect(claimed('Beta 1').claim).toBe(2);
  });

  it("puts back only what the start changed: an edit made since stays, the owner's own properties too", () => {
    writeItemNote(w, 'Beta 1', { rank: 1, waiting: 'waits for a slot' });
    const before = getItem('Beta 1').props;
    const work = claimed('Beta 1');
    expect(prop(getItem('Beta 1'), 'waiting')).toBe('');
    const file = getItem('Beta 1').path;
    // While the slot is prepared: the owner's own property, one of the kernel's the start left alone, and one it wrote.
    fs.writeFileSync(file, setProperties(readText(file), { priority: '1 Urgent', migration: '0007', waiting: 'asked for another slot' }));
    ok(answer({ call: 'give-up', worker: 'laptop', claim: 1, how: 'not-started', reason: 'no disk' }, NOW));
    const after = getItem('Beta 1');
    expect(after.props).toMatchObject({ status: before.status, priority: '1 Urgent', migration: '0007', waiting: 'asked for another slot' });
    expect([prop(after, 'run'), prop(after, 'slot'), prop(after, 'stage_state')]).toEqual(['run', 'slot', 'stage_state'].map((k) => String(before[k] ?? '')));
    expect(fs.existsSync(work.run)).toBe(false);
    expect(openClaims()).toEqual([]);
    expect(readClaim(1)?.state).toBe('given-up');
  });

  it('counts as an attempt when the session could not start, or its own record says it ran', () => {
    claimed('Beta 1');
    ok(answer({ call: 'give-up', worker: 'laptop', claim: 1, how: 'failed', reason: 'no claude' }, NOW));
    expect(num(getItem('Beta 1'), 'attempts')).toBe(1);
    const work = claimed('Beta 1');
    fs.writeFileSync(path.join(work.run, 'session.jsonl'), '{}\n');
    ok(answer({ call: 'give-up', worker: 'laptop', claim: 2, how: 'not-started', reason: 'never began' }, NOW));
    expect(num(getItem('Beta 1'), 'attempts')).toBe(2);
    expect(fs.existsSync(work.run)).toBe(true);
  });
});

describe("a slot's host that goes away", () => {
  it('counts nothing before the session ran, and an attempt once its record says it did', () => {
    const first = claimed('Beta 1');
    const a = ok(answer({ call: 'give-up', worker: 'laptop', claim: 1, how: 'host-lost', reason: 'no answer' }, NOW));
    expect(a.lines.join(' ')).toMatch(/No attempt counted: its build waits for a slot again/);
    expect(getItem('Beta 1').props).toMatchObject({ stage: 'build', stage_state: 'pending', attempts: 0 });
    expect(prop(getItem('Beta 1'), 'slot')).toBe('');
    expect(fs.existsSync(first.run)).toBe(true);
    const work = claimed('Beta 1');
    fs.writeFileSync(path.join(work.run, 'session.jsonl'), '{}\n');
    ok(answer({ call: 'give-up', worker: 'laptop', claim: 2, how: 'host-lost', reason: 'no answer' }, NOW));
    expect(num(getItem('Beta 1'), 'attempts')).toBe(1);
  });
});

describe("a worker that isn't heard", () => {
  it('loses its claim when the time is out, not before: the stage waits again, as a stop and not an attempt', () => {
    const work = claimed('Beta 1');
    prepareSlot(work.slot);
    expect(takeBackLate(later(14))).toEqual([]);
    const said = takeBackLate(later(16));
    expect(said).toEqual([expect.stringMatching(/^Beta 1's build waits for a worker again: laptop wasn't heard from after .* \(claim 1\)$/)]);
    const it1 = getItem('Beta 1');
    expect(it1.props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'pending', resumes: 1 });
    expect(num(it1, 'attempts')).toBe(0);
    expect(prop(it1, 'slot')).toBe('');
    expect(list(it1, 'holds')).not.toContain('slot:a');
    expect(readClaim(1)?.state).toBe('taken-back');
    expect(JSON.parse(readText(path.join(work.run, 'end.json')))).toMatchObject({ interrupted: false, reason: expect.stringMatching(/wasn't heard/) });
    expect(takeBackLate(later(30))).toEqual([]);
  });

  it('leaves the slot with the item while uncommitted work is in it', () => {
    const work = claimed('Beta 1');
    prepareSlot(work.slot);
    w.git(work.folder, 'checkout', '-q', '-b', 'claude/ky/beta-1');
    fs.writeFileSync(path.join(work.folder, 'greeting.txt'), 'half done\n');
    takeBackLate(later(16));
    expect(getItem('Beta 1').props).toMatchObject({ stage_state: 'pending', slot: 'a' });
    expect(fs.readFileSync(path.join(work.folder, 'greeting.txt'), 'utf8')).toBe('half done\n');
  });

  it('keeps its claim through the hour the clocks go back, and loses it when its time is out', () => {
    inZone('America/Los_Angeles', () => {
      // 1:50 AM, ten minutes before 2:00 AM is 1:00 AM again.
      const at = new Date('2027-11-07T08:50:00Z');
      expect(at.getHours()).toBe(1);
      const after = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);
      claimed('Beta 1');
      ok(answer({ call: 'here', worker: 'laptop', claim: 1 }, at));
      expect(takeBackLate(at)).toEqual([]);
      expect(takeBackLate(after(14))).toEqual([]);
      expect(takeBackLate(after(16))).toHaveLength(1);
    });
  });

  it("can't make an item go round for ever: past the limit on stops it's blocked", () => {
    setBudget('resumes', 1);
    claimed('Beta 1');
    takeBackLate(later(16));
    askFor('Beta 1', parseArgs(['Beta 1']), later(16));
    ok(answer({ call: 'claim', worker: 'laptop', holding: [] }, later(16)));
    expect(takeBackLate(later(40))).toEqual([expect.stringMatching(/^Beta 1 is blocked: laptop wasn't heard/)]);
    expect(getItem('Beta 1').props).toMatchObject({ status: 'blocked' });
    expect(openClaims()).toEqual([]);
  });

  it('only loses its claim when the stage had closed: the item is left as it is', () => {
    claimed('Beta 1');
    const file = getItem('Beta 1').path;
    fs.writeFileSync(file, setProperties(readText(file), { stage: 'review', stage_state: 'pending' }));
    const text = readText(file);
    expect(takeBackLate(later(16))).toEqual([]);
    expect(readText(file)).toBe(text);
    expect(readClaim(1)).toMatchObject({ state: 'finished', why: expect.stringMatching(/had closed/) });
  });
});

describe('a stage started again', () => {
  it("ends the claim on its last run, and on no other item's", () => {
    claimed('Beta 1');
    writeItemNote(w, 'Beta 2', {});
    ask('Beta 2');
    ok(answer({ call: 'claim', worker: 'laptop', holding: [1] }, NOW));
    replaceClaims(getItem('Beta 1'), 'started again');
    expect(readClaim(1)).toMatchObject({ state: 'replaced', why: 'started again' });
    expect(openClaims().map((c) => c.item)).toEqual(['Beta 2']);
  });
});

describe('a claim whose session still runs', () => {
  it("isn't replaced by the next stage's start: its worker finishes it", () => {
    const work = claimed('Beta 1');
    fs.writeFileSync(path.join(work.run, 'session.json'), JSON.stringify({ stage: 'build', item: 'Beta 1', started: 'x' }));
    fs.writeFileSync(path.join(work.run, 'runner.json'), JSON.stringify({ pid: process.pid }));
    replaceClaims(getItem('Beta 1'), 'started again');
    expect(readClaim(1)?.state).toBe('open');
    ok(answer({ call: 'finish', worker: 'laptop', claim: 1, reason: 'exit 0' }, NOW));
    expect(readClaim(1)?.state).toBe('finished');
  });
});

describe("a claim whose item's note is gone", () => {
  beforeEach(() => {
    claimed('Beta 1');
    fs.rmSync(getItem('Beta 1').path);
  });

  it('takes no files or gates', () => {
    const before = everything();
    const a = refused(answer({ call: 'upload', worker: 'laptop', claim: 1, files: [{ area: 'run', name: 'session.jsonl', data: 'eA==' }], gates: [{ gate: 'app-win', commit: 'abcdef1', passed: true, line: 'x' }] }, NOW));
    expect(a).toEqual({ ok: false, why: "Beta 1 isn't a work item any more.", over: [] });
    // Only the claim was touched: its worker was heard.
    const after = everything();
    expect(Object.keys(after).filter((f) => after[f] !== before[f] && !f.includes(`claims${path.sep}`))).toEqual([]);
    expect(Object.keys(after)).toEqual(Object.keys(before));
  });

  it.each([
    ['finish', 'finished', (): unknown => ok(answer({ call: 'finish', worker: 'laptop', claim: 1, reason: 'exit 0' }, NOW))],
    ['give up', 'given-up', (): unknown => ok(answer({ call: 'give-up', worker: 'laptop', claim: 1, how: 'failed', reason: 'gone' }, NOW))],
    ['no call in its time', 'finished', (): unknown => expect(takeBackLate(later(16))).toEqual([])],
  ])('is ended by %s all the same', (_what, state, end) => {
    end();
    expect(readClaim(1)?.state).toBe(state);
    expect(openClaims()).toEqual([]);
  });
});

describe('wst claims', () => {
  it('lists who has joined and what holds now', () => {
    expect(claimsReport()).toEqual(['No claim is open.']);
    claimed('Beta 1');
    expect(claimsReport()).toEqual([expect.stringMatching(/^laptop: last joined 20/), expect.stringMatching(/^claim 1: Beta 1's build, laptop, slot a, until 20/)]);
  });
});
