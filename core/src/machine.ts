// What runs on this machine, for the build queue's quiet-machine check (Workflow.md § Build queue)
// and the gates' "running from this build folder" rule. The lists are Workflow.md's bullets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { workflowDir } from './paths.ts';
import { codeWords } from './vault.ts';

export interface Proc { pid: number; name: string; path: string; commandLine: string }

/** Every process, with its program file and command line (one PowerShell call on Windows, ps elsewhere). */
export function processes(): Proc[] {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath,CommandLine | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout.trim()) return [];
    const list = JSON.parse(r.stdout);
    return (Array.isArray(list) ? list : [list]).map((p) => ({ pid: p.ProcessId, name: p.Name ?? '', path: p.ExecutablePath ?? '', commandLine: p.CommandLine ?? '' }));
  }
  const r = spawnSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(Boolean).map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\S+)\s*(.*)$/);
    return m ? { pid: Number(m[1]), name: m[2], path: '', commandLine: m[3] } : null;
  }).filter((p): p is Proc => !!p);
}

export function dockerContainers(): string[] {
  const r = spawnSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

export const freeMemoryGB = (): number => Math.round((os.freemem() / 1024 ** 3) * 10) / 10;

export interface QuietRules { programs: string[]; services: string[]; minFreeGB: number; maxWaitMinutes: number; lanes: number; queueContainers: string[]; secondJobGB: number }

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
  };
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
