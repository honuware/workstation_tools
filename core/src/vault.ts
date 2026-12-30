// The vault (plan D17, 7.2): note properties changed a line at a time, sections, the lock, and
// writing through a temporary file and a rename; and the Markdown tables the kernel reads.
//
// The notes are edited by the owner, Metadata Menu, Obsidian Git and the stages as well as by the
// kernel. So a write changes only the properties it means to (every other line of the file stays
// byte for byte), and refuses if the file changed since it was read.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { escapeTags } from './markdown.ts';
import { dryRunOnCopy, lockPath, workflowDir, workVault } from './paths.ts';

export type PropertyValue = string | number | boolean | null | string[];
export type Properties = Record<string, unknown>;

export class VaultError extends Error {}

// ---------------------------------------------------------------- notes and properties

export interface NoteParts {
  hasFrontmatter: boolean;
  /** The frontmatter's lines, without the --- fences. */
  lines: string[];
  body: string;
  newline: string;
}

export function splitNote(text: string): NoteParts {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const all = text.split(/\r?\n/);
  if (all.length >= 2 && all[0].trimEnd() === '---') {
    for (let i = 1; i < all.length; i++) {
      if (all[i].trimEnd() === '---') {
        return { hasFrontmatter: true, lines: all.slice(1, i), body: all.slice(i + 1).join(newline), newline };
      }
    }
  }
  return { hasFrontmatter: false, lines: [], body: text, newline };
}

/** An unquoted [[link]] in YAML reads as a list in a list: put it back as the link Obsidian meant. */
function relink(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length === 1 && Array.isArray(value[0]) && value[0].length === 1 && typeof value[0][0] === 'string') {
      return `[[${value[0][0]}]]`;
    }
    return value.map(relink);
  }
  return value;
}

/** A note's properties. Throws (naming the file) when they aren't YAML, so the item stops and goes to the owner. */
export function parseProperties(text: string, where = 'the note'): Properties {
  const parts = splitNote(text);
  if (!parts.hasFrontmatter) return {};
  if (parts.lines.some((l) => /^(<{7}|={7}|>{7})/.test(l))) throw new VaultError(`${where}: its properties have merge conflict markers.`);
  let parsed: unknown;
  try {
    parsed = YAML.parse(parts.lines.join('\n'));
  } catch (e) {
    throw new VaultError(`${where}: its properties aren't readable YAML (${(e as Error).message.split('\n')[0]}).`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new VaultError(`${where}: its properties aren't a list of keys.`);
  const out: Properties = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) out[k] = relink(v);
  return out;
}

function scalarText(value: string | number | boolean): string {
  // A property is one line: a value with line breaks in it (a command's error, say) is folded onto
  // lines at column 0 that the note's frontmatter doesn't keep together, and the note can't be read.
  const one = typeof value === 'string' ? value.replace(/\s*[\r\n]+\s*/g, ' ').trim() : value;
  return YAML.stringify(one, { lineWidth: 0 }).replace(/\n$/, '');
}

/** A property's lines, as Metadata Menu writes them: `key: value`, `key:` when empty, a block list. */
export function propertyLines(key: string, value: PropertyValue | undefined): string[] {
  if (value === null || value === undefined || value === '') return [`${key}:`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${key}:`];
    return [`${key}:`, ...value.map((v) => `  - ${scalarText(v)}`)];
  }
  const text = scalarText(value);
  if (text.includes('\n')) return [`${key}: ${text.split('\n')[0]}`, ...text.split('\n').slice(1)];
  return [`${key}: ${text}`];
}

/**
 * The text with `values` set: an existing key's lines are replaced where they are, a new key goes
 * at the end of the frontmatter, and every other line (and the body) is unchanged.
 */
export function setProperties(text: string, values: Record<string, PropertyValue | undefined>): string {
  const parts = splitNote(text);
  const lines = [...parts.lines];
  for (const [key, value] of Object.entries(values)) {
    const fresh = propertyLines(key, value);
    const keyLine = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\s|$)`);
    const start = lines.findIndex((l) => keyLine.test(l));
    if (start < 0) {
      lines.push(...fresh);
      continue;
    }
    let end = start + 1;
    while (end < lines.length && (/^\s+\S/.test(lines[end]) || /^-(\s|$)/.test(lines[end]))) end++;
    lines.splice(start, end - start, ...fresh);
  }
  const nl = parts.newline;
  const front = `---${nl}${lines.length ? lines.join(nl) + nl : ''}---`;
  return parts.hasFrontmatter ? `${front}${nl}${parts.body}` : `${front}${nl}${text}`;
}

// ---------------------------------------------------------------- reading and writing files

export interface Note {
  path: string;
  /** The file name without .md: the note's name in links. */
  name: string;
  text: string;
  props: Properties;
}

export function readText(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
}

/** A note template, with `\n` line ends: a fresh worktree on Windows has `\r\n`, and the note got both kinds (12/16). */
export function readTemplate(name: string): string {
  return readText(path.join(workflowDir(), 'templates', name)).replace(/\r\n/g, '\n');
}

/**
 * Each note's properties as last parsed, by the text they came from. The file is read every time, so nothing can be
 * out of date; only parsing it again is saved. One tick lists the items dozens of times, and parsing 500 notes each
 * time was most of the 87 seconds a tick with nothing to do took (12/23).
 */
const parsedNotes = new Map<string, { text: string; props: Properties }>();

export function readNote(file: string): Note {
  const text = readText(file);
  let known = parsedNotes.get(file);
  if (known?.text !== text) {
    known = { text, props: parseProperties(text, path.basename(file)) };
    parsedNotes.set(file, known);
  }
  // A copy of its own for each caller: one that changes a property, or a list in one, changes nobody else's.
  return { path: file, name: path.basename(file, '.md'), text, props: structuredClone(known.props) };
}

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes a note: UTF-8 without a byte-order mark (as Obsidian writes), beside it first and then
 * renamed over it, so nobody ever reads half a note. With `expected`, refuses when the file isn't
 * what was read (someone else changed it meanwhile).
 */
export function writeText(file: string, text: string, expected?: string): void {
  const rel = path.relative(workVault(), file);
  const inVault = !rel.startsWith('..') && !path.isAbsolute(rel);
  if (process.env.WST_DRY_RUN === '1' && inVault && !dryRunOnCopy()) throw new VaultError(`A dry run changes nothing: ${path.basename(file)} is in the real vault, not a dry run's copy.`);
  if (expected !== undefined) {
    const current = fs.existsSync(file) ? readText(file) : undefined;
    if (current !== expected) throw new VaultError(`${path.basename(file)} changed while the kernel was writing it; nothing was written. Try again.`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.partial`;
  // Whatever the text came from (a model's answer, a finding, a reason), Obsidian has to be able to show it.
  fs.writeFileSync(temp, inVault && file.endsWith('.md') ? escapeTags(text) : text, 'utf8');
  // Obsidian or a virus scanner can hold the file for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temp, file);
      return;
    } catch (e) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      sleep(50);
    }
  }
}

/** Reads a note, changes it with `change` and writes it back, refusing if it changed in between. */
export function updateNote(file: string, change: (note: Note) => string): Note {
  const note = readNote(file);
  const text = change(note);
  if (text !== note.text) writeText(file, text, note.text);
  return { ...note, text, props: parseProperties(text, note.name) };
}

export function setNoteProperties(file: string, values: Record<string, PropertyValue | undefined>): Note {
  return updateNote(file, (n) => setProperties(n.text, values));
}

// ---------------------------------------------------------------- the lock

const LOCK_STALE_MS = 5 * 60_000;
const LOCK_WAIT_MS = 120_000;

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** When this process started (ms since 1970), to write beside its pid so a reused pid isn't taken for it. */
export function selfStarted(): number {
  return Math.round(Date.now() - process.uptime() * 1000);
}

const startCache = new Map<number, { at: number; started: number | null }>();

/** When the process with this pid started (ms since 1970), or null if it can't be told. Cached for a minute. */
export function processStarted(pid: number): number | null {
  const hit = startCache.get(pid);
  if (hit && Date.now() - hit.at < 60_000) return hit.started;
  let started: number | null = null;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
      const t = Date.parse((r.stdout ?? '').trim());
      started = Number.isFinite(t) ? t : null;
    } else {
      // /proc/<pid>/stat field 22 is the start in clock ticks after boot; /proc/stat's btime is the boot.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const boot = Number(/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))?.[1]);
      started = Number.isFinite(ticks) && Number.isFinite(boot) ? boot * 1000 + ticks * 10 : null;
    }
  } catch {
    started = null;
  }
  startCache.set(pid, { at: Date.now(), started });
  return started;
}

/**
 * The process that wrote a record is still running: its pid is alive and, when the record says
 * when it started, the live process started then too (Windows reuses pids quickly, often after a
 * reboot). A start time that can't be read counts as a match.
 */
export function ownerAlive(pid: number, started?: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || !pidAlive(pid)) return false;
  if (pid === process.pid) return true;
  if (!started) return true;
  const actual = processStarted(pid);
  return actual === null || Math.abs(actual - started) < 10_000;
}

/**
 * The lock's holder is gone (its process ended) or it has held it for five minutes. An empty lock is one just made, its
 * holder's name about to be written; after ten seconds, one whose holder was stopped before it wrote it, which nobody
 * could take over (12/28).
 */
function isStale(content: string, ageMs: number): boolean {
  if (ageMs > LOCK_STALE_MS) return true;
  if (!content) return ageMs > 10_000;
  try {
    const pid = Number(JSON.parse(content).pid);
    return Number.isInteger(pid) && pid > 0 && !pidAlive(pid);
  } catch {
    return false;
  }
}

let held = 0;

/**
 * Runs `fn` holding the one lock every wst command takes while it reads, checks and writes
 * (D17: one writer at a time, with no long-running process). A file made with exclusive create;
 * a holder that died leaves it, and the next command takes it over.
 */
export function withLock<T>(fn: () => T): T {
  if (held > 0) {
    held++;
    try {
      return fn();
    } finally {
      held--;
    }
  }
  const file = lockPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' && (e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    }
    try {
      const content = fs.readFileSync(file, 'utf8');
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (isStale(content, age)) {
        // Take the stale lock aside under a unique name; if what we took isn't what we judged
        // stale (another command took the lock over in between), give it back.
        const aside = `${file}.${process.pid}.stale`;
        fs.renameSync(file, aside);
        if (fs.readFileSync(aside, 'utf8') !== content) {
          try {
            fs.linkSync(aside, file);
          } catch {
            /* the lock was taken again meanwhile: that holder goes on */
          }
        }
        fs.rmSync(aside, { force: true });
        continue;
      }
    } catch {
      /* it went away while we looked: try again */
    }
    if (Date.now() > deadline) throw new VaultError(`wst's lock (${file}) has been held for two minutes; is a wst command stuck?`);
    sleep(10 + Math.floor(Math.random() * 30));
  }
  held = 1;
  try {
    return fn();
  } finally {
    held = 0;
    releaseLock(file, mine);
  }
}

/**
 * Removes this process's own lock, trying again when it can't. Two things can stop it: another command took the lock
 * aside for the one before it, whose holder had just ended, and is about to give it back (withLock, above); or, on
 * Windows, another program has the file open. Tried once, the lock stayed behind, and while its process lived (a
 * session's runner lives for hours) every wst command waited out the five minutes of a stale lock (12/23).
 */
function releaseLock(file: string, mine: string): void {
  let gone = 0;
  for (let tries = 0; tries < 100; tries++) {
    try {
      if (fs.readFileSync(file, 'utf8') === mine) fs.rmSync(file);
      return;
    } catch (e) {
      // Ours, so it should be there: a second is long enough for whoever took it aside to give it back.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && ++gone > 20) return;
      sleep(50);
    }
  }
}

// ---------------------------------------------------------------- sections

/** The lines between `## heading` and the next `## ` heading, or null when the note has no such section. */
export function getSection(text: string, heading: string): string[] | null {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) return null;
  let end = lines.length;
  for (let n = start + 1; n < lines.length; n++) {
    if (lines[n].startsWith('## ')) {
      end = n;
      break;
    }
  }
  const out = lines.slice(start + 1, end);
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

/**
 * Replaces what's under `## heading` up to the next `## ` heading. A note with no such section
 * gets one, before `## Sign-off` if it has that, else at the end.
 */
export function setSection(text: string, heading: string, content: string[]): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const all = text.split(/\r?\n/);
  const start = all.indexOf(`## ${heading}`);
  if (start >= 0) {
    let end = all.length;
    for (let n = start + 1; n < all.length; n++) {
      if (all[n].startsWith('## ')) {
        end = n;
        break;
      }
    }
    const body = end === all.length ? ['', ...content] : ['', ...content, ''];
    all.splice(start + 1, end - start - 1, ...body);
  } else {
    const at = all.indexOf('## Sign-off');
    if (at >= 0) all.splice(at, 0, `## ${heading}`, '', ...content, '');
    else {
      while (all.length && !all[all.length - 1]) all.pop();
      all.push('', `## ${heading}`, '', ...content);
    }
  }
  return all.join(nl).trimEnd() + nl;
}

/**
 * A note's body cut into its parts, for the section check: `(top)` (title, Plan, Touches),
 * `(stack notice)` (between stack:start and stack:end), and each `## ` section by its heading.
 */
export function bodyParts(text: string): Map<string, string> {
  const body = splitNote(text).body;
  const parts = new Map<string, string>();
  const stack = body.match(/^.*stack:start[\s\S]*?stack:end.*$/m);
  // Out with the blank lines around it, so (top) reads the same with the notice as without
  // ("# title", one blank line, "**Plan:**"): a restack that adds the notice hasn't changed (top).
  const rest = stack ? `${body.slice(0, stack.index).replace(/\s*$/, '')}\n\n${body.slice(stack.index! + stack[0].length).replace(/^\s*/, '')}` : body;
  if (stack) parts.set('(stack notice)', stack[0].trim());
  let key = '(top)';
  let buffer: string[] = [];
  const flush = (): void => {
    parts.set(key, buffer.join('\n').trim());
  };
  for (const line of rest.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      flush();
      key = line.slice(3).trim();
      buffer = [];
    } else buffer.push(line);
  }
  flush();
  return parts;
}

/**
 * A thing noticed's checkbox: `- [ ] File work item: <title>`, or `File work item in <repo>: <title>`. Null for any
 * other line.
 */
export function fileWorkItemLine(line: string): { ticked: boolean; repo: string; title: string } | null {
  const m = line.match(/^\s+- \[([ xX])\] (?:\*\*)?File work item(?: in `?([\w.-]+)`?)?(?:\*\*)?(?::(?:\*\*)?\s*(.*))?$/);
  return m ? { ticked: m[1] !== ' ', repo: m[2] ?? '', title: (m[3] ?? '').trim() } : null;
}

/** Where a plan doc's phase is: its heading's line, and the line after its last (Get-PhaseSection). */
export function phaseSection(lines: string[], phase: string): { start: number; end: number } {
  const want = phase.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^(Phase\\s+)?${want}(\\b|\\s|$)`);
  let start = -1;
  let level = 0;
  for (let n = 0; n < lines.length; n++) {
    const m = lines[n].match(/^(#{1,6})\s+(.*)$/);
    if (m && pattern.test(m[2])) {
      start = n;
      level = m[1].length;
      break;
    }
  }
  if (start < 0) throw new VaultError(`No heading for phase '${phase}' in the plan doc.`);
  let end = lines.length;
  for (let n = start + 1; n < lines.length; n++) {
    const m = lines[n].match(/^(#{1,6})\s/);
    if (m && m[1].length <= level) {
      end = n;
      break;
    }
  }
  return { start, end };
}

// ---------------------------------------------------------------- small text helpers

/** "[[Knotty Yoga]]", "[[Projects/Knotty Yoga|KY]]" or "Knotty Yoga" -> "Knotty Yoga". */
export function linkTarget(value: unknown): string {
  if (value === null || value === undefined) return '';
  let v = String(value).trim();
  const m = v.match(/^\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]$/);
  if (m) v = m[1];
  v = v.replace(/\.md$/, '');
  return v.split('/').pop()!.trim();
}

/** Escapes a raw < outside code spans, so Obsidian doesn't read it as HTML (ConvertTo-SafeMarkdown). */
export function safeMarkdown(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) => (part.length >= 2 && part.startsWith('`') && part.endsWith('`') ? part : part.replace(/(?<!\\)</g, '\\<')))
    .join('');
}

export function asString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(asString).join(', ');
  return String(value);
}

export function asList(value: unknown): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.map(asString).filter((v) => v !== '');
  return [String(value)];
}

export function asNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new VaultError(`'${value}' isn't a number.`);
  return n;
}

export function asBool(value: unknown): boolean {
  return value === true || /^(true|yes|1)$/i.test(asString(value));
}

// ---------------------------------------------------------------- Markdown tables

export interface TableRow {
  /** The row's line in the file, from 1. */
  line: number;
  cells: Record<string, string>;
}

/** Splits a table row on its unescaped vertical bars, keeping `\|` and bars inside backticks. */
export function splitRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let code = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') code = !code;
    if (ch === '|' && !code) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * The table under `heading` (a `#` heading of any level, its text exactly) whose columns are
 * `columns`, in that order. Each problem names the file's line, so a table the kernel can't read
 * stops it with the line to fix (Workflow.md's own rule).
 */
export function readTable(text: string, file: string, heading: string, columns: string[]): TableRow[] {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#{1,6}\s+/, '').trim() === heading);
  if (at < 0) throw new VaultError(`${file}: no heading "${heading}"; the kernel reads its table.`);
  const level = lines[at].match(/^#+/)![0].length;
  let seenTable = false;
  for (let n = at + 1; n < lines.length; n++) {
    const h = lines[n].match(/^(#{1,6})\s/);
    if (h && h[1].length <= level) break;
    if (!lines[n].trim().startsWith('|')) continue;
    seenTable = true;
    const header = splitRow(lines[n]);
    if (header[0] !== columns[0]) {
      while (n + 1 < lines.length && lines[n + 1].trim().startsWith('|')) n++;
      continue;
    }
    if (header.join('|') !== columns.join('|')) {
      throw new VaultError(`${file}:${n + 1}: the "${heading}" table's columns are ${header.join(', ')}; the kernel reads ${columns.join(', ')}, in that order.`);
    }
    if (!/^\|?\s*:?-+/.test(lines[n + 1] ?? '')) throw new VaultError(`${file}:${n + 2}: the "${heading}" table has no line of dashes under its header.`);
    const rows: TableRow[] = [];
    for (let r = n + 2; r < lines.length && lines[r].trim().startsWith('|'); r++) {
      const cells = splitRow(lines[r]);
      if (cells.length !== columns.length) {
        throw new VaultError(`${file}:${r + 1}: this row of the "${heading}" table has ${cells.length} cells, not ${columns.length}.`);
      }
      rows.push({ line: r + 1, cells: Object.fromEntries(columns.map((c, i) => [c, cells[i]])) });
    }
    return rows;
  }
  throw new VaultError(`${file}:${at + 1}: ${seenTable ? `no table under "${heading}" starts with the column "${columns[0]}"` : `no table under "${heading}"`}.`);
}

/** Backticked words in a cell: "`a`, `b` or `c`" -> [a, b, c]. */
export function codeWords(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}
