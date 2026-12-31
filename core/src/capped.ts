// A session that reached its turn or spend cap ends there (Workflow.md § Budgets), but claude stays while anything it
// started in the background runs. On 12/31 three tweaks sessions waited so behind their own UI server, for 38, 102 and
// 83 minutes, each until the server's two hours were up. The tick ends such a session: its runner then says it ended
// at its cap, and the attempt is counted as for any other.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listItems, prop } from './items.ts';
import { appendJsonl } from './kernel.ts';
import { localStamp } from './paths.ts';
import { readSessionRecord, sessionState } from './sessions.ts';
import { readText } from './vault.ts';

const QUIET_MS = 5 * 60_000;
const TAIL = 512 * 1024;

/** The cap a session has stopped at, by the end of its record: '' while it goes on, or once it went on after the cap. */
export function cappedAt(run: string): string {
  const file = path.join(run, 'session.jsonl');
  if (!fs.existsSync(file)) return '';
  const size = fs.statSync(file).size;
  const from = Math.max(0, size - TAIL);
  const part = Buffer.alloc(size - from);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, part, 0, part.length, from);
  } finally {
    fs.closeSync(fd);
  }
  for (const line of part.toString('utf8').split(/\r?\n/).reverse()) {
    let m: { type?: string; subtype?: string };
    try {
      m = JSON.parse(line);
    } catch {
      continue; // The tail's first line, or one still being written.
    }
    // Woken by a background command that ended, it has started again: `init`, then its messages.
    if (m.type === 'assistant' || m.type === 'user' || (m.type === 'system' && m.subtype === 'init')) return '';
    if (m.type === 'result') return m.subtype === 'error_max_turns' ? 'its turn cap' : m.subtype === 'error_max_budget_usd' ? 'its spend cap' : '';
  }
  return '';
}

interface Started { pid: number; parent: number; born: number; command: string }

function allProcesses(): Started[] {
  if (process.platform === 'win32') {
    const list = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.Ticks } else { 0 }) $($_.CommandLine -replace '[^\\x20-\\x7e]', ' ')\" }";
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', list], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return readList(r.stdout ?? '');
  }
  const r = spawnSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return readList((r.stdout ?? '').replace(/^(\s*\d+\s+\d+)\s/gm, '$1 0 '));
}

const readList = (text: string): Started[] => [...text.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+) ?(.*?)\r?$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), born: Number(m[3]), command: m[4] }));

/** Everything a process started, and what that started. Windows gives a number out again, so a child is never older than its parent. */
export function startedBy(pid: number, all: Started[]): Started[] {
  const root = all.find((p) => p.pid === pid);
  if (!root) return [];
  const found: Started[] = [];
  for (const queue = [root]; queue.length;) {
    const parent = queue.shift()!;
    for (const p of all) {
      if (p.parent !== parent.pid || p.pid === pid || p.born < parent.born || found.includes(p)) continue;
      found.push(p);
      queue.push(p);
    }
  }
  return found;
}

/** A gate in the build queue: it ends by itself, and is never stopped for another reason than its own limit. */
const isGate = (command: string): boolean => /\bwst(\.ts|\.cmd)?["']?\s+gate\b/.test(command);

/**
 * Ends each session here that stopped at its cap five minutes ago and waits only for what it left running. The runner
 * is left alone: it writes end.json and has the attempt counted. One with a gate running is left until the gate ends.
 */
export function endCapped(dry: boolean, processes: () => Started[] = allProcesses): string[] {
  const out: string[] = [];
  let all: Started[] | undefined;
  for (const item of listItems()) {
    const run = prop(item, 'run');
    if (prop(item, 'stage_state') !== 'running' || !run || sessionState(run).state !== 'alive' || readSessionRecord(run)?.host) continue;
    const cap = cappedAt(run);
    if (!cap || Date.now() - fs.statSync(path.join(run, 'session.jsonl')).mtimeMs < QUIET_MS) continue;
    let runner = 0;
    try {
      runner = Number(JSON.parse(readText(path.join(run, 'runner.json'))).pid);
    } catch {
      continue; // It ended by itself.
    }
    all ??= processes();
    const its = startedBy(runner, all);
    if (!its.length || its.some((p) => isGate(p.command))) continue;
    const what = `${item.name}: its ${prop(item, 'stage')} session stopped at ${cap} and waited for what it left running`;
    if (dry) {
      out.push(`would end ${what}`);
      continue;
    }
    if (process.platform === 'win32') {
      for (const p of its.filter((x) => x.parent === runner)) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      for (const p of its.reverse()) {
        try {
          process.kill(p.pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      }
    }
    appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: 'tick', endedAtCap: cap });
    out.push(`${what}; ended`);
  }
  return out;
}
