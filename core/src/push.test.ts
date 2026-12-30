// Done when C5: against a scratch bare remote, the push refuses each case and leaves the remote as
// it was; with everything in order, exactly the merge commit arrives.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { provenRows, readGateRows } from './gates.ts';
import { pushMerge } from './push.ts';
import type { PushInput } from './push.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';

const ITEM = 'Beta 1';
const BRANCH = 'claude/ky/beta-1';

/** An item branch with one commit, merged in slot a; Mason's master fast-forwarded to it; the gates passed on the merge. */
function ready(): { w: World; input: PushInput; merge: string } {
  const w = makeWorld();
  const folder = w.slot('a');
  w.git(folder, 'checkout', '-b', BRANCH);
  w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
  w.git(folder, 'checkout', '--detach', 'master');
  w.git(folder, 'merge', '--no-ff', '-m', `Merge ${BRANCH}`, BRANCH);
  const merge = w.git(folder, 'rev-parse', 'HEAD');
  w.git(w.repo, 'merge', '--ff-only', merge);
  w.gate(ITEM, merge, 'app-win', true);
  w.gate(ITEM, merge, 'app-linux', true);
  const input: PushInput = { folder, ownerFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win', 'app-linux'] };
  return { w, input, merge };
}

const remoteMaster = (w: World): string => w.git(w.remote, 'rev-parse', 'refs/heads/master');

describe('the push', () => {
  it('with everything in order, pushes exactly the merge commit', () => {
    const { w, input, merge } = ready();
    const before = remoteMaster(w);
    const r = pushMerge(input);
    expect(r).toMatchObject({ ok: true, commit: merge, merge });
    expect(remoteMaster(w)).toBe(merge);
    expect(w.git(w.remote, 'rev-list', `${before}..${merge}`).split('\n')).toHaveLength(2);
    expect(w.git(w.remote, 'tag', '--list')).toBe('');
  });

  it('refuses without sign-off', () => {
    const { w, input } = ready();
    const before = remoteMaster(w);
    const r = pushMerge({ ...input, signedOff: false });
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/signed_off/);
    expect(remoteMaster(w)).toBe(before);
  });

  it("refuses when the gates didn't pass on the commit", () => {
    const { w, input, merge } = ready();
    const before = remoteMaster(w);
    expect(pushMerge({ ...input, gateRows: [] }).why.join(' ')).toMatch(/no gate has run/);
    w.gate(ITEM, merge, 'app-linux', false);
    expect(pushMerge({ ...input, gateRows: readGateRows(ITEM) }).why.join(' ')).toMatch(/failed on .*app-linux/);
    w.gate(ITEM, merge, 'app-linux', true);
    expect(pushMerge({ ...input, gateRows: readGateRows(ITEM), requiredGates: ['app-win', 'app-linux', 'app-ui'] }).why.join(' ')).toMatch(/not run on .*app-ui/);
    expect(remoteMaster(w)).toBe(before);
  });

  it("counts no gate that only a worker says passed: the rows it's given (closers.ts) leave those out", () => {
    const { w, input, merge } = ready();
    fs.rmSync(path.join(w.state, 'queue', 'results.log'));
    for (const gate of ['app-win', 'app-linux']) fs.appendFileSync(path.join(w.state, 'queue', 'results.log'), ['2026-12-30 10:00', 'laptop', gate, 0, 0, `${gate}: 10 passed (reported by laptop)`, '', ITEM, BRANCH, merge, '', 'laptop'].join('\t') + '\n');
    expect(readGateRows(ITEM).map((r) => [r.passed, r.reportedBy])).toEqual([[true, 'laptop'], [true, 'laptop']]);
    expect(provenRows(ITEM)).toEqual([]);
    const before = remoteMaster(w);
    expect(pushMerge({ ...input, gateRows: provenRows(ITEM) }).why.join(' ')).toMatch(/no gate has run/);
    expect(remoteMaster(w)).toBe(before);
    w.gate(ITEM, merge, 'app-win', true);
    expect(provenRows(ITEM).map((r) => r.gate)).toEqual(['app-win']);
  });

  it("refuses when master has a commit that isn't the item's (Mason's unpushed work)", () => {
    const w = makeWorld();
    w.commit(w.repo, 'notes.txt', 'mine\n', "Mason's own commit, not pushed");
    const folder = w.slot('a');
    w.git(folder, 'checkout', '-b', BRANCH, 'origin/master');
    w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
    w.git(folder, 'checkout', '--detach', 'master');
    w.git(folder, 'merge', '--no-ff', '-m', `Merge ${BRANCH}`, BRANCH);
    const merge = w.git(folder, 'rev-parse', 'HEAD');
    w.git(w.repo, 'merge', '--ff-only', merge);
    w.gate(ITEM, merge, 'app-win', true);
    const before = remoteMaster(w);
    const r = pushMerge({ folder, ownerFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win'] });
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/1 commit\(s\) that aren't the item's.*Mason's own commit/);
    expect(remoteMaster(w)).toBe(before);
  });

  it("refuses Mason's unpushed commit when the item's branch was cut on top of it", () => {
    const w = makeWorld();
    w.commit(w.repo, 'notes.txt', 'mine\n', "Mason's commit under the branch");
    const folder = w.slot('a');
    w.git(folder, 'checkout', '-b', BRANCH, 'master');
    w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
    w.git(folder, 'checkout', '--detach', 'master');
    w.git(folder, 'merge', '--no-ff', '-m', `Merge ${BRANCH}`, BRANCH);
    const merge = w.git(folder, 'rev-parse', 'HEAD');
    w.git(w.repo, 'merge', '--ff-only', merge);
    w.gate(ITEM, merge, 'app-win', true);
    const before = remoteMaster(w);
    const r = pushMerge({ folder, ownerFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win'] });
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/Mason's commit under the branch/);
    expect(remoteMaster(w)).toBe(before);
  });

  it('allows fix-up commits made on top of the merge', () => {
    const { w, input } = ready();
    const fix = w.commit(input.folder, 'greeting.txt', 'hi there\n', 'Fix-up after the merge');
    w.git(w.repo, 'merge', '--ff-only', fix);
    w.gate(ITEM, fix, 'app-win', true);
    w.gate(ITEM, fix, 'app-linux', true);
    const r = pushMerge({ ...input, gateRows: readGateRows(ITEM) });
    expect(r).toMatchObject({ ok: true, commit: fix });
    expect(remoteMaster(w)).toBe(fix);
  });

  it('counts a merge already on the remote, under later commits, as pushed and pushes nothing (12/21)', () => {
    const { w, input, merge } = ready();
    const later = w.commit(w.repo, 'later.txt', 'x\n', 'A later commit on master');
    w.git(w.repo, 'push', 'origin', 'master');
    expect(remoteMaster(w)).toBe(later);
    const r = pushMerge(input);
    expect(r).toMatchObject({ ok: true, commit: merge, merge });
    expect(remoteMaster(w)).toBe(later);
    expect(pushMerge({ ...input, signedOff: false }).ok).toBe(false);
  });

  it('refuses a non-fast-forward: the remote moved, and the push is not retried or forced', () => {
    const { w, input } = ready();
    const other = path.join(w.root, 'other');
    w.git(w.root, 'clone', w.remote, other);
    w.commit(other, 'elsewhere.txt', 'x\n', 'Someone else pushed');
    w.git(other, 'push', 'origin', 'master');
    const moved = remoteMaster(w);
    const r = pushMerge(input);
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/The remote refused the push/);
    expect(remoteMaster(w)).toBe(moved);
  });

  it("refuses when HEAD isn't a merge of the branch, or nobody has the merge", () => {
    const { w, input } = ready();
    const before = remoteMaster(w);
    w.git(input.folder, 'checkout', '--detach', 'HEAD~1');
    expect(pushMerge(input).why.join(' ')).toMatch(/isn't a merge of claude\/ky\/beta-1/);
    w.git(input.folder, 'checkout', '--detach', 'master');
    w.git(w.repo, 'reset', '--hard', 'HEAD~1');
    expect(pushMerge(input).why.join(' ')).toMatch(/Neither master .* nor claude\/ky\/beta-1-merged/);
    w.git(input.folder, 'branch', `${BRANCH}-merged`, 'HEAD');
    expect(pushMerge(input).ok).toBe(true);
    expect(remoteMaster(w)).not.toBe(before);
    expect(fs.existsSync(w.remote)).toBe(true);
  });
});

// A merge batch (OQ-45): the same five conditions for an ordered list of items, pushed once.
const NAMES = ['Beta 1', 'Beta 2', 'Beta 3'];
const BRANCHES = ['claude/ky/beta-1', 'claude/ky/beta-2', 'claude/ky/beta-3'];

/**
 * Three item branches (Beta 2 stacked on Beta 1, Beta 3 from master), merged in slot a in `order`, with `between`
 * run after the first merge; Mason's master fast-forwarded to the top; the gates passed on it. The batch is 1, 2, 3.
 */
function batchReady(order = [0, 1, 2], between: (w: World, folder: string) => void = () => {}): { w: World; input: PushInput; head: string } {
  const w = makeWorld();
  const folder = w.slot('a');
  w.git(folder, 'checkout', '-b', BRANCHES[0], 'master');
  w.commit(folder, 'one.txt', '1\n', 'One');
  w.git(folder, 'checkout', '-b', BRANCHES[1]);
  w.commit(folder, 'two.txt', '2\n', 'Two');
  w.git(folder, 'checkout', '-b', BRANCHES[2], 'master');
  w.commit(folder, 'three.txt', '3\n', 'Three');
  w.git(folder, 'checkout', '--detach', 'master');
  order.forEach((i, n) => {
    w.git(folder, 'merge', '--no-ff', '-m', `Merge ${BRANCHES[i]}: ${NAMES[i]}`, BRANCHES[i]);
    if (n === 0) between(w, folder);
  });
  const head = w.git(folder, 'rev-parse', 'HEAD');
  w.git(w.repo, 'merge', '--ff-only', head);
  w.gate(NAMES[0], head, 'app-win', true);
  w.gate(NAMES[0], head, 'app-linux', true);
  const batch = NAMES.map((name, i) => ({ name, branch: BRANCHES[i], signedOff: true }));
  const input: PushInput = { folder, ownerFolder: w.repo, main: 'master', branch: BRANCHES[0], signedOff: true, batch, gateRows: readGateRows(NAMES[0]), requiredGates: ['app-win', 'app-linux'] };
  return { w, input, head };
}

describe('the push of a merge batch', () => {
  it('pushes three merges, one on top of the other, at once, and names each merge', () => {
    const { w, input, head } = batchReady();
    const before = remoteMaster(w);
    const r = pushMerge(input);
    expect(r).toMatchObject({ ok: true, commit: head });
    expect(r.merges).toHaveLength(3);
    expect(r.merges.map((m) => w.git(input.folder, 'log', '-1', '--format=%s', m))).toEqual(NAMES.map((n, i) => `Merge ${BRANCHES[i]}: ${n}`));
    expect(r.merge).toBe(r.merges[0]);
    expect(remoteMaster(w)).toBe(head);
    // Three merges and the three items' own commits; Beta 2's stack brought nothing of Beta 1's twice.
    expect(w.git(w.remote, 'rev-list', `${before}..${head}`).split('\n')).toHaveLength(6);
    expect(w.git(w.remote, 'tag', '--list')).toBe('');
  });

  it('refuses when one item of the batch is not signed off', () => {
    const { w, input } = batchReady();
    const before = remoteMaster(w);
    const r = pushMerge({ ...input, batch: input.batch!.map((b) => (b.name === 'Beta 2' ? { ...b, signedOff: false } : b)) });
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/Beta 2: `signed_off` isn't ticked/);
    expect(remoteMaster(w)).toBe(before);
  });

  it('refuses a merge of something else between two of the batch', () => {
    const { w, input } = batchReady([0, 1, 2], (world, folder) => {
      const first = world.git(folder, 'rev-parse', 'HEAD');
      world.git(folder, 'checkout', '-b', 'claude/ky/other', 'master');
      world.commit(folder, 'other.txt', 'x\n', 'Not in the batch');
      world.git(folder, 'checkout', '--detach', first);
      world.git(folder, 'merge', '--no-ff', '-m', 'Merge claude/ky/other', 'claude/ky/other');
    });
    const before = remoteMaster(w);
    const r = pushMerge(input);
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/has the merge [0-9a-f]{7} \(Merge claude\/ky\/other\), which isn't the merge of a batch item's branch tip/);
    expect(remoteMaster(w)).toBe(before);
  });

  it('refuses the merges in another order than the batch', () => {
    const { w, input } = batchReady([0, 2, 1]);
    const before = remoteMaster(w);
    const r = pushMerge(input);
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/isn't the batch's merges in order \(Beta 1, Beta 2, Beta 3\).*it has Beta 1, Beta 3, Beta 2/);
    expect(remoteMaster(w)).toBe(before);
  });

  it('refuses a push that leaves one branch of the batch out', () => {
    const { w, input } = batchReady([0, 1]);
    const before = remoteMaster(w);
    const r = pushMerge(input);
    expect(r.ok).toBe(false);
    expect(r.why.join(' ')).toMatch(/Beta 3 \(claude\/ky\/beta-3\) isn't in HEAD/);
    expect(remoteMaster(w)).toBe(before);
  });

  it('checks a batch of one as the item alone', () => {
    const { w, input, merge } = ready();
    const r = pushMerge({ ...input, batch: [{ name: ITEM, branch: BRANCH, signedOff: true }] });
    expect(r).toMatchObject({ ok: true, commit: merge, merge, merges: [merge] });
    expect(remoteMaster(w)).toBe(merge);
  });
});
