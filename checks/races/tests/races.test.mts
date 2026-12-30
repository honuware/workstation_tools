import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atOnce, describeRaces, tally } from '../races.mts';
import type { RaceResult } from '../races.mts';

test('answers are counted by status, in order', () => {
  assert.equal(tally([400, 200, 400, 400]), '200 x1, 400 x3');
  assert.equal(tally([]), '');
});

test('atOnce starts every job before any is allowed to finish, and keeps their order', async () => {
  const started: number[] = [];
  const finished: number[] = [];
  const jobs = [0, 1, 2, 3].map((index) => async () => {
    started.push(index);
    await new Promise((resolve) => setTimeout(resolve, 20 - index * 4));
    finished.push(index);
    return index * 10;
  });
  assert.deepEqual(await atOnce(jobs), [0, 10, 20, 30]);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.deepEqual(finished, [3, 2, 1, 0]);
});

test('the summary names the races lost', () => {
  const result = (name: string, problems: string[]): RaceResult => ({ name, answers: '', problems, violations: [], seconds: 1 });
  assert.equal(describeRaces([result('last spot', ['2 hold the seat']), result('pay twice', [])]), '2 races (last spot, pay twice), 1 lost: last spot');
  assert.equal(describeRaces([result('a', [])]), '1 races (a), 0 lost');
});

// A booking double with the planted fault: no capacity check. The last-spot race loses against it
// and the data-health query (the same SQL as the repo note's seats-within-capacity) reports it.
// Against the version that checks, the race holds. This is the unit-level C3; the real one is run
// against a server built from a scratch branch with the check removed.
test('a booking path with no capacity check loses the last-spot race and the seats query reports it; with the check it holds', async () => {
  const run = async (checks: boolean) => {
    const capacity = 1;
    const seats: string[] = [];
    const book = async (who: string) => {
      const free = capacity - seats.length;
      await new Promise((resolve) => setTimeout(resolve, 5)); // the gap between the read and the write
      if (checks && !(capacity - seats.length > 0 && free > 0)) return 400;
      seats.push(who);
      return 200;
    };
    const statuses = await atOnce(['a', 'b', 'c', 'd'].map((who) => () => book(who)));
    const violation = seats.length > capacity ? [`seats-within-capacity: ${seats.length} > ${capacity}`] : [];
    return { statuses, violation };
  };
  const planted = await run(false);
  assert.equal(planted.violation.length, 1);
  assert.equal(tally(planted.statuses), '200 x4');
  const guarded = await run(true);
  assert.equal(guarded.violation.length, 0);
});
