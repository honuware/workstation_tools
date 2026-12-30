// Filed issues: a thing noticed, ticked and signed off, becomes a plan note and a queued work item at once.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFileBoxes, fileIssues, knownIssues, noticedBullets, outsideLines, tickedComments, titleFrom } from './filed.ts';
import { getItem, list, listItems, openTweaks, prop } from './items.ts';
import { makeWorld, writeItemNote, writeLibraryNote, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { ownershipProblems } from './validator.ts';
import { fileWorkItemLine, readNote, setProperties, setSection, withLock } from './vault.ts';

const ITEM = 'Beta 1';
let w: World;
beforeEach(() => {
  w = makeWorld();
  writeLibraryNote(w, w.repo, ['app']);
});
afterEach(() => { for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = ''; });

const NOTICED = ['**What changed:**', '- It works.', '', '**Noticed, not changed:**', '- A free event (price \\$0) shows no way to book it: no button. Not part of this.', '  - [ ] File work item: Free events can\'t be booked', '- The `key` is padded, which the server rejects.', '  More about it.'];
function note(props: Record<string, unknown> = {}): string {
  const file = writeItemNote(w, ITEM, { status: 'for-you', stage: 'walkthrough', stage_state: 'done', ...props }, 'For you');
  fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'What I did and why', NOTICED));
  return file;
}
const change = (file: string, from: string, to: string): void => {
  const t = fs.readFileSync(file, 'utf8');
  expect(t).toContain(from);
  fs.writeFileSync(file, t.replace(from, () => to));
};
const filed = (name: string): string => path.join(w.vault, 'Filed', `${name}.md`);
const started = (name: string): string => path.join(w.vault, 'Started', `${name}.md`);

describe('the checkbox', () => {
  it('is read with or without a repo, and nothing else is one', () => {
    expect(fileWorkItemLine('  - [x] File work item: It breaks')).toEqual({ ticked: true, repo: '', title: 'It breaks' });
    expect(fileWorkItemLine('  - [ ] **File work item in `server_components`:** It breaks')).toEqual({ ticked: false, repo: 'server_components', title: 'It breaks' });
    for (const other of ['- [ ] File work item: not nested', '  - [ ] Something else', '  - File work item']) expect(fileWorkItemLine(other)).toBeNull();
  });

  it("goes to the UI library for a shared page control, as its instructions say (12/23: two were filed in repos whose builds couldn't change the control)", () => {
    const format = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'templates', 'sections', 'what-i-did-and-why.md'), 'utf8');
    expect(format).toMatch(/an element starting `hw-`, from `@honuware\/ui`\) is `honuware-web-components`'s/);
    expect(fileWorkItemLine('  - [x] File work item in honuware-web-components: Faint text')).toEqual({ ticked: true, repo: 'honuware-web-components', title: 'Faint text' });
  });

  it('is added under a thing noticed that has none, once, with a title from its words', () => {
    const text = `## What I did and why\n${NOTICED.join('\n')}\n\n## Walkthrough\n- not this\n`;
    const boxed = addFileBoxes(text);
    expect(boxed).toContain('  More about it.\n  - [ ] File work item: The key is padded, which the server rejects\n\n## Walkthrough');
    expect(boxed.match(/File work item/g)).toHaveLength(2);
    expect(addFileBoxes(boxed)).toBe(boxed);
    expect(noticedBullets('## What I did and why\n**Noticed, not changed:** nothing.\n'.split('\n'))).toEqual([]);
    expect(titleFrom('A very long thing that goes on and on until nobody could want it as the name of a file at all')).toBe('A very long thing that goes on and on until nobody could');
    // Not left hanging on a small word.
    expect(titleFrom("The slot's key is written with lots of padding at its end, which the server rejects")).toBe("The slot's key is written with lots of padding at its end");
  });
});

describe("a comment Mason ticked under Anything you'd like different", () => {
  const ASK = 'Manage data should not be needed. Add this to Manage Products.';
  const commented = (props: Record<string, unknown>, lines: string[], minutesAgo = 10): string => {
    const file = writeItemNote(w, ITEM, { status: 'for-you', stage: 'walkthrough', stage_state: 'done', ...props }, 'For you');
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), "Anything you'd like different?", lines));
    const at = new Date(Date.now() - minutesAgo * 60_000);
    fs.utimesSync(file, at, at);
    return file;
  };

  it('is one the tweaks stage takes, not one already answered (12/24: MB A3 would have skipped it)', () => {
    commented({}, [`- [x]  ${ASK}`, '- [x] The button is red.', '  - Done in `abc1234`: it is.', '- [ ] ']);
    expect(openTweaks(getItem(ITEM))).toEqual([]);
    expect(withLock(() => fileIssues(true)).filter((l) => l.includes('comment'))).toHaveLength(1);
    expect(openTweaks(getItem(ITEM))).toEqual([]);
    withLock(() => fileIssues());
    expect(openTweaks(getItem(ITEM))).toEqual([`- [ ] ${ASK}`]);
    expect(getItem(ITEM).text).toContain('- [x] The button is red.');
    expect(fs.existsSync(path.join(w.vault, 'Filed'))).toBe(false);
  });

  it('waits while he may still be writing, or about to sign off', () => {
    commented({}, [`- [x] ${ASK}`], 1);
    withLock(() => fileIssues());
    expect(openTweaks(getItem(ITEM))).toEqual([]);
  });

  it('is filed as a follow-up once he has signed off, once, and the merge goes on', () => {
    commented({ signed_off: true }, [`- [x] ${ASK}`, '- [ ] '], 0);
    const out = withLock(() => fileIssues());
    expect(out).toEqual([`filed his comment on Beta 1: ${titleFrom(ASK)}`]);
    expect(getItem(ITEM).text).toContain(`- [x] ${ASK}\n  - Filed: [[${titleFrom(ASK)}]]`);
    expect(openTweaks(getItem(ITEM))).toEqual([]);
    const plan = readNote(filed(titleFrom(ASK)));
    expect(plan.props).toMatchObject({ ready: false, filed_from: '[[Beta 1]]' });
    expect(plan.text).toContain(ASK);
    expect(withLock(() => fileIssues())).toEqual([]);
  });

  it.each(['Mason', 'Robin'])('is filed in the words of the owner owner.config names: %s', (name) => {
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { name });
    commented({ signed_off: true }, [`- [x] ${ASK}`], 0);
    withLock(() => fileIssues());
    expect(readNote(filed(titleFrom(ASK))).text).toContain(`${name} asked, under "Anything you'd like different?": "${ASK}"`);
  });

  it('is not filed twice when a note already quotes it, nor from an item that has ended', () => {
    const file = commented({ signed_off: true }, [`- [x] ${ASK}`]);
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    fs.writeFileSync(filed('By hand'), setProperties(`---\n---\n# By hand\n\n**Mason's words:** "${ASK}"\n`, { fileClass: 'Filed issue', ready: false, filed_from: '[[Beta 1]]', work_item: '' }));
    withLock(() => fileIssues());
    expect(getItem(ITEM).text).toContain('  - Filed: [[By hand]]');
    expect(fs.readdirSync(path.join(w.vault, 'Filed'))).toEqual(['By hand.md']);
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8').replace('  - Filed: [[By hand]]', ''), { status: 'completed' }));
    withLock(() => fileIssues());
    expect(getItem(ITEM).text).not.toContain('Filed: [[');
  });

  it('is read however many spaces follow the box', () => {
    expect(tickedComments(["## Anything you'd like different?", '- [x]   Two things', '  and more', '- [x] ', '## Next', '- [x] not this'])).toEqual([{ line: 1, end: 2, text: 'Two things' }]);
    commented({}, [`- [ ]  ${ASK}`]);
    expect(openTweaks(getItem(ITEM))).toHaveLength(1);
  });
});

describe("an item's note that can't be written (12/27: VAMP 21's bugs were filed three times, and its merge waited)", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  /** Something holds the note: every try to replace it fails, as Windows has it. */
  const hold = (file: string, code = 'EPERM'): void => {
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.resolve(String(to)) === path.resolve(file)) throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
      rename(from, to);
    });
  };

  it('leaves nothing filed, lets the tick go on, and files each thing once when it can be written again', () => {
    const file = note({ signed_off: true });
    change(file, '- [ ] File work item: Free', '- [x] File work item: Free');
    hold(file);
    for (let tick = 0; tick < 2; tick++) {
      expect(withLock(() => fileIssues())).toEqual([expect.stringMatching(/^Beta 1's note couldn't be written, so nothing was filed from it; .*EPERM/)]);
      expect(fs.readdirSync(path.join(w.vault, 'Filed'))).toEqual([]);
    }
    vi.restoreAllMocks();
    expect(withLock(() => fileIssues())).toEqual(["filed from Beta 1: Free events can't be booked"]);
    expect(fs.readdirSync(path.join(w.vault, 'Filed'))).toEqual(["Free events can't be booked.md"]);
    expect(getItem(ITEM).text).toContain("  - Filed: [[Free events can't be booked]]");
  });

  it('still stops on a fault of any other kind, with nothing left filed', () => {
    const file = note({ signed_off: true });
    change(file, '- [ ] File work item: Free', '- [x] File work item: Free');
    hold(file, 'ENOSPC');
    expect(() => withLock(() => fileIssues())).toThrow(/ENOSPC/);
    expect(fs.readdirSync(path.join(w.vault, 'Filed'))).toEqual([]);
  });
});

describe('filing', () => {
  it('waits for the sign-off, then makes the plan note and links it, and leaves it in Filed until Mason ticks ready (12/24)', () => {
    const file = note();
    change(file, '- [ ] File work item: Free', '- [x] File work item: Free');
    expect(withLock(() => fileIssues())).toEqual([]);
    expect(fs.existsSync(path.join(w.vault, 'Filed'))).toBe(false);
    change(file, 'signed_off: false', 'signed_off: true');
    expect(withLock(() => fileIssues(true))).toEqual(["would file: Free events can't be booked"]);
    expect(withLock(() => fileIssues())).toEqual(["filed from Beta 1: Free events can't be booked"]);
    expect(getItem(ITEM).text).toContain("  - Filed: [[Free events can't be booked]]");
    expect(getItem(ITEM).text).toContain('  - [ ] File work item: The key is padded');
    const plan = readNote(filed("Free events can't be booked"));
    expect(plan.props).toMatchObject({ fileClass: 'Filed issue', ready: false, repo: '[[app]]', filed_from: '[[Beta 1]]' });
    expect(plan.text).toContain('A free event (price \\$0) shows no way to book it');
    // Once is enough, and nothing is queued: the note waits for his `ready`.
    expect(withLock(() => fileIssues())).toEqual([]);
    expect(listItems().map((i) => i.name)).toEqual([ITEM]);
    expect(fs.existsSync(started("Free events can't be booked"))).toBe(false);
  });

  it("files all of the list of an item he doesn't read, not ready, and none of one he does (Mason, 12/24)", () => {
    const file = note({ signed_off: true });
    expect(withLock(() => fileIssues())).toEqual([]);
    // A library's item merges by the rule.
    change(file, 'repo: "[[app]]"', 'repo: "[[server_components]]"');
    expect(withLock(() => fileIssues(true))).toHaveLength(2);
    expect(withLock(() => fileIssues())).toHaveLength(2);
    expect(getItem(ITEM).text).not.toContain('File work item');
    expect(readNote(filed("Free events can't be booked")).props).toMatchObject({ ready: false, repo: '[[server_components]]', filed_from: '[[Beta 1]]' });
    expect(withLock(() => fileIssues())).toEqual([]);
    expect(listItems().map((i) => i.name)).toEqual([ITEM]);
  });

  it('links the note there is when another item noticed the same thing, and leaves a finished item alone', () => {
    const file = note({ signed_off: true, repo: '[[server_components]]' });
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    const there = filed("Free events can't be booked");
    fs.writeFileSync(there, '---\nfileClass: Filed issue\nready: false\n---\n# As it was\n');
    withLock(() => fileIssues());
    expect(fs.readFileSync(there, 'utf8')).toContain('# As it was');
    expect(getItem(ITEM).text).toContain("  - Filed: [[Free events can't be booked]]");
    expect(fs.existsSync(filed("Free events can't be booked 2"))).toBe(false);
    fs.rmSync(file);
    note({ signed_off: true, repo: '[[server_components]]', status: 'completed' });
    expect(withLock(() => fileIssues())).toEqual([]);
  });

  it("files what a library item's review saw outside the change, once", () => {
    const file = writeItemNote(w, ITEM, { status: 'for-you', stage: 'review', stage_state: 'done', signed_off: true, repo: '[[server_components]]' }, 'For you');
    const seen = 'Outside this change: `stripe_client.cpp:468`: A payment that gets a 429 last is not seen as unanswered. More.';
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Review findings', ['- **Finding 1.** Fixed.', '', seen]));
    expect(outsideLines(['## Review findings', seen, '## Next', seen])).toEqual([{ line: 1, text: seen.slice(21) }]);
    const title = 'A payment that gets a 429 last is not seen as unanswered';
    expect(withLock(() => fileIssues())).toEqual([`filed from Beta 1: ${title}`]);
    expect(readNote(filed(title)).text).toContain('stripe_client.cpp:468');
    expect(getItem(ITEM).text).toContain(`More. Filed: [[${title}]]`);
    expect(withLock(() => fileIssues())).toEqual([]);
  });

  it("isn't held against the merge that was running when it filed what the review saw (12/24)", () => {
    const run = path.join(w.root, 'run');
    fs.mkdirSync(run);
    const file = writeItemNote(w, ITEM, { status: 'active', stage: 'merge', stage_state: 'running', signed_off: true, repo: '[[server_components]]' });
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Review findings', ['- **Finding 1.** Fixed.', '', 'Outside this change: `square_client.cpp:456`: A lookup answered with a page throws. More.']));
    fs.copyFileSync(file, path.join(run, 'start-note.md'));
    const problems = (): string[] => ownershipProblems({ item: getItem(ITEM), run, stage: 'merge', values: {} } as never);
    withLock(() => fileIssues());
    expect(getItem(ITEM).text).toContain('More. Filed: [[A lookup answered with a page throws]]');
    expect(problems()).toEqual([]);
    // Only the link: the line's own words, and a link on a finding, are still the review's.
    change(file, 'with a page throws. More.', 'with a page is fine. More.');
    expect(problems().join()).toMatch(/Review findings/);
    change(file, 'with a page is fine. More.', 'with a page throws. More.');
    expect(problems()).toEqual([]);
    change(file, '- **Finding 1.** Fixed.', '- **Finding 1.** Fixed. Filed: [[Something]]');
    expect(problems().join()).toMatch(/Review findings/);
  });

  it('queues it once he ticks ready, with that note as its plan, after the item it was noticed in', () => {
    const file = note({ signed_off: true });
    change(file, '- [ ] File work item: Free', '- [x] File work item: Free');
    const plan = filed("Free events can't be booked");
    // Filed\ is only what waits for his `ready`: the note goes to Started\, and the item's plan with it (Mason, 12/22).
    expect(withLock(() => fileIssues())).toEqual(["filed from Beta 1: Free events can't be booked"]);
    fs.writeFileSync(plan, setProperties(fs.readFileSync(plan, 'utf8'), { ready: true }));
    expect(withLock(() => fileIssues())).toEqual(["queued: Fix Free events can't be booked", "moved Free events can't be booked: Filed → Started"]);
    expect(fs.existsSync(plan)).toBe(false);
    const made = getItem("Fix Free events can't be booked");
    expect(made.props).toMatchObject({ status: 'queued', phase: '1', doc: started("Free events can't be booked"), repo: '[[app]]', size: 'small' });
    expect(list(made, 'depends_on')).toEqual(['[[Beta 1]]']);
    expect(made.text).not.toMatch(/Filed(%2F|\/)Free/);
    expect(prop(readNote(started("Free events can't be booked")) as never, 'work_item')).toBe("[[Fix Free events can't be booked]]");
    expect(withLock(() => fileIssues())).toEqual([]);
  });

  it("queues the notes Mason makes with QuickAdd from the vault's own templates", () => {
    const templates = path.join(import.meta.dirname, '..', '..', 'vault', 'template', 'Templates');
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    for (const [kind, title] of [['Bug', 'The menu hides'], ['Feature', 'Gift cards']]) {
      const text = fs.readFileSync(path.join(templates, `${kind}.md`), 'utf8').replaceAll('{{TITLE}}', title).replaceAll('{{DATE:MM/DD/YYYY}}', '12/16/2026');
      expect(text).not.toMatch(/\{\{/);
      fs.writeFileSync(filed(title), text.replace('[[corner_shop]]', '[[app]]'));
    }
    expect(withLock(() => fileIssues())).toEqual([]);
    for (const title of ['The menu hides', 'Gift cards']) fs.writeFileSync(filed(title), setProperties(fs.readFileSync(filed(title), 'utf8'), { ready: true }));
    expect(withLock(() => fileIssues()).sort()).toEqual(['moved Gift cards: Filed → Started', 'moved The menu hides: Filed → Started', 'queued: Build Gift cards', 'queued: Fix The menu hides']);
    expect(getItem('Build Gift cards').props).toMatchObject({ status: 'queued', phase: '1', doc: started('Gift cards'), repo: '[[app]]' });
    expect(getItem('Build Gift cards').props.size ?? null).toBeNull();
    expect(getItem('Fix The menu hides').props).toMatchObject({ size: 'small' });
    expect(prop(readNote(started('The menu hides')) as never, 'work_item')).toBe('[[Fix The menu hides]]');
  });

  it("queues a note that points at a plan doc's phase, with its name, project, dependencies, hot files and migration (12/19: VAMP's P2)", () => {
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    const write = (title: string, props: string[]): void => fs.writeFileSync(filed(title), ['---', 'fileClass: Filed issue', 'kind: Feature', 'ready: false', 'repo: "[[app]]"', ...props, '---', `# ${title}`, '', 'The plan is the phase named above.', ''].join('\n'));
    write('VAMP 10 Weekly', ['name: VAMP 10 Weekly', `doc: ${JSON.stringify(w.doc)}`, 'phase: Phase 7.9', 'needs_migration: true', 'walkthrough: website', 'hot_files:', '  - create_database.cpp', '  - web_app.cpp', 'append_only:', '  - create_database.cpp']);
    write('VAMP 11 Rooms', ['name: VAMP 11 Rooms', `doc: ${JSON.stringify(w.doc)}`, 'phase: Phase 7.10', 'depends_on:', '  - "[[VAMP 10 Weekly]]"']);
    expect(withLock(() => fileIssues())).toEqual([]);
    for (const t of ['VAMP 11 Rooms', 'VAMP 10 Weekly']) fs.writeFileSync(filed(t), setProperties(fs.readFileSync(filed(t), 'utf8'), { ready: true }));
    expect(withLock(() => fileIssues()).sort()).toEqual(['moved VAMP 10 Weekly: Filed → Started', 'moved VAMP 11 Rooms: Filed → Started', 'queued: VAMP 10 Weekly', 'queued: VAMP 11 Rooms']);
    expect(getItem('VAMP 10 Weekly').props).toMatchObject({ doc: w.doc, phase: 'Phase 7.9', needs_migration: true, walkthrough: 'website', hot_files: ['create_database.cpp', 'web_app.cpp'], append_only: ['create_database.cpp'] });
    expect(getItem('VAMP 11 Rooms').props).toMatchObject({ doc: w.doc, phase: 'Phase 7.10', depends_on: ['[[VAMP 10 Weekly]]'] });
    write('VAMP 12 Reports', ['name: VAMP 12 Reports', `doc: ${JSON.stringify(w.doc)}`, 'phase: Phase 7.10', 'walkthrough: desktop']);
    fs.writeFileSync(filed('VAMP 12 Reports'), setProperties(fs.readFileSync(filed('VAMP 12 Reports'), 'utf8'), { ready: true }));
    expect(withLock(() => fileIssues())).toEqual(["VAMP 12 Reports can't be queued: --walkthrough is website, app or none, not 'desktop'."]);
  });

  it("moves a note out of Filed once its work is done, and keeps it while a dropped item's replacement is unfinished (Mason, 12/19)", () => {
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    const write = (title: string, workItem: string): void => fs.writeFileSync(filed(title), ['---', 'fileClass: Filed issue', 'kind: Bug', 'ready: true', 'repo: "[[app]]"', `work_item: "[[${workItem}]]"`, '---', `# ${title}`, ''].join('\n'));
    const done = path.join('Completed', '2026', '12', '20');
    writeItemNote(w, 'Fix Done', { status: 'completed' }, done);
    writeItemNote(w, 'Fix Dup', { status: 'dropped', decision: 'Same as [[Fix Group]].' }, done);
    writeItemNote(w, 'Fix Group', { status: 'active' }, 'Active');
    writeItemNote(w, 'Fix Dropped', { status: 'dropped', decision: 'Not wanted.' }, done);
    writeItemNote(w, 'Fix Running', { status: 'active' }, 'Active');
    for (const [t, i] of [['Done', 'Fix Done'], ['Dup', 'Fix Dup'], ['Dropped', 'Fix Dropped'], ['Running', 'Fix Running']]) write(t, i);
    const all = ['Done', 'Dropped', 'Dup', 'Running'];
    expect(withLock(() => fileIssues(true)).sort()).toEqual([...all.map((t) => `would move ${t}: Filed → Started`), `would move Done: Filed → ${done}`, `would move Dropped: Filed → ${done}`].sort());
    expect(fs.existsSync(filed('Done'))).toBe(true);
    expect(withLock(() => fileIssues()).sort()).toEqual([...all.map((t) => `moved ${t}: Filed → Started`), `moved Done: Started → ${done}`, `moved Dropped: Started → ${done}`].sort());
    expect(fs.readdirSync(path.join(w.vault, 'Filed'))).toEqual([]);
    expect(fs.readdirSync(path.join(w.vault, 'Started')).sort()).toEqual(['Dup.md', 'Running.md']);
    expect(fs.existsSync(path.join(w.vault, done, 'Done.md'))).toBe(true);
    expect(listItems().map((i) => i.name)).not.toContain('Done');
    // The group finishes, and tick moves it: its duplicate's note follows.
    fs.renameSync(path.join(w.vault, 'Active', 'Fix Group.md'), path.join(w.vault, done, 'Fix Group.md'));
    const group = path.join(w.vault, done, 'Fix Group.md');
    fs.writeFileSync(group, setProperties(fs.readFileSync(group, 'utf8'), { status: 'completed' }));
    expect(withLock(() => fileIssues())).toEqual([`moved Dup: Started → ${done}`]);
  });

  it("leaves a note in Filed while a session works from it, and moves it once the stage ends", () => {
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    fs.writeFileSync(filed('Busy'), ['---', 'fileClass: Filed issue', 'kind: Bug', 'ready: true', 'repo: "[[app]]"', 'work_item: "[[Fix Busy]]"', '---', '# Busy', ''].join('\n'));
    writeItemNote(w, 'Fix Busy', { status: 'active', stage: 'build', stage_state: 'running', doc: filed('Busy') }, 'Active');
    expect(withLock(() => fileIssues())).toEqual([]);
    expect(prop(getItem('Fix Busy'), 'doc')).toBe(filed('Busy'));
    const item = getItem('Fix Busy').path;
    fs.writeFileSync(item, setProperties(fs.readFileSync(item, 'utf8'), { stage_state: 'pending' }));
    expect(withLock(() => fileIssues(true))).toEqual(['would move Busy: Filed → Started']);
    expect(withLock(() => fileIssues())).toEqual(['moved Busy: Filed → Started']);
    expect(prop(getItem('Fix Busy'), 'doc')).toBe(started('Busy'));
    expect(fs.existsSync(started('Busy'))).toBe(true);
  });

  it("moves a note named like its finished item beside it, not over it (12/20: VAMP 8's note stayed in Filed)", () => {
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    fs.writeFileSync(filed('VAMP 8 Ages'), ['---', 'fileClass: Filed issue', 'kind: Feature', 'ready: true', 'repo: "[[app]]"', 'work_item: "[[VAMP 8 Ages]]"', '---', '# VAMP 8 Ages', ''].join('\n'));
    const done = path.join('Completed', '2026', '12', '20');
    writeItemNote(w, 'VAMP 8 Ages', { status: 'completed' }, done);
    const item = path.join(w.vault, done, 'VAMP 8 Ages.md');
    const itemText = fs.readFileSync(item, 'utf8');
    const into = path.join(done, 'Filed issues');
    expect(withLock(() => fileIssues())).toEqual(['moved VAMP 8 Ages: Filed → Started', `moved VAMP 8 Ages: Started → ${into}`]);
    expect(fs.existsSync(filed('VAMP 8 Ages'))).toBe(false);
    expect(fs.readFileSync(item, 'utf8')).toBe(itemText);
    expect(fs.readFileSync(path.join(w.vault, into, 'VAMP 8 Ages.md'), 'utf8')).toContain('fileClass: Filed issue');
    expect(listItems().filter((i) => i.name === 'VAMP 8 Ages').map((i) => i.path)).toEqual([item]);
    expect(withLock(() => fileIssues())).toEqual([]);
  });

  it('says on the note why one can\'t be queued, and queues it once that\'s put right', () => {
    note({ status: 'completed', signed_off: true });
    const plan = filed("Free events can't be booked");
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, ['---', 'fileClass: Filed issue', 'ready: true', 'repo: "[[app]]"', 'filed_from: "[[Beta 1]]"', '---', "# Free events can't be booked", '', "## Phase 1 — Free events can't be booked", '', '### To do', '- [ ] Fix it.', '', 'Done', '- C1 *(judge)* It can be booked.', ''].join('\n'));
    expect(withLock(() => fileIssues()).join()).toMatch(/can't be queued: .*no \*\*Done when\*\* block/);
    expect(prop(readNote(plan) as never, 'problem')).toMatch(/Done when/);
    fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace(/^Done$/m, '**Done when**'));
    expect(withLock(() => fileIssues())).toEqual(["queued: Fix Free events can't be booked", "moved Free events can't be booked: Filed → Started"]);
    expect(prop(readNote(started("Free events can't be booked")) as never, 'problem')).toBe('');
    // The item it came from is finished, so there's nothing to wait for.
    expect(list(getItem("Fix Free events can't be booked"), 'depends_on')).toEqual([]);
  });

  it("isn't held against a stage that was running", () => {
    const run = path.join(w.root, 'run');
    fs.mkdirSync(run);
    const file = note({ status: 'active', stage: 'merge', stage_state: 'running', signed_off: true });
    fs.copyFileSync(file, path.join(run, 'start-note.md'));
    const problems = (): string[] => ownershipProblems({ item: getItem(ITEM), run, stage: 'merge', values: {} } as never);
    change(file, '- [ ] File work item: Free', '- [x] File work item: Free');
    expect(problems()).toEqual([]);
    withLock(() => fileIssues());
    expect(problems()).toEqual([]);
    change(file, '- It works.', '- It works well.');
    expect(problems().join()).toMatch(/What I did and why/);
  });
});

describe('what is already known (Mason, 12/18)', () => {
  it('gets no checkbox on its Already known line', () => {
    const text = '## What I did and why\n\n**Noticed, not changed:**\n- Already known: **B1** button-name, [[Fix Name the show password button]].\n- The footer is blue.\n\n## Walkthrough\n';
    const boxed = addFileBoxes(text);
    expect(boxed).toContain('- Already known: **B1** button-name, [[Fix Name the show password button]].\n- The footer is blue.\n  - [ ] File work item: The footer is blue\n');
    expect(boxed.match(/File work item/g)).toHaveLength(1);
  });

  it("lists the unfinished items, the filed notes not queued yet with what was seen, and the open findings, not the stage's own item", () => {
    writeItemNote(w, 'Fix The menu hides', { status: 'queued' });
    writeItemNote(w, 'Fix Long gone', { status: 'completed', completed_on: '2026-12-01' }, 'Completed');
    change(note({ status: 'completed', signed_off: true }), '- [ ] File work item: Free', '- [x] File work item: Free');
    withLock(() => fileIssues());
    const known = knownIssues(ITEM);
    expect(known).toContain('- [[Fix The menu hides]]');
    expect(known).not.toContain(`[[${ITEM}]]`);
    expect(known).not.toContain('Long gone');
    expect(knownIssues('Fix The menu hides')).not.toContain('[[Fix The menu hides]]');
    expect(known).toMatch(/- \[\[Free events can't be booked\]\]: A free event \(price \\\$0\) shows no way to book it/);
    expect(known).toMatch(/## Open findings\n\nnone/);
  });

  it('lists under each unfinished item the problems it covers, also those folded into it from dropped items (12/19)', () => {
    writeItemNote(w, 'Fix Phone pages', { status: 'queued' });
    writeItemNote(w, 'Fix Carousel overflows', { status: 'dropped', decision: "dropped 12/18 at Mason's request: folded into [[Fix Phone pages]]" }, 'Completed');
    writeItemNote(w, 'Fix Photo strip overflows', { status: 'dropped', decision: 'dropped 12/18: a duplicate of [[Fix Carousel overflows]]' }, 'Completed');
    writeItemNote(w, 'Fix Old thing', { status: 'completed', completed_on: '2026-12-01' }, 'Completed');
    const filed = (name: string, workItem: string, seen: string): void => {
      fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
      fs.writeFileSync(path.join(w.vault, 'Filed', `${name}.md`), `---\nfileClass: Filed issue\nwork_item: "[[${workItem}]]"\n---\n# ${name}\n\n**Noticed** while working on [[VAMP 3]], 12/16/2026: ${seen}\n`);
    };
    filed('Carousel overflows', 'Fix Carousel overflows', 'The home page carousel runs past a phone screen.');
    filed('Photo strip overflows', 'Fix Photo strip overflows', 'The photo strip is wider than a 320 px phone.');
    filed('Old thing', 'Fix Old thing', 'Something long fixed.');
    const known = knownIssues(ITEM);
    expect(known).toContain('- [[Fix Phone pages]]\n  - [[Carousel overflows]]: The home page carousel runs past a phone screen.\n  - [[Photo strip overflows]]: The photo strip is wider than a 320 px phone.');
    expect(known).not.toContain('Something long fixed');
    expect(known).not.toMatch(/^- \[\[Carousel overflows\]\]/m);
  });

  it('names the notes combined into a filed note, which its title does not say (12/27)', () => {
    fs.mkdirSync(path.join(w.vault, 'Filed'), { recursive: true });
    fs.writeFileSync(path.join(w.vault, 'Filed', 'Phone pages shift.md'), '---\nfileClass: Filed issue\n---\n# Phone pages shift\n\n**Noticed** while working on [[VAMP 3]], 12/16/2026: Pages jump.\n\n**Also, combined into this note on 12/27/2026:**\n- **Refunds jumps:** noticed while working on [[VAMP 4]], 12/17/2026: **B2** it moves.\n- **Register jumps:** noticed while working on [[VAMP 5]], 12/18/2026: it moves too.\n\n### To do\n- **Not one of them:** a step.\n');
    expect(knownIssues(ITEM)).toContain('- [[Phone pages shift]]: Pages jump. Also covers: Refunds jumps; Register jumps.\n');
  });
});
