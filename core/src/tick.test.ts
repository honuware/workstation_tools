// The tick (8.2): the idle check, folders and the master list, the night's explore item, night
// checks, the daily clean-up, and Done when C4: a tick killed at any point leaves every note
// readable, and the next tick starts nothing a second time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getItem, listItems, prop, readStatus, writeStatus } from './items.ts';
import { parseArgs } from './kernel.ts';
import { addLibrary, creditWorld, makeWorld, writeItemNote, settingOff } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { offsetStamp, stateDir } from './paths.ts';
import { budget, loadWorkflow } from './definitions.ts';
import { browserSession, buildPrompt, modelName } from './sessions.ts';
import { answer, askFor } from './calls.ts';
import { openClaims, readClaim } from './claims.ts';
import { dispatchAgent } from './state.ts';
import { afterDispatch, batchesFile, batchesRun, folderFor, maybeExplore, mediaCleanup, nightChecksDue, openFindings, pruneRuns, settleMergedBases, stagesNow, syncFolders, tick, tickFingerprint, tickLock, waitsForItsApp, windowsNightDue } from './tick.ts';
import { readNote, setProperties, withLock } from './vault.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');
const WIN = process.platform === 'win32';

afterEach(() => {
  for (const k of ['WST_NOW', 'WST_WORKFLOW_DIR', 'WST_CLAUDE', 'WST_SIX_CALLS', 'FAKE_CLAUDE_OUT']) delete process.env[k];
  process.env.WST_NO_START = '1';
});

/** Night checks in the scratch repo note: one nightly, one weekly, one after each merge. Each writes a line when it runs. */
function nightGates(w: World): string {
  const runs = path.join(w.root, 'night-runs.txt');
  const lang = WIN ? 'bat' : 'sh';
  const script = (name: string): string[] => ['', `#### ${name}`, '', '```' + lang, WIN ? `echo ${name}>>"${runs}"` : `echo ${name} >> "${runs}"`, 'echo NIGHT passed: 0 findings', '```'];
  fs.appendFileSync(path.join(w.vault, 'Repos', 'app.md'), [
    '', '### Night checks', '',
    '| Gate | Night report check | Kind | Script | How often | Notes |',
    '|---|---|---|---|---|---|',
    '| `app-crawl` | monkey crawl | `night` | | nightly | Result label `night: crawl` |',
    '| `app-fuzz` | api fuzz | `night` | | weekly | Result label `night: fuzz` |',
    '| `app-mutation` | mutation | `night` | | after each merge | Result label `night: mutation` |',
    ...script('app-crawl'), ...script('app-fuzz'), ...script('app-mutation'), '',
  ].join('\n'));
  return runs;
}

/** The copied workflow's explore runs on the scratch repo. */
function exploreOnApp(): void {
  const file = path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\| Repo \| `knottyyoga`:/m, '| Repo | `app`:'));
}

/** The copied workflow's explore pays with the credit, as it did before 12/21 and does again from 1/3/2027 (a fresh copy: the workflow is cached by folder). */
function exploreOnCredit(): void {
  const from = process.env.WST_WORKFLOW_DIR!;
  const dir = `${from}-credit`;
  fs.cpSync(from, dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  const text = fs.readFileSync(file, 'utf8');
  const row = /^(\| explore \|.*\| )plan( \|)\r?$/m;
  expect(text).toMatch(row);
  fs.writeFileSync(file, text.replace(row, '$1credit$2'));
  process.env.WST_WORKFLOW_DIR = dir;
}

describe('a tick over many notes', () => {
  it("reads the other notes only for an item that may wait for its app half (12/23: every note read every note, 36 seconds a tick)", () => {
    const w = makeWorld();
    for (let i = 0; i < 6; i++) writeItemNote(w, `Item ${i}`, { status: 'active', stage: 'build' }, 'Active');
    const items = listItems();
    const real = fs.readFileSync;
    let reads = 0;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...a: unknown[]) => {
      if (String(a[0]).endsWith('.md') && String(a[0]).includes('Item ')) reads++;
      return (real as (...x: unknown[]) => unknown)(...a);
    }) as typeof fs.readFileSync);
    try {
      for (const i of items) expect(folderFor(i)).toBe('Active');
    } finally {
      spy.mockRestore();
    }
    expect(reads).toBe(0);
  });

  it('reads one note to look up one item, and still sees two notes of one name (12/23)', () => {
    const w = makeWorld();
    for (let i = 0; i < 4; i++) writeItemNote(w, `Item ${i}`, { status: 'active' }, 'Active');
    fs.writeFileSync(path.join(path.dirname(getItem('Item 0').path), 'Broken.md'), '---\na: [\n---\n');
    expect(getItem('Item 2').name).toBe('Item 2');
    expect(() => getItem('Item 9')).toThrow(/No work item called 'Item 9'/);
    expect(() => getItem('')).toThrow(/No work item/);
    writeItemNote(w, 'Item 2', { status: 'queued' }, 'Queued');
    expect(() => getItem('Item 2')).toThrow(/Two notes are called/);
  });

  it("gives each reader of a note properties of its own, and the new ones once its text changes", () => {
    const w = makeWorld();
    const file = writeItemNote(w, 'One', { status: 'active', depends_on: ['[[A]]'] }, 'Active');
    const first = readNote(file);
    (first.props.depends_on as string[]).push('[[B]]');
    first.props.status = 'dropped';
    expect(readNote(file).props).toMatchObject({ status: 'active', depends_on: ['[[A]]'] });
    // Same length, same moment: only the text says it changed.
    const text = fs.readFileSync(file, 'utf8');
    const when = fs.statSync(file).mtime;
    fs.writeFileSync(file, text.replace(/^status: "active"/m, 'status: "queued"'));
    fs.utimesSync(file, when, when);
    expect(readNote(file).props.status).toBe('queued');
  });
});

describe('the batches, apart from the tick', () => {
  it('run one at a time, collect every ten minutes, and give way only when their process is dead (12/23)', async () => {
    makeWorld();
    const at = new Date('2026-12-23T01:00:00');
    const lock = path.join(stateDir(), 'batches.lock');
    // Held by a live process, however long: a second sender would pay for a batch twice.
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid }));
    fs.utimesSync(lock, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    expect((await batchesRun(at)).join()).toMatch(/already/);
    expect(fs.existsSync(batchesFile())).toBe(false);
    fs.writeFileSync(lock, JSON.stringify({ pid: 999_999_999 }));
    expect(await batchesRun(at)).toEqual([]);
    expect(fs.existsSync(lock)).toBe(false);
    const collected = (): string => JSON.parse(fs.readFileSync(batchesFile(), 'utf8')).collected;
    const first = collected();
    await batchesRun(new Date(at.getTime() + 5 * 60_000));
    expect(collected()).toBe(first);
    await batchesRun(new Date(at.getTime() + 10 * 60_000));
    expect(collected()).not.toBe(first);
  });
});

describe("the tick's own lock", () => {
  it('lets one tick in, and takes over from a holder that died or whose pid is now another process', () => {
    makeWorld();
    const file = path.join(stateDir(), 'tick.lock');
    const release = tickLock()!;
    expect(release).toBeTypeOf('function');
    // While held by a live holder (another process, as far as it can tell), a second tick exits.
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid }));
    expect(tickLock()).toBeNull();
    // A holder that died: taken over.
    fs.writeFileSync(file, JSON.stringify({ pid: 999_999_999 }));
    const second = tickLock()!;
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(process.pid);
    second();
    // A live pid that started at another time isn't the holder (Windows reuses pids): taken over.
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, started: Date.now() - 365 * 24 * 3600_000 }));
    const third = tickLock()!;
    expect(third).toBeTypeOf('function');
    third();
    expect(fs.existsSync(file)).toBe(false);
    // The old file format (just a pid) still reads.
    fs.writeFileSync(file, '999999999');
    tickLock()!();
    release();
  });
});

describe('the idle check', () => {
  it("doesn't change while nothing does, and changes when Mason writes or a slot frees", () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'running', slot: 'a', holds: ['slot:a'] }, 'Active');
    const first = tickFingerprint();
    expect(tickFingerprint()).toBe(first);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'running', slot: 'a', holds: ['slot:a'], signed_off: true }, 'Active');
    const signed = tickFingerprint();
    expect(signed.split(':')[0]).toBe(first.split(':')[0]);
    expect(signed.split(':')[1]).not.toBe(first.split(':')[1]);
    writeItemNote(w, 'Queued 1', {});
    expect(tickFingerprint().split(':')[0]).not.toBe(signed.split(':')[0]);
  });

  it('changes when a closer moves an item on in the slot it holds (review to walkthrough)', () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', holds: ['slot:a'] }, 'Active');
    const review = tickFingerprint();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough', stage_state: 'pending', slot: 'a', holds: ['slot:a'] }, 'Active');
    expect(tickFingerprint().split(':')[0]).not.toBe(review.split(':')[0]);
  });

  it('notices Mason putting a blocked, signed-off item back as it was when the dispatcher last started', () => {
    const w = makeWorld();
    const run = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    // The dispatcher starts on a signed-off item (Mason's half: for-you, signed off) and starts its merge.
    writeItemNote(w, 'Beta 1', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', signed_off: true }, 'Active');
    const atStart = tickFingerprint();
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'merge', stage_state: 'running', signed_off: true, slot: 'a', holds: ['slot:a'] }, 'Active');
    withLock(() => writeStatus({ dispatcher_running: run, fingerprint: atStart }));
    withLock(() => afterDispatch(run));
    // The merge blocks (the push held), and Mason puts it back exactly as it was: that is news.
    writeItemNote(w, 'Beta 1', { status: 'blocked', stage: 'merge', stage_state: 'pending', signed_off: true, blocked_reason: 'the push to master was held' }, 'Active');
    writeItemNote(w, 'Beta 1', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', signed_off: true }, 'Active');
    expect(tickFingerprint().split(':')[1]).toBe(atStart.split(':')[1]);
    expect(tickFingerprint()).not.toBe(String(readStatus().fingerprint));
  });

  it("keeps a stage moved on by another session while the dispatcher ran as news, and takes in the dispatcher's own", () => {
    const w = makeWorld();
    const run = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', holds: ['slot:a'] }, 'Active');
    writeItemNote(w, 'Beta 2', { status: 'queued' });
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    // The dispatcher started Beta 2's build (still running at its end), and Beta 1's review closed meanwhile.
    writeItemNote(w, 'Beta 2', { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'] }, 'Active');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough', stage_state: 'pending', slot: 'a', holds: ['slot:a'] }, 'Active');
    withLock(() => writeStatus({ dispatcher_running: run, fingerprint: 'start:mason' }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).not.toBe(tickFingerprint().replace(/:.*$/, ':mason'));
    expect(String(readStatus().fingerprint)).toMatch(/Beta 1/);
    // Nothing moved behind its back: what it did is no longer news.
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).toBe(`${tickFingerprint().split(':')[0]}:mason`);
  });

  it('keeps a stage that came due while the dispatcher ran as news, and not one that was due when it started', () => {
    const w = makeWorld();
    const run = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
    // A CI check pending, due again 5 minutes ago; the dispatcher started 20 minutes ago, before it was due.
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'ci', stage_state: 'pending', attempts: 0, not_before: ago(5) }, 'Active');
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    fs.writeFileSync(path.join(run, 'started-at.txt'), ago(20));
    withLock(() => writeStatus({ dispatcher_running: run, fingerprint: 'start:mason' }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).toMatch(/moved-during-dispatch_Beta 1/);
    // Due before the dispatcher started: it saw it, so it isn't news.
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'ci', stage_state: 'pending', attempts: 0, not_before: ago(30) }, 'Active');
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).toBe(`${tickFingerprint().split(':')[0]}:mason`);
  });

  it('keeps a stage whose session ended at once, pending again at the same stage, as news', () => {
    const w = makeWorld();
    const run = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', holds: ['slot:a'], attempts: 0 }, 'Active');
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    // The dispatcher started the review; claude exited on start, so sessionEnded counted an attempt and set it pending.
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', holds: ['slot:a'], attempts: 1 }, 'Active');
    withLock(() => writeStatus({ dispatcher_running: run, fingerprint: 'start:mason' }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).toMatch(/moved-during-dispatch_Beta 1/);
  });

  it("keeps everything as news when the dispatcher's claude failed on start", () => {
    const w = makeWorld();
    const run = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit', stage_state: 'pending', slot: 'a', holds: ['slot:a'] }, 'Active');
    fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow()));
    withLock(() => writeStatus({ dispatcher_running: run, fingerprint: tickFingerprint() }));
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ exit: 1, turns: 0 }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).not.toBe(tickFingerprint());
    expect(readStatus().dispatcher_running || '').toBe('');
    // One that ran (it had turns) takes in what it saw.
    withLock(() => writeStatus({ dispatcher_running: run }));
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ exit: 0, turns: 12 }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).toBe(tickFingerprint());
    // One the usage limit stopped, with a turn (12/17, 6:22 PM): still news.
    withLock(() => writeStatus({ dispatcher_running: run }));
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ exit: 1, turns: 1, interrupted: true }));
    withLock(() => afterDispatch(run));
    expect(String(readStatus().fingerprint)).not.toBe(tickFingerprint());
  });

  it('starts no dispatcher when nothing changed, and one when something did', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    withLock(() => writeStatus({ fingerprint: tickFingerprint(), last_summary: '12/11/2026', last_cleanup: '2026-12-11' }));
    const idle = await tick(parseArgs([]));
    expect(idle.out.join('\n')).not.toMatch(/dispatcher/);
    writeItemNote(w, 'Beta 1', {});
    expect((await tick(parseArgs([]))).out).toContain('changed; would start the dispatcher (WST_NO_START)');
  });

  it("works the credit out again when Workflow.md's credit table changes, not only at a new day", async () => {
    creditWorld();
    const file = path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\| Renewal day \|.*\|$/m, '| Renewal day | |'));
    process.env.WST_NOW = '2026-12-14T00:01:00';
    withLock(() => writeStatus({ last_summary: '12/14/2026', last_cleanup: '2026-12-14' }));
    expect((await tick(parseArgs([]))).out).toContain('a new day: the credit worked out');
    expect(String(readStatus().credit_state)).toBe('none');
    // Noon, the same day: the renewal day is set. The next tick shows the credit, without waiting for midnight.
    process.env.WST_NOW = '2026-12-14T12:00:00';
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\| Renewal day \|.*\|$/m, '| Renewal day | 12 |'));
    expect((await tick(parseArgs([]))).out).toContain("Workflow.md's credit changed: the credit worked out again");
    expect(String(readStatus().credit_state)).toBe('ok');
    expect(String(readStatus().credit_renews)).toMatch(/2027-01-12/);
    // Nothing changed: not worked out again.
    expect((await tick(parseArgs([]))).out.join('\n')).not.toMatch(/credit/);
  });

  it('clears what a block left on an item Mason puts back, and starts its stage in a free slot (the pilot\'s 12.4a, 12/15)', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    const name = 'Beta 1';
    writeItemNote(w, name, {});
    const set = (values: Record<string, string | number>): void => fs.writeFileSync(getItem(name).path, setProperties(fs.readFileSync(getItem(name).path, 'utf8'), values));
    const left = { stage: 'breakit', stage_state: 'pending', attempts: 1, judge_sendbacks: 2, blocked_reason: 'the judge failed the breakit stage twice', waiting: 'blocked: waits for Mason' };
    set({ status: 'blocked', ...left });
    await tick(parseArgs([]));
    expect(getItem(name).props).toMatchObject({ status: 'blocked', blocked_reason: left.blocked_reason, waiting: left.waiting, judge_sendbacks: 2 });
    set({ status: 'active' });
    const out = (await tick(parseArgs([]))).out.join('\n');
    expect(out).toMatch(/put back: Beta 1/);
    expect(out).toMatch(/Beta 1's breakit took a free slot/);
    expect(out).toMatch(/changed;/);
    expect(getItem(name).props).toMatchObject({ status: 'active', stage: 'breakit', stage_state: 'running', attempts: 0, judge_sendbacks: 0, blocked_reason: null, waiting: null });
    expect((await tick(parseArgs([]))).out.join('\n')).not.toMatch(/put back/);
  });

  it('holds the dispatcher while the usage limit is in force', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    withLock(() => writeStatus({ usage_limit_until: '2026-12-11T16:00:00', last_summary: '12/11/2026' }));
    writeItemNote(w, 'Beta 1', {});
    expect((await tick(parseArgs([]))).out.join('\n')).toMatch(/changed; the usage limit is in force until/);
  });
});

describe('a reviewed library half', () => {
  it("waits for its app half, but comes to Mason on its own when that builds on two still to merge, as it can't start before (12/22)", () => {
    const w = makeWorld();
    settingOff(w, 'sign_off_by_rule');
    addLibrary(w);
    const half = { repo: '[[server_components]]', project: '[[Honuware]]', status: 'for-you', stage: 'review', stage_state: 'done', branch: 'claude/hw/x', skipped_checks: ['walkthrough'] };
    writeItemNote(w, 'One hw', half, 'Active');
    writeItemNote(w, 'App', { depends_on: ['[[One hw]]'] });
    expect(waitsForItsApp(getItem('One hw'))).toBe(true);
    writeItemNote(w, 'Two hw', { ...half, branch: 'claude/hw/y', status: 'active', stage: 'build', stage_state: 'running' }, 'Active');
    writeItemNote(w, 'App', { depends_on: ['[[One hw]]', '[[Two hw]]'] });
    expect(waitsForItsApp(getItem('One hw'))).toBe(false);
    expect(folderFor(getItem('One hw'))).toMatch(/For you/);
    // The other has merged: the app half can be built on this one, and brings it.
    writeItemNote(w, 'Two hw', { ...half, branch: 'claude/hw/y', status: 'completed', stage: 'ci' }, 'Active');
    expect(waitsForItsApp(getItem('One hw'))).toBe(true);
  });

  it("comes to Mason on its own from a library an app can't build on before it merges (12/23)", () => {
    const w = makeWorld();
    settingOff(w, 'sign_off_by_rule');
    const half = { repo: '[[honuware-web-components]]', status: 'for-you', stage: 'review', stage_state: 'done', branch: 'claude/hwui/x', skipped_checks: ['walkthrough'] };
    writeItemNote(w, 'One hwui', half, 'Active');
    writeItemNote(w, 'App', { depends_on: ['[[One hwui]]'] });
    expect(waitsForItsApp(getItem('One hwui'))).toBe(false);
    expect(folderFor(getItem('One hwui'))).toMatch(/For you/);
    // An app half already being built brings it, as ever.
    writeItemNote(w, 'App', { depends_on: ['[[One hwui]]'], branch: 'claude/ky/app', status: 'active', stage: 'build', stage_state: 'running' }, 'Active');
    expect(waitsForItsApp(getItem('One hwui'))).toBe(true);
  });
});

describe('an item whose base has merged', () => {
  it('counts as built on the main branch, so its sign-off can merge (12/17: two waited for good)', () => {
    const w = makeWorld();
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/app/under');
    const inMain = w.commit(w.repo, 'under.txt', 'under\n', 'Under');
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/app/rewritten');
    const notInMain = w.commit(w.repo, 'old.txt', 'old\n', 'Rewritten before it merged');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Merge under', 'claude/app/under');
    const waits = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, waiting: 'needs a restack' };
    writeItemNote(w, 'Under', { status: 'for-you', stage: 'design', stage_state: 'done', branch: 'claude/app/under', base: 'master' }, 'For you');
    writeItemNote(w, 'Rewritten', { status: 'completed', branch: 'claude/app/rewritten', base: 'master' }, 'Completed/2026/12');
    writeItemNote(w, 'Over', { ...waits, branch: 'claude/app/over', base: 'claude/app/under', base_commit: inMain }, 'For you');
    writeItemNote(w, 'Over a rewrite', { ...waits, branch: 'claude/app/over-2', base: 'claude/app/rewritten', base_commit: notInMain }, 'For you');
    // One that waits for its options is never active either: they wait for its restack, and it for them (12/24).
    writeItemNote(w, 'With options', { status: 'waiting-options', stage: 'build', stage_state: 'done', branch: 'claude/app/with-options', base: 'claude/app/under', base_commit: inMain }, 'Active');
    // One that's active is left alone: it's restacked between its stages.
    writeItemNote(w, 'Still going', { status: 'active', stage: 'fix', stage_state: 'pending', branch: 'claude/app/going', base: 'claude/app/under', base_commit: inMain }, 'Active');
    const settle = (dry = false) => withLock(() => settleMergedBases(dry));
    expect(settle()).toEqual([]); // Under is in the main branch, and its CI isn't green yet.
    const under = getItem('Under').path;
    fs.writeFileSync(under, setProperties(fs.readFileSync(under, 'utf8'), { status: 'completed' }));
    expect(settle(true).sort()).toEqual(['Over', 'With options'].map((n) => `would settle: ${n} is built on master now that Under has merged`));
    expect(prop(getItem('Over'), 'base')).toBe('claude/app/under');
    settle();
    expect(prop(getItem('Over'), 'base')).toBe('master');
    expect(prop(getItem('Over'), 'waiting')).toBe('');
    expect(prop(getItem('Over'), 'signed_off')).toBe('true');
    expect(prop(getItem('Over a rewrite'), 'base')).toBe('claude/app/rewritten');
    expect(prop(getItem('With options'), 'base')).toBe('master');
    expect(prop(getItem('With options'), 'status')).toBe('waiting-options');
    expect(prop(getItem('Still going'), 'base')).toBe('claude/app/under');
  });
});

describe("an app item's own honuware commits", () => {
  it('are carried once Mason signs the app item off: an item of the library at its merge, which the app waits for (12/21, VAMP 12)', async () => {
    const w = makeWorld();
    const lib = addLibrary(w).folder;
    process.env.WST_NOW = '2026-12-11T14:00:00';
    withLock(() => writeStatus({ last_summary: '12/11/2026', last_cleanup: '2026-12-11' }));
    w.git(lib, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-breakit-fix');
    w.commit(lib, 'rules.h', 'refuse\n', 'Refuse the signed-in account');
    w.git(lib, 'checkout', '--quiet', 'master');
    const app = writeItemNote(w, 'Beta 1', { status: 'for-you', stage: 'design', stage_state: 'done', branch: 'claude/ky/beta-1', base: 'master' }, 'For you');
    expect((await tick(parseArgs([]))).out.join('\n')).not.toMatch(/carr/);
    fs.writeFileSync(app, setProperties(fs.readFileSync(app, 'utf8'), { signed_off: true }));
    expect((await tick(parseArgs(['--dry-run']))).out).toContain("would carry Beta 1's 1 honuware commit(s) on claude/hw/beta-1-breakit-fix: an item of server_components that merges first");
    expect(listItems().map((i) => i.name)).toEqual(['Beta 1']);
    const out = (await tick(parseArgs([]))).out;
    expect(out).toContain("carried Beta 1's 1 honuware commit(s) on claude/hw/beta-1-breakit-fix: Beta 1 hw breakit-fix merges them first, and Beta 1's merge pins them");
    expect(getItem('Beta 1 hw breakit-fix').props).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'pending', signed_off_with: '[[Beta 1]]' });
    expect(getItem('Beta 1').props.depends_on).toEqual(['[[Beta 1 hw breakit-fix]]']);
    // Something changed, so the dispatcher starts, and the next tick carries nothing more.
    expect(out).toContain('changed; would start the dispatcher (WST_NO_START)');
    expect((await tick(parseArgs([]))).out.join('\n')).not.toMatch(/carr/);
  });
});

describe('folders and the master list', () => {
  it('counts only the break-it findings that nothing has settled (12/17: "12 still open", all fixed)', () => {
    const w = makeWorld();
    const line = (n: number, decision: string, ...answers: string[]): string[] => [`- **B${n}.** \`bug\` \`/x\` \`page\`: [[Finding ${n}]]`, `  - Decision: ${decision}`, ...answers.map((a) => `  - ${a}`)];
    const body = ['## Break it', '', '### Findings', ...line(1, 'fix in the item, because small', '**Fixed** in `4be07a1`: done.'), ...line(2, 'fix in the item, because small', '**Not fixed:** too big.'),
      ...line(3, 'new work item [[X]] at 4 Low, because a flow'), ...line(4, 'dropped: did not reproduce'), ...line(5, 'duplicate of [[Finding 1]]'), ...line(6, 'waiting for the night cap.'), '', '## Design', ''].join('\n');
    expect(openFindings(body)).toBe(2);
    expect(openFindings('## Break it\n\nPlans only.\n')).toBeNull();
    const file = writeItemNote(w, 'Counted', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', breakit_open: 6 }, 'For you');
    fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').split(/^## /m)[0]}\n${body}`);
    writeItemNote(w, 'Breaking', { status: 'active', stage: 'breakit', stage_state: 'running', breakit_open: 3 }, 'Active');
    withLock(() => syncFolders(new Date('2026-12-17T03:00:00')));
    expect(prop(getItem('Counted'), 'breakit_open')).toBe('2');
    expect(prop(getItem('Breaking'), 'breakit_open')).toBe('3');
  });

  it('moves each note to its folder and keeps Work items.md in step', () => {
    const w = makeWorld();
    writeItemNote(w, 'Ready', { status: 'for-you', stage: 'design', stage_state: 'done' }, 'Active');
    writeItemNote(w, 'Done', { status: 'completed', completed_on: '2026-12-01' }, 'For you');
    writeItemNote(w, 'Waiting', { status: 'queued' });
    const at = new Date('2026-12-11T14:00:00');
    // The 1st, read as the local day (not UTC midnight, the day before here).
    expect(folderFor(getItem('Done'), at)).toBe(path.join('Completed', '2026', '12', '01'));
    // Dropped with no date: filed under the day it's first seen, and still there the day after.
    writeItemNote(w, 'Dropped', { status: 'dropped' }, path.join('Completed', '2026', '12'));
    expect(folderFor(getItem('Dropped'), at)).toBe(path.join('Completed', '2026', '12', '11'));
    // A version of a page that was or wasn't picked isn't finished work (Mason, 12/16: three sat in Completed, never signed off).
    writeItemNote(w, 'Page (option A)', { status: 'chosen', completed_on: '2026-12-11' }, path.join('Completed', '2026', '12'));
    expect(folderFor(getItem('Page (option A)'), at)).toBe('Options');
    const out = withLock(() => syncFolders(at));
    expect(fs.existsSync(path.join(w.vault, 'Options', 'Page (option A).md'))).toBe(true);
    expect(getItem('Page (option A)').path).toContain(path.join('Options', 'Page'));
    expect(out).toContain(`Ready: Active → For you`);
    expect(fs.existsSync(path.join(w.vault, 'For you', 'Ready.md'))).toBe(true);
    expect(fs.existsSync(path.join(w.vault, 'Completed', '2026', '12', '01', 'Done.md'))).toBe(true);
    expect(folderFor(getItem('Dropped'), new Date('2026-12-12T14:00:00'))).toBe(path.join('Completed', '2026', '12', '11'));
    const master = fs.readFileSync(path.join(w.vault, 'Work items.md'), 'utf8');
    expect(master).toContain('- [[For you/Ready|Ready]] · For you');
    expect(master).toContain('- [[Completed/2026/12/01/Done|Done]] · Completed');
    expect(master).toContain('- [[Queued/Waiting|Waiting]] · Queued');
    expect(withLock(() => syncFolders(at))).toEqual([]);
  });
});

describe("a commit's signature", () => {
  it("names the stage's own model", () => {
    expect(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-opus-5', 'claude-fable-5-2', 'sonnet'].map(modelName)).toEqual(['Claude Sonnet 5.6', 'Claude Opus 5.6', 'Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Haiku 4.5', 'Claude Opus 5', 'Claude Fable 5.2', 'Claude']);
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'running', slot: 'a', branch: 'claude/ky/beta-1', base: 'master', base_commit: 'abc' }, 'Active');
    const def = loadWorkflow().stages.get('review')!;
    expect(buildPrompt(def, getItem('Beta 1'), 'C:/run', { model_name: 'never this' })).toContain(`Co-Authored-By: ${modelName(def.model)} <noreply@anthropic.com>`);
  });
});

describe("the build prompt's gate runs", () => {
  it("are the gate_runs budget, not a number of its own (VAMP 4 stopped at 6 of 10 on 12/16)", () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', branch: 'claude/ky/beta-1', base: 'master', base_commit: 'abc' }, 'Active');
    const workflow = loadWorkflow();
    const prompt = buildPrompt(workflow.stages.get('build')!, getItem('Beta 1'), 'C:/run');
    expect(prompt).toContain(`At most ${budget(workflow, 'gate_runs')} runs in this stage.`);
  });
});

describe('a dry run (10.1)', () => {
  it("runs the dispatcher on a copy of the vault: it sees its own claims fill the slots, and the real notes don't change", async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    for (const n of ['Dry A', 'Dry B', 'Dry C']) writeItemNote(w, n, {});
    const before = allNotes(w.vault).map((f) => fs.readFileSync(f, 'utf8'));
    // A stand-in dispatcher: three starts for two slots, then the third's reason, as the prompt asks.
    const seen = path.join(w.root, 'seen.json');
    const fake = path.join(w.root, 'fake-dispatcher.mjs');
    fs.writeFileSync(fake, [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
      `const wst = (...a) => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ${JSON.stringify(WST)}, ...a], { env: process.env, encoding: 'utf8' });`,
      "const prompt = fs.readFileSync(0, 'utf8');",
      `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ vault: process.env.WORKSTATION_WORK_VAULT, dry: process.env.WST_DRY_RUN, note: prompt.includes('## This is a dry run') }));`,
      "for (const n of ['Dry A', 'Dry B', 'Dry C']) wst('dispatchAgent', n, '--stage', 'build');",
      "wst('recordDecision', '--item', 'Dry C', '--waiting', 'waits for a slot');",
      "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.01 }) + '\\n');",
    ].join('\n'));
    process.env.WST_CLAUDE = fake;
    process.env.WST_NO_START = '';

    const out = (await tick(parseArgs(['--dry-run']))).out.join('\n');
    const s = JSON.parse(fs.readFileSync(seen, 'utf8'));
    expect(s.dry).toBe('1');
    expect(s.note).toBe(true);
    expect(s.vault).not.toBe(w.vault);
    expect(out).toMatch(/would dispatch Dry A: build in slot a/);
    expect(out).toMatch(/would dispatch Dry B: build in slot b/);
    expect(out).toMatch(/refused Dry C: /);
    expect(out).toContain('waits: Dry C: waits for a slot');
    // The claims and the reason are in the copy; the real vault is byte for byte as it was.
    expect(fs.readFileSync(path.join(s.vault, 'Queued', 'Dry A.md'), 'utf8')).toMatch(/^slot: a$/m);
    expect(allNotes(w.vault).map((f) => fs.readFileSync(f, 'utf8'))).toEqual(before);
    // Under WST_DRY_RUN, a write to a vault that isn't a dry run's copy is refused.
    process.env.WST_DRY_RUN = '1';
    try {
      expect(() => withLock(() => writeStatus({ paused: true }))).toThrow(/A dry run changes nothing/);
    } finally {
      delete process.env.WST_DRY_RUN;
    }
  });
});

describe("the night's explore item", () => {
  it('is made up to three times a night, one at a time, for the next persona each, when a slot is idle (12/21: the plan pays)', () => {
    creditWorld();
    exploreOnApp();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    expect(withLock(() => maybeExplore(new Date('2026-12-10T15:00:00')))).toEqual([]);
    const made = withLock(() => maybeExplore(night));
    expect(made[0]).toMatch(/^made Explore .* persona 1$/);
    const item = listItems().find((i) => prop(i, 'kind') === 'explore')!;
    expect(prop(item, 'persona')).toBe('1');
    expect(String(readStatus().explore_night)).toBe('2026-12-10');
    // One at a time: not while this one is open.
    expect(withLock(() => maybeExplore(new Date('2026-12-11T01:00:00')))).toEqual([]);
    const finish = (): void => {
      const open = listItems().find((i) => prop(i, 'kind') === 'explore' && prop(i, 'status') !== 'completed')!;
      fs.writeFileSync(open.path, setProperties(fs.readFileSync(open.path, 'utf8'), { status: 'completed' }));
    };
    finish();
    expect(withLock(() => maybeExplore(new Date('2026-12-11T01:00:00')))[0]).toMatch(/persona 2$/);
    finish();
    expect(withLock(() => maybeExplore(new Date('2026-12-11T02:00:00')))[0]).toMatch(/persona 3$/);
    expect(readStatus().explore_runs_tonight).toBe(3);
    finish();
    // The third was the night's last.
    expect(withLock(() => maybeExplore(new Date('2026-12-11T03:00:00')))).toEqual([]);
    // A night that began with one made before the count existed counts it as one.
    withLock(() => writeStatus({ explore_night: '2026-12-11', explore_runs_tonight: '' }));
    expect(withLock(() => maybeExplore(new Date('2026-12-11T23:00:00')))[0]).toMatch(/persona 4$/);
    expect(readStatus().explore_runs_tonight).toBe(2);
  });

  it('is made once a night while explore pays with the credit, as before 12/21', () => {
    creditWorld();
    exploreOnApp();
    exploreOnCredit();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    fs.writeFileSync(path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md'), fs.readFileSync(path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md'), 'utf8').replace(/^\| Runs a night \| 3:/m, '| Runs a night | 1:'));
    expect(withLock(() => maybeExplore(night))[0]).toMatch(/persona 1$/);
    const open = listItems().find((i) => prop(i, 'kind') === 'explore')!;
    fs.writeFileSync(open.path, setProperties(fs.readFileSync(open.path, 'utf8'), { status: 'completed' }));
    expect(withLock(() => maybeExplore(new Date('2026-12-11T01:00:00')))).toEqual([]);
  });

  it("gives each session its own Playwright CLI browser, even two worlds' runs of the same name", () => {
    const one = browserSession(path.join(os.tmpdir(), 'evals', 'one', 'state', 'runs', '2026-12-12', 'toy-1.14-breakit-1'));
    const two = browserSession(path.join(os.tmpdir(), 'evals', 'two', 'state', 'runs', '2026-12-12', 'toy-1.14-breakit-1'));
    expect(one).toMatch(/^toy-1-14-breakit-1-[0-9a-f]{6}$/);
    expect(two).not.toBe(one);
    expect(browserSession(path.join(os.tmpdir(), 'evals', 'one', 'state', 'runs', '2026-12-12', 'toy-1.14-breakit-1'))).toBe(one);
  });

  it('starts with its whole prompt filled in, and its slot on the main branch, detached', () => {
    const w = creditWorld();
    exploreOnApp();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    withLock(() => maybeExplore(night));
    const made = listItems().find((i) => prop(i, 'kind') === 'explore')!;
    const folder = w.slot('a');
    w.git(folder, 'checkout', '--quiet', '-b', 'claude/ky/leftover');
    dispatchAgent(parseArgs([made.name, '--no-start']));
    const item = getItem(made.name);
    // An explore item has no plan doc: common.md's {doc} and {phase} read `none`, not a hole.
    const prompt = buildPrompt(loadWorkflow().stages.get('explore')!, item, prop(item, 'run'));
    expect(prompt).not.toMatch(/\{(doc|phase|folder|main)\}/);
    // Its settings deny `git checkout`, so the kernel put the slot on master, detached.
    expect(w.git(folder, 'rev-parse', 'HEAD').trim()).toBe(w.git(w.repo, 'rev-parse', 'master').trim());
    expect(() => w.git(folder, 'symbolic-ref', '-q', 'HEAD')).toThrow();
    // Master moves on, and the explore is tried again: it starts from master as it is now, not the last start (12/21).
    const firstRun = prop(item, 'run');
    const firstStart = JSON.parse(fs.readFileSync(path.join(firstRun, 'start.json'), 'utf8')).head;
    fs.writeFileSync(path.join(firstRun, 'end.json'), JSON.stringify({ reason: 'claude exited' }));
    const moved = w.commit(w.repo, 'other.txt', 'merged\n', 'Another item merged');
    fs.writeFileSync(item.path, setProperties(fs.readFileSync(item.path, 'utf8'), { stage_state: 'pending', attempts: 1, slot: '', holds: [] }));
    dispatchAgent(parseArgs([made.name, '--no-start']));
    const again = getItem(made.name);
    expect(prop(again, 'run')).not.toBe(firstRun);
    expect(w.git(folder, 'rev-parse', 'HEAD').trim()).toBe(moved);
    expect(moved).not.toBe(firstStart);
    expect(JSON.parse(fs.readFileSync(path.join(prop(again, 'run'), 'start.json'), 'utf8')).head).toBe(moved);
  });

  it("isn't made when today's explore allowance is used, and per-item checks still go (paid with the credit)", () => {
    const w = creditWorld();
    exploreOnApp();
    exploreOnCredit();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-10T22:00:00', share: 'explore', usd: 1.4, what: 'explore session', item: 'x' }) + '\n');
    expect(withLock(() => maybeExplore(night))[0]).toMatch(/^no explore item: today's explore allowance \(1\.3636 USD\) is used/);
    expect(listItems()).toEqual([]);
  });

  it("isn't made while the month is spent (paid with the credit); paid with the plan, it is", () => {
    const w = creditWorld();
    exploreOnApp();
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-05T10:00:00', share: 'items', usd: 100, what: 'x', item: '' }) + '\n');
    process.env.WST_NOW = '2026-12-10T23:00:00';
    expect(withLock(() => maybeExplore(new Date('2026-12-10T23:00:00')))[0]).toMatch(/^made Explore/);
    for (const i of listItems()) fs.rmSync(i.path);
    withLock(() => writeStatus({ explore_night: '', explore_runs_tonight: '' }));
    exploreOnCredit();
    expect(withLock(() => maybeExplore(new Date('2026-12-10T23:00:00')))[0]).toMatch(/no explore item: the month's 100 USD is spent/);
  });
});

describe('night checks', () => {
  it('are due from 1 to 6 AM: nightly ones each night, weekly ones every seven, the rest never', () => {
    const w = makeWorld();
    nightGates(w);
    expect(nightChecksDue(new Date('2026-12-12T00:30:00'), {})).toEqual([]);
    expect(nightChecksDue(new Date('2026-12-12T02:00:00'), {})).toEqual(['app-crawl', 'app-fuzz']);
    expect(nightChecksDue(new Date('2026-12-13T02:00:00'), { 'app-crawl': '2026-12-12', 'app-fuzz': '2026-12-12' })).toEqual(['app-crawl']);
    expect(nightChecksDue(new Date('2026-12-19T02:00:00'), { 'app-crawl': '2026-12-19', 'app-fuzz': '2026-12-12' })).toEqual(['app-fuzz']);
    expect(nightChecksDue(new Date('2026-12-12T06:00:00'), {})).toEqual([]);
  });

  it('start the nightly Windows run once a night from 1 AM, only when the repo notes define its gates', () => {
    const w = makeWorld();
    expect(windowsNightDue(new Date('2026-12-12T02:00:00'), {})).toBe(false);
    fs.appendFileSync(path.join(w.vault, 'Repos', 'app.md'), '| `nightly-win` | `app-win` |\n');
    expect(windowsNightDue(new Date('2026-12-12T00:30:00'), {})).toBe(false);
    expect(windowsNightDue(new Date('2026-12-12T01:00:00'), {})).toBe(true);
    expect(windowsNightDue(new Date('2026-12-12T03:00:00'), { 'nightly-windows': '2026-12-12' })).toBe(false);
    expect(windowsNightDue(new Date('2026-12-13T01:30:00'), { 'nightly-windows': '2026-12-12' })).toBe(true);
    expect(windowsNightDue(new Date('2026-12-13T06:00:00'), {})).toBe(false);
  });
});

describe('the daily clean-up', () => {
  it("removes a month-old item's screenshots but keeps its script, and old run records that didn't fail", () => {
    const w = makeWorld();
    writeItemNote(w, 'Old', { status: 'completed', completed_on: '2026-11-01' }, path.join('Completed', '2026', '11'));
    const note = path.join(w.vault, 'Completed', '2026', '11', 'Old.md');
    fs.appendFileSync(note, '\n![[media/Old/run-1/01.png]]\n');
    const run = path.join(w.vault, 'media', 'Old', 'run-1');
    fs.mkdirSync(run, { recursive: true });
    for (const f of ['01.png', 'walkthrough.mp4', 'walkthrough.mjs']) fs.writeFileSync(path.join(run, f), 'x');
    expect(mediaCleanup(new Date('2026-11-20T10:00:00'))).toEqual([]);
    expect(mediaCleanup(new Date('2026-12-11T10:00:00'))).toEqual(['Old: 2 screenshots and recordings removed']);
    expect(fs.readdirSync(run)).toEqual(['walkthrough.mjs']);
    expect(fs.readFileSync(note, 'utf8')).toContain('Screenshots and recording removed on 12/11/2026.');

    const runs = path.join(w.state, 'runs', '2026-08-01');
    for (const [name, end] of [['ok', '{"exit":0}'], ['failed', '{"exit":1}']]) {
      fs.mkdirSync(path.join(runs, name), { recursive: true });
      fs.writeFileSync(path.join(runs, name, 'end.json'), end);
    }
    expect(pruneRuns(new Date('2026-12-11T10:00:00'))).toEqual(['1 run records older than 90 days removed']);
    expect(fs.readdirSync(runs)).toEqual(['failed']);
  });
});

// ---------------------------------------------------------------- C4

function wst(argv: string[], cwd: string, killAfter?: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { env: process.env, cwd, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = killAfter === undefined ? null : setTimeout(() => child.kill('SIGKILL'), killAfter);
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(what: string, done: () => boolean, ms = 90_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(250);
  }
}

function allNotes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allNotes(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
}

const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);

describe('a tick killed at any point (C4)', () => {
  it('leaves every note readable, and the next tick starts nothing a second time', async () => {
    const w = creditWorld();
    exploreOnApp();
    const nightRuns = nightGates(w);
    // A stand-in claude: each session writes its run folder; the summary sends its line as the real one would.
    const starts = path.join(w.root, 'sessions.txt');
    const fake = path.join(w.root, 'fake-claude.mjs');
    fs.writeFileSync(fake, [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
      `fs.appendFileSync(${JSON.stringify(starts)}, (process.env.WST_RUN ?? '') + '\\n');`,
      `if ((process.env.WST_RUN ?? '').includes('summary')) spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ${JSON.stringify(WST)}, 'sendSummary', '--none'], { env: process.env, stdio: 'inherit' });`,
      "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.01 }) + '\\n');",
    ].join('\n'));
    process.env.WST_CLAUDE = fake;
    process.env.WST_NO_START = '';

    /** Ticks until nothing runs and `more` is met (it returns what's missing, or '' when met). */
    const settle = async (more: () => string = () => ''): Promise<void> => {
      // Ticks go on meanwhile, as Task Scheduler's would (every few seconds here, not every minute).
      let why = '';
      let ticking = true;
      const ticker = (async () => {
        while (ticking) {
          await wst(['tick'], w.root);
          await sleep(2000);
        }
      })();
      try {
        await waitFor('the night checks and sessions to end', () => {
          const status = readStatus();
          const queue = path.join(w.state, 'queue');
          const waiting = fs.existsSync(path.join(queue, 'waiting')) ? fs.readdirSync(path.join(queue, 'waiting')) : [];
          const running = path.join(queue, 'running.json');
          const missing = more();
          why = `running: ${fs.existsSync(running) ? fs.readFileSync(running, 'utf8') : 'none'}; waiting: ${waiting.join(', ') || 'none'}; dispatcher_running: ${String(status.dispatcher_running ?? '')}; ${missing}`;
          return !fs.existsSync(running) && waiting.length === 0 && !String(status.dispatcher_running ?? '') && !missing;
        });
      } catch (e) {
        throw new Error(`${(e as Error).message} ${why}`);
      } finally {
        ticking = false;
        await ticker;
      }
    };

    // At 2:30 AM: the dispatcher, the night's explore item and two night checks are due.
    process.env.WST_NOW = '2026-12-12T02:30:00';
    for (const ms of [150, 400, 700, 1000, 1400, 1900, 2600, 3500]) await wst(['tick'], w.root, ms);
    const full = await wst(['tick'], w.root);
    expect(full.code, full.out).toBe(0);
    // A check is recorded, then started: a tick killed between the two misses that night's run (tick.ts says so), so
    // one may be missing, but only one that was recorded, and none runs twice. 20 seconds is plenty for both to start.
    const recorded = (): string[] => Object.keys(JSON.parse(fs.readFileSync(path.join(w.state, 'tick.json'), 'utf8')).nightRuns ?? {}).filter((g) => g.startsWith('app-')).sort();
    const enough = Date.now() + 20_000;
    await settle(() => {
      const ran = lines(nightRuns);
      return ran.length >= 2 || (ran.length === 1 && recorded().length === 2 && Date.now() > enough) ? '' : `the night checks (ran: ${ran.join(', ') || 'none'}; recorded: ${recorded().join(', ') || 'none'})`;
    });

    for (const file of allNotes(w.vault)) expect(() => readNote(file), file).not.toThrow();
    expect(listItems().filter((i) => prop(i, 'kind') === 'explore')).toHaveLength(1);
    const ran = lines(nightRuns).sort();
    expect(new Set(ran).size, ran.join()).toBe(ran.length);
    expect(recorded()).toEqual(['app-crawl', 'app-fuzz']);
    expect(recorded()).toEqual(expect.arrayContaining(ran));
    expect(fs.existsSync(path.join(w.state, 'tick.lock'))).toBe(false);

    // At 10 AM: the summary, once.
    process.env.WST_NOW = '2026-12-12T10:00:00';
    for (const ms of [150, 500, 900, 1400, 2000]) await wst(['tick'], w.root, ms);
    await settle(() => (String(readStatus().last_summary ?? '') === '12/12/2026' ? '' : 'the summary'));
    await settle();
    expect(lines(starts).filter((l) => l.includes('summary'))).toHaveLength(1);
    expect(lines(nightRuns).sort()).toEqual(ran);
    for (const file of allNotes(w.vault)) expect(() => readNote(file), file).not.toThrow();
    // Nothing was sent twice.
    const sent = lines(w.env.WST_NOTIFY_LOG).map((l) => JSON.parse(l)).map((n) => `${n.at}|${n.key}|${n.text}`);
    expect(new Set(sent).size).toBe(sent.length);
  }, 240_000);
});

describe("the tick and the claims (Workflow.md § The six calls)", () => {
  const quiet = (): void => withLock(() => writeStatus({ fingerprint: tickFingerprint(), last_summary: '12/11/2026', last_cleanup: '2026-12-11' }));

  it("keeps up this PC's own before it looks for late ones: hours without a tick take nothing back, whatever the setting is", async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T09:00:00';
    process.env.WST_SIX_CALLS = '2';
    writeItemNote(w, 'Beta 1', {});
    dispatchAgent(parseArgs(['Beta 1']));
    quiet();
    process.env.WST_SIX_CALLS = '0';
    process.env.WST_NOW = '2026-12-11T14:00:00';
    // A dry run says nothing and takes nothing.
    await tick(parseArgs(['--dry-run']));
    expect(readClaim(1)?.until).toBe(offsetStamp(new Date('2026-12-11T09:15:00')));
    await tick(parseArgs([]));
    expect(readClaim(1)).toMatchObject({ state: 'open', until: offsetStamp(new Date('2026-12-11T14:15:00')) });
    expect(getItem('Beta 1').props).toMatchObject({ stage_state: 'running' });
  });

  it("takes back another worker's that wasn't heard, and says so", async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T09:00:00';
    writeItemNote(w, 'Beta 1', {});
    expect(answer({ call: 'join', worker: { name: 'laptop', slots: { app: ['a'] }, merges: false, memoryGB: 16, docker: true }, holding: [] }).ok).toBe(true);
    askFor('Beta 1', parseArgs(['Beta 1']));
    answer({ call: 'claim', worker: 'laptop', holding: [] });
    quiet();
    process.env.WST_NOW = '2026-12-11T09:16:00';
    expect((await tick(parseArgs([]))).out).toContain("Beta 1's build waits for a worker again: laptop wasn't heard from after 2026-12-11T09:00:00 (claim 1)");
    expect(openClaims()).toEqual([]);
    // The same tick starts what waits, so it has a new run already.
    expect(readClaim(1)?.state).toBe('taken-back');
    expect(getItem('Beta 1').props).toMatchObject({ stage: 'build', stage_state: 'running', resumes: 1, attempts: 0 });
    expect(prop(getItem('Beta 1'), 'run')).not.toBe(readClaim(1)?.run);
  });
});
