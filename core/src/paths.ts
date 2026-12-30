// Where things are (plan D17, state.md § Outside the vault). Each has an environment override,
// so the tests run against a scratch world and never the real vault, state or worktrees. Without
// one, the folders are the owner's, from owner.config (owner.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generalRules, stateFolder, worktreesFolder, workVaultFolder } from './owner.ts';

/** workstation_tools itself: core\src\ is two levels down. */
export function toolsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function workflowDir(): string {
  return process.env.WST_WORKFLOW_DIR || path.join(toolsDir(), 'workflow');
}

/**
 * Where guard.md, state.md and settings\ are read from: the workflow folder itself (the first owner's own, written by
 * hand), or workflow\rules, the ones for any owner, once owner.config says `"rules": "general"`.
 */
export function rulesDir(): string {
  return generalRules() ? path.join(workflowDir(), 'rules') : workflowDir();
}

export function workVault(): string {
  return workVaultFolder();
}

/** A copy of the vault made for a dry run (`wst tick --dry-run`): its root holds this file. */
export const DRY_RUN_MARK = '.wst-dry-run';

/**
 * Whether this process is a dry run's: the dispatcher a dry run starts has WST_DRY_RUN=1 and works on a
 * copy of the vault, so its claims and reasons land in the copy. Anything else under WST_DRY_RUN may not
 * write the vault (vault.ts writeText refuses).
 */
export function dryRunOnCopy(): boolean {
  return process.env.WST_DRY_RUN === '1' && fs.existsSync(path.join(workVault(), DRY_RUN_MARK));
}

export function stateDir(): string {
  return stateFolder();
}

export function worktreeRoot(): string {
  return worktreesFolder();
}

export const lockPath = (): string => path.join(stateDir(), 'wst.lock');
export const runsDir = (): string => path.join(stateDir(), 'runs');
export const resultsLog = (): string => path.join(stateDir(), 'queue', 'results.log');
/** What the kernel would tell the owner: notify (Phase 8.4) sends it, once each, outside quiet hours. */
export const outboxPath = (): string => path.join(stateDir(), 'outbox.jsonl');
/** Verdicts and hook calls of sessions that have no run folder. */
export const looseHooksPath = (): string => path.join(stateDir(), 'hooks.jsonl');

// ---------------------------------------------------------------- times, as the notes write them

const pad = (n: number): string => String(n).padStart(2, '0');

/** 2026-12-11T09:05:00, local time: the notes' properties. */
export function localStamp(d: Date = now()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 2026-12-11T09:05:00-08:00: local time that reads back as the same moment, in the hour the clocks go back too. */
export function offsetStamp(d: Date = now()): string {
  const east = -d.getTimezoneOffset();
  const size = Math.abs(east);
  return `${localStamp(d)}${east < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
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
