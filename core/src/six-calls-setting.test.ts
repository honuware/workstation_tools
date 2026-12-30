// Workflow scenarios of the six calls (One orchestrator and many execution nodes, Phase 2): the setting changed
// back and on again while an item is on its way.
import { afterEach, describe, expect, it } from 'vitest';
import { openClaims } from './claims.ts';
import { budget, loadWorkflow } from './definitions.ts';
import { closed, tidy, wholeWay } from './testing/whole-item.ts';
import { holding } from './worker.ts';

afterEach(tidy);

describe('the setting', () => {
  it('is on the present way as this is merged', () => {
    expect(budget(loadWorkflow(), 'six_calls')).toBe(0);
  });

  it('goes back to the present way, and on again, while sessions run: the item goes on to completed', async () => {
    const told = await wholeWay({ build: ['2', '0'], review: ['0', '2'], merge: ['2', '0'], ci: ['0', '0'] });
    expect(told.after.ci).toMatchObject({ status: 'completed', attempts: 0, resumes: 0 });
    expect(closed().map((c) => [c.stage, c.state])).toEqual([['build', 'finished'], ['merge', 'finished']]);
    expect([openClaims(), holding()]).toEqual([[], []]);
  }, 180_000);
});
