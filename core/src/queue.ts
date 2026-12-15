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
import { fillScript, findStreamFile, loadGates, nightFolder, resolveGates, streamSettings } from './gatedefs.ts';
import type { Catalog, GateDef, StreamSettings } from './gatedefs.ts';
import { formatGateResult, readGateLog } from './gatelog.ts';
import { gitOut, revParse } from './git.ts';
import { getFinding, getItem, getRepo, num, prop } from './items.ts';
import { appendJsonl, ctx, flag, Refusal, writeItem } from './kernel.ts';
import type { Args } from './kernel.ts';
import { dockerContainers, freeMemoryGB, heavyWork, processes, quietRules, runningFrom } from './machine.ts';
import { displayTime, localStamp, now, resultsLog, stateDir, toolsDir, workVault } from './paths.ts';
import { blockItem } from './state.ts';
import { writeFinding } from './tasks.ts';
import { linkTarget, ownerAlive, readText, selfStarted, sleep, withLock } from './vault.ts';

export const queueDir = (): string => path.join(stateDir(), 'queue');
const PRIORITY_NAMES = ['', 'Urgent', 'High', 'Normal', 'Low', 'Someday'];
export const priorityName = (p: number): string => (p >= 1 && p <= 5 ? `${p} ${PRIORITY_NAMES[p]}` : String(p));
const AGING_HOURS = 2;

export interface Ticket { job: string; stream: string; priority: number; pid: number; since: string; log?: string; file: string }

/** A job's priority after waiting: one level higher for every 2 hours, never above 1. */
export function effectivePriority(priority: number, since: string, at: Date = now()): number {
  const levels = Math.max(0, Math.floor((at.getTime() - new Date(since).getTime()) / 3_600_000 / AGING_HOURS));
  return Math.max(1, priority - levels);
}

/** The order waiting tickets run in: effective priority, then arrival, then ticket file name. */
export function queueOrder(tickets: Ticket[], at: Date = now()): Ticket[] {
  return [...tickets].sort((a, b) => effectivePriority(a.priority, a.since, at) - effectivePriority(b.priority, b.since, at)
    || new Date(a.since).getTime() - new Date(b.since).getTime() || a.file.localeCompare(b.file));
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

export function runningJob(): Ticket | null {
  const file = path.join(queueDir(), 'running.json');
  return fs.existsSync(file) ? readTicket(file) : null;
}

export interface QueueHandle { running: string; job: string }

export interface EnterOptions { stream?: string; priority?: number; log?: string; maxWaitMinutes?: number; say?: (line: string) => void }

/** Waits for the job's turn and takes the queue. Release with exitQueue (a crash releases it by dying). */
export function enterQueue(job: string, o: EnterOptions = {}): QueueHandle {
  const say = o.say ?? (() => undefined);
  const dir = path.join(queueDir(), 'waiting');
  fs.mkdirSync(dir, { recursive: true });
  const since = new Date();
  const name = `${localStamp(since).replace(/[-:T]/g, '')}${String(since.getMilliseconds()).padStart(3, '0')}-${process.pid}.json`;
  const ticket = path.join(dir, name);
  const record = { job, stream: o.stream ?? 'master', priority: o.priority ?? 3, pid: process.pid, started: selfStarted(), since: since.toISOString(), log: o.log ?? '' };
  fs.writeFileSync(`${ticket}.partial`, JSON.stringify(record));
  fs.renameSync(`${ticket}.partial`, ticket);
  const running = path.join(queueDir(), 'running.json');
  const deadline = Date.now() + (o.maxWaitMinutes ?? 600) * 60_000;
  let said = false;
  try {
    for (;;) {
      const order = waitingTickets(true);
      if (order[0]?.file === name) {
        let got = false;
        try {
          fs.writeFileSync(running, JSON.stringify({ ...record, since: new Date().toISOString() }), { flag: 'wx' });
          got = true;
        } catch {
          // Its holder died without letting go: take it aside, unless someone else just did.
          if (fs.existsSync(running) && !runningJob()) {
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
          const again = waitingTickets();
          if (!again.length || again[0].file === name) break;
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
  return { running, job };
}

export function exitQueue(h: QueueHandle): void {
  try {
    if (JSON.parse(fs.readFileSync(h.running, 'utf8')).pid === process.pid) fs.rmSync(h.running, { force: true });
  } catch {
    /* already gone */
  }
}

/** Returns once nothing heavy runs outside the queue and enough memory is free; refuses after the wait (or at once with noWait). */
export function waitQuiet(o: { minFreeGB?: number; noWait?: boolean; say?: (l: string) => void } = {}): void {
  if (process.env.WST_QUEUE_QUIET === '1') return;
  const rules = quietRules();
  const minFree = o.minFreeGB ?? rules.minFreeGB;
  const start = Date.now();
  let last = '';
  for (;;) {
    const reasons = heavyWork(processes(), dockerContainers(), rules, new Set([process.pid]));
    const free = freeMemoryGB();
    if (free < minFree) reasons.push(`only ${free.toFixed(1)} GB free, needs ${minFree}`);
    if (!reasons.length) return;
    const said = reasons.join('; ');
    if (o.noWait) throw new Refusal(`Not starting, the machine is busy: ${said}`);
    if (Date.now() - start > rules.maxWaitMinutes * 60_000) throw new Refusal(`Gave up after ${rules.maxWaitMinutes} minutes. Still busy: ${said}`);
    if (said !== last) o.say?.(`Waiting for the machine: ${said}`);
    last = said;
    sleep(15_000);
  }
}

/** The environment for a script the kernel runs: never the credit key (D18), whoever called. */
export function withoutKey(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

/**
 * How many minutes one gate may run (Workflow.md § Build queue): four times its longest passing run on record,
 * never under 20 or over 120; 120 with no record. On 12/15 a 90-second gate hung, and the 2 hours every gate had
 * would have held the pilot's gates behind it all that time.
 */
export function jobMinutes(gate: string, file = resultsLog()): number {
  const set = Number(process.env.WST_GATE_MINUTES);
  if (set) return set;
  if (!fs.existsSync(file)) return 120;
  const passed = readText(file).split(/\r?\n/).map((l) => l.split('\t')).filter((f) => f[2] === gate && f[3] === '0').map((f) => Number(f[4]) || 0);
  return passed.length ? Math.min(120, Math.max(20, Math.ceil(4 * Math.max(...passed)))) : 120;
}
export const STOPPED_AT_LIMIT = 124;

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
export function runQueuedJob(job: string, script: string, lang: 'bat' | 'sh', o: EnterOptions & { minFreeGB?: number; noWait?: boolean } = {}): JobRun {
  const logs = path.join(queueDir(), 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const t = localStamp();
  const stamp = `${t.slice(0, 10)}_${t.slice(11).replace(/:/g, '')}`;
  const log = path.join(logs, `${stamp}_${`${o.stream ?? 'master'} ${job}`.replace(/[^\w.-]+/g, '_')}.log`);
  const handle = enterQueue(job, { ...o, log });
  try {
    waitQuiet({ minFreeGB: o.minFreeGB, noWait: o.noWait, say: o.say });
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
const GATE_SWITCHES: Record<string, string> = { nowait: 'no-wait', status: 'status', list: 'list' };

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

export function runGates(names: string[], o: { stream?: string; filter?: string; priority?: number; noWait?: boolean; minFreeGB?: number; print?: (l: string) => void } = {}): GateResultLine[] {
  const print = o.print ?? ((l: string) => process.stdout.write(l + '\n'));
  const catalog = loadGates();
  const gates = resolveGates(catalog, names);
  refuseOtherWindowsGates(catalog, gates);
  const file = findStreamFile(o.stream || process.cwd());
  if (o.stream && !file) throw new Refusal(`No stream.json in ${o.stream} or above it.`);
  const settings = streamSettings(file);
  const priority = o.priority ?? settings.priority;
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
  const out: GateResultLine[] = [];
  for (const name of gates) {
    const gate = catalog.gates.get(name)!;
    const running = process.platform === 'win32' && gate.lang === 'bat' && gate.script.includes(':programs') ? runningFromBuild(catalog, gate, settings) : [];
    const script = fillScript(catalog, gate, settings, { filter: o.filter, running });
    print(`[${displayTime().split(' ').slice(1).join(' ')}] ${gate.label} for ${settings.name}: queued, priority ${priorityName(priority)}`);
    const limit = jobMinutes(name);
    const run = runQueuedJob(name, script, gate.lang, { stream: settings.name, priority, noWait: o.noWait, minFreeGB: o.minFreeGB, say: (l) => print(l) });
    const line = run.exitCode === STOPPED_AT_LIMIT ? `${gate.label}: FAILED: stopped after ${limit} minutes, the limit for one gate` : formatGateResult(gate.label, readGateLog(readText(run.log), gate.patterns), run.exitCode);
    const minutes = Math.round((run.ended.getTime() - run.started.getTime()) / 6000) / 10;
    fs.mkdirSync(path.dirname(resultsLog()), { recursive: true });
    fs.appendFileSync(resultsLog(), [localStamp(run.started).replace('T', ' ').slice(0, 16), settings.name, name, run.exitCode, minutes, line, run.log, item, settings.branch, commit].join('\t') + '\n', 'utf8');
    if (gate.night) recordNight(gate, catalog, settings, run);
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
  const r = runningJob();
  lines.push(r ? `Running: ${r.job} for ${r.stream}, priority ${priorityName(r.priority)}, since ${displayTime(new Date(r.since))}. Log: ${r.log}` : 'Running: nothing');
  for (const w of waitingTickets()) {
    const level = effectivePriority(w.priority, w.since);
    lines.push(`Waiting: ${w.job} for ${w.stream}, priority ${priorityName(level)}${level !== w.priority ? ` (raised from ${priorityName(w.priority)} after waiting)` : ''}, since ${displayTime(new Date(w.since))}`);
  }
  return lines;
}

/** wst gate <gates> [--stream <folder>] [--filter <f>] [--priority 1-5] [--no-wait] [--min-free-gb n] | --status | --list */
export function gateCommand(args: Args): { code: number; out: string[] } {
  if (args.list) {
    const c = loadGates();
    return { code: 0, out: ['Gates:', ...[...c.gates.values()].map((g) => `  ${g.name.padEnd(20)} ${g.label} (${g.repo})`), 'Groups:', ...[...c.groups].map(([k, v]) => `  ${k.padEnd(20)} ${v.join(', ')}`)] };
  }
  if (args.status) {
    const out = queueStatusLines();
    if (process.env.WST_QUEUE_QUIET !== '1') {
      const busy = heavyWork(processes(), dockerContainers(), quietRules(), new Set([process.pid]));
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
  countGateRun();
  const results = runGates(args._, {
    stream: flag(args, 'stream'), filter: flag(args, 'filter'), priority: p ? Number(p) : undefined,
    noWait: !!args['no-wait'], minFreeGB: flag(args, 'min-free-gb') ? Number(flag(args, 'min-free-gb')) : undefined,
  });
  return { code: results.some((r) => / FAILED: |: FAILED: /.test(r.line)) ? 1 : 0, out: [] };
}

/** Holds the queue for a `wst dev` part (dev\queue.mts): prints READY, holds until stdin closes. */
export function holdQueue(args: Args): { code: number; out: string[] } {
  const job = flag(args, 'job') || 'dev';
  const priority = Number(flag(args, 'priority') || 3);
  const say = (l: string): void => void process.stdout.write(l + '\n');
  const handle = enterQueue(job, { stream: flag(args, 'stream') || 'dev', priority, say });
  try {
    waitQuiet({ minFreeGB: flag(args, 'min-free-gb') ? Number(flag(args, 'min-free-gb')) : undefined, say });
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
 * Runs a replay script through the queue with the repo note's `#### replay` script: a fresh stream_*
 * database, the slot's server, then the script; `REPLAY reproduced` (the script failed: the bug is
 * there) or `REPLAY not reproduced` is its last word.
 */
export function runReplay(repoName: string, script: string, o: { commit?: string; slot?: string; priority?: number } = {}): ReplayResult {
  const catalog = loadGates();
  const def = [...catalog.gates.values()].find((g) => g.repo === repoName && g.name === `${catalogPrefix(catalog, repoName)}replay`);
  if (!def) throw new Refusal(`${repoName}.md § Gates has no replay gate (a row for \`${catalogPrefix(catalog, repoName)}replay\` and its "#### ${catalogPrefix(catalog, repoName)}replay" script): nothing says how to replay a finding there.`);
  const file = o.slot ? findStreamFile(o.slot) : null;
  const settings = streamSettings(file);
  const filled = fillScript(catalog, { ...def, script: def.script.replaceAll('{replay_script}', script).replaceAll('{replay_commit}', o.commit ?? '') }, settings);
  const run = runQueuedJob(def.name, filled, def.lang, { stream: settings.name, priority: o.priority ?? 3 });
  const text = readText(run.log);
  const m = [...text.matchAll(/^REPLAY (reproduced|not reproduced)\r?$/gm)].pop();
  if (!m) throw new Refusal(`The replay printed no "REPLAY reproduced" or "REPLAY not reproduced" line (exit ${run.exitCode}); its log: ${run.log}`);
  return { reproduced: m[1] === 'reproduced', line: m[1], log: run.log };
}

/**
 * Whether the script gives the wanted result at a commit. Once it has, it isn't run again: a commit and a script
 * don't change, and a fix stage's check ran all 14 again at every try (the pilot, 12/15). A result that isn't the
 * wanted one is never kept. Two checks asking at once (the session's own, and the Stop hook's when the session
 * waits for it) take turns, so the second reads what the first proved.
 */
export function replayGives(want: 'reproduced' | 'not reproduced', repoName: string, script: string, o: { commit: string; slot: string }): { ok: boolean; log: string } {
  const key = [repoName, revParse(o.slot, o.commit) || o.commit, createHash('sha256').update(fs.readFileSync(script)).digest('hex'), want].join(' ');
  const file = path.join(stateDir(), 'queue', 'replays.jsonl');
  const known = (): { key: string; log: string } | undefined => (fs.existsSync(file) ? readText(file).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { key: string; log: string }).find((r) => r.key === key) : undefined);
  const turn = path.join(stateDir(), 'queue', 'proving', `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`);
  fs.mkdirSync(path.dirname(turn), { recursive: true });
  for (;;) {
    const before = known();
    if (before) return { ok: true, log: before.log };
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
    const r = runReplay(repoName, script, o);
    const ok = r.line === want;
    if (ok) appendJsonl(file, { key, log: r.log, at: localStamp() });
    return { ok, log: r.log };
  } finally {
    fs.rmSync(turn, { force: true });
  }
}

/** A repo's gates share a prefix (`ky-`): its replay gate is `<prefix>replay`. */
function catalogPrefix(catalog: Catalog, repoName: string): string {
  const shortName = catalog.notes.get(repoName)?.shortName ?? '';
  return shortName ? `${shortName}-` : '';
}

/** wst replay <finding> [--commit <c>] [--slot <folder>]: records the result on the finding, unless --commit names a build to try. */
export function replayCommand(args: Args): { code: number; out: string[] } {
  const name = flag(args, 'finding') || args._[0] || '';
  if (!name) throw new Refusal('wst replay needs the finding: wst replay "<finding>" (or --finding).', 2);
  const finding = getFinding(name);
  const scriptRel = prop(finding, 'replay_script');
  if (!scriptRel) throw new Refusal(`${finding.name} has no replay script (a ${prop(finding, 'kind')} finding is shown by its steps, not replayed).`);
  const script = path.join(workVault(), scriptRel);
  if (!fs.existsSync(script)) throw new Refusal(`${finding.name}'s replay script ${script} doesn't exist.`);
  const related = linkTarget(finding.props.related_item);
  const repoName = related ? linkTarget(getItem(related).props.repo) : flag(args, 'repo');
  if (!repoName) throw new Refusal(`${finding.name} came from an explore run: say which repo with --repo.`);
  const commit = flag(args, 'commit');
  if (!commit && num(finding, 'replays') >= budget(ctx().workflow, 'replays')) throw new Refusal(`${finding.name} has been replayed already (${prop(finding, 'reproduced')}); there's no second try.`);
  const r = runReplay(repoName, script, { commit, slot: flag(args, 'slot') });
  if (commit) return { code: 0, out: [r.line] };
  withLock(() => {
    const f = getFinding(name);
    const values: Record<string, string | number> = { reproduced: r.line, replays: num(f, 'replays') + 1 };
    if (!r.reproduced) Object.assign(values, { status: 'dropped', decision: 'dropped: did not reproduce' });
    writeFinding(f, values, `replayed: ${r.line}`);
  });
  return { code: 0, out: [r.line, `log: ${r.log}`] };
}
