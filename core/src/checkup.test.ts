// The hourly checkup: what counts as trouble, that a quiet hour costs nothing, that each trouble is looked
// at once, and what its session may and may not do (put an item back, make a tested fix live).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchesDir, queueDue } from './batch.ts';
import { checkupFolder, checkupsTurn, MAX_PUT_BACKS, maybeCheckup, mergeCheckup, protectedFiles, protectedSections, putBack, recordCheckup, reportProblems, troubles } from './checkup.ts';
import { getItem, prop, writeStatus } from './items.ts';
import { parseArgs } from './kernel.ts';
import { outboxPath, workflowDir } from './paths.ts';
import { blockNotice, folderFor, tick } from './tick.ts';
import { lastAttempt } from './state.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import { withLock } from './vault.ts';
import type { World } from './testing/world.ts';

const AT = new Date('2026-12-16T03:40:00');
const later = (hours: number): Date => new Date(AT.getTime() + hours * 3600_000);
let w: World;

/** A stand-in claude that ends at once, and the tools repo's note: its folder is the world's own repo. */
beforeEach(() => {
  w = makeWorld();
  process.env.WST_NOW = '2026-12-16T03:40:00';
  // The regular look has its own tests; elsewhere a quiet hour stays quiet.
  process.env.WST_CHECKUP_REVIEW = 'off';
  const claude = path.join(w.root, 'claude.mjs');
  fs.writeFileSync(claude, "import fs from 'node:fs'; fs.readFileSync(0); console.log(JSON.stringify({ type: 'result', num_turns: 1, total_cost_usd: 0, subtype: 'success' }));\n");
  process.env.WST_CLAUDE = claude;
  fs.writeFileSync(path.join(w.vault, 'Repos', 'workstation_tools.md'), [
    '---', 'fileClass: Repo', 'project: "[[Knotty]]"', 'short_name: tools', `folder: ${JSON.stringify(w.repo)}`, 'main_branch: master', 'gates: tools-item', 'slots: 2', '---', '# workstation_tools', '',
    '## Gates', '', '### Groups', '', '| Group | Gates, in order |', '|---|---|', '| `tools-item` | `tools-core-linux` |', '',
  ].join('\n'));
});
afterEach(() => {
  for (const k of ['WST_NOW', 'WST_CLAUDE', 'WST_RUN', 'WST_ITEM', 'WST_CHECKUP_REVIEW']) delete process.env[k];
});

const blocked = (name: string, why: string, more: Record<string, unknown> = {}): string =>
  writeItemNote(w, name, { status: 'blocked', stage: 'breakit', stage_state: 'pending', blocked_reason: why, ...more }, 'Active');

/** Starts a checkup for what's wrong now, and stands in its session. */
function inCheckup(): string {
  const said = maybeCheckup(AT, { wait: true });
  expect(said[0]).toMatch(/^a checkup started/);
  const run = said[0].match(/\(([^()]*)\)$/)![1];
  process.env.WST_RUN = run;
  return run;
}

const report = (run: string, forYou = 'nothing.'): string => {
  const file = path.join(run, 'checkup.md');
  fs.writeFileSync(file, `# Checkup\n\n## A\n- **What was wrong:** a check read <Mod>: too strict.\n- **What I did:** put it back.\n- **For you:** ${forYou}\n`);
  return file;
};

describe('work that is moving too slowly (Mason, 12/19)', () => {
  it('finds a stage that has run over three hours, though its record is busy', () => {
    const run = path.join(w.root, 'slow-run');
    fs.mkdirSync(run);
    fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ started: '2026-12-16T00:20:00' }));
    fs.writeFileSync(path.join(run, 'runner.json'), JSON.stringify({ pid: process.pid }));
    fs.writeFileSync(path.join(run, 'session.jsonl'), '');
    fs.utimesSync(path.join(run, 'session.jsonl'), later(-0.1), later(-0.1));
    fs.writeFileSync(path.join(run, 'start.json'), JSON.stringify({ at: '2026-12-16T01:00:00' }));
    writeItemNote(w, 'B', { status: 'active', stage: 'breakit-fix', stage_state: 'running', run, session_started: '2026-12-16T03:30:00' }, 'Active');
    expect(troubles(AT)).toEqual([]);
    const t = troubles(later(0.5));
    expect(t.map((x) => x.key)).toEqual([`slow:${run}`]);
    expect(t[0].what).toMatch(/breakit-fix stage has been running since .*, over 3 hours/);
  });

  it("finds signed-off items whose waiting line hasn't moved in 90 minutes, once per repo, and not while one merges", () => {
    const signed = { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true, waiting: 'signed off; merges after X' };
    writeItemNote(w, 'Later', { ...signed, waiting_since: '2026-12-16T02:00:00' }, 'For you');
    writeItemNote(w, 'First', { ...signed, waiting_since: '2026-12-16T01:00:00' }, 'For you');
    writeItemNote(w, 'Fresh', { ...signed, repo: '[[other]]', waiting_since: '2026-12-16T03:00:00' }, 'For you');
    const t = troubles(AT);
    expect(t.map((x) => x.item)).toEqual(['First']);
    expect(t[0].what).toContain('2 item(s) in app waiting to merge');
    writeItemNote(w, 'Merging', { status: 'active', stage: 'merge', stage_state: 'running' }, 'Active');
    expect(troubles(AT)).toEqual([]);
  });

  it('looks anyway every two hours while there is work, under its own heading, and not with nothing to do', () => {
    process.env.WST_CHECKUP_REVIEW = 'on';
    expect(maybeCheckup(AT, { dry: true })).toEqual([]);
    writeItemNote(w, 'Q', { status: 'queued' });
    const run = inCheckup();
    const t = JSON.parse(fs.readFileSync(path.join(run, 'troubles.json'), 'utf8'));
    expect(t).toMatchObject([{ heading: 'The regular look' }]);
    expect(fs.readFileSync(path.join(run, 'placeholders.json'), 'utf8')).toContain('**The regular look:** nothing above was found');
    expect(reportProblems('## The queue\n- **What was wrong:** x\n- **What I did:** x\n- **For you:** x\n', t)).toEqual(['no "## The regular look" section']);
    expect(maybeCheckup(later(1.5), { dry: true })).toEqual([]);
    expect(maybeCheckup(later(2), { dry: true })).toEqual(['would start a checkup: 1 thing(s) to look at']);
  });
});

describe('what counts as trouble', () => {
  it('finds a blocked item, and a running stage that has gone quiet, and nothing in healthy work', () => {
    blocked('A', 'C3 refused');
    const run = path.join(w.root, 'run');
    fs.mkdirSync(run);
    fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ started: '2026-12-16T01:00:00' }));
    fs.writeFileSync(path.join(run, 'runner.json'), JSON.stringify({ pid: process.pid }));
    fs.writeFileSync(path.join(run, 'session.jsonl'), '');
    writeItemNote(w, 'B', { status: 'active', stage: 'build', stage_state: 'running', run, session_started: '2026-12-16T01:00:00' }, 'Active');
    writeItemNote(w, 'C', { status: 'queued' });
    const wrote = (d: Date): void => fs.utimesSync(path.join(run, 'session.jsonl'), d, d);
    wrote(later(-1));
    expect(troubles(AT).map((t) => t.item)).toEqual(['A']);
    wrote(later(-2.5));
    expect(troubles(AT).map((t) => t.item).sort()).toEqual(['A', 'B']);
  });

  it('finds a queue that stopped, but not one whose work is waiting for its time', () => {
    writeItemNote(w, 'A', { status: 'active', stage: 'build', stage_state: 'pending', session_started: '2026-12-16T01:00:00' }, 'Active');
    expect(troubles(AT)[0].what).toContain('the queue stopped: 1 item(s)');
    expect(troubles(new Date('2026-12-16T01:30:00'))).toEqual([]);
    writeItemNote(w, 'A', { status: 'active', stage: 'ci', stage_state: 'pending', session_started: '2026-12-16T01:00:00', not_before: '2026-12-16T05:00:00' }, 'Active');
    expect(troubles(AT)).toEqual([]);
  });
});

describe('an item waiting on a batch', () => {
  const waiting = (more: Record<string, unknown> = {}): string =>
    writeItemNote(w, 'A', { status: 'waiting-batch', stage: 'design', stage_state: 'done', waiting_since: '2026-12-16T03:00:00', ...more }, 'Active');

  it("is trouble when its request has failed for ten minutes, or nothing has been on its way for two hours", () => {
    waiting();
    expect(troubles(AT)).toEqual([]);
    expect(troubles(later(2))[0].what).toContain('none is out, and nothing has come or gone since 12/16/2026 3:00 AM');
    queueDue('design', 'A', { at: '2026-12-16T03:30:00', problem: 'no value for {phase}', problem_since: '2026-12-16T03:35:00' });
    expect(troubles(AT)).toEqual([]);
    expect(troubles(later(0.25))[0]).toMatchObject({ item: 'A', again: true, what: expect.stringContaining("its design request can't be sent, since 12/16/2026 3:35 AM: no value for {phase}") });
  });

  it("isn't trouble while its batch is out, unless the batch can't be read", () => {
    waiting({ batches: ['msgbatch_1'] });
    fs.mkdirSync(batchesDir(), { recursive: true });
    const record = { id: 'msgbatch_1', purpose: 'design', item: 'A', sent: '2026-12-16T03:00:00', resends: 0, state: 'open', requests: [], file: '' };
    const write = (more: object): void => fs.writeFileSync(path.join(batchesDir(), 'msgbatch_1.json'), JSON.stringify({ ...record, ...more }));
    write({});
    expect(troubles(later(5))).toEqual([]);
    write({ problem: 'not JSON', problem_since: '2026-12-16T03:10:00' });
    expect(troubles(AT)[0].what).toContain("its design batch msgbatch_1 can't be collected");
  });
});

describe('when a checkup starts', () => {
  it("looks again each hour at a queue that's still stopped, three times, then tells Mason once", () => {
    writeItemNote(w, 'A', { status: 'active', stage: 'build', stage_state: 'pending', session_started: '2026-12-16T01:00:00' }, 'Active');
    const told = (): number => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8') : '').split('Still not moving after 3 checkups').length - 1;
    const first = maybeCheckup(AT, { wait: true })[0];
    expect(first).toContain('1 thing(s)');
    expect(maybeCheckup(later(0.5), { wait: true })).toEqual([]);
    const second = maybeCheckup(later(1), { wait: true })[0];
    const what = fs.readFileSync(path.join(second.match(/\(([^()]*)\)$/)![1], 'prompt.md'), 'utf8');
    expect(what).toContain("A checkup looked at this at 12/16/2026 3:40 AM and it still isn't moving");
    expect(maybeCheckup(later(2), { wait: true })[0]).toContain('1 thing(s)');
    expect(told()).toBe(0);
    for (const h of [3, 4, 5]) expect(maybeCheckup(later(h), { wait: true })).toEqual([]);
    expect(told()).toBe(1);
  });

  it('looks at an item put back and blocked by the same thing again', () => {
    blocked('A', 'C3 refused');
    inCheckup();
    putBack(parseArgs(['A', '--reason', 'y']));
    blocked('A', 'C3 refused');
    expect(maybeCheckup(later(1), { wait: true })[0]).toContain('1 thing(s)');
    expect(maybeCheckup(later(2), { wait: true })).toEqual([]);
  });

  it('starts none when nothing is wrong, one for new trouble, and never two for the same', () => {
    expect(maybeCheckup(AT, { wait: true })).toEqual([]);
    blocked('A', 'C3 refused');
    // Minutes after the last look: not yet. Ten minutes after it: an item that has just blocked doesn't wait the hour.
    expect(maybeCheckup(later(0.1), { wait: true })).toEqual([]);
    expect(maybeCheckup(later(0.5), { wait: true })[0]).toContain('1 thing(s)');
    expect(maybeCheckup(later(2), { wait: true })).toEqual([]);
    // Blocked again for something else: that's new.
    blocked('A', 'C6 refused');
    expect(maybeCheckup(later(3), { wait: true })[0]).toContain('1 thing(s)');
  });

  it('keeps a blocked item from Mason until a checkup has looked at it, then puts it in For you (12/16)', () => {
    const where = (hours: number): string[] => [folderFor(getItem('A'), later(hours)), blockNotice({ at: '', item: 'A', key: 'escalateBlocked:run', text: '' }, later(hours))];
    blocked('A', 'C3 refused', { branch: 'claude/ky/a' });
    // No checkup has run yet: nobody is coming, so it's his at once.
    expect(where(0)).toEqual(['For you', 'now']);
    blocked('B', 'C9 refused');
    maybeCheckup(AT, { wait: true });
    blocked('A', 'C6 refused', { branch: 'claude/ky/a' });
    expect(checkupsTurn(getItem('A'), later(0.1))).toBe(true);
    expect(where(0.1)).toEqual(['Active', 'later']);
    maybeCheckup(later(0.5), { wait: true });
    expect(where(0.6)).toEqual(['For you', 'now']);
    // Going again: there's nothing to tell him.
    blocked('A', '', { status: 'active', branch: 'claude/ky/a' });
    expect(where(0.6)).toEqual(['Active', 'never']);
    // Red CI and a paused workflow don't wait for a checkup.
    blocked('A', 'CI is red', { stage: 'ci' });
    expect(checkupsTurn(getItem('A'), later(0.6))).toBe(false);
    blocked('A', 'C7 refused');
    expect(checkupsTurn(getItem('A'), later(0.6))).toBe(true);
    withLock(() => writeStatus({ paused: true }));
    expect(checkupsTurn(getItem('A'), later(0.6))).toBe(false);
  });

  it('keeps every blocked item out of For you for six hours after it blocked, whatever its reason says (12/23, Helpdesk 12)', () => {
    const iso = (d: Date): string => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
    const where = (hours: number): string[] => [folderFor(getItem('A'), later(hours)), blockNotice({ at: '', item: 'A', key: 'escalateBlocked:run', text: '' }, later(hours))];
    blocked('A', "C3 isn't met. Needed: the main session's live run 3", { branch: 'claude/ky/a', session_started: iso(AT) });
    expect(where(1)).toEqual(['Active', 'later']);
    expect(where(7)).toEqual(['For you', 'now']);
    blocked('A', "To meet C4, on Mason's PC: run the evals", { branch: 'claude/ky/a', session_started: iso(AT) });
    expect(where(1)).toEqual(['Active', 'later']);
    expect(where(7)).toEqual(['For you', 'now']);
    // Six hours from when its session ended, not from when a long build began.
    const run = path.join(w.root, 'a-long-build');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ at: iso(later(5)) }));
    blocked('A', 'C3 refused', { branch: 'claude/ky/a', session_started: iso(AT), run });
    expect(where(10)).toEqual(['Active', 'later']);
    expect(where(12)).toEqual(['For you', 'now']);
    // Red CI stops every merge in its repo: his at once.
    blocked('A', 'CI is red', { branch: 'claude/ky/a', session_started: iso(AT), stage: 'ci' });
    expect(where(1)).toEqual(['For you', 'now']);
  });

  it('looks once more at what an interrupted checkup never finished, and only once more', () => {
    blocked('A', 'C3 refused');
    const run = inCheckup();
    const cut = (r: string): void => fs.writeFileSync(path.join(r, 'end.json'), JSON.stringify({ interrupted: true }));
    cut(run);
    const again = maybeCheckup(later(1), { wait: true });
    expect(again[0]).toContain('1 thing(s)');
    cut(again[0].match(/\(([^()]*)\)$/)![1]);
    expect(maybeCheckup(later(2), { wait: true })).toEqual([]);
  });

  it('waits while a new Claude Code version is held, and tells its session what was found', () => {
    blocked('A', 'C3 refused');
    expect(maybeCheckup(AT, { wait: true, held: () => true })).toEqual([]);
    const run = inCheckup();
    const prompt = fs.readFileSync(path.join(run, 'prompt.md'), 'utf8');
    expect(prompt).toContain('- **A:** blocked at breakit: C3 refused');
    expect(prompt).toContain(checkupFolder());
    expect(w.git(checkupFolder(), 'branch', '--show-current')).toMatch(/^claude\/tools\/checkup-/);
  });
});

describe("the tick's part", () => {
  it('looks for trouble unless the work is paused or checkups are off', async () => {
    blocked('A', 'x');
    const said = async (): Promise<boolean> => (await tick(parseArgs([]))).out.some((l) => l.startsWith('would start a checkup'));
    expect(await said()).toBe(true);
    process.env.WST_CHECKUP = 'off';
    expect(await said()).toBe(false);
    delete process.env.WST_CHECKUP;
    withLock(() => writeStatus({ paused: true }));
    expect(await said()).toBe(false);
  });
});

describe('putting an item back', () => {
  it('sends it on at the stage it stopped in, with the reason for its next session', () => {
    const last = path.join(w.root, 'last');
    fs.mkdirSync(last);
    fs.writeFileSync(path.join(last, 'start.json'), JSON.stringify({ stage: 'breakit', head: w.git(w.repo, 'rev-parse', 'HEAD') }));
    blocked('A, with a comma', 'C3 refused', { attempts: 2, run: last });
    putBack(parseArgs(['A, with a comma', '--reason', 'the check is right now']));
    const a = getItem('A, with a comma');
    expect([prop(a, 'status'), prop(a, 'stage'), prop(a, 'stage_state'), prop(a, 'blocked_reason'), prop(a, 'attempts')]).toEqual(['active', 'breakit', 'pending', '', '0']);
    expect(lastAttempt(last, 'breakit', w.repo, w.git(w.repo, 'rev-parse', 'HEAD'))?.note).toBe('the check is right now');
  });

  it('refuses a stage session, an item that is not blocked, no reason, and a fourth time', () => {
    blocked('A', 'x');
    process.env.WST_ITEM = 'A';
    expect(() => putBack(parseArgs(['A', '--reason', 'y']))).toThrow(/A stage can't/);
    process.env.WST_ITEM = '';
    expect(() => putBack(parseArgs(['A']))).toThrow(/needs --reason/);
    inCheckup();
    for (let n = 0; n < MAX_PUT_BACKS; n++) {
      putBack(parseArgs(['A', '--reason', 'y']));
      expect(() => putBack(parseArgs(['A', '--reason', 'y']))).toThrow(/isn't blocked/);
      blocked('A', 'x');
    }
    expect(() => putBack(parseArgs(['A', '--reason', 'y']))).toThrow(/it's the owner's now/);
  });
});

describe('making a fix live', () => {
  it('needs the gates passed on the commit, then moves the main branch and pushes nothing', () => {
    blocked('A', 'x');
    inCheckup();
    const before = w.git(w.repo, 'rev-parse', 'HEAD');
    expect(() => mergeCheckup()).toThrow(/There's no commit/);
    const head = w.commit(checkupFolder(), 'greeting.txt', 'hello there\n', 'A friendlier greeting');
    expect(() => putBack(parseArgs(['A', '--reason', 'y']))).toThrow(/isn't live yet/);
    expect(() => mergeCheckup()).toThrow(/isn't tested/);
    w.gate('Hourly checkup', head, 'tools-core-linux', false);
    expect(() => mergeCheckup()).toThrow(/isn't tested/);
    w.gate('Hourly checkup', head, 'tools-core-linux', true);
    expect(mergeCheckup()[0]).toContain('A friendlier greeting');
    expect(w.git(w.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.readFileSync(path.join(w.repo, 'greeting.txt'), 'utf8')).toContain('hello there');
    expect(w.git(w.repo, 'rev-parse', 'origin/master')).toBe(before);
    putBack(parseArgs(['A', '--reason', 'y']));
  });

  it("refuses what only Mason may change, though it's tested", () => {
    blocked('A', 'x');
    inCheckup();
    fs.mkdirSync(path.join(checkupFolder(), 'workflow'), { recursive: true });
    const head = w.commit(checkupFolder(), 'workflow/guard.md', 'looser\n', 'Loosen the guard');
    w.gate('Hourly checkup', head, 'tools-core-linux', true);
    expect(() => mergeCheckup()).toThrow(/Only the owner may change workflow\/guard\.md/);
    const files = ['core/src/guard.ts', 'core/src/protect.ts', 'core/src/owner.ts', 'workflow/rules/guard.md', 'workflow/rules/settings/build.json', 'core/src/push.test.ts', 'core/src/testing/guard-cases.ts', 'core/src/checkup.ts', 'workflow/settings/build.json', 'workflow/prompts/merge.md', 'core/package.json'];
    expect(protectedFiles([...files, 'core/src/criteria.ts', 'workflow/prompts/build.md'])).toEqual(files);
    const flow = (cap: string, other: string): string => `# W\n\n## Stages\n\nx\n\n## Budgets\n\n${cap}\n\n## Findings\n\n${other}\n`;
    expect(protectedSections(flow('3', 'a'), flow('3', 'b'))).toEqual([]);
    expect(protectedSections(flow('3', 'a'), flow('9', 'a'))).toEqual(['Workflow.md\'s "Budgets"']);
  });

  it('keeps on its own branch what an earlier checkup left uncommitted', () => {
    blocked('A', 'x');
    inCheckup();
    const branch = w.git(checkupFolder(), 'branch', '--show-current');
    fs.writeFileSync(path.join(checkupFolder(), 'greeting.txt'), 'half a fix\n');
    blocked('A', 'something else');
    process.env.WST_NOW = '2026-12-16T05:40:00';
    maybeCheckup(later(2), { wait: true });
    expect(w.git(checkupFolder(), 'show', `${branch}:greeting.txt`)).toBe('half a fix');
    expect(fs.readFileSync(path.join(checkupFolder(), 'greeting.txt'), 'utf8').trim()).toBe('hello');
  });
});

describe("the plans' vaults", () => {
  it("can't be edited by a checkup, wherever the pipeline's own plans are", () => {
    const deny: string[] = JSON.parse(fs.readFileSync(path.join(workflowDir(), 'settings', 'checkup.json'), 'utf8')).permissions.deny;
    for (const vault of ['Knotty Yoga', 'Dev Pipeline']) {
      for (const tool of ['Edit', 'Write']) expect(deny).toContain(`${tool}(//c/Users/mason/Documents/Obsidian/${vault}/**)`);
    }
  });
});

describe('the report', () => {
  it('needs a section for each thing found, with its three lines', () => {
    const found = [{ item: 'A', key: 'k', what: 'x' }, { item: '', key: 'q', what: 'y' }];
    expect(reportProblems('## A\n- **What was wrong:** x\n- **What I did:**\n- **For you:** nothing.\n', found)).toEqual(['"## A" has no "- **What I did:**" line', 'no "## The queue" section']);
  });

  it('goes to the top of Checkups.md, safe for Obsidian, with one message to Mason', () => {
    fs.writeFileSync(path.join(w.vault, 'Checkups.md'), '# Checkups\n\nold intro\n\n## 12/15/2026 1:00 AM\n\nolder\n');
    blocked('A', 'x');
    const run = inCheckup();
    putBack(parseArgs(['A', '--reason', 'y']));
    recordCheckup(report(run, 'read the waiver.'));
    const note = fs.readFileSync(path.join(w.vault, 'Checkups.md'), 'utf8');
    expect(note.indexOf('12/16/2026 3:40 AM')).toBeLessThan(note.indexOf('12/15/2026 1:00 AM'));
    expect(note).toContain('- **Put back:** [[A]]');
    expect(note).toContain('### A');
    expect(note).not.toMatch(/[^\\`]<Mod>/);
    const told = fs.readFileSync(outboxPath(), 'utf8');
    expect(told).toContain('Checkup: 1 item(s) put back, 1 thing(s) need you.');
    expect(() => recordCheckup(report(run))).toThrow(/closed already/);
  });
});
