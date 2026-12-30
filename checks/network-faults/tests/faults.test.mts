import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeFaults, judge } from '../faults.mts';
import type { Outcome } from '../faults.mts';

const base: Outcome = { scenario: 'database gone', action: 'booking', status: 500, seconds: 1, recovered: true, savedWhatItSaid: undefined, violations: [], retryClean: true };

test('a clean refusal that recovers is no problem', () => {
  assert.deepEqual(judge(base, 20), []);
  assert.deepEqual(judge({ ...base, status: 0, seconds: 5 }, 20), []);
});

test('each way of going wrong is named', () => {
  assert.match(judge({ ...base, recovered: false }, 20)[0], /did not answer \/api\/health/);
  assert.match(judge({ ...base, status: 0, seconds: 25 }, 20)[0], /hangs rather than failing/);
  assert.match(judge({ ...base, status: 200, savedWhatItSaid: false }, 20)[0], /answered 200 but the database holds nothing/);
  assert.match(judge({ ...base, status: 401 }, 20)[0], /answered 401 .* signed-in member/);
  assert.match(judge({ ...base, retryClean: false }, 20)[0], /after the fault answered a server error/);
  assert.match(judge({ ...base, violations: ['seats-within-capacity: 2 rows'] }, 20)[0], /data health: seats-within-capacity/);
});

test('the summary counts requests, faults and problems', () => {
  const outcomes = [base, { ...base, action: 'purchase' }, { ...base, scenario: 'slow database' }];
  assert.equal(describeFaults(outcomes, []), '3 requests under 2 faults, 0 problems');
  assert.equal(describeFaults(outcomes, ['a', 'b']), '3 requests under 2 faults, 2 problems: a (+1 more)');
});
