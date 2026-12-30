// What runs on this machine, for the build queue's quiet-machine check (Workflow.md § Build queue)
// and the gates' "running from this build folder" rule. The lists are Workflow.md's bullets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadOwner } from './owner.ts';
import { workflowDir } from './paths.ts';
import { codeWords } from './vault.ts';

export interface Proc { pid: number; name: string; path: string; commandLine: string }

/**
 * PowerShell's JSON list of processes. Its console writes some symbols of a command line as bare control characters
 * (an arrow as 0x1A), which JSON refuses: on 12/22 that stopped the gates of four sessions before they began. They
 * become spaces; nothing here reads those symbols.
 */
export function parseProcesses(json: string): Proc[] {
  const list = JSON.parse(json.replace(/[\u0000-\u001f]/g, ' '));
  return (Array.isArray(list) ? list : [list]).map((p) => ({ pid: p.ProcessId, name: p.Name ?? '', path: p.ExecutablePath ?? '', commandLine: p.CommandLine ?? '' }));
}

/**
 * The PowerShell that lists the processes, in ASCII only. Its console's code page turns a curly quote of a command line
 * into a plain one, which ends the JSON's text early: on 12/28 that stopped the gates of four sessions. So each
 * character outside ASCII is written as JSON's own `\uXXXX`.
 */
export const PROCESS_LIST = "$j = Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath,CommandLine | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress; "
  + "[regex]::Replace($j, '[^\\x00-\\x7f]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value })";

/** Whether a Linux process runs in a Docker container, by its `/proc/<pid>/cgroup`. */
export const inContainer = (cgroup: string): boolean => /\/docker[-/][0-9a-f]{12,}/.test(cgroup);

function cgroupOf(pid: number): string {
  try {
    return fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8');
  } catch {
    return '';   // it has ended, or this isn't Linux
  }
}

/**
 * Every process, with its program file and command line (one PowerShell call on Windows, ps elsewhere). Not those in
 * containers: Windows never shows them, but a Linux host's ps does, so on a cloud host a gate's own `creator_tests`
 * counted as work outside the queue and the second lane stood empty (12/24). The containers are looked at by name.
 */
export function processes(cgroup: (pid: number) => string = cgroupOf): Proc[] {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROCESS_LIST],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout.trim()) return [];
    return parseProcesses(r.stdout);
  }
  const r = spawnSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(Boolean).map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\S+)\s*(.*)$/);
    return m ? { pid: Number(m[1]), name: m[2], path: '', commandLine: m[3] } : null;
  }).filter((p): p is Proc => !!p && !inContainer(cgroup(p.pid)));
}

/** The GitHub runner's own container, always running; a second one would be `github-runner-2`. */
const GITHUB_RUNNER = /^github-runner(-|$)/;

/** Whether `docker top` of a GitHub runner shows a job: it starts one `Runner.Worker` for each, and none between jobs. */
export const runnerHasJob = (top: string): boolean => /\bRunner\.Worker\b/.test(top);

/**
 * The containers' names from `docker ps` (name, tab, networks), with GitHub's jobs under names the CI line of
 * Workflow.md can hold. GitLab's runner names its jobs' containers after itself, GitHub's doesn't: a job's own container
 * and its services are `<32 hex digits>_postgres131_d47154`, on a network `github_network_…` made for the job, so each is
 * listed as `github-job-<its name>`. A job without a container runs inside the runner's, which looks the same as when it
 * waits: it's listed as `job in <the runner>`.
 */
export function namedContainers(ps: string, hasJob: (runner: string) => boolean): string[] {
  return ps.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).flatMap((l) => {
    const [name, networks = ''] = l.split('\t');
    if (GITHUB_RUNNER.test(name)) return hasJob(name) ? [name, `job in ${name}`] : [name];
    return [networks.split(',').some((n) => n.startsWith('github_network_')) && !name.startsWith('github-job-') ? `github-job-${name}` : name];
  });
}

const topOf = (container: string): string => spawnSync('docker', ['top', container], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).stdout ?? '';

export function dockerContainers(): string[] {
  const r = spawnSync('docker', ['ps', '--format', '{{.Names}}\t{{.Networks}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? namedContainers(r.stdout, (runner) => runnerHasJob(topOf(runner))) : [];
}

export const freeMemoryGB = (): number => Math.round((os.freemem() / 1024 ** 3) * 10) / 10;

export interface QuietRules { programs: string[]; services: string[]; minFreeGB: number; maxWaitMinutes: number; lanes: number; queueContainers: string[]; secondJobGB: number; ciContainers: string[] }

/** Workflow.md § Build queue's bullets: the programs, the containers that always run, the memory and the wait. */
export function quietRules(dir = workflowDir()): QuietRules {
  const text = fs.readFileSync(path.join(dir, 'Workflow.md'), 'utf8');
  const section = text.split(/^## Build queue\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  const line = (start: RegExp): string => section.split(/\r?\n/).find((l) => start.test(l)) ?? '';
  return {
    programs: codeWords(line(/^\s+- programs:/)),
    services: codeWords(line(/^\s+- any Docker container/)),
    minFreeGB: Number(section.match(/at least \*\*(\d+(?:\.\d+)?) GB\*\*/)?.[1] ?? 10),
    maxWaitMinutes: 60 * Number(section.match(/after \*\*(\d+(?:\.\d+)?) hours\*\*/)?.[1] ?? 3),
    lanes: Number(process.env.WST_QUEUE_LANES || section.match(/at most \*\*(\d+)\*\* heavy jobs at once/i)?.[1] || 1),
    queueContainers: codeWords(line(/^\s+- the queue's own containers/)),
    secondJobGB: Number(section.match(/at least \*\*(\d+(?:\.\d+)?) GB\*\* of Docker's memory/)?.[1] ?? 14),
    ciContainers: codeWords(line(/^\s+- a CI job on this machine/)),
  };
}

/**
 * The same, with owner.config's own Postgres among the containers that always run: for what looks at the work on this
 * machine. How many jobs it has room for needs none.
 */
export function workRules(): QuietRules {
  const rules = quietRules();
  const postgres = loadOwner().test_database?.container;
  return postgres ? { ...rules, services: [...rules.services, postgres] } : rules;
}

/**
 * The CI jobs running now. GitLab's: one per runner job, whose build container and services share a name up to its hash.
 * GitHub's: one per runner with a job, as a runner takes one at a time, and what the job started belongs to it; its
 * containers with no runner seen at work (one that ended without clearing up) are one job together.
 */
export function ciJobs(containers: string[], rules: QuietRules): string[] {
  const jobs = new Set<string>();
  const ci = containers.filter((c) => rules.ciContainers.some((s) => like(c, s)));
  const github = ci.filter((c) => c.startsWith('github-job-'));
  for (const c of ci) if (!github.includes(c)) jobs.add(c.match(/^(.*-concurrent-\d+)-/)?.[1] ?? c);
  if (github.length && !ci.some((c) => c.startsWith('job in '))) jobs.add('github-job');
  return [...jobs];
}

export interface BusyInput {
  procs: Proc[]; containers: string[]; rules: QuietRules; ignorePids: Set<number>;
  /** Queue jobs running now, less this one. */
  queueJobs: number;
  windowsJob: boolean;
  minFreeGB: number;
  freeGB: () => number;
  dockerRoomGB: () => number;
  /** For a job that runs in Docker: the memory Docker already holds and can give it. */
  dockerSpareGB?: () => number;
  /** For a Windows job that only memory keeps waiting: asks Docker to give its file cache back to Windows. */
  freeDockerCache?: () => void;
}

/**
 * What keeps a job from starting now; empty, it may start. A CI job on this machine is one of the heavy jobs at once,
 * not work that stops them all (12/21: while a merge's pipeline ran, often near 3 hours, both lanes stood empty with
 * four VAMP items' gates waiting). Beside one, a job needs the second job's Docker memory, as beside a queue job; a
 * Windows job still runs alone.
 */
export function busyReasons(b: BusyInput): string[] {
  const ci = ciJobs(b.containers, b.rules);
  const ciTakesALane = ci.length > 0 && !b.windowsJob && b.queueJobs + ci.length < b.rules.lanes;
  const containers = ciTakesALane ? b.containers.filter((c) => !b.rules.ciContainers.some((s) => like(c, s))) : b.containers;
  const reasons = heavyWork(b.procs, containers, b.rules, b.ignorePids, b.queueJobs > 0);
  if (b.queueJobs > 0 || ciTakesALane) {
    const room = b.dockerRoomGB();
    if (room < b.rules.secondJobGB) reasons.push(`Docker has ${room.toFixed(1)} GB its containers don't use, a second job needs ${b.rules.secondJobGB}`);
  } else {
    const free = b.freeGB();
    if (free < b.minFreeGB) {
      const spare = b.windowsJob ? 0 : b.dockerSpareGB?.() ?? 0;
      if (free + spare < b.minFreeGB) reasons.push(`only ${free.toFixed(1)} GB free${spare ? ` and ${spare.toFixed(1)} GB spare in Docker` : ''}, needs ${b.minFreeGB}`);
      if (b.windowsJob && reasons.length === 1) b.freeDockerCache?.();
    }
  }
  return reasons;
}

/** Node running an Angular test, lint or build, Karma, vitest or a Playwright run (not `ng serve`). */
const HEAVY_NODE = /\bng(\.js)?"?\s+(test|build|lint)\b|\bkarma\b|\bvitest\b|\bplaywright\S*\s+test\b/;

const like = (name: string, pattern: string): boolean => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i').test(name);

/** What heavy work runs now, as short descriptions ("cl.exe x12", "container wq-ky-linux-a"). */
export function heavyWork(procs: Proc[], containers: string[], rules: QuietRules, ignorePids: Set<number> = new Set(), queueOwnsItsContainers = false): string[] {
  const counts = new Map<string, number>();
  for (const p of procs) {
    if (ignorePids.has(p.pid)) continue;
    const base = p.name.replace(/\.exe$/i, '');
    let label = '';
    if (rules.programs.includes(base)) label = p.name;
    else if (base === 'node') {
      const m = p.commandLine.match(HEAVY_NODE);
      if (m) label = `node (${m[0].replace(/"/g, '').replace(/\.(js|cmd)\b/g, '').replace(/\s+/g, ' ')})`;
    }
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const found = [...counts].map(([k, n]) => (n > 1 ? `${k} x${n}` : k));
  // With another queue job running, its containers are the queue's own, not work outside it.
  for (const c of containers) if (!rules.services.some((s) => like(c, s)) && !(queueOwnsItsContainers && rules.queueContainers.some((s) => like(c, s)))) found.push(`container ${c}`);
  return found;
}

/** Docker's memory not used by its containers, in GB (docker info's total less docker stats' usage); 0 when Docker can't say. */
export function dockerHeadroomGB(): number {
  const info = spawnSync('docker', ['info', '--format', '{{.MemTotal}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const stats = spawnSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (info.status !== 0 || stats.status !== 0) return 0;
  return Math.round(((Number(info.stdout.trim()) || 0) / 1024 ** 3 - usedGB(stats.stdout)) * 10) / 10;
}

/** What Docker's own Linux keeps for itself, never counted as spare. */
const DOCKER_OWN_GB = 2;

/** Of the memory Docker's Linux machine holds, what a new container can use: not its containers' and not its own. */
export const spareGB = (heldBytes: number, containersGB: number): number => Math.max(0, Math.round((heldBytes / 1024 ** 3 - containersGB - DOCKER_OWN_GB) * 10) / 10);

/**
 * The memory Docker already holds from Windows and would give a new container (mostly file cache). Windows counts it
 * as used, so on 12/27 builds waited for 10 GB with 8 GB free while Docker held 14 GB and its containers used under 1.
 * 0 when it can't be read, and on a Linux host, whose own free memory already leaves the cache out.
 */
export function dockerSpareGB(): number {
  if (process.platform !== 'win32') return 0;
  const held = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process vmmem* | Measure-Object WorkingSet64 -Sum).Sum'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const stats = spawnSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (held.status !== 0 || stats.status !== 0) return 0;
  return spareGB(Number(held.stdout.trim()) || 0, usedGB(stats.stdout));
}

/**
 * Has Docker's Linux machine drop its file cache, so that Windows gets the memory back: a Windows job can't use what
 * Docker holds. On 12/30 the night's UI tests gave up after 3 hours with 7.5 GB free while Docker held 31 GB, about
 * 21 of it cache. Only clean cache goes, which is read from the disk again when it's needed: no data, no container.
 */
export function freeDockerCache(run: typeof spawnSync = spawnSync, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return;
  run('wsl.exe', ['-d', 'docker-desktop', '-u', 'root', '--', 'sh', '-c', 'echo 1 > /proc/sys/vm/drop_caches'], { windowsHide: true, timeout: 30_000 });
}

/** The sum of docker stats' "used / limit" lines' used parts, in GB. */
export function usedGB(stats: string): number {
  const unit: Record<string, number> = { B: 1, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, KB: 1e3, MB: 1e6, GB: 1e9 };
  let bytes = 0;
  for (const line of stats.split(/\r?\n/)) {
    const m = line.trim().match(/^([\d.]+)\s*([KMG]i?B|B)\b/i);
    if (m) bytes += Number(m[1]) * (unit[m[2].toUpperCase()] ?? 1);
  }
  return bytes / 1024 ** 3;
}

/** Program names (no extension) whose files run from under `folder`: your server, say. */
export function runningFrom(folder: string, procs: Proc[]): string[] {
  const prefix = folder.replace(/[\\/]+$/, '').toLowerCase() + path.sep;
  return [...new Set(procs.filter((p) => p.path && p.path.toLowerCase().startsWith(prefix)).map((p) => p.name.replace(/\.exe$/i, '')))];
}
