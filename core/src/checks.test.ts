// The walkthrough's step checks (6b.4, 7.5), the usage-limit hook, and a few `wst check`s.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stepLine } from '../../packet/checks/summary.mts';
import type { StepChecks } from '../../packet/checks/summary.mts';
import { latestRun, runCheck, stepProblems, walkthroughLines } from './checks.ts';
import { resetTime, stopFailureHook } from './hooks.ts';
import { parseArgs } from './kernel.ts';
import { readStatus } from './items.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';

type Finding = StepChecks['live'][number];
const finding = (over: Partial<Finding>): Finding => ({ source: 'errors', kind: 'console-error', severity: 'error', detail: 'TypeError: x is undefined', ...over } as Finding);
const checks = (live: Finding[]): StepChecks => ({ captures: [], emails: [], slowPhone: [], live, unused: [] });

function run(steps: { id: string; checks: StepChecks }[]): Parameters<typeof stepProblems>[0] {
  for (const s of steps) s.checks.line = stepLine(s.checks);
  return { number: 1, folder: '', embed: 'media/x/run-1', data: { steps: steps.map((s) => ({ ...s, text: 'Do it.', expects: [] })) } };
}

describe("the walkthrough's step checks", () => {
  it('fail on an unexpected console or server error, and on an email problem', () => {
    const r = run([{ id: 'A1', checks: checks([finding({})]) }, { id: 'A2', checks: checks([finding({ source: 'email', kind: 'broken-link' })]) }]);
    const problems = stepProblems(r, '# note');
    expect(problems[0]).toMatch(/A1: an unexpected console or server error: console-error/);
    expect(problems[1]).toMatch(/A2: an unexpected email problem/);
  });

  it('pass an error the step listed as expected, and a warning', () => {
    const r = run([{ id: 'A1', checks: checks([finding({ expected: true } as Partial<Finding>), finding({ severity: 'warning' })]) }]);
    expect(stepProblems(r, '# note')).toEqual([]);
  });

  it('fail on a layout or accessibility error with no explanation, and pass it once the note explains it', () => {
    const r = run([{ id: 'A3', checks: checks([finding({ source: 'layout', kind: 'overflow', selector: '.card' }), finding({ source: 'axe', kind: 'color-contrast' })]) }]);
    expect(stepProblems(r, '# note\n\n## What I did and why\nNothing.\n')).toHaveLength(2);
    const explained = '# note\n\n## What I did and why\n- A3: the overflow is the date picker opening past the edge, as Material draws it; the color-contrast is the disabled button.\n';
    expect(stepProblems(r, explained)).toEqual([]);
  });

  it("fail a step whose Checks line isn't the kit's own", () => {
    const r = run([{ id: 'A1', checks: checks([]) }]);
    r.data.steps![0].checks!.line = 'Checks: all fine, honestly';
    expect(stepProblems(r, '')[0]).toMatch(/isn't the kit's own/);
  });
});

describe('the Walkthrough section', () => {
  it('is laid out from the run', () => {
    const lines = walkthroughLines({
      number: 2, folder: '', embed: 'media/Beta 1/run-2',
      data: { started: '2026-12-11T17:05:00', expectCount: 1, failed: 0, recording: 'walkthrough.mp4', steps: [{ id: 'A1', text: 'Open <the page>', part: 'A', shots: ['01.png'], expects: [{ text: 'The page opens', ok: true }] }], parts: [{ label: 'A', title: 'Sign in' }] },
    });
    expect(lines).toContain('![[media/Beta 1/run-2/walkthrough.mp4]]');
    expect(lines).toContain('### Part A: Sign in');
    expect(lines).toContain('**A1.** Open \\<the page>');
    expect(lines).toContain('- Expect: The page opens');
    expect(lines[0]).toMatch(/^\*Run 2, 12\/11\/2026 \d+:05 [AP]M: 1 steps, 1 Expects\.\*$/);
  });
});

describe('wst check', () => {
  it('run: the latest finished run, its files, its Expects', async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough' });
    const dir = path.join(w.vault, 'media', 'Beta 1', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), failed: 1, steps: [] }));
    expect(latestRun('Beta 1')?.number).toBe(1);
    const a = (...x: string[]): ReturnType<typeof parseArgs> => parseArgs(['--item', 'Beta 1', ...x]);
    expect((await runCheck('run', a('--files'))).lines.join(' ')).toMatch(/no walkthrough\.mp4/);
    expect((await runCheck('run', a('--all-held'))).lines.join(' ')).toMatch(/1 Expects didn't hold/);
    await expect(runCheck('sparkle', a())).rejects.toThrow(/No check called sparkle/);
    await expect(runCheck('review-answer', a('--kind', 'frames'))).rejects.toThrow(/No answer file/);
  });

  it('answered: every finding has exactly one answer, and the findings themselves are unchanged', async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'fix' });
    const file = path.join(w.vault, 'Queued', 'Beta 1.md');
    const findings = '## Review findings\n- **Finding 1.** `a.cpp:3`: x\n  - **Fixed** in `abc1234`: y. Test: T.\n- **Finding 2.** `b.cpp:9`: z\n';
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/## Review findings[\s\S]*?(?=## CI)/, findings + '\n'));
    const r = await runCheck('answered', parseArgs(['--item', 'Beta 1', '--section', 'Review findings']));
    expect(r.ok).toBe(false);
    expect(r.lines.join(' ')).toMatch(/Finding 2\.\*\* `b\.cpp:9`.*has 0 answers/);
  });
});

describe('the usage limit', () => {
  it('reads the reset time from the message, the next such time', () => {
    const at = new Date(2026, 11, 11, 14, 0);
    expect(resetTime('Usage limit reached; resets 3pm', at)).toEqual(new Date(2026, 11, 11, 15, 0));
    expect(resetTime('limit, reset at 1:30 PM', at)).toEqual(new Date(2026, 11, 12, 13, 30));
    expect(resetTime('no time here', at)).toBeNull();
  });

  it("records it in Status.md, or an hour on when the message has no time", () => {
    makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    try {
      stopFailureHook(JSON.stringify({ error: 'rate_limit', message: 'resets 4pm' }));
      expect(readStatus().usage_limit_until).toBe('2026-12-11T16:00:00');
      stopFailureHook(JSON.stringify({ error: 'rate_limit', message: 'try later' }));
      expect(readStatus().usage_limit_until).toBe('2026-12-11T15:00:00');
      stopFailureHook(JSON.stringify({ error: 'server_error', message: 'resets 9pm' }));
      expect(readStatus().usage_limit_until).toBe('2026-12-11T15:00:00');
    } finally {
      delete process.env.WST_NOW;
    }
  });
});
