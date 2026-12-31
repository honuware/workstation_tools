// The build queue (8.3, Workflow.md § Build queue; was PowerShell, gate.ps1 is now its shim): one
// heavy job at a time on this machine. Waiting jobs hold a ticket file each and take turns by
// priority, moving up a level for every 2 hours waited; the running job holds running.json, made
// with an exclusive create and naming its process, so a job that dies (killed for low memory, say)
// never leaves the queue stuck: the next one sees its process is gone and takes over. Before a job
// starts, the machine must be quiet. `wst gate` runs gates from the repo notes and writes one line
// per gate to results.log; `wst replay` runs a finding's replay script the same way.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { budget } from './definitions.ts';
import { containerName, fillScript, findStreamFile, gateForCloud, loadGates, nightFolder, resolveGates, settingsOnHost, streamSettings } from './gatedefs.ts';
import type { Catalog, GateDef, StreamSettings } from './gatedefs.ts';
import { formatGateResult, readGateLog } from './gatelog.ts';
import { latestPerGate, provenRows, sameCode } from './gates.ts';
import { git, gitOut } from './git.ts';
import { machineLimits, reachable, streamHost, toRemote } from './hosts.ts';
import type { Host } from './hosts.ts';
import { remoteStatus, runRemoteGate } from './remote.ts';
import { getFinding, getItem, getRepo, list, listItems, num, prop, slotPlace } from './items.ts';
import { appendJsonl, ctx, flag, Refusal, writeItem } from './kernel.ts';
import type { Args } from './kernel.ts';
import { busyReasons, dockerContainers, dockerHeadroomGB, dockerSpareGB, freeDockerCache, freeMemoryGB, heavyWork, processes, quietRules, runningFrom, workRules } from './machine.ts';
import type { QuietRules } from './machine.ts';
import { displayTime, localStamp, now, resultsLog, stateDir, toolsDir, workVault } from './paths.ts';
import { blockItem } from './state.ts';
import { borrowHost } from './lend.ts';
import { sendCommit, sendReplays } from './sync.ts';
import { writeFinding } from './tasks.ts';
import { linkTarget, ownerAlive, readText, selfStarted, sleep, withLock } from './vault.ts';

export const queueDir = (): string => path.join(stateDir(), 'queue');
const PRIORITY_NAMES = ['', 'Urgent', 'High', 'Normal', 'Low', 'Someday'];
export const priorityName = (p: number): string => (p >= 1 && p <= 5 ? `${p} ${PRIORITY_NAMES[p]}` : String(p));
const AGING_HOURS = 2;

export interface Ticket { job: string; stream: string; priority: number; pid: number; since: string; asked?: string; log?: string; file: string }

/** A job's priority after waiting: one level higher for every 2 hours, never above 1. */
export function effectivePriority(priority: number, since: string, at: Date = now()): number {
  const levels = Math.max(0, Math.floor((at.getTime() - new Date(since).getTime()) / 3_600_000 / AGING_HOURS));
  return Math.max(1, priority - levels);
}

const arrived = (t: Ticket): number => new Date(t.asked || t.since).getTime() || new Date(t.since).getTime();

/**
 * The order waiting tickets run in: effective priority, then arrival, then ticket file name. A gate arrived when its
 * `wst gate` call did (`asked`), so a call's later gates keep its place: on 12/26 each went to the back again, and
 * the video builds waited up to 30 minutes for a half-minute gate after their long one.
 */
export function queueOrder(tickets: Ticket[], at: Date = now()): Ticket[] {
  return [...tickets].sort((a, b) => effectivePriority(a.priority, a.since, at) - effectivePriority(b.priority, b.since, at)
    || arrived(a) - arrived(b) || new Date(a.since).getTime() - new Date(b.since).getTime() || a.file.localeCompare(b.file));
}

function readTicket(file: string): Ticket | null {
  try {
    const t = JSON.parse(fs.readFileSync(file, 'utf8'));
    return ownerAlive(Number(t.pid), Number(t.started) || undefined) ? { ...t, file: path.basename(file) } : null;
  } catch {
    return null;
  }
}

export function waitingTickets(removeDead = false): Ticket[] {
  const dir = path.join(queueDir(), 'waiting');
  if (!fs.existsSync(dir)) return [];
  const alive: Ticket[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const t = readTicket(path.join(dir, f));
    if (t) alive.push(t);
    else if (removeDead) fs.rmSync(path.join(dir, f), { force: true });
  }
  return queueOrder(alive);
}

/** A lane's lock file: `running.json` for the first, `running-<n>.json` for the others (12/19: two jobs at once). */
export const laneFile = (lane: number): string => path.join(queueDir(), lane === 1 ? 'running.json' : `running-${lane}.json`);

/** The jobs running now, each lane's live holder, less this process. */
export function runningJobs(exceptPid = 0): Ticket[] {
  const out: Ticket[] = [];
  for (let lane = 1; lane <= Math.max(quietRules().lanes, 2); lane++) {
    const file = laneFile(lane);
    const t = fs.existsSync(file) ? readTicket(file) : null;
    if (t && Number(t.pid) !== exceptPid) out.push(t);
  }
  return out;
}

export function runningJob(): Ticket | null {
  return runningJobs()[0] ?? null;
}

/** Whether a job sent now would find a lane: fewer jobs run and wait here than there are lanes. */
export const hasRoom = (): boolean => runningJobs().length + waitingTickets().length < quietRules().lanes;

/** A Windows job (`*-win`) runs alone: it compiles on this machine itself, not in Docker's memory. */
export const isWindowsJob = (job: string): boolean => /-win$/.test(job);

/** A job whose heavy work is all in Docker: the Linux gates, the replays, the slots' builds, and dev.mts's parts. */
export const isDockerJob = (job: string): boolean => !isWindowsJob(job) && /-(linux|asan|replay|build)$|^dev-/.test(job);

/** Whether a job may run beside these: neither it nor any of them is a Windows job. */
export const mayJoin = (job: string, others: Pick<Ticket, 'job'>[]): boolean => !others.length || (!isWindowsJob(job) && !others.some((o) => isWindowsJob(o.job)));

/**
 * Whether a job is one of these already: the same gate of the same stream. Both would name their container the same,
 * and docker refuses the second (26 gates failed so from 12/23 to 12/26), so it waits for the first to end.
 */
export const isTwin = (t: Pick<Ticket, 'job' | 'stream'>, running: Pick<Ticket, 'job' | 'stream'>[]): boolean => running.some((r) => r.job === t.job && r.stream === t.stream);

/** The ticket whose turn is next: the first in line that isn't waiting for its own twin, which holds up nobody else. */
const nextTicket = (order: Ticket[], running: Ticket[]): Ticket | undefined => order.find((t) => !isTwin(t, running));

export interface QueueHandle { running: string; job: string; lane: number }

/** `asked`: when the call this job belongs to began, if before now. `ready`: asked once the job is first in line; until it answers true, the job waits there without taking the queue. */
export interface EnterOptions { stream?: string; priority?: number; asked?: string; log?: string; maxWaitMinutes?: number; say?: (line: string) => void; ready?: () => boolean }

/** Waits for the job's turn and takes the queue. Release with exitQueue (a crash releases it by dying). */
export function enterQueue(job: string, o: EnterOptions = {}): QueueHandle {
  const say = o.say ?? (() => undefined);
  const dir = path.join(queueDir(), 'waiting');
  fs.mkdirSync(dir, { recursive: true });
  const since = new Date();
  const name = `${localStamp(since).replace(/[-:T]/g, '')}${String(since.getMilliseconds()).padStart(3, '0')}-${process.pid}.json`;
  const ticket = path.join(dir, name);
  const record = { job, stream: o.stream ?? 'master', priority: o.priority ?? 3, pid: process.pid, started: selfStarted(), since: since.toISOString(), ...(o.asked ? { asked: o.asked } : {}), log: o.log ?? '' };
  fs.writeFileSync(`${ticket}.partial`, JSON.stringify(record));
  fs.renameSync(`${ticket}.partial`, ticket);
  const deadline = Date.now() + (o.maxWaitMinutes ?? 600) * 60_000;
  let said = false;
  let running = '';
  let lane = 0;
  try {
    for (;;) {
      const order = waitingTickets(true);
      // The first free lane, and only beside jobs it may run with (a Windows job runs alone).
      lane = 0;
      for (let n = 1; n <= quietRules().lanes && !lane; n++) if (!(fs.existsSync(laneFile(n)) && readTicket(laneFile(n)))) lane = n;
      if (lane && !mayJoin(job, runningJobs())) lane = 0;
      running = lane ? laneFile(lane) : '';
      if (lane && nextTicket(order, runningJobs())?.file === name && (o.ready?.() ?? true)) {
        let got = false;
        try {
          fs.writeFileSync(running, JSON.stringify({ ...record, since: new Date().toISOString() }), { flag: 'wx' });
          got = true;
        } catch {
          // Its holder died without letting go: take it aside, unless someone else just did.
          if (fs.existsSync(running) && !readTicket(running)) {
            const aside = `${running}.${process.pid}.dead`;
            try {
              fs.renameSync(running, aside);
              fs.rmSync(aside, { force: true });
              say('The job before this one ended without releasing the queue (it was stopped). Continuing.');
            } catch {
              /* another waiter took it aside first */
            }
          }
        }
        if (got) {
          // A higher-priority job may have arrived meanwhile: it goes first.
          const again = nextTicket(waitingTickets(), runningJobs().filter((r) => r.file !== path.basename(running)));
          if (!again || again.file === name) break;
          fs.rmSync(running, { force: true });
        }
      }
      if (!said) {
        const r = runningJob();
        if (r) say(`Queued behind ${r.job} (${r.stream}).`);
        said = true;
      }
      if (Date.now() > deadline) throw new Refusal(`Gave up waiting for the build queue after ${o.maxWaitMinutes ?? 600} minutes.`);
      sleep(500);
    }
  } finally {
    fs.rmSync(ticket, { force: true });
  }
  return { running, job, lane };
}

export function exitQueue(h: QueueHandle): void {
  try {
    if (JSON.parse(fs.readFileSync(h.running, 'utf8')).pid === process.pid) fs.rmSync(h.running, { force: true });
  } catch {
    /* already gone */
  }
}

interface QuietOptions { minFreeGB?: number; noWait?: boolean; say?: (l: string) => void; job?: string; rules?: QuietRules }

/**
 * A job's two looks at the machine, in line and at its turn, by the rules as they were when it started. Read again at
 * its turn, they could be of a newer version than the program: on 12/30 a merge moved the test database's container
 * from Workflow.md to owner.config while a gate waited, and that gate held the queue, waiting for the database to end.
 */
export function quietFor(o: QuietOptions = {}): { ready: () => boolean; wait: () => void } {
  const rules = process.env.WST_QUEUE_QUIET === '1' ? undefined : workRules();
  return { ready: quietCheck({ ...o, rules }), wait: () => waitQuiet({ ...o, rules }) };
}

/**
 * Whether nothing heavy runs outside the queue and enough memory is free, looked at once every 15 seconds; refuses
 * after the wait (or at once with noWait).
 */
export function quietCheck(o: QuietOptions = {}): () => boolean {
  // With another queue job running, its containers are the queue's own, and what limits a second job is Docker's
  // memory, not Windows': Docker's share is capped (.wslconfig) and mostly cache (12/19: 7.8 GB free in Windows,
  // 24 GB held by Docker, 3.3 GB of it used by containers).
  if (process.env.WST_QUEUE_QUIET === '1') return () => true;
  const rules = o.rules ?? workRules();
  const minFree = o.minFreeGB ?? rules.minFreeGB;
  const start = Date.now();
  let last = '';
  let lookedAt = 0;
  let freedAt = 0;
  // Every ten minutes at most: the cache fills again as Docker works.
  const freeCache = (): void => {
    if (freedAt && Date.now() - freedAt < 10 * 60_000) return;
    freedAt = Date.now();
    o.say?.("Asking Docker to give its file cache back to Windows, for this job's memory");
    freeDockerCache();
  };
  return () => {
    if (lookedAt && Date.now() - lookedAt < 15_000) return false;
    lookedAt = Date.now();
    const reasons = busyReasons({
      procs: processes(), containers: dockerContainers(), rules, ignorePids: new Set([process.pid]), queueJobs: runningJobs(process.pid).length,
      windowsJob: !!o.job && isWindowsJob(o.job), minFreeGB: minFree, freeGB: freeMemoryGB, dockerRoomGB: dockerHeadroomGB,
      dockerSpareGB: o.job && isDockerJob(o.job) ? dockerSpareGB : undefined, freeDockerCache: freeCache,
    });
    if (!reasons.length) return true;
    const said = reasons.join('; ');
    if (o.noWait) throw new Refusal(`Not starting, the machine is busy: ${said}`);
    if (Date.now() - start > rules.maxWaitMinutes * 60_000) throw new Refusal(`Gave up after ${rules.maxWaitMinutes} minutes. Still busy: ${said}`);
    if (said !== last) o.say?.(`Waiting for the machine: ${said}`);
    last = said;
    return false;
  };
}

/** Returns once nothing heavy runs outside the queue and enough memory is free; refuses after the wait (or at once with noWait). */
export function waitQuiet(o: QuietOptions = {}): void {
  const quiet = quietCheck(o);
  while (!quiet()) sleep(1_000);
}

/** The environment for a script the kernel runs: never the credit key (D18), whoever called. */
export function withoutKey(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

/**
 * How many minutes one gate may run (Workflow.md § Build queue): four times its longest passing run on record,
 * never under 20 or over 120; 120 with no record. A run that had no tests to run is no record: the creator app's
 * Windows gate passed in no time while there was no app yet, and was then stopped at 20 minutes (12/30).
 * On 12/15 a 90-second gate hung, and the 2 hours every gate had would have held the pilot's gates behind it all
 * that time.
 */
export function jobMinutes(gate: string, file = resultsLog()): number {
  const set = Number(process.env.WST_GATE_MINUTES);
  if (set) return set;
  if (!fs.existsSync(file)) return 120;
  const passed = readText(file).split(/\r?\n/).map((l) => l.split('\t')).filter((f) => f[2] === gate && f[3] === '0' && !f[11] && !/: 0 passed\b/.test(f[5] ?? '')).map((f) => Number(f[4]) || 0);
  return passed.length ? Math.min(120, Math.max(20, Math.ceil(4 * Math.max(...passed)))) : 120;
}
export const STOPPED_AT_LIMIT = 124;
/** A program of the gate crashed and waited on Windows' error box (limited.ts). */
export const STOPPED_ON_CRASH = 123;

/** The result of a gate limited.ts stopped, or '' when it ended by itself. */
export function stoppedLine(label: string, exitCode: number, minutes: number): string {
  if (exitCode === STOPPED_AT_LIMIT) return `${label}: FAILED: stopped after ${minutes} minutes, the limit for one gate`;
  return exitCode === STOPPED_ON_CRASH ? `${label}: FAILED: a program crashed and waited on Windows' error box; the end of the log names it` : '';
}

/** Runs a script with all its output in the log, and a time limit (limited.ts); returns its exit code. */
export function runScript(script: string, lang: 'bat' | 'sh', log: string, minutes: number): number {
  const dir = path.join(queueDir(), 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${path.basename(log, '.log')}-${process.pid}.${lang === 'bat' ? 'cmd' : 'sh'}`);
  fs.writeFileSync(file, lang === 'bat' ? script.split(/\r?\n/).join('\r\n') + '\r\n' : script + '\n');
  const out = fs.openSync(log, 'a');
  try {
    const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(import.meta.dirname, 'limited.ts'), String(minutes), file], { stdio: ['ignore', out, out], windowsHide: true, env: withoutKey() });
    return r.status ?? 1;
  } finally {
    fs.closeSync(out);
    fs.rmSync(file, { force: true });
  }
}

function removeOldLogs(days = 30): void {
  const dir = path.join(queueDir(), 'logs');
  if (!fs.existsSync(dir)) return;
  const cutoff = Date.now() - days * 86_400_000;
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    try {
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
    } catch {
      /* gone */
    }
  }
}

export interface JobRun { exitCode: number; log: string; started: Date; ended: Date }

/** One job through the queue: its turn, a quiet machine, then the script with its output in a log. */
/** A new job's log file here, by its time, stream and job. */
function jobLog(job: string, stream = 'master'): string {
  const logs = path.join(queueDir(), 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const t = localStamp();
  const stamp = `${t.slice(0, 10)}_${t.slice(11).replace(/:/g, '')}`;
  return path.join(logs, `${stamp}_${`${stream} ${job}`.replace(/[^\w.-]+/g, '_')}.log`);
}

/**
 * A cloud slot's job (the cloud design 4.7): the filled sh script runs through the host's own queue and Docker, and
 * its log is followed into this machine's log; no lane here, and no wait for this machine to be quiet.
 */
export function runCloudJob(host: Host, job: string, script: string, o: { stream?: string; priority?: number; asked?: string; minFreeGB?: number; say?: (l: string) => void } = {}): JobRun & { hostLost: boolean } {
  const log = jobLog(job, o.stream);
  const started = new Date();
  // WST_HOST_LOST_AFTER_MS: the tests' shorter wait before a host that doesn't answer is lost (10 minutes).
  const lostAfterMs = Number(process.env.WST_HOST_LOST_AFTER_MS) || undefined;
  const r = runRemoteGate(host, { job, script, lang: 'sh', stream: o.stream, priority: o.priority, asked: o.asked, minutes: jobMinutes(job), minFreeGB: o.minFreeGB, log, say: o.say, lostAfterMs, retryMs: lostAfterMs ? 200 : undefined });
  return { exitCode: r.exitCode, log, started, ended: new Date(), hostLost: r.hostLost };
}

/**
 * Removes the container a stopped gate left: killing a gate's process leaves its container running, and the next run
 * of that gate in that slot failed on its name (12/26). Only once this job holds the queue: a twin still running
 * would have kept it waiting, so nobody reads the result of what is removed.
 */
export function removeLeftContainer(job: string, stream = 'master', docker = { list: dockerContainers, remove: (name: string): void => void spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', windowsHide: true, timeout: 60_000 }) }): boolean {
  const name = containerName(job, stream);
  if (!docker.list().includes(name)) return false;
  docker.remove(name);
  return true;
}

export function runQueuedJob(job: string, script: string, lang: 'bat' | 'sh', o: EnterOptions & { minFreeGB?: number; noWait?: boolean } = {}): JobRun {
  const log = jobLog(job, o.stream);
  // It waits for a quiet machine first in line, not holding the queue: on 12/19 a Someday crawl took the queue,
  // then waited 25 minutes for CI to end, and would have gone before the five High gates that came meanwhile.
  const quiet = quietFor({ minFreeGB: o.minFreeGB, noWait: o.noWait, say: o.say, job });
  const handle = enterQueue(job, { ...o, log, ready: quiet.ready });
  try {
    quiet.wait();
    if (process.env.WST_QUEUE_QUIET !== '1') removeLeftContainer(job, o.stream);
    const started = new Date();
    fs.writeFileSync(log, '');
    const exitCode = runScript(script, lang, log, jobMinutes(job));
    return { exitCode, log, started, ended: new Date() };
  } finally {
    exitQueue(handle);
  }
}

// ---------------------------------------------------------------- wst gate

/** gate.ps1's parameters, any case: those that take a value, and the switches (which never take the next word). */
const GATE_VALUES: Record<string, string> = { stream: 'stream', filter: 'filter', priority: 'priority', minfreegb: 'min-free-gb' };
const GATE_SWITCHES: Record<string, string> = { nowait: 'no-wait', status: 'status', list: 'list', again: 'again' };

/** gate.ps1's PowerShell parameters (-Stream x, -priority:2, -NoWait) as wst flags. */
export function normalizeGateArgs(argv: string[]): string[] {
  return argv.map((a) => {
    const m = /^-([A-Za-z]+)(?::(.*))?$/.exec(a);
    if (!m) return a;
    const name = m[1].toLowerCase();
    if (GATE_SWITCHES[name]) return `--${GATE_SWITCHES[name]}=true`;
    if (GATE_VALUES[name]) return m[2] !== undefined ? `--${GATE_VALUES[name]}=${m[2]}` : `--${GATE_VALUES[name]}`;
    return a;
  });
}

/** A stage's gate runs are counted against its budget (Workflow.md § Budgets); past it, the item is blocked. */
function countGateRun(): void {
  const own = process.env.WST_ITEM;
  if (!own) return;
  const refused = withLock(() => {
    const item = getItem(own);
    const runs = num(item, 'gate_runs') + 1;
    const limit = budget(ctx().workflow, 'gate_runs');
    if (runs > limit) {
      blockItem(item, `the ${prop(item, 'stage')} stage has run its ${limit} gate runs`);
      return `No more gate runs: the stage has used its ${limit}; ${own} is blocked.`;
    }
    writeItem(item, { gate_runs: runs });
    return '';
  });
  if (refused) throw new Refusal(refused);
}

/** A gate run the host lost: given back, as a hung gate the queue stops isn't charged (the cloud design 4.8). */
function refundGateRun(): void {
  const own = process.env.WST_ITEM;
  if (!own) return;
  withLock(() => {
    const item = getItem(own);
    const runs = num(item, 'gate_runs');
    if (runs > 0) writeItem(item, { gate_runs: runs - 1 });
  });
}

export interface GateResultLine { gate: string; line: string; exitCode: number; log: string; minutes: number }

/** Runs the gates in order through the queue and records each; prints like gate.ps1 did. */
/**
 * A stage's session runs no Windows gate but its item's own (OQ-40: Linux in every item, Windows once a night on
 * the main branch). Saying so in the repo note wasn't enough: the pilot's sessions added `ky-win ky-ui-win` to their
 * Linux gates four times in a night, about 25 minutes each, with the other item waiting behind them (12/15).
 */
export function refuseOtherWindowsGates(catalog: Catalog, gates: string[], itemName = process.env.WST_ITEM ?? ''): void {
  if (!itemName) return;
  const repo = getRepo(linkTarget(getItem(itemName).props.repo));
  const own = repo.gates ? resolveGates(catalog, [repo.gates]) : [];
  const extra = gates.filter((g) => /-win$/.test(g) && !own.includes(g));
  if (extra.length) throw new Refusal(`${extra.join(' and ')}: an item doesn't run Windows gates. ${itemName}'s gates are ${repo.gates} (${own.join(', ')}); Windows runs once a night on ${repo.main}. Nothing in your Done when needs it: carry on without it.`);
}

/**
 * A filter names spec files (a UI gate's `{karma_filter}`) or C++ tests (`{filter_arg}`), never both. Given to a group,
 * it went to every gate: `wst gate cs-item --filter 'AfterRecordingTest.*'` found no spec and failed each time, though
 * the tests it named passed (12/27). The gates that can't take it are left out, unless no gate asked for can.
 */
export function gatesForFilter(catalog: Catalog, gates: string[], filter = ''): string[] {
  if (!filter) return gates;
  const specs = /\.ts\b|\*\*|^\{?src\//.test(filter);
  const has = (g: string, value: string): boolean => {
    const def = catalog.gates.get(g)!;
    return `${def.script}\n${def.sh ?? ''}`.includes(value);
  };
  const takes = gates.filter((g) => has(g, specs ? '{karma_filter}' : '{filter_arg}'));
  if (!takes.length) return gates;
  const other = specs ? '{filter_arg}' : '{karma_filter}';
  return gates.filter((g) => takes.includes(g) || !has(g, other));
}

export function runGates(names: string[], o: { stream?: string; filter?: string; priority?: number; noWait?: boolean; minFreeGB?: number; again?: boolean; onRun?: () => void; print?: (l: string) => void } = {}): GateResultLine[] {
  const print = o.print ?? ((l: string) => process.stdout.write(l + '\n'));
  const asked = new Date().toISOString();   // every gate of this call keeps its place in the queue
  const catalog = loadGates();
  const asGiven = resolveGates(catalog, names);
  refuseOtherWindowsGates(catalog, asGiven);
  const gates = gatesForFilter(catalog, asGiven, o.filter);
  const left = asGiven.filter((g) => !gates.includes(g));
  if (left.length) print(`Not run: ${left.join(', ')}. The filter "${o.filter}" isn't for ${left.length > 1 ? 'them' : 'it'}.`);
  const file = findStreamFile(o.stream || process.cwd());
  if (o.stream && !file) throw new Refusal(`No stream.json in ${o.stream} or above it.`);
  const settings = streamSettings(file);
  // A cloud slot's shadow: its gates run on its host, from their sh blocks (a gate with only a bat one is refused).
  const host = streamHost(file);
  const defs = new Map(gates.map((g) => [g, host ? gateForCloud(catalog.gates.get(g)!, host.name) : catalog.gates.get(g)!]));
  // The workflow's own tests go after every item's: on 12/15 they held the pilot up for 40 minutes.
  const own = !process.env.WST_ITEM && gates.every((g) => catalog.gates.get(g)?.repo === 'workstation_tools');
  const priority = o.priority ?? (own ? 5 : settings.priority);
  removeOldLogs();
  const item = settings.item || process.env.WST_ITEM || '';
  let commit = '';
  if (settings.repo && settings.repos[settings.repo]) {
    try {
      commit = gitOut(settings.repos[settings.repo], 'rev-parse', '--short', 'HEAD');
    } catch {
      commit = '';
    }
  }
  const folder = settings.repos[settings.repo];
  // With uncommitted changes the result isn't that commit's: it's recorded, and counts for nothing.
  // The shadow of a cloud slot is always clean: the host's clone is asked.
  const dirty = !!commit && (host ? remoteStatus(host, toRemote(host, folder)).dirty.length > 0 : !!git(folder, 'status', '--porcelain', '--untracked-files=no').stdout.trim());
  const same = sameCode(folder ?? process.cwd(), settings.repo ?? '');
  const rows = item && commit && !dirty && !o.filter && !o.again ? provenRows(item) : [];
  const out: GateResultLine[] = [];
  let counted = false;
  for (const name of gates) {
    const had = latestPerGate(rows.filter((r) => same(r.gate, r.commit, commit))).find((r) => r.gate === name);
    if (had?.passed) {
      print(`${had.line}\n  passed on ${had.commit.slice(0, 7)}, and nothing it covers has changed since: not run again (--again runs it).`);
      out.push({ gate: name, line: had.line, exitCode: 0, log: had.log, minutes: 0 });
      continue;
    }
    if (!counted) o.onRun?.();
    counted = true;
    const gate = defs.get(name)!;
    // One of this machine's slots: a cloud host with CPUs to spare runs it, on the worktree as it stands (lend.ts).
    const lender = host ? undefined : borrowHost(gate, settings, print);
    const on = host ?? lender;
    const script = (at: Host | undefined): string => at
      ? fillScript(catalog, host ? gate : gateForCloud(gate, at.name), settingsOnHost(settings, (p) => toRemote(at, p)), { filter: o.filter, running: [], tools: toRemote(at, toolsDir()), onHost: true, cpusEach: machineLimits(at)?.cpusEach })
      : fillScript(catalog, gate, settings, { filter: o.filter, running });
    const running = !host && process.platform === 'win32' && gate.lang === 'bat' && gate.script.includes(':programs') ? runningFromBuild(catalog, gate, settings) : [];
    print(`[${displayTime().split(' ').slice(1).join(' ')}] ${gate.label} for ${settings.name}: queued${on ? ` on ${on.name}` : ''}, priority ${priorityName(priority)}`);
    const limit = jobMinutes(name);
    const inCloud = on ? runCloudJob(on, name, script(on), { stream: settings.name, priority, asked, minFreeGB: o.minFreeGB, say: (l) => print(l) }) : undefined;
    if (lender && inCloud?.hostLost) print(`${lender.name} stopped answering during the gate: it runs on this machine instead.`);
    const run = inCloud && !(lender && inCloud.hostLost)
      ? inCloud
      : runQueuedJob(name, script(undefined), gate.lang, { stream: settings.name, priority, asked, noWait: o.noWait, minFreeGB: o.minFreeGB, say: (l) => print(l) });
    if ('hostLost' in run && run.hostLost) {
      // Not a result: nothing in results.log, and the run is given back to the stage.
      refundGateRun();
      const lost = `${gate.label}: FAILED: ${host!.name} stopped answering during the gate; it wasn't counted. Run it again once the host is back.`;
      print(`  log: ${run.log}`);
      print(lost);
      out.push({ gate: name, line: lost, exitCode: 1, log: run.log, minutes: 0 });
      continue;
    }
    const line = stoppedLine(gate.label, run.exitCode, limit) || formatGateResult(gate.label, readGateLog(readText(run.log), gate.patterns), run.exitCode);
    const minutes = Math.round((run.ended.getTime() - run.started.getTime()) / 6000) / 10;
    fs.mkdirSync(path.dirname(resultsLog()), { recursive: true });
    fs.appendFileSync(resultsLog(), [localStamp(run.started).replace('T', ' ').slice(0, 16), settings.name, name, run.exitCode, minutes, line, run.log, item, settings.branch, dirty ? `uncommitted changes on ${commit}` : commit, ...(o.filter ? [o.filter] : [])].join('\t') + '\n', 'utf8');
    if (gate.night && !host) recordNight(gate, catalog, settings, run);
    print(`  log: ${run.log} (${minutes} min)`);
    print(line);
    out.push({ gate: name, line, exitCode: run.exitCode, log: run.log, minutes });
  }
  return out;
}

function runningFromBuild(catalog: Catalog, gate: GateDef, s: StreamSettings): string[] {
  try {
    const build = fillScript(catalog, { ...gate, script: '{build_folder}', lang: 'sh' }, s);
    return runningFrom(build, processes());
  } catch {
    return [];
  }
}

/** A night check's line in the Night report (checks\shared\record-night.mts), read from its gate's log. */
function recordNight(gate: GateDef, catalog: Catalog, s: StreamSettings, run: JobRun): void {
  spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'checks', 'shared', 'record-night.mts'),
    '--check', gate.night!.check, '--repo', gate.repo, '--folder', nightFolder(catalog, gate, s), '--log', run.log, '--exit', String(run.exitCode), '--kind', gate.night!.kind],
  { stdio: 'inherit', env: { ...process.env, WORKSTATION_WORK_VAULT: workVault() } });
}

export function queueStatusLines(): string[] {
  const lines: string[] = [];
  const running = runningJobs();
  for (const r of running) lines.push(`Running: ${r.job} for ${r.stream}, priority ${priorityName(r.priority)}, since ${displayTime(new Date(r.since))}. Log: ${r.log}`);
  if (!running.length) lines.push('Running: nothing');
  for (const w of waitingTickets()) {
    const level = effectivePriority(w.priority, w.since);
    lines.push(`Waiting: ${w.job} for ${w.stream}, priority ${priorityName(level)}${level !== w.priority ? ` (raised from ${priorityName(w.priority)} after waiting)` : ''}, since ${displayTime(new Date(w.since))}`);
  }
  return lines;
}

/** wst gate <gates> [--stream <folder>] [--filter <f>] [--priority 1-5] [--no-wait] [--again] [--min-free-gb n] | --status | --list */
export function gateCommand(args: Args): { code: number; out: string[]; results?: string[] } {
  if (args.list) {
    const c = loadGates();
    return { code: 0, out: ['Gates:', ...[...c.gates.values()].map((g) => `  ${g.name.padEnd(20)} ${g.label} (${g.repo})`), 'Groups:', ...[...c.groups].map(([k, v]) => `  ${k.padEnd(20)} ${v.join(', ')}`)] };
  }
  if (args.status) {
    const out = queueStatusLines();
    if (process.env.WST_QUEUE_QUIET !== '1') {
      const busy = heavyWork(processes(), dockerContainers(), workRules(), new Set([process.pid]));
      if (busy.length) out.push(`Heavy work outside the queue: ${busy.join('; ')}`);
      out.push(`Free memory: ${freeMemoryGB().toFixed(1)} GB`);
    }
    if (fs.existsSync(resultsLog())) {
      out.push('Last results:');
      for (const l of readText(resultsLog()).trim().split(/\r?\n/).slice(-10)) {
        const f = l.split('\t');
        out.push(`  ${f[0]}  ${f[1]}  ${f[5]}`);
      }
    }
    return { code: 0, out };
  }
  if (!args._.length) throw new Refusal('wst gate needs the gates (or groups) to run, or --status, or --list.', 2);
  const p = flag(args, 'priority');
  if (p && !/^[1-5]$/.test(p)) throw new Refusal(`--priority is 1 (Urgent) to 5 (Someday), not '${p}'.`, 2);
  const results = runGates(args._, {
    again: !!args.again, onRun: () => { if (!flag(args, 'filter')) countGateRun(); }, // a filtered run is a quick look: it costs nothing and passes nothing
    stream: flag(args, 'stream'), filter: flag(args, 'filter'), priority: p ? Number(p) : undefined,
    noWait: !!args['no-wait'], minFreeGB: flag(args, 'min-free-gb') ? Number(flag(args, 'min-free-gb')) : undefined,
  });
  return { code: results.some((r) => / FAILED: |: FAILED: /.test(r.line)) ? 1 : 0, out: [], results: results.map((r) => `${r.line} (log: ${r.log})`) };
}

/** Holds the queue for a `wst dev` part (dev\queue.mts): prints READY, holds until stdin closes. */
export function holdQueue(args: Args): { code: number; out: string[] } {
  const job = flag(args, 'job') || 'dev';
  const priority = Number(flag(args, 'priority') || 3);
  const say = (l: string): void => void process.stdout.write(l + '\n');
  const minFreeGB = flag(args, 'min-free-gb') ? Number(flag(args, 'min-free-gb')) : undefined;
  // Like a gate (runQueuedJob), it waits for a quiet machine first in line: on 12/19 a dev build held the queue
  // while the pushed item's CI ran, and three High gates waited behind it.
  const quiet = quietFor({ minFreeGB, say, job });
  const handle = enterQueue(job, { stream: flag(args, 'stream') || 'dev', priority, say, ready: quiet.ready });
  try {
    quiet.wait();
    say(`WST-QUEUE-LANE ${handle.lane}`);
    say('WST-QUEUE-READY');
    try {
      fs.readFileSync(0);
    } catch {
      /* stdin closed */
    }
  } finally {
    exitQueue(handle);
  }
  return { code: 0, out: [] };
}

// ---------------------------------------------------------------- wst replay

export interface ReplayResult { reproduced: boolean; line: string; log: string }

/**
 * Runs replay scripts through the queue with the repo note's `#### replay` script: a fresh stream_* database
 * and the slot's server, then the script; `REPLAY reproduced` (the script failed: the bug is there) or
 * `REPLAY not reproduced` is its last word. A note whose script takes `{replay_scripts}` runs them all in one
 * job, on one build; one with `{replay_script}` gets a job each. One that gave no result has no line.
 * A cloud slot's run on its host, in the slot's clone there, like its gates (12/22: each built the whole server here,
 * behind this machine's own work). A host that doesn't answer (powered off since) leaves them to this machine.
 */
export function runReplays(repoName: string, scripts: string[], o: { commit?: string; slot?: string; priority?: number } = {}): (ReplayResult & { exitCode: number })[] {
  const catalog = loadGates();
  const def = [...catalog.gates.values()].find((g) => g.repo === repoName && g.name === `${catalogPrefix(catalog, repoName)}replay`);
  if (!def) throw new Refusal(`${repoName}.md § Gates has no replay gate (a row for \`${catalogPrefix(catalog, repoName)}replay\` and its "#### ${catalogPrefix(catalog, repoName)}replay" script): nothing says how to replay a finding there.`);
  const file = o.slot ? findStreamFile(o.slot) : null;
  const settings = streamSettings(file);
  const own = streamHost(file);
  const host = own && (def.lang === 'sh' || def.sh !== undefined) && reachable(own) ? own : undefined;
  const gate = host ? gateForCloud(def, host.name) : def;
  const used = host ? settingsOnHost(settings, (p) => toRemote(host, p)) : settings;
  if (host && o.commit) sendCommit(host, path.dirname(file!), o.commit);
  const paths = host ? sendReplays(host, scripts) : scripts;
  // Windows ends a command line at 8,191 characters: twenty paths fit with room to spare.
  const together = def.script.includes('{replay_scripts}') ? 20 : 1;
  const out: (ReplayResult & { exitCode: number })[] = [];
  for (let i = 0; i < scripts.length; i += together) {
    const some = paths.slice(i, i + together);
    const filled = fillScript(catalog, { ...gate, script: gate.script.replaceAll('{replay_scripts}', some.join('|')).replaceAll('{replay_script}', some[0]).replaceAll('{replay_commit}', o.commit ?? '') }, used, host ? { tools: toRemote(host, toolsDir()), onHost: true, cpusEach: machineLimits(host)?.cpusEach } : {});
    const at = { stream: settings.name, priority: o.priority ?? settings.priority };
    const run = host ? runCloudJob(host, def.name, filled, at) : runQueuedJob(def.name, filled, def.lang, at);
    const text = readText(run.log);
    const parts = some.length > 1 ? text.split(/^REPLAY SCRIPT /m).slice(1) : [`${some[0]}\n${text}`];
    for (const script of some) {
      const part = parts.find((p) => p.split(/\r?\n/)[0].trim() === script) ?? '';
      const line = [...part.matchAll(/^REPLAY (reproduced|not reproduced)\r?$/gm)].pop()?.[1] ?? '';
      out.push({ reproduced: line === 'reproduced', line, log: run.log, exitCode: run.exitCode });
    }
  }
  return out;
}

function noResult(r: { log: string; exitCode: number }): string {
  return `The replay printed no "REPLAY reproduced" or "REPLAY not reproduced" line (exit ${r.exitCode}); its log: ${r.log}`;
}

/**
 * Whether each script gives the wanted result at a commit, all of them on one build. Once one has, it isn't run
 * again there: the code and a script don't change, and a fix stage's check ran all 14 again at every try (the pilot,
 * 12/15). The same code under another commit id counts too. A result that isn't the wanted one is never kept. Two
 * checks asking at once (the session's own, and the Stop hook's when the session waits for it) take turns, so the
 * second reads what the first proved. A script with no result stops it all, unless `noResultOk`: it's then just not ok.
 */
export function replaysGive(want: 'reproduced' | 'not reproduced', repoName: string, scripts: string[], o: { commit: string; slot: string; noResultOk?: boolean }): { ok: boolean; log: string }[] {
  if (!scripts.length) return [];
  const code = git(o.slot, 'rev-parse', '--verify', '-q', `${o.commit}^{tree}`).stdout.trim() || o.commit;
  const keys = scripts.map((s) => [repoName, code, createHash('sha256').update(fs.readFileSync(s)).digest('hex'), want].join(' '));
  const file = path.join(stateDir(), 'queue', 'replays.jsonl');
  const proved = (): (string | undefined)[] => {
    const rows = fs.existsSync(file) ? readText(file).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { key: string; log: string }) : [];
    return keys.map((k) => rows.find((r) => r.key === k)?.log);
  };
  const turn = path.join(stateDir(), 'queue', 'proving', `${createHash('sha256').update([repoName, code, want].join(' ')).digest('hex').slice(0, 24)}.json`);
  fs.mkdirSync(path.dirname(turn), { recursive: true });
  for (;;) {
    const before = proved();
    if (before.every((l) => l !== undefined)) return before.map((log) => ({ ok: true, log: log! }));
    try {
      fs.writeFileSync(turn, JSON.stringify({ pid: process.pid, started: selfStarted() }), { flag: 'wx' });
      break;
    } catch {
      let owner = { pid: 0, started: 0 };
      try {
        owner = JSON.parse(readText(turn));
      } catch {
        /* just written or just removed: look again */
      }
      // Its owner was stopped: the turn is free.
      if (owner.pid && !ownerAlive(owner.pid, owner.started || undefined)) fs.rmSync(turn, { force: true });
      else sleep(1000);
    }
  }
  try {
    const have = proved();
    const todo = scripts.map((_, i) => i).filter((i) => have[i] === undefined);
    const ran = runReplays(repoName, todo.map((i) => scripts[i]), o);
    const none = ran.find((r) => !r.line);
    const out = have.map((log) => ({ ok: log !== undefined, log: log ?? '' }));
    todo.forEach((i, n) => {
      const ok = ran[n].line === want;
      if (ok) appendJsonl(file, { key: keys[i], log: ran[n].log, at: localStamp() });
      out[i] = { ok, log: ran[n].log };
    });
    // What the others proved is kept: the next try runs only the one that stopped.
    if (none && !o.noResultOk) throw new Refusal(noResult(none));
    return out;
  } finally {
    fs.rmSync(turn, { force: true });
  }
}

/**
 * wst replayAgain "<finding>" --reason "<what was wrong with the first replay>" [--script <corrected .mjs>]: for the
 * break-it fix stage. A finding dropped because its replay was wrong, or a replay that can't tell, held items up for
 * the owner (12/16, VAMP 1 and 4). What counts is the proof: on the code the finding was found on, the script must fail.
 * Then the finding is to be fixed here, and a corrected script takes the recorded one's place (kept as .first.mjs).
 * The build stage of an item made from the finding may correct its script too (12/22: one recorded before the studio's
 * waiver stopped at it on any code, so a finished fix couldn't be proved). It is the check on that stage's own fix, so
 * it must prove both: the script fails on the item's base and passes on HEAD.
 */
export function replayAgain(args: Args): { code: number; out: string[] } {
  const reason = flag(args, 'reason').trim();
  if (!args._[0] || !reason || reason === 'true') throw new Refusal('replayAgain needs the finding and --reason "<what was wrong with the first replay>".', 2);
  const finding = getFinding(String(args._[0]));
  const made = linkTarget(finding.props.work_item);
  const maker = made ? listItems().find((i) => i.name === made && linkTarget(i.props.finding) === finding.name) : undefined;
  const building = !!maker && prop(maker, 'stage') === 'build' && prop(maker, 'stage_state') === 'running' && !!prop(maker, 'slot');
  const item = building ? maker : getItem(linkTarget(finding.props.related_item) || '(none)');
  if (process.env.WST_ITEM && process.env.WST_ITEM !== item.name) throw new Refusal(`${finding.name} is ${item.name}'s finding, not yours.`);
  if (!building && (prop(item, 'stage') !== 'breakit-fix' || prop(item, 'stage_state') !== 'running' || !prop(item, 'slot'))) throw new Refusal(`replayAgain is the break-it fix stage's, or the build stage's of the item made from the finding, in its slot; ${item.name} is at ${prop(item, 'stage') || 'no stage'} (${prop(item, 'stage_state')}).`);
  const dropped = prop(finding, 'status') === 'dropped';
  if (dropped && !prop(finding, 'decision').startsWith('dropped: did not reproduce')) throw new Refusal(`${finding.name} was dropped for another reason (${prop(finding, 'decision') || 'by the owner'}): that stands.`);
  if (!prop(finding, 'replay_script')) throw new Refusal(`${finding.name} has no replay script: its steps show it.`);
  const recorded = path.join(workVault(), prop(finding, 'replay_script'));
  const given = flag(args, 'script');
  if (given && !fs.existsSync(given)) throw new Refusal(`--script ${given} doesn't exist.`);
  if (building && !given) throw new Refusal('In the build stage, replayAgain corrects the script: give the corrected copy with --script. `wst check finding-fixed` runs the recorded one.', 2);
  const repoName = linkTarget(item.props.repo);
  const slot = slotPlace(getRepo(repoName), prop(item, 'slot')).folder;
  const commit = prop(building ? item : finding, building ? 'base_commit' : 'found_commit');
  if (!commit) throw new Refusal(building ? `${item.name} has no base_commit.` : `${finding.name} doesn't say which commit it was found on.`);
  let log: string;
  if (building) {
    // Both results are remembered, so finding-fixed has nothing left to build.
    const after = replaysGive('not reproduced', repoName, [given], { commit: 'HEAD', slot })[0];
    if (!after.ok) throw new Refusal(`It still reproduces on HEAD, so nothing changes (log: ${after.log}).`);
    const before = replaysGive('reproduced', repoName, [given], { commit, slot })[0];
    if (!before.ok) throw new Refusal(`It doesn't reproduce on ${commit}, the item's base, so nothing changes (log: ${before.log}).`);
    log = before.log;
  } else {
    const r = runReplays(repoName, [given || recorded], { commit, slot })[0];
    if (!r.line) throw new Refusal(noResult(r));
    if (!r.reproduced) throw new Refusal(`It doesn't reproduce on ${commit}, the code it was found on, so nothing changes (log: ${r.log}).`);
    log = r.log;
  }
  withLock(() => {
    if (given) {
      const first = recorded.replace(/(\.\w+)$/, '.first$1');
      if (!fs.existsSync(first)) fs.copyFileSync(recorded, first);
      fs.copyFileSync(given, recorded);
    }
    writeFinding(getFinding(finding.name), { reproduced: 'reproduced', ...(dropped ? { decision: 'fixed in the item', status: 'open' } : {}) },
      `replayed again${given ? ' with a corrected script' : ''} on ${commit}: reproduced (${reason})`, dropped ? `the first replay was wrong: ${reason}` : '');
  });
  return { code: 0, out: ['reproduced', dropped ? `${finding.name} is to be fixed in the item: answer it under \`## Break it\`.` : `${finding.name}: the corrected script is its replay now.`, `log: ${log}`] };
}

/** A repo's gates share a prefix (`ky-`): its replay gate is `<prefix>replay`. */
function catalogPrefix(catalog: Catalog, repoName: string): string {
  const shortName = catalog.notes.get(repoName)?.shortName ?? '';
  return shortName ? `${shortName}-` : '';
}

/**
 * The slot a replay runs in when none is named: the item's own in its session, else the repo note's. Never one
 * another item is working in: a replay checks commits out there, and gives it a blank database (12/16, 1:29 AM:
 * one item's replays ran in the other's slot while its tests did).
 */
function ownSlot(repoName: string): string {
  const repo = getRepo(repoName);
  const me = process.env.WST_ITEM ? getItem(process.env.WST_ITEM) : null;
  if (me && prop(me, 'slot') && linkTarget(me.props.repo) === repoName) return slotPlace(repo, prop(me, 'slot')).folder;
  const holder = listItems().find((i) => i.name !== me?.name && linkTarget(i.props.repo) === repoName && list(i, 'holds').includes('slot:b'));
  if (holder) throw new Refusal(`${holder.name} is working in slot b, where a replay runs unless it's told another: name a free slot with --slot <folder>.`);
  return '';
}

/**
 * wst replay <finding> [<finding>...] [--commit <c>] [--slot <folder>]: records the result on each finding, unless
 * --commit names a build to try. Each runs on the commit it was found on, not on what the slot has now: another item
 * may have the slot since (12/22: eight findings waited to be replayed on another item's branch, where "not
 * reproduced" would have dropped them). Those found on one commit share a build.
 */
export function replayCommand(args: Args): { code: number; out: string[] } {
  const names = flag(args, 'finding') ? [flag(args, 'finding')] : args._.map(String);
  if (!names.length) throw new Refusal('wst replay needs the finding: wst replay "<finding>" (or --finding).', 2);
  const commit = flag(args, 'commit');
  const limit = budget(ctx().workflow, 'replays');
  const todo = names.map((name) => {
    const finding = getFinding(name);
    const scriptRel = prop(finding, 'replay_script');
    if (!scriptRel) throw new Refusal(`${finding.name} has no replay script (a ${prop(finding, 'kind')} finding is shown by its steps, not replayed).`);
    const script = path.join(workVault(), scriptRel);
    if (!fs.existsSync(script)) throw new Refusal(`${finding.name}'s replay script ${script} doesn't exist.`);
    const related = linkTarget(finding.props.related_item);
    const repoName = related ? linkTarget(getItem(related).props.repo) : flag(args, 'repo');
    if (!repoName) throw new Refusal(`${finding.name} came from an explore run: say which repo with --repo.`);
    if (!commit && num(finding, 'replays') >= limit) throw new Refusal(`${finding.name} has been replayed already (${prop(finding, 'reproduced')}); there's no second try.`);
    return { name, script, repoName, commit: commit || prop(finding, 'found_commit') };
  });
  const repos = [...new Set(todo.map((t) => t.repoName))];
  if (repos.length > 1) throw new Refusal(`wst replay takes one repo's findings at a time, not ${repos.join(' and ')}'s.`);
  const slot = flag(args, 'slot') || ownSlot(repos[0]);
  const results: ReturnType<typeof runReplays> = [];
  for (const on of new Set(todo.map((t) => t.commit))) {
    const some = todo.map((_, i) => i).filter((i) => todo[i].commit === on);
    runReplays(repos[0], some.map((i) => todo[i].script), { commit: on, slot }).forEach((r, n) => { results[some[n]] = r; });
  }
  const out: string[] = [];
  todo.forEach((t, i) => {
    const r = results[i];
    const said = todo.length > 1 ? `${t.name}: ` : '';
    if (!r.line) return out.push(`${said}${noResult(r)}`);
    out.push(`${said}${r.line}`);
    if (commit) return;
    withLock(() => {
      const f = getFinding(t.name);
      const values: Record<string, string | number> = { reproduced: r.line, replays: num(f, 'replays') + 1 };
      if (!r.reproduced) Object.assign(values, { status: 'dropped', decision: 'dropped: did not reproduce' });
      writeFinding(f, values, `replayed: ${r.line}`);
    });
  });
  if (!commit) out.push(...[...new Set(results.map((r) => r.log))].map((l) => `log: ${l}`));
  return { code: results.every((r) => r.line) ? 0 : 1, out };
}
