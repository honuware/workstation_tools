// What of a note goes to the review website, and what never does.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { LARGEST_FILE, mediaOf, readPage } from '../../site/src/protocol.ts';
import { getItem } from './items.ts';
import { aboutOf, commitOf, noticedOf, pageOf, siteId } from './review-page.ts';
import type { Known } from './review-page.ts';
import { picture, writePacket } from './testing/review-world.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let file: string;
const page = (known: Known = {}) => pageOf(getItem('Beta 7.9'), known)!;
const edit = (from: string | RegExp, to: string): void => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));

beforeEach(() => {
  w = makeWorld();
  w.git(w.repo, 'branch', 'claude/ky/beta-7.9', 'master');
  file = writeItemNote(w, 'Beta 7.9', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', branch: 'claude/ky/beta-7.9', for_you_since: '2026-12-26T09:00:00' }, 'For you');
  writePacket(w.vault, file);
});

describe('pageOf', () => {
  it('cuts the note into the parts of a page', () => {
    const { page: p, files } = page();
    expect(readPage(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(p).toMatchObject({ name: 'Beta 7.9', repo: 'app', state: 'waiting', since: new Date('2026-12-26T09:00:00').toISOString(), commit: w.git(w.repo, 'rev-parse', 'master') });
    expect(p.run).toBe('Run 2, 12/26/2026 2:14 PM: 2 steps, 3 Expects, recording about 48 s.');
    expect(p.steps.map((s) => [s.id, s.part, s.text, s.shots.length])).toEqual([
      ['A1', 'Part A: A declined card at checkout', 'Sign in as Kit, and open **Memberships**.', 1],
      ['A2', 'Part A: A declined card at checkout', 'Click **Pay**.', 1],
    ]);
    expect(p.steps[0].shots[0]).toMatchObject({ width: 640, height: 400 });
    expect(p.steps[0].notes).toEqual(['Checks: 15 captures. Findings: none.']);
    expect(p.steps[1].expects).toEqual([
      { text: 'Under the card: "Your card was declined. Try another card."', held: true, saw: '' },
      { text: '**Pay** is enabled again.', held: false, saw: "it's still grey" },
    ]);
    expect([p.changed.length, p.choices.length, p.gates, p.open, p.comments]).toEqual([2, 1, ['app Linux: 10 passed (on `3f9c2ab`)'], [], []]);
    expect([...files.keys()].sort()).toEqual(mediaOf(p).sort());
    for (const [name, f] of files) expect(name.slice(0, 64)).toBe(createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  });

  it("sends no file but the item's own media", () => {
    fs.writeFileSync(path.join(w.root, 'secret.png'), 'x');
    fs.mkdirSync(path.join(w.vault, 'media', 'Beta 7.9 other'), { recursive: true });
    fs.writeFileSync(path.join(w.vault, 'media', 'Beta 7.9 other', 'x.png'), 'x');
    fs.writeFileSync(path.join(w.vault, 'media', 'Beta 7.9', 'walkthrough.mjs'), 'x');
    edit('- Expect: The **Unlimited', '![[media/Beta 7.9/../../../secret.png]]\n![[media/Beta 7.9 other/x.png]]\n![[media/Beta 7.9/walkthrough.mjs]]\n![[Status.md]]\n- Expect: The **Unlimited');
    const { page: p, files } = page();
    expect(files.size).toBe(3);
    expect(p.warnings).toEqual(["4 of the 7 files this walkthrough shows aren't on the computer any more."]);
  });

  it("shows an email's picture in its step, under its subject", () => {
    const email = path.join(w.vault, 'media', 'Beta 7.9', 'run-2', 'emails', 'email-a2-01.png');
    fs.mkdirSync(path.dirname(email));
    fs.writeFileSync(email, picture(600, 900, [250, 250, 250]));
    edit("(saw: it's still grey)", '(saw: it\'s still grey)\n- Checks: 15 captures. Emails: 1.\n- Email "Your payment was declined": ![[media/Beta 7.9/run-2/emails/email-a2-01.png]]\n- Email "Gone": ![[media/Beta 7.9/run-2/emails/email-a2-02.png]]');
    const { page: p, files } = page();
    const [own, sent] = p.steps[1].shots;
    expect(p.steps[1].shots).toHaveLength(2);
    expect(own.caption).toBe('');
    expect(sent).toMatchObject({ caption: 'Email "Your payment was declined"', width: 600, height: 900 });
    expect(files.get(sent.file)).toBe(email);
    expect(p.steps[1].notes).toEqual(['Checks: 15 captures. Emails: 1.', 'Email "Gone":']);
    expect(p.warnings).toEqual(["1 of the 5 files this walkthrough shows aren't on the computer any more."]);
    expect(readPage(p)).toEqual(p);
  });

  it('goes without a recording the site would refuse for its size, and says so', () => {
    fs.truncateSync(path.join(w.vault, 'media', 'Beta 7.9', 'run-2', 'walkthrough.mp4'), LARGEST_FILE + 1);
    const { page: p, files } = page();
    expect(p.recording).toBe('');
    expect(p.warnings).toEqual(['The recording is too large for this site (200 MB at most): watch it in the note, in Obsidian.']);
    expect(files.size).toBe(2);
  });

  it("keeps back the note's other sections", () => {
    edit('## Hand-over', '## Hand-over\nFOR-THE-NEXT-STAGE');
    edit('## Break it', '## Break it\n- **B1.** `bug`: HOSTILE-PLAN\n');
    const { page: p } = page();
    expect(JSON.stringify(p)).not.toMatch(/FOR-THE-NEXT-STAGE|HOSTILE-PLAN/);
    expect(p.open).toEqual([{ title: 'Break it', lines: ['1 finding not settled yet: the note has them.'] }]);
  });

  it("lists what's still open, and the comments with what was done", () => {
    edit('Nothing: the recording shows it all.', 'Typing a new card:\n1. Click **Pay**.');
    edit('## Sign-off', '## Decision needed\n\n**Question:** Should the studio be told?\n\n## Sign-off');
    edit('- [ ] \n', '- [x] Make it red.\n  - Done in `7c2e4f1`: it is.\n  - A2, before (run 1) and after (run 2):\n    ![[media/Beta 7.9/run-2/02-a2-declined.png|360]]\n- [ ] Bigger too.\n- [ ] \n');
    const { page: p } = page();
    expect(p.open).toEqual([{ title: 'Decision needed: answer it in the note', lines: ['**Question:** Should the studio be told?'] }, { title: 'Try it yourself', lines: ['Typing a new card:', '1. Click **Pay**.'] }]);
    expect(p.comments).toEqual([{ text: 'Make it red.', done: true, answers: ['Done in `7c2e4f1`: it is.'] }, { text: 'Bigger too.', done: false, answers: [] }]);
  });

  it('is a page still when nothing was recorded, and none when the branch is gone', () => {
    const bare = writeItemNote(w, 'Beta 7.10', { status: 'for-you', stage_state: 'done', branch: 'claude/ky/beta-7.9' }, 'For you');
    const { page: p } = pageOf(getItem('Beta 7.10'), {})!;
    expect(p).toMatchObject({ about: 'Beta 7.10', recording: '', steps: [], changed: [], gates: [], open: [], noticed: [], comments: [] });
    expect(readPage(p)).not.toBeNull();
    fs.writeFileSync(bare, fs.readFileSync(bare, 'utf8').replace('claude/ky/beta-7.9', 'claude/ky/gone'));
    expect(commitOf(getItem('Beta 7.10'))).toBe('');
    expect(() => pageOf(getItem('Beta 7.10'), {})).toThrow('no branch');
  });

  it('reads a file again only when it changed', () => {
    const known: Known = {};
    const first = page(known).page.steps[0].shots[0].file;
    const shot = path.join(w.vault, 'media', 'Beta 7.9', 'run-2', '01-a1-memberships.png');
    known[shot].name = `${'0'.repeat(64)}.png`;
    expect(page(known).page.steps[0].shots[0].file).toBe(`${'0'.repeat(64)}.png`);
    fs.utimesSync(shot, new Date(), new Date(Date.now() + 5000));
    expect(page(known).page.steps[0].shots[0].file).toBe(first);
  });
});

it('names an item in an address of its own', () => {
  expect(siteId('Beta 7.9')).toMatch(/^beta-7\.9-[0-9a-f]{8}$/);
  expect(siteId('A B')).not.toBe(siteId('A-B'));
  expect(siteId(`Fix ${'very '.repeat(30)}long`).length).toBeLessThan(80);
  expect(siteId('日本')).toMatch(/^item-[0-9a-f]{8}$/);
});

it('says what an item is in one sentence', () => {
  expect(aboutOf(['**12.4f** the card says why (`1d6e8b0`, `3f9c2ab`). More.'], 'x')).toBe('The card says why.');
  expect(aboutOf([], 'Beta')).toBe('Beta');
  expect(aboutOf(['word '.repeat(100)], 'x')).toMatch(/^Word( word)+…$/);
});

it('lists what was noticed by its box, and not what was known', () => {
  const text = ['## What I did and why', '**Noticed, not changed:**', '- One.', '  - [ ] File work item: One', '- Two.', '  - [x] File work item: Two', '- Three.', '  - Filed: [[Three]]', '- Already known: four.', ''].join('\n');
  expect(noticedOf(text).map((n) => [n.title, n.state])).toEqual([['One', 'open'], ['Two', 'ticked'], ['', 'filed']]);
});
