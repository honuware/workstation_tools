// Done when C5: against a scratch bare remote, the push refuses each case and leaves the remote as
// it was; with everything in order, exactly the merge commit arrives.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readGateRows } from './gates.ts';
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
  const input: PushInput = { folder, masonFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win', 'app-linux'] };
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
    const r = pushMerge({ folder, masonFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win'] });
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
    const r = pushMerge({ folder, masonFolder: w.repo, main: 'master', branch: BRANCH, signedOff: true, gateRows: readGateRows(ITEM), requiredGates: ['app-win'] });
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
