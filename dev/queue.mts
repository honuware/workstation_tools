// Holding the machine's build queue (plan D2, 1.4) while a `wst dev` part runs, so it never runs
// beside a heavy job. The queue's lock is a Windows named mutex that only .NET can take, so a
// small PowerShell process holds it: it waits its turn and for a quiet machine (queue\BuildQueue.psm1,
// the same functions gate.ps1 uses), prints a ready line, then holds the lock until this process
// closes its input or dies (Windows then releases the lock itself).
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { TOOLS } from './apps.mts';

export const READY = 'WST-QUEUE-READY';

/** The PowerShell the holder runs: one line, calling the queue's own functions. */
export function holderScript(job: string, priority: number, minFreeGB = 10): string {
  if (!/^[\w.-]+$/.test(job)) throw new Error(`A job name is letters, digits, '.', '_' and '-': '${job}'.`);
  if (!Number.isInteger(priority) || priority < 1 || priority > 5) throw new Error(`A priority is 1 to 5, not ${priority}.`);
  const module = join(TOOLS, 'queue', 'BuildQueue.psm1').replace(/'/g, "''");
  return `Import-Module '${module}'; $h = Enter-BuildQueue -Job '${job}' -Stream 'dev' -Priority ${priority}; ` +
    `try { Wait-QuietMachine -MinFreeGB ${minFreeGB}; [Console]::Out.WriteLine('${READY}'); [Console]::Out.Flush(); [void][Console]::In.ReadLine() } finally { Exit-BuildQueue $h }`;
}

export interface QueueHold { release(): Promise<void> }

/** Waits for the job's turn (printing what it waits for) and returns a hold to release when the job is done. */
export function enterQueue(job: string, priority: number, log: (line: string) => void = (l) => console.log(l)): Promise<QueueHold> {
  const holder: ChildProcess = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', holderScript(job, priority)],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let ready = false;
    let errors = '';
    const exited = new Promise<void>((done) => holder.on('exit', () => done()));
    createInterface({ input: holder.stdout! }).on('line', (line) => {
      if (line.trim() === READY) {
        ready = true;
        resolve({ release: async () => { holder.stdin!.end('\n'); await exited; } });
      } else if (line.trim()) log(`  queue: ${line.trim()}`);
    });
    holder.stderr!.on('data', (d) => { errors += d.toString(); });
    holder.on('exit', (code) => { if (!ready) reject(new Error(`The build queue holder stopped (exit ${code}) before the job's turn: ${errors.trim().slice(0, 600)}`)); });
  });
}
