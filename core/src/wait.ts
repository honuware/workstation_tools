// wst wait: a session's long commands (gates, replays, closers) are started in the background, since one
// shell call may last only 10 minutes. Each writes a record in its run's `long` folder when it starts and
// when it ends, and `wst wait` answers as soon as the last one has ended. On the night of 12/16 sessions
// slept 5 to 10 minutes at a time for tests that took 2.
import fs from 'node:fs';
import path from 'node:path';
import { flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { ownerAlive, readText, selfStarted, sleep } from './vault.ts';

const LONG_CHECKS = new Set(['finding-fixed', 'fix-replays']);
/** One wait ends before the shell call's 10 minutes do. */
const MAX_MINUTES = 9;
/** A command started just before the wait may not have written its record yet. */
const GRACE_MS = 15_000;
const LINES_SHOWN = 20;
const STOPPED = 'stopped before it finished, with no result. If the shell stopped it after 10 minutes, start it again in the background with `timeout: 7200000`';

interface Long { command: string; pid: number; started: number; ended?: string; code?: number; out?: string[]; told?: boolean; file: string }

const folder = (run: string): string => path.join(run, 'long');

/** A command that may outlast a shell call: a gate run, a replay, the checks that replay, and the closers. */
export function isLong(argv: string[], closers: string[]): boolean {
  const [command, ...rest] = argv;
  if (rest.includes('--help')) return false;
  if (command === 'gate') return !rest.some((a) => ['--status', '--list'].includes(a));
  if (command === 'check') return LONG_CHECKS.has(rest[0] ?? '');
  return command === 'replay' || command === 'replayAgain' || closers.includes(command ?? '');
}

/** Records that this process runs `argv`; the answer records how it ended. Commands it starts itself aren't recorded. */
export function startLong(argv: string[], closers: string[], run = process.env.WST_RUN ?? ''): (code: number, out: string[]) => void {
  if (!run || process.env.WST_LONG || !isLong(argv, closers)) return () => undefined;
  process.env.WST_LONG = '1';
  fs.mkdirSync(folder(run), { recursive: true });
  const file = path.join(folder(run), `${Date.now()}-${process.pid}.json`);
  const record = { command: `wst ${argv.join(' ')}`, pid: process.pid, started: selfStarted() };
  write(file, record);
  return (code, out) => write(file, { ...record, ended: new Date().toISOString(), code, out });
}

/** Renamed into place, so a wait never reads half a record. A record that can't be written never stops the command it's about. */
function write(file: string, record: object): void {
  for (let tries = 0; tries < 20; tries++) {
    try {
      fs.writeFileSync(`${file}.partial`, JSON.stringify(record));
      fs.renameSync(`${file}.partial`, file);
      return;
    } catch {
      sleep(100); // Windows refuses the rename while a wait reads the file.
    }
  }
}

function untold(run: string): Long[] {
  if (!fs.existsSync(folder(run))) return [];
  return fs.readdirSync(folder(run)).filter((f) => f.endsWith('.json')).sort()
    .map((f) => read(path.join(folder(run), f)))
    .filter((l) => !l.told);
}

/** A record as it stands. Windows can refuse a read while the record is being replaced, so it tries again. */
function read(file: string): Long {
  for (let tries = 0; ; tries++) {
    try {
      return { ...JSON.parse(readText(file)), file };
    } catch (e) {
      if (tries >= 20) throw e;
      sleep(100);
    }
  }
}

/** wst wait [--minutes n]: returns once none of this session's long commands runs, with what each said. */
export function waitCommand(args: Args, graceMs = GRACE_MS, pollMs = 1000): { code: number; out: string[] } {
  const run = process.env.WST_RUN ?? '';
  if (!run) throw new Refusal('wst wait is for a stage session: it waits for the long commands that session started.');
  const minutes = flag(args, 'minutes') ? Number(flag(args, 'minutes')) : MAX_MINUTES;
  if (!(minutes > 0 && minutes <= MAX_MINUTES)) throw new Refusal(`--minutes is more than 0 and at most ${MAX_MINUTES}.`, 2);
  const start = Date.now();
  for (;;) {
    const all = untold(run);
    const running = all.filter((l) => !l.ended && ownerAlive(l.pid, l.started));
    if (all.length && !running.length) return finished(all);
    if (!all.length && Date.now() - start >= graceMs) return { code: 0, out: ['Nothing to wait for: no gate, replay or closer of this session is running.'] };
    if (Date.now() - start >= minutes * 60_000) return { code: 0, out: [...running.map((l) => `Still running: ${l.command}`), 'Run `wst wait` again.'] };
    sleep(pollMs);
  }
}

function finished(all: Long[]): { code: number; out: string[] } {
  const out: string[] = [];
  let failed = false;
  for (const { file } of all) {
    // Read once more: it may have written its end between the listing and the check that it's alive.
    const { file: _, ...l } = read(file);
    out.push(`${l.command}: ${l.ended ? `exit ${l.code}` : STOPPED}`, ...(l.out ?? []).slice(-LINES_SHOWN).map((x) => `  ${x}`));
    failed ||= !l.ended || l.code !== 0;
    write(file, { ...l, told: true });
  }
  return { code: failed ? 1 : 0, out };
}
