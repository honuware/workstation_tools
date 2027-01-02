// The kernel's commands against a scratch world (7.3, 7.5): tasks, dispatch and claims, closers,
// attempts and budgets, findings (C6), the owner and section checks, and the Stop hook.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { putBack } from './checkup.ts';
import { closeClaim, openClaim } from './claims.ts';
import { close, EFFECTS, refuse } from './closers.ts';
import { getFinding, getItem, getRepo, list, listItems, num, openTweaks, prop, readStatus, slotPlace } from './items.ts';
import type { Item } from './items.ts';
import { parseArgs, Refusal, today, writeItem, writeNoteBody } from './kernel.ts';
import { stopHook } from './hooks.ts';
import { loadWorkflow } from './definitions.ts';
import { buildPrompt } from './sessions.ts';
import { checkTurn, clearPutBack, claim, dispatchAgent, escalateToHuman, freeSlotsFor, getGateResults, listTasksJson, machineStatus, makeSlot, nextTime, planStage, recordDecision, settleLineEndings, sessionEnded, waitsToBeBuiltOn } from './state.ts';
import { blockNotice, folderFor, tickFingerprint } from './tick.ts';
import { onlyReads, ownershipProblems, phasesBuiltMeanwhile, stageContext, stageMarkdown, validate } from './validator.ts';
import { createTask, madeTonight, nightOf, recordFinding, routeOf, withdrawFinding } from './tasks.ts';
import { recordDocEdit } from './doc-edits.ts';
import { libraryProperties, makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { getSection, linkTarget, readNote, setProperties, setSection, withLock, writeText } from './vault.ts';
import { localStamp, workflowDir } from './paths.ts';
import { advanceWaiting, applyTriageCalls, batchesDir, dueRequests, releaseHeld, replaySlot, spareSlot, surfaceOf, writeTriageAnswers } from './batch.ts';
import type { Answer, BatchRecord } from './batch.ts';

let w: World;
const args = (...a: string[]): ReturnType<typeof parseArgs> => parseArgs(a);
const item = (name: string): ReturnType<typeof getItem> => getItem(name);

beforeEach(() => {
  w = makeWorld();
});
afterEach(() => {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
});

function task(name: string, ...extra: string[]): string {
  return withLock(() => createTask(args('--name', name, '--repo', 'app', '--doc', w.doc, '--phase', '7.9', ...extra)));
}

/** Dispatches the item's build into slot a's worktree, on its branch, as the session would find it. */
function startBuild(name: string): { folder: string; run: string } {
  const folder = w.slot('a');
  dispatchAgent(args(name));
  const it = item(name);
  w.git(folder, 'checkout', '-b', prop(it, 'branch'), prop(it, 'base_commit'));
  process.env.WST_ITEM = name;
  process.env.WST_STAGE = 'build';
  return { folder, run: prop(it, 'run') };
}

describe('the build prompt', () => {
  it("runs for a repo with no migrations file (Name the show password button, blocked on 12/20 for {migrations})", () => {
    const note = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(note, fs.readFileSync(note, 'utf8').replace('migrations: migrations.txt', 'migrations:'));
    const name = task('Beta 1');
    startBuild(name);
    const prompt = buildPrompt(loadWorkflow().stages.get('build')!, item(name), prop(item(name), 'run'));
    expect(prompt).toMatch(/`none: the repo has no migrations`/);
  });
});

describe('listTasks --json', () => {
  it("shows the status of everything an item depends on, finished or indirect, so a rejected base can be seen (12/27)", () => {
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    for (const name of ['Base', 'Middle', 'Top']) task(name);
    set('Base', { status: 'rejected' });
    set('Middle', { status: 'completed', depends_on: ['[[Base]]'] });
    set('Top', { depends_on: ['[[Middle]]', '[[Gone]]'] });
    const listed = listTasksJson();
    expect(listed.map((t) => t.name)).toEqual(['Top']);
    expect(listed[0].dependency_status).toEqual({ Middle: 'completed', Base: 'rejected', Gone: "isn't a work item" });
  });
});

describe('createTask', () => {
  it('makes a queued note from the template, with its properties', () => {
    const name = task('Beta 1', '--hot-files', 'main.cpp,web_app.cpp', '--append-only', 'main.cpp', '--priority', '2');
    const it = item(name);
    expect(it.path).toBe(path.join(w.vault, 'Queued', 'Beta 1.md'));
    expect(it.props).toMatchObject({ status: 'queued', repo: '[[app]]', project: '[[Knotty]]', phase: '7.9', hot_files: ['main.cpp', 'web_app.cpp'], append_only: ['main.cpp'], priority: '2 High' });
    expect(it.text).toContain('# Beta 1');
    expect(it.text).toContain('## Sign-off');
  });

  it('refuses a phase without a heading, a name taken, and an append-only file not in hot files', () => {
    expect(() => task('Beta 2', '--phase', '7.99')).toThrow(/no heading for phase 7\.99/);
    task('Beta 2');
    expect(() => task('Beta 2')).toThrow(/already a work item/);
    expect(() => task('Beta 3', '--append-only', 'x.cpp')).toThrow(/isn't in --hot-files/);
  });

  it('takes a Done when line with a note after it, and still refuses a phase with none', () => {
    fs.appendFileSync(w.doc, [
      '', '#### 12.4f A refused signup gets a code', '', '**Touches:** repos: app · hot files: none · migration: none · depends on: nothing', '',
      '**Done when** (agentic development plan, D17)', '- C1 *(command)* `git status` prints nothing.', '',
      '#### 12.4g No Done when', '', '**Touches:** repos: app · hot files: none · migration: none · depends on: nothing', '',
      'Tests only.', '',
    ].join('\n'));
    expect(prop(item(task('Beta 12.4f', '--phase', '12.4f')), 'phase')).toBe('12.4f');
    expect(() => task('Beta 12.4g', '--phase', '12.4g')).toThrow(/has no \*\*Done when\*\* block/);
  });

  it('refuses a flag it does not take, rather than make an item without it', () => {
    expect(() => task('Beta 4', '--hot-file', 'main.cpp')).toThrow(/doesn't take --hot-file;/);
    expect(listItems().some((i) => i.name === 'Beta 4')).toBe(false);
  });

  it('writes the same note from a template with Windows line ends, as a fresh worktree has', () => {
    const dir = path.join(w.root, 'workflow');
    fs.cpSync(workflowDir(), dir, { recursive: true });
    const template = path.join(dir, 'templates', 'Work item.md');
    fs.writeFileSync(template, fs.readFileSync(template, 'utf8').replace(/\r?\n/g, '\r\n'));
    process.env.WST_WORKFLOW_DIR = dir;
    try {
      expect(item(task('Beta 5')).text).not.toContain('\r');
    } finally {
      delete process.env.WST_WORKFLOW_DIR;
    }
  });

  it("gives items their library half: the plan kept in Started, and each waits for it (12/23, honuware's email change)", () => {
    const plan = path.join(w.root, 'plan.md');
    fs.writeFileSync(plan, '# Limit it\n\n## Phase 1 — Limit it\n\nCount them.\n\n**Done when**\n- C1 *(judge)* It is limited.\n');
    const one = task('Beta 1');
    const two = task('Beta 2', '--depends-on', one);
    const make = (...a: string[]): string => withLock(() => createTask(args('--name', 'Beta hw', '--repo', 'app', '--plan-file', plan, ...a)));
    process.env.WST_ITEM = one;
    expect(() => make('--needed-by', two)).toThrow(/A stage can't split an item/);
    delete process.env.WST_ITEM;
    expect(() => make('--needed-by', 'Nobody')).toThrow(/isn't a work item/);
    expect(() => make('--needed-by', one, '--depends-on', two)).toThrow(/make a loop/);
    withLock(() => writeItem(item(one), { status: 'active', stage: 'review', stage_state: 'pending' }));
    expect(() => make('--needed-by', one)).toThrow(/only one not built yet can/);
    withLock(() => writeItem(item(one), { status: 'blocked', stage: 'build', stage_state: 'pending' }));
    const doc = path.join(w.vault, 'Started', 'Beta hw plan.md');
    expect(fs.existsSync(doc)).toBe(false);
    make('--needed-by', `${one},${two}`);
    expect(item('Beta hw').props).toMatchObject({ doc, phase: '1', status: 'queued' });
    expect(readNote(doc).props).toMatchObject({ fileClass: 'Filed issue', work_item: '[[Beta hw]]' });
    expect(fs.readFileSync(doc, 'utf8')).toContain('Count them.');
    expect(list(item(one), 'depends_on').map(linkTarget)).toEqual(['Beta hw']);
    expect(list(item(two), 'depends_on').map(linkTarget)).toEqual([one, 'Beta hw']);
  });

  it('takes an item whose own name has a comma, alone and in a list (12/23, "with 400, not 401")', () => {
    const plan = path.join(w.root, 'plan.md');
    fs.writeFileSync(plan, '# Answer it\n\n## Phase 1 — Answer it\n\n**Done when**\n- C1 *(judge)* It is answered.\n');
    const comma = task('Answer with 400, not 401');
    const plain = task('Beta 1');
    const half = (name: string, ...a: string[]): string => withLock(() => createTask(args('--name', name, '--repo', 'app', '--plan-file', plan, ...a)));
    half('Beta hw', '--needed-by', `${plain}, ${comma}`);
    for (const n of [plain, comma]) expect(list(item(n), 'depends_on').map(linkTarget)).toEqual(['Beta hw']);
    half('Beta next', '--depends-on', comma, '--depends-on', plain);
    expect(list(item('Beta next'), 'depends_on').map(linkTarget)).toEqual([comma, plain]);
    expect(() => half('Beta last', '--needed-by', `${comma}, Nobody`)).toThrow(/--needed-by Nobody isn't a work item/);
  });

  it('refuses a second library half for an item that already waits for one, unless it builds on the first (12/23, two for the same limits)', () => {
    const plan = path.join(w.root, 'plan.md');
    fs.writeFileSync(plan, '# Limit it\n\n## Phase 1 — Limit it\n\n**Done when**\n- C1 *(judge)* It is limited.\n');
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    const half = (name: string, ...a: string[]): string => withLock(() => createTask(args('--name', name, '--repo', 'app', '--plan-file', plan, '--needed-by', 'Beta 1', ...a)));
    task('Beta 1');
    set('Beta 1', { repo: '[[lib]]' });
    half('Beta hw');
    expect(() => half('Beta again hw')).toThrow(/Beta 1 already waits for Beta hw, in app: read it first/);
    expect(fs.existsSync(path.join(w.vault, 'Started', 'Beta again hw plan.md'))).toBe(false);
    expect(list(item('Beta 1'), 'depends_on').map(linkTarget)).toEqual(['Beta hw']);
    half('Beta more hw', '--depends-on', 'Beta hw');
    set('Beta hw', { status: 'completed' });
    set('Beta more hw', { status: 'completed' });
    half('Beta later hw');
    expect(list(item('Beta 1'), 'depends_on').map(linkTarget)).toEqual(['Beta hw', 'Beta more hw', 'Beta later hw']);
  });

  it("writes triage's --note under the plan line", () => {
    const name = task('Beta 5', '--note', 'its fix is a design choice: show options (D10) when building');
    expect(item(name).text).toMatch(/^\*\*Plan:\*\*.*\n\n\*\*Note from triage:\*\* its fix is a design choice: show options \(D10\) when building$/m);
  });
});

describe('Markdown Obsidian can show (common.R19)', () => {
  it('is escaped in whatever the kernel writes, and asked of what a stage wrote itself', () => {
    task('Beta 1');
    startBuild('Beta 1');
    const note = item('Beta 1').path;
    // The kernel's own writing: a reason with a raw tag (the pilot's first review note, 12/15).
    withLock(() => writeNoteBody(item('Beta 1'), (t) => setSection(t, 'Break it', ['- Decision: fix in the item, because POST /api/pay/<id>.'])));
    expect(fs.readFileSync(note, 'utf8')).toContain('/api/pay/\\<id>.');
    const problems = (): string[] => stageMarkdown(stageContext('Beta 1', 'build', 'requestReview'));
    expect(problems()).toEqual([]);
    // The stage's, written with its own tools.
    fs.writeFileSync(note, setSection(fs.readFileSync(note, 'utf8'), 'Hand-over', ['- **Built:** GET /api/x/<id>']));
    expect(problems()).toEqual([expect.stringMatching(/^the note, line \d+: a raw <id> is an HTML tag/)]);
    const v = validate(stageContext('Beta 1', 'build', 'requestReview'), { judges: false });
    expect(v.verdicts.find((x) => x.id === 'common.R19')).toMatchObject({ ok: false });
  });
});

/** Runs `use` with one of Workflow.md's 1-or-0 settings at 0, in a copy of the workflow folder. */
async function withSettingOff(name: string, use: () => void | Promise<void>): Promise<void> {
  const dir = path.join(w.root, 'workflow');
  fs.cpSync(workflowDir(), dir, { recursive: true });
  const file = path.join(dir, 'Workflow.md');
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain(`| \`${name}\` | 1 |`);
  fs.writeFileSync(file, text.replace(`| \`${name}\` | 1 |`, `| \`${name}\` | 0 |`));
  process.env.WST_WORKFLOW_DIR = dir;
  try {
    await use();
  } finally {
    delete process.env.WST_WORKFLOW_DIR;
  }
}

describe('dispatchAgent and claims', () => {
  it('claims a slot and the hot files, names the branch, and records the stage start', () => {
    task('Beta 1', '--hot-files', 'main.cpp');
    w.slot('a');
    const out = dispatchAgent(args('Beta 1'));
    const it = item('Beta 1');
    expect(out[0]).toMatch(/dispatched Beta 1: build in slot a/);
    expect(it.props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a', 'hot:app:main.cpp'], branch: 'claude/ky/beta-1', base: 'master' });
    expect(prop(it, 'base_commit')).toBe(w.git(w.repo, 'rev-parse', 'master'));
    for (const f of ['start-note.md', 'start-doc.md', 'start.json', 'wst.jsonl']) expect(fs.existsSync(path.join(prop(it, 'run'), f)), f).toBe(true);
    expect(() => dispatchAgent(args('Beta 1'))).toThrow(/already running/);
  });

  it("makes a slot's worktree the first time an item needs it, and again if its folder was deleted (12/16: hw b)", () => {
    task('Beta 1');
    expect(dispatchAgent(args('Beta 1', '--dry-run'))[0]).toMatch(/would dispatch/);
    const folder = slotPlace(getRepo('app'), 'a').folder;
    expect(fs.existsSync(folder)).toBe(false);
    dispatchAgent(args('Beta 1'));
    const tip = w.git(w.repo, 'rev-parse', 'master');
    expect(w.git(folder, 'rev-parse', 'HEAD')).toBe(tip);
    expect(w.git(folder, 'branch', '--show-current')).toBe('');
    expect(w.git(folder, 'status', '--porcelain')).toBe('');
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'stream.json'), 'utf8'))).toMatchObject({ slot: 'a', item: 'Beta 1' });
    fs.rmSync(folder, { recursive: true, force: true });
    makeSlot(getRepo('app'), folder);
    expect(w.git(folder, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it("lists a slot another repo's item holds as taken for every repo: the slots are the machine's", () => {
    const appNote = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'lib.md'), fs.readFileSync(appNote, 'utf8').replace('short_name: ky', 'short_name: kl').replace(/^# app$/m, '# lib'));
    task('A1');
    dispatchAgent(args('A1'));
    const m = machineStatus() as { slots: { repo: string; slot: string; holder: string }[]; free: string[] };
    expect(m.slots).toContainEqual({ repo: 'app', slot: 'a', holder: 'A1' });
    expect(m.slots).toContainEqual({ repo: 'lib', slot: 'a', holder: 'A1 (app)' });
    expect(m.free).toEqual(['app b', 'lib b']);
  });

  it('gives each item its own slot, refuses when none is free, and refuses a hot file another item holds', () => {
    for (const n of ['A1', 'A2', 'A3']) task(n);
    task('Hot 1', '--hot-files', 'main.cpp');
    task('Hot 2', '--hot-files', 'main.cpp');
    dispatchAgent(args('Hot 1'));
    expect(() => dispatchAgent(args('Hot 2'))).toThrow(/Hot 1 holds the hot file main\.cpp/);
    dispatchAgent(args('A1'));
    expect(prop(item('A1'), 'slot')).toBe('b');
    expect(() => dispatchAgent(args('A2'))).toThrow(/No free slot/);
    // Both slots full and the hot file held: the hot file is the reason, since it outlasts a slot coming free.
    expect(() => dispatchAgent(args('Hot 2'))).toThrow(/Hot 1 holds the hot file main\.cpp/);
  });

  it("counts only the started items that hold a slot or are about to want one (OQ-43, 12/21)", () => {
    for (const n of ['A1', 'A2', 'A3']) task(n);
    dispatchAgent(args('A1'));
    dispatchAgent(args('A2'));
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    // Out for a batch: its slot is free, and a new item may take it.
    set('A2', { status: 'waiting-batch', stage: 'design', stage_state: 'done', slot: '', holds: [], waiting_since: localStamp() });
    expect(dispatchAgent(args('A3', '--dry-run'))[0]).toMatch(/would dispatch A3/);
    // At a stage that needs no slot (a comparison), the same.
    set('A2', { status: 'active', stage: 'compare', stage_state: 'running' });
    expect(dispatchAgent(args('A3', '--dry-run'))[0]).toMatch(/would dispatch A3/);
    // Its next stage needs a slot and is pending: it's about to want one, so it counts.
    set('A2', { stage: 'review', stage_state: 'pending', branch: 'claude/ky/a2', base: 'master' });
    expect(() => dispatchAgent(args('A3'))).toThrow(/A3 waits its turn: A1 and A2 started first/);
  });

  it("doesn't count a started item that can't use a slot soon: not due for hours, or long behind a hot file (12/23, VAMP 20 and 17)", () => {
    for (const n of ['A1', 'A2', 'A3']) task(n);
    task('Hot 1', '--hot-files', 'main.cpp');
    dispatchAgent(args('A1'));
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    const inMinutes = (minutes: number): string => localStamp(new Date(Date.now() + minutes * 60_000));
    const turn = () => (): void => checkTurn(item('A3'), getRepo('app'), listItems());
    const refused = /A3 waits its turn: A2 and A1 started first/;
    set('A2', { status: 'active', stage: 'walkthrough', stage_state: 'pending', branch: 'claude/ky/a2', base: 'master', waiting_since: inMinutes(-5) });
    // Due in a few minutes, it's about to want its slot; due tomorrow, it isn't, and that's news to the tick.
    set('A2', { not_before: inMinutes(10) });
    expect(turn()).toThrow(refused);
    const before = tickFingerprint();
    set('A2', { not_before: inMinutes(17 * 60) });
    expect(turn()).not.toThrow();
    expect(tickFingerprint()).not.toBe(before);
    // Behind a hot file: counted for the first hour, then not, until the file is free.
    set('A2', { not_before: '', hot_files: ['main.cpp'] });
    set('Hot 1', { status: 'for-you', stage: 'design', stage_state: 'done', holds: ['hot:app:main.cpp'] });
    expect(turn()).toThrow(refused);
    set('A2', { waiting_since: inMinutes(-65) });
    expect(turn()).not.toThrow();
    set('Hot 1', { holds: [] });
    expect(turn()).toThrow(refused);
  });

  it("with the turn rule's count set to 0, keeps a slot for a started item that waits for a batch (the pilot, 12/15)", async () => {
    await withSettingOff('turn_counts_only_slot_users', () => keepsTheSlotForABatch());
  });

  function keepsTheSlotForABatch(): void {
    for (const n of ['A1', 'A2', 'A3', 'Now 1']) task(n);
    dispatchAgent(args('A1'));
    dispatchAgent(args('A2'));
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    const since = (minutes: number): string => localStamp(new Date(Date.now() - minutes * 60_000));
    set('A2', { status: 'waiting-batch', stage: 'design', stage_state: 'done', slot: '', holds: [], waiting_since: since(5) });
    expect(() => dispatchAgent(args('A3'))).toThrow(/A3 waits its turn: A1 and A2 started first/);
    // Over an hour, it isn't about to want the slot (12/16: five stuck at design kept fourteen from starting). That's
    // news to the tick, and the dispatcher recording why it waits doesn't start its hour again.
    const before = tickFingerprint();
    const overAnHourAgo = since(65); // Read once: worked out twice, the clock can tick over a second in between.
    set('A2', { waiting_since: overAnHourAgo });
    expect(tickFingerprint()).not.toBe(before);
    recordDecision(args('--item', 'A2', '--waiting', 'waits for batch msgbatch_1'));
    expect(prop(item('A2'), 'waiting_since')).toBe(overAnHourAgo);
    expect(dispatchAgent(args('A3', '--dry-run'))[0]).toMatch(/would dispatch A3/);
    set('A2', { waiting_since: since(5) });
    set('Now 1', { priority: '1 Urgent' });
    expect(dispatchAgent(args('Now 1', '--dry-run'))[0]).toMatch(/would dispatch Now 1/);
    // It passes the others, not the urgent ones already started: those finish first too (the VAMP items, 12/16).
    set('A1', { priority: '1 Urgent' });
    expect(dispatchAgent(args('Now 1', '--dry-run'))[0]).toMatch(/would dispatch Now 1/);
    set('A2', { priority: '1 Urgent' });
    expect(() => dispatchAgent(args('Now 1'))).toThrow(/Now 1 waits its turn: A1 and A2 started first/);
    set('A1', { priority: '' });
    set('A2', { priority: '' });
    // Waiting for Mason isn't waiting for a slot: the next item starts.
    set('A2', { status: 'for-you', stage: '', stage_state: '' });
    expect(dispatchAgent(args('A3', '--dry-run'))[0]).toMatch(/would dispatch A3/);
  }

  it("keeps the last free slot for an urgent item between two stages, from a started one too (12/16, VAMP 1)", () => {
    for (const n of ['Top', 'A1', 'A2']) task(n);
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    for (const n of ['Top', 'A1']) dispatchAgent(args(n));
    set('A2', { status: 'active', stage: 'walkthrough', stage_state: 'pending', branch: 'claude/ky/a2', base: 'master' });
    set('Top', { status: 'waiting-batch', stage: 'design', stage_state: 'done', slot: '', holds: [], waiting_since: localStamp() });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).not.toThrow();
    set('Top', { priority: '1 Urgent' });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).toThrow(/A2 waits its turn: the free slot is kept for Top/);
    // Its own slot is never taken from a started item, and the urgent one itself goes on.
    expect(() => checkTurn(item('A1'), getRepo('app'), listItems())).not.toThrow();
    expect(() => checkTurn(item('Top'), getRepo('app'), listItems())).not.toThrow();
    set('A1', { status: 'for-you', stage_state: 'done', slot: '', holds: [] });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).not.toThrow();
  });

  it('counts an item in For you with open tweaks: its tweaks stage wants a slot (12/31, Helpdesk useful 7a)', () => {
    for (const n of ['Top', 'A1', 'A2', 'New']) task(n);
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    const box = (from: string, to: string): void => withLock(() => writeText(item('Top').path, fs.readFileSync(item('Top').path, 'utf8').replace(from, to)));
    const turn = (name: string) => (): void => checkTurn(item(name), getRepo('app'), listItems());
    dispatchAgent(args('A1'));
    set('A2', { status: 'active', stage: 'walkthrough', stage_state: 'pending', branch: 'claude/ky/a2', base: 'master' });
    set('Top', { priority: '1 Urgent', status: 'for-you', stage: 'design', stage_state: 'done', slot: '', holds: [], branch: 'claude/ky/top', base: 'master' });
    // Nothing asked of it, it waits for the owner and wants no slot.
    withLock(() => writeText(item('Top').path, `${fs.readFileSync(item('Top').path, 'utf8').replace(/## Anything you'd like different\?[\s\S]*?(?=\n## |$)/, '')}\n## Anything you'd like different?\n- [x] Done already\n`));
    expect(turn('A2')).not.toThrow();
    box('- [x] Done already', '- [ ] Make it blue');
    expect(turn('A2')).toThrow(/A2 waits its turn: the free slot is kept for Top/);
    expect(turn('Top')).not.toThrow();
    // Not urgent, it keeps no slot from a started item, but a new one still waits for it.
    set('Top', { priority: '3 Normal' });
    expect(turn('A2')).not.toThrow();
    set('A2', { status: 'completed' });
    expect(turn('New')).toThrow(/New waits its turn: .*Top.* started first/);
    // Not due yet, or signed off with the line left for a follow-up, it wants none.
    set('Top', { not_before: localStamp(new Date(Date.now() + 3 * 60 * 60_000)) });
    expect(turn('New')).not.toThrow();
    set('Top', { not_before: '', signed_off: true });
    expect(turn('New')).not.toThrow();
  });

  it("doesn't count an item that waits for one not built yet (12/21: VAMP 12 and the Person merge fix waited for each other)", () => {
    for (const n of ['Top', 'Lib', 'A1', 'A2']) task(n);
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    // Top is started and urgent, between two stages, and waits for Lib, which is urgent and queued.
    set('Top', { priority: '1 Urgent', status: 'active', stage: 'fix', stage_state: 'pending', depends_on: ['[[Lib]]'], branch: 'claude/ky/top', base: 'master' });
    set('Lib', { priority: '1 Urgent' });
    set('A1', { priority: '1 Urgent', status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a'] });
    // Lib comes before the item that waits for it, and the slot isn't kept for an item that can't start for hours.
    expect(() => checkTurn(item('Lib'), getRepo('app'), listItems())).not.toThrow();
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).not.toThrow();
    // Lib building is still hours from Top being able to start: Top doesn't count yet.
    set('Lib', { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'], branch: 'claude/ky/lib' });
    set('A1', { status: 'for-you', stage: 'design', stage_state: 'done', slot: '', holds: [] });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).not.toThrow();
    // Once Lib is built, Top may start any minute, and its slot is kept again.
    set('A1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a'] });
    set('Lib', { stage: 'review', stage_state: 'running' });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).toThrow(/A2 waits its turn: the free slot is kept for Top/);
  });

  it("doesn't count an item in a slot this repo hasn't as one before it (12/20: the workstation_tools nightly waited a day)", () => {
    for (const n of ['A1', 'Elsewhere', 'A2']) task(n);
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    dispatchAgent(args('A1'));
    // Another repo's item, started in its slot c: app has only a and b, so it needs neither.
    set('Elsewhere', { repo: '[[other]]', status: 'active', stage: 'build', stage_state: 'running', slot: 'c', holds: ['slot:c'] });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).not.toThrow();
    // One whose next stage is pending may want either back, so it still counts.
    set('Elsewhere', { status: 'active', stage: 'review', stage_state: 'pending', slot: '', holds: [], branch: 'claude/ky/elsewhere', base: 'master' });
    expect(() => checkTurn(item('A2'), getRepo('app'), listItems())).toThrow(/A2 waits its turn: Elsewhere and A1 started first/);
  });

  it('takes the branch out of the slot an item had when it moves to another, unless work is uncommitted there (12/23)', () => {
    task('Moves 1');
    const { folder } = startBuild('Moves 1');
    w.commit(folder, 'built.txt', 'built\n', 'built');
    const it = item('Moves 1');
    // Its host couldn't be started: the item has no slot any more, and slot a still has its branch.
    withLock(() => writeText(it.path, setProperties(fs.readFileSync(it.path, 'utf8'), { stage: 'review', stage_state: 'pending', slot: '', holds: [] })));
    fs.writeFileSync(path.join(folder, 'built.txt'), 'not committed\n');
    expect(() => dispatchAgent(args('Moves 1', '--slot', 'b', '--no-start'))).toThrow(/claude\/ky\/moves-1 has uncommitted changes in the slot .*a, so it can't move to/);
    expect(w.git(folder, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('claude/ky/moves-1');
    w.git(folder, 'reset', '--quiet', '--hard');
    // The build's last check passed a small gap: the review gets it in its own run folder (12/23).
    fs.appendFileSync(path.join(prop(item('Moves 1'), 'run'), 'verdicts.jsonl'), `${JSON.stringify({ id: 'C7', kind: 'judge', ok: true, why: '', seen: 'no test of a tooltip' })}\n`);
    dispatchAgent(args('Moves 1', '--slot', 'b', '--no-start'));
    expect(fs.readFileSync(path.join(prop(item('Moves 1'), 'run'), 'seen-gaps.md'), 'utf8')).toBe('- no test of a tooltip');
    const b = path.join(path.dirname(folder), 'b');
    expect(w.git(b, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('claude/ky/moves-1');
    expect(fs.existsSync(path.join(b, 'built.txt'))).toBe(true);
    expect(w.git(folder, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('HEAD');
  });

  it('puts a fresh slot on the branch for a stage after the build, and refuses over uncommitted work', () => {
    task('Back 1');
    const { folder } = startBuild('Back 1');
    const it = item('Back 1');
    w.commit(folder, 'built.txt', 'built\n', 'built');
    // The item comes back to the review in a slot that isn't on its branch (an escalation answered, a restart).
    w.git(folder, 'checkout', '--quiet', '--detach', 'master');
    withLock(() => writeText(it.path, setProperties(fs.readFileSync(it.path, 'utf8'), { stage: 'review', stage_state: 'pending', slot: '', holds: [] })));
    fs.writeFileSync(path.join(folder, 'README.md'), 'not committed\n');
    w.git(folder, 'add', 'README.md');
    expect(() => dispatchAgent(args('Back 1', '--no-start'))).toThrow(/has uncommitted changes, so it can't be put on claude\/ky\/back-1/);
    w.git(folder, 'reset', '--quiet', '--hard');
    dispatchAgent(args('Back 1', '--no-start'));
    expect(w.git(folder, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('claude/ky/back-1');
    expect(fs.existsSync(path.join(folder, 'built.txt'))).toBe(true);
  });

  it("gives out as many slots as the repo's note says", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^slots: 2$/m, 'slots: 3'));
    for (const n of ['A1', 'A2', 'A3', 'A4']) task(n);
    for (const n of ['A1', 'A2', 'A3']) dispatchAgent(args(n));
    expect(prop(item('A3'), 'slot')).toBe('c');
    expect(() => dispatchAgent(args('A4'))).toThrow(/waits its turn|No free slot/);
  });

  it('gives a signed-off merge the slot after the others, so it never waits for one; a build never gets it (12/17)', () => {
    for (const n of ['A1', 'A2', 'A3', 'Signed']) task(n);
    for (const n of ['A1', 'A2']) dispatchAgent(args(n));
    expect(() => dispatchAgent(args('A3'))).toThrow(/waits its turn|No free slot/);
    w.git(w.repo, 'branch', 'claude/app/signed');
    const file = item('Signed').path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/app/signed', base: 'master' }));
    dispatchAgent(args('Signed'));
    expect(item('Signed').props).toMatchObject({ stage: 'merge', stage_state: 'running', slot: 'c' });
    expect(() => dispatchAgent(args('A3', '--slot', 'c'))).toThrow(/has slots a, b, not c/);
  });

  it("gives a signed-off merge the slot after the most any repo has, not another repo's own (12/20)", () => {
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'big.md'), note.replace(/^slots: 2$/m, 'slots: 3').replace(/^short_name: ky$/m, 'short_name: bg').replace(/^database_prefix: stream_ky$/m, 'database_prefix: stream_bg'));
    for (const n of ['A1', 'A2', 'Elsewhere', 'Signed']) task(n);
    for (const n of ['A1', 'A2']) dispatchAgent(args(n));
    const set = (name: string, values: Parameters<typeof setProperties>[1]): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), values)));
    // The bigger repo's item in its own slot c, which app hasn't.
    set('Elsewhere', { repo: '[[big]]', status: 'active', stage: 'build', stage_state: 'running', slot: 'c', holds: ['slot:c'] });
    w.git(w.repo, 'branch', 'claude/app/signed');
    set('Signed', { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/app/signed', base: 'master' });
    dispatchAgent(args('Signed'));
    expect(item('Signed').props).toMatchObject({ stage: 'merge', stage_state: 'running', slot: 'd' });
  });

  it("doesn't take line endings git would change for uncommitted work, and leaves a real change alone", () => {
    const folder = w.repo;
    const status = (): string => w.git(folder, 'status', '--porcelain', '--untracked-files=no').trim();
    w.commit(folder, 'run.cmd', 'one\r\ntwo\r\n', 'Stored with CRLFs');
    w.commit(folder, '.gitattributes', '*.cmd text eol=crlf\n', 'Ask for LF in the repo');
    const touch = (): void => fs.utimesSync(path.join(folder, 'run.cmd'), new Date(), new Date(Date.now() - 60_000));
    touch();
    expect(status()).toContain('run.cmd');
    settleLineEndings(folder);
    expect(status()).toBe('');
    fs.writeFileSync(path.join(folder, 'run.cmd'), 'one\r\nthree\r\n');
    settleLineEndings(folder);
    expect(status()).toContain('run.cmd');
    expect(fs.readFileSync(path.join(folder, 'run.cmd'), 'utf8')).toBe('one\r\nthree\r\n');
  });

  it('lets two items that only add to the same hot file share it', () => {
    task('Add 1', '--hot-files', 'main.cpp', '--append-only', 'main.cpp');
    task('Add 2', '--hot-files', 'main.cpp', '--append-only', 'main.cpp');
    dispatchAgent(args('Add 1'));
    expect(() => dispatchAgent(args('Add 2'))).not.toThrow();
  });

  it('refuses everything while paused', () => {
    task('Beta 1');
    writeText(path.join(w.vault, 'Status.md'), setProperties(fs.readFileSync(path.join(w.vault, 'Status.md'), 'utf8'), { paused: true }));
    expect(() => dispatchAgent(args('Beta 1'))).toThrow(/Paused/);
  });

  it('claims a migration number above the main branch, once', () => {
    task('M1');
    task('M2');
    expect(() => claim(args('migration:app:0001', '--item', 'M1'))).toThrow(/isn't above 0001/);
    claim(args('migration:app:0002', '--item', 'M1'));
    expect(item('M1').props).toMatchObject({ holds: ['migration:app:0002'], migration: '0002' });
    expect(() => claim(args('migration:app:0002', '--item', 'M2'))).toThrow(/M1 holds migration:app:0002/);
    expect(() => claim(args('slot:a', '--item', 'M2'))).toThrow(/A stage claims only migration/);
  });

  it("refuses a stage acting on another item", () => {
    task('Mine');
    task('Theirs');
    process.env.WST_ITEM = 'Mine';
    expect(() => claim(args('migration:app:0002', '--item', 'Theirs'))).toThrow(/can't act on Theirs/);
  });
});

describe('requeue (dispatcher.R1)', () => {
  it("keeps a started item's branch and queues it again, and refuses one that never started", async () => {
    const { writeItem } = await import('./kernel.ts');
    const { requeue } = await import('./state.ts');
    task('Never started');
    expect(() => requeue(args('Never started', '--reason', 'Base was rejected'))).toThrow(/has no branch .* already queued: record the reason with `wst recordDecision/);
    task('Started');
    dispatchAgent(args('Started'));
    expect(() => requeue(args('Started', '--kept', 'x', '--reason', 'Base was rejected'))).toThrow(/stage is running/);
    withLock(() => writeItem(item('Started'), { stage_state: 'done' }));
    const branch = prop(item('Started'), 'branch');
    expect(() => requeue(args('Started', '--reason', 'Base was rejected'))).toThrow(/needs --kept/);
    requeue(args('Started', '--kept', `${branch}-on-rejected-base-20261213`, '--reason', 'Base was rejected'));
    expect(prop(item('Started'), 'status')).toBe('queued');
    expect(prop(item('Started'), 'branch')).toBe('');
    expect(prop(item('Started'), 'previous_branch')).toBe(`${branch}-on-rejected-base-20261213`);
  });
});

describe('a closer', () => {
  it('runs the Done when, then moves the item on and keeps the slot for the next stage', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    const head = w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
    w.gate('Beta 1', head, 'app-win', true);
    expect(close('requestReview', args())).toEqual(['Beta 1 goes to code review.']);
    const it = item('Beta 1');
    expect(it.props).toMatchObject({ status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', attempts: 0 });
    const verdicts = fs.readFileSync(path.join(prop(it, 'run'), 'verdicts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(verdicts.filter((v) => !v.ok)).toEqual([]);
    expect(verdicts.map((v) => v.id)).toContain('C8');
  });

  it("skips the finished build's criteria when the build closes asking for options", () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi so far');
    // No gate has run: a build that stops for options isn't finished, so C4, C7 and C8 (not: options-path) don't apply.
    expect(() => close('requestOptions', args('--question', 'Where the greeting goes', '--option', 'A=At the top', '--option', 'B=Under the list', '--default', 'A: it is seen first'))).not.toThrow();
    const verdicts = fs.readFileSync(path.join(prop(item('Beta 1'), 'run'), 'verdicts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(verdicts.map((v) => v.id)).not.toContain('C4');
    expect(verdicts.map((v) => v.id)).not.toContain('C7');
    expect(verdicts.map((v) => v.id)).not.toContain('C8');
    expect(verdicts.map((v) => v.id)).toContain('C9');
    expect(prop(item('Beta 1'), 'options_question')).toBe('Where the greeting goes');
    // Its options start at once: the item is waiting-options for exactly them (run 0240 found them refused as "not built").
    expect(prop(item('Beta 1'), 'status')).toBe('waiting-options');
    process.env.WST_ITEM = '';
    process.env.WST_STAGE = '';
    expect(dispatchAgent(args('Beta 1 option A')).join(' ')).toMatch(/dispatched Beta 1 option A: option/);
    // Its prompt reads the question from the item it's an option of (run 0517 refused it as "no value for {question}").
    const option = item('Beta 1 option A');
    expect(buildPrompt(loadWorkflow().stages.get('option')!, option, prop(option, 'run'))).toContain('Where the greeting goes');
  });

  it.each([['the present way', '0'], ['through the six calls', '2']])('gives the slot back when a dispatched session cannot start (%s)', (_way, setting) => {
    process.env.WST_SIX_CALLS = setting;
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi so far');
    close('requestOptions', args('--question', 'Where the greeting goes', '--option', 'A=At the top', '--option', 'B=Under the list', '--default', 'A: it is seen first'));
    // A prompt with a hole: option A's {question}, once its parent has none.
    const parent = item('Beta 1').path;
    fs.writeFileSync(parent, setProperties(fs.readFileSync(parent, 'utf8'), { options_question: '' }));
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '', WST_NO_START: '' });
    try {
      expect(() => dispatchAgent(args('Beta 1 option A'))).toThrow(/has no value for \{question\}/);
    } finally {
      process.env.WST_NO_START = '1';
      delete process.env.WST_SIX_CALLS;
    }
    expect(item('Beta 1 option A').props).toMatchObject({ slot: null, stage_state: 'pending', attempts: 1 });
    expect(list(item('Beta 1 option A'), 'holds')).toEqual([]);
    // So option B gets the slot.
    expect(dispatchAgent(args('Beta 1 option B')).join(' ')).toMatch(/in slot a/);
  });

  it('refuses with the unmet criteria, counts an attempt, and blocks the item after three', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    const head = w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
    w.gate('Beta 1', head, 'app-win', false);
    let refusal: unknown;
    try {
      close('requestReview', args());
    } catch (e) {
      refusal = e;
    }
    expect(refusal).toBeInstanceOf(Refusal);
    expect((refusal as Error).message).toMatch(/C4 \(command\): `wst getGateResults --commit HEAD --passed` exited 1/);
    expect(num(item('Beta 1'), 'attempts')).toBe(1);
    expect(() => close('requestReview', args())).toThrow(/attempt 2 of 3/);
    expect(() => close('requestReview', args())).toThrow(/blocked/);
    const it = item('Beta 1');
    expect(it.props).toMatchObject({ status: 'blocked', slot: null, holds: null });
    expect(prop(it, 'blocked_reason')).toMatch(/refused 3 times/);
    const outbox = fs.readFileSync(path.join(w.state, 'outbox.jsonl'), 'utf8');
    expect(outbox).toMatch(/Beta 1 is blocked/);
  });

  it("sends the stage back three times on the judge's fail, then blocks", () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    process.env.WST_JUDGE = 'fail';
    try {
      for (const n of [1, 2, 3]) {
        // Its last line says where the whole of it is: a session that cut it short fixed only what it saw (12/24).
        expect(() => close('requestReview', args())).toThrow(/sent back \(judge_sendbacks[\s\S]*\nMeet every part of them.*`wst getTaskStatus --history`\.$/);
        expect(num(item('Beta 1'), 'judge_sendbacks')).toBe(n);
      }
      expect(num(item('Beta 1'), 'attempts')).toBe(0);
      expect(() => close('requestReview', args())).toThrow(/blocked/);
      expect(prop(item('Beta 1'), 'blocked_reason')).toMatch(/judge failed/);
    } finally {
      process.env.WST_JUDGE = 'pass';
    }
  });

  it('refuses a stage that set a kernel property itself, or wrote a section that is not its own', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setSection(setProperties(fs.readFileSync(file, 'utf8'), { findings: 0 }), 'Review findings', ['Nothing found.']));
    let message = '';
    try {
      close('requestReview', args());
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/Ownership: the property `findings` changed without a wst command/);
    expect(message).toMatch(/Ownership: `## Review findings` changed, and it isn't the build stage's/);
  });

  it('lets any stage add a question under Decision needed and close, but not change what was there', () => {
    task('Beta 1');
    const { folder, run } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    const file = item('Beta 1').path;
    const before = fs.readFileSync(file, 'utf8');
    const start = path.join(run, 'start-note.md');
    fs.writeFileSync(start, setSection(fs.readFileSync(start, 'utf8'), 'Decision needed', ['Red or blue? My default: red.', '', 'Mason- blue']));
    fs.writeFileSync(file, setSection(before, 'Decision needed', ['Red or blue? My default: red.']));
    expect(() => close('requestReview', args())).toThrow(/Ownership: `## Decision needed` lost or changed a line that was there when the stage started \("Mason- blue"\)/);
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Decision needed', ['Red or blue? My default: red.', '', 'Mason- blue', '- → **Decided: blue**', '', 'Big or small? My default: big.']));
    close('requestReview', args());
    expect(prop(item('Beta 1'), 'stage')).toBe('review');
  });

  it("doesn't blame a running stage for what the dispatcher's session had the kernel write (the pilot's 12.4a, 12/15)", () => {
    task('Beta 1');
    const { folder, run } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    // In the dispatcher's own session: no item, and its own run folder.
    const dispatcher = path.join(w.root, 'dispatcher-run');
    fs.mkdirSync(dispatcher);
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '', WST_RUN: dispatcher });
    expect(recordDecision(args('--item', 'Beta 1', '--waiting', 'running its build in slot a'))[0]).toMatch(/nothing recorded/);
    expect(prop(item('Beta 1'), 'waiting')).toBe('');
    withLock(() => writeItem(item('Beta 1'), { waiting: 'waits for a slot', waiting_since: '2026-12-15T03:25:37' }));
    expect(fs.readFileSync(path.join(dispatcher, 'kernel-writes.jsonl'), 'utf8')).toContain('waits for a slot');
    Object.assign(process.env, { WST_ITEM: 'Beta 1', WST_STAGE: 'build', WST_RUN: run });
    expect(ownershipProblems(stageContext('Beta 1', 'build'))).toEqual([]);
    close('requestReview', args());
    expect(prop(item('Beta 1'), 'stage')).toBe('review');
  });

  it("moves base_commit to the base's tip the restack put the branch on", () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.commit(folder, 'mine.txt', 'mine\n', 'Mine');
    const moved = w.commit(w.repo, 'theirs.txt', 'theirs\n', 'Master moves on');
    w.git(folder, 'rebase', '--quiet', 'master');
    const before = prop(item('Beta 1'), 'base_commit');
    expect(before).not.toBe(moved);
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { resume_stage: 'walkthrough' }));
    const move = EFFECTS.submitRestack(item('Beta 1'), args('--code-changed', 'false'), '');
    expect(move.values).toMatchObject({ base_commit: moved, stage: 'walkthrough' });
  });

  it('restacks an item that waits for Mason only once its base has completed, and gives it back signed off (12/17)', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.commit(folder, 'mine.txt', 'mine\n', 'Mine');
    writeItemNote(w, 'Under', { status: 'active', stage: 'review', stage_state: 'running', branch: 'claude/app/under' }, 'Active');
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, depends_on: ['[[Under]]'] }));
    expect(() => planStage(item('Beta 1'), listItems(), 'restack')).toThrow(/once Under has completed/);
    const under = item('Under').path;
    fs.writeFileSync(under, setProperties(fs.readFileSync(under, 'utf8'), { status: 'completed' }));
    const plan = planStage(item('Beta 1'), listItems(), 'restack');
    expect(plan).toMatchObject({ stage: 'restack', status: 'active', values: { resume_stage: 'for-you' } });
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'active', stage: 'restack', stage_state: 'running', resume_stage: 'for-you' }));
    const same = EFFECTS.submitRestack(item('Beta 1'), args('--code-changed', 'false'), '');
    expect(same.values).toMatchObject({ status: 'for-you', stage_state: 'done', resume_stage: '' });
    expect(same.values).not.toHaveProperty('signed_off');
    // With changed code the sign-off goes, and with it who made it and for which commit.
    expect(EFFECTS.submitRestack(item('Beta 1'), args('--code-changed', 'true'), '').values).toMatchObject({ stage: 'review', signed_off: false, signed_off_by: '', signed_off_as: '' });
  });

  it('starts one merge at a time in a repo, also before the first has pushed (12/17)', () => {
    const signed = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, base: 'master' };
    writeItemNote(w, 'First', { ...signed, branch: 'claude/app/first' }, 'For you');
    writeItemNote(w, 'Second', { ...signed, branch: 'claude/app/second' }, 'For you');
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
    const file = item('First').path;
    for (const state of ['running', 'pending']) {
      fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'active', stage: 'merge', stage_state: state }));
      expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First is being merged into app/);
    }
    // One waiting for a time holds up nobody until that time has come (12/24, Video W22), unless it's running.
    const waits = (values: Record<string, string>): void => fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), values));
    waits({ not_before: localStamp(new Date(Date.now() + 3600_000)) });
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
    waits({ stage_state: 'running' });
    expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First is being merged into app/);
    waits({ stage_state: 'pending', not_before: localStamp(new Date(Date.now() - 60_000)) });
    expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First is being merged into app/);
    waits({ not_before: '' });
    // A blocked merge doesn't hold up the others.
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'blocked' }));
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
    // Unless it's on master and not pushed: what's merged on top of it can't be pushed before it is (12/17, VAMP 2).
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/app/first');
    w.commit(w.repo, 'first.txt', 'first\n', 'First');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Merge First', 'claude/app/first');
    expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First is merged into app but not pushed/);
    w.git(w.repo, 'push', '--quiet', 'origin', 'master');
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
  });

  it("starts the next merge while a pushed one's CI runs, and not once it's red or blocked (12/18)", () => {
    const signed = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, base: 'master' };
    writeItemNote(w, 'First', { ...signed, branch: 'claude/app/first', status: 'active', stage: 'ci', stage_state: 'pending', ci_state: 'running', holds: ['merge:app'] }, 'Active');
    writeItemNote(w, 'Second', { ...signed, branch: 'claude/app/second' }, 'For you');
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
    const file = item('First').path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'blocked', ci_state: 'red', stage_state: 'done', blocked_reason: 'CI failed on abc1234 after the push' }));
    expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First's push to app isn't green \(CI failed on abc1234 after the push\)/);
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'blocked', ci_state: 'running', blocked_reason: "CI hasn't finished after two hours" }));
    expect(() => planStage(item('Second'), listItems(), '')).toThrow(/First's push to app isn't green/);
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'completed', ci_state: 'green', holds: [] }));
    expect(planStage(item('Second'), listItems(), '').stage).toBe('merge');
  });

  it('goes back to the stage it came from when a restack is started a second time', () => {
    task('Beta 1');
    startBuild('Beta 1');
    const file = item('Beta 1').path;
    const resumes = (values: Record<string, string>) => {
      fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'active', stage_state: 'pending', ...values }));
      return planStage(item('Beta 1'), listItems(), 'restack').values.resume_stage;
    };
    expect(resumes({ stage: 'walkthrough', resume_stage: '' })).toBe('walkthrough');
    expect(resumes({ stage: 'restack', resume_stage: 'walkthrough' })).toBe('walkthrough');
    expect(resumes({ stage: 'restack', resume_stage: '' })).toBe('review');
  });

  it('files the options as chosen and not chosen, and marks the comparison note, when Mason chooses', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi so far');
    close('requestOptions', args('--question', 'Where the greeting goes', '--option', 'A=At the top', '--option', 'B=Under the list', '--default', 'A: it is seen first'));
    const forYou = path.join(w.vault, 'For you');
    fs.mkdirSync(forYou, { recursive: true });
    const note = path.join(forYou, 'Beta 1 options.md');
    fs.writeFileSync(note, '---\nkind: comparison\nitem: "[[Beta 1]]"\nchosen:\n---\n\n## Which one?\n\n- [ ] Option A\n- [x] Option B\n');
    const move = EFFECTS.submitChoice(item('Beta 1'), args('--chosen', 'B'), '');
    expect(move.values).toMatchObject({ status: 'active', stage: 'build', stage_state: 'pending', chosen_option: 'B: Under the list' });
    expect(item('Beta 1 option A').props).toMatchObject({ status: 'not-chosen', branch: null, completed_on: today() });
    expect(item('Beta 1 option B').props).toMatchObject({ status: 'chosen', branch: null, completed_on: today() });
    expect(readNote(note).props).toMatchObject({ chosen: 'B', decided_on: today() });
  });

  it('refuses the wrong stage, and a stage that is not running', () => {
    task('Beta 1');
    startBuild('Beta 1');
    expect(() => close('submitReview', args())).toThrow(/closes the review stage/);
    process.env.WST_STAGE = '';
    sessionEnded(args());
    expect(() => close('requestReview', args())).toThrow(/isn't running/);
  });
});

describe('two items in one plan doc (12.4a and 12.4f)', () => {
  it("doesn't count the other item's ticks against a stage, while or after it ran, but does once it ended before", () => {
    task('Beta 1');
    const { run } = startBuild('Beta 1');
    withLock(() => createTask(args('--name', 'Beta 2', '--repo', 'app', '--doc', w.doc, '--phase', '7.10')));
    expect(phasesBuiltMeanwhile(item('Beta 1'), run)).toEqual([]);
    // Beta 2's stage: running, then ended after Beta 1's began, then ended before it.
    const other = path.join(w.root, 'other-run');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'start.json'), '{}');
    fs.writeFileSync(item('Beta 2').path, setProperties(item('Beta 2').text, { run: other }));
    expect(phasesBuiltMeanwhile(item('Beta 1'), run)).toEqual(['7.10']);
    const end = path.join(other, 'end.json');
    fs.writeFileSync(end, '{}');
    const started = fs.statSync(path.join(run, 'start.json')).mtimeMs / 1000;
    fs.utimesSync(end, started + 5, started + 5);
    expect(phasesBuiltMeanwhile(item('Beta 1'), run)).toEqual(['7.10']);
    // And through the owner check itself.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace(/(## Phase 7\.10 Another\r?\n)/, '$1\n- [x] Ticked by Beta 2.\n- [x] And another.\n'));
    process.env.WST_RUN = run;
    const doc = (): string[] => ownershipProblems(stageContext('Beta 1', 'build')).filter((p) => p.includes('plan doc'));
    expect(doc()).toEqual([]);
    // Also when the two notes spell the doc's path differently, `\\` in one and `/` in the other (MB A2 and D1, 12/24).
    const spell = (from: RegExp, to: string): void => fs.writeFileSync(item('Beta 2').path, setProperties(item('Beta 2').text, { doc: w.doc.replace(from, to) }));
    for (const [from, to] of [[/\\/g, '/'], [/\//g, '\\']] as const) {
      spell(from, to);
      expect(phasesBuiltMeanwhile(item('Beta 1'), run)).toEqual(['7.10']);
      expect(doc()).toEqual([]);
    }
    fs.utimesSync(end, started - 5, started - 5);
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
  });

  it("doesn't count Mason's edit outside the phase against a stage whose record shows it never wrote the doc (VAMP 12, 12/21)", () => {
    task('Beta 1');
    const { run } = startBuild('Beta 1');
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('# A plan', '# A plan\n\nMason added this while the stage ran.'));
    process.env.WST_RUN = run;
    const doc = (): string[] => ownershipProblems(stageContext('Beta 1', 'build')).filter((p) => p.includes('plan doc'));
    // No record of the session: the check holds.
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
    const name = path.basename(w.doc);
    const call = (tool: string, input: Record<string, unknown>, refused = false): string[] => [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t-${tool}`, name: tool, input }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t-${tool}`, content: refused ? 'PreToolUse:Bash hook error: Refused by the stream guard' : 'ok' }] } }),
    ];
    const record = (...lines: string[][]): void => fs.writeFileSync(path.join(run, 'session.jsonl'), lines.flat().join('\n') + '\n');
    // It only read the doc, and the guard refused its one write: the change isn't its.
    record(call('Bash', { command: 'git status' }), call('Read', { file_path: w.doc }), call('Bash', { command: `echo x >> "${name}"` }, true));
    expect(doc()).toEqual([]);
    // An edit, or a shell command naming it, and the check holds.
    record(call('Edit', { file_path: w.doc, old_string: 'a', new_string: 'b' }));
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
    record(call('Bash', { command: `sed -i s/a/b/ "${name.toUpperCase()}"` }));
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
    // A shell command that only prints it is a read (Helpdesk U, 12/22).
    record(call('Bash', { command: `cat "a note.md"; awk '/^#+ .*7.9/{p=1;print;next} p&&/^#+ /{exit} p' "${w.doc}"` }));
    expect(doc()).toEqual([]);
  });

  it("doesn't record an item that was put back as still blocked (Helpdesk U, 12/22)", () => {
    task('Beta 1');
    const set = (values: Record<string, string>): void => fs.writeFileSync(item('Beta 1').path, setProperties(item('Beta 1').text, values));
    const say = (reason: string): string[] => recordDecision(args('--item', 'Beta 1', '--waiting', reason));
    set({ status: 'blocked', stage: 'build', stage_state: 'pending' });
    expect(say('blocked: waits for Mason')[0]).toMatch(/waits for Mason/);
    set({ status: 'active', waiting: '' });
    for (const reason of ['blocked: waits for Mason', 'waits for Mason', 'waits for the owner']) expect(() => say(reason)).toThrow(/isn't blocked any more/);
    expect(item('Beta 1').props.waiting || '').toBe('');
    expect(say('waits for a slot')[0]).toMatch(/waits for a slot/);
  });

  it('refuses a waiting reason with no text, and keeps the one the item has (12/27)', () => {
    task('Beta 1');
    recordDecision(args('--item', 'Beta 1', '--waiting', 'waits for a slot'));
    expect(() => recordDecision(args('--item', 'Beta 1', '--waiting'))).toThrow(/needs the reason/);
    expect(item('Beta 1').props.waiting).toBe('waits for a slot');
  });

  it('tells a shell command that only prints from one that could write', () => {
    for (const c of ['cat "a b.md"', "awk '/^## U/{p=1;print;next} p' x.md | head -40", 'D="a b.md"; stat -c \'%y %n\' "$D"; sed -n 5,9p "$D" | cut -c1-600', 'cd /x && grep -n "a > b" x.md 2>/dev/null', 'diff a.md b.md 2>&1; date']) expect(onlyReads(c), c).toBe(true);
    for (const c of ['cat a.md > x.md', 'cat a.md >> x.md', 'cat a 2>x.md', 'cat a >/dev/nullx', "cat > x.py <<'E'\nx.md\nE", 'sed -i 5d x.md', 'sed -n -i 5p x.md', 'sed -n 5p x.md -i', "sed -n 'w x.md' a", 'cat a | tee x.md', 'cat a\npython3 fix.py x.md', 'cat a & rm x.md', 'echo $(rm x.md)', 'echo "$(rm x.md)"', 'echo `rm x.md`', "awk '{print > \"x.md\"}' a", "awk 'BEGIN{system(\"rm x.md\")}'", "awk -i inplace '{print}' x.md", 'awk -f x.awk x.md', "# it's\nrm x.md # '", "echo $'\\'' ; rm x.md #'", 'X=1 rm x.md', "echo 'x.md", 'sort -o x.md a', 'cp a x.md']) expect(onlyReads(c), c).toBe(false);
  });

  it("takes Mason's recorded edit outside the phase as not the stage's, and still holds the stage to its phase (VAMP 13, 12/21)", () => {
    task('Beta 1');
    const { run } = startBuild('Beta 1');
    const read = (): string => fs.readFileSync(w.doc, 'utf8');
    // The stage ticks its own box and writes the doc (so the record alone doesn't clear it).
    fs.writeFileSync(w.doc, read().replace('- [ ] Change it.', '- [x] Change it. *As built: done.*'));
    fs.writeFileSync(path.join(run, 'session.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: w.doc } }] } }) + '\n');
    // Mason's session copies the doc, then edits outside the phase: a paragraph at the top and phase 7.10's text.
    const before = path.join(w.root, 'before.md');
    fs.copyFileSync(w.doc, before);
    fs.writeFileSync(w.doc, read().replace('# A plan', '# A plan\n\nMason added this.').replace('Nothing.', 'Something.'));
    const doc = (): string[] => {
      process.env.WST_RUN = run;
      try {
        return ownershipProblems(stageContext('Beta 1', 'build')).filter((p) => p.includes('plan doc'));
      } finally {
        process.env.WST_RUN = '';
      }
    };
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
    const record = (): string[] => recordDocEdit(args('--doc', w.doc, '--before', before, '--reason', 'a note at the top'));
    // Never from a session the kernel started.
    expect(() => record()).toThrow(/A session can't record/);
    process.env.WST_ITEM = '';
    process.env.WST_STAGE = '';
    process.env.WST_RUN = path.join(w.root, 'a-checkup-run');
    expect(() => record()).toThrow(/A session can't record/);
    process.env.WST_RUN = '';
    expect(() => recordDocEdit(args('--doc', w.doc, '--reason', 'no copy'))).toThrow(/needs --doc/);
    expect(record()).toEqual(['Beta 1 (phase 7.9, build): your edit is recorded as not its.']);
    expect(doc()).toEqual([]);
    // The starting copy has Mason's edit, and the phase as it was at the start: the stage's tick is still its own.
    const start = fs.readFileSync(path.join(run, 'start-doc.md'), 'utf8');
    expect(start).toContain('Mason added this.');
    expect(start).toContain('Something.');
    expect(start).toContain('- [ ] Change it.');
    expect(fs.readFileSync(path.join(run, 'doc-edits.jsonl'), 'utf8')).toContain('a note at the top');
    // A later change outside its phase is still caught.
    fs.writeFileSync(w.doc, read().replace('Something.', 'Something else.'));
    expect(doc()[0]).toMatch(/outside phase 7\.9/);
  });

  it("leaves the starting copy alone when the stage had already changed the doc outside its phase before the edit", () => {
    task('Beta 1');
    const { run } = startBuild('Beta 1');
    const read = (): string => fs.readFileSync(w.doc, 'utf8');
    fs.writeFileSync(w.doc, read().replace('Nothing.', 'The stage rewrote this.'));
    const before = path.join(w.root, 'before.md');
    fs.copyFileSync(w.doc, before);
    fs.writeFileSync(w.doc, read().replace('# A plan', '# A plan\n\nMason added this.'));
    const start = fs.readFileSync(path.join(run, 'start-doc.md'), 'utf8');
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '', WST_RUN: '' });
    expect(recordDocEdit(args('--doc', w.doc, '--before', before, '--reason', 'a note'))[0]).toMatch(/^Beta 1: had already changed the doc outside phase 7\.9/);
    expect(fs.readFileSync(path.join(run, 'start-doc.md'), 'utf8')).toBe(start);
    // With no running stage on the doc, there is nothing to record.
    fs.writeFileSync(item('Beta 1').path, setProperties(item('Beta 1').text, { stage_state: 'pending' }));
    expect(recordDocEdit(args('--doc', w.doc, '--before', before, '--reason', 'a note'))).toEqual([`No running stage works on ${path.basename(w.doc)}: nothing to record.`]);
  });
});

describe("the review's findings in the note", () => {
  it('are copied in by submitReview; a second round goes after the first, and blocks the item with both there', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    close('requestReview', args());
    const review = (text: string): string[] => {
      dispatchAgent(args('Beta 1'));
      // stream.json, written into the slot by dispatchAgent, is kept out of git (the review's C2).
      expect(w.git(folder, 'status', '--porcelain')).toBe('');
      process.env.WST_STAGE = 'review';
      const file = path.join(prop(item('Beta 1'), 'run'), 'findings.md');
      fs.writeFileSync(file, text);
      return close('submitReview', args('--findings-file', file));
    };
    const first = '- **Finding 1.** `greeting.txt:1`: a small letter.';
    review(`${first}\n`);
    expect(getSection(item('Beta 1').text, 'Review findings')).toEqual([first]);

    dispatchAgent(args('Beta 1'));
    process.env.WST_STAGE = 'fix';
    const fixed = w.commit(folder, 'greeting.txt', 'Hi\n', 'Capital');
    w.gate('Beta 1', fixed, 'app-win', true);
    const answer = `  - **Fixed** in \`${fixed.slice(0, 7)}\`: a capital. Test: greeting.`;
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setSection(setSection(fs.readFileSync(file, 'utf8'), 'Review findings', [first, answer]), 'Hand-over', ['**Fix, 12/11/2026:**', '- **Changed:** a capital.']));
    close('submitFixes', args('--beyond-findings'));

    const second = '- **Finding 2.** `greeting.txt:1`: still short.';
    expect(review(`${second}\n`)[0]).toMatch(/goes to the fix stage/);
    expect(getSection(item('Beta 1').text, 'Review findings')).toEqual([first, answer, '', expect.stringMatching(/^\*\*Round 2, \d+\/\d+\/\d{4}:\*\*$/), second]);
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'fix', findings: 1, review_rounds: 2 });

    // At the limit it stops; put back, its findings are fixed, not looked for again.
    const set = (values: Record<string, string | number>): void => fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), values));
    set({ stage: 'review', stage_state: 'pending', review_rounds: 3 });
    expect(review('- **Finding 3.** `greeting.txt:1`: still short.\n')[0]).toMatch(/blocked: the review found problems 4 times/);
    for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) delete process.env[k];
    expect(putBack(args('Beta 1', '--reason', 'fix what it found'))[0]).toContain('is back at fix');
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'fix', stage_state: 'pending', blocked_reason: null, review_rounds: 0 });

    // Its rounds start again, so the next review's finding goes to the fix stage, not straight back to blocked
    // (Helpdesk useful 6d, 12/31); and the earlier rounds stay in the note, numbered on.
    const before = getSection(item('Beta 1').text, 'Review findings') ?? [];
    set({ stage: 'review', stage_state: 'pending' });
    process.env.WST_ITEM = 'Beta 1';
    const third = '- **Finding 4.** `greeting.txt:1`: no full stop.';
    expect(review(`${third}\n`)[0]).toMatch(/goes to the fix stage/);
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'fix', review_rounds: 1 });
    expect(getSection(item('Beta 1').text, 'Review findings')).toEqual([...before, '', expect.stringMatching(/^\*\*Round 5, /), third]);
  });
});

describe('getGateResults --since-stage-start', () => {
  it("counts a gate the queue recorded after the stage started, in the queue's own time format", () => {
    const name = task('Beta 1');
    const it = item(name);
    withLock(() => writeText(it.path, setProperties(fs.readFileSync(it.path, 'utf8'), { session_started: '2026-12-12T02:00:03' })));
    const log = path.join(w.state, 'queue', 'results.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const row = (started: string, passed: boolean): string => [started, 'a', 'app-win', passed ? '0' : '1', '1', `app: ${passed ? '7 passed' : '1 failed'}`, 'log.txt', name, 'claude/ky/x', 'abc1234'].join('\t');
    // The day before, failed; then a minute after the stage started, passed (results.log writes `yyyy-MM-dd HH:mm`).
    fs.writeFileSync(log, `${row('2026-12-11 23:00', false)}\n${row('2026-12-12 02:01', true)}\n`);
    const r = getGateResults(args('--item', name, '--since-stage-start', '--passed'));
    expect(r).toEqual({ code: 0, out: ['app-win: app: 7 passed'] });
    fs.writeFileSync(log, `${row('2026-12-12 01:59', true)}\n`);
    expect(getGateResults(args('--item', name, '--since-stage-start', '--passed')).out).toEqual(['No gate has run since the stage started.']);
  });

  it('counts part of the tests for `wst check tests` only, when it ran on HEAD and passed a test', () => {
    const name = task('Beta 1');
    const it = item(name);
    withLock(() => writeText(it.path, setProperties(fs.readFileSync(it.path, 'utf8'), { session_started: '2026-12-12T02:00:03' })));
    const log = path.join(w.state, 'queue', 'results.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const head = w.git(w.repo, 'rev-parse', 'HEAD');
    const run = (line: string, o: { code?: number; commit?: string; filter?: string; at?: string } = {}): string =>
      [`2026-12-12 ${o.at ?? '02:01'}`, 'a', 'app-win', String(o.code ?? 0), '1', `app: ${line}`, 'log.txt', name, 'claude/ky/x', o.commit ?? head, ...(o.filter === '' ? [] : [o.filter ?? 'one.spec.ts'])].join('\t');
    const tests = (...rows: string[]): number => {
      fs.writeFileSync(log, rows.join('\n') + '\n');
      return getGateResults(args('--item', name, '--since-stage-start', '--passed', '--filtered')).code;
    };
    expect(tests(run('14 passed'))).toBe(0);
    expect(getGateResults(args('--item', name, '--since-stage-start', '--passed')).code).toBe(1);

    expect(tests(run('0 passed'))).toBe(1);
    expect(tests(run('14 passed', { at: '01:59' }))).toBe(1);
    expect(tests(run('14 passed', { commit: `uncommitted changes on ${head}` }))).toBe(1);
    expect(tests(run('14 passed', { commit: 'abc1234' }))).toBe(1);
    // A failure stands until the same tests, or all of them, pass; a full gate's until a full one does.
    const failed = run('FAILED: 1 of 14 failed', { code: 1 });
    expect(tests(failed, run('3 passed', { filter: 'two.spec.ts' }))).toBe(1);
    expect(tests(failed, run('0 passed'))).toBe(1);
    expect(tests(failed, run('14 passed'))).toBe(0);
    expect(tests(failed, run('90 passed', { filter: '' }))).toBe(0);
    expect(tests(run('FAILED: 1 of 90 failed', { code: 1, filter: '' }), run('14 passed'))).toBe(1);
  });
});

describe('sessionEnded', () => {
  it('counts an attempt for a session that ended without its closer, and blocks at the limit', () => {
    task('Beta 1');
    w.slot('a');
    for (let n = 1; n <= 3; n++) {
      dispatchAgent(args('Beta 1'));
      const out = sessionEnded(args('Beta 1'));
      if (n < 3) expect(out[0]).toMatch(new RegExp(`attempt ${n} of 3`));
      else expect(out[0]).toMatch(/blocked: 3 attempts/);
    }
    expect(prop(item('Beta 1'), 'status')).toBe('blocked');
  });
});

describe('escalateToHuman', () => {
  it('needs a default under Decision needed for a decision, and frees the slot', () => {
    task('Beta 1');
    startBuild('Beta 1');
    expect(() => escalateToHuman(args('--decision', '--reason', 'which colour'))).toThrow(/with a default/);
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Decision needed', ['Red or blue? My default: red.']));
    escalateToHuman(args('--decision', '--reason', 'which colour'));
    expect(item('Beta 1').props).toMatchObject({ status: 'waiting-decision', slot: null });
  });

  it('completes a build whose work the main branch has already, without troubling Mason (12/22)', () => {
    task('Beta 1');
    startBuild('Beta 1');
    const did = w.commit(w.repo, 'fixed.txt', 'fixed\n', 'the fix, made in another item');
    const other = w.git(w.repo, 'commit-tree', '-m', 'on no branch', `${did}^{tree}`);
    const done = (commit: string, ...more: string[]): string[] => escalateToHuman(args('--already-done', commit, '--reason', 'the page has no focus box', ...more));
    expect(() => done(other)).toThrow(/isn't on master/);
    expect(() => done('nosuchcommit')).toThrow(/isn't on master/);
    expect(() => done(did, '--decision')).toThrow(/neither --decision nor --retry-after/);
    // Commits of its own: there is something to merge.
    const slot = slotPlace(getRepo('app'), prop(item('Beta 1'), 'slot')).folder;
    w.commit(slot, 'mine.txt', 'mine\n', 'work of its own');
    expect(() => done(did)).toThrow(/there is something to merge/);
    w.git(slot, 'reset', '--quiet', '--hard', 'HEAD~1');
    expect(done(did).join(' ')).toMatch(/Beta 1 is complete: master had it already/);
    expect(item('Beta 1').props).toMatchObject({ status: 'completed', stage_state: 'done', slot: null, blocked_reason: null });
    expect(folderFor(item('Beta 1'))).toMatch(/^Completed/);
    expect(getSection(item('Beta 1').text, 'Hand-over')!.join('\n')).toContain(`- **Already done:** the page has no focus box (${did.slice(0, 8)} on master)`);
    expect(() => done(did, '--item', 'Beta 1')).toThrow(/a running build's: Beta 1 is completed/);
  });

  it("completes a build on an unmerged base whose work is in workstation_tools (the spelling word list, 12/24)", () => {
    const tools = path.join(w.root, 'tools');
    fs.mkdirSync(tools);
    w.git(tools, 'init', '--quiet', '--initial-branch=master');
    const did = w.commit(tools, 'words.txt', 'waitlisted\n', 'the word');
    const stray = w.git(tools, 'commit-tree', '-m', 'on no branch', `${did}^{tree}`);
    fs.writeFileSync(path.join(w.vault, 'Repos', 'workstation_tools.md'), ['---', 'fileClass: Repo', 'project: "[[Knotty]]"', 'short_name: tools', `folder: ${JSON.stringify(tools)}`, 'main_branch: master', 'gates:', 'slots: 1', '---', '# workstation_tools', ''].join('\n'));
    task('Beta 1');
    startBuild('Beta 1');
    const slot = slotPlace(getRepo('app'), prop(item('Beta 1'), 'slot')).folder;
    const base = w.commit(slot, 'base.txt', 'base\n', "the unmerged item's work");
    withLock(() => writeItem(item('Beta 1'), { base_commit: base }));
    const done = (commit: string): string[] => escalateToHuman(args('--already-done', commit, '--reason', 'the list has the word'));
    expect(() => done(stray)).toThrow(/isn't on master, nor on the main branch of workstation_tools/);
    w.commit(slot, 'mine.txt', 'mine\n', 'work of its own');
    expect(() => done(did)).toThrow(/there is something to merge/);
    w.git(slot, 'reset', '--quiet', '--hard', 'HEAD~1');
    expect(done(did).join(' ')).toMatch(/Beta 1 is complete: workstation_tools's master had it already/);
    expect(item('Beta 1').props).toMatchObject({ status: 'completed', stage_state: 'done', slot: null });
  });

  it("completes a library's build whose work is on the app's main branch (the helpdesk card's Confirm button, 12/24)", () => {
    const app = path.join(w.root, 'otherapp');
    fs.mkdirSync(app);
    w.git(app, 'init', '--quiet', '--initial-branch=trunk');
    const did = w.commit(app, 'button.scss', 'red\n', 'the red, a shade deeper');
    const stray = w.git(app, 'commit-tree', '-m', 'on no branch', `${did}^{tree}`);
    fs.writeFileSync(path.join(w.vault, 'Repos', 'otherapp.md'), ['---', 'fileClass: Repo', 'project: "[[Knotty]]"', 'short_name: oth', `folder: ${JSON.stringify(app)}`, 'main_branch: trunk', 'gates:', 'slots: 1', '---', '# otherapp', ''].join('\n'));
    task('Beta 1');
    startBuild('Beta 1');
    const done = (commit: string): string[] => escalateToHuman(args('--already-done', commit, '--reason', 'the app paints the button'));
    expect(() => done(stray)).toThrow(/isn't on master, nor on the main branch of otherapp/);
    expect(done(did).join(' ')).toMatch(/Beta 1 is complete: otherapp's trunk had it already/);
    expect(item('Beta 1').props).toMatchObject({ status: 'completed', stage_state: 'done', slot: null });
    expect(getSection(item('Beta 1').text, 'Hand-over')!.join('\n')).toContain(`(${did.slice(0, 8)} on otherapp's trunk)`);
  });

  it('writes why a stage stopped into the Hand-over, after what is there (scenario 10, 12/14: only blocked_reason had it)', () => {
    task('Beta 1');
    startBuild('Beta 1');
    escalateToHuman(args('--reason', "phase 7.8's Expect says 3 values,\nthe page has 4 (a <b> in `<p>`)"));
    const said = "- **Stopped:** phase 7.8's Expect says 3 values, the page has 4 (a \\<b> in `<p>`)";
    // The template's italic line gives way to the first block.
    const first = getSection(item('Beta 1').text, 'Hand-over')!;
    expect(first).toHaveLength(2);
    expect(first[0]).toMatch(/^\*\*Build, \d+\/\d+\/\d{4}:\*\*$/);
    expect(first[1]).toBe(said);
    expect(item('Beta 1').props).toMatchObject({ status: 'blocked', slot: null });
    // A second stop goes after it, and everything else in the note stays.
    escalateToHuman(args('--reason', 'again'));
    const both = getSection(item('Beta 1').text, 'Hand-over')!;
    expect(both.slice(0, 2)).toEqual(first);
    expect(both[both.length - 1]).toBe('- **Stopped:** again');
    expect(item('Beta 1').text).toContain('## Sign-off');
    // Mason puts it back: the next stage starts with no old reason in its properties, and reads it in the note.
    const note = item('Beta 1').path;
    fs.writeFileSync(note, setProperties(fs.readFileSync(note, 'utf8'), { status: 'queued', stage: '', stage_state: '' }));
    dispatchAgent(args('Beta 1'));
    expect(item('Beta 1').props).toMatchObject({ status: 'active', blocked_reason: null });
    expect(item('Beta 1').text).toContain('- **Stopped:** again');
  });
});

describe('escalateToHuman from a session nearly out of money (12/27: VAMP 24 was blocked at $14.77 of 15)', () => {
  const spent = 'The build ran out of its budget before the gates were green. Give the build more budget to finish it.';
  afterEach(() => {
    delete process.env.WST_ITEM;
  });

  it('is refused once, so the session ends as one attempt and a new one carries on', () => {
    task('Beta 1');
    startBuild('Beta 1');
    process.env.WST_ITEM = 'Beta 1';
    expect(() => escalateToHuman(args('--reason', spent))).toThrow(/go on with it until the session stops/);
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'running', slot: 'a' });
    // A reason that only mentions it isn't held up for good.
    escalateToHuman(args('--reason', spent));
    expect(item('Beta 1').props).toMatchObject({ status: 'blocked' });
  });

  it.each([
    ['any other reason', "the stage's 10 gate runs are used, so C4 can't be met", true, 0],
    ['one that only has the word in it', 'the plan wants a budget page, and nothing says what is on it', true, 0],
    ["the kernel's own count of gate runs used up", spent, true, 10],
    ["Mason's own command", spent, false, 0],
  ])('lets through %s', (_what, reason, own, runs) => {
    task('Beta 1');
    startBuild('Beta 1');
    writeItem(item('Beta 1'), { gate_runs: runs });
    if (own) process.env.WST_ITEM = 'Beta 1';
    else delete process.env.WST_ITEM;
    escalateToHuman(args('--item', 'Beta 1', '--reason', reason));
    expect(item('Beta 1').props).toMatchObject({ status: 'blocked' });
  });
});

describe('escalateToHuman --retry-after (scenario 10, 12/15: the flag was ignored, and the item blocked)', () => {
  afterEach(() => {
    delete process.env.WST_NOW;
  });

  it('reads the next such time, over midnight too', () => {
    const at = new Date(2026, 11, 14, 23, 50);
    expect(nextTime('00:20', at)).toEqual(new Date(2026, 11, 15, 0, 20));
    expect(nextTime('23:55', at)).toEqual(new Date(2026, 11, 14, 23, 55));
    expect(nextTime('23:50', at)).toEqual(new Date(2026, 11, 15, 23, 50));
    expect(() => nextTime('24:10', at)).toThrow(/time of day/);
    expect(() => nextTime('soon', at)).toThrow(/time of day/);
  });

  it('keeps the stage pending, frees the slot, tells nobody, and starts again only once it is due', () => {
    process.env.WST_NOW = '2026-12-14T23:50:00';
    task('Beta 1');
    startBuild('Beta 1');
    expect(() => escalateToHuman(args('--decision', '--reason', 'x', '--retry-after', '00:20'))).toThrow(/one of them/);
    expect(escalateToHuman(args('--reason', 'too close to midnight', '--retry-after', '00:20')).join(' ')).toMatch(/waits: too close to midnight/);
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'pending', not_before: '2026-12-15T00:20:00', slot: null, blocked_reason: null, notified: null });
    expect(prop(item('Beta 1'), 'waiting')).toMatch(/^too close to midnight; again at 12\/15\/2026 12:20 AM$/);
    // The session may end, and its end counts no attempt.
    expect(stopHook('{}').stdout).toBe('');
    sessionEnded(args('Beta 1'));
    expect(num(item('Beta 1'), 'attempts')).toBe(0);
    expect(() => dispatchAgent(args('Beta 1'))).toThrow(/isn't due before .*too close to midnight/);
    process.env.WST_NOW = '2026-12-15T00:19:00';
    const early = tickFingerprint();
    // Due: that alone is news for the tick, so the dispatcher runs.
    process.env.WST_NOW = '2026-12-15T00:20:00';
    expect(tickFingerprint()).not.toBe(early);
    dispatchAgent(args('Beta 1'));
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'running', not_before: null, waiting: null, slot: 'a' });
  });
});

describe('findings (C6)', () => {
  function finding(title: string, kind = 'bug', page = '/my/membership'): string {
    const body = path.join(w.root, `${title}.md`);
    const replay = path.join(w.root, `${title}.mjs`);
    fs.writeFileSync(body, 'What happened: it broke.');
    fs.writeFileSync(replay, '// replay');
    return withLock(() => recordFinding(args('--kind', kind, '--source', 'explore', '--page', page, '--element', 'button:Pay', '--title', title, '--body-file', body, '--replay', replay)));
  }

  it('records a Finding note, and refuses a second open one with the same fingerprint', () => {
    const name = finding('Pay twice');
    const f = getFinding(name);
    expect(f.props).toMatchObject({ fileClass: 'Finding', fingerprint: 'bug|/my/membership|button:pay', status: 'open', kind: 'bug' });
    expect(fs.existsSync(path.join(w.vault, prop(f, 'replay_script')))).toBe(true);
    expect(() => finding('Pay twice again')).toThrow(/Already recorded/);
    expect(() => finding('Another page', 'bug', '/my/classes')).not.toThrow();
  });

  it("takes back Git Bash's rewrite of the route, and refuses a page that isn't a route", () => {
    expect(routeOf('C:/Program Files/Git/about.html', 'C:\\Program Files\\Git')).toBe('/about.html');
    expect(routeOf('c:/program files/git/', 'C:\\Program Files\\Git')).toBe('/');
    expect(routeOf('C:/Program Files/Git', 'C:/Program Files/Git')).toBe('/');
    expect(routeOf('/my/membership', 'C:/Program Files/Git')).toBe('/my/membership');
    expect(() => finding('No route', 'bug', 'about.html')).toThrow(/starting with \//);
  });

  it("copies the helper a replay imports beside it, so the replay runs from the vault", () => {
    const dir = path.join(w.root, 'replays');
    fs.mkdirSync(dir, { recursive: true });
    const body = path.join(w.root, 'lib-body.md');
    fs.writeFileSync(body, 'What happened: it broke.');
    fs.writeFileSync(path.join(dir, 'roster.mjs'), "import { seed } from './lib.mjs';\nseed();\n");
    fs.writeFileSync(path.join(dir, 'lib.mjs'), "export { seed } from './seed.mjs';\n");
    fs.writeFileSync(path.join(dir, 'seed.mjs'), 'export function seed() {}\n');
    fs.writeFileSync(path.join(dir, 'unrelated.mjs'), '// not imported\n');
    const name = withLock(() => recordFinding(args('--kind', 'bug', '--source', 'explore', '--page', '/roster', '--element', 'list:attendees', '--title', 'Roster empty', '--body-file', body, '--replay', path.join(dir, 'roster.mjs'))));
    const copied = path.dirname(path.join(w.vault, prop(getFinding(name), 'replay_script')));
    expect(fs.readdirSync(copied).sort()).toEqual(['lib.mjs', 'roster.mjs', 'seed.mjs']);
  });

  it("sends the findings of an explore item's earlier, blocked run to triage when a later run closes it (persona 3, 1/1/2027)", () => {
    const first = path.join(w.state, 'runs', '2027-01-01', 'explore-1-explore-1');
    const second = path.join(w.state, 'runs', '2027-01-02', 'explore-1-explore-2');
    const other = path.join(w.state, 'runs', '2027-01-01', 'explore-10-explore-1');
    for (const r of [first, second, other]) fs.mkdirSync(r, { recursive: true });
    const saved = process.env.WST_RUN;
    try {
      process.env.WST_RUN = first;
      const early = finding('Pay twice');
      process.env.WST_RUN = other;
      finding('Not its own', 'bug', '/my/classes');
      process.env.WST_RUN = second;
      const late = finding('Late', 'bug', '/shop');
      fs.writeFileSync(path.join(second, 'explore.md'), '**Plan**');
      const effect = EFFECTS.submitExplore({ name: 'Explore 1', props: {} } as Item, args('--file', path.join(second, 'explore.md')), second);
      expect(effect.due).toEqual([{ purpose: 'triage', findings: [late, early] }]);
    } finally {
      if (saved === undefined) delete process.env.WST_RUN;
      else process.env.WST_RUN = saved;
    }
  });

  it('needs a replay script for a bug', () => {
    const body = path.join(w.root, 'b.md');
    fs.writeFileSync(body, 'x');
    expect(() => withLock(() => recordFinding(args('--kind', 'bug', '--source', 'explore', '--page', '/x', '--title', 'No replay', '--body-file', body)))).toThrow(/needs --replay/);
  });

  /** What `wst replay` (8.3) will write when the replay reproduces the finding. */
  function reproduced(name: string): void {
    const file = getFinding(name).path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { reproduced: 'reproduced', replays: 1 }));
  }

  it("applies a triage answer's new work item whichever order its calls come in", () => {
    const name = finding('Pay twice');
    reproduced(name);
    // The order the triage prompt's example gives: the decision, then the item.
    withLock(() => applyTriageCalls(name, { fields: { PRIORITY: '1 Urgent', DUPLICATE: 'no' }, problems: [], calls: [`wst recordDecision --finding "${name}" --decision "new work item"`, 'wst createTask --repo app'] }));
    const f = getFinding(name);
    expect(f.props).toMatchObject({ status: 'queued', decision: 'new work item' });
    expect(item(linkTarget(f.props.work_item)).props).toMatchObject({ priority: '1 Urgent', finding: `[[${name}]]` });
  });

  it("writes triage's decision, and why, under the finding in the item's Break it section", () => {
    const name = task('Beta 1');
    const body = path.join(w.root, 'flaky.md');
    const replay = path.join(w.root, 'flaky.mjs');
    fs.writeFileSync(body, 'What happened: the list was short once.');
    fs.writeFileSync(replay, '// replay');
    const saved = { WST_ITEM: process.env.WST_ITEM, WST_STAGE: process.env.WST_STAGE };
    Object.assign(process.env, { WST_ITEM: name, WST_STAGE: 'breakit' });
    const listed = withLock(() => recordFinding(args('--kind', 'bug', '--source', 'breakit', '--page', '/', '--element', 'list:values', '--title', 'Short list', '--body-file', body, '--replay', replay)));
    const unlisted = withLock(() => recordFinding(args('--kind', 'friction', '--source', 'breakit', '--page', '/about', '--title', 'No way back', '--body-file', body)));
    Object.assign(process.env, saved);
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    // The break-it report as submitBreakit copies it in lists the first finding; the second it left out.
    const file = item(name).path;
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Break it', ['### Persona 2', '', `- **B1.** \`bug\` \`/\` \`list:values\`: [[${listed}]]`]));
    withLock(() => applyTriageCalls(listed, { fields: { OUTCOME: 'dropped' }, problems: [], calls: [`wst recordDecision --finding "${listed}" --decision "dropped"`] }));
    withLock(() => applyTriageCalls(unlisted, { fields: { OUTCOME: 'fix in the item', 'PART WHY': 'the about page is the item\'s', 'SIGNIFICANT WHY': 'one link' }, problems: [], calls: [`wst recordDecision --finding "${unlisted}" --decision "fix in the item"`] }));
    const section = getSection(fs.readFileSync(file, 'utf8'), 'Break it')!.join('\n');
    expect(section).toContain(`- **B1.** \`bug\` \`/\` \`list:values\`: [[${listed}]]\n  - Decision: dropped: did not reproduce, because the kernel's replay of it on the build didn't fail.`);
    expect(section).toContain(`- **B2.** \`friction\` \`/about\` \`page\`: [[${unlisted}]]\n  - Decision: fix in the item, because the about page is the item's; one link.`);
    // A second decision replaces the first, never adds to it.
    withLock(() => applyTriageCalls(listed, { fields: { OUTCOME: 'dropped' }, problems: [], calls: [`wst recordDecision --finding "${listed}" --decision "dropped"`] }));
    expect(getSection(fs.readFileSync(file, 'utf8'), 'Break it')!.filter((l) => l.includes('Decision:'))).toHaveLength(2);
  });

  it("gives the break-it review the fix's commits and the findings it fixed", () => {
    const name = task('Beta 1');
    const { folder, run: buildRun } = startBuild('Beta 1');
    const fixStart = w.commit(folder, 'page.txt', 'page\n', 'The build');
    const fixed = finding('Wrong number');
    // The break-it fix's run, as dispatchAgent left it: its start.json names where the fix started.
    const fixRun = path.join(path.dirname(buildRun), 'beta-1-breakit-fix-1');
    fs.mkdirSync(fixRun, { recursive: true });
    fs.writeFileSync(path.join(fixRun, 'start.json'), JSON.stringify({ head: fixStart }));
    w.commit(folder, 'page.txt', 'page, fixed\n', 'The fix');
    w.git(folder, 'checkout', '--quiet', '--detach');
    const file = item(name).path;
    let text = setSection(fs.readFileSync(file, 'utf8'), 'Break it', [`- **B1.** \`bug\` \`/my/membership\` \`button:Pay\`: [[${fixed}]]`, '  - Decision: fix in the item, because the page is the item\'s.', '  - **Fixed** in `abc1234`: the number. Test: `page.test.ts`.']);
    text = setProperties(text, { stage: 'breakit-review', stage_state: 'pending', run: fixRun, slot: '', holds: [] });
    fs.writeFileSync(file, text);
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '' });
    dispatchAgent(args(name));
    const review = item(name);
    const placeholders = JSON.parse(fs.readFileSync(path.join(prop(review, 'run'), 'placeholders.json'), 'utf8'));
    expect(placeholders).toMatchObject({ fix_base: fixStart, fix_commits: `${fixStart}..HEAD` });
    const findingFile = fs.readFileSync(placeholders.finding_file, 'utf8');
    expect(findingFile).toContain(`[[${fixed}]]`);
    expect(findingFile).toContain('What happened: it broke.');
    expect(buildPrompt(loadWorkflow().stages.get('breakit-review')!, review, prop(review, 'run'))).toContain(`git diff ${fixStart}..HEAD`);
  });

  it('a new attempt carries the stage on: from where the stage started, told what is done and what is not (the pilot, 12/15)', () => {
    const name = task('Beta 1');
    const { folder, run: first } = startBuild(name);
    const started = JSON.parse(fs.readFileSync(path.join(first, 'start.json'), 'utf8')).head;
    const work = w.commit(folder, 'page.txt', 'page\n', 'The work');
    fs.writeFileSync(path.join(first, 'end.json'), JSON.stringify({ reason: 'its turn cap' }));
    fs.writeFileSync(path.join(first, 'hooks.jsonl'), [
      JSON.stringify({ hook: 'stop', allow: false, unmet: ['C1 (command): nothing yet'] }),
      JSON.stringify({ hook: 'stop', allow: false, unmet: ['C6 (command): run-5 started before the last commit.'] }),
      JSON.stringify({ hook: 'guard', tool: 'Bash', allow: true }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(first, 'verdicts.jsonl'), [
      { at: '2026-12-23T18:12:44', id: 'C9', kind: 'judge', ok: false, why: 'the hand-over has no date' },
      { at: '2026-12-23T18:40:31', id: 'C1', kind: 'command', ok: true, why: '' },
      { at: '2026-12-23T18:40:31', id: 'C7', kind: 'judge', ok: false, why: '`showUp` has no test' },
      { at: '2026-12-23T18:40:31', id: 'C9', kind: 'judge', ok: true, why: '' },
    ].map((v) => JSON.stringify(v)).join('\n') + '\n');
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '' });
    const file = item(name).path;
    const set = (v: Record<string, unknown>): void => fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), v as never));
    set({ stage_state: 'pending', attempts: 1 });
    dispatchAgent(args(name));
    const second = prop(item(name), 'run');
    expect(second).not.toBe(first);
    expect(JSON.parse(fs.readFileSync(path.join(second, 'start.json'), 'utf8')).head).toBe(started);
    const told = fs.readFileSync(path.join(second, 'last-attempt.md'), 'utf8');
    expect(told).toContain('(its turn cap)');
    expect(told).toContain(`${started.slice(0, 9)}..HEAD`);
    expect(told).toContain('C6 (command): run-5 started before the last commit.');
    expect(told).not.toContain('C1 (command)');
    // What its judge failed last, which the Stop hook's list never has (Video W15, 12/23); not what an earlier round failed.
    expect(told).toContain('C7: `showUp` has no test');
    expect(told).not.toContain('the hand-over has no date');
    // Its run folder is new: a file wanted before a command (explore's plan) is written again before that command (12/20).
    expect(told).toContain(`Its run folder was \`${first}\`; yours is new.`);
    expect(told).toContain('write that file before any such command, even one that only checks what the last attempt left');
    expect(told).toContain(`none has passed on \`${work.slice(0, 9)}\``);
    // Blocked and put back by Mason, whose budgets start at 0: still the same stage, still carried on.
    set({ stage_state: 'pending', attempts: 3, blocked_reason: 'the build stage ended 3 times' });
    expect(clearPutBack()).toEqual([name]);
    expect(prop(item(name), 'attempts')).toBe('0');
    dispatchAgent(args(name));
    expect(JSON.parse(fs.readFileSync(path.join(prop(item(name), 'run'), 'start.json'), 'utf8')).head).toBe(started);
    // The next stage starts where it is.
    set({ stage: 'review', stage_state: 'pending', attempts: 0 });
    dispatchAgent(args(name));
    const review = prop(item(name), 'run');
    expect(JSON.parse(fs.readFileSync(path.join(review, 'start.json'), 'utf8')).head).toBe(work);
    expect(fs.existsSync(path.join(review, 'last-attempt.md'))).toBe(false);
    // A review out of rounds goes on at the fix, which starts afresh but is told why it was put back (Video W4, 12/23).
    set({ status: 'blocked', stage_state: 'pending', blocked_reason: 'the review found problems 4 times; the findings are open in its note' });
    putBack(parseArgs([name, '--reason', 'jump only in a file with an index']));
    dispatchAgent(args(name));
    expect(prop(item(name), 'stage')).toBe('fix');
    const fix = prop(item(name), 'run');
    expect(JSON.parse(fs.readFileSync(path.join(fix, 'start.json'), 'utf8')).head).toBe(work);
    const why = fs.readFileSync(path.join(fix, 'last-attempt.md'), 'utf8');
    expect(why).toContain('jump only in a file with an index');
    expect(why).not.toContain('An earlier attempt at this stage');
  });

  it("replaces a finding filed as the wrong kind, and sends an earlier run's undecided ones to triage too (the pilot's 12.4a, 12/15)", () => {
    const name = task('Beta 1');
    const { run } = startBuild(name);
    const body = path.join(w.root, 'arrow.md');
    const replay = path.join(w.root, 'arrow.mjs');
    fs.writeFileSync(body, 'What happened: an arrow key saved.');
    fs.writeFileSync(replay, '// replay');
    process.env.WST_STAGE = 'breakit';
    const record = (kind: string, title: string, ...more: string[]): string => withLock(() => recordFinding(args('--kind', kind, '--source', 'breakit', '--page', '/manage/events', '--element', 'field:status', '--title', title, '--body-file', body, '--replay', replay, ...more)));
    const wrong = record('friction', 'Arrowing saves');
    const right = record('bug', 'One arrow saves', '--replaces', wrong);
    expect(getFinding(wrong).props).toMatchObject({ status: 'dropped', decision: `duplicate of ${right}` });
    expect(getFinding(right).props).toMatchObject({ status: 'open', kind: 'bug' });
    expect(num(item(name), 'breakit_open')).toBe(1);
    expect(() => record('security', 'Again', '--replaces', wrong)).toThrow(/already decided/);
    // Blocked, then run again: the same finding is refused as already recorded, and still goes to triage.
    expect(() => record('bug', 'One arrow saves, again')).toThrow(/Already recorded/);
    const again = path.join(path.dirname(run), 'beta-1-breakit-2');
    fs.mkdirSync(again);
    fs.writeFileSync(path.join(again, 'breakit.md'), 'Nothing a user can reach changed.');
    const effect = EFFECTS.submitBreakit(item(name), args('--file', path.join(again, 'breakit.md')), again);
    expect(effect.due).toEqual([{ purpose: 'triage', findings: [right] }]);
  });

  it("corrects a finding's words more than once, and still refuses one that corrects nothing (Video AI A10, 12/25)", () => {
    const name = task('Beta 1');
    startBuild(name);
    const body = path.join(w.root, 'leave.md');
    fs.writeFileSync(body, 'Leaving drops what was typed.');
    process.env.WST_STAGE = 'breakit';
    const record = (element: string, ...more: string[]): string => withLock(() => recordFinding(args('--kind', 'friction', '--source', 'breakit', '--page', '/staff/plans', '--element', element, '--title', 'Leaving drops changes', '--body-file', body, ...more)));
    const first = record('link:back');
    const second = record('link:back', '--replaces', first);
    const third = record('link:back', '--replaces', second);
    const fourth = record('link:back', '--replaces', third);
    expect([first, second, third].map((f) => prop(getFinding(f), 'decision'))).toEqual([second, third, fourth].map((f) => `duplicate of ${f}`));
    expect(prop(getFinding(fourth), 'status')).toBe('open');
    expect(num(item(name), 'breakit_open')).toBe(1);
    expect(() => record('link:back')).toThrow(/Already recorded/);
    // Replacing another finding doesn't get past one that isn't in its line.
    const other = record('button:save');
    expect(() => record('link:back', '--replaces', other)).toThrow(/Already recorded/);
  });

  it('withdraws a finding the break-it stage recorded that is not one, so it goes to no triage (the booking page, 12/18)', () => {
    const name = task('Beta 1');
    const { run } = startBuild(name);
    const body = path.join(w.root, 'wrap.md');
    fs.writeFileSync(body, 'Each date wraps onto three lines.');
    process.env.WST_STAGE = 'breakit';
    const look = withLock(() => recordFinding(args('--kind', 'design', '--source', 'breakit', '--page', '/shop/service/1', '--element', 'page', '--title', 'Dates wrap', '--body-file', body)));
    const kept = withLock(() => recordFinding(args('--kind', 'friction', '--source', 'breakit', '--page', '/shop/service/1', '--element', 'button:next week', '--title', 'Next week is far', '--body-file', body)));
    expect(num(item(name), 'breakit_open')).toBe(2);
    expect(() => withdrawFinding(args(look))).toThrow(/--reason/);
    withLock(() => withdrawFinding(args(look, '--reason', 'a look that blocks nothing')));
    expect(getFinding(look).props).toMatchObject({ status: 'dropped' });
    expect(num(item(name), 'breakit_open')).toBe(1);
    expect(() => withdrawFinding(args(look, '--reason', 'again'))).toThrow(/already decided/);
    fs.writeFileSync(path.join(run, 'breakit.md'), 'One finding.');
    const effect = EFFECTS.submitBreakit(item(name), args('--file', path.join(run, 'breakit.md')), run);
    expect(effect.due).toEqual([{ purpose: 'triage', findings: [kept] }]);
  });

  it("withdraws an explore session's finding with no --source: its stage is the source (Explore persona 2, 12/20)", () => {
    const body = path.join(w.root, 'raw.md');
    const replay = path.join(w.root, 'raw.mjs');
    fs.writeFileSync(body, 'The toast shows the raw database error.');
    fs.writeFileSync(replay, '// replay');
    process.env.WST_STAGE = 'explore';
    const wrong = withLock(() => recordFinding(args('--kind', 'bug', '--persona', '2', '--source', 'explore', '--page', '/register', '--element', 'button:Register', '--title', 'Raw error', '--body-file', body, '--replay', replay)));
    withLock(() => withdrawFinding(args(wrong, '--reason', 'recorded again as security')));
    expect(getFinding(wrong).props).toMatchObject({ status: 'dropped' });
  });

  it("starts a stage's budgets again when Mason puts a blocked item back", () => {
    const name = task('Beta 1');
    const file = item(name).path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'active', stage: 'build', stage_state: 'pending', attempts: 3, judge_sendbacks: 2, gate_runs: 6 }));
    w.slot('a');
    expect(() => dispatchAgent(args(name))).toThrow(/used its 3 attempts/);
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { blocked_reason: 'the judge failed the build stage twice' }));
    dispatchAgent(args(name));
    expect(item(name).props).toMatchObject({ stage_state: 'running', attempts: 0, judge_sendbacks: 0, gate_runs: 0, blocked_reason: null });
  });

  it('refuses a duplicate of a finding that is itself dropped, so two findings never drop each other', () => {
    const a = finding('Wrong number', 'bug', '/list');
    const b = finding('Enter does nothing', 'friction', '/list/enter');
    withLock(() => applyTriageCalls(a, { fields: { OUTCOME: 'duplicate', DUPLICATE: `yes: ${b}` }, problems: [], calls: [`wst recordDecision --finding "${a}" --decision "duplicate"`] }));
    expect(getFinding(a).props).toMatchObject({ status: 'dropped' });
    expect(() => withLock(() => applyTriageCalls(b, { fields: { OUTCOME: 'duplicate', DUPLICATE: `yes: [[${a}]]` }, problems: [], calls: [`wst recordDecision --finding "${b}" --decision "duplicate"`] }))).toThrow(/itself dropped/);
    expect(getFinding(b).props).toMatchObject({ status: 'open' });
  });

  it("holds an app's item until the library item it depends on has merged", () => {
    const library = task('Beta 1 hw');
    const app = task('Beta 1', '--depends-on', library);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    // Built and waiting for Mason is enough in the same repo, not in another.
    set(library, { repo: '[[lib]]', status: 'for-you', stage: 'walkthrough', stage_state: 'done', branch: 'claude/lib/beta-1-hw' });
    expect(() => dispatchAgent(args(app))).toThrow(/waits for Beta 1 hw to merge: it's in lib/);
  });

  it('builds an app on the reviewed branch of its server_components half, and brings Mason both together (12/16, VAMP 2)', () => withSettingOff('sign_off_by_rule', () => {
    const library = path.join(w.root, 'library');
    w.git(w.root, 'clone', '--quiet', w.repo, library);
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'server_components.md'), note.replace(/^folder: .*$/m, `folder: ${JSON.stringify(library)}`).replace('short_name: ky', `short_name: hw\n${libraryProperties(['app'])}`.trimEnd()).replace(/^# app$/m, '# server_components'));
    w.git(library, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-hw');
    w.commit(library, 'csv.txt', 'csv\n', 'The library half');
    const tip = w.git(library, 'rev-parse', 'HEAD').trim();
    w.git(library, 'checkout', '--quiet', 'master');
    const half = task('Beta 1 hw');
    const app = task('Beta 1', '--depends-on', half);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(half, { repo: '[[server_components]]', status: 'active', stage: 'review', stage_state: 'running', branch: 'claude/hw/beta-1-hw' });
    expect(() => dispatchAgent(args(app))).toThrow(/waits for Beta 1 hw, in server_components, to be built and reviewed/);
    set(half, { status: 'for-you', stage: 'fix', stage_state: 'done', skipped_checks: ['breakit', 'walkthrough', 'design'] });
    expect(folderFor(item(half))).toBe('Active');
    expect(blockNotice({ at: '', item: half, key: 'noWebsite:run', text: '' }, new Date())).toBe('later');
    // An app item made from a finding waits for the half's merge (its replay must still fail on its base), so the half comes alone.
    set(app, { finding: '[[A finding]]' });
    expect(() => dispatchAgent(args(app, '--no-start'))).toThrow(/waits for Beta 1 hw, in server_components, to merge: it fixes a finding/);
    expect(waitsToBeBuiltOn(item(app), listItems())).toBe(true);
    expect(folderFor(item(half))).toBe('For you');
    set(app, { finding: '' });
    dispatchAgent(args(app, '--no-start'));
    expect(item(app).props).toMatchObject({ stage: 'build', honuware_branch: 'claude/hw/beta-1-hw', base: 'master' });
    const folder = slotPlace(getRepo('server_components'), prop(item(app), 'slot')).folder;
    expect(w.git(folder, 'rev-parse', 'HEAD').trim()).toBe(tip);
    expect(JSON.parse(fs.readFileSync(path.join(slotPlace(getRepo('app'), prop(item(app), 'slot')).folder, 'stream.json'), 'utf8'))).toMatchObject({ honuwareCoDev: true, repos: { server_components: folder } });
    set(app, { status: 'for-you', stage: 'design', stage_state: 'done', slot: '', holds: [] });
    expect(folderFor(item(half))).toBe('For you');
    expect(blockNotice({ at: '', item: half, key: 'noWebsite:run', text: '' }, new Date())).toBe('now');
    // Signed off, the app still waits for the library to merge; then its merge uses the pin.
    set(app, { signed_off: true });
    expect(() => dispatchAgent(args(app))).toThrow(/merges after what it's built on: Beta 1 hw/);
    set(half, { status: 'completed' });
    dispatchAgent(args(app, '--no-start'));
    expect(prop(item(app), 'stage')).toBe('merge');
    expect(prop(item(app), 'honuware_branch')).toBe('');
  }));

  it("waits to build an app on a library half that lacks what the app's main branch pins (12/22, the email-change fix)", () => {
    const library = path.join(w.root, 'library');
    w.git(w.root, 'clone', '--quiet', w.repo, library);
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'server_components.md'), note.replace(/^folder: .*$/m, `folder: ${JSON.stringify(library)}`).replace('short_name: ky', `short_name: hw\n${libraryProperties(['app'])}`.trimEnd()).replace(/^# app$/m, '# server_components'));
    w.git(library, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-hw');
    w.commit(library, 'csv.txt', 'csv\n', 'The library half');
    w.git(library, 'checkout', '--quiet', 'master');
    w.commit(library, 'merge_rules.h', 'rules\n', 'A function the app now calls');
    const pin = w.git(library, 'rev-parse', 'HEAD').trim();
    w.commit(w.repo, 'CMakeLists.txt', `set(APP_HONUWARE_PIN ${pin})\n`, 'The app is pinned past the library half');
    const half = task('Beta 1 hw');
    const app = task('Beta 1', '--depends-on', half);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(half, { repo: '[[server_components]]', status: 'for-you', stage: 'fix', stage_state: 'done', branch: 'claude/hw/beta-1-hw', base: 'master' });
    expect(() => dispatchAgent(args(app, '--no-start'))).toThrow(new RegExp(`lacks ${pin.slice(0, 7)}: master pins it\\. Beta 1 hw needs a restack onto master first`));
    expect(prop(item(app), 'stage')).toBe('');
    // Restacked onto the library's master, the half has the pin, and the app builds on it.
    w.git(library, 'checkout', '--quiet', 'claude/hw/beta-1-hw');
    w.git(library, 'rebase', '--quiet', 'master');
    w.git(library, 'checkout', '--quiet', 'master');
    dispatchAgent(args(app, '--no-start'));
    expect(item(app).props).toMatchObject({ stage: 'build', honuware_branch: 'claude/hw/beta-1-hw' });
  });

  it("builds an item stacked on a co-dev item on that item's library branch too (12/17, VAMP 5)", () => {
    const library = path.join(w.root, 'library');
    w.git(w.root, 'clone', '--quiet', w.repo, library);
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'server_components.md'), note.replace(/^folder: .*$/m, `folder: ${JSON.stringify(library)}`).replace('short_name: ky', `short_name: hw\n${libraryProperties(['app'])}`.trimEnd()).replace(/^# app$/m, '# server_components'));
    w.git(library, 'checkout', '--quiet', '-b', 'claude/hw/beta-1-hw');
    w.commit(library, 'csv.txt', 'csv\n', 'The library half');
    w.git(library, 'checkout', '--quiet', 'master');
    w.git(w.repo, 'branch', 'claude/ky/beta-1');
    const lower = task('Beta 1');
    const upper = task('Beta 2', '--depends-on', lower);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(lower, { status: 'for-you', stage: 'design', stage_state: 'done', branch: 'claude/ky/beta-1', honuware_branch: 'claude/hw/beta-1-hw' });
    dispatchAgent(args(upper, '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'build', base: 'claude/ky/beta-1', honuware_branch: 'claude/hw/beta-1-hw' });
  });

  it('builds an item on the merged library half its base still lacks in its pin, while that base merges (12/23, Page Content on Video W3)', () => {
    const library = path.join(w.root, 'library');
    w.git(w.root, 'clone', '--quiet', w.repo, library);
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'server_components.md'), note.replace(/^folder: .*$/m, `folder: ${JSON.stringify(library)}`).replace('short_name: ky', `short_name: hw\n${libraryProperties(['app'])}`.trimEnd()).replace(/^# app$/m, '# server_components'));
    const old = w.git(library, 'rev-parse', 'HEAD').trim();
    w.commit(library, 'video.h', 'video\n', 'The library half, merged');
    const merged = w.git(library, 'rev-parse', 'HEAD').trim();
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/beta-1');
    w.commit(w.repo, 'CMakeLists.txt', `set(APP_HONUWARE_PIN ${old})\n`, 'The base, on the old pin');
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/pinned');
    w.commit(w.repo, 'CMakeLists.txt', `set(APP_HONUWARE_PIN ${merged})\n`, 'Moves the pin itself');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    const half = task('Beta 1 hw');
    const lower = task('Beta 1', '--depends-on', half);
    const upper = task('Beta 2', '--depends-on', lower);
    const pinned = task('Beta 3', '--depends-on', lower);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(half, { repo: '[[server_components]]', status: 'completed', branch: 'claude/hw/beta-1-hw', merge_commit: merged });
    set(lower, { status: 'active', stage: 'merge', stage_state: 'running', branch: 'claude/ky/beta-1', honuware_branch: '', slot: '', holds: [] });
    dispatchAgent(args(upper, '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'build', base: 'claude/ky/beta-1', honuware_branch: 'claude/hw/beta-1-hw' });
    // The half's branch is gone with its merge, so the library's slot is on its main branch.
    expect(w.git(slotPlace(getRepo('server_components'), prop(item(upper), 'slot')).folder, 'rev-parse', 'HEAD').trim()).toBe(merged);
    // One whose own branch pins the merged library is built with its pin.
    set(pinned, { status: 'active', stage: 'build', stage_state: 'pending', branch: 'claude/ky/pinned', base: 'claude/ky/beta-1' });
    dispatchAgent(args(pinned, '--no-start'));
    expect(prop(item(pinned), 'honuware_branch')).toBe('');
  });

  it("puts the library's slot on the app's own pin once the half has merged, unless that lacks a half (12/23, the cart's pay bar)", () => {
    const library = path.join(w.root, 'library');
    w.git(w.root, 'clone', '--quiet', w.repo, library);
    const note = fs.readFileSync(path.join(w.vault, 'Repos', 'app.md'), 'utf8');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'server_components.md'), note.replace(/^folder: .*$/m, `folder: ${JSON.stringify(library)}`).replace('short_name: ky', `short_name: hw\n${libraryProperties(['app'])}`.trimEnd()).replace(/^# app$/m, '# server_components'));
    const first = w.commit(library, 'one.h', 'one\n', 'The first half, merged');
    const second = w.commit(library, 'two.h', 'two\n', 'The second half, merged');
    const newest = w.commit(library, 'request_fields.h', 'later\n', 'What the app on the older pin does not compile with');
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/beta-1');
    w.commit(w.repo, 'CMakeLists.txt', `set(APP_HONUWARE_PIN ${first})\n`, 'On the pin with the first half');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    const base = w.git(w.repo, 'rev-parse', 'HEAD').trim();
    const one = task('Beta 1 hw');
    const two = task('Beta 2 hw');
    const app = task('Beta 1', '--depends-on', one);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(one, { repo: '[[server_components]]', status: 'completed', branch: 'claude/hw/beta-1-hw', merge_commit: first });
    set(two, { repo: '[[server_components]]', status: 'completed', branch: 'claude/hw/beta-2-hw', merge_commit: second });
    const placed = (...how: string[]): string => {
      set(app, { status: 'active', stage: 'fix', stage_state: 'pending', branch: 'claude/ky/beta-1', base: 'master', base_commit: base, honuware_branch: 'claude/hw/beta-1-hw', slot: '', holds: [], run: '', restacks_today: 0 });
      dispatchAgent(args(app, ...how, '--no-start'));
      return w.git(slotPlace(getRepo('server_components'), prop(item(app), 'slot')).folder, 'rev-parse', 'HEAD').trim();
    };
    expect(placed()).toBe(first);
    // It also builds on a half its pin hasn't got: the library's main branch, as before.
    set(app, { depends_on: [`[[${one}]]`, `[[${two}]]`] });
    expect(placed()).toBe(newest);
    // A restack is built on what its new base pins, not on what its branch still does.
    w.commit(w.repo, 'CMakeLists.txt', `set(APP_HONUWARE_PIN ${second})\n`, 'The pin moves on');
    expect(placed('--stage', 'restack')).toBe(second);
  });

  it("refuses a base other than the unmerged same-repo item's branch it builds on (12/21, VAMP 26)", () => {
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/beta-1');
    w.commit(w.repo, 'lower.txt', 'lower\n', 'The lower item');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    const lower = task('Beta 1');
    const upper = task('Beta 2', '--depends-on', lower);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(lower, { status: 'active', stage: 'design-fix', stage_state: 'running', branch: 'claude/ky/beta-1', slot: '', holds: [] });
    expect(() => dispatchAgent(args(upper, '--base', 'master', '--no-start'))).toThrow(/its base is claude\/ky\/beta-1, not master/);
    expect(prop(item(upper), 'branch')).toBe('');
    dispatchAgent(args(upper, '--base', 'claude/ky/beta-1', '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'build', base: 'claude/ky/beta-1' });
  });

  it('waits to build on two unmerged same-repo items until one has merged, then builds on the other (12/21, VAMP 21)', () => {
    for (const b of ['claude/ky/beta-1', 'claude/ky/beta-2']) {
      w.git(w.repo, 'checkout', '--quiet', '-b', b, 'master');
      w.commit(w.repo, `${b.slice(-6)}.txt`, 'x\n', `The ${b} item`);
    }
    w.git(w.repo, 'checkout', '--quiet', 'master');
    const one = task('Beta 1');
    const two = task('Beta 2');
    const upper = task('Beta 3', '--depends-on', one, '--depends-on', two);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(one, { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/ky/beta-1', slot: '', holds: [] });
    set(two, { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/ky/beta-2', slot: '', holds: [] });
    expect(() => dispatchAgent(args(upper, '--no-start'))).toThrow(/waits for Beta 1 or Beta 2 to merge/);
    expect(prop(item(upper), 'branch')).toBe('');
    // Beta 1 is merged but still at its CI, so not completed: the build goes on the one still unmerged.
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Beta 1', 'claude/ky/beta-1');
    set(one, { status: 'active', stage: 'ci', stage_state: 'pending' });
    // Beta 2's branch left the main branch before that and hasn't Beta 1's work, so neither base has both.
    expect(() => dispatchAgent(args(upper, '--no-start'))).toThrow(/waits for Beta 2 to merge: it also builds on Beta 1, merged into master/);
    expect(prop(item(upper), 'branch')).toBe('');
    // Once its branch has it, the build goes on Beta 2.
    w.git(w.repo, 'checkout', '--quiet', 'claude/ky/beta-2');
    w.git(w.repo, 'merge', '--quiet', '--no-edit', 'master');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    dispatchAgent(args(upper, '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'build', base: 'claude/ky/beta-2' });
  });

  it("doesn't go on with a build put back on a base without what has merged, until it's restacked (12/23, Helpdesk S)", () => {
    for (const b of ['claude/ky/beta-1', 'claude/ky/beta-2']) {
      w.git(w.repo, 'checkout', '--quiet', '-b', b, 'master');
      w.commit(w.repo, `${b.slice(-6)}.txt`, 'x\n', `The ${b} item`);
    }
    const under = w.git(w.repo, 'rev-parse', 'HEAD').trim();
    w.git(w.repo, 'branch', 'claude/ky/beta-3');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Beta 1', 'claude/ky/beta-1');
    const merged = w.git(w.repo, 'rev-parse', 'HEAD').trim();
    w.git(w.repo, 'branch', '--quiet', '-D', 'claude/ky/beta-1');
    const one = task('Beta 1');
    const two = task('Beta 2');
    const upper = task('Beta 3', '--depends-on', one, '--depends-on', two);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(one, { status: 'completed', branch: 'claude/ky/beta-1', merge_commit: merged, slot: '', holds: [] });
    set(two, { status: 'active', stage: 'merge', stage_state: 'running', signed_off: true, branch: 'claude/ky/beta-2', slot: '', holds: [] });
    set(upper, { status: 'active', stage: 'build', stage_state: 'pending', branch: 'claude/ky/beta-3', base: 'claude/ky/beta-2', base_commit: under });
    expect(() => dispatchAgent(args(upper, '--no-start'))).toThrow(/waits for Beta 2 to merge: it also builds on Beta 1/);
    // Nor is it restacked onto that base's new tip, which still hasn't it.
    expect(() => dispatchAgent(args(upper, '--stage', 'restack', '--base', 'claude/ky/beta-2', '--no-start'))).toThrow(/waits for Beta 2 to merge/);
    expect(prop(item(upper), 'stage_state')).toBe('pending');
    // Beta 2 has merged: the restack onto the main branch starts, and the build goes on after it, its code changed or not.
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Beta 2', 'claude/ky/beta-2');
    set(two, { status: 'completed' });
    dispatchAgent(args(upper, '--stage', 'restack', '--base', 'master', '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'restack', base: 'master', resume_stage: 'build' });
    for (const changed of ['true', 'false']) expect(EFFECTS.submitRestack(item(upper), args('--code-changed', changed), '').values).toMatchObject({ stage: 'build', stage_state: 'pending' });
  });

  it('builds on the main branch once both its same-repo items have merged, one still at its CI with its branch deleted (12/22, VAMP 21)', () => {
    for (const b of ['claude/ky/beta-1', 'claude/ky/beta-2']) {
      w.git(w.repo, 'checkout', '--quiet', '-b', b, 'master');
      w.commit(w.repo, `${b.slice(-6)}.txt`, 'x\n', `The ${b} item`);
    }
    w.git(w.repo, 'checkout', '--quiet', 'master');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Beta 1', 'claude/ky/beta-1');
    w.git(w.repo, 'merge', '--quiet', '--no-ff', '-m', 'Beta 2', 'claude/ky/beta-2');
    const merge2 = w.git(w.repo, 'rev-parse', 'HEAD').trim();
    w.git(w.repo, 'branch', '--quiet', '-D', 'claude/ky/beta-2');
    const one = task('Beta 1');
    const two = task('Beta 2');
    const upper = task('Beta 3', '--depends-on', one, '--depends-on', two);
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    set(one, { status: 'completed', branch: 'claude/ky/beta-1', slot: '', holds: [] });
    set(two, { status: 'active', stage: 'ci', stage_state: 'pending', signed_off: true, branch: 'claude/ky/beta-2', merge_commit: merge2, pushed_commit: merge2, slot: '', holds: [] });
    dispatchAgent(args(upper, '--no-start'));
    expect(item(upper).props).toMatchObject({ stage: 'build', base: 'master' });
  });

  it("refuses 'waits for Mason' for a signed-off item with nothing open: it's the merge's (12/21, VAMP 26)", () => {
    const name = task('Beta 1');
    const set = (v: Record<string, unknown>): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), v as never)));
    set({ status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true });
    expect(() => recordDecision(args('--item', name, '--waiting', 'waits for Mason (review)'))).toThrow(/--stage merge/);
    expect(recordDecision(args('--item', name, '--waiting', 'signed off; merges after Beta 2'))[0]).toMatch(/merges after Beta 2/);
    set({ signed_off: false });
    expect(recordDecision(args('--item', name, '--waiting', 'waits for Mason (review)'))[0]).toMatch(/waits for Mason/);
  });

  it("doesn't record an item that has reached Mason as still waiting for its design batch (Helpdesk 6e, 12/31)", () => {
    const name = task('Beta 1');
    const set = (v: Record<string, unknown>): void => withLock(() => writeText(item(name).path, setProperties(fs.readFileSync(item(name).path, 'utf8'), v as never)));
    const say = (reason: string): string[] => recordDecision(args('--item', name, '--waiting', reason));
    const request = 'waits for the design request (sent once its screenshot batches are in)';
    set({ status: 'waiting-batch', stage: 'design', stage_state: 'done' });
    expect(say(request)[0]).toMatch(/design request/);
    set({ status: 'for-you', waiting: '', waiting_since: '' });
    for (const reason of [request, 'waits for the design recheck', 'waits for triage of 2 finding(s)']) expect(() => say(reason)).toThrow(/it's for-you/);
    expect(item(name).props.waiting || '').toBe('');
    expect(say('waits for Mason')[0]).toMatch(/waits for Mason/);
  });

  it('replays a break-it finding in the slot break it ran in, unless another item has taken it since', () => {
    const name = task('Beta 1');
    const folder = w.slot('a');
    const run = path.join(w.root, 'run-breakit');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ stage: 'breakit', item: name, cwd: folder }));
    const set = (n: string, v: Record<string, unknown>): void => withLock(() => writeText(item(n).path, setProperties(fs.readFileSync(item(n).path, 'utf8'), v as never)));
    // Its closer let the slot go (detached where it was): the slot is still at the build it tested.
    set(name, { run, slot: '', holds: [] });
    expect(replaySlot(item(name))).toBe(folder);
    set(task('Beta 2'), { slot: 'a', holds: ['slot:a'] });
    expect(replaySlot(item(name))).toBe('');
    // Then it takes a free slot, and waits when there's none: never one an item is working in.
    expect(spareSlot('app')).toBeNull();
    const b = w.slot('b');
    expect(spareSlot('app')).toBe(b);
    set(task('Beta 3'), { slot: 'b', holds: ['slot:b'] });
    expect(spareSlot('app')).toBeNull();
    // The merges' slot, once it's made and while no merge has it; and no merge starts in it under a replay (12/17).
    const c = w.slot('c');
    expect(spareSlot('app')).toBe(c);
    w.git(w.repo, 'branch', 'claude/app/signed');
    const signed = task('Signed');
    set(signed, { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, branch: 'claude/app/signed', base: 'master' });
    const before = tickFingerprint();
    const marks = path.join(w.state, 'batches', 'replays');
    fs.mkdirSync(marks, { recursive: true });
    fs.writeFileSync(path.join(marks, 'x.json'), JSON.stringify({ pid: process.ppid, slot: c }));
    expect(tickFingerprint()).not.toBe(before);
    expect(() => dispatchAgent(args(signed))).toThrow(/No free slot/);
    fs.rmSync(path.join(marks, 'x.json'));
    dispatchAgent(args(signed));
    expect(prop(item(signed), 'slot')).toBe('c');
    expect(spareSlot('app')).toBeNull();
  });

  it('starts no item in a slot a replay is in, and no second replay there (12/22, slot f)', () => {
    const name = task('Beta 1');
    const a = w.slot('a');
    const marks = path.join(w.state, 'batches', 'replays');
    fs.mkdirSync(marks, { recursive: true });
    const mark = path.join(marks, 'x.json');
    fs.writeFileSync(mark, JSON.stringify({ pid: process.ppid, slot: a }));
    expect(freeSlotsFor(item(name), [item(name)])).not.toContain('a');
    expect(spareSlot('app')).not.toBe(a);
    expect(() => dispatchAgent(args(name, '--slot', 'a', '--no-start'))).toThrow(/taken by a finding's replay/);
    fs.rmSync(mark);
    expect(freeSlotsFor(item(name), [item(name)])).toContain('a');
    expect(spareSlot('app')).toBe(a);
    dispatchAgent(args(name, '--slot', 'a', '--no-start'));
    expect(prop(item(name), 'slot')).toBe('a');
  });

  it('leaves the finding open, and goes on, when the kernel refuses a triage answer\'s call', () => {
    // Its replay errored, so `reproduced` is blank: the rules still give "new work item", and createTask refuses.
    const name = finding('Pay twice');
    const text = [`FINDING: ${name}`, 'REPRODUCED: reproduced', 'DUPLICATE: no', 'PART OF THE ITEM: not applicable', 'PART WHY: an explore finding', 'SIGNIFICANT: not applicable', 'SIGNIFICANT WHY: an explore finding', 'OUTCOME: new work item', 'PRIORITY: 1 Urgent', 'TELL: no', 'CALLS:', 'wst createTask --repo app', `wst recordDecision --finding "${name}" --decision "new work item"`].join('\n');
    const record = { id: 'batch-refused', requests: [{ custom_id: 'f1', finding: name }] } as unknown as BatchRecord;
    const answer = { custom_id: 'f1', ok: true, text } as Answer;
    expect(() => withLock(() => writeTriageAnswers(record, new Map([['f1', answer]])))).not.toThrow();
    expect(getFinding(name).props).toMatchObject({ status: 'open' });
    expect(listItems().some((i) => prop(i, 'finding') === `[[${name}]]`)).toBe(false);
    const log = fs.readFileSync(path.join(batchesDir(), 'batch-refused', 'triage.jsonl'), 'utf8');
    expect(JSON.parse(log)).toMatchObject({ finding: name, ok: false, why: expect.stringMatching(/counts only once `wst replay` says reproduced/) });
  });

  it("gives triage the break-it run's page list while a later stage runs (the pilot, 12/15)", () => {
    const name = task('Beta 1');
    const run = (n: string, surface = ''): string => {
      const dir = path.join(process.env.WORKSTATION_TOOLS_STATE!, 'runs', '2026-12-15', n);
      fs.mkdirSync(dir, { recursive: true });
      if (surface) fs.writeFileSync(path.join(dir, 'surface.md'), surface);
      return dir;
    };
    const file = item(name).path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { run: run('beta-1-breakit-fix-1'), user_surface: 2 }));
    expect(surfaceOf(item(name))).toBe('(the item reported 2 user surface)');
    run('beta-1-breakit-9', '- page /old');
    run('beta-1-breakit-10', '- page /manage/events');
    run('beta-10-breakit-11', '- page /another-item');
    expect(surfaceOf(item(name))).toBe('- page /manage/events');
  });

  it("makes a break-it finding's work item depend on the item it was found in, whose branch has the code", () => {
    const name = task('Beta 1');
    const body = path.join(w.root, 'small.md');
    fs.writeFileSync(body, 'What happened: it said saved.');
    Object.assign(process.env, { WST_ITEM: name, WST_STAGE: 'breakit' });
    const found = withLock(() => recordFinding(args('--kind', 'friction', '--source', 'breakit', '--page', '/list', '--title', 'said saved', '--body-file', body)));
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '' });
    const made = withLock(() => createTask(args('--finding', found)));
    expect(item(made).props).toMatchObject({ depends_on: [`[[${name}]]`] });
    // One found on the main branch depends on nothing.
    const explored = withLock(() => createTask(args('--finding', finding('Elsewhere', 'friction', '/other'), '--repo', 'app')));
    expect(item(explored).props.depends_on ?? []).toEqual([]);
  });

  it('asks once more for a triage answer that was cut off, sets the priority itself, and holds the item meanwhile (the pilot, 12/15)', () => {
    const name = task('Beta 1');
    const body = path.join(w.root, 'saved.md');
    fs.writeFileSync(body, 'What happened: it said saved.');
    Object.assign(process.env, { WST_ITEM: name, WST_STAGE: 'breakit' });
    const record = (title: string): string => withLock(() => recordFinding(args('--kind', 'friction', '--source', 'breakit', '--page', `/${title}`, '--title', title, '--body-file', body)));
    const good = record('good');
    const cut = record('cut');
    Object.assign(process.env, { WST_ITEM: '', WST_STAGE: '' });
    const text = (f: string): string => [`FINDING: ${f}`, 'REPRODUCED: not applicable', 'DUPLICATE: no', 'PART OF THE ITEM: yes', 'PART WHY: the page is listed', 'SIGNIFICANT: no', 'SIGNIFICANT WHY: one line', 'OUTCOME: fix in the item', 'PRIORITY: 4 Low', 'TELL: no', 'CALLS:', `wst recordDecision --finding "${f}" --decision "fix in the item"`].join('\n');
    const batch = (id: string, findings: string[], answers: string[]): void => {
      const rec = { id, purpose: 'triage', item: name, state: 'in', sent: '2026-12-15T07:26:23', resends: 0, requests: findings.map((finding, i) => ({ custom_id: `t${i}`, finding })) } as unknown as BatchRecord;
      fs.mkdirSync(batchesDir(), { recursive: true });
      fs.writeFileSync(path.join(batchesDir(), `${id}.json`), JSON.stringify(rec));
      withLock(() => writeTriageAnswers(rec, new Map(answers.map((t, i) => [`t${i}`, { custom_id: `t${i}`, ok: true, text: t } as Answer]))));
    };
    batch('msgbatch_one', [good, cut], [text(good), text(cut).slice(0, 150)]);
    // A work item's priority on a fix in the item is put right, not refused.
    expect(prop(getFinding(good), 'decision')).toBe('fixed in the item');
    expect(prop(getFinding(cut), 'decision')).toBe('');
    expect(dueRequests().map((d) => d.due)).toMatchObject([{ purpose: 'triage', item: name, findings: [cut] }]);
    const file = item(name).path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'waiting-batch', stage: 'breakit', stage_state: 'done', batches: ['msgbatch_one'] }));
    withLock(() => advanceWaiting(new Date(), []));
    expect(prop(item(name), 'status')).toBe('waiting-batch');
    // The second bad answer is the last: it stays open for Mason, and the item goes on.
    for (const d of dueRequests()) fs.rmSync(d.file);
    batch('msgbatch_two', [cut], ['FINDING: cut']);
    expect(dueRequests()).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toContain(`Triage of [[${cut}]] was refused`);
    withLock(() => advanceWaiting(new Date(), []));
    expect(item(name).props).toMatchObject({ status: 'active', stage: 'breakit-fix', stage_state: 'pending' });
  });

  it("makes a work item at the kind's priority, linked both ways, up to the night cap", () => {
    const name = finding('Pay twice');
    expect(() => withLock(() => createTask(args('--finding', name, '--repo', 'app')))).toThrow(/counts only once `wst replay` says reproduced/);
    reproduced(name);
    const made = withLock(() => createTask(args('--finding', name, '--repo', 'app')));
    expect(item(made).props).toMatchObject({ priority: '1 Urgent', finding: `[[${name}]]` });
    expect(getFinding(name).props).toMatchObject({ work_item: `[[${made}]]`, status: 'queued', decision: 'new work item' });
    expect(readStatus()).toMatchObject({ findings_night: nightOf(), findings_items_tonight: 1 });

    writeText(path.join(w.vault, 'Status.md'), setProperties(fs.readFileSync(path.join(w.vault, 'Status.md'), 'utf8'), { findings_items_tonight: 10 }));
    const held = finding('Another', 'friction', '/my/classes');
    let code = 0;
    try {
      withLock(() => createTask(args('--finding', held, '--repo', 'app')));
    } catch (e) {
      code = (e as Refusal).code;
    }
    expect(code).toBe(3);
    expect(getFinding(held).props).toMatchObject({ status: 'waiting-night-cap' });
    const security = finding('Other member', 'security', '/my/account');
    reproduced(security);
    expect(() => withLock(() => createTask(args('--finding', security, '--repo', 'app')))).not.toThrow();
    expect(fs.readFileSync(path.join(w.state, 'outbox.jsonl'), 'utf8')).toMatch(/Security finding on \/my\/account/);
  });

  it("counts tonight's work items only: a full night long ago holds nothing (12/22: 12/15's ten held 65 findings for a week)", () => {
    const status = path.join(w.vault, 'Status.md');
    writeText(status, setProperties(fs.readFileSync(status, 'utf8'), { findings_night: '2026-12-01', findings_items_tonight: 10 }));
    expect(madeTonight()).toBe(0);
    const name = finding('Pay twice');
    reproduced(name);
    const text = [`FINDING: ${name}`, 'REPRODUCED: reproduced', 'DUPLICATE: no', 'PART OF THE ITEM: not applicable', 'PART WHY: an explore finding', 'SIGNIFICANT: not applicable', 'SIGNIFICANT WHY: an explore finding', 'OUTCOME: new work item', 'PRIORITY: 1 Urgent', 'TELL: no', 'CALLS:', 'wst createTask --repo app', `wst recordDecision --finding "${name}" --decision "new work item"`].join('\n');
    const file = getFinding(name).path;
    fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { source: 'explore' }));
    const record = { id: 'batch-new-night', requests: [{ custom_id: 'f1', finding: name }] } as unknown as BatchRecord;
    withLock(() => writeTriageAnswers(record, new Map([['f1', { custom_id: 'f1', ok: true, text } as Answer]])));
    expect(getFinding(name).props).toMatchObject({ status: 'queued', decision: 'new work item' });
  });

  it('brings held findings back once a night: bugs first, within the room left, and none whose item is unfinished', () => {
    const hold = (name: string, props: Record<string, string> = {}): string => {
      const file = getFinding(name).path;
      fs.writeFileSync(file, setProperties(fs.readFileSync(file, 'utf8'), { status: 'waiting-night-cap', decision: 'waiting for the night cap', related_item: '', ...props }));
      return name;
    };
    writeItemNote(w, 'Beta 8', { status: 'completed', stage: 'ci', stage_state: 'done' }, 'Active');
    writeItemNote(w, 'Beta 9', { status: 'active', stage: 'breakit-fix', stage_state: 'running' }, 'Active');
    const friction = hold(finding('A friction', 'friction', '/a'));
    const other = hold(finding('B friction', 'friction', '/b'));
    const bug = hold(finding('Z bug', 'bug', '/z'), { related_item: '[[Beta 8]]' });
    const busy = hold(finding('A busy bug', 'bug', '/busy'), { related_item: '[[Beta 9]]' });
    const status = path.join(w.vault, 'Status.md');
    writeText(status, setProperties(fs.readFileSync(status, 'utf8'), { findings_night: nightOf(), findings_items_tonight: 8 }));

    expect(withLock(() => releaseHeld())).toEqual(['2 finding(s) the night cap held go to triage again']);
    expect(dueRequests().map((d) => d.due)).toMatchObject([{ purpose: 'triage', item: '', findings: [bug, friction] }]);
    expect([prop(getFinding(bug), 'status'), prop(getFinding(bug), 'decision')]).toEqual(['open', '']);
    for (const n of [other, busy]) expect(prop(getFinding(n), 'status')).toBe('waiting-night-cap');
    // Once a night, however often the tick runs; the next night the rest come back, but never the busy item's.
    expect(withLock(() => releaseHeld())).toEqual([]);
    const tomorrow = new Date(Date.now() + 24 * 3_600_000);
    expect(withLock(() => releaseHeld(tomorrow))).toEqual(['1 finding(s) the night cap held go to triage again']);
    expect(prop(getFinding(other), 'status')).toBe('open');
    expect(prop(getFinding(busy), 'status')).toBe('waiting-night-cap');
  });
});

describe('the Stop hook', () => {
  it('lets a session that is not a stage stop', () => {
    expect(stopHook('{}')).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('keeps a stage going while a criterion is unmet, naming it and the closer', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    fs.writeFileSync(path.join(folder, 'greeting.txt'), 'uncommitted\n');
    const r = stopHook(JSON.stringify({ stop_hook_active: false }));
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toMatch(/C3 \(command\): `git status --porcelain --untracked-files=no` printed/);
    expect(out.reason).toMatch(/call `wst requestReview`/);
  });

  it('keeps it going when everything is met but the closer was not called, and lets it stop after', () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    expect(JSON.parse(stopHook('{}').stdout).reason).toMatch(/isn't closed: call `wst requestReview`/);
    close('requestReview', args());
    expect(stopHook('{}').stdout).toBe('');
    expect(list(item('Beta 1'), 'holds')).toEqual(['slot:a']);
  });
});

describe('the next stage at once (Mason, 12/18)', () => {
  it('goes on in its slot whatever waits: a started item keeps it until For you (Mason, 12/22)', async () => {
    const { chainable } = await import('./tick.ts');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'design-fix', stage_state: 'pending', slot: 'a', holds: ['slot:a'], base: 'master', priority: '5 Someday' }, 'Active');
    writeItemNote(w, 'Beta 3', { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'], base: 'master' }, 'Active');
    writeItemNote(w, 'Beta 2', { status: 'queued', priority: '1 Urgent' });
    expect(chainable(listItems()).map((i) => i.name)).toEqual(['Beta 1']);
  });

  it('keeps the slot while a batch is out, and gives it back for good once the design fixes are in', async () => {
    const { keepsItsSlot } = await import('./closers.ts');
    expect(keepsItsSlot({ status: 'waiting-batch', stage: 'breakit', stage_state: 'done' })).toBe(true);
    expect(keepsItsSlot({ status: 'waiting-batch', stage: 'design', stage_state: 'done' })).toBe(true);
    expect(keepsItsSlot({ status: 'waiting-batch', stage: 'design', stage_state: 'done', design_fix_rounds: 1 })).toBe(false);
    expect(keepsItsSlot({ status: 'active', stage: 'review', stage_state: 'pending' })).toBe(true);
    expect(keepsItsSlot({ status: 'active', stage: 'ci', stage_state: 'pending' })).toBe(false);
    for (const status of ['for-you', 'blocked', 'waiting-decision', 'option-ready']) expect(keepsItsSlot({ status, stage: 'build', stage_state: 'pending' })).toBe(false);
    await withSettingOff('hold_slot_until_for_you', () => expect(keepsItsSlot({ status: 'waiting-batch', stage: 'breakit', stage_state: 'done' })).toBe(false));
  });

  it("starts the pending stage of an item in its own slot, with what's already known in its run", async () => {
    const { chainable, chainStages } = await import('./tick.ts');
    task('Beta 1');
    task('Beta 2');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    close('requestReview', args());
    for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
    expect(chainable(listItems()).map((i) => i.name)).toEqual(['Beta 1']);
    expect(chainStages()).toEqual(["Beta 1's review started at once"]);
    const it = item('Beta 1');
    expect(it.props).toMatchObject({ stage: 'review', stage_state: 'running', slot: 'a' });
    const known = fs.readFileSync(path.join(prop(it, 'run'), 'known-issues.md'), 'utf8');
    expect(known).toContain('- [[Beta 2]]');
    expect(known).not.toContain('[[Beta 1]]');
    expect(chainable(listItems())).toEqual([]);
  });

  it('takes the slot of one that waits for the branch under it, for one that has none (12/23, Helpdesk 7, 10 and 11)', async () => {
    const { releaseIdleSlots } = await import('./tick.ts');
    const on = (name: string, props: Record<string, unknown>): void => {
      writeItemNote(w, name, { status: 'active', stage_state: 'pending', base: 'master', ...props }, 'Active');
    };
    // Under waits for nobody but has no slot; Upper's branch stands on Under's, which has a restack to do first.
    on('Under', { stage: 'build', branch: 'claude/app/under', base: 'claude/app/gone', base_commit: 'abc' });
    on('Upper', { stage: 'review', branch: 'claude/app/upper', base: 'claude/app/under', base_commit: 'abc', depends_on: ['[[Under]]'], slot: 'a', holds: ['slot:a'] });
    on('Busy', { stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'] });
    expect(releaseIdleSlots(true)).toEqual(['Upper would give slot a back for Under: it waits for the branch under it']);
    expect(prop(item('Upper'), 'slot')).toBe('a');
    // A restack running somewhere is minutes from letting it go on: it keeps the slot.
    on('Busy', { stage: 'restack', stage_state: 'running', slot: 'b', holds: ['slot:b'] });
    expect(releaseIdleSlots()).toEqual([]);
    // A slot free already: nothing is taken.
    on('Busy', { stage: 'build', stage_state: 'pending' , not_before: '2099-01-01T00:00:00' });
    expect(releaseIdleSlots()).toEqual([]);
    on('Busy', { stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'] });
    expect(releaseIdleSlots()).toHaveLength(1);
    expect(item('Upper').props).toMatchObject({ status: 'active', stage: 'review', stage_state: 'pending' });
    expect(prop(item('Upper'), 'slot')).toBe('');
    // One that can go on in its slot keeps it, whatever waits.
    on('Upper', { stage: 'review', slot: 'a', holds: ['slot:a'] });
    expect(releaseIdleSlots()).toEqual([]);
  });

  it('puts waiting items in the free slots itself, the best first, and stops when they are full (12/22)', async () => {
    const { fillable, fillSlots } = await import('./tick.ts');
    writeItemNote(w, 'Someday', { priority: '5 Someday' });
    writeItemNote(w, 'Normal', { priority: '3 Normal' });
    writeItemNote(w, 'Needed by urgent', { priority: '4 Low' });
    writeItemNote(w, 'Urgent', { priority: '1 Urgent', depends_on: ['[[Needed by urgent]]'] });
    const names = (): string[] => fillable(listItems()).map((i) => i.name);
    // Urgent waits for what it's built on, which goes first for it.
    expect(names()).toEqual(['Needed by urgent', 'Normal', 'Someday']);
    await withSettingOff('kernel_fills_slots', () => expect(fillSlots()).toEqual([]));
    expect(fillSlots(true)).toEqual(["would put Needed by urgent's build in a free slot", "would put Normal's build in a free slot", "would put Someday's build in a free slot"]);
    expect(item('Needed by urgent').props.status).toBe('queued');
    expect(fillSlots()).toEqual(["Needed by urgent's build took a free slot", "Normal's build took a free slot"]);
    expect(item('Needed by urgent').props).toMatchObject({ status: 'active', stage: 'build', stage_state: 'running', slot: 'a', base: 'master' });
    expect(prop(item('Normal'), 'slot')).toBe('b');
    expect(fillSlots()).toEqual([]);
  });

  it("doesn't build on an item restacked in the middle of its build (12/24, a fix on MB F5)", async () => {
    const { fillable } = await import('./tick.ts');
    const names = (): string[] => fillable(listItems()).map((i) => i.name);
    w.git(w.repo, 'branch', 'claude/ky/beta-1', 'master');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'restack', stage_state: 'running', resume_stage: 'build', slot: 'a', holds: ['slot:a'], branch: 'claude/ky/beta-1', base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'Active');
    writeItemNote(w, 'Beta 2', { depends_on: ['[[Beta 1]]'] });
    for (const stage_state of ['running', 'pending']) {
      writeItem(item('Beta 1'), { stage_state });
      expect(names()).not.toContain('Beta 2');
      expect(() => dispatchAgent(args('Beta 2', '--stage', 'build', '--no-start'))).toThrow(/built on Beta 1, which hasn't been built yet/);
    }
    // Restacked later than its build, it is built.
    writeItem(item('Beta 1'), { resume_stage: 'review' });
    expect(names()).toContain('Beta 2');
  });

  /** A signed-off item with a commit of its own on its branch. */
  function signed(name: string, props: Record<string, unknown> = {}): void {
    const branch = `claude/ky/${name.toLowerCase().replaceAll(' ', '-')}`;
    const base_commit = w.git(w.repo, 'rev-parse', 'master');
    w.git(w.repo, 'checkout', '--quiet', '-b', branch, 'master');
    w.commit(w.repo, `${name}.txt`, `${name}\n`, name);
    w.git(w.repo, 'checkout', '--quiet', 'master');
    writeItemNote(w, name, { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, base: 'master', base_commit, branch, ...props }, 'For you');
  }

  it('goes on with an item built on another branch, and restacks it itself once that branch moves or merges (12/23)', async () => {
    const { baseNeeds, chainable, startRestacks } = await import('./tick.ts');
    const names = (): string[] => chainable(listItems()).map((i) => i.name);
    signed('Beta 1', { signed_off: false });
    const under = prop(item('Beta 1'), 'branch');
    const tip = (b: string): string => w.git(w.repo, 'rev-parse', b);
    w.git(w.repo, 'checkout', '--quiet', '-b', 'claude/ky/beta-2', under);
    const first = w.commit(w.repo, 'two.txt', 'two\n', 'Two');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    writeItemNote(w, 'Beta 2', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', holds: ['slot:a'], branch: 'claude/ky/beta-2', base: under, base_commit: tip(under), depends_on: ['[[Beta 1]]'] }, 'Active');
    expect(tip('claude/ky/beta-2')).toBe(first);
    // Its base hasn't moved: nothing to wait for.
    expect([names(), startRestacks(true)]).toEqual([['Beta 2'], []]);
    // One on top of it is as settled as it is.
    writeItemNote(w, 'Beta 3', { status: 'active', stage: 'fix', stage_state: 'pending', slot: 'b', holds: ['slot:b'], branch: 'claude/ky/beta-3', base: 'claude/ky/beta-2', base_commit: first, depends_on: ['[[Beta 2]]'] }, 'Active');
    w.git(w.repo, 'branch', 'claude/ky/beta-3', first);
    expect(names().sort()).toEqual(['Beta 2', 'Beta 3']);
    // Its base has a new commit: it is restacked, and the one above it waits for that.
    w.git(w.repo, 'checkout', '--quiet', under);
    w.commit(w.repo, 'more.txt', 'more\n', 'More');
    w.git(w.repo, 'checkout', '--quiet', 'master');
    expect([names(), startRestacks(true)]).toEqual([[], [`would restack Beta 2 onto ${under}`]]);
    expect(baseNeeds(item('Beta 3'), listItems())).toBe('waits');
    // Not while the base's own stage is still adding to it.
    writeItem(item('Beta 1'), { status: 'active', stage: 'fix', stage_state: 'running' });
    expect([names(), startRestacks(true)]).toEqual([[], []]);
    // Nor when the dispatcher asks for it (12/24, MB B1 onto a commit from the middle of MB A3's tweaks).
    expect(() => dispatchAgent(args('Beta 2', '--stage', 'restack', '--base', under, '--base-now', tip(under), '--no-start'))).toThrow(/waits for Beta 1's fix to finish/);
    // The base has merged: onto the main branch.
    w.git(w.repo, 'merge', '--quiet', '--no-edit', under);
    writeItem(item('Beta 1'), { status: 'completed', stage: 'ci', stage_state: 'done' });
    await withSettingOff('kernel_fills_slots', () => expect(startRestacks()).toEqual([]));
    expect(startRestacks()).toEqual(["Beta 2's restack onto master started"]);
    expect(item('Beta 2').props).toMatchObject({ stage: 'restack', stage_state: 'running', resume_stage: 'review', base: 'master', slot: 'a' });
    expect([names(), startRestacks()]).toEqual([[], []]);
  });

  it("starts a repo's next merge itself, past one that is refused, one at a time (12/23: nine waited for the dispatcher)", async () => {
    const { startMerges } = await import('./tick.ts');
    w = makeWorld({ gates: 'app-item' });
    writeItemNote(w, 'Building', { status: 'active', stage: 'build', stage_state: 'running', branch: 'claude/ky/building' }, 'Active');
    signed('Waits', { priority: '1 Urgent', depends_on: ['[[Building]]'] });
    signed('Not signed', { priority: '1 Urgent', signed_off: false });
    signed('Not due', { priority: '1 Urgent', not_before: '2099-01-01T00:00:00' });
    signed('Beta 2', { priority: '4 Low' });
    signed('Beta 1', { priority: '2 High' });
    await withSettingOff('kernel_fills_slots', () => expect(startMerges()).toEqual([]));
    expect(startMerges(true)).toEqual(["would start Beta 1's merge"]);
    expect(item('Beta 1').props).toMatchObject({ status: 'for-you' });
    expect(startMerges()).toEqual(["Beta 1's merge started"]);
    expect(item('Beta 1').props).toMatchObject({ status: 'active', stage: 'merge', stage_state: 'running', merge_batch: ['Beta 1', 'Beta 2'] });
    for (const name of ['Waits', 'Not signed', 'Not due']) expect(item(name).props, name).toMatchObject({ status: 'for-you' });
    expect(startMerges()).toEqual([]);
  });

  it('starts the CI check of each pushed merge once it is due (12/23: six stood green for half an hour)', async () => {
    const { startCiChecks } = await import('./tick.ts');
    w = makeWorld({ gates: 'app-item' });
    const pushed = { status: 'active', stage: 'ci', stage_state: 'pending', ci_state: 'running', base: 'master' };
    writeItemNote(w, 'Beta 1', { ...pushed, branch: 'claude/app/beta-1' }, 'Active');
    writeItemNote(w, 'Beta 2', { ...pushed, branch: 'claude/app/beta-2', not_before: '2020-01-01T00:00:00' }, 'Active');
    writeItemNote(w, 'Not due', { ...pushed, branch: 'claude/app/not-due', not_before: '2099-01-01T00:00:00' }, 'Active');
    writeItemNote(w, 'Red', { ...pushed, branch: 'claude/app/red', status: 'blocked', stage_state: 'done', ci_state: 'red' }, 'Active');
    await withSettingOff('kernel_fills_slots', () => expect(startCiChecks()).toEqual([]));
    expect(startCiChecks(true).sort()).toEqual(["would start Beta 1's CI check", "would start Beta 2's CI check"]);
    expect(item('Beta 1').props).toMatchObject({ stage_state: 'pending' });
    expect(startCiChecks().sort()).toEqual(["Beta 1's CI check started", "Beta 2's CI check started"]);
    for (const name of ['Beta 1', 'Beta 2']) expect(item(name).props, name).toMatchObject({ status: 'active', stage: 'ci', stage_state: 'running' });
    expect(item('Not due').props).toMatchObject({ stage_state: 'pending' });
    expect(item('Red').props).toMatchObject({ status: 'blocked' });
    expect(startCiChecks()).toEqual([]);
  });

  it('leaves the merge of an item built on another branch, or with open tweaks, to the dispatcher', async () => {
    const { startMerges } = await import('./tick.ts');
    w = makeWorld({ gates: 'app-item' });
    signed('Stacked', { base: 'claude/ky/other' });
    signed('Tweaked');
    const file = item('Tweaked').path;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(## Anything you'd like different\?\r?\n)- \[ \] ?/, '$1- [ ] Make it blue'));
    expect(openTweaks(item('Tweaked'))).toHaveLength(1);
    expect(startMerges()).toEqual([]);
  });

  it("starts an item made from a finding only once what it depends on has merged, as it may not change that one's code (12/22)", async () => {
    const { fillable } = await import('./tick.ts');
    writeItemNote(w, 'Base', { status: 'active', stage: 'walkthrough', stage_state: 'running', slot: 'a', holds: ['slot:a'], branch: 'claude/app/base', base: 'master' }, 'Active');
    writeItemNote(w, 'Stacked', { depends_on: ['[[Base]]'] });
    writeItemNote(w, 'From a finding', { depends_on: ['[[Base]]'], finding: '[[2026-12-22 bug X]]' });
    expect(fillable(listItems()).map((i) => i.name)).toEqual(['Stacked']);
    expect(() => dispatchAgent(args('From a finding'))).toThrow(/waits for Base to merge: it fixes a finding/);
    writeItemNote(w, 'Base', { status: 'completed', stage: 'ci', stage_state: 'done' }, 'Active');
    expect(fillable(listItems()).map((i) => i.name).sort()).toEqual(['From a finding', 'Stacked']);
  });

  it('leaves the free slots to the dispatcher for anything but the plain case, and a clash waits', async () => {
    const { fillable, fillSlots } = await import('./tick.ts');
    const names = (): string[] => fillable(listItems()).map((i) => i.name);
    writeItemNote(w, 'Holder', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a', 'hot:app:main.cpp'], hot_files: ['main.cpp'] }, 'Active');
    writeItemNote(w, 'Clash', { hot_files: ['main.cpp'] });
    expect(names()).toEqual(['Clash']);
    expect(fillSlots()).toEqual([]);
    expect(item('Clash').props.status).toBe('queued');
    const pending = { status: 'active', stage: 'breakit-fix', stage_state: 'pending', base: 'master' };
    writeItemNote(w, 'Clash', { depends_on: ['[[Nobody]]'] });
    writeItemNote(w, 'Stacked', { ...pending, base: 'claude/app/other' }, 'Active');
    writeItemNote(w, 'Later', { ...pending, not_before: '2099-01-01T00:00:00' }, 'Active');
    writeItemNote(w, 'Merging', { ...pending, stage: 'merge' }, 'Active');
    writeItemNote(w, 'Exploring', { kind: 'explore' });
    writeItemNote(w, 'Blocked', { status: 'blocked' });
    expect(names()).toEqual([]);
    writeItemNote(w, 'Next stage', pending, 'Active');
    expect(names()).toEqual(['Next stage']);
  });

  it('leaves to the dispatcher one built on another branch, one not yet due, and, with the slots not held, one whose slot higher-priority work waits for', async () => withSettingOff('hold_slot_until_for_you', async () => {
    const { chainable } = await import('./tick.ts');
    const pending = { status: 'active', stage: 'walkthrough', stage_state: 'pending', slot: 'a', holds: ['slot:a'], base: 'master' };
    writeItemNote(w, 'Beta 1', pending, 'Active');
    expect(chainable(listItems()).map((i) => i.name)).toEqual(['Beta 1']);
    writeItemNote(w, 'Beta 1', { ...pending, base: 'claude/app/beta-0' }, 'Active');
    expect(chainable(listItems())).toEqual([]);
    writeItemNote(w, 'Beta 1', { ...pending, not_before: '2099-01-01T00:00:00' }, 'Active');
    expect(chainable(listItems())).toEqual([]);
    writeItemNote(w, 'Beta 1', { ...pending, stage: 'merge' }, 'Active');
    expect(chainable(listItems())).toEqual([]);
    writeItemNote(w, 'Beta 1', { ...pending, priority: '3 Normal' }, 'Active');
    // The other slot is taken, so the one Beta 1 holds is the only one Beta 2 could start in.
    writeItemNote(w, 'Beta 3', { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'], base: 'master', priority: '3 Normal' }, 'Active');
    writeItemNote(w, 'Beta 2', { status: 'queued', priority: '2 High' });
    expect(chainable(listItems())).toEqual([]);
    writeItemNote(w, 'Beta 2', { status: 'queued', priority: '4 Low' });
    expect(chainable(listItems()).map((i) => i.name)).toEqual(['Beta 1']);
  }));

  it("with the slots not held, isn't held back by higher-priority work that can't start yet, or that has a free slot of its own (12/22)", async () => withSettingOff('hold_slot_until_for_you', async () => {
    const { chainable } = await import('./tick.ts');
    const names = (): string[] => chainable(listItems()).map((i) => i.name);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'walkthrough', stage_state: 'pending', slot: 'a', holds: ['slot:a'], base: 'master', priority: '3 Normal' }, 'Active');
    const building = { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'], branch: 'claude/app/beta-2', base: 'master', priority: '1 Urgent' };
    writeItemNote(w, 'Beta 2', building, 'Active');
    // Urgent, but what it depends on is still building: no slot would help it.
    writeItemNote(w, 'Beta 3', { status: 'queued', priority: '1 Urgent', depends_on: ['[[Beta 2]]'] });
    expect(names()).toEqual(['Beta 1']);
    // Built now, so it could start, and both slots are taken: the slot is its to take.
    writeItemNote(w, 'Beta 2', { ...building, stage: 'review' }, 'Active');
    expect(names()).toEqual([]);
    // With slot b free it starts there; two such items need slot a as well.
    writeItemNote(w, 'Beta 2', { ...building, stage: 'review', slot: '', holds: [], stage_state: 'done', status: 'for-you' }, 'Active');
    expect(names()).toEqual(['Beta 1']);
    writeItemNote(w, 'Beta 4', { status: 'queued', priority: '1 Urgent' });
    expect(names()).toEqual([]);
  }));
});

describe("a session whose claim is over (Workflow.md § The six calls)", () => {
  /** Beta 1's build under a claim, as its session's own process has it. */
  function underClaim(): { over: () => void } {
    task('Beta 1');
    const { run } = startBuild('Beta 1');
    const claim = openClaim({ worker: 'this-pc', item: 'Beta 1', stage: 'build', run, slot: 'a' }, 15);
    process.env.WST_CLAIM = String(claim.number);
    return { over: () => closeClaim(claim, 'taken-back', "this-pc wasn't heard from") };
  }
  afterEach(() => {
    delete process.env.WST_CLAIM;
  });

  it('changes nothing in a note, though it did while the claim held', () => {
    const { over } = underClaim();
    withLock(() => writeItem(item('Beta 1'), { gate_runs: 1 }));
    over();
    expect(() => withLock(() => writeItem(item('Beta 1'), { gate_runs: 2 }))).toThrow(/Claim \d \(Beta 1's build\) is over/);
    expect(num(item('Beta 1'), 'gate_runs')).toBe(1);
  });

  it('is let stop, with its stage unclosed', () => {
    const { over } = underClaim();
    expect(stopHook('{}').stdout).toMatch(/block/);
    over();
    expect(stopHook('{}')).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it("can't close its stage, whenever in the closing the claim ended", () => {
    const { over } = underClaim();
    w.commit(slotPlace(getRepo('app'), 'a').folder, 'greeting.txt', 'hi\n', 'Say hi');
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('- [ ] Change it.', '- [x] Change it. *As built:* it says hi.'));
    const file = item('Beta 1').path;
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Hand-over', ['**Build, 12/30/2026:** it says hi.']));
    over();
    const text = fs.readFileSync(file, 'utf8');
    expect(() => close('requestReview', args())).toThrow(/is over/);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    // The claim taken back while the criteria were being checked: the refusal is the claim's, and no attempt is counted.
    const was = { stage: 'build', run: prop(item('Beta 1'), 'run') };
    expect(() => refuse('Beta 1', 'requestReview', { verdicts: [], ownership: [], judgesPending: [] }, was)).toThrow(/is over: this-pc wasn't heard from/);
    expect(num(item('Beta 1'), 'attempts')).toBe(0);
  });
});

describe("a gate a worker says passed", () => {
  it('shows as its word, and counts for a build but not for a merge', () => {
    const word = (commit: string): void => {
      fs.mkdirSync(path.join(w.state, 'queue'), { recursive: true });
      for (const gate of ['app-win', 'app-linux']) fs.appendFileSync(path.join(w.state, 'queue', 'results.log'), ['2026-12-30 10:00', 'laptop', gate, 0, 0, `${gate}: 9 passed (reported by laptop)`, '', 'Beta 1', 'claude/ky/beta-1', commit, '', 'laptop'].join('\t') + '\n');
    };
    const commit = w.git(w.repo, 'rev-parse', 'master');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', stage_state: 'running' }, 'Active');
    const asked = (): ReturnType<typeof getGateResults> => getGateResults(args('--item', 'Beta 1', '--commit', commit, '--passed'));
    word(commit);
    expect(asked()).toMatchObject({ code: 0 });
    expect(getGateResults(args('--item', 'Beta 1', '--commit', commit)).out.join('\n')).toMatch(/app-win: 9 passed \(reported by laptop\)/);
    fs.writeFileSync(item('Beta 1').path, setProperties(fs.readFileSync(item('Beta 1').path, 'utf8'), { stage: 'merge' }));
    expect(asked().code).toBe(1);
    for (const gate of ['app-win', 'app-linux']) w.gate('Beta 1', commit, gate, true);
    expect(asked()).toMatchObject({ code: 0 });
  });
});
