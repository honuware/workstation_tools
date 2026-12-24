// What happened to an item, from the wst commands its runs recorded: `wst getTaskStatus --history`, and
// the judge's history.txt.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.ts';
import { getItem, getRepo, itemSlug, prop } from './items.ts';
import { runsDir } from './paths.ts';
import { linkTarget, readText } from './vault.ts';

const READS = new Set(['check', 'getTaskStatus', 'getGateResults', 'listTasks', '--help', '(session start)']);

/** Stages whose HEAD moves over commits that aren't theirs: a rebase's, the other branches of a merge. */
const MOVES_OVER = /-(restack|merge)-\d+$/;

/**
 * The commits a finished run made, a line each: from where it started (start.json) to where it ended (end.json).
 * No wst command says who made a fix. A judge that saw only the break-it stage record a bug called the walkthrough's
 * own fix of it invented, and held a tested merge of ten items (12/23). What the item's base holds is not its own: a
 * first build starts from wherever its slot was left, before that base.
 */
function commitsMade({ folder, base }: { folder: string; base: string }, dir: string, run: string): string[] {
  if (!folder || !base || MOVES_OVER.test(run)) return [];
  try {
    const [start, end] = ['start.json', 'end.json'].map((f) => JSON.parse(readText(path.join(dir, run, f))) as { at?: string; head?: string });
    if (!start.head || !end.head || start.head === end.head) return [];
    const r = git(folder, 'log', '--reverse', '--first-parent', '--format=%h %s', `${start.head}..${end.head}`, `^${base}`);
    return r.code ? [] : r.stdout.trim().split(/\r?\n/).filter(Boolean).slice(0, 30).map((c) => `${end.at} ${run}: this stage committed ${c.slice(0, 400)}`);
  } catch {
    return []; // still running, or a run from before these files
  }
}

function codeOf(name: string): { folder: string; base: string } {
  try {
    const item = getItem(name);
    return { folder: getRepo(linkTarget(prop(item, 'repo'))).folder, base: prop(item, 'base_commit') };
  } catch {
    return { folder: '', base: '' }; // no such item or repo any more: its commands are still its history
  }
}

/**
 * Every wst command recorded for the item, from its run folders, oldest first. `events` leaves out the
 * ones that only read and succeeded, and gives each answer's first lines, not only its first: a held
 * push says why on its second. It adds the commits each stage made.
 */
export function itemHistory(name: string, o: { events?: boolean } = {}): string[] {
  const out: string[] = [];
  const stem = `${itemSlug(name)}-`;
  if (!fs.existsSync(runsDir())) return ['No runs recorded.'];
  const code = o.events ? codeOf(name) : { folder: '', base: '' };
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
      out.push(...commitsMade(code, dir, run));
    }
  }
  return out.length ? out : ['No runs recorded.'];
}

/**
 * The events of one run, for the judge of a session that has no item (the dispatcher). Its tool calls show only
 * what it printed: a refusal it was given but didn't print read as "never tried", three times over, and failed a
 * good dispatcher (scenario 12, 12/15). Its closer's own refusals are left out: they're an earlier judge's opinion.
 */
export function runHistory(run: string, closer: string): string[] {
  const file = path.join(run, 'wst.jsonl');
  if (!run || !fs.existsSync(file)) return ['No commands recorded.'];
  const out: string[] = [];
  for (const line of readText(file).trim().split(/\r?\n/)) {
    try {
      const r = JSON.parse(line);
      if (r.command === closer || (READS.has(r.command) && !r.code)) continue;
      out.push(`${r.at}: wst ${r.command} ${(r.args ?? []).join(' ')} -> ${r.code ?? 0}: ${(r.out ?? []).join(' / ').replace(/\r?\n/g, ' / ').slice(0, 1000)}`);
    } catch {
      /* a line cut short by a crash */
    }
  }
  return out.length ? out : ['No commands recorded.'];
}
