// The tick (8.2): the idle check, folders and the master list, the night's explore item, night
// checks, the daily clean-up, and Done when C4: a tick killed at any point leaves every note
// readable, and the next tick starts nothing a second time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getItem, listItems, prop, readStatus, writeStatus } from './items.ts';
import { parseArgs } from './kernel.ts';
import { creditWorld, makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { stateDir } from './paths.ts';
import { folderFor, maybeExplore, mediaCleanup, nightChecksDue, pruneRuns, syncFolders, tick, tickFingerprint, tickLock } from './tick.ts';
import { readNote, withLock } from './vault.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');
const WIN = process.platform === 'win32';

afterEach(() => {
  for (const k of ['WST_NOW', 'WST_WORKFLOW_DIR', 'WST_CLAUDE', 'FAKE_CLAUDE_OUT']) delete process.env[k];
  process.env.WST_NO_START = '1';
});

/** Night checks in the scratch repo note: one nightly, one weekly, one after each merge. Each writes a line when it runs. */
function nightGates(w: World): string {
  const runs = path.join(w.root, 'night-runs.txt');
  const lang = WIN ? 'bat' : 'sh';
  const script = (name: string): string[] => ['', `#### ${name}`, '', '```' + lang, WIN ? `echo ${name}>>"${runs}"` : `echo ${name} >> "${runs}"`, 'echo NIGHT passed: 0 findings', '```'];
  fs.appendFileSync(path.join(w.vault, 'Repos', 'app.md'), [
    '', '### Night checks', '',
    '| Gate | Night report check | Kind | Script | How often | Notes |',
    '|---|---|---|---|---|---|',
    '| `app-crawl` | monkey crawl | `night` | | nightly | Result label `night: crawl` |',
    '| `app-fuzz` | api fuzz | `night` | | weekly | Result label `night: fuzz` |',
    '| `app-mutation` | mutation | `night` | | after each merge | Result label `night: mutation` |',
    ...script('app-crawl'), ...script('app-fuzz'), ...script('app-mutation'), '',
  ].join('\n'));
  return runs;
}

/** The copied workflow's explore runs on the scratch repo. */
function exploreOnApp(): void {
  const file = path.join(process.env.WST_WORKFLOW_DIR!, 'Workflow.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\| Repo \| `knottyyoga`:/m, '| Repo | `app`:'));
}

describe("the tick's own lock", () => {
  it('lets one tick in, and takes over from a holder that died or whose pid is now another process', () => {
    makeWorld();
    const file = path.join(stateDir(), 'tick.lock');
    const release = tickLock()!;
    expect(release).toBeTypeOf('function');
    // While held by a live holder (another process, as far as it can tell), a second tick exits.
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid }));
    expect(tickLock()).toBeNull();
    // A holder that died: taken over.
    fs.writeFileSync(file, JSON.stringify({ pid: 999_999_999 }));
    const second = tickLock()!;
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(process.pid);
    second();
    // A live pid that started at another time isn't the holder (Windows reuses pids): taken over.
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, started: Date.now() - 365 * 24 * 3600_000 }));
    const third = tickLock()!;
    expect(third).toBeTypeOf('function');
    third();
    expect(fs.existsSync(file)).toBe(false);
    // The old file format (just a pid) still reads.
    fs.writeFileSync(file, '999999999');
    tickLock()!();
    release();
  });
});

describe('the idle check', () => {
  it("doesn't change while nothing does, and changes when Mason writes or a slot frees", () => {
    const w = makeWorld();
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'running', slot: 'a', holds: ['slot:a'] }, 'Active');
    const first = tickFingerprint();
    expect(tickFingerprint()).toBe(first);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'review', stage_state: 'running', slot: 'a', holds: ['slot:a'], signed_off: true }, 'Active');
    const signed = tickFingerprint();
    expect(signed.split(':')[0]).toBe(first.split(':')[0]);
    expect(signed.split(':')[1]).not.toBe(first.split(':')[1]);
    writeItemNote(w, 'Queued 1', {});
    expect(tickFingerprint().split(':')[0]).not.toBe(signed.split(':')[0]);
  });

  it('starts no dispatcher when nothing changed, and one when something did', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    withLock(() => writeStatus({ fingerprint: tickFingerprint(), last_summary: '12/11/2026', last_cleanup: '2026-12-11' }));
    const idle = await tick(parseArgs([]));
    expect(idle.out.join('\n')).not.toMatch(/dispatcher/);
    writeItemNote(w, 'Beta 1', {});
    expect((await tick(parseArgs([]))).out).toContain('changed; would start the dispatcher (WST_NO_START)');
  });

  it('holds the dispatcher while the usage limit is in force', async () => {
    const w = makeWorld();
    process.env.WST_NOW = '2026-12-11T14:00:00';
    withLock(() => writeStatus({ usage_limit_until: '2026-12-11T16:00:00', last_summary: '12/11/2026' }));
    writeItemNote(w, 'Beta 1', {});
    expect((await tick(parseArgs([]))).out.join('\n')).toMatch(/changed; the usage limit is in force until/);
  });
});

describe('folders and the master list', () => {
  it('moves each note to its folder and keeps Work items.md in step', () => {
    const w = makeWorld();
    writeItemNote(w, 'Ready', { status: 'for-you', stage: 'design', stage_state: 'done' }, 'Active');
    writeItemNote(w, 'Done', { status: 'completed', completed_on: '2026-12-01' }, 'For you');
    writeItemNote(w, 'Waiting', { status: 'queued' });
    const at = new Date('2026-12-11T14:00:00');
    // The 1st, read as the local day (not UTC midnight, the day before here).
    expect(folderFor(getItem('Done'), at)).toBe(path.join('Completed', '2026', '12'));
    const out = withLock(() => syncFolders(at));
    expect(out).toContain(`Ready: Active → For you`);
    expect(fs.existsSync(path.join(w.vault, 'For you', 'Ready.md'))).toBe(true);
    expect(fs.existsSync(path.join(w.vault, 'Completed', '2026', '12', 'Done.md'))).toBe(true);
    const master = fs.readFileSync(path.join(w.vault, 'Work items.md'), 'utf8');
    expect(master).toContain('- [[For you/Ready|Ready]] · For you');
    expect(master).toContain('- [[Completed/2026/12/Done|Done]] · Completed');
    expect(master).toContain('- [[Queued/Waiting|Waiting]] · Queued');
    expect(withLock(() => syncFolders(at))).toEqual([]);
  });
});

describe("the night's explore item", () => {
  it('is made once a night, for the next persona, when a slot is idle and the allowance has room', () => {
    creditWorld();
    exploreOnApp();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    expect(withLock(() => maybeExplore(new Date('2026-12-10T15:00:00')))).toEqual([]);
    const made = withLock(() => maybeExplore(night));
    expect(made[0]).toMatch(/^made Explore .* persona 1$/);
    const item = listItems().find((i) => prop(i, 'kind') === 'explore')!;
    expect(prop(item, 'persona')).toBe('1');
    expect(String(readStatus().explore_night)).toBe('2026-12-10');
    expect(withLock(() => maybeExplore(new Date('2026-12-11T01:00:00')))).toEqual([]);
  });

  it("isn't made when today's explore allowance is used, and per-item checks still go", () => {
    const w = creditWorld();
    exploreOnApp();
    const night = new Date('2026-12-10T23:00:00');
    process.env.WST_NOW = night.toISOString();
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-10T22:00:00', share: 'explore', usd: 1.4, what: 'explore session', item: 'x' }) + '\n');
    expect(withLock(() => maybeExplore(night))[0]).toMatch(/^no explore item: today's explore allowance \(1\.3636 USD\) is used/);
    expect(listItems()).toEqual([]);
  });

  it("isn't made while the month is spent", () => {
    const w = creditWorld();
    exploreOnApp();
    fs.writeFileSync(path.join(w.state, 'credit.jsonl'), JSON.stringify({ at: '2026-12-05T10:00:00', share: 'items', usd: 100, what: 'x', item: '' }) + '\n');
    process.env.WST_NOW = '2026-12-10T23:00:00';
    expect(withLock(() => maybeExplore(new Date('2026-12-10T23:00:00')))[0]).toMatch(/no explore item: the month's 100 USD is spent/);
  });
});

describe('night checks', () => {
  it('are due from 1 to 6 AM: nightly ones each night, weekly ones every seven, the rest never', () => {
    const w = makeWorld();
    nightGates(w);
    expect(nightChecksDue(new Date('2026-12-12T00:30:00'), {})).toEqual([]);
    expect(nightChecksDue(new Date('2026-12-12T02:00:00'), {})).toEqual(['app-crawl', 'app-fuzz']);
    expect(nightChecksDue(new Date('2026-12-13T02:00:00'), { 'app-crawl': '2026-12-12', 'app-fuzz': '2026-12-12' })).toEqual(['app-crawl']);
    expect(nightChecksDue(new Date('2026-12-19T02:00:00'), { 'app-crawl': '2026-12-19', 'app-fuzz': '2026-12-12' })).toEqual(['app-fuzz']);
    expect(nightChecksDue(new Date('2026-12-12T06:00:00'), {})).toEqual([]);
  });
});

describe('the daily clean-up', () => {
  it("removes a month-old item's screenshots but keeps its script, and old run records that didn't fail", () => {
    const w = makeWorld();
    writeItemNote(w, 'Old', { status: 'completed', completed_on: '2026-11-01' }, path.join('Completed', '2026', '11'));
    const note = path.join(w.vault, 'Completed', '2026', '11', 'Old.md');
    fs.appendFileSync(note, '\n![[media/Old/run-1/01.png]]\n');
    const run = path.join(w.vault, 'media', 'Old', 'run-1');
    fs.mkdirSync(run, { recursive: true });
    for (const f of ['01.png', 'walkthrough.mp4', 'walkthrough.mjs']) fs.writeFileSync(path.join(run, f), 'x');
    expect(mediaCleanup(new Date('2026-11-20T10:00:00'))).toEqual([]);
    expect(mediaCleanup(new Date('2026-12-11T10:00:00'))).toEqual(['Old: 2 screenshots and recordings removed']);
    expect(fs.readdirSync(run)).toEqual(['walkthrough.mjs']);
    expect(fs.readFileSync(note, 'utf8')).toContain('Screenshots and recording removed on 12/11/2026.');

    const runs = path.join(w.state, 'runs', '2026-08-01');
    for (const [name, end] of [['ok', '{"exit":0}'], ['failed', '{"exit":1}']]) {
      fs.mkdirSync(path.join(runs, name), { recursive: true });
      fs.writeFileSync(path.join(runs, name, 'end.json'), end);
    }
    expect(pruneRuns(new Date('2026-12-11T10:00:00'))).toEqual(['1 run records older than 90 days removed']);
    expect(fs.readdirSync(runs)).toEqual(['failed']);
  });
});

// ---------------------------------------------------------------- C4

function wst(argv: string[], cwd: string, killAfter?: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { env: process.env, cwd, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = killAfter === undefined ? null : setTimeout(() => child.kill('SIGKILL'), killAfter);
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(what: string, done: () => boolean, ms = 90_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(250);
  }
}

function allNotes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allNotes(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
}

const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);

describe('a tick killed at any point (C4)', () => {
  it('leaves every note readable, and the next tick starts nothing a second time', async () => {
    const w = creditWorld();
    exploreOnApp();
    const nightRuns = nightGates(w);
    // A stand-in claude: each session writes its run folder; the summary sends its line as the real one would.
    const starts = path.join(w.root, 'sessions.txt');
    const fake = path.join(w.root, 'fake-claude.mjs');
    fs.writeFileSync(fake, [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
      `fs.appendFileSync(${JSON.stringify(starts)}, (process.env.WST_RUN ?? '') + '\\n');`,
      `if ((process.env.WST_RUN ?? '').includes('summary')) spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ${JSON.stringify(WST)}, 'sendSummary', '--none'], { env: process.env, stdio: 'inherit' });`,
      "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.01 }) + '\\n');",
    ].join('\n'));
    process.env.WST_CLAUDE = fake;
    process.env.WST_NO_START = '';

    /** Ticks until nothing runs and `more` is met (it returns what's missing, or '' when met). */
    const settle = async (more: () => string = () => ''): Promise<void> => {
      // Ticks go on meanwhile, as Task Scheduler's would (every few seconds here, not every minute).
      let why = '';
      let ticking = true;
      const ticker = (async () => {
        while (ticking) {
          await wst(['tick'], w.root);
          await sleep(2000);
        }
      })();
      try {
        await waitFor('the night checks and sessions to end', () => {
          const status = readStatus();
          const queue = path.join(w.state, 'queue');
          const waiting = fs.existsSync(path.join(queue, 'waiting')) ? fs.readdirSync(path.join(queue, 'waiting')) : [];
          const running = path.join(queue, 'running.json');
          const missing = more();
          why = `running: ${fs.existsSync(running) ? fs.readFileSync(running, 'utf8') : 'none'}; waiting: ${waiting.join(', ') || 'none'}; dispatcher_running: ${String(status.dispatcher_running ?? '')}; ${missing}`;
          return !fs.existsSync(running) && waiting.length === 0 && !String(status.dispatcher_running ?? '') && !missing;
        });
      } catch (e) {
        throw new Error(`${(e as Error).message} ${why}`);
      } finally {
        ticking = false;
        await ticker;
      }
    };

    // At 2:30 AM: the dispatcher, the night's explore item and two night checks are due.
    process.env.WST_NOW = '2026-12-12T02:30:00';
    for (const ms of [150, 400, 700, 1000, 1400, 1900, 2600, 3500]) await wst(['tick'], w.root, ms);
    const full = await wst(['tick'], w.root);
    expect(full.code, full.out).toBe(0);
    await settle(() => (lines(nightRuns).length >= 2 ? '' : 'the night checks'));

    for (const file of allNotes(w.vault)) expect(() => readNote(file), file).not.toThrow();
    expect(listItems().filter((i) => prop(i, 'kind') === 'explore')).toHaveLength(1);
    expect(lines(nightRuns).sort()).toEqual(['app-crawl', 'app-fuzz']);
    expect(fs.existsSync(path.join(w.state, 'tick.lock'))).toBe(false);

    // At 10 AM: the summary, once.
    process.env.WST_NOW = '2026-12-12T10:00:00';
    for (const ms of [150, 500, 900, 1400, 2000]) await wst(['tick'], w.root, ms);
    await settle(() => (String(readStatus().last_summary ?? '') === '12/12/2026' ? '' : 'the summary'));
    await settle();
    expect(lines(starts).filter((l) => l.includes('summary'))).toHaveLength(1);
    expect(lines(nightRuns)).toHaveLength(2);
    for (const file of allNotes(w.vault)) expect(() => readNote(file), file).not.toThrow();
    // Nothing was sent twice.
    const sent = lines(w.env.WST_NOTIFY_LOG).map((l) => JSON.parse(l)).map((n) => `${n.at}|${n.key}|${n.text}`);
    expect(new Set(sent).size).toBe(sent.length);
  }, 240_000);
});
