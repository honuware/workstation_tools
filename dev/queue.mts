// Holding the machine's build queue (plan D2, 1.4) while a `wst dev` part runs, so it never runs
// beside a heavy job. A small `wst holdQueue` process holds it (core\src\queue.ts, the same queue
// `wst gate` uses): it waits its turn and for a quiet machine, prints a ready line, then holds the
// queue until this process closes its input or dies (its running.json then names a dead process,
// and the next job takes over).
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { TOOLS } from './apps.mts';

export const READY = 'WST-QUEUE-READY';
/** Said just before READY, with the lane the job has. */
export const LANE = 'WST-QUEUE-LANE';

/** The holder's command line: node running wst holdQueue. */
export function holderArgs(job: string, priority: number, minFreeGB = 10): string[] {
  if (!/^[\w.-]+$/.test(job)) throw new Error(`A job name is letters, digits, '.', '_' and '-': '${job}'.`);
  if (!Number.isInteger(priority) || priority < 1 || priority > 5) throw new Error(`A priority is 1 to 5, not ${priority}.`);
  return ['--no-warnings', '--experimental-strip-types', join(TOOLS, 'core', 'src', 'wst.ts'), 'holdQueue', '--job', job, '--stream', 'dev', '--priority', String(priority), '--min-free-gb', String(minFreeGB)];
}

export interface QueueHold { lane: number; release(): Promise<void> }

/**
 * Waits for the job's turn (printing what it waits for) and returns a hold to release when the job is done.
 * `lanes`: the machine's heavy jobs at once, where its slot's stream.json says (a machine at home); else Workflow.md's.
 */
export function enterQueue(job: string, priority: number, log: (line: string) => void = (l) => console.log(l), lanes?: number): Promise<QueueHold> {
  const holder: ChildProcess = spawn(process.execPath, holderArgs(job, priority), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...(lanes ? { WST_QUEUE_LANES: String(lanes) } : {}) } });
  return new Promise((resolve, reject) => {
    let ready = false;
    let errors = '';
    let lane = 1;
    const exited = new Promise<void>((done) => holder.on('exit', () => done()));
    createInterface({ input: holder.stdout! }).on('line', (line) => {
      if (line.trim() === READY) {
        ready = true;
        resolve({ lane, release: async () => { holder.stdin!.end('\n'); await exited; } });
      } else if (line.startsWith(`${LANE} `)) lane = Number(line.slice(LANE.length)) || 1;
      else if (line.trim()) log(`  queue: ${line.trim()}`);
    });
    holder.stderr!.on('data', (d) => { errors += d.toString(); });
    holder.on('exit', (code) => { if (!ready) reject(new Error(`The build queue holder stopped (exit ${code}) before the job's turn: ${errors.trim().slice(0, 600)}`)); });
  });
}
