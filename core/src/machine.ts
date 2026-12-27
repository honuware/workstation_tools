// What runs on this machine, for the build queue's quiet-machine check (Workflow.md § Build queue)
// and the gates' "running from this build folder" rule. The lists are Workflow.md's bullets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath,CommandLine | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'],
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

export function dockerContainers(): string[] {
  const r = spawnSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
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

/** The CI jobs running now: one per runner job, whose build container and services share a name up to its hash. */
export function ciJobs(containers: string[], rules: QuietRules): string[] {
  const jobs = new Set<string>();
  for (const c of containers) if (rules.ciContainers.some((s) => like(c, s))) jobs.add(c.match(/^(.*-concurrent-\d+)-/)?.[1] ?? c);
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
