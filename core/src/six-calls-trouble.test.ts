// Workflow scenarios of the six calls (One orchestrator and many execution nodes, Phase 2): a worker that disappears,
// one that comes back late, and one that sends a false result. The other worker, `laptop`, is played by the test: it
// makes the calls, and works in the slot it was given as its session would.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answer, askFor, takeBackLate } from './calls.ts';
import type { Answer, Call, Work, WorkerInfo } from './calls.ts';
import { openClaims, readClaim } from './claims.ts';
import { getItem, getRepo, num, prop } from './items.ts';
import { parseArgs } from './kernel.ts';
import { writeStreamJson } from './sessions.ts';
import { prepareSlot } from './state.ts';
import { BRANCH, ended, greetingWorld, ITEM, said, signOff, standIn, start, tidy, until, why, wst } from './testing/whole-item.ts';
import type { World } from './testing/world.ts';
import { readText, setSection } from './vault.ts';
import { holding } from './worker.ts';

const LAPTOP: WorkerInfo = { name: 'laptop', slots: { app: ['a', 'b'] }, merges: false, memoryGB: 16, docker: true };
const later = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);

afterEach(tidy);

function call(c: Call): Extract<Answer, { ok: true }> {
  const a = answer(c);
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return a as Extract<Answer, { ok: true }>;
}

/** The laptop claims the item's next stage and prepares its slot. */
function laptopClaims(): Work {
  call({ call: 'join', worker: LAPTOP, holding: [] });
  askFor(ITEM, parseArgs([ITEM]));
  const work = call({ call: 'claim', worker: 'laptop', holding: [] }).work!;
  expect(work.item).toBe(ITEM);
  prepareSlot(work.slot);
  return work;
}

/** The item's next stage on this PC, to its session's end. */
async function here(stage: string, w: World): Promise<string> {
  const pid = start();
  const run = prop(getItem(ITEM), 'run');
  expect(prop(getItem(ITEM), 'stage')).toBe(stage);
  await ended(pid);
  expect(prop(getItem(ITEM), 'stage_state'), why(w)).not.toBe('running');
  return run;
}

describe('a worker that disappears', () => {
  it('loses the stage when its time is out; another worker carries on from what it committed, and the item merges', async () => {
    const w = greetingWorld();
    process.env.WST_SIX_CALLS = '2';
    const work = laptopClaims();
    w.git(work.folder, 'checkout', '-q', '-b', BRANCH);
    const half = w.commit(work.folder, 'half.txt', 'half\n', 'The first half');
    // Nothing more is heard. Until its time is out the stage is the laptop's.
    expect(takeBackLate(later(14))).toEqual([]);
    expect(() => start()).toThrow(/already running/);
    expect(takeBackLate(later(16))).toEqual([expect.stringMatching(/^Greeting 1's build waits for a worker again: laptop wasn't heard/)]);

    await here('build', w);
    expect(getItem(ITEM).props).toMatchObject({ stage: 'review', stage_state: 'pending' });
    expect(readClaim(2)).toMatchObject({ worker: 'this-pc', stage: 'build', state: 'finished' });
    w.git(w.repo, 'merge-base', '--is-ancestor', half, BRANCH);
    await here('review', w);
    signOff();
    await here('merge', w);
    expect(prop(getItem(ITEM), 'stage'), why(w)).toBe('ci');
    expect(w.git(w.remote, 'show', 'master:half.txt')).toBe('half');
    expect(num(getItem(ITEM), 'attempts')).toBe(0);
  }, 150_000);
});

describe('a worker that comes back late', () => {
  it("is refused everything, and the stage's new worker is not disturbed", async () => {
    const w = greetingWorld();
    process.env.WST_SIX_CALLS = '2';
    // A session that works on through its claim's end, then tries to gate, close, and close by other names.
    standIn(w, {
      build: `
        fs.writeFileSync(path.join(root, 'working'), '');
        while (!fs.existsSync(path.join(root, 'back'))) wait(50);
        for (const c of [['gate', 'app-item'], ['getTaskStatus'], ['requestReview'], ['escalateToHuman', '--reason', 'x']]) wst(...c);`,
    });
    const pid = start();
    const old = prop(getItem(ITEM), 'run');
    await until('the session started', () => fs.existsSync(path.join(w.root, 'working')));
    expect(takeBackLate(later(16))).toHaveLength(1);
    // Someone else has the stage now.
    const work = laptopClaims();
    expect(work.claim).toBe(2);
    const note = readText(getItem(ITEM).path);

    fs.writeFileSync(path.join(w.root, 'back'), '');
    await ended(pid);
    const tried = said(w);
    expect(tried.map((s) => [s.wst[0], s.code])).toEqual([['gate', 1], ['getTaskStatus', 1], ['requestReview', 1], ['escalateToHuman', 1]]);
    for (const s of tried) expect(s.out).toMatch(/Claim 1 \(Greeting 1's build\) is over: this-pc wasn't heard from after .*This session has nothing more to do: end it\./);
    // Its shell commands too, so it commits nothing more on the branch.
    const guard = wst(work.folder, { stage: 'build', run: old, claim: 1 }, 'hook', 'guard');
    expect(guard.out + guard.code).toMatch(/2$/);
    // Its runner's own news was refused as well: no attempt, the same run, the note as it was to the letter.
    expect(readText(getItem(ITEM).path)).toBe(note);
    expect(prop(getItem(ITEM), 'run')).toBe(work.run);
    expect(readText(path.join(old, 'wst.jsonl'))).toMatch(/session over/);
    expect(openClaims().map((c) => c.number)).toEqual([2]);
    expect(holding()).toEqual([]);
  }, 90_000);
});

describe('a worker that sends a false result', () => {
  it('has it run again here by wst gate, which skips only what this queue saw pass', () => {
    const w = greetingWorld();
    const work = laptopClaims();
    w.git(work.folder, 'checkout', '-q', '-b', BRANCH);
    const commit = w.commit(work.folder, 'greeting.txt', 'hi\n', 'Say hi');
    writeStreamJson(getItem(ITEM), getRepo('app'), 'a');
    call({ call: 'upload', worker: 'laptop', claim: 1, gates: [{ gate: 'app-win', commit, passed: true, line: 'app-win: 9 passed' }] });
    const gate = (): string => wst(work.folder, { stage: 'build', run: work.run, claim: 1 }, 'gate', 'app-win').out;
    const first = gate();
    expect(first).toMatch(/app Windows: 3 passed/);
    expect(first).not.toMatch(/not run again/);
    expect(gate()).toMatch(/app Windows: 3 passed\s+passed on [0-9a-f]{7}, .*not run again/);
  }, 60_000);

  it("can't get an item merged: the gate it said passed runs again here, fails, and nothing is pushed", async () => {
    const w = greetingWorld();
    process.env.WST_SIX_CALLS = '2';
    const master = w.git(w.remote, 'rev-parse', 'master');
    const work = laptopClaims();
    w.git(work.folder, 'checkout', '-q', '-b', BRANCH);
    // The gates look for "hi". They were never run.
    const bad = w.commit(work.folder, 'greeting.txt', 'broken\n', 'Say hi');
    fs.writeFileSync(w.doc, readText(w.doc).replace('- [ ] Change it.', '- [x] Change it. *As built:* greeting.txt says hi.'));
    const file = getItem(ITEM).path;
    fs.writeFileSync(file, setSection(readText(file), 'Hand-over', ['**Build, 12/30/2026:** the greeting says hi (7.9 "Change it").']));
    const report = (commit: string, claim: number, worker: string): void => void call({ call: 'upload', worker, claim, gates: ['app-win', 'app-linux'].map((gate) => ({ gate, commit, passed: true, line: `${gate}: 9 passed` })) });
    report(bad, work.claim, 'laptop');
    // Its word is enough to go on to review and to the owner, and is shown as its word.
    expect(wst(work.folder, { stage: 'build', run: work.run, claim: work.claim }, 'requestReview')).toMatchObject({ code: 0 });
    expect(wst(work.folder, {}, 'getGateResults', '--item', ITEM).out).toMatch(/9 passed \(reported by laptop\)/);
    call({ call: 'finish', worker: 'laptop', claim: work.claim, reason: 'exit 0' });
    await here('review', w);
    signOff();

    // The merge's own gates find it out.
    await here('merge', w);
    const gate = said(w).filter((s) => s.stage === 'merge').find((s) => s.wst[0] === 'gate')!;
    expect(gate.code, gate.out).toBe(1);
    expect(gate.out).toMatch(/Greeting\.SaysHi/);
    expect(prop(getItem(ITEM), 'stage')).toBe('merge');
    expect(w.git(w.remote, 'rev-parse', 'master')).toBe(master);

    // Even a merge session that says its gates passed on the merge itself, and never ran them, pushes nothing.
    standIn(w, {
      merge: `
        git('checkout', '-q', '--detach', 'master');
        git('merge', '-q', '--no-ff', '-m', 'Merge ' + branch, branch);
        fs.writeFileSync(path.join(root, 'merged'), git('rev-parse', 'HEAD'));
        while (!fs.existsSync(path.join(root, 'reported'))) wait(50);
        git('-C', repo, 'merge', '-q', '--ff-only', git('rev-parse', 'HEAD'));
        wst('getGateResults', '--commit', 'HEAD', '--passed');
        wst('submitMerge');`,
    });
    const before = said(w).length;
    const pid = start();
    const claim = openClaims()[0].number;
    await until('the merge', () => fs.existsSync(path.join(w.root, 'merged')) && readText(path.join(w.root, 'merged')).length === 40);
    report(readText(path.join(w.root, 'merged')), claim, 'this-pc');
    fs.writeFileSync(path.join(w.root, 'reported'), '');
    await ended(pid);
    const told = said(w).slice(before);
    expect(told.map((s) => [s.wst[0], s.code])).toEqual([['getGateResults', 1], ['submitMerge', 1]]);
    expect(told[1].out).toMatch(/C2 \(command\): `wst getGateResults --commit HEAD --passed` exited 1/);
    expect(prop(getItem(ITEM), 'stage')).toBe('merge');
    expect(prop(getItem(ITEM), 'pushed_commit')).toBe('');
    expect(w.git(w.remote, 'rev-parse', 'master')).toBe(master);
  }, 150_000);
});
