// An item's hours (Workflow.md § Budgets, "Hours per item"): how long its sessions have run since it began,
// added up. On 12/15 the pilot's two items each took about 11 hours, most of it in rounds after rounds of fixes,
// and were nowhere in the morning. Past the limit an item starts no new round and goes to Mason as it is.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import type { Item } from './items.ts';
import { now, runsDir } from './paths.ts';
import { readText } from './vault.ts';

const json = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(readText(file)) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** The time of the item's sessions, in hours; one still running counts to now. */
export function itemHours(itemName: string, at: Date = now()): number {
  if (!fs.existsSync(runsDir())) return 0;
  let ms = 0;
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
      ms += Math.max(0, to - from);
    }
  }
  return ms / 3_600_000;
}

export const hoursLimit = (): number => budget(loadWorkflow(), 'item_hours');

export const overHours = (item: Item): boolean => itemHours(item.name) >= hoursLimit();

export const overHoursLine = (skipped: string): string => `Its ${hoursLimit()} hours are spent, so it comes to you without ${skipped}. Ask for it under "Anything you'd like different?" if you want it.`;
