// Scenarios 21 to 24 in every gate: they start no session, so nothing keeps them from running each time.
import { beforeEach, expect, it } from 'vitest';
import { getItem } from '../items.ts';
import { writePacket } from '../testing/review-world.ts';
import { makeWorld, writeItemNote } from '../testing/world.ts';
import { bothAtOnce, madeUpByTheSite, notOnTheList, outOfDate, s21, s22, s23, s24 } from './review.ts';
import type { ReviewPlace } from './review.ts';

let place: ReviewPlace;

beforeEach(() => {
  const w = makeWorld();
  const branch = 'claude/ky/beta-7.9';
  w.git(w.repo, 'branch', branch, 'master');
  writePacket(w.vault, writeItemNote(w, 'Beta 7.9', { status: 'for-you', stage: 'walkthrough', stage_state: 'done', branch, base: 'master', for_you_since: '2026-12-26T09:00:00' }, 'For you'));
  place = {
    root: w.root, item: getItem('Beta 7.9').name,
    change: (text) => {
      w.git(w.repo, 'checkout', '--quiet', branch);
      const commit = w.commit(w.repo, 'greeting.txt', `${text}\n`, text);
      w.git(w.repo, 'checkout', '--quiet', 'master');
      return commit;
    },
  };
});

it.each([[s21.title, outOfDate, 4], [s22.title, bothAtOnce, 3], [s23.title, notOnTheList, 4], [s24.title, madeUpByTheSite, 5]] as const)('%s', async (_title, run, checks) => {
  const all = await run(place);
  expect(all).toHaveLength(checks);
  expect(all.filter((c) => !c.ok)).toEqual([]);
});
