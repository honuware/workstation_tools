// The 9 AM summary's top three (plan 6d.3, D19.4.3): the night's three most important findings, each
// with its screenshot, picked from the Finding notes in the work vault's `Findings\` folder
// (format: workflow\templates\sections\finding-note.md).
//
// Order: by kind (security, bug, friction, dead end, design: the order of Workflow.md's Findings
// table, which is also the priority each becomes a work item with), then newest first. Newest is
// the note's file time when the caller gives it, else its found date, else its name.
//
// A finding that was dropped or fixed isn't news, and neither is a bug or security finding that
// didn't reproduce (the validator doesn't allow one to stand either).
//
// Where the screenshot is: the note's `screenshot:` property, else the first image embed
// (`![[media/.../x.png]]`) in its body. Vault-relative, as every embed is. A finding with none
// is listed without one (the summary says so, rather than leaving the slot out).
//
// Not wired in: the 9 AM summary is a session reading `workflow\prompts\summary.md`, which builds one
// line from the held notifications (`wst getTaskStatus --held`, `wst sendSummary`). The session
// should run `node --experimental-strip-types packet/checks/cli.mts top-findings <Findings> --night
// <M/d/yyyy> [--vault <vault>]` and add what it prints (one JSON object per finding) under the
// counts line. The prompt's R2 ("no names, no addresses, nothing else") needs a line for this.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const KIND_ORDER = ['security', 'bug', 'friction', 'dead end', 'design'];

export interface FindingNote {
  /** The file name without `.md`: `2026-12-10 security Another member's subscription can be upgraded`. */
  name: string;
  properties: Record<string, string>;
  body: string;
  /** The file's modified time (ms), for "newest". */
  mtimeMs?: number;
}

export interface TopFinding {
  name: string;
  kind: string;
  title: string;
  page: string;
  /** Vault-relative, or null. */
  screenshot: string | null;
  /** Whether the file is there when a vault folder was given. */
  screenshotExists: boolean | null;
}

export function parseFindingNote(name: string, text: string, mtimeMs?: number): FindingNote {
  const properties: Record<string, string> = {};
  let body = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (m) {
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (kv) properties[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, '$1');
    }
    body = body.slice(m[0].length);
  }
  return { name, properties, body, mtimeMs };
}

export function readFindingNotes(folder: string): FindingNote[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((f) => f.endsWith('.md')).map((f) => {
    const file = join(folder, f);
    return parseFindingNote(f.replace(/\.md$/, ''), readFileSync(file, 'utf8'), statSync(file).mtimeMs);
  });
}

/** `M/d/yyyy` as a sortable number (yyyyMMdd), or null. */
export function dateKey(text: string | undefined): number | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((text ?? '').trim());
  return m ? Number(m[3]) * 10000 + Number(m[1]) * 100 + Number(m[2]) : null;
}

/** The two dates a night spans: the day it began and the next (a night's report is dated the day it began). */
export function nightDates(night: string): string[] {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(night.trim());
  if (!m) throw new Error(`A night is M/d/yyyy, not '${night}'.`);
  const next = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]) + 1);
  return [night.trim(), `${next.getMonth() + 1}/${next.getDate()}/${next.getFullYear()}`];
}

export function kindRank(kind: string): number {
  const i = KIND_ORDER.indexOf(kind.trim().toLowerCase());
  return i < 0 ? KIND_ORDER.length : i;
}

export function screenshotOf(note: FindingNote): string | null {
  const property = note.properties.screenshot?.replace(/^!?\[\[|\]\]$/g, '').split('|')[0].trim();
  if (property) return property;
  const embed = /!\[\[([^\]|]+\.(?:png|jpe?g|webp|gif))(?:\|[^\]]*)?\]\]/i.exec(note.body);
  return embed ? embed[1].trim() : null;
}

function titleOf(note: FindingNote): string {
  const heading = /^# (.+)$/m.exec(note.body);
  if (heading) return heading[1].trim();
  return note.name.replace(/^\d{4}-\d{2}-\d{2} /, '').replace(new RegExp(`^${note.properties.kind ?? ''} `, 'i'), '');
}

/** Whether a finding is news: found on the night, still standing, and (for a bug or security finding) reproduced. */
export function isTonightsFinding(note: FindingNote, dates: string[]): boolean {
  const p = note.properties;
  const status = (p.status ?? '').toLowerCase();
  if (['dropped', 'fixed', 'duplicate', 'done'].includes(status)) return false;
  if (/^not reproduced$/i.test(p.reproduced ?? '')) return false;
  const found = dateKey(p.found_date);
  return found !== null && dates.some((d) => dateKey(d) === found);
}

export interface TopOptions {
  /** The night, M/d/yyyy (the day it began). */
  night: string;
  count?: number;
  /** The work vault's folder: when given, each screenshot is checked to exist. */
  vault?: string;
}

/** The night's top findings, most important first. */
export function topFindings(notes: FindingNote[], options: TopOptions): TopFinding[] {
  const dates = nightDates(options.night);
  const standing = notes.filter((n) => isTonightsFinding(n, dates));
  standing.sort((a, b) => {
    const byKind = kindRank(a.properties.kind ?? '') - kindRank(b.properties.kind ?? '');
    if (byKind) return byKind;
    const byTime = (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0);
    if (byTime) return byTime;
    const byDate = (dateKey(b.properties.found_date) ?? 0) - (dateKey(a.properties.found_date) ?? 0);
    return byDate || b.name.localeCompare(a.name);
  });
  return standing.slice(0, options.count ?? 3).map((n) => {
    const screenshot = screenshotOf(n);
    const exists = screenshot && options.vault ? existsSync(isAbsolute(screenshot) ? screenshot : join(options.vault, screenshot)) : null;
    return { name: n.name, kind: n.properties.kind ?? '', title: titleOf(n), page: n.properties.page ?? '', screenshot, screenshotExists: exists };
  });
}

/** The lines for the summary: kind, title, page, and the screenshot's embed or "no screenshot". */
export function formatTopFindings(top: TopFinding[]): string[] {
  if (!top.length) return ['No new findings overnight.'];
  return top.map((f, i) => `${i + 1}. ${f.kind}: ${f.title}${f.page ? ` (${f.page})` : ''} ${f.screenshot ? `![[${f.screenshot}]]` : '(no screenshot)'}`);
}
