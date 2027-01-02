// The walkthrough's step checks (6b.4, 7.5), the usage-limit hook, and a few `wst check`s.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stepLine } from '../../packet/checks/summary.mts';
import type { StepChecks } from '../../packet/checks/summary.mts';
import { expectText, isChangedStep, latestRun, runCheck, stepProblems, walkthroughLines } from './checks.ts';
import { parseDoneWhen } from './criteria.ts';
import { resetTime, stopFailureHook } from './hooks.ts';
import { parseArgs } from './kernel.ts';
import { getItem, openTweaks, readStatus } from './items.ts';
import { recordFinding } from './tasks.ts';
import { makeWorld, writeItemNote, writeOwner } from './testing/world.ts';
import { setSection, withLock } from './vault.ts';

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

describe('wst check opportunities', () => {
  it.each([['Mason', 'Robin'], ['Robin', 'Mason']])("wants an entry for each line of the owner's own, by the name in owner.config: %s's and not %s's", async (name, other) => {
    const w = makeWorld();
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { name });
    const file = writeItemNote(w, 'Beta 1', { status: 'active', stage: 'tweaks', stage_state: 'running' }, 'Active');
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'What I did and why', ['- A choice.', `  - ${name}- not at checkout`, `  - ${other}- somebody else's line`]));
    const run = () => runCheck('opportunities', parseArgs(['--item', 'Beta 1']));
    const missing = await run();
    expect(missing.lines).toEqual([`No entry quotes "${name}- not at checkout".`]);
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Opportunities for improvement', [`- "${name}- not at checkout"`]));
    expect((await run()).lines.join()).toMatch(/1 lines quoted/);
  });
});

describe('wst check tweaks-answered', () => {
  it('wants every line ticked, done or not, as the kernel takes an unticked one for an open tweak (12/31, Helpdesk 7a)', async () => {
    const w = makeWorld();
    const file = writeItemNote(w, 'Beta 1', { status: 'active', stage: 'tweaks', stage_state: 'running' }, 'Active');
    const check = (lines: string[]): ReturnType<typeof runCheck> => {
      fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), "Anything you'd like different?", lines));
      return runCheck('tweaks-answered', parseArgs(['--item', 'Beta 1']));
    };
    const done = ['- [x] Make it red.', '  - Done in `abc1234`: it is.'];
    const left = await check([...done, '- [ ] Search twice.', '  - Not done: it wants its own work item.']);
    expect(left.ok).toBe(false);
    expect(left.lines.join(' ')).toMatch(/Still unticked: tick it, done or not.*Search twice/);
    expect((await check([...done, '- [x] Search twice.'])).lines.join(' ')).toMatch(/Ticked, with no "Done in" or "Not done:" under it: - \[x\] Search twice/);
    // What it lets through, the kernel doesn't send back to the stage.
    expect(await check([...done, '- [x] Search twice.', '  - Not done: it wants its own work item.', '- [ ] '])).toMatchObject({ ok: true, lines: ['2 tweaks answered.'] });
    expect(openTweaks(getItem('Beta 1'))).toEqual([]);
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
    expect(lines.join('\n')).not.toMatch(/network/);
  });

  it("warns of a run whose pages lost requests to a change of the machine's network, naming the steps", () => {
    const warning = (networkChanged: string[]): string | undefined => walkthroughLines({ number: 2, folder: '', embed: 'media/Beta 1/run-2', data: { started: '2026-12-11T17:05:00', networkChanged } })
      .find((l) => /network/.test(l));
    expect(warning([])).toBeUndefined();
    expect(warning(['A3'])).toBe("> [!warning] The machine's network changed under the browser at A3, so the page lost requests: run it again.");
    expect(warning(['A3', 'B1'])).toMatch(/browser at A3 and B1, so/);
    expect(warning(['A3', 'B1', 'C2'])).toMatch(/browser at A3, B1 and C2, so/);
    expect(warning([''])).toMatch(/browser before the first step, so/);
    expect(warning(['', 'A1'])).toMatch(/browser before the first step and A1, so/);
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
    // A run in which the machine's network changed under a page isn't the item's run, though every Expect held.
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), failed: 0, steps: [], networkChanged: ['B2'] }));
    expect((await runCheck('run', a('--all-held'))).lines.join(' ')).toMatch(/network changed under the browser at B2, so the page lost requests in run-1: run it again/);
    expect((await runCheck('run', a('--files'))).lines.join(' ')).not.toMatch(/network/);
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), failed: 0, steps: [], networkChanged: [] }));
    expect((await runCheck('run', a('--all-held'))).lines.join(' ')).toMatch(/run-1 is in order/);
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), failed: 1, steps: [] }));
    await expect(runCheck('sparkle', a())).rejects.toThrow(/No check called sparkle/);
    await expect(runCheck('review-answer', a('--kind', 'frames'))).rejects.toThrow(/No answer file/);
  });

  it("run --all-held: an option's Expect that is the other option's counts once its Hand-over says why; no other item's does", async () => {
    const w = makeWorld();
    const expects = [{ text: 'The bar is pinned.', ok: false }, { text: 'The page opens.', ok: true }];
    const held = async (name: string, props: Record<string, unknown>, handOver: string[], steps: unknown[] = [{ id: 'A1', text: 'Open it.', expects }], failed = 1): Promise<string> => {
      const file = writeItemNote(w, name, { status: 'active', stage: 'walkthrough', ...props });
      fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Hand-over', handOver));
      const dir = path.join(w.vault, 'media', name, 'run-1');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), failed, steps }));
      return (await runCheck('run', parseArgs(['--item', name, '--all-held']))).lines.join(' ');
    };
    const option = { option_of: '[[Beta 1]]', option: 'B' };
    const line = '- **Not in this option:** A1: The bar is pinned. This option takes the bar away.';
    expect(await held('Beta 1 option B', option, [line])).toMatch(/run-1 is in order/);
    expect(await held('Beta 1 option C', option, [])).toMatch(/1 Expects didn't hold in run-1\./);
    // No reason, another step, or an item that is no option.
    expect(await held('Beta 1 option D', option, ['- **Not in this option:** A1: The bar is pinned.'])).toMatch(/1 Expects didn't hold/);
    expect(await held('Beta 1 option E', option, [line.replace('A1', 'A2')])).toMatch(/1 Expects didn't hold/);
    expect(await held('Beta 1', {}, [line])).toMatch(/1 Expects didn't hold/);
    // One line answers for one Expect of one step.
    const two = [{ id: 'A1', text: 'Open it.', expects }, { id: 'B1', text: 'Open it.', expects }];
    expect(await held('Beta 1 option F', option, [line], two, 2)).toMatch(/1 Expects didn't hold in run-1 \(1 more are named/);
  });

  it("run --newer: another phase's change to the shared plan doc doesn't count against the run; this phase's does", async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough' });
    const dir = path.join(w.vault, 'media', 'Beta 1', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    const started = Date.now();
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date(started).toISOString(), failed: 0, steps: [] }));
    const old = new Date(started - 60_000);
    fs.utimesSync(w.doc, old, old);
    const newer = async (): Promise<string> => {
      const r = await runCheck('run', parseArgs(['--item', 'Beta 1', '--newer']));
      return r.lines.join(' ');
    };
    const later = (): void => {
      const t = new Date(started + 60_000);
      fs.utimesSync(w.doc, t, t);
    };
    expect(await newer()).toMatch(/is in order/);
    // Another item's session ticks a box in its own phase, 7.10.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('## Phase 7.10 Another\n\nNothing.', '## Phase 7.10 Another\n\nNothing, as built.'));
    later();
    expect(await newer()).toMatch(/is in order/);
    // This phase changes after the run: the run no longer walked it.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('Change the greeting.', 'Change the greeting twice.'));
    later();
    expect(await newer()).toMatch(/started before Plan\.md was last changed/);
  });

  it("keep-phase: the phase as it stood when the walkthrough started is what a run is judged against, even if the doc changed before the first check", async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough' });
    const dir = path.join(w.vault, 'media', 'Beta 1', 'run-1');
    const kept = await runCheck('keep-phase', parseArgs(['--item', 'Beta 1', '--folder', dir]));
    expect(kept.ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'plan-phase.md'), 'utf8')).toMatch(/Change the greeting\./);
    const started = Date.now();
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date(started).toISOString(), failed: 0, steps: [] }));
    const newer = async (): Promise<string> => (await runCheck('run', parseArgs(['--item', 'Beta 1', '--newer']))).lines.join(' ');
    // Another item saves its own phase while the run walks, and the run's first check comes after that:
    // with the text kept at the start, the run still counts (it used to be kept at this first check).
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('## Phase 7.10 Another\n\nNothing.', '## Phase 7.10 Another\n\nNothing, as built.'));
    const t = new Date(started + 60_000);
    fs.utimesSync(w.doc, t, t);
    expect(await newer()).toMatch(/is in order/);
    // This phase changes: the run didn't walk the new text.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('Change the greeting.', 'Change the greeting twice.'));
    expect(await newer()).toMatch(/started before Plan\.md was last changed/);
    // Without --folder there's nowhere to keep it.
    expect((await runCheck('keep-phase', parseArgs(['--item', 'Beta 1']))).ok).toBe(false);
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

  it("hand-over: a fix stage can't close before its part is in the note (12/24: added late, it had break it's closer refused)", async () => {
    const w = makeWorld();
    const run = path.join(w.root, 'fix-2');
    fs.mkdirSync(run, { recursive: true });
    const file = writeItemNote(w, 'Beta 1', { status: 'active', stage: 'fix', run });
    const round1 = ['**Fix, 12/24/2026:**', '- **Changed:** the first round.'];
    const write = (lines: string[]): void => fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Hand-over', lines));
    const check = (): ReturnType<typeof runCheck> => runCheck('hand-over', parseArgs(['--item', 'Beta 1']));
    write(round1);
    expect((await check()).ok).toBe(false);
    fs.copyFileSync(file, path.join(run, 'start-note.md'));
    const r = await check();
    expect(r.ok).toBe(false);
    expect(r.lines.join(' ')).toMatch(/nothing new since this stage started/);
    // A heading alone is no hand-over.
    write([...round1, '', '**Fix, 12/24/2026:**']);
    expect((await check()).ok).toBe(false);
    write([...round1, '', '**Fix, 12/24/2026:**', '- **Changed:** the second round.']);
    expect((await check()).ok).toBe(true);
    for (const stage of ['fix', 'breakit-fix', 'design-fix']) {
      const prompt = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', `${stage}.md`), 'utf8');
      expect(parseDoneWhen(prompt).some((c) => c.kind === 'command' && c.text.includes('`wst check hand-over`')), stage).toBe(true);
    }
  });
});

describe('wst check findings-file', () => {
  it("a clean review may say under 'Nothing found.' how each finding's steps behave now, but never hide a finding there", async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit-review' });
    const file = path.join(w.root, 'findings.md');
    const check = async (text: string): Promise<{ ok: boolean; lines: string[] }> => {
      fs.writeFileSync(file, text);
      return runCheck('findings-file', parseArgs(['--item', 'Beta 1', '--file', file]));
    };
    expect((await check('Nothing found.\n')).ok).toBe(true);
    // 12/18: the judge twice couldn't tell a clean break-it review had walked B1's steps; the one line had no room to say.
    expect((await check('Nothing found.\n\nB1: Tab now reaches each booking name; the spec "real links" fails without 2dc00ef.\n')).ok).toBe(true);
    // 12/23: a code review stopped its item over an old bug in a file the diff doesn't touch: its judge refused it as a finding, and it had nowhere else to go.
    expect((await check('Nothing found.\n\nOutside this change: `b.ts:51`: an id above 32 bits is cut to another person\'s.\n')).ok).toBe(true);
    const hidden = await check('Nothing found.\n- **Finding 1.** `a.ts:1`: wrong.\n');
    expect(hidden.ok).toBe(false);
    expect(hidden.lines.join(' ')).toMatch(/one or the other/);
  });
});

describe('wst check breakit-file', () => {
  it('asks a small item for one persona, and a full one for all three (the failed tier save, 12/23)', async () => {
    const w = makeWorld();
    const file = path.join(w.root, 'breakit.md');
    const block = (n: number): string => `### Persona ${n}: Someone\n\n**Plan**\n1. Press it.\n\n**Result**\n1. held: it saved.\n`;
    const check = (text: string) => {
      fs.writeFileSync(file, text);
      return runCheck('breakit-file', parseArgs(['--item', 'Beta 1', '--file', file]));
    };
    fs.writeFileSync(path.join(w.root, 'surface.md'), 'page /');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit', size: 'small' });
    expect((await check(block(2))).ok).toBe(true);
    expect((await check('Nothing much.')).ok).toBe(false);
    expect((await check(`${block(2)}\n### Persona 3: Someone\n\n**Plan**\n1. Press it.\n`)).ok).toBe(false);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit', size: 'full' });
    expect((await check(block(2))).ok).toBe(false);
    expect((await check([2, 3, 6].map(block).join('\n'))).ok).toBe(true);
  });
});

describe('a bug a code review sees outside the diff', () => {
  const read = (...at: string[]): string => fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', ...at), 'utf8');

  it("has a line of its own in the review's prompt, its judge's criterion and the format, and the walkthrough passes it on", () => {
    const review = read('prompts', 'review.md');
    const steps = review.slice(review.indexOf('## Steps'), review.indexOf('## Rules'));
    expect(steps).toContain('Outside this change:');
    expect(review.split(/\r?\n/).find((l) => l.startsWith('- C4 '))).toContain('Outside this change:');
    expect(read('templates', 'sections', 'review-findings.md')).toContain('Outside this change:');
    expect(read('templates', 'sections', 'what-i-did-and-why.md')).toContain('Outside this change:');
  });
});

describe('wst check, after a break-it fix', () => {
  it('fix-replays: a fixed friction finding has no replay to run, so it needs none', async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit-fix' });
    const body = path.join(w.root, 'friction.md');
    fs.writeFileSync(body, 'The Add button gives no sign it worked.');
    const name = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--element', 'button:Add', '--title', 'Add says nothing', '--body-file', body])));
    const file = getItem('Beta 1').path;
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Break it', [`- [[${name}]]`, '  - **Fixed** in `abc1234`: Add now says what it added. Test: `list.test.ts`.']));
    // Run 0240's scenario 18 was refused here: "has no replay script", for a kind that never has one.
    const r = await runCheck('fix-replays', parseArgs(['--item', 'Beta 1']));
    expect(r.ok).toBe(true);
  });

  it("expects: an Expect in italics or bold is its words alone (12/26: the check read a stray star, and the doc's lines were rewritten)", async () => {
    for (const [line, words] of [
      ['- Expect: The page opens.', 'The page opens.'],
      ['1. Click **Pay**. Expect: **Pay** is off.  ', '**Pay** is off.'],
      ['    - *Expect:* 400, with "Range too large".', '400, with "Range too large".'],
      ['- **Expect:** **Pay** is on.', '**Pay** is on.'],
      ['- _Expect:_ the page opens.', 'the page opens.'],
      ['- *Expect*: the page opens.', 'the page opens.'],
      ['- *Expect: the page opens.*', 'the page opens.'],
      ['- **Expect: the page opens.**', 'the page opens.'],
      ['- *Expect: only **Pay***', 'only **Pay**'],
      ['- Expect: *Beginner* is listed, then *Advanced*', '*Beginner* is listed, then *Advanced*'],
      ['- **Expected:** nothing.', null],
      ['- An Expect for each thing to see.', null],
    ] as const) {
      expect(expectText(line), line).toBe(words);
    }
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough' });
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('Change the greeting.', 'Change the greeting.\n- *Expect:* the page opens.\n- _Expect:_ **Pay** is on.\n'));
    const dir = path.join(w.vault, 'media', 'Beta 1', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    const check = (...texts: string[]): ReturnType<typeof runCheck> => {
      const expects = texts.map((text) => ({ text, ok: true }));
      fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), steps: [{ id: 'A1', text: 'Open it', expects }] }));
      return runCheck('expects', parseArgs(['--item', 'Beta 1']));
    };
    const held = await check('the page opens.', '**Pay** is on.');
    expect(held.lines.join(' ')).toMatch(/2 Expects of the phase are in run-1, in order/);
    expect(held.ok).toBe(true);
    // An Expect the run leaves out is still missed, whatever its label looks like.
    const missed = await check('the page opens.');
    expect(missed.ok).toBe(false);
    expect(missed.lines.join(' ')).toContain('Expect "**Pay** is on." isn\'t in run-1');
  });

  it("expects --rehearsal: the rehearsal is compared with the plan before a full run, and never stands in for one (12/29: a lost full stop cost A14 a 40-minute run)", async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough' });
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('Change the greeting.', 'Change the greeting.\n- Expect: The page opens.\n- Expect: **Pay** is on.\n- Expect: It says "Paid".\n'));
    const dir = path.join(w.vault, 'media', 'Beta 1', 'rehearsal');
    const rehearse = (texts: string[], rehearsal = true): void => {
      fs.mkdirSync(dir, { recursive: true });
      const expects = texts.map((text) => ({ text, ok: true }));
      fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), rehearsal, steps: [{ id: 'A1', text: 'Open it', expects }] }));
    };
    const check = (...more: string[]): ReturnType<typeof runCheck> => runCheck('expects', parseArgs(['--item', 'Beta 1', ...more]));

    expect((await check('--rehearsal')).lines.join(' ')).toContain('No finished rehearsal.');
    // Every Expect that differs is named at once, and one between them that is right isn't.
    rehearse(['The page opens', '**Pay** is on.', 'It says "Paid"']);
    const differs = await check('--rehearsal');
    expect(differs.ok).toBe(false);
    expect(differs.lines.join(' ')).toContain('"The page opens."; "It says "Paid"."');
    expect(differs.lines.join(' ')).not.toContain('**Pay**');

    rehearse(['The page opens.', '**Pay** is on.', 'It says "Paid".']);
    expect((await check('--rehearsal')).ok).toBe(true);
    // Closing asks without the flag: a rehearsal, however right, is no run.
    const closing = await check();
    expect(closing.ok).toBe(false);
    expect(closing.lines.join(' ')).toContain('No finished walkthrough run.');
    // What a full run left in that folder is no rehearsal.
    rehearse(['The page opens.', '**Pay** is on.', 'It says "Paid".'], false);
    expect((await check('--rehearsal')).ok).toBe(false);
  });

  it.each([
    ['- **Expect:**', null],
    ['- *Expect:*  ', null],
    ['- **Expect**:', null],
    ['- Expect:', null],
  ])('expects: a label with nothing after it on its line is no Expect, whatever its marks: %s', (line, words) => {
    expect(expectText(line)).toBe(words);
  });

  it.each([
    ['1. *Click Pay. Expect: the page opens.*', 'the page opens.'],
    ['1. **Click Pay. Expect: only *Buy* is on.**', 'only *Buy* is on.'],
    ['- *Expect: the page opens*.', 'the page opens.'],
    ['- _Expect: the page opens_.', 'the page opens.'],
    ['- *Expect: **Pay** is on*.', '**Pay** is on.'],
    ['- ***Expect:** the page opens.*', 'the page opens.'],
    ['- **Expect:**the page opens.', 'the page opens.'],
    ['- *Expect: `a*b` is shown, and 2 \\* 3*', '`a*b` is shown, and 2 \\* 3'],
    ['- _Expect: snake_case is kept_', 'snake_case is kept'],
    ['- * Expect: 2 * 3 is 6 *', '2 * 3 is 6 *'],
  ])("expects: italics or bold opened before the Expect lose their closing marks wherever those are: %s", (line, words) => {
    expect(expectText(line)).toBe(words);
  });

  it.each([
    ['- _Expect:_the page opens.', 'the page opens.'],
    ['- __Expect:__the page opens.', 'the page opens.'],
    ['- **Expect:****Pay** is on.', '**Pay** is on.'],
    ['- _Expect:___Pay__ is on.', '__Pay__ is on.'],
    ['- **Expect:***Pay* is on.', '*Pay* is on.'],
    ['- *Expect:**Pay* is on.', '*Pay* is on.'],
    ['- _**Expect:**_the page opens.', 'the page opens.'],
    ['- **_Expect_:**the page opens.', 'the page opens.'],
    ['- ***Expect:**the page opens.*', 'the page opens.'],
    ['- *Expect:*the price is 5*3.', 'the price is 5*3.'],
    // Marks that open the words, not close the label: the Expect as a whole is in italics or bold.
    ['- *Expect:**Pay** is on.*', '**Pay** is on.'],
    ['- ***Expect:*Pay* is on.***', '*Pay* is on.'],
    ['- Expect:**Pay** is on.', '**Pay** is on.'],
  ])("expects: a label with no space after it loses its own marks and leaves the words theirs: %s", (line, words) => {
    expect(expectText(line)).toBe(words);
  });

  it.each([
    ['- Expect: the note shows **Expect:** in bold.', 'the note shows **Expect:** in bold.'],
    ['- *Expect:* the note shows **Expect:** in bold.', 'the note shows **Expect:** in bold.'],
    ['- Expect: the note shows *Expect: this*', 'the note shows *Expect: this*'],
  ])("expects: the line's first Expect decides: %s", (line, words) => {
    expect(expectText(line)).toBe(words);
  });

  it('an item made from a finding has no plan doc: its own Expects do, and a finding with no script needs no replay', async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 0', { status: 'active', stage: 'breakit' });
    const body = path.join(w.root, 'friction.md');
    fs.writeFileSync(body, 'The Add button gives no sign it worked.');
    const name = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--element', 'button:Add', '--title', 'Add says nothing', '--body-file', body])));
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough', doc: '', phase: '', finding: `[[${name}]]` });
    const dir = path.join(w.vault, 'media', 'Beta 1', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    const ran = (expects: unknown[]): void => fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), steps: [{ id: 'A1', text: 'Open it', expects }] }));
    // 12/16: the first item from a finding to get this far was blocked here, reading a file called none.
    const expects = (): ReturnType<typeof runCheck> => runCheck('expects', parseArgs(['--item', 'Beta 1', '--doc', 'none', '--phase', 'none']));
    ran([]);
    expect((await expects()).ok).toBe(false);
    ran([{ text: 'It says Added', ok: true }]);
    expect((await expects()).ok).toBe(true);
    expect((await runCheck('finding-fixed', parseArgs(['--item', 'Beta 1']))).ok).toBe(true);
  });

  it("an option of an item made from a finding has no plan doc either: its own Expects do", async () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 0', { status: 'active', stage: 'breakit' });
    const body = path.join(w.root, 'friction.md');
    fs.writeFileSync(body, 'Remove gives no second chance.');
    const name = withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', 'explore', '--page', '/', '--element', 'button:Remove', '--title', 'Remove at one press', '--body-file', body])));
    writeItemNote(w, 'Beta 1', { status: 'waiting-options', stage: 'build', doc: '', phase: '', finding: `[[${name}]]` });
    writeItemNote(w, 'Beta 1 option A', { status: 'active', stage: 'walkthrough', doc: '', phase: '', option_of: '[[Beta 1]]', option: 'A' });
    const dir = path.join(w.vault, 'media', 'Beta 1 option A', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), steps: [{ id: 'A1', text: 'Open it', expects: [{ text: 'Remove asks first', ok: true }] }] }));
    // 12/17: option A of a finding's item finished its walkthrough and was blocked here, reading a file called none.
    expect((await runCheck('expects', parseArgs(['--item', 'Beta 1 option A', '--doc', 'none', '--phase', 'none']))).ok).toBe(true);
  });

  it('a nightly Windows item has no plan doc and no finding: its own Expects do', async () => {
    const w = makeWorld();
    writeItemNote(w, 'Windows nightly toy 2026-12-20', { status: 'active', stage: 'walkthrough', doc: '', phase: '' });
    const dir = path.join(w.vault, 'media', 'Windows nightly toy 2026-12-20', 'run-1');
    fs.mkdirSync(dir, { recursive: true });
    const ran = (expects: unknown[]): void => fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({ started: new Date().toISOString(), steps: [{ id: 'A1', text: 'Open it', expects }] }));
    // 12/20: the knottyyoga nightly finished its walkthrough and was blocked here, reading a file called none.
    const expects = (): ReturnType<typeof runCheck> => runCheck('expects', parseArgs(['--item', 'Windows nightly toy 2026-12-20', '--doc', 'none', '--phase', 'none']));
    ran([]);
    expect((await expects()).ok).toBe(false);
    ran([{ text: 'The page opens', ok: true }]);
    expect((await expects()).ok).toBe(true);
    // 12/21: its merge was blocked the same way, by the completion-summary check.
    writeItemNote(w, 'Windows nightly toy 2026-12-20', { status: 'active', stage: 'merge', doc: '', phase: '' });
    const summary = await runCheck('summary', parseArgs(['--item', 'Windows nightly toy 2026-12-20', '--doc', 'none', '--phase', 'none']));
    expect(summary.ok).toBe(true);
    expect(summary.lines.join('\n')).toMatch(/No plan doc/);
  });

  it('packet --if-ui-changed: a changed test file changes nothing a person sees', async () => {
    const w = makeWorld();
    const slot = w.slot('a');
    const start = w.git(slot, 'rev-parse', 'HEAD');
    const run = path.join(w.root, 'run-fix');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'start.json'), JSON.stringify({ head: start }));
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'breakit-fix', slot: 'a', run });
    w.commit(slot, 'serve.test.ts', "it('serves', () => {});\n", 'A test');
    const quiet = await runCheck('packet', parseArgs(['--item', 'Beta 1', '--if-ui-changed']));
    expect(quiet).toMatchObject({ ok: true });
    expect(quiet.lines.join(' ')).toMatch(/No template, style or page script changed/);
    w.commit(slot, 'page.html', '<p>Hi</p>\n', 'A page');
    expect((await runCheck('packet', parseArgs(['--item', 'Beta 1', '--if-ui-changed']))).ok).toBe(false);
  });
});

describe('a changed step', () => {
  it('is one with a capture changed from its baseline, or with no baseline yet', () => {
    const step = (...b: string[]): { checks: { captures: { baseline: string }[] } } => ({ checks: { captures: b.map((baseline) => ({ baseline })) } });
    expect(isChangedStep(step('same', 'changed'))).toBe(true);
    expect(isChangedStep(step('new'))).toBe(true);
    expect(isChangedStep(step('same', 'same'))).toBe(false);
    expect(isChangedStep({})).toBe(false);
  });
});

describe('wst check own-commits', () => {
  it('refuses a branch with nothing on top of its base, and passes one with a commit', async () => {
    const w = makeWorld();
    const slot = w.slot('a');
    const base = w.git(slot, 'rev-parse', 'HEAD');
    w.git(slot, 'checkout', '--quiet', '-b', 'claude/b/beta-1');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', slot: 'a', branch: 'claude/b/beta-1', base: 'master', base_commit: base });
    const none = await runCheck('own-commits', parseArgs(['--item', 'Beta 1']));
    expect(none.ok).toBe(false);
    expect(none.lines.join(' ')).toMatch(/nothing to merge/);
    w.commit(slot, 'beta.txt', 'beta\n', 'Beta');
    expect((await runCheck('own-commits', parseArgs(['--item', 'Beta 1']))).ok).toBe(true);
  });
});

describe('wst check explored-head', () => {
  it("passes an explore slot still on the commit it started on after master moved on, and refuses one that moved", async () => {
    const w = makeWorld();
    const slot = w.slot('a');
    w.git(slot, 'checkout', '--quiet', '--detach', 'master');
    const start = w.git(slot, 'rev-parse', 'HEAD');
    const run = path.join(w.root, 'run-explore-1');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'start.json'), JSON.stringify({ head: start, main: start }));
    writeItemNote(w, 'Explore 1', { status: 'active', stage: 'explore', slot: 'a', run, kind: 'explore' });
    // Another item merged while the run went on.
    w.commit(w.repo, 'mason.txt', 'mine\n', 'Another merge');
    const moved = await runCheck('explored-head', parseArgs(['--item', 'Explore 1']));
    expect(moved.lines.join(' ')).toMatch(/started on/);
    expect(moved.ok).toBe(true);
    w.commit(slot, 'fix.txt', 'fixed\n', 'A fix explore may not make');
    expect((await runCheck('explored-head', parseArgs(['--item', 'Explore 1']))).ok).toBe(false);
  });
});

describe('wst check finding-replays', () => {
  it('counts only the replacement of a finding recorded again, finds a relative path in the run folder, and still refuses a script that is not there (Explore persona 3, 1/1/2027)', async () => {
    const w = makeWorld();
    const run = path.join(w.root, 'run-explore-1');
    fs.mkdirSync(path.join(run, 'replays'), { recursive: true });
    fs.writeFileSync(path.join(run, 'replays', 'there.mjs'), '// replay');
    writeItemNote(w, 'Explore 1', { status: 'active', stage: 'explore', run, kind: 'explore' });
    const call = (name: string, replay: string, ...more: string[]): string => JSON.stringify({ command: 'recordFinding', args: ['--kind', 'bug', '--replay', replay, ...more], code: 0, out: [name] });
    const check = (...lines: string[]): ReturnType<typeof runCheck> => {
      fs.writeFileSync(path.join(run, 'wst.jsonl'), lines.join('\n') + '\n');
      return runCheck('finding-replays', parseArgs(['--item', 'Explore 1']));
    };
    expect((await check(call('One', 'replays/there.mjs'))).ok).toBe(true);
    expect((await check(call('One', 'elsewhere/gone.mjs'), call('One 2', path.join(run, 'replays', 'there.mjs'), '--replaces', 'One'))).ok).toBe(true);
    const gone = await check(call('One', 'replays/there.mjs'), call('One 2', 'replays/gone.mjs', '--replaces', 'One'));
    expect(gone.ok).toBe(false);
    expect(gone.lines).toHaveLength(1);
    expect(gone.lines[0]).toMatch(/gone\.mjs/);
  });
});

describe('wst check merge-shape', () => {
  it("accepts the branch's earlier merge already in master (its push was held)", async () => {
    const w = makeWorld();
    const slot = w.slot('a');
    w.git(slot, 'checkout', '--quiet', '-b', 'claude/b/beta-1');
    const tip = w.commit(slot, 'beta.txt', 'beta\n', 'Beta');
    w.git(slot, 'checkout', '--quiet', '--detach', 'master');
    w.commit(w.repo, 'mason.txt', 'mine\n', "Mason's own");
    w.git(slot, 'checkout', '--quiet', '--detach', 'master');
    w.git(slot, 'merge', '--quiet', '--no-ff', '-m', 'Merge beta', 'claude/b/beta-1');
    const merge = w.git(slot, 'rev-parse', 'HEAD');
    // The earlier merge stage fast-forwarded Mason's master to it; the push was held. Now the stage runs again.
    w.git(w.repo, 'merge', '--quiet', '--ff-only', merge);
    const run = path.join(w.root, 'run-merge-2');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'start.json'), JSON.stringify({ head: merge, main: merge }));
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'merge', slot: 'a', run, branch: 'claude/b/beta-1' });
    const again = await runCheck('merge-shape', parseArgs(['--item', 'Beta 1']));
    expect(again.ok).toBe(true);
    expect(again.lines.join(' ')).toMatch(/earlier merge/);
    expect(tip).not.toBe(merge);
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

describe('wst check summary', () => {
  it("reads this item's summary at the end of the phase, not an earlier item's in the same phase", async () => {
    const w = makeWorld();
    const slot = w.slot('a');
    const head = w.git(slot, 'rev-parse', 'HEAD').slice(0, 7);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'merge', slot: 'a', branch: 'claude/b/beta-1' });
    const parts = ['- Built: it.', '- Choices made without asking: none.', '- Code review: clean.', '- Your tweaks: none.', '- Gates on the merged tree: none.'];
    const summary = (item: string, sha: string): string[] => [`**Completed 12/17/2026** (${item}, merged as \`${sha}\`; [the work item's note](obsidian://open?vault=Agent%20Work&file=x)):`, ...parts, ''];
    // 12/17: Phase 2 had VAMP 2 CSV exports hw's summary, then VAMP 2 CSV exports' own; the check read the first.
    const doc = fs.readFileSync(w.doc, 'utf8').replace('- C1 *(command)* `git status`\n', ['- C1 *(command)* `git status`', '', ...summary('Beta 1 hw', '1234567'), ...summary('Beta 1', head)].join('\n'));
    fs.writeFileSync(w.doc, doc);
    const r = await runCheck('summary', parseArgs(['--item', 'Beta 1']));
    expect(r.lines.join(' ')).toMatch(/in order/);
    expect(r.ok).toBe(true);
    // A gate a worker says it ran isn't asked for in it; one run here is.
    const merge = w.git(slot, 'rev-parse', 'HEAD');
    fs.mkdirSync(path.join(w.state, 'queue'), { recursive: true });
    fs.appendFileSync(path.join(w.state, 'queue', 'results.log'), ['2026-12-30 10:00', 'laptop', 'app-win', 0, 0, 'app-win: 9 passed (reported by laptop)', '', 'Beta 1', 'claude/b/beta-1', merge, '', 'laptop'].join('\t') + '\n');
    expect((await runCheck('summary', parseArgs(['--item', 'Beta 1']))).ok).toBe(true);
    w.gate('Beta 1', merge, 'app-win', true);
    expect((await runCheck('summary', parseArgs(['--item', 'Beta 1']))).lines.join(' ')).toMatch(/The gate line "app-win: 10 passed" isn't in it/);
  });
});
