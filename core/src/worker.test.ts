// The worker's half for this PC (worker.ts): what it starts, what it says each tick, and what it does when it's told
// that a claim of its is over.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answer, askFor, takeBackLate, workers } from './calls.ts';
import { closeClaim, openClaims, readClaim } from './claims.ts';
import { getItem, num, prop } from './items.ts';
import { parseArgs } from './kernel.ts';
import { workflowDir } from './paths.ts';
import { runSession } from './sessions.ts';
import { dispatchAgent, getTaskStatus } from './state.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { ownerAlive, readText, setProperties } from './vault.ts';
import { holding, keepUp, sessionOver, startByCalls, THIS_PC, thisWorker } from './worker.ts';

let w: World;
const started: ChildProcess[] = [];
const args = (...a: string[]): ReturnType<typeof parseArgs> => parseArgs(a);
const run = (name = 'Beta 1'): string => prop(getItem(name), 'run');
const write = (folder: string, file: string, value: unknown): void => fs.writeFileSync(path.join(folder, file), JSON.stringify(value));

/** The run's session.json, as startSession leaves it: under `claim`, or with none. */
const session = (folder: string, claim?: number): void => write(folder, 'session.json', { name: 'Beta 1', stage: 'build', item: 'Beta 1', cwd: w.repo, args: [], started: '2026-12-30T10:00:00', ...(claim ? { claim } : {}) });
/** A process that stands in for the run's runner. */
function runner(folder: string): number {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
  started.push(child);
  write(folder, 'runner.json', { pid: child.pid });
  return child.pid!;
}
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && ownerAlive(pid, undefined); i += 1) await new Promise((r) => { setTimeout(r, 50); });
  return !ownerAlive(pid, undefined);
}

beforeEach(() => {
  w = makeWorld();
  process.env.WST_SIX_CALLS = '2';
  writeItemNote(w, 'Beta 1', {});
});
afterEach(() => {
  for (const c of started.splice(0)) c.kill();
  for (const k of ['WST_SIX_CALLS', 'WST_CLAIM', 'WST_CLAUDE']) delete process.env[k];
  process.env.WST_NO_START = '1';
});

describe('this PC as the first worker', () => {
  it("joins with every repo's slots, the merge's too, and may merge", () => {
    expect(thisWorker()).toMatchObject({ name: 'this-pc', slots: { app: ['a', 'b', 'c'] }, merges: true });
    dispatchAgent(args('Beta 1'));
    expect(Object.keys(workers())).toEqual([THIS_PC]);
  });

  it('claims what dispatchAgent chose, prepares its slot, and keeps its own record of the claim', () => {
    const out = dispatchAgent(args('Beta 1'));
    expect(out[0]).toMatch(/dispatched Beta 1: build in slot a/);
    expect(out.at(-1)).toMatch(/^claim 1, until 20/);
    expect(holding()).toEqual([{ claim: 1, item: 'Beta 1', run: run() }]);
    expect(JSON.parse(readText(path.join(w.wt, 'ky', 'a', 'stream.json')))).toMatchObject({ slot: 'a', item: 'Beta 1' });
    expect(getTaskStatus(args('Beta 1')).out.join('\n')).toMatch(/claim 1: build, this-pc, until 20/);
  });

  it("records where the stage starts before the slot is prepared, and that's where the worker leaves it", () => {
    const slot = path.join(w.wt, 'ky', 'a');
    const start = (): string => JSON.parse(readText(path.join(run(), 'start.json'))).head;
    // The slot isn't there yet: it's made on the main branch.
    dispatchAgent(args('Beta 1'));
    expect(start()).toBe(w.git(slot, 'rev-parse', 'HEAD'));
    expect(start()).toBe(w.git(w.repo, 'rev-parse', 'master'));
    // The next stage starts at the branch's tip, wherever the slot was left.
    w.git(slot, 'checkout', '-q', '-b', 'claude/ky/beta-1');
    const tip = w.commit(slot, 'greeting.txt', 'hi\n', 'Say hi');
    w.git(slot, 'checkout', '-q', '--detach', 'master');
    write(run(), 'end.json', { interrupted: false });
    const file = getItem('Beta 1').path;
    fs.writeFileSync(file, setProperties(readText(file), { stage: 'review', stage_state: 'pending' }));
    dispatchAgent(args('Beta 1'));
    expect(prop(getItem('Beta 1'), 'stage')).toBe('review');
    expect(start()).toBe(tip);
    expect(w.git(slot, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('says why a stage was refused, as the present way does', () => {
    dispatchAgent(args('Beta 1'));
    expect(() => dispatchAgent(args('Beta 1'))).toThrow(/already running/);
    expect(openClaims()).toHaveLength(1);
  });

  it('takes first what was chosen before and never taken', () => {
    writeItemNote(w, 'Beta 2', {});
    askFor('Beta 2', args('Beta 2'), new Date(Date.now() - 60_000));
    expect(startByCalls('Beta 1', args('Beta 1'))[0]).toMatch(/dispatched Beta 1/);
    expect(openClaims().map((c) => c.item)).toEqual(['Beta 2', 'Beta 1']);
    expect(holding().map((h) => h.item)).toEqual(['Beta 2', 'Beta 1']);
  });

  it("says what became of a stage that needs no session after all", () => {
    dispatchAgent(args('Beta 1'));
    session(run(), 1);
    write(run(), 'end.json', { interrupted: true });
    fs.writeFileSync(getItem('Beta 1').path, setProperties(readText(getItem('Beta 1').path), { resumes: 3 }));
    expect(dispatchAgent(args('Beta 1', '--resume'))).toEqual(['Beta 1 is blocked: the build stage stopped 3 times.']);
  });

  it("gives back one chosen before that can't start, and still starts the one it was asked for", () => {
    fs.mkdirSync(path.join(w.wt, 'ky', 'a'), { recursive: true });
    fs.writeFileSync(path.join(w.wt, 'ky', 'a', 'mine.txt'), 'x');
    writeItemNote(w, 'Beta 2', {});
    askFor('Beta 2', args('Beta 2', '--slot', 'a'), new Date(Date.now() - 60_000));
    expect(startByCalls('Beta 1', args('Beta 1', '--slot', 'b'))[0]).toMatch(/dispatched Beta 1: build in slot b/);
    expect(readClaim(1)).toMatchObject({ item: 'Beta 2', state: 'given-up' });
    expect(getItem('Beta 2').props.status).toBe('queued');
    expect(openClaims().map((c) => c.item)).toEqual(['Beta 1']);
    expect(holding().map((h) => h.item)).toEqual(['Beta 1']);
  });

  it("counts an attempt, and gives the slot back, when the session's process can't be started", () => {
    process.env.WST_NO_START = '';
    process.env.WST_CLAUDE = path.join(w.root, 'none.mjs');
    const real = fs.writeFileSync;
    const full = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('session.json')) throw new Error('the disk is full');
      (real as (...a: unknown[]) => void)(file, ...rest);
    });
    try {
      expect(() => dispatchAgent(args('Beta 1'))).toThrow('the disk is full');
    } finally {
      full.mockRestore();
    }
    expect(getItem('Beta 1').props).toMatchObject({ stage: 'build', stage_state: 'pending', attempts: 1 });
    expect(prop(getItem('Beta 1'), 'slot')).toBe('');
    expect(readClaim(1)).toMatchObject({ state: 'given-up', why: 'the disk is full' });
    expect(holding()).toEqual([]);
  });

  it("gives a stage back when its slot can't be prepared: the item is as it was", () => {
    // Someone's folder is where slot a's worktree goes.
    fs.mkdirSync(path.join(w.wt, 'ky', 'a'), { recursive: true });
    fs.writeFileSync(path.join(w.wt, 'ky', 'a', 'mine.txt'), 'x');
    expect(() => dispatchAgent(args('Beta 1', '--slot', 'a'))).toThrow();
    expect(getItem('Beta 1').props).toMatchObject({ status: 'queued' });
    expect(prop(getItem('Beta 1'), 'run')).toBe('');
    expect(num(getItem('Beta 1'), 'attempts')).toBe(0);
    expect(readClaim(1)?.state).toBe('given-up');
    expect(holding()).toEqual([]);
    expect(readText(path.join(w.wt, 'ky', 'a', 'mine.txt'))).toBe('x');
  });
});

describe('resuming', () => {
  beforeEach(() => {
    dispatchAgent(args('Beta 1'));
    session(run(), 1);
    write(run(), 'end.json', { interrupted: true });
  });

  it('an interrupted session carries on in the same run, under a new claim: the old number is refused', () => {
    const was = run();
    const out = dispatchAgent(args('Beta 1', '--resume'));
    expect(out[0]).toMatch(/^resumed Beta 1's build \(resume 1 of \d+\)$/);
    expect(out.at(-1)).toMatch(/^claim 2, until/);
    expect(run()).toBe(was);
    expect(readClaim(1)).toMatchObject({ state: 'replaced', why: 'its session was resumed under a new claim' });
    expect(readClaim(2)).toMatchObject({ state: 'open', stage: 'build', run: was, slot: 'a' });
    expect(holding()).toEqual([{ claim: 2, item: 'Beta 1', run: was }]);
  });

  it('is only for the worker it ran on', () => {
    answer({ call: 'join', worker: { ...thisWorker(), name: 'laptop' }, holding: [] });
    askFor('Beta 1', args('Beta 1', '--resume'));
    expect(answer({ call: 'claim', worker: 'laptop', holding: [] })).toMatchObject({ ok: true, lines: ['nothing now'], settled: [] });
    expect(num(getItem('Beta 1'), 'resumes')).toBe(0);
    expect(answer({ call: 'claim', worker: THIS_PC, holding: [1] })).toMatchObject({ ok: true, work: { claim: 2, resume: true } });
  });

  it('the present way, after the setting went back, ends the claim too', () => {
    process.env.WST_SIX_CALLS = '0';
    dispatchAgent(args('Beta 1', '--resume'));
    expect(readClaim(1)).toMatchObject({ state: 'replaced', why: 'its session was resumed without a claim' });
    expect(openClaims()).toEqual([]);
  });
});

describe('each tick', () => {
  beforeEach(() => {
    dispatchAgent(args('Beta 1'));
    process.env.WST_NO_START = '';
  });
  const later = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);
  const until = (): string => readClaim(1)!.until;

  it('says still here for a session that runs', () => {
    session(run(), 1);
    write(run(), 'runner.json', { pid: process.pid });
    const was = until();
    expect(keepUp()).toEqual([]);
    expect(until() >= was).toBe(true);
    expect(readClaim(1)?.state).toBe('open');
    expect(holding()).toHaveLength(1);
  });

  it('says still here for one a restart interrupted, so the claim holds until it is resumed', () => {
    session(run(), 1);
    write(run(), 'end.json', { interrupted: true });
    expect(keepUp(later(0))).toEqual([]);
    expect(readClaim(1)?.state).toBe('open');
    expect(takeBackLate(later(10))).toEqual([]);
  });

  it("finishes one that ended without its runner saying so: an attempt, as the closer never ran", () => {
    session(run(), 1);
    write(run(), 'end.json', { interrupted: false });
    keepUp();
    expect(readClaim(1)?.state).toBe('finished');
    expect(getItem('Beta 1').props).toMatchObject({ stage_state: 'pending', attempts: 1 });
    expect(holding()).toEqual([]);
  });

  it('gives back one whose session never started', () => {
    const folder = run();
    expect(keepUp()).toEqual(['Beta 1: its session never started; back in line']);
    expect(readClaim(1)?.state).toBe('given-up');
    expect(getItem('Beta 1').props.status).toBe('queued');
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('does nothing when it holds nothing', () => {
    closeClaim(readClaim(1)!, 'finished', 'done');
    keepUp(); // told that it's over
    expect(holding()).toEqual([]);
    fs.rmSync(path.join(w.state, 'claims', 'workers.json'));
    expect(keepUp()).toEqual([]);
    expect(workers()).toEqual({});
  });
});

describe("the guard's rules", () => {
  it('have to come with the work, or nothing starts and the stage is given back', () => {
    // A workflow folder whose guard.md is empty.
    const dir = path.join(w.root, 'workflow-unguarded');
    fs.cpSync(workflowDir(), dir, { recursive: true });
    for (const f of ['guard.md', path.join('rules', 'guard.md')]) fs.writeFileSync(path.join(dir, f), '');
    process.env.WST_WORKFLOW_DIR = dir;
    try {
      expect(() => dispatchAgent(args('Beta 1'))).toThrow(/Beta 1 can't start: the guard's rules didn't come with the work/);
    } finally {
      delete process.env.WST_WORKFLOW_DIR;
    }
    expect(getItem('Beta 1').props.status).toBe('queued');
    expect(readClaim(1)?.state).toBe('given-up');
    expect(fs.existsSync(path.join(w.wt, 'ky', 'a'))).toBe(false);
  });
});

describe('told that a claim is over', () => {
  beforeEach(() => {
    dispatchAgent(args('Beta 1'));
  });

  it("stops that session's own runner, and lets the claim go", async () => {
    session(run(), 1);
    const pid = runner(run());
    closeClaim(readClaim(1)!, 'taken-back', "this-pc wasn't heard");
    keepUp();
    expect(await gone(pid)).toBe(true);
    expect(holding()).toEqual([]);
    expect(readText(path.join(run(), 'wst.jsonl'))).toMatch(/session stopped/);
  });

  it.each([['another claim', 7], ['no claim', undefined]])("leaves the runner alone when the run has been resumed since under %s", (_what, claim) => {
    session(run(), claim);
    const pid = runner(run());
    closeClaim(readClaim(1)!, 'replaced', 'resumed');
    keepUp();
    expect(ownerAlive(pid, undefined)).toBe(true);
    expect(holding()).toEqual([]);
  });
});

describe('a session that ended', () => {
  it('sends its record in, then the news', () => {
    dispatchAgent(args('Beta 1'));
    fs.writeFileSync(path.join(run(), 'session.jsonl'), '{}\n');
    write(run(), 'end.json', { interrupted: false });
    expect(sessionOver(1, run(), 'exit 0').join('\n')).toMatch(/attempt 1 of 3/);
    expect(readClaim(1)).toMatchObject({ state: 'finished', uploads: ['run/session.jsonl', 'run/end.json'] });
    expect(holding()).toEqual([]);
  });

  it("that couldn't be paid for never runs, and its runner finishes the claim: an attempt", () => {
    dispatchAgent(args('Beta 1'));
    // The build pays with the credit, and there's none.
    const dir = path.join(w.root, 'workflow-credit');
    fs.cpSync(workflowDir(), dir, { recursive: true });
    const file = path.join(dir, 'Workflow.md');
    const paid = readText(file).replace(/^(\| build \|.*\| )plan( \|)\r?$/m, '$1credit$2');
    expect(paid).not.toBe(readText(file));
    fs.writeFileSync(file, paid);
    process.env.WST_WORKFLOW_DIR = dir;
    process.env.WST_CLAUDE = path.join(w.root, 'none.mjs');
    session(run(), 1);
    try {
      runSession(run());
    } finally {
      delete process.env.WST_WORKFLOW_DIR;
    }
    expect(JSON.parse(readText(path.join(run(), 'end.json')))).toMatchObject({ exit: 1, paidWith: 'none' });
    expect(fs.existsSync(path.join(run(), 'session.jsonl'))).toBe(false);
    expect(readClaim(1)?.state).toBe('finished');
    expect(getItem('Beta 1').props).toMatchObject({ stage_state: 'pending', attempts: 1 });
  });

  it('that comes back after its claim was taken is told so, and the item stays as it is', () => {
    dispatchAgent(args('Beta 1'));
    const old = run();
    takeBackLate(new Date(Date.now() + 16 * 60_000));
    const text = readText(getItem('Beta 1').path);
    expect(sessionOver(1, old, 'exit 0')).toEqual([expect.stringMatching(/^Claim 1 \(Beta 1's build\) is over/)]);
    expect(readText(getItem('Beta 1').path)).toBe(text);
    expect(holding()).toEqual([]);
  });
});

describe('changing the setting', () => {
  it('to the present way, mid-stage: the claim is kept up, its end is counted, and the next start has none', () => {
    dispatchAgent(args('Beta 1'));
    process.env.WST_SIX_CALLS = '0';
    keepUp();
    expect(readClaim(1)?.state).toBe('open');
    write(run(), 'end.json', { interrupted: false });
    sessionOver(1, run(), 'exit 1');
    expect(getItem('Beta 1').props.stage_state).toBe('pending');
    dispatchAgent(args('Beta 1'));
    expect(getItem('Beta 1').props.stage_state).toBe('running');
    expect(openClaims()).toEqual([]);
  });

  it('to the present way while a stage is interrupted: restarting it ends the claim', () => {
    dispatchAgent(args('Beta 1'));
    session(run(), 1);
    write(run(), 'end.json', { interrupted: true });
    process.env.WST_SIX_CALLS = '0';
    dispatchAgent(args('Beta 1', '--restart'));
    expect(readClaim(1)?.state).toBe('replaced');
    expect(getItem('Beta 1').props.stage_state).toBe('running');
    // The old session's end is no news of the new one.
    expect(answer({ call: 'finish', worker: THIS_PC, claim: 1, reason: 'x' }).ok).toBe(false);
    expect(getItem('Beta 1').props.stage_state).toBe('running');
  });

  it("to the calls, mid-stage: what runs the present way has no claim, and goes on", () => {
    process.env.WST_SIX_CALLS = '0';
    dispatchAgent(args('Beta 1'));
    process.env.WST_SIX_CALLS = '2';
    expect(keepUp()).toEqual([]);
    expect(takeBackLate(new Date(Date.now() + 60 * 60_000))).toEqual([]);
    const file = getItem('Beta 1').path;
    fs.writeFileSync(file, setProperties(readText(file), { stage: 'review', stage_state: 'pending' }));
    dispatchAgent(args('Beta 1'));
    expect(openClaims().map((c) => c.stage)).toEqual(['review']);
  });
});
