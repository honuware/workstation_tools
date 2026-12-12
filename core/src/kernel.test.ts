// The kernel's commands against a scratch world (7.3, 7.5): tasks, dispatch and claims, closers,
// attempts and budgets, findings (C6), the owner and section checks, and the Stop hook.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { close } from './closers.ts';
import { getFinding, getItem, list, num, prop, readStatus } from './items.ts';
import { parseArgs, Refusal } from './kernel.ts';
import { stopHook } from './hooks.ts';
import { claim, dispatchAgent, escalateToHuman, sessionEnded } from './state.ts';
import { createTask, nightOf, recordFinding } from './tasks.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { getSection, setProperties, setSection, withLock, writeText } from './vault.ts';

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
});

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

  it('gives each item its own slot, refuses when none is free, and refuses a hot file another item holds', () => {
    for (const n of ['A1', 'A2', 'A3']) task(n);
    task('Hot 1', '--hot-files', 'main.cpp');
    task('Hot 2', '--hot-files', 'main.cpp');
    dispatchAgent(args('Hot 1'));
    expect(() => dispatchAgent(args('Hot 2'))).toThrow(/Hot 1 holds the hot file main\.cpp/);
    dispatchAgent(args('A1'));
    expect(prop(item('A1'), 'slot')).toBe('b');
    expect(() => dispatchAgent(args('A2'))).toThrow(/No free slot/);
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

  it("sends the stage back once on the judge's fail, then blocks", () => {
    task('Beta 1');
    const { folder } = startBuild('Beta 1');
    w.gate('Beta 1', w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi'), 'app-win', true);
    process.env.WST_JUDGE = 'fail';
    try {
      expect(() => close('requestReview', args())).toThrow(/sent back once/);
      expect(num(item('Beta 1'), 'judge_sendbacks')).toBe(1);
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

  it('refuses the wrong stage, and a stage that is not running', () => {
    task('Beta 1');
    startBuild('Beta 1');
    expect(() => close('submitReview', args())).toThrow(/closes the review stage/);
    process.env.WST_STAGE = '';
    sessionEnded(args());
    expect(() => close('requestReview', args())).toThrow(/isn't running/);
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
    fs.writeFileSync(file, setSection(fs.readFileSync(file, 'utf8'), 'Review findings', [first, answer]));
    close('submitFixes', args('--beyond-findings'));

    const second = '- **Finding 2.** `greeting.txt:1`: still short.';
    expect(review(`${second}\n`)[0]).toMatch(/blocked: the review found problems twice/);
    expect(getSection(item('Beta 1').text, 'Review findings')).toEqual([first, answer, '', expect.stringMatching(/^\*\*Round 2, \d+\/\d+\/\d{4}:\*\*$/), second]);
    expect(item('Beta 1').props).toMatchObject({ status: 'blocked', findings: 1, review_rounds: 2 });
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

  it("makes a work item at the kind's priority, linked both ways, up to the night cap", () => {
    const name = finding('Pay twice');
    expect(() => withLock(() => createTask(args('--finding', name, '--repo', 'app')))).toThrow(/counts only once `wst replay` says reproduced/);
    reproduced(name);
    const made = withLock(() => createTask(args('--finding', name, '--repo', 'app')));
    expect(item(made).props).toMatchObject({ priority: '3 Normal', finding: `[[${name}]]` });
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
