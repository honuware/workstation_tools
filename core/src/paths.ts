// Where things are (plan D17, state.md § Outside the vault). Each has an environment override,
// so the tests run against a scratch world and never the real vault, state or worktrees.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** workstation_tools itself: core\src\ is two levels down. */
export function toolsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function workflowDir(): string {
  return process.env.WST_WORKFLOW_DIR || path.join(toolsDir(), 'workflow');
}

export function workVault(): string {
  return process.env.WORKSTATION_WORK_VAULT || 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work';
}

export function stateDir(): string {
  if (process.env.WORKSTATION_TOOLS_STATE) return process.env.WORKSTATION_TOOLS_STATE;
  return path.join(process.env.LOCALAPPDATA || os.homedir(), 'workstation_tools');
}

export function worktreeRoot(): string {
  return process.env.WORKSTATION_WORKTREE_ROOT || 'C:\\Users\\mason\\wt';
}

export const lockPath = (): string => path.join(stateDir(), 'wst.lock');
export const runsDir = (): string => path.join(stateDir(), 'runs');
export const resultsLog = (): string => path.join(stateDir(), 'queue', 'results.log');
/** What the kernel would tell Mason: notify (Phase 8.4) sends it, once each, outside quiet hours. */
export const outboxPath = (): string => path.join(stateDir(), 'outbox.jsonl');
/** Verdicts and hook calls of sessions that have no run folder. */
export const looseHooksPath = (): string => path.join(stateDir(), 'hooks.jsonl');

// ---------------------------------------------------------------- times, as the notes write them

const pad = (n: number): string => String(n).padStart(2, '0');

/** 2026-12-11T09:05:00, local time: the notes' properties. */
export function localStamp(d: Date = now()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 2026-12-11, local. */
export function localDate(d: Date = now()): string {
  return localStamp(d).slice(0, 10);
}

/** 12/11/2026 9:05 AM: the notes' body text (Workflow.md § Placeholders, {now}). */
export function displayTime(d: Date = now()): string {
  const h = d.getHours() % 12 || 12;
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${h}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** The clock. WST_NOW (an ISO time) sets it, for the tests and walkthroughs. */
export function now(): Date {
  return process.env.WST_NOW ? new Date(process.env.WST_NOW) : new Date();
}
