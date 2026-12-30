// Merge batches (OQ-45, Workflow.md § Pushing, Merge batches): picking a batch, the items its lead's session merges,
// the tick sending them back when the lead stops, dropBatch, and one push for the lot.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answer } from './calls.ts';
import { runCheck } from './checks.ts';
import { readClaim } from './claims.ts';
import { close } from './closers.ts';
import { loadWorkflow } from './definitions.ts';
import { itemHistory } from './history.ts';
import { getItem, getRepo, itemSlug, list, listItems, num, prop, slotPlace } from './items.ts';
import { parseArgs } from './kernel.ts';
import { settleBatches } from './merge-batch.ts';
import { workflowDir } from './paths.ts';
import { buildPrompt } from './sessions.ts';
import { dispatchAgent, dropBatch, escalateToHuman, planStage, report, sessionEnded } from './state.ts';
import { neverStarted, tickFingerprint } from './tick.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { setProperties, withLock, writeText } from './vault.ts';

let w: World;
const args = (...a: string[]): ReturnType<typeof parseArgs> => parseArgs(a);
const item = (name: string): ReturnType<typeof getItem> => getItem(name);
const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
const SIGNED = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, base: 'master' };

beforeEach(() => {
  w = makeWorld({ gates: 'app-item' });
});
afterEach(() => {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
  delete process.env.WST_WORKFLOW_DIR;
  delete process.env.WST_SIX_CALLS;
});

/** A signed-off item whose branch has one commit of its own, cut from `on` (master, or the branch it's stacked on). */
function signed(name: string, props: Record<string, unknown> = {}, on = 'master'): string {
  const branch = `claude/ky/${itemSlug(name)}`;
  props = { base_commit: w.git(w.repo, 'rev-parse', on), ...props };
  w.git(w.repo, 'checkout', '--quiet', '-b', branch, on);
  w.commit(w.repo, `${itemSlug(name)}.txt`, `${name}\n`, name);
  w.git(w.repo, 'checkout', '--quiet', 'master');
  writeItemNote(w, name, { ...SIGNED, branch, ...props }, 'For you');
  return name;
}

/** The setting, in a copy of the workflow folder. */
function batchSize(n: number): void {
  const dir = path.join(w.root, 'workflow');
  fs.cpSync(workflowDir(), dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toMatch(/\| `merge_batch_size` \| \d+ \|/);
  fs.writeFileSync(file, text.replace(/\| `merge_batch_size` \| \d+ \|/, `| \`merge_batch_size\` | ${n} |`));
  process.env.WST_WORKFLOW_DIR = dir;
}

/** As the lead's merge session runs its commands. */
function asSession(name: string): void {
  process.env.WST_ITEM = name;
  process.env.WST_STAGE = 'merge';
  process.env.WST_RUN = prop(item(name), 'run');
}

describe('picking a merge batch', () => {
  it("takes the repo's other items that may merge now, in the line's order, one stacked on another after it, up to the setting", () => {
    batchSize(4);
    signed('Beta 1');
    signed('Beta 4', { priority: '2 High' });
    signed('Beta 3', { priority: '4 Low' });
    // Stacked on Beta 3: it joins once Beta 3 has, and raises Beta 3 to its own priority (dispatcher.R6).
    signed('Beta 2', { depends_on: ['[[Beta 3]]'] }, 'claude/ky/beta-3');
    signed('Beta 5', { priority: '5 Someday' });
    // None of these may merge now, or may merge in a batch.
    signed('Not yet', { signed_off: false });
    signed('Alone', { merge_alone: true });
    signed('Windows nightly app 12-21', { doc: '', phase: '' });
    writeItemNote(w, 'Building', { status: 'active', stage: 'build', stage_state: 'running', branch: 'claude/ky/building' }, 'Active');
    signed('Waits', { depends_on: ['[[Building]]'] });
    const out = dispatchAgent(args('Beta 1', '--no-start'));
    expect(out[0]).toMatch(/dispatched Beta 1: merge in slot c .* with Beta 4, Beta 3, Beta 2 in its batch/);
    const batch = ['Beta 1', 'Beta 4', 'Beta 3', 'Beta 2'];
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'running', slot: 'c', merge_batch: batch });
    for (const name of batch.slice(1)) {
      const c = item(name);
      expect(c.props, name).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'running', merge_batch: batch });
      expect(prop(c, 'slot'), name).toBe('');
      // A run of its own, for its history and its note's and plan doc's starting copies; no session.
      expect(prop(c, 'run')).not.toBe(prop(item('Beta 1'), 'run'));
      for (const f of ['start.json', 'start-note.md', 'wst.jsonl']) expect(fs.existsSync(path.join(prop(c, 'run'), f)), `${name} ${f}`).toBe(true);
    }
    for (const name of ['Beta 5', 'Not yet', 'Alone', 'Windows nightly app 12-21', 'Waits']) expect(item(name).props, name).toMatchObject({ status: 'for-you' });
    expect(list(item('Beta 5'), 'merge_batch')).toEqual([]);
    // The session is told every item in merge order, with its branch, note and phase.
    const run = prop(item('Beta 1'), 'run');
    const prompt = buildPrompt(loadWorkflow().stages.get('merge')!, item('Beta 1'), run);
    expect(prompt).toMatch(/^# Merge Beta 1's batch/);
    expect(prompt).toMatch(/1\. \*\*Beta 1\*\*.*`claude\/ky\/beta-1`[\s\S]*2\. \*\*Beta 4\*\*[\s\S]*3\. \*\*Beta 3\*\*[\s\S]*4\. \*\*Beta 2\*\*: branch `claude\/ky\/beta-2`; note `[^`]*Beta 2\.md`; plan `[^`]*Plan\.md`, phase \*\*7\.9\*\*/);
  });

  it('merges what is signed off though an unfinished item holds its hot files, and takes only the free ones (Mason, 12/23)', () => {
    batchSize(10);
    const files = { hot_files: ['main.cpp', 'free.cpp'] };
    writeItemNote(w, 'Building', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', branch: 'claude/ky/building', hot_files: ['main.cpp'], holds: ['slot:a', 'hot:app:main.cpp'] }, 'Active');
    signed('Beta 1', files);
    signed('Beta 2', { hot_files: ['main.cpp'] });
    signed('Sweep', { hot_files: ['everything'] });
    expect(dispatchAgent(args('Beta 1', '--no-start'))[0]).toMatch(/with Beta 2, Sweep in its batch/);
    expect(list(item('Beta 1'), 'holds')).toEqual(['slot:c', 'hot:app:free.cpp']);
    for (const name of ['Beta 2', 'Sweep']) expect(list(item(name), 'holds'), name).toEqual([]);
    expect(list(item('Building'), 'holds')).toEqual(['slot:a', 'hot:app:main.cpp']);
    // Anything but a merge is still refused, on the merge's file too.
    for (const f of ['main.cpp', 'free.cpp']) {
      writeItemNote(w, `New ${f}`, { status: 'queued', hot_files: [f] });
      expect(() => dispatchAgent(args(`New ${f}`, '--no-start')), f).toThrow(new RegExp(`holds the hot file ${f}`));
    }
  });

  it('merges one item alone at a setting of 1, exactly as before', () => {
    batchSize(1);
    signed('Beta 1');
    signed('Beta 2');
    const out = dispatchAgent(args('Beta 1', '--no-start'));
    expect(out[0]).not.toMatch(/batch/);
    expect(fs.readFileSync(item('Beta 1').path, 'utf8')).not.toMatch(/merge_batch/);
    expect(item('Beta 2').props).toMatchObject({ status: 'for-you' });
    expect(buildPrompt(loadWorkflow().stages.get('merge')!, item('Beta 1'), prop(item('Beta 1'), 'run'))).toMatch(/^# Merge Beta 1\r?\n\r?\nMason has signed it off\./);
  });

  it('gives no batch to an item that merges alone: one whose batch was dropped, or a Windows nightly item', () => {
    signed('Alone', { merge_alone: true });
    signed('Beta 2');
    dispatchAgent(args('Alone', '--no-start'));
    expect(list(item('Alone'), 'merge_batch')).toEqual([]);
    expect(item('Beta 2').props).toMatchObject({ status: 'for-you' });
    set('Alone', { status: 'completed', slot: '', holds: [] });
    signed('Windows nightly app 12-21', { doc: '', phase: '' });
    dispatchAgent(args('Windows nightly app 12-21', '--no-start'));
    expect(list(item('Windows nightly app 12-21'), 'merge_batch')).toEqual([]);
    expect(item('Beta 2').props).toMatchObject({ status: 'for-you' });
  });
});

describe("a batch's other items", () => {
  function batchOfThree(): void {
    signed('Beta 1');
    signed('Beta 2');
    signed('Beta 3');
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
  }

  it('are never started, escalated or closed on their own, and their missing session is no news to the tick', () => {
    batchOfThree();
    for (const flags of [[], ['--restart'], ['--resume']]) expect(() => dispatchAgent(args('Beta 2', ...flags)), flags.join(' ')).toThrow(/Beta 2 merges in Beta 1's batch/);
    expect(() => escalateToHuman(args('--item', 'Beta 2', '--reason', 'stuck'))).toThrow(/merges in Beta 1's batch: escalate Beta 1/);
    expect(() => close('submitMerge', args('--item', 'Beta 2'))).toThrow(/merges in Beta 1's batch: its merge closes with Beta 1's submitMerge/);
    // Nor does the tick take them for a stage whose session never started, however long the batch runs.
    const old = new Date(Date.now() - 40 * 60_000);
    for (const name of ['Beta 2', 'Beta 3']) fs.utimesSync(path.join(prop(item(name), 'run'), 'start.json'), old, old);
    expect(neverStarted(new Date(), false)).toEqual([]);
    expect(item('Beta 2').props).toMatchObject({ stage: 'merge', stage_state: 'running', merge_batch: ['Beta 1', 'Beta 2', 'Beta 3'] });
    // A session that ended would be news; theirs never started, and isn't.
    const before = tickFingerprint();
    set('Beta 2', { run: '' });
    set('Beta 3', { run: '' });
    expect(tickFingerprint()).toBe(before);
  });

  it("are reported on by their lead's session, and by no other", () => {
    batchOfThree();
    signed('Other');
    asSession('Beta 1');
    expect(report(args('--item', 'Beta 2', '--merge-conflicts', '2'))[0]).toBe('Beta 2: merge_conflicts = 2');
    expect(num(item('Beta 2'), 'merge_conflicts')).toBe(2);
    expect(() => report(args('--item', 'Other', '--merge-conflicts', '1'))).toThrow(/This session is Beta 1's merge stage; it can't act on Other/);
    asSession('Beta 2');
    expect(() => report(args('--item', 'Beta 3', '--merge-conflicts', '1'))).toThrow(/it can't act on Beta 3/);
  });

  it("go back to Mason, signed off, when their lead's merge stops before its push, and join it again when it starts again", () => {
    batchOfThree();
    sessionEnded(args('Beta 1', '--reason', 'the session ended'));
    expect(settleBatches().sort()).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    for (const name of ['Beta 2', 'Beta 3']) {
      expect(item(name).props, name).toMatchObject({ status: 'for-you', stage: 'merge', stage_state: 'done', signed_off: true });
      expect(list(item(name), 'merge_batch'), name).toEqual([]);
      expect(fs.existsSync(path.join(prop(item(name), 'run'), 'end.json')), name).toBe(true);
    }
    expect(list(item('Beta 1'), 'merge_batch')).toEqual([]);
    expect(settleBatches()).toEqual([]);
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    expect(item('Beta 3').props).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'running' });
  });
});

describe('a batch whose session ended after it reached the main branch, before the push (12/23)', () => {
  it('is picked again as it was, whatever has been signed off since, and nothing merges before it', () => {
    batchSize(2);
    signed('Beta 1', { priority: '3 Normal' });
    signed('Beta 2', { priority: '3 Normal' });
    signed('Beta 3', { priority: '3 Normal' });
    for (const name of ['Beta 1', 'Beta 2', 'Beta 3']) {
      const branch = prop(item(name), 'branch');
      w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', `Merge ${branch}: ${name}`, branch);
    }
    // Signed off meanwhile, and first in the line.
    signed('Urgent', { priority: '1 Urgent' });
    expect(() => dispatchAgent(args('Urgent', '--no-start'))).toThrow(/Urgent merges after Beta 1, whose merge is on master already and hasn't been pushed/);
    expect(() => dispatchAgent(args('Beta 2', '--no-start'))).toThrow(/Beta 2 merges after Beta 1/);
    dispatchAgent(args('Beta 1', '--no-start'));
    // All three, past the setting, in the order they were merged.
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    expect(item('Urgent').props).toMatchObject({ status: 'for-you' });
  });

  it('is left to the line once it is pushed', () => {
    signed('Beta 1');
    signed('Urgent', { priority: '1 Urgent' });
    const branch = prop(item('Beta 1'), 'branch');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', `Merge ${branch}: Beta 1`, branch);
    w.git(w.repo, 'push', '--quiet', 'origin', 'master');
    dispatchAgent(args('Urgent', '--no-start'));
    expect(list(item('Urgent'), 'merge_batch')[0]).toBe('Urgent');
  });
});

describe('dropBatch', () => {
  it('is refused outside the session that leads a batch', () => {
    signed('Beta 1');
    signed('Beta 2');
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(() => dropBatch(args('--reason', 'x'))).toThrow(/only the session that leads a merge batch/);
    asSession('Beta 2');
    expect(() => dropBatch(args('--reason', 'x'))).toThrow(/only the session that leads a merge batch/);
    asSession('Beta 1');
    expect(() => dropBatch(args())).toThrow(/needs --reason/);
    expect(() => dropBatch(args('--only', 'Beta 9', '--reason', 'x'))).toThrow(/Beta 9 isn't one of the others in Beta 1's batch/);
  });

  it('takes one item out (and what is stacked on it), then the whole batch, back to the line one at a time, counting nothing', () => {
    signed('Beta 1');
    signed('Beta 2');
    signed('Beta 3');
    signed('Beta 4', { depends_on: ['[[Beta 3]]'] }, 'claude/ky/beta-3');
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2', 'Beta 3', 'Beta 4']);
    const folder = slotPlace(getRepo('app'), 'c').folder;
    const master = w.git(w.repo, 'rev-parse', 'master');
    w.git(folder, 'checkout', '--quiet', '--detach', 'master');
    w.git(folder, 'merge', '--no-ff', '-m', 'Merge claude/ky/beta-1: Beta 1', 'claude/ky/beta-1');
    asSession('Beta 1');
    const out = dropBatch(args('--only', 'Beta 3', '--reason', 'its migration clashes with Beta 1s'));
    expect(out[0]).toMatch(/Beta 3 and Beta 4 are out of the batch/);
    for (const name of ['Beta 3', 'Beta 4']) {
      expect(item(name).props, name).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'pending', merge_alone: true });
      expect(list(item(name), 'merge_batch')).toEqual([]);
      expect(item(name).text).toMatch(/taken out of Beta 1's merge batch, to merge alone: its migration clashes/);
    }
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2']);
    expect(list(item('Beta 2'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2']);
    // The slot is on master as it is, detached, with nothing of the merges.
    expect(w.git(folder, 'rev-parse', 'HEAD')).toBe(master);
    expect(() => w.git(folder, 'symbolic-ref', '-q', 'HEAD')).toThrow();
    // While the lead's merge runs, the dropped ones wait for it.
    expect(() => planStage(item('Beta 3'), listItems(), '')).toThrow(/Beta 1 is being merged into app/);

    expect(dropBatch(args('--reason', 'the gates fail on the merged tree'))[0]).toMatch(/The batch is dropped: Beta 1, Beta 2 merge one at a time/);
    for (const name of ['Beta 1', 'Beta 2', 'Beta 3', 'Beta 4']) {
      expect(item(name).props, name).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'pending', merge_alone: true });
      expect(num(item(name), 'attempts'), name).toBe(0);
      expect(list(item(name), 'merge_batch'), name).toEqual([]);
    }
    expect(prop(item('Beta 1'), 'slot')).toBe('');
    expect(list(item('Beta 1'), 'holds')).not.toContain('slot:c');
    // The session's end counts nothing: its stage isn't running any more.
    expect(sessionEnded(args('Beta 1'))[0]).toMatch(/nothing to count/);

    // The line takes them one at a time, each alone.
    for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(item('Beta 1').props).toMatchObject({ stage: 'merge', stage_state: 'running' });
    expect(list(item('Beta 1'), 'merge_batch')).toEqual([]);
    expect(() => dispatchAgent(args('Beta 2', '--no-start'))).toThrow(/Beta 1 is being merged into app; merges in app go one at a time/);
  });
});

describe("a batch's push", () => {
  /** Beta 1 leads; Beta 2 is stacked on it and has no plan doc; Beta 3 is in phase 7.10. Merged, gated, summed up, fast-forwarded. */
  function mergedBatch(masonsOwn = false, lead: Record<string, unknown> = {}): { folder: string; head: string; merges: string[]; before: string } {
    signed('Beta 1', lead);
    signed('Beta 2', { depends_on: ['[[Beta 1]]'], doc: '', phase: '' }, 'claude/ky/beta-1');
    signed('Beta 3', { phase: '7.10' });
    // Mason's own commit, on master in his checkout and not pushed: the merges are made on top of it.
    if (masonsOwn) w.commit(w.repo, 'mason.txt', 'mine\n', "Mason's own");
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(list(item('Beta 1'), 'merge_batch')).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    const folder = slotPlace(getRepo('app'), 'c').folder;
    const before = w.git(w.remote, 'rev-parse', 'refs/heads/master');
    w.git(folder, 'checkout', '--quiet', '--detach', 'master');
    const merges: string[] = [];
    for (const name of ['Beta 1', 'Beta 2', 'Beta 3']) {
      w.git(folder, 'merge', '--no-ff', '-m', `Merge claude/ky/${itemSlug(name)}: ${name}`, `claude/ky/${itemSlug(name)}`);
      merges.push(w.git(folder, 'rev-parse', 'HEAD'));
    }
    const head = merges[2];
    asSession('Beta 1');
    for (const [name, n] of [['Beta 1', '0'], ['Beta 2', '1'], ['Beta 3', '0']]) report(args('--item', name, '--merge-conflicts', n));
    w.gate('Beta 1', head, 'app-win', true);
    w.gate('Beta 1', head, 'app-linux', true);
    const d = new Date();
    const summary = (name: string): string => [
      `**Completed ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}** (${name}, merged as \`${head.slice(0, 7)}\`; [the work item's note](obsidian://open?vault=vault&file=${encodeURIComponent(name)})):`,
      `- Built: ${name}'s change`,
      '- Choices made without asking: none.',
      '- Code review: nothing found',
      '- Your tweaks: none',
      '- Gates on the merged tree:',
      '  - app-win: 10 passed',
      '  - app-linux: 10 passed',
    ].join('\n');
    const doc = fs.readFileSync(w.doc, 'utf8');
    fs.writeFileSync(w.doc, doc.replace('`git status`\n\n## Phase 7.10', `\`git status\`\n\n${summary('Beta 1')}\n\n## Phase 7.10`).replace(/(## Phase 7\.10[\s\S]*`git status`\n)/, `$1\n${summary('Beta 3')}\n`));
    w.git(w.repo, 'merge', '--quiet', '--ff-only', head);
    return { folder, head, merges, before };
  }

  it("checks every item of the batch in the session's Done when: sign-off, the merges' order, each summary and each note", async () => {
    const { folder } = mergedBatch();
    for (const [name, flags] of [['signed-off', []], ['merge-shape', []], ['summary', ['--batch']], ['opportunities', ['--batch']]] as const) {
      const r = await runCheck(name, args(...flags));
      expect(r.ok, `${name}: ${r.lines.join(' ')}`).toBe(true);
    }
    set('Beta 2', { signed_off: false });
    expect((await runCheck('signed-off', args())).lines.join(' ')).toMatch(/Beta 2 isn't signed off/);
    set('Beta 2', { signed_off: true });
    // Beta 3's summary missing; a correction of Mason's in its note with no entry for it.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace(/(## Phase 7\.10[\s\S]*`git status`\n)[\s\S]*$/, '$1'));
    expect((await runCheck('summary', args('--batch'))).lines.join(' ')).toMatch(/^Beta 3: No "\*\*Completed …\*\*" line in phase 7\.10\.$/);
    withLock(() => writeText(item('Beta 3').path, `${fs.readFileSync(item('Beta 3').path, 'utf8')}\nMason- say it plainly\n`));
    expect((await runCheck('opportunities', args('--batch'))).lines.join(' ')).toMatch(/Beta 3: No entry quotes "Mason- say it plainly"/);
    // The same branches merged in another order.
    w.git(folder, 'reset', '--quiet', '--hard', prop(item('Beta 1'), 'base_commit'));
    for (const name of ['Beta 3', 'Beta 1', 'Beta 2']) w.git(folder, 'merge', '--quiet', '--no-ff', '-m', `Merge ${name}`, `claude/ky/${itemSlug(name)}`);
    expect((await runCheck('merge-shape', args())).lines.join(' ')).toMatch(/isn't the batch's merges in order \(Beta 1, Beta 2, Beta 3\)/);
  });

  it('pushes the whole batch once, and each item goes on to its own CI check with its own merge', () => {
    const { head, merges, before } = mergedBatch();
    const out = close('submitMerge', args());
    expect(out[0]).toBe(`pushed ${head.slice(0, 7)} to master; Beta 1 with Beta 2, Beta 3 go to their CI checks.`);
    expect(w.git(w.remote, 'rev-parse', 'refs/heads/master')).toBe(head);
    // Three merges and the three items' own commits.
    expect(w.git(w.remote, 'rev-list', '--count', `${before}..${head}`)).toBe('6');
    ['Beta 1', 'Beta 2', 'Beta 3'].forEach((name, k) => {
      expect(item(name).props, name).toMatchObject({ status: 'active', stage: 'ci', stage_state: 'pending', merge_commit: merges[k], pushed_commit: head, ci_state: 'running', holds: ['merge:app'] });
      expect(list(item(name), 'merge_batch'), name).toEqual([]);
    });
    expect(num(item('Beta 2'), 'merge_conflicts')).toBe(1);
    expect(prop(item('Beta 1'), 'slot')).toBe('');
    // The others' own history says so, and their merge run has ended.
    expect(itemHistory('Beta 3').join('\n')).toMatch(/wst submitMerge \(Beta 1's batch\) -> 0: pushed [0-9a-f]{7} to master in Beta 1's batch/);
    expect(fs.existsSync(path.join(prop(item('Beta 3'), 'run'), 'end.json'))).toBe(true);
  });

  it("pushes a batch whose lead is signed off with another item, while that one is (carry.ts)", async () => {
    // The item the kernel makes for an app item's honuware commits: at its merge, pending, its sign-off the app item's.
    writeItemNote(w, 'Approver', { status: 'active', stage: 'review', stage_state: 'running', signed_off: true }, 'Active');
    const { head } = mergedBatch(false, { status: 'active', stage: 'merge', stage_state: 'pending', signed_off: false, signed_off_with: '[[Approver]]' });
    // Unticked there while the batch merges: the merge stage's first check stops it.
    set('Approver', { signed_off: false });
    expect((await runCheck('signed-off', args())).lines.join(' ')).toMatch(/^Beta 1 isn't signed off: merge nothing, and stop\.$/);
    set('Approver', { signed_off: true });
    expect((await runCheck('signed-off', args())).ok).toBe(true);
    expect(close('submitMerge', args())[0]).toBe(`pushed ${head.slice(0, 7)} to master; Beta 1 with Beta 2, Beta 3 go to their CI checks.`);
    expect(prop(item('Beta 1'), 'signed_off')).toBe('false');
  });

  it("holds a batch's push like one item's: the lead goes to Mason, the others back to him signed off", () => {
    const { before } = mergedBatch(true);
    expect(() => close('submitMerge', args())).toThrow(/Not pushed; Beta 1 is blocked[\s\S]*aren't the batch items', their merges or fix-ups/);
    expect(w.git(w.remote, 'rev-parse', 'refs/heads/master')).toBe(before);
    expect(item('Beta 1').props).toMatchObject({ status: 'blocked' });
    expect(prop(item('Beta 1'), 'blocked_reason')).toMatch(/the push of Beta 1's merge batch \(Beta 1, Beta 2, Beta 3\) to master was held/);
    for (const name of ['Beta 2', 'Beta 3']) {
      expect(item(name).props, name).toMatchObject({ status: 'for-you', signed_off: true });
      expect(list(item(name), 'merge_batch'), name).toEqual([]);
    }
  });

  it('clears merge_alone once the item has merged', () => {
    signed('Alone', { merge_alone: true });
    dispatchAgent(args('Alone', '--no-start'));
    const folder = slotPlace(getRepo('app'), 'c').folder;
    w.git(folder, 'checkout', '--quiet', '--detach', 'master');
    w.git(folder, 'merge', '--no-ff', '-m', 'Merge claude/ky/alone: Alone', 'claude/ky/alone');
    const head = w.git(folder, 'rev-parse', 'HEAD');
    asSession('Alone');
    report(args('--merge-conflicts', '0'));
    w.gate('Alone', head, 'app-win', true);
    w.gate('Alone', head, 'app-linux', true);
    const d = new Date();
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('`git status`\n\n## Phase 7.10', [
      '`git status`', '',
      `**Completed ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}** (Alone, merged as \`${head.slice(0, 7)}\`; [the work item's note](obsidian://open?vault=vault&file=Alone)):`,
      '- Built: x', '- Choices made without asking: none.', '- Code review: nothing found', '- Your tweaks: none', '- Gates on the merged tree:', '  - app-win: 10 passed', '  - app-linux: 10 passed', '', '## Phase 7.10',
    ].join('\n')));
    w.git(w.repo, 'merge', '--quiet', '--ff-only', head);
    expect(close('submitMerge', args())[0]).toBe(`pushed ${head.slice(0, 7)} to master; Alone goes to its CI check.`);
    expect(prop(item('Alone'), 'stage')).toBe('ci');
    expect(prop(item('Alone'), 'merge_alone')).toBe('');
  });
});

describe('a batch claimed through the six calls (Workflow.md § The six calls)', () => {
  const BATCH = ['Beta 1', 'Beta 2', 'Beta 3'];
  /** An item's properties that hold something. */
  const filled = (name: string): Record<string, unknown> => Object.fromEntries(Object.entries(item(name).props).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length)));
  beforeEach(() => {
    for (const name of BATCH) signed(name);
    process.env.WST_SIX_CALLS = '2';
  });

  it('is one claim, the lead\'s, with every item at its merge in a run of its own', () => {
    expect(dispatchAgent(args('Beta 1', '--no-start'))[0]).toMatch(/with Beta 2, Beta 3 in its batch/);
    for (const name of BATCH) expect(item(name).props, name).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'running', merge_batch: BATCH });
    expect(readClaim(1)).toMatchObject({ item: 'Beta 1', stage: 'merge', slot: 'c', run: prop(item('Beta 1'), 'run') });
    expect(readClaim(1)!.before!.map((b) => [b.item, b.run])).toEqual(BATCH.map((name) => [name, prop(item(name), 'run')]));
    expect(readClaim(2)).toBeNull();
  });

  it('given back before anything started leaves every item of it as it was, with no run', () => {
    const before = BATCH.map(filled);
    dispatchAgent(args('Beta 1', '--no-start'));
    const runs = BATCH.map((name) => prop(item(name), 'run'));
    expect(answer({ call: 'give-up', worker: 'this-pc', claim: 1, how: 'not-started', reason: 'no room' }).ok).toBe(true);
    expect(BATCH.map(filled)).toEqual(before);
    expect(runs.map((r) => fs.existsSync(r))).toEqual([false, false, false]);
  });

  it('whose session could not start counts an attempt for the lead, and lets the others go', () => {
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(answer({ call: 'give-up', worker: 'this-pc', claim: 1, how: 'failed', reason: 'no claude' }).ok).toBe(true);
    expect(item('Beta 1').props).toMatchObject({ stage: 'merge', stage_state: 'pending', attempts: 1 });
    expect(list(item('Beta 1'), 'merge_batch')).toEqual([]);
    for (const name of ['Beta 2', 'Beta 3']) {
      expect(prop(item(name), 'stage_state'), name).not.toBe('running');
      expect(list(item(name), 'merge_batch'), name).toEqual([]);
      expect(num(item(name), 'attempts'), name).toBe(0);
    }
  });
});
