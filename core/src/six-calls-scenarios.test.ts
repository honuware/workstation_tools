// Workflow scenarios of the six calls (One orchestrator and many execution nodes, Phase 2): a whole item through
// them, against the same item the present way. Real sessions' processes, a stand-in claude, the queue's own gates, and a
// scratch remote (testing/whole-item.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { openClaims } from './claims.ts';
import { always, closed, STAGES, tidy, wholeWay } from './testing/whole-item.ts';
import { holding } from './worker.ts';

afterEach(tidy);

describe('a whole item', () => {
  it('goes from queued to merged and completed through the six calls, with the same gates and counts as the present way', async () => {
    const present = await wholeWay(always('0'));
    expect(closed()).toEqual([]);
    expect(present.after.ci).toMatchObject({ status: 'completed', attempts: 0 });

    const calls = await wholeWay(always('2'));
    expect(closed().map((c) => [c.number, c.stage, c.state, c.worker])).toEqual(STAGES.map((s, i) => [i + 1, s, 'finished', 'this-pc']));
    expect([openClaims(), holding()]).toEqual([[], []]);

    expect(calls.gates).toEqual(present.gates);
    expect(calls.gates).toMatchObject([{ gate: 'app-win', passed: true, commit: 0 }, { gate: 'app-linux', passed: true, commit: 0 }, { gate: 'app-win', passed: true, commit: 1 }, { gate: 'app-linux', passed: true, commit: 1 }]);
    expect(calls.after).toEqual(present.after);
    expect(calls.verdicts).toEqual(present.verdicts);
    expect(calls.pushed).toEqual(present.pushed);
    expect(calls.pushed).toEqual([`Merge claude/ky/greeting-1`, 'Say hi', 'start']);
  }, 280_000);
});
