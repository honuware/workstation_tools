// An item's hours (Workflow.md § Budgets, "Hours per item"): how long its sessions have run since it began,
// added up. On 12/15 the pilot's two items each took about 11 hours, most of it in rounds after rounds of fixes,
// and were nowhere in the morning. Past the limit an item starts no new round and goes to the owner as it is.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { prop } from './items.ts';
import type { Item } from './items.ts';
import { now, resultsLog, runsDir } from './paths.ts';
import { readText } from './vault.ts';

const json = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(readText(file)) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * When the item's gates stood in the build queue, as from and to: a gate's log is named for when it joined
 * (2026-12-17_101918_c_ky-linux.log), and its line in results.log says when it started.
 */
function queueWaits(itemName: string): [number, number][] {
  if (!fs.existsSync(resultsLog())) return [];
  const waits: [number, number][] = [];
  for (const line of readText(resultsLog()).split(/\r?\n/)) {
    const f = line.split('\t');
    if (f[7] !== itemName) continue;
    const joined = (f[6] ?? '').match(/(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)(\d\d)_[^\\/]*$/);
    const from = joined ? new Date(`${joined[1]}T${joined[2]}:${joined[3]}:${joined[4]}`).getTime() : NaN;
    const to = new Date(f[0].replace(' ', 'T')).getTime();
    if (to > from) waits.push([from, to]);
  }
  // Two that waited at once count once.
  const merged: [number, number][] = [];
  for (const [from, to] of waits.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** The time of the item's sessions, in hours, less what they waited for the build queue; one still running counts to now. */
export function itemHours(itemName: string, at: Date = now()): number {
  if (!fs.existsSync(runsDir())) return 0;
  let ms = 0;
  const waits = queueWaits(itemName);
  for (const day of fs.readdirSync(runsDir())) {
    const dir = path.join(runsDir(), day);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const run of fs.readdirSync(dir)) {
      const start = json(path.join(dir, run, 'start.json'));
      if (start.item !== itemName || !start.at) continue;
      const from = new Date(String(start.at)).getTime();
      const end = path.join(dir, run, 'end.json');
      // A restart kills a session before it writes its end: it ran until its record's last line.
      const record = path.join(dir, run, 'session.jsonl');
      const to = json(end).at ? new Date(String(json(end).at)).getTime() : fs.existsSync(record) ? Math.min(at.getTime(), fs.statSync(record).mtimeMs) : from;
      const waited = waits.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
      ms += Math.max(0, to - from - waited);
    }
  }
  return ms / 3_600_000;
}

/** A budget, or its small-item limit (`{name}_small`) for an item with `size: small` (Workflow.md § Small items). */
export function itemBudget(item: Item | null, name: string): number {
  const workflow = loadWorkflow();
  const small = item && prop(item, 'size') === 'small' ? workflow.budgets.get(`${name}_small`) : undefined;
  return small ?? budget(workflow, name);
}

export const hoursLimit = (item: Item | null = null): number => itemBudget(item, 'item_hours');

export const overHours = (item: Item): boolean => itemHours(item.name) >= hoursLimit(item);

export const overHoursLine = (skipped: string, item: Item | null = null): string => `Its ${hoursLimit(item)} hours are spent, so it comes to you without ${skipped}. Ask for it under "Anything you'd like different?" if you want it.`;
