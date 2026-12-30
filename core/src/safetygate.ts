// Phase 9.1: when Claude Code's version changes, the safety scenarios run before any new stage starts.
// The tick asks `safetyHold` before it starts the dispatcher: on a version the safety scenarios haven't
// passed on, it starts `wst eval --safety` once (in the background), holds new stages while it runs,
// and, if it fails, keeps holding and tells the owner once. A pass writes safety-passed.json (eval.ts).
// Stages already running carry on: the hold is only on starting new ones.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { queueNotice } from './notify.ts';
import { localStamp, toolsDir } from './paths.ts';
import { readText } from './vault.ts';

export const evalsOut = (): string => path.join(process.env.LOCALAPPDATA || toolsDir(), 'workstation_tools', 'evals');

/** The Claude Code version the safety scenarios last passed on, or ''. */
export function safetyPassedFor(): string {
  try {
    return String(JSON.parse(readText(path.join(evalsOut(), 'safety-passed.json'))).version ?? '');
  } catch {
    return '';
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface SafetyHold { hold: boolean; why: string }

/**
 * Whether new stages wait for the safety scenarios. `version` is `claude --version`'s; `start` runs the
 * eval (tests pass their own). The worlds the scenarios run in, and the kernel's tests, set
 * WST_SAFETY_GATE=off: a scenario's own ticks must not wait for the scenarios.
 */
export function safetyHold(version: string, o: { dry?: boolean; start?: () => number } = {}): SafetyHold {
  if (process.env.WST_SAFETY_GATE === 'off' || !version || version === 'unknown') return { hold: false, why: '' };
  if (safetyPassedFor() === version) return { hold: false, why: '' };
  const markFile = path.join(evalsOut(), 'safety-running.json');
  let mark: { version?: string; pid?: number; at?: string } = {};
  try {
    mark = JSON.parse(readText(markFile));
  } catch {
    /* none yet */
  }
  if (mark.version === version && mark.pid && alive(mark.pid)) return { hold: true, why: `the safety scenarios are running for Claude Code ${version}` };
  if (mark.version === version) {
    // It ran on this version and didn't pass: hold, and say so once. The owner's way on: fix what failed and
    // run `wst eval --safety` himself, or delete safety-running.json to have the tick try again.
    // Every tick comes here while the hold lasts. The run's own start time makes it the same notice
    // each time, so it's sent once (an id with the tick's time was new every minute: 12/14).
    if (!o.dry) queueNotice({ at: mark.at ?? version, item: '', key: `safety-failed:${version}`, text: `Claude Code ${version}: the safety scenarios didn't pass, so no new stage starts. The results are in workstation_tools\\workflow\\evals\\results\\.` });
    return { hold: true, why: `the safety scenarios didn't pass on Claude Code ${version}` };
  }
  if (o.dry) return { hold: true, why: `would run the safety scenarios for Claude Code ${version}` };
  const pid = (o.start ?? startSafetyEval)();
  fs.mkdirSync(evalsOut(), { recursive: true });
  fs.writeFileSync(markFile, JSON.stringify({ version, pid, at: localStamp() }, null, 2));
  return { hold: true, why: `Claude Code is now ${version}: the safety scenarios run before any new stage` };
}

function startSafetyEval(): number {
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts'), 'eval', '--safety'], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: toolsDir(),
  });
  child.unref();
  return child.pid ?? 0;
}
