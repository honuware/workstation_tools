// An item's four hours: its sessions' time added up, and what past it is skipped and said.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { EFFECTS } from './closers.ts';
import { promptOf } from './merge-batch.ts';
import { hoursLimit, itemHours, overHours } from './hours.ts';
import { getItem, writeStatus } from './items.ts';
import { writeItem } from './kernel.ts';
import { resultsLog } from './paths.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import { withLock } from './vault.ts';
import type { World } from './testing/world.ts';

const ITEM = 'Beta 1';
let w: World;

function ran(name: string, from: string, to: string | null, item = ITEM): void {
  const dir = path.join(w.state, 'runs', from.slice(0, 10), name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'start.json'), JSON.stringify({ item, at: from }));
  if (to) fs.writeFileSync(path.join(dir, 'end.json'), JSON.stringify({ at: to }));
}

beforeEach(() => {
  w = makeWorld();
  process.env.WST_STAGE = '';
  process.env.WST_ITEM = '';
});

const findings = (text: string): string => {
  const file = path.join(w.root, 'findings.md');
  fs.writeFileSync(file, text);
  return file;
};

describe("an item's hours", () => {
  it('are its own sessions added up, over midnight, not the time between them', () => {
    ran('beta-1-build-1', '2026-12-14T23:00:00', '2026-12-15T00:30:00');
    ran('beta-1-review-1', '2026-12-15T06:00:00', '2026-12-15T06:30:00');
    ran('beta-2-build-1', '2026-12-15T01:00:00', '2026-12-15T09:00:00', 'Beta 2');
    expect(itemHours(ITEM)).toBeCloseTo(2);
    // One that a restart killed counts to its record's last line; one with no record counts nothing.
    ran('beta-1-fix-1', '2026-12-15T07:00:00', null);
    expect(itemHours(ITEM)).toBeCloseTo(2);
    const record = path.join(w.state, 'runs', '2026-12-15', 'beta-1-fix-1', 'session.jsonl');
    fs.writeFileSync(record, '{}');
    const at = new Date('2026-12-15T08:00:00');
    fs.utimesSync(record, at, at);
    expect(itemHours(ITEM, new Date('2026-12-15T12:00:00'))).toBeCloseTo(3);
    expect(hoursLimit()).toBe(4);
  });

  it('a small item has 2 hours and one review of its break-it fixes; a full one has 4 and two (Mason, 12/18)', () => {
    writeItemNote(w, ITEM, { status: 'active', stage: 'breakit-review', stage_state: 'running', size: 'small' });
    const found = { _: [], 'findings-file': findings('- **Finding 1.** `a.ts:1`: wrong.') };
    expect(hoursLimit(getItem(ITEM))).toBe(2);
    expect(EFFECTS.submitBreakitReview(getItem(ITEM), found, '')).toMatchObject({ key: 'breakitReviewDone', values: { stage: 'walkthrough', breakit_review_rounds: 1 } });
    writeItemNote(w, ITEM, { status: 'active', stage: 'breakit-review', stage_state: 'running', size: 'full' });
    expect(hoursLimit(getItem(ITEM))).toBe(4);
    expect(EFFECTS.submitBreakitReview(getItem(ITEM), found, '')).toMatchObject({ key: 'breakitReviewFound', values: { stage: 'breakit-fix', breakit_review_rounds: 1 } });
    // Two and a half hours: over a small item's limit, within a full one's.
    ran('beta-1-build-1', '2026-12-15T01:00:00', '2026-12-15T03:30:00');
    expect(overHours(getItem(ITEM))).toBe(false);
    writeItemNote(w, ITEM, { status: 'active', stage: 'review', stage_state: 'running', size: 'small', changed_steps: 2 });
    const small = getItem(ITEM);
    expect(overHours(small)).toBe(true);
    expect(EFFECTS.submitReview(small, { _: [], 'findings-file': findings('Nothing found.') }, '').note).toMatch(/Its 2 hours are spent/);
  });

  it('a repo with no website: a reviewed item comes to Mason, with nothing to break or walk through', () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    writeItemNote(w, ITEM, { status: 'active', stage: 'fix', stage_state: 'running' });
    expect(EFFECTS.submitFixes(getItem(ITEM), { _: [] }, '')).toMatchObject({ values: { stage: 'breakit' } });
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^ng_serve_port: .*$/m, 'ng_serve_port:'));
    for (const move of [EFFECTS.submitFixes(getItem(ITEM), { _: [] }, ''), EFFECTS.submitReview(getItem(ITEM), { _: [], 'findings-file': findings('Nothing found.') }, '')]) {
      expect(move).toMatchObject({ key: 'noWebsite', values: { status: 'for-you', stage_state: 'done', skipped_checks: ['breakit', 'walkthrough', 'design'] } });
      expect(move.note).toContain('app has no website');
      expect(writeItem(getItem(ITEM), move.values).props).toMatchObject({ status: 'for-you', skipped_checks: ['breakit', 'walkthrough', 'design'] });
      writeItem(getItem(ITEM), { status: 'active', stage_state: 'running', skipped_checks: [] });
    }
    expect(EFFECTS.submitFixes(getItem(ITEM), { _: [], 'beyond-findings': true }, '')).toMatchObject({ values: { stage: 'review' } });
  });

  it("a desktop app's item goes from its review to a walkthrough of the app, and one that says website keeps every check (Mason, 12/23)", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^(ng_serve_port: .*)$/m, '$1\nwalkthrough: app'));
    const def = { name: 'walkthrough', prompt: 'walkthrough' };
    writeItemNote(w, ITEM, { status: 'active', stage: 'fix', stage_state: 'running' });
    for (const move of [EFFECTS.submitFixes(getItem(ITEM), { _: [] }, ''), EFFECTS.submitReview(getItem(ITEM), { _: [], 'findings-file': findings('Nothing found.') }, '')]) {
      expect(move).toMatchObject({ key: 'appReviewed', values: { status: 'active', stage: 'walkthrough', stage_state: 'pending', skipped_checks: ['breakit', 'design'] } });
      expect(move.note).toContain('desktop app');
      writeItem(getItem(ITEM), move.values);
      expect(promptOf(def, getItem(ITEM))).toBe('walkthrough-app');
      writeItem(getItem(ITEM), { stage: 'fix', stage_state: 'running', skipped_checks: [] });
    }
    // The demo site is in the same repo: its items say website. A library's say none.
    writeItemNote(w, ITEM, { status: 'active', stage: 'fix', stage_state: 'running', walkthrough: 'website' });
    expect(EFFECTS.submitFixes(getItem(ITEM), { _: [] }, '')).toMatchObject({ key: 'fixes', values: { stage: 'breakit' } });
    expect(promptOf(def, getItem(ITEM))).toBe('walkthrough');
    writeItemNote(w, ITEM, { status: 'active', stage: 'fix', stage_state: 'running', walkthrough: 'none' });
    expect(EFFECTS.submitFixes(getItem(ITEM), { _: [] }, '')).toMatchObject({ key: 'noWebsite', values: { status: 'for-you' } });
    // A website with nowhere to serve it has nothing to walk through.
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^ng_serve_port: .*$/m, 'ng_serve_port:'));
    writeItemNote(w, ITEM, { status: 'active', stage: 'fix', stage_state: 'running', walkthrough: 'website' });
    expect(EFFECTS.submitFixes(getItem(ITEM), { _: [] }, '')).toMatchObject({ key: 'noWebsite' });
  });

  it('leave out what its gates waited in the build queue, once when two waited together (12/17)', () => {
    ran('beta-1-build-1', '2026-12-15T01:00:00', '2026-12-15T05:30:00');
    const row = (joined: string, started: string, item = ITEM): string => [started, 'a', 'app-linux', '0', '10', 'passed', `C:\\queue\\logs\\${joined}_a_app-linux.log`, item, 'claude/app/beta-1', 'abc1234', ''].join('\t');
    fs.mkdirSync(path.dirname(resultsLog()), { recursive: true });
    fs.writeFileSync(resultsLog(), [row('2026-12-15_020000', '2026-12-15 02:40'), row('2026-12-15_022000', '2026-12-15 03:00'), row('2026-12-15_010000', '2026-12-15 05:00', 'Beta 2'),
      row('2026-12-15_050000', '2026-12-15 06:00'), 'an older line'].join('\n') + '\n');
    expect(itemHours(ITEM)).toBeCloseTo(3); // 4.5 hours, less 2:00 to 3:00 and 5:00 to the session's end.
    writeItemNote(w, ITEM, { status: 'active', stage: 'build', stage_state: 'running' });
    expect(overHours(getItem(ITEM))).toBe(false);
  });

  it('spent: no break it and no more rounds, but always its design review; the walkthrough and Mason come next, and the note says what was left out', () => {
    writeItemNote(w, ITEM, { status: 'active', stage: 'review', stage_state: 'running', changed_steps: 2 });
    const clean = { _: [], 'findings-file': findings('Nothing found.') };
    expect(EFFECTS.submitReview(getItem(ITEM), clean, '')).toMatchObject({ key: 'reviewClean', values: { stage: 'breakit' } });
    ran('beta-1-build-1', '2026-12-15T01:00:00', '2026-12-15T05:30:00');
    const item = getItem(ITEM);
    expect(overHours(item)).toBe(true);
    const review = EFFECTS.submitReview(item, clean, '');
    expect(review).toMatchObject({ key: 'overTime', values: { stage: 'walkthrough', skipped_checks: ['breakit'] } });
    expect(review.note).toMatch(/Its 4 hours are spent, so it comes to you without break it\./);
    // The code review's own findings are always fixed.
    const found = { _: [], 'findings-file': findings('- **Finding 1.** `a.ts:1`: wrong.') };
    expect(EFFECTS.submitReview(item, found, '')).toMatchObject({ key: 'reviewFound', values: { stage: 'fix' } });
    expect(EFFECTS.submitBreakitReview(item, found, '')).toMatchObject({ key: 'overTime', values: { stage: 'walkthrough' } });
    const walked = EFFECTS.submitWalkthrough(item, { _: [] }, '');
    expect(walked).toMatchObject({ key: 'nextCheckForYou', values: { status: 'for-you', skipped_checks: ['design'] } }); // No credit.
    expect(walked.note).toBeUndefined();
    withLock(() => writeStatus({ credit_state: 'stepped-down' }));
    const skippedIt = writeItem(item, { skipped_checks: ['breakit', 'design'] });
    for (const move of [EFFECTS.submitWalkthrough(skippedIt, { _: [] }, ''), EFFECTS.submitTweaks(skippedIt, { _: [] }, '')]) {
      expect(move).toMatchObject({ key: 'nextCheckDesign', due: [{ purpose: 'screenshots' }], values: { status: 'waiting-batch', stage: 'design', skipped_checks: ['breakit'] } });
    }
    // One that has had it isn't sent for another after a tweak.
    expect(EFFECTS.submitTweaks(writeItem(getItem(ITEM), { skipped_checks: [] }), { _: [] }, '')).toMatchObject({ key: 'tweaks', values: { status: 'for-you' } });
  });
});
