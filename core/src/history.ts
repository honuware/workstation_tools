// What happened to an item, from the wst commands its runs recorded: `wst getTaskStatus --history`, and
// the judge's history.txt.
import fs from 'node:fs';
import path from 'node:path';
import { itemSlug } from './items.ts';
import { runsDir } from './paths.ts';
import { readText } from './vault.ts';

const READS = new Set(['check', 'getTaskStatus', 'getGateResults', 'listTasks', '--help', '(session start)']);

/**
 * Every wst command recorded for the item, from its run folders, oldest first. `events` leaves out the
 * ones that only read and succeeded, and gives each answer's first lines, not only its first: a held
 * push says why on its second.
 */
export function itemHistory(name: string, o: { events?: boolean } = {}): string[] {
  const out: string[] = [];
  const stem = `${itemSlug(name)}-`;
  if (!fs.existsSync(runsDir())) return ['No runs recorded.'];
  for (const day of fs.readdirSync(runsDir()).sort()) {
    const dir = path.join(runsDir(), day);
    if (!fs.statSync(dir).isDirectory()) continue;
    // In the order the stages started (their names sort build, ci, fix, merge…).
    const started = (run: string): number => {
      const file = path.join(dir, run, 'start.json');
      return fs.existsSync(file) ? fs.statSync(file).mtimeMs : fs.statSync(path.join(dir, run)).birthtimeMs;
    };
    const runs = fs.readdirSync(dir).filter((r) => r.startsWith(stem)).map((r) => ({ r, at: started(r) })).sort((a, b) => a.at - b.at || a.r.localeCompare(b.r)).map((x) => x.r);
    for (const run of runs) {
      const file = path.join(dir, run, 'wst.jsonl');
      if (!fs.existsSync(file)) continue;
      for (const line of readText(file).trim().split(/\r?\n/)) {
        try {
          const r = JSON.parse(line);
          if (o.events && READS.has(r.command) && !r.code) continue;
          const said = o.events ? (r.out ?? []).join('\n').split(/\r?\n/).slice(0, 6).join(' / ').slice(0, 1000) : r.out?.[0] ?? '';
          out.push(`${r.at} ${run}: wst ${r.command} ${(r.args ?? []).join(' ')} -> ${r.code ?? 0}${said ? `: ${said}` : ''}`);
        } catch {
          /* a line cut short by a crash */
        }
      }
    }
  }
  return out.length ? out : ['No runs recorded.'];
}
