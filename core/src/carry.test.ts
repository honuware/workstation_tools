// An app item's own honuware commits (carry.ts, 12/21: VAMP 12's break-it fix changed honuware after VAMP 12 hw had
// merged, nothing merged that branch, and the app's merge failed its Linux gate).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { carryStrayBranches, nameSafe, strayBranches } from './carry.ts';
import { runCheck } from './checks.ts';
import { close } from './closers.ts';
import { getItem, getRepo, list, listItems, prop, signedOff, slotPlace } from './items.ts';
import { parseArgs } from './kernel.ts';
import { batchItemsText } from './merge-batch.ts';
import { workflowDir } from './paths.ts';
import { dispatchAgent, report } from './state.ts';
import { folderFor } from './tick.ts';
import { addLibrary, makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { linkTarget, setProperties, withLock, writeText } from './vault.ts';

let w: World;
let lib: string;
let libRemote: string;
const args = (...a: string[]): ReturnType<typeof parseArgs> => parseArgs(a);
const item = (name: string): ReturnType<typeof getItem> => getItem(name);
const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
const head = (folder: string): string => w.git(folder, 'rev-parse', 'HEAD');
const CARRY = 'Beta 1 hw breakit-fix';

beforeEach(() => {
  w = makeWorld({ gates: 'app-item' });
  ({ folder: lib, remote: libRemote } = addLibrary(w));
});
const noSession = (): void => {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
};
afterEach(noSession);

/** As the item's merge session runs its commands. */
function asSession(name: string): void {
  process.env.WST_ITEM = name;
  process.env.WST_STAGE = 'merge';
  process.env.WST_RUN = prop(item(name), 'run');
}

/** The library half, merged and pushed; the app item built on it and signed off; its break-it fix's honuware commit. */
function vamp12(): { fix: string } {
  w.git(lib, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-hw');
  w.commit(lib, 'merge_rules.h', 'struct PersonMergeRules {};\n', 'The library half');
  w.git(lib, 'checkout', '--quiet', 'master');
  w.git(lib, 'merge', '--quiet', '--no-ff', '-m', 'Merge claude/hw/beta-1-hw: Beta 1 hw', 'claude/hw/beta-1-hw');
  w.git(lib, 'push', '--quiet', 'origin', 'master');
  const pushed = head(lib);
  writeItemNote(w, 'Beta 1 hw', { project: '[[Honuware]]', repo: '[[server_components]]', status: 'completed', stage: 'ci', stage_state: 'done', branch: 'claude/hw/beta-1-hw', base: 'master', merge_commit: pushed, pushed_commit: pushed, completed_on: '2026-12-20' }, 'Completed');
  // The break-it fix: the app's half on its own branch, honuware's on a branch of its own off the merged library.
  w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/beta-1');
  w.commit(w.repo, 'CMakeLists.txt', `set(GIT_TAG ${pushed})\n`, 'Beta 1: merge duplicate accounts');
  w.commit(w.repo, 'app_person_merge_rules.cpp', 'rules.RefuseTheSignedInAccountAsDuplicate();\n', 'Refuse the signed-in account as the duplicate');
  w.git(w.repo, 'checkout', '--quiet', 'master');
  w.git(lib, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-breakit-fix');
  const fix = w.commit(lib, 'merge_rules.h', 'struct PersonMergeRules { void RefuseTheSignedInAccountAsDuplicate(); };\n', 'PersonMergeRules can refuse the signed-in account');
  w.git(lib, 'checkout', '--quiet', 'master');
  writeItemNote(w, 'Beta 1', {
    status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/ky/beta-1', base: 'master',
    base_commit: w.git(w.repo, 'rev-parse', 'master'), depends_on: ['[[Beta 1 hw]]'],
  }, 'For you');
  return { fix };
}

/** Merges the item's branch in its merge slot as its session would, with the gates passed and its summary written. */
function mergeIn(name: string, repoName: string, folderOfMason: string, extra?: (folder: string) => void): string {
  const folder = slotPlace(getRepo(repoName), prop(item(name), 'slot')).folder;
  w.git(folder, 'checkout', '--quiet', '--detach', 'master');
  w.git(folder, 'merge', '--quiet', '--no-ff', '-m', `Merge ${prop(item(name), 'branch')}: ${name}`, prop(item(name), 'branch'));
  extra?.(folder);
  const merge = head(folder);
  asSession(name);
  report(args('--merge-conflicts', '0'));
  w.gate(name, merge, 'app-win', true);
  w.gate(name, merge, 'app-linux', true);
  const d = new Date();
  fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('\n## Phase 7.10', [
    '', `**Completed ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}** (${name}, merged as \`${merge.slice(0, 7)}\`; [the work item's note](obsidian://open?vault=vault&file=x)):`,
    '- Built: x', '- Choices made without asking: none.', '- Code review: nothing found', '- Your tweaks: none', '- Gates on the merged tree:', '  - app-win: 10 passed', '  - app-linux: 10 passed', '', '## Phase 7.10',
  ].join('\n')));
  w.git(folderOfMason, 'merge', '--quiet', '--ff-only', merge);
  return merge;
}

describe("an app item's own honuware commits", () => {
  it('merges and pushes them before the app item merges, and the app merge pins the commit that holds them (12/21, VAMP 12)', async () => {
    const { fix } = vamp12();
    // Before the change, the app's merge started here, and failed its Linux gate on the missing functions.
    expect(() => dispatchAgent(args('Beta 1', '--no-start'))).toThrow(/Beta 1's honuware commits on claude\/hw\/beta-1-breakit-fix \(1\) aren't in server_components's main branch/);

    // The tick: an item of the library on that branch, already at its merge, signed off with the app item.
    expect(withLock(() => carryStrayBranches(true))).toEqual(["would carry Beta 1's 1 honuware commit(s) on claude/hw/beta-1-breakit-fix: an item of server_components that merges first"]);
    expect(listItems().some((i) => i.name === CARRY)).toBe(false);
    expect(withLock(() => carryStrayBranches())).toEqual([`carried Beta 1's 1 honuware commit(s) on claude/hw/beta-1-breakit-fix: ${CARRY} merges them first, and Beta 1's merge pins them`]);
    const carry = item(CARRY);
    expect(carry.props).toMatchObject({ repo: '[[server_components]]', project: '[[Honuware]]', status: 'active', stage: 'merge', stage_state: 'pending', branch: 'claude/hw/beta-1-breakit-fix', base: 'master', signed_off: false, signed_off_with: '[[Beta 1]]', phase: '7.9' });
    expect(prop(carry, 'base_commit')).toBe(w.git(lib, 'rev-parse', 'master'));
    expect(carry.text).toContain(`- \`${fix.slice(0, 7)}\` PersonMergeRules can refuse the signed-in account`);
    expect(folderFor(carry)).toBe('Active');
    expect(list(item('Beta 1'), 'depends_on').map(linkTarget)).toEqual(['Beta 1 hw', CARRY]);
    // Done once: the branch is that item's now, and the tick makes nothing more.
    expect(strayBranches(item('Beta 1'))).toEqual([]);
    expect(withLock(() => carryStrayBranches())).toEqual([]);
    expect(() => dispatchAgent(args('Beta 1', '--no-start'))).toThrow(new RegExp(`Beta 1 merges after what it's built on: ${CARRY} hasn't completed`));

    // Its merge: Mason's tick on Beta 1 is its sign-off, and the kernel pushes it to the library's remote.
    dispatchAgent(args(CARRY, '--no-start'));
    expect(item(CARRY).props).toMatchObject({ stage: 'merge', stage_state: 'running' });
    const merge = mergeIn(CARRY, 'server_components', lib);
    const signed = await runCheck('signed-off', args());
    expect(signed.ok).toBe(true);
    expect(signed.lines.join(' ')).toMatch(/signed off with Beta 1, whose honuware commits it carries/);
    expect(close('submitMerge', args())[0]).toMatch(new RegExp(`pushed ${merge.slice(0, 7)} to master`));
    expect(w.git(libRemote, 'rev-parse', 'refs/heads/master')).toBe(merge);
    expect(w.git(libRemote, 'merge-base', '--is-ancestor', fix, 'refs/heads/master')).toBe('');
    expect(item(CARRY).props).toMatchObject({ stage: 'ci', merge_commit: merge, pushed_commit: merge });
    // Its CI goes green (the ci stage), and it's complete.
    noSession();
    set(CARRY, { status: 'completed', stage_state: 'done', holds: [] });

    // Now the app item merges, and pins the library's merge (step 2a): the commit its code needs is in it.
    dispatchAgent(args('Beta 1', '--no-start'));
    expect(item('Beta 1').props).toMatchObject({ stage: 'merge', stage_state: 'running' });
    const pin = prop(item(CARRY), 'pushed_commit');
    const appMerge = mergeIn('Beta 1', 'app', w.repo, (folder) => w.commit(folder, 'CMakeLists.txt', `set(GIT_TAG ${pin})\n`, `Pin server_components to ${pin.slice(0, 7)}`));
    expect(close('submitMerge', args())[0]).toMatch(new RegExp(`pushed ${appMerge.slice(0, 7)} to master`));
    expect(w.git(w.remote, 'show', 'refs/heads/master:CMakeLists.txt')).toBe(`set(GIT_TAG ${pin})`);
    expect(w.git(lib, 'merge-base', '--is-ancestor', fix, pin)).toBe('');
  });

  it("holds the carrying item's merge while the app item isn't signed off: the sign-off is that one's", async () => {
    vamp12();
    withLock(() => carryStrayBranches());
    set('Beta 1', { signed_off: false });
    expect(signedOff(item(CARRY))).toBe(false);
    expect(() => dispatchAgent(args(CARRY, '--no-start'))).toThrow(new RegExp(`${CARRY} merges once Beta 1 is signed off: its sign-off is that item's`));
    set('Beta 1', { signed_off: true });
    expect(signedOff(item(CARRY))).toBe(true);
    dispatchAgent(args(CARRY, '--no-start'));
    // Unticked while it merges: the merge stage's first check stops it.
    set('Beta 1', { signed_off: false });
    asSession(CARRY);
    const r = await runCheck('signed-off', args());
    expect(r.ok).toBe(false);
    expect(r.lines.join(' ')).toMatch(new RegExp(`${CARRY} isn't signed off`));
  });

  it('carries nothing before the app item is signed off, or while it has open tweaks', () => {
    vamp12();
    set('Beta 1', { signed_off: false });
    expect(withLock(() => carryStrayBranches())).toEqual([]);
    set('Beta 1', { signed_off: true });
    withLock(() => writeText(item('Beta 1').path, fs.readFileSync(item('Beta 1').path, 'utf8').replace("## Anything you'd like different?\n- [ ] ", "## Anything you'd like different?\n- [ ] Say it plainly\n- [ ] ")));
    expect(withLock(() => carryStrayBranches())).toEqual([]);
  });

  it("finds only the item's own branches with commits the library's main branch hasn't", () => {
    vamp12();
    const branch = (name: string, from = 'master'): void => {
      w.git(lib, 'checkout', '--quiet', '-b', name, from);
      w.commit(lib, `${name.replace(/\W/g, '_')}.txt`, `${name}\n`, name);
      w.git(lib, 'checkout', '--quiet', 'master');
    };
    // Another item's: Beta 12's, and Beta 1 extras' (the longer name that names it).
    branch('claude/hw/beta-12-breakit-fix');
    writeItemNote(w, 'Beta 1 extras', { status: 'for-you', branch: 'claude/ky/beta-1-extras' }, 'For you');
    branch('claude/hw/beta-1-extras-breakit-fix');
    // An unfinished library half merges its own branch; the bare name, with commits, is Beta 1's.
    writeItemNote(w, 'Beta 1 more hw', { project: '[[Honuware]]', repo: '[[server_components]]', status: 'for-you', branch: 'claude/hw/beta-1-more-hw' }, 'For you');
    branch('claude/hw/beta-1-more-hw');
    branch('claude/hw/beta-1');
    // One whose commits are on the library's remote already is merged.
    branch('claude/hw/beta-1-design-fix');
    w.git(lib, 'push', '--quiet', 'origin', 'claude/hw/beta-1-design-fix:master');
    w.git(lib, 'fetch', '--quiet', 'origin');
    expect(strayBranches(item('Beta 1')).map((s) => [s.branch, s.suffix, s.commits.length])).toEqual([
      ['claude/hw/beta-1', '', 1],
      ['claude/hw/beta-1-breakit-fix', 'breakit-fix', 1],
    ]);
    // An item of the library itself has none, and neither has a vault with no library.
    expect(strayBranches(item('Beta 1 more hw'))).toEqual([]);
    fs.rmSync(path.join(w.vault, 'Repos', 'server_components.md'));
    expect(strayBranches(item('Beta 1'))).toEqual([]);
    expect(withLock(() => carryStrayBranches())).toEqual([]);
  });

  it("carries for whichever library the app's note is named in, by that library's own names, and a batch pins it by its own pin", () => {
    vamp12();
    const notes = path.join(w.vault, 'Repos');
    const asFlour = (usedBy: string): void => fs.writeFileSync(path.join(notes, 'flour.md'), text.replace('library_label: honuware', 'library_label: flour')
      .replace('pin_pattern: (GIT_TAG|_PIN)', 'pin_pattern: (FLOUR_COMMIT|_PIN)').replace('used_by:\n  - app\n', `used_by:\n  - ${usedBy}\n`));
    const text = fs.readFileSync(path.join(notes, 'server_components.md'), 'utf8');
    fs.rmSync(path.join(notes, 'server_components.md'));
    set('Beta 1 hw', { repo: '[[flour]]' });
    // An app the library's note doesn't name builds on none: the same branch there is nothing of its items'.
    asFlour('bakery');
    expect(strayBranches(item('Beta 1'))).toEqual([]);
    expect(withLock(() => carryStrayBranches(true))).toEqual([]);
    expect(batchItemsText([item('Beta 1')], listItems())).not.toContain('It was built on');
    asFlour('app');
    expect(withLock(() => carryStrayBranches(true))).toEqual(["would carry Beta 1's 1 flour commit(s) on claude/hw/beta-1-breakit-fix: an item of flour that merges first"]);
    const pushed = prop(item('Beta 1 hw'), 'pushed_commit');
    expect(batchItemsText([item('Beta 1')], listItems())).toContain(`It was built on Beta 1 hw in flour: step 2a applies to it: pin \`FLOUR_COMMIT\` to \`${pushed}\``);
    withLock(() => carryStrayBranches());
    expect(linkTarget(item(CARRY).props.repo)).toBe('flour');
    expect(fs.readFileSync(item(CARRY).path, 'utf8')).toContain('**Plan:** the flour commits of [[Beta 1]]');
  });

  it('names a second carrying item apart from the first, and the bare branch "commits"', () => {
    vamp12();
    withLock(() => carryStrayBranches());
    set(CARRY, { status: 'completed', stage: 'ci', stage_state: 'done' });
    // A tweak after the first merged: new commits on the same branch, and on the bare one.
    w.git(lib, 'checkout', '--quiet', 'claude/hw/beta-1-breakit-fix');
    w.commit(lib, 'tweak.txt', 'tweak\n', 'A tweak in honuware');
    w.git(lib, 'checkout', '--quiet', '-b', 'claude/hw/beta-1', 'master');
    w.commit(lib, 'bare.txt', 'bare\n', 'On the bare branch');
    w.git(lib, 'checkout', '--quiet', 'master');
    const out = withLock(() => carryStrayBranches());
    expect(out).toHaveLength(2);
    expect(prop(item('Beta 1 hw commits'), 'branch')).toBe('claude/hw/beta-1');
    expect(prop(item(`${CARRY} 2`), 'branch')).toBe('claude/hw/beta-1-breakit-fix');
    expect(list(item('Beta 1'), 'depends_on').map(linkTarget)).toEqual(['Beta 1 hw', CARRY, 'Beta 1 hw commits', `${CARRY} 2`]);
  });
  it("carries a branch whose suffix an item's name can't have, and reports and skips one it can't carry rather than stop the tick", () => {
    vamp12();
    // Git allows a `/` in a branch name; an item's name can't have one.
    w.git(lib, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-design-fix/round-2', 'master');
    w.commit(lib, 'round2.txt', 'round 2\n', 'Round 2 in honuware');
    // A branch with no history in common with the library's main branch has no merge-base.
    w.git(lib, 'checkout', '--quiet', '--orphan', 'claude/hw/beta-1-orphan');
    w.commit(lib, 'orphan.txt', 'orphan\n', 'No common history');
    w.git(lib, 'checkout', '--quiet', '-f', 'master');
    let out: string[] = [];
    expect(() => (out = withLock(() => carryStrayBranches()))).not.toThrow();
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(new RegExp(`^carried Beta 1's 1 honuware commit\\(s\\) on claude/hw/beta-1-breakit-fix: ${CARRY} merges`));
    expect(out[1]).toMatch(/^carried Beta 1's 1 honuware commit\(s\) on claude\/hw\/beta-1-design-fix\/round-2: Beta 1 hw design-fix-round-2 merges/);
    expect(out[2]).toMatch(/^couldn't carry Beta 1's 1 honuware commit\(s\) on claude\/hw\/beta-1-orphan: git merge-base/);
    expect(prop(item('Beta 1 hw design-fix-round-2'), 'branch')).toBe('claude/hw/beta-1-design-fix/round-2');
    expect(listItems().some((i) => i.name === 'Beta 1 hw orphan')).toBe(false);
    expect(list(item('Beta 1'), 'depends_on').map(linkTarget)).toEqual(['Beta 1 hw', CARRY, 'Beta 1 hw design-fix-round-2']);
    // The next tick reports it again, and nothing more is made.
    expect(withLock(() => carryStrayBranches())).toEqual([expect.stringMatching(/^couldn't carry .* claude\/hw\/beta-1-orphan/)]);
  });

  it("makes a suffix one an item's name can have", () => {
    expect(nameSafe('breakit-fix/round-2')).toBe('breakit-fix-round-2');
    expect(nameSafe('a"b<c>d|e')).toBe('a-b-c-d-e');
    expect(nameSafe('/x/')).toBe('x');
    expect(nameSafe('')).toBe('');
  });
  it("has a merge batch pin the carrying item's commit, the latest of what the app item was built on, not its library half's", () => {
    vamp12();
    withLock(() => carryStrayBranches());
    // The carrying item merged and was pushed after the library half: its push holds the break-it fix's commit.
    w.git(lib, 'merge', '--quiet', '--no-ff', '-m', `Merge claude/hw/beta-1-breakit-fix: ${CARRY}`, 'claude/hw/beta-1-breakit-fix');
    const pushed = head(lib);
    set(CARRY, { status: 'completed', stage: 'ci', stage_state: 'done', merge_commit: pushed, pushed_commit: pushed });
    const half = prop(item('Beta 1 hw'), 'pushed_commit');
    const text = batchItemsText([item('Beta 1')], listItems());
    expect(text).toContain(`It was built on Beta 1 hw, ${CARRY} in server_components: step 2a applies to it: pin \`GIT_TAG\` to \`${pushed}\` (${CARRY}'s \`pushed_commit\`, the latest of them).`);
    expect(text).not.toContain(half);
    // Step 2a of the batch prompt says the same as the single merge's: every one of them, and the latest.
    const step = fs.readFileSync(path.join(workflowDir(), 'prompts', 'merge-batch.md'), 'utf8').split('\n').find((l) => l.startsWith('2a.'))!;
    expect(step).toMatch(/every server_components item it was built on/);
    expect(step).toMatch(/the `pushed_commit` of each of them .* set it to the latest of them/);
    // One not pushed yet: no pin named, and step 2a's own text decides.
    set(CARRY, { pushed_commit: '' });
    expect(batchItemsText([item('Beta 1')], listItems())).toMatch(/step 2a applies to it\.$/);
  });
});
