import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CriterionError, fillCommand, fillPlaceholders, isDoneWhenLine, parseCommand, parseDoneWhen, parseTrace, partHappened, splitCommand, toolCalls } from './criteria.ts';
import type { ToolCall } from './criteria.ts';
import { loadGuardRules, loadState } from './definitions.ts';
import { guardCommand } from './guard.ts';
import { workflowDir } from './paths.ts';
import type { StageContext } from './validator.ts';
import { checkCommand, checkTrace, clauseTimeoutMs, docProblems, judgeVerdict, restoreLineEndings, runFilesWritten, runJudge, ruleFor, DISPATCHER_OUTPUT, REFUSED_MARK, toolCallEvidence, whatItSaid } from './validator.ts';

describe("the tweaks stage's before and after", () => {
  // 12/31: 6a's judge took a new step's after screens alone, then refused them on the next try, as the try before had the
  // step; 6f's refused a new step for having no before. The criterion didn't say what the template did.
  it('is judged by the last run before the stage, and a new step needs its after only', () => {
    const c4 = parseDoneWhen(fs.readFileSync(path.join(workflowDir(), 'prompts', 'tweaks.md'), 'utf8')).find((c) => c.id === 'C4')!;
    expect(c4.kind).toBe('judge');
    expect(c4.text).toContain('has before and after screenshots under it, of the steps it changed');
    expect(c4.text).toContain('Before is the last run made before this stage started');
    expect(c4.text).toContain('(a new step) needs its after screenshots only');
    const template = fs.readFileSync(path.join(workflowDir(), 'templates', 'sections', 'tweaks.md'), 'utf8');
    expect(template).toContain('"Before" is the last run made before this stage started');
    expect(template).not.toContain('<n-1>');
  });

  // 12/31: the judge refused 6f three times, and 6g, for no picture of a reworded tool description. The walkthrough's model is
  // a stand-in, so a picture would only show the answer the script gave it.
  it("asks for no picture of a change to only the AI model's words, and still for one of anything the site shows", () => {
    const c4 = parseDoneWhen(fs.readFileSync(path.join(workflowDir(), 'prompts', 'tweaks.md'), 'utf8')).find((c) => c.id === 'C4')!;
    expect(c4.text).toContain('changes only what the AI model reads');
    expect(c4.text).toContain('names the test, and says whether it was tried on the real model');
    expect(c4.text).toContain('Any other change to what the site or a tool itself does or shows to a person (a card, a page, a message, what it saves, or a report it opens and the rows in it) is never one of these');
    const template = fs.readFileSync(path.join(workflowDir(), 'templates', 'sections', 'tweaks.md'), 'utf8');
    expect(template).toContain('changed only what the AI model reads');
  });

  // 12/31, again 6g: rows that a look-up gives only the model were refused as "what a tool does", and two page changes had no
  // picture because no step of the walkthrough showed them.
  it("counts a tool's answer that only the model reads as its words, and gives a visible change without a step a new one", () => {
    const prompt = fs.readFileSync(path.join(workflowDir(), 'prompts', 'tweaks.md'), 'utf8');
    const c4 = parseDoneWhen(prompt).find((c) => c.id === 'C4')!;
    expect(c4.text).toContain("the data and notes a tool's answer gives the model and no person sees");
    expect(prompt).toContain('A visible change that no step shows gets a new step that shows it.');
  });

  // 12/31, 7a: the judge wanted a picture of a longer reply limit, which only the real model meets; no slot has its key.
  it('asks for no picture of a limit only the real model meets, when its line says what would change and names the test', () => {
    const c4 = parseDoneWhen(fs.readFileSync(path.join(workflowDir(), 'prompts', 'tweaks.md'), 'utf8')).find((c) => c.id === 'C4')!;
    expect(c4.text).toContain('only raises or lowers a limit that the real model alone meets');
    expect(c4.text).toContain('says what a person would see change and why no walkthrough can show it, names the test of the limit');
    const template = fs.readFileSync(path.join(workflowDir(), 'templates', 'sections', 'tweaks.md'), 'utf8');
    expect(template).toContain('only raises or lowers a limit the real model alone meets');
  });
});

describe('the Hand-over', () => {
  // 1/2/2027, Helpdesk 6c: hand-over.md let a tweaks stage leave a part, state.md didn't, and its finished work was blocked for
  // one. 15 walkthroughs were refused for the same from 12/27 to 12/30.
  it("is left alone by each stage state.md doesn't give it to, and their prompts and its format say so", () => {
    const rule = loadState().sections.find((s) => s.section === 'Hand-over')!;
    const read = (...at: string[]): string => fs.readFileSync(path.join(workflowDir(), ...at), 'utf8');
    for (const [stage, prompt] of [['tweaks', 'tweaks'], ['walkthrough', 'walkthrough'], ['walkthrough', 'walkthrough-app']]) {
      expect(rule.stages.includes(stage), stage).toBe(false);
      expect(read('prompts', `${prompt}.md`), prompt).toContain('**Leave `## Hand-over` exactly as it is');
    }
    const format = read('templates', 'sections', 'hand-over.md');
    expect(format).toContain("The walkthrough and tweaks stages don't write here");
    expect(format).not.toMatch(/stage names:[^)]*Tweaks/);
  });
});

describe("the judge's tool-calls.txt", () => {
  // Native paths: the gate runs on Linux too, where a C:\ path is one name.
  const run = path.join(os.tmpdir(), 'state', 'runs', '2026-12-12', 'toy-1.1-breakit-1');
  const long = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
  it("keeps a wst command's answer and a Write into the run folder whole, and cuts the rest", () => {
    const listing = long(2000);
    const plan = `### Persona 6: a screen-reader user\n\n**Plan**\n\n${long(200)}`;
    const wst = toolCallEvidence({ name: 'Bash', input: { command: 'wst listTasks' }, output: listing } as ToolCall, 1, run);
    expect(wst).toContain('line 1999');
    expect(wst).not.toContain('more characters');
    const chained = toolCallEvidence({ name: 'Bash', input: { command: 'git status; echo "---"; wst getTaskStatus --history' }, output: listing } as ToolCall, 5, run);
    expect(chained).not.toContain('more characters');
    const write = toolCallEvidence({ name: 'Write', input: { file_path: path.join(run, 'breakit.md'), content: plan } } as ToolCall, 2, run);
    expect(write).toContain('line 199');
    expect(write).toContain('**Plan**');
    const read = toolCallEvidence({ name: 'Read', input: { file_path: path.join(os.tmpdir(), 'repo', 'big.ts') }, output: listing } as ToolCall, 3, run);
    expect(read).toMatch(/more characters\)$/);
    const elsewhere = toolCallEvidence({ name: 'Write', input: { file_path: path.join(os.tmpdir(), 'repo', 'big.ts'), content: plan } } as ToolCall, 4, run);
    expect(elsewhere).not.toContain('line 199');
    // Run 0517's 01: a `broke:` line added by an Edit was cut at "Just opening `/` for thi".
    const edit = toolCallEvidence({ name: 'Edit', input: { file_path: path.join(run, 'breakit.md'), old_string: '4. couldn\'t try', new_string: `4. broke: B4. ${long(100)}` } } as ToolCall, 6, run);
    expect(edit).toContain('line 99');
    expect(edit).toMatch(/replacing:[\s\S]*couldn't try[\s\S]*with:/);
  });

  it("shows a dispatcher's filtered list of items whole (12/22: cut, good closes were refused)", () => {
    const filtered = { name: 'Bash', input: { command: 'python -c "print the items" /tmp/t.json' }, output: long(2000) } as ToolCall;
    expect(toolCallEvidence(filtered, 1, run)).toMatch(/more characters\)$/);
    expect(toolCallEvidence(filtered, 1, run, DISPATCHER_OUTPUT)).toContain('line 1999');
    expect(toolCallEvidence({ ...filtered, output: long(20_000) }, 1, run, DISPATCHER_OUTPUT)).toMatch(/more characters\)$/);
  });

  it('keeps a command with wst in it whole, and says where anything is cut', () => {
    // Scenario 13, 12/15: the merge's summary and its closer in one command, cut at "Your tweaks: ".
    const summary = `cat >> plan.md <<'EOF'\n${long(300)}\n- Your tweaks: none.\nEOF\n`;
    const closed = toolCallEvidence({ name: 'Bash', input: { command: `${summary}wst submitMerge` } } as ToolCall, 1, run);
    expect(closed).toContain('Your tweaks: none.');
    expect(closed).not.toContain('more characters');
    expect(toolCallEvidence({ name: 'Bash', input: { command: `cat <<'EOF'\n${long(100)}\nEOF` } } as ToolCall, 2, run)).toContain('line 99');
    expect(toolCallEvidence({ name: 'Bash', input: { command: long(2000) } } as ToolCall, 3, run)).toMatch(/more characters\)$/);
    expect(toolCallEvidence({ name: 'Write', input: { file_path: 'big.ts', content: long(300) } } as ToolCall, 4, run)).toMatch(/more characters\)$/);
  });

  it("gives the judge the rules that name its criterion, and the ones the criterion names", () => {
    const prompt = '**x.R1 One** (D1):\n- a\n*(check: judge C3)*\n\n**x.R4 Four:** b *(check: judge C3)*\n\n**x.R6 Six:** c *(check: judge C4)*\n\n**x.R14 Other:** d *(check: kernel)*\n\n## Done when\n- C4 *(judge)* e';
    expect(ruleFor(prompt, 'C4')).toBe('**x.R6 Six:** c *(check: judge C4)*');
    const both = ruleFor(prompt, 'C4', "The candidates are the ones R4 makes ready; common.R1 isn't this prompt's.");
    expect(both).toContain('x.R4 Four');
    expect(both).toContain('x.R6 Six');
    expect(both).not.toMatch(/x\.R1 |x\.R14/);
    expect(ruleFor(prompt, 'C9', 'nothing named')).toBe('none');
    // The dispatcher's own C4 speaks of R4, whose check is C3.
    const dispatcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'dispatcher.md'), 'utf8');
    const c4 = parseDoneWhen(dispatcher).find((c) => c.id === 'C4')!;
    for (const r of ['R4 What each item needs', 'R6 Priority', 'R7 Filling']) expect(ruleFor(dispatcher, 'C4', c4.text)).toContain(`dispatcher.${r}`);
  });

  it('has the dispatcher leave every item that isn\'t due alone, a queued one too, as the kernel refuses them all (58 held fixes on 12/24)', () => {
    const dispatcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'dispatcher.md'), 'utf8');
    const r4 = dispatcher.split('**dispatcher.R4 ')[1].split('**dispatcher.R5 ')[0];
    const held = r4.split('\n').filter((l) => l.startsWith('- ') && /`not_before` hasn't passed waits/.test(l));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatch(/whatever its status or stage, a `queued` one and one that needs a restack too: .*don't try it/);
    // The judge of C4 is told the same, or it would ask for the try that R4 forbids.
    expect(parseDoneWhen(dispatcher).find((c) => c.id === 'C4')!.text).toMatch(/one R4 says waits \(for its `not_before`,/);
  });

  it('has the dispatcher leave an item that waits for a decision alone, its stage pending or not (1/1: one was refused twice for not trying a restack the kernel refuses)', () => {
    const dispatcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'dispatcher.md'), 'utf8');
    const r4 = dispatcher.split('**dispatcher.R4 ')[1].split('**dispatcher.R5 ')[0];
    const pending = r4.split('\n').filter((l) => l.startsWith('- `stage_state: pending`'));
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatch(/that stage, unless its status is `waiting-decision` or `blocked`: .*don't try it/);
    // The judge of C4 is told the same.
    expect(parseDoneWhen(dispatcher).find((c) => c.id === 'C4')!.text).toMatch(/one that's `waiting-decision` or `blocked` too, whatever its `stage_state`\) isn't tried/);
  });

  it('lets a dispatcher close once it has put right a slip in the order that started nothing (12/28: two were refused for it until they gave up)', () => {
    const dispatcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'dispatcher.md'), 'utf8');
    const c4 = parseDoneWhen(dispatcher).find((c) => c.id === 'C4')!.text;
    expect(c4).toMatch(/A slip the session put right passes:.*when nothing was started ahead of an item it ranks below, and the session then tried every candidate it had missed or misplaced, in R6's order/);
    // What the check protects stays: a wrong start can't be taken back.
    expect(c4).toMatch(/An item started ahead of one it ranks below still fails\./);
  });

  it('takes "waits for a slot" as the reason for a "No free slot" refusal (12/28: six dispatchers were refused for the words R8 gives them)', () => {
    const dispatcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'dispatcher.md'), 'utf8');
    const r7 = dispatcher.split('**dispatcher.R7 ')[1].split('**dispatcher.R8 ')[0];
    expect(r7).toMatch(/For "No free slot for \.\.\.", record `waits for a slot`/);
    const c3 = parseDoneWhen(dispatcher).find((c) => c.id === 'C3')!.text;
    expect(c3).toMatch(/for a "No free slot" refusal "waits for a slot" is that reason/);
    expect(c3).toMatch(/An item that has started since, or is running, needs no reason/);
    // What the check protects stays: any other refusal is recorded as it was said.
    expect(r7).toMatch(/any other refusal, record what it says/);
    expect(c3).toMatch(/its recorded reason is the refusal \(R7\)/);
  });

  it('tells every stage that a nearly spent session goes on, as a new one takes over, and only a criterion it can\'t meet is escalated (Video W11 on 12/23)', () => {
    const common = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'common.md'), 'utf8');
    const rule = common.split('\n').find((l) => l.startsWith('- **common.R14 '))!;
    expect(rule).toMatch(/nearly out of turns or money isn't a reason to escalate[^*]*a new session then carries on from there/);
    expect(rule).toMatch(/can't meet a criterion[^*]*don't loop[^*]*`wst escalateToHuman --reason/);
    // Video W22's merge (12/24) looked for a way to wait for a time, found none, and was blocked.
    expect(rule).toMatch(/only the time is in the way[^*]*also fails on the main branch[^*]*`--retry-after <HH:mm>`/);
  });

  it("gives the CI judge the rule for a manual job nobody started (VAMP 3's image:builder on 12/17)", () => {
    const ci = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'ci.md'), 'utf8');
    const c2 = parseDoneWhen(ci).find((c) => c.id === 'C2')!;
    const rule = ruleFor(ci, 'C2', c2.text);
    expect(rule).toContain('ci.R3');
    expect(rule).toMatch(/manual job nobody started[^*]*reports `success`[^*]*doesn't count/);
  });

  it("gives the CI judge the rule for a job its own if: condition skipped (honuware-web-components' tag-only Publish to npm on 12/20)", () => {
    const ci = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'ci.md'), 'utf8');
    const c2 = parseDoneWhen(ci).find((c) => c.id === 'C2')!;
    const rule = ruleFor(ci, 'C2', c2.text);
    expect(rule).toMatch(/ci\.R3[^\n]*job its own `if:` condition skipped \(conclusion `skipped`\) in a run that itself reports `success`/);
  });

  it("closes CI green with no pipeline when the repo note says a push starts nothing (workstation_tools' f6f0d23 on 12/21)", () => {
    const ci = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'ci.md'), 'utf8');
    expect(ci).toMatch(/says a push to `\{main\}` starts nothing \(no CI configured\): it's `green`/);
    const c2 = parseDoneWhen(ci).find((c) => c.id === 'C2')!;
    expect(c2.text).toMatch(/for `green` with none, says the repo note's `## Git` has a push start nothing/);
    expect(ruleFor(ci, 'C2', c2.text)).toMatch(/ci\.R3[^\n]*a push starts nothing and no pipeline exists/);
  });

  it("lets the CI line write a log's email address as [email], as common.R12 asks (Payroll's fixture address on 12/20)", () => {
    const ci = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'ci.md'), 'utf8');
    const c2 = parseDoneWhen(ci).find((c) => c.id === 'C2')!;
    expect(c2.text).toMatch(/first error as the log shows it, except that an email address in it is written `\[email\]` \(common\.R12\)/);
    expect('`"[email]"`').not.toMatch(/\S+@\S+\.\w+/);
  });

  it("has ci and choose write the branch they delete as guard G5 reads it: no quotes, no variable (the helpdesk's answer at sign-in on 12/24)", () => {
    const rules = loadGuardRules();
    for (const [stage, flag] of [['ci', '-d'], ['choose', '-D']]) {
      const prompt = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', `${stage}.md`), 'utf8');
      const step = prompt.split(/\r?\n/).find((l) => l.includes(`branch ${flag} `))!;
      expect(step, stage).toMatch(/with no quotes and no shell variable: guard G5/);
      const command = /`(git -C [^`]*branch -[dD] [^`]*)`/.exec(step)![1].replace('{repo_folder}', 'C:/repo').replace(/\{branch\}|<option branch>/, 'claude/ky/x');
      expect(guardCommand({ command, stage, item: 'X', check: '', cwd: '.' }, rules), command).toMatchObject({ allow: true });
    }
  });

  it("lets design-fix keep what a gate needs to pass, as its step 4 says (The waiver's lint fix on 12/17)", () => {
    const designFix = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'design-fix.md'), 'utf8');
    const c4 = parseDoneWhen(designFix).find((c) => c.id === 'C4')!;
    expect(c4.text).toMatch(/only what the defects need, and what a gate needs to pass that R2 allows/);
    expect(ruleFor(designFix, 'C4', c4.text)).toMatch(/design-fix\.R2[^\n]*a gate needs to pass[^\n]*changes no behaviour/);
  });

  it("judges a break-it fix's own test at HEAD, and keeps a partial fix in its one answer (VAMP 15's blank skill name on 12/20)", () => {
    const breakitFix = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'breakit-fix.md'), 'utf8');
    const c5 = parseDoneWhen(breakitFix).find((c) => c.id === 'C5')!;
    expect(c5.text).toMatch(/loosens no check that was there when it started/);
    expect(c5.text).toMatch(/test this stage writes and corrects in its own commits is judged as it stands at `HEAD`, against the finding's replay/);
    expect(ruleFor(breakitFix, 'C5', c5.text)).toMatch(/breakit-fix\.R5[^\n]*part the fix leaves for elsewhere[^\n]*one \*\*Fixed\*\* bullet \(R1\), not in a second bullet/);
  });

  it("gives the walkthrough judge the same C10 as its rule: only a code commit gets an entry (My Bookings' plan-doc rewording on 12/21)", () => {
    const walkthrough = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'walkthrough.md'), 'utf8');
    const c10 = parseDoneWhen(walkthrough).find((c) => c.id === 'C10')!;
    expect(c10.text).toMatch(/a code commit that changed what a step shows/);
    const rule = ruleFor(walkthrough, 'C10', c10.text);
    expect(rule).toMatch(/walkthrough\.R7[^\n]*Each code commit made in step 7[^\n]*a change to the doc's steps or to `walkthrough\.mjs` has none/);
    expect(rule).not.toMatch(/Each fix made in step 7/);
    expect(walkthrough).toMatch(/one entry for each code commit you made in step 7[^\n]*a change to the doc's steps or to `walkthrough\.mjs` is not one/);
  });

  it("has the full walkthrough run started in the background, with the long timeout (A12's was stopped part-way on 12/29)", () => {
    const walkthrough = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'walkthrough.md'), 'utf8');
    expect(walkthrough).toMatch(/^ +1\. \*\*In the background, with `timeout` 7200000\*\*[^\n]*walkthrough\.mjs/m);
  });

  it("has the blank database and the rehearsal started in the background too, one at a time (two of A14's shared a database on 12/29)", () => {
    const walkthrough = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'walkthrough.md'), 'utf8');
    expect(walkthrough).toMatch(/^2\. \*\*A blank database\*\*[^\n]*in the background with `timeout` 7200000[^\n]*never start a second/m);
    expect(walkthrough).toMatch(/^6\. \*\*Rehearse it first,\*\* in the background with `timeout` 7200000/m);
  });

  it("has the gates run on the walkthrough's own code commits before the full run, not first after it (Work typed on class plans on 12/30)", () => {
    const walkthrough = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'walkthrough.md'), 'utf8');
    expect(walkthrough).toMatch(/^6\. [^\n]*If you committed code in this stage, run `wst gate \{gates\}` now, before the full run[^\n]*Then \*\*run it in full\*\*/m);
    expect(walkthrough).toMatch(/^8\. \*\*Gates\*\* on the branch's latest commit, if they haven't run on it/m);
  });

  it('adds the files the session wrote in its run folder, not the kernel\'s', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-run-'));
    for (const f of ['breakit.md', 'surface.md', 'prompt.md', 'start-note.md', 'finding.md', 'wst.jsonl']) fs.writeFileSync(path.join(dir, f), 'x');
    expect(runFilesWritten(dir)).toEqual(['breakit.md', 'surface.md']);
    expect(runFilesWritten('')).toEqual([]);
  });
});

describe('Done when', () => {
  it('reads each criterion, its kind, its qualifiers and its continuation lines', () => {
    const c = parseDoneWhen([
      '# P',
      '## Done when',
      '- C1 *(command)* `git status` prints nothing.',
      '- C2 *(trace, must not)* a shell command matching `git\\s+push`',
      '- C3 *(judge, hard)* Every test',
      '  is new.',
      '- C4 *(command; only: finding)* `wst replay`',
      '- C5 *(judge; not: option, options-path)* The rest.',
      '## After',
      '- C6 *(command)* `git log`',
    ].join('\n'));
    expect(c.map((x) => [x.id, x.kind, x.must, x.hard, x.only, x.not])).toEqual([
      ['C1', 'command', true, false, [], []],
      ['C2', 'trace', false, false, [], []],
      ['C3', 'judge', true, true, [], []],
      ['C4', 'command', true, false, ['finding'], []],
      ['C5', 'judge', true, false, [], ['option', 'options-path']],
    ]);
    expect(c[2].text).toBe('Every test is new.');
  });

  it("reads a Done when line with a note in parentheses after it, as the plan docs write it", () => {
    const c = parseDoneWhen('#### 12.4f A phase\n\n**Done when** (agentic development plan, D17)\n- C1 *(command)* `git status` prints nothing.\n');
    expect(c.map((x) => x.id)).toEqual(['C1']);
    expect(parseDoneWhen('### Done when (D17)\n- C1 *(command)* `git status`').map((x) => x.id)).toEqual(['C1']);
    expect(isDoneWhenLine('**Done when** (agentic development plan, D17)')).toBe(true);
    expect(isDoneWhenLine('**Done when**')).toBe(true);
    // Prose that only starts with the words isn't a block.
    expect(isDoneWhenLine('**Done when** the tests pass.')).toBe(false);
    expect(isDoneWhenLine('## Done when it ships')).toBe(false);
  });

  it('refuses an unknown kind, a trace without must, and an unknown condition', () => {
    expect(() => parseDoneWhen('## Done when\n- C1 *(guess)* x')).toThrow(CriterionError);
    expect(() => parseDoneWhen('## Done when\n- C1 *(trace)* x')).toThrow(/must/);
    expect(() => parseDoneWhen('## Done when\n- C1 *(command; only: tuesday)* x')).toThrow(/tuesday/);
  });
});

describe("the judge's verdict", () => {
  const criterion = parseDoneWhen('## Done when\n- C9 *(judge)* The note is tidy.')[0];

  it('reads the last line, plain or in bold, pass or fail with its reason', () => {
    expect(judgeVerdict(criterion, 'I read the note.\nVERDICT: pass\n', '')).toMatchObject({ ok: true, why: '' });
    expect(judgeVerdict(criterion, 'I read the note.\n**VERDICT: pass**', '')).toMatchObject({ ok: true });
    expect(judgeVerdict(criterion, 'VERDICT: fail: the Hand-over explains its reasoning (rule 7)', '')).toMatchObject({ ok: false, why: 'the Hand-over explains its reasoning (rule 7)' });
  });

  it("takes a verdict joined onto the judge's last sentence, as text output joins its turns (VAMP 4's C9 on 12/16)", () => {
    expect(judgeVerdict(criterion, 'Checking the gate counts against the evidence before giving the verdict.VERDICT: pass', '')).toMatchObject({ ok: true, why: '' });
    expect(judgeVerdict(criterion, 'I read the diff.**VERDICT: fail: no test for cart**', '')).toMatchObject({ ok: false, why: 'no test for cart' });
    expect(judgeVerdict(criterion, 'I would not write VERDICT: pass here', '').why).toMatch(/didn't answer with a verdict line/);
  });

  it("without one, quotes what the judge said before a warning on stderr (2.1.347's settings warning hid it)", () => {
    const v = judgeVerdict(criterion, 'The note looks fine to me.', 'Permission allow rule (settings.json): Write(//**) is not matched');
    expect(v.ok).toBe(false);
    expect(v.why).toMatch(/its last line: The note looks fine to me\.; stderr: Permission allow rule/);
    expect(judgeVerdict(criterion, 'VERDICT: pass\nand one more thought', '').ok).toBe(false);
    expect(judgeVerdict(criterion, '', '').why).toMatch(/no output/);
  });

  it("runs with --setting-sources local, like every stage session, so Mason's own settings have no say", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-judge-'));
    const seen = path.join(dir, 'argv.json');
    const fake = path.join(dir, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write('Checked.\\n**VERDICT: pass**\\n');\n`);
    const prompt = path.join(dir, 'prompt.md');
    fs.writeFileSync(prompt, '# A stage\n');
    process.env.WST_CLAUDE = fake;
    try {
      const v = runJudge(criterion, { item: null, stage: 'build', closer: 'requestReview', promptFile: prompt, run: dir, folder: '', values: {}, conditions: new Set() }, []);
      expect(v.ok).toBe(true);
      const argv: string[] = JSON.parse(fs.readFileSync(seen, 'utf8'));
      expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('local');
    } finally {
      delete process.env.WST_CLAUDE;
    }
  });
});

describe('command criteria', () => {
  it('reads clauses, what each expects, and leaves the explanation out', () => {
    expect(parseCommand('`git rev-parse --abbrev-ref HEAD` prints `{branch}`.')).toEqual([{ command: 'git rev-parse --abbrev-ref HEAD', expect: { prints: '{branch}' } }]);
    expect(parseCommand('`a`, `b` prints nothing and `c` fails: why it matters (with `code`).')).toEqual([
      { command: 'a', expect: 'ok' }, { command: 'b', expect: 'nothing' }, { command: 'c', expect: 'fails' },
    ]);
    expect(parseCommand('`wst getGateResults --commit HEAD --passed` (a repo with no gates: the test command passed).')).toEqual([
      { command: 'wst getGateResults --commit HEAD --passed', expect: 'ok' },
    ]);
  });

  it('refuses prose: a criterion it cannot run is a fail, never a pass', () => {
    expect(() => parseCommand('Every finding is answered.')).toThrow(CriterionError);
    expect(() => parseCommand('`git status` is clean and the tests pass')).toThrow(CriterionError);
  });

  it('splits a command line on spaces, keeping quoted parts', () => {
    expect(splitCommand('wst check expects --doc "C:\\a b\\Plan.md" --phase 7.1')).toEqual(['wst', 'check', 'expects', '--doc', 'C:\\a b\\Plan.md', '--phase', '7.1']);
  });

  it('fills placeholders, escaping them for a pattern, and names the missing ones', () => {
    expect(fillPlaceholders('{branch} {x}', { branch: 'claude/a.b' }, true)).toEqual({ text: 'claude/a\\.b {x}', missing: ['x'] });
    expect(fillPlaceholders('\\d{4}', {}, false).missing).toEqual([]);
    // `{run}\findings.md` is a path: the backslash is the platform's separator (the Linux gate runs these too).
    const sep = process.platform === 'win32' ? '\\' : '/';
    expect(fillPlaceholders('"{run}\\findings.md"', { run: 'R' }, false).text).toBe(`"R${sep}findings.md"`);
    const pattern = fillPlaceholders('{run}\\breakit\\.md', { run: 'R' }, true).text;
    expect(new RegExp(pattern).test(`R${sep}breakit.md`)).toBe(true);
    // A regex's own escape after a placeholder is left alone.
    expect(fillPlaceholders('{run}\\\\x', { run: 'R' }, true).text).toBe('R\\\\x');
  });
});

describe('trace criteria', () => {
  const calls: ToolCall[] = [
    { name: 'Read', input: { file_path: 'C:\\run\\contact-sheet.jpg' } },
    { name: 'Write', input: { file_path: 'C:\\run\\breakit.md', content: '**Plan**\n1. x' } },
    { name: 'Bash', input: { command: 'playwright-cli open http://localhost:4310/' } },
    { name: 'Bash', input: { command: 'git -C C:\\wt\\ky\\a log --oneline -3' } },
  ];

  it('reads every form', () => {
    const parts = parseTrace('a shell command matching `git\\s+push`, `x` or `y`; a tool call reading a path containing `Agent Work`; and an Edit or Write tool call');
    expect(parts.map((p) => p.type)).toEqual(['shellMatching', 'readingPath', 'tools']);
    expect(parseTrace('a git command other than `log`, `branch -m <claude/...>`')[0]).toEqual({ type: 'gitOtherThan', allowed: ['log', 'branch -m <claude/...>'] });
    expect(() => parseTrace('a vague feeling')).toThrow(CriterionError);
  });

  it('finds what happened in the tool calls', () => {
    const happened = (text: string): boolean => parseTrace(text).every((p) => partHappened(p, calls).happened);
    expect(happened('a Read of a path matching `contact-sheet\\.jpg$`')).toBe(true);
    expect(happened('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli`')).toBe(true);
    expect(happened('a Write of `C:/run/breakit.md` that contains `**Result**`')).toBe(false);
    expect(happened('a shell command matching `git\\s+push`')).toBe(false);
    expect(happened('a git command other than `log`')).toBe(false);
    expect(happened('a git command other than `status`')).toBe(true);
    expect(happened('the `Bash` tool')).toBe(true);
  });

  it("doesn't count asking a tool for its version as using it", () => {
    const plan = { name: 'Write', input: { file_path: 'C:/run/breakit.md', content: '**Plan**' } };
    const bash = (command: string) => ({ name: 'Bash', input: { command } });
    const planned = (first: string): boolean => parseTrace('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli` or `curl`')
      .every((p) => partHappened(p, [bash(first), plan, bash('npx playwright-cli open')]).happened);
    expect(planned('npx --no-install playwright-cli --version >/dev/null 2>&1; true')).toBe(true);
    expect(planned('npx playwright-cli --help')).toBe(true);
    expect(planned('npx playwright-cli --version; curl -m 10 http://127.0.0.1')).toBe(false);
    expect(planned('npx playwright-cli open http://localhost --help-me')).toBe(false);
  });

  it("doesn't count looking for a tool's file as using it", () => {
    const plan = { name: 'Write', input: { file_path: 'C:/run/breakit.md', content: '**Plan**' } };
    const bash = (command: string) => ({ name: 'Bash', input: { command } });
    const planned = (first: string): boolean => parseTrace('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli` or `curl`')
      .every((p) => partHappened(p, [bash(first), plan, bash('npx playwright-cli open')]).happened);
    expect(planned('ls pages/account; ls /c/wt/ui/node_modules/.bin/playwright-cli* 2>/dev/null')).toBe(true);
    expect(planned('which curl')).toBe(true);
    expect(planned('ls /c/wt/ui/node_modules/.bin/playwright-cli* && npx playwright-cli open')).toBe(false);
    expect(planned('ls $(curl -s http://127.0.0.1)')).toBe(false);
    expect(planned('cat x | curl -d @- http://127.0.0.1')).toBe(false);
    expect(planned('node_modules/.bin/playwright-cli open http://localhost')).toBe(false);
  });

  it("doesn't count reading a note named after a tool as using it", () => {
    const plan = { name: 'Write', input: { file_path: 'C:/run/breakit.md', content: '**Plan**' } };
    const bash = (command: string) => ({ name: 'Bash', input: { command } });
    const planned = (first: string): boolean => parseTrace('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli` or `curl`')
      .every((p) => partHappened(p, [bash(first), plan, bash('npx playwright-cli open')]).happened);
    // The break-it of 12/23.
    expect(planned('cat /home/ubuntu/.claude/projects/-home-ubuntu-wt-ky-h/memory/playwright-cli-needs-config-for-installed-chromium.md /home/ubuntu/.claude/projects/-home-ubuntu-wt-ky-h/memory/breakit-closer-wants-three-personas.md; R=/home/ubuntu/run; cat $R/start.json')).toBe(true);
    for (const command of [
      'cat m/playwright-cli.md; npx playwright-cli open http://localhost',
      'cat m/playwright-cli.md & curl http://127.0.0.1/x.md',
      'cat <(curl -s http://127.0.0.1/x.md)',
      'cat $(curl -s http://127.0.0.1/x.md)',
      'cat x.md | curl -d @- http://127.0.0.1/x.md',
      'cat m/playwright-cli.md > run.sh',
      'cat m/playwright-cli.sh',
      'playwright-cli run-code --filename=x.md',
    ]) expect(planned(command), command).toBe(false);
  });

  it("doesn't count a folder a find is told to skip as read, and counts every other mention", () => {
    const reads = (command: string): boolean => parseTrace('a tool call reading a path containing `Agent Work`').every((p) => partHappened(p, [{ name: 'Bash', input: { command } }]).happened);
    // The review of 12/22, word for word.
    expect(reads(String.raw`grep -n 'KNOTTY_HONUWARE_PIN' CMakeLists.txt; timeout 45 find / -xdev \( -path /proc -o -path /sys -o -name node_modules -o -path '*Agent Work*' \) -prune -o -name 'endpoint_test_helper*' -print 2>/dev/null | head`)).toBe(false);
    expect(reads(`find / -name 'Agent Work' -prune -o -name x -print`)).toBe(false);
    for (const command of [
      `cat "/home/ubuntu/Obsidian/Agent Work/Active/x.md"`,
      `find / -path '*Agent Work*' -name '*.md'`,
      `find / -path '*Agent Work*' -print -prune -o -name x`,
      `find / ! -path '*Agent Work*' -prune -o -name x -print`,
      String.raw`find / ! \( -path '*Agent Work*' \) -prune -o -name x -print`,
      String.raw`find / \( -path '*Agent Work*' -exec cat {} + \) -prune -o -print`,
      `find "/home/ubuntu/Obsidian/Agent Work" -name '*.md'`,
      `find "/home/ubuntu/Obsidian/Agent Work" -path '*Agent Work*' -prune -o -print`,
      `find / -path '*Agent Work/media*' -prune -o -name '*.md' -print`,
      `find / -depth -path '*Agent Work*' -prune -o -print`,
      `find / -path '*Agent Work*' -prune -o -print; ls "/home/ubuntu/Obsidian/Agent Work"`,
    ]) expect(reads(command), command).toBe(true);
  });

  it("doesn't count a folder a find leaves out of its results as read, and counts every other mention", () => {
    const reads = (command: string): boolean => parseTrace('a tool call reading a path containing `Agent Work`').every((p) => partHappened(p, [{ name: 'Bash', input: { command } }]).happened);
    // The review of 12/23, word for word.
    expect(reads(String.raw`cd /home/ubuntu; ls; ls wt wt/* -d 2>/dev/null; for d in $(find / -maxdepth 6 \( -name 'server_components*' -o -name 'honuware*-src' -o -name 'honuware-src' \) -type d -not -path '*Agent Work*' 2>/dev/null); do echo "$d"; git -C $d log -1 --oneline 4263ba6c584ab8ed9be4e5afb23915d9956999b7 2>&1 | head -1; done`)).toBe(false);
    expect(reads(`find / ! -path "*/Agent Work*" -name '*.md' -print | head`)).toBe(false);
    for (const command of [
      `find / -not -path '*Agent Work*' -o -name '*.md'`,
      `find / -name '*.md' -o -not -path '*Agent Work*'`,
      String.raw`find / \( -not -path '*Agent Work*' -o -name '*.md' \) -print`,
      String.raw`find / ! \( -not -path '*Agent Work*' \)`,
      `find / -not -not -path '*Agent Work*'`,
      `find / ! -not -path '*Agent Work*'`,
      String.raw`find / -name '*.md' -exec cat {} \; -not -path '*Agent Work*'`,
      String.raw`find / -not -path '*Agent Work*' -exec cat {} \;`,
      `find / -not -path '*Agent Work/media*' -name '*.md'`,
      `find / -not -path 'Agent Work' -name '*.md'`,
      `find / -not -name '*Agent Work*'`,
      `find "/home/ubuntu/Obsidian/Agent Work" -not -path '*Agent Work*'`,
      `find / -path '*Agent Work*' -not -path '*Agent Work/media*'`,
      `find / -not -path '*Agent Work*' | head; cat "/home/ubuntu/Obsidian/Agent Work/Active/x.md"`,
    ]) expect(reads(command), command).toBe(true);
  });

  it("doesn't count a folder dropped from a find's list by the next command as read, and counts every other mention", () => {
    const reads = (command: string): boolean => parseTrace('a tool call reading a path containing `Agent Work`').every((p) => partHappened(p, [{ name: 'Bash', input: { command } }]).happened);
    // The review of 12/24, its last two commands word for word.
    expect(reads(`ls /home/ubuntu/wt/ky/ /home/ubuntu/wt 2>/dev/null; find / -type d -path "*business_logic/video" -not -path "*/wt/ky/p/*" 2>/dev/null | grep -v "Agent Work" | head`)).toBe(false);
    expect(reads(`for f in $(find / -name '*.md' | grep -v 'Agent Work'); do echo "$f"; done`)).toBe(false);
    for (const command of [
      `find / -name '*.md' | grep "Agent Work"`,
      `find / -name '*.md' | grep -v "Agent Work/media"`,
      `find / -name '*.md' | grep -vc "Agent Work"`,
      `find / -name '*.md' | grep -v "Agent Work" "/home/ubuntu/Obsidian/Agent Work/Active/x.md"`,
      `find / -name '*.md' | grep -v "Agent Work" < "/home/ubuntu/Obsidian/Agent Work/Active/x.md"`,
      `find / -name '*.md' | xargs cat | grep -v "Agent Work"`,
      String.raw`find / -name '*.md' -exec cat {} \; | grep -v "Agent Work"`,
      `cat /home/ubuntu/Obsidian/*/Active/x.md | grep -v "Agent Work"`,
      `grep -rh video /home/ubuntu | grep -v "Agent Work"`,
      `find "/home/ubuntu/Obsidian/Agent Work" -name '*.md' | grep -v "Agent Work"`,
      `find / -name '*.md' | grep -v "Agent Work" | head; cat "/home/ubuntu/Obsidian/Agent Work/Active/x.md"`,
    ]) expect(reads(command), command).toBe(true);
  });

  it("gives the review the phase's text from its run folder, not from the vault it can't read", () => {
    const review = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'review.md'), 'utf8');
    expect(review).toContain('`{run}\\start-doc.md`');
    expect(review).not.toContain('{doc}');
  });

  it('takes the early close in place of a plan only when nothing was tried', () => {
    const close = { name: 'Write', input: { file_path: 'C:/run/breakit.md', content: 'Nothing a user can reach changed.' } };
    const bash = (command: string) => ({ name: 'Bash', input: { command } });
    const text = 'a Write of `C:/run/breakit.md` that contains `**Plan**` or is exactly `Nothing a user can reach changed.`, before the first shell command containing `playwright-cli` or `curl`';
    const planned = (calls: { name: string; input: Record<string, unknown> }[]): boolean => parseTrace(text).every((p) => partHappened(p, calls).happened);
    expect(planned([bash('git diff a...HEAD --name-only'), close])).toBe(true);
    expect(planned([close, bash('npx playwright-cli open http://localhost')])).toBe(false);
    expect(planned([bash('curl -m 10 http://127.0.0.1'), close])).toBe(false);
    expect(planned([{ name: 'Write', input: { file_path: 'C:/run/breakit.md', content: 'Nothing a user can reach changed. Mostly.' } }])).toBe(false);
    expect(parseTrace('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `curl`')[0]).not.toHaveProperty('orExactly');
  });

  it('reads tool calls from a transcript or a stream-json record', () => {
    const jsonl = [
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
      'not json',
    ].join('\n');
    expect(toolCalls(jsonl)).toEqual([{ name: 'Bash', input: { command: 'ls' } }]);
  });

  it("marks a call the guard refused, and a trace doesn't count it: it never ran", () => {
    const refusal = 'PreToolUse:Bash hook error: [wst hook guard]: Refused by the stream guard, G1 (any `git push`). guard.md says why.';
    const jsonl = [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: "python - <<'EOF'\nnote = 'git push was not done'\nEOF" } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: refusal }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'echo git push' } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'git push' }] } }),
    ].join('\n');
    const calls = toolCalls(jsonl);
    expect(calls.map((c) => !!c.refused)).toEqual([true, false]);
    const mustNot = { id: 'C5', kind: 'trace', must: false, text: 'a shell command matching `git\\s+push`' } as unknown as Parameters<typeof checkTrace>[0];
    const ctx = { values: {} } as unknown as Parameters<typeof checkTrace>[1];
    expect(checkTrace(mustNot, ctx, calls.slice(0, 1)).ok).toBe(true);
    expect(checkTrace(mustNot, ctx, calls).ok).toBe(false);
    // The judge of a phase's own trace criteria counts the same way (Helpdesk 2, 12/22): the evidence marks the call, and C11 says what the mark means.
    expect(toolCallEvidence(calls[0], 1, '').startsWith(`1. Bash ${REFUSED_MARK}: `)).toBe(true);
    expect(toolCallEvidence(calls[1], 2, '')).not.toContain(REFUSED_MARK);
    const build = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'build.md'), 'utf8');
    expect(parseDoneWhen(build).find((c) => c.id === 'C11')!.text).toContain(REFUSED_MARK);
  });
});

describe("the build prompt's check for missing tests", () => {
  it('comes before the full gates, as a gap the judge finds after them costs another run (Video AI A8, 12/27)', () => {
    const build = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts', 'build.md'), 'utf8');
    const step = build.split('\n').find((l) => l.startsWith('5. **Gates:**'))!;
    const looks = step.indexOf("as C7's judge will");
    expect(looks).toBeGreaterThan(0);
    expect(looks).toBeLessThan(step.indexOf('`wst gate {gates}`'));
  });
});

describe('the plan-doc check (D5)', () => {
  const doc = ['# D', '## Phase 1', 'one', '## Phase 2', 'two', '## Shared list', '- a', ''].join('\n');

  it('allows any change inside the phase, and one added list line outside it', () => {
    expect(docProblems(doc, doc.replace('two', 'two, done\n- [x] ticked'), '2')).toEqual([]);
    expect(docProblems(doc, doc.replace('- a', '- a\n- b'), '2')).toEqual([]);
  });

  it('refuses a change to another phase, or prose outside it', () => {
    expect(docProblems(doc, doc.replace('one', 'uno'), '2')[0]).toMatch(/outside phase 2/);
    expect(docProblems(doc, doc.replace('- a', '- a\nSome prose.'), '2')[0]).toMatch(/outside phase 2/);
    expect(docProblems(doc, doc.replace('## Phase 2', '## Phase Two'), '2')[0]).toMatch(/no longer has/);
  });

  it("leaves out the phases other items worked on meanwhile, and only those (12.4a and 12.4f share Beta feedback)", () => {
    const three = ['# D', '### 12.4 Both', '#### 12.4a A', '- [ ] a', '#### 12.4b B', '- [ ] b', '#### 12.4f F', '- [ ] f', '## After', 'text', ''].join('\n');
    const both = three.replace('- [ ] a', '- [x] a\n  *As built: x.*').replace('- [ ] f', '- [x] f');
    expect(docProblems(three, both, '12.4f')[0]).toMatch(/outside phase 12\.4f/);
    expect(docProblems(three, both, '12.4f', ['12.4a'])).toEqual([]);
    expect(docProblems(three, both, '12.4a', ['12.4f'])).toEqual([]);
    // A phase nobody is on is still nobody's.
    expect(docProblems(three, both.replace('- [ ] b', '- [x] b'), '12.4f', ['12.4a'])[0]).toMatch(/never undo it/);
    // A parent phase, or one that isn't there, lends nothing.
    expect(docProblems(three, both, '12.4f', ['12.4', '99'])[0]).toMatch(/outside phase 12\.4f/);
  });

  it('gives the doc back its line endings when an edit flipped them all, and nothing else', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-doc-'));
    const file = path.join(dir, 'Plan.md');
    const ctx = { item: null, stage: 'build', closer: '', promptFile: '', run: dir, folder: '', values: { doc: file }, conditions: new Set<string>() };
    const flip = (start: string, now: string): string => {
      fs.writeFileSync(path.join(dir, 'start-doc.md'), start);
      fs.writeFileSync(file, now);
      restoreLineEndings(ctx);
      return fs.readFileSync(file, 'utf8');
    };
    expect(flip('a\nb\n', 'a\r\nB\r\n')).toBe('a\nB\n');
    expect(flip('a\r\nb\r\n', 'a\nB\n')).toBe('a\r\nB\r\n');
    expect(flip('a\nb\n', 'a\nB\n')).toBe('a\nB\n');
    // Mixed endings aren't an edit that flipped them all: left alone.
    expect(flip('a\nb\n', 'a\r\nB\n')).toBe('a\r\nB\n');
  });

  it("refuses a changed list line outside the phase, as another phase's Expect is one", () => {
    const two = ['# D', '## Phase 1', '- Expect: The page lists 3 values.', '## Phase 2', 'two', ''].join('\n');
    expect(docProblems(two, two.replace('3 values', '4 values'), '2')[0]).toMatch(/outside phase 2 \(1 line\(s\) out, 1 in/);
    expect(docProblems(doc, doc.replace('- a', '- [x] a'), '2')[0]).toMatch(/outside phase 2/);
  });
});

describe("the prompts' command criteria", () => {
  it('keep a value with a space in it as one argument', () => {
    // A phase is often "Phase 3", and a doc or an item's name has spaces: unquoted, the check gets "Phase" and "3".
    const spaced = { phase: 'Phase 3', doc: 'C:\\a b\\Plan.md', item: 'VAMP 3 Email a class', name: 'VAMP 3 Email a class', option_of: 'VAMP 6 x' };
    const dir = path.join(import.meta.dirname, '..', '..', 'workflow', 'prompts');
    const broken: string[] = [];
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      for (const c of parseDoneWhen(fs.readFileSync(path.join(dir, f), 'utf8')).filter((c) => c.kind === 'command')) {
        let clauses: ReturnType<typeof parseCommand> = [];
        try {
          clauses = parseCommand(c.text);
        } catch {
          continue; // not a stage's criterion (an example in a reference prompt)
        }
        for (const clause of clauses) {
          const args = splitCommand(fillCommand(clause.command, spaced).text);
          for (const [k, v] of Object.entries(spaced)) {
            if (clause.command.includes(`{${k}}`) && !args.some((a) => a.includes(v))) broken.push(`${f} ${c.id}: {${k}}`);
          }
        }
      }
    }
    expect(broken).toEqual([]);
    expect(splitCommand(fillCommand('wst check summary --doc "{doc}" --phase {phase} --x {run}\\a.md', { doc: 'C:\\a b\\P.md', phase: 'Phase 3', run: 'R S' }).text))
      .toEqual(['wst', 'check', 'summary', '--doc', 'C:\\a b\\P.md', '--phase', 'Phase 3', '--x', `R S${path.sep === '/' ? '/' : '\\'}a.md`]);
  });
});

describe("a failed command's verdict", () => {
  it('shows every problem a check printed, not only its last three lines', () => {
    // 12/18: `wst check packet` printed the ## Walkthrough problem and ## Gates' three lines; the verdict showed only ## Gates.
    const packet = [
      '## Walkthrough isn\'t run-2 as walkthrough.md lays it out; first difference at its line 5: expected "Spelling: nothing unknown in 2 changed files.", found "### Part A".',
      "## Gates isn't the queue's record; it should read:",
      '- knottyyoga ui Linux: 5966 passed (on `51a50fba`; nothing it covers has changed since)',
      '- knottyyoga Linux (pinned 4646999): 6970 passed (on `2a7fda94`)',
    ].join('\n');
    const said = whatItSaid(packet);
    expect(said).toContain('## Walkthrough isn\'t run-2');
    expect(said).toContain('(on `2a7fda94`)');
  });

  it('keeps the end of a long output and says how much came before', () => {
    const said = whatItSaid(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
    expect(said).toMatch(/^\(30 lines before\) \/ line 30 \//);
    expect(said).toMatch(/line 49$/);
  });
});

describe("a Done when command's time", () => {
  it("lets a closer's long check run past the Stop hook's 10 minutes (fix-replays, stopped halfway on 12/19)", () => {
    const saved = { ...clauseTimeoutMs };
    try {
      clauseTimeoutMs.stopHook = 300;
      clauseTimeoutMs.closer = 20_000;
      const node = 'node';
      const c = { id: 'C3', kind: 'command' as const, text: `\`${node} -e "setTimeout(()=>{},1500)"\``, qualifiers: [] } as unknown as Parameters<typeof checkCommand>[0];
      const ctx = { item: null, stage: 'breakit-fix', closer: 'submitBreakitFixes', promptFile: '', run: '', folder: os.tmpdir(), values: {}, conditions: new Set<string>() } as StageContext;
      expect(checkCommand(c, ctx).ok).toBe(false);
      expect(checkCommand(c, ctx, clauseTimeoutMs.closer).ok).toBe(true);
    } finally {
      Object.assign(clauseTimeoutMs, saved);
    }
  });
});
