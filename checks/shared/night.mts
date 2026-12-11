// The Night report (plan D18 section 4, Phase 6b.5): one line per night check, in the note
// `Night reports\<yyyy-MM-dd>.md` of the work vault. The format is
// `workflow\templates\sections\night-report.md`; this is what writes it.
//
// Every night check prints one `NIGHT passed|failed: <summary>` line at the end of its output.
// `gate.ps1` reads that line for its result line, and calls `record-night.mts` to write the
// Night report line from the same log.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_VAULT = 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work';

export type NightStatus = 'passed' | 'failed' | "didn't run";

export interface NightResult {
  check: string; // the repo note's gate table's name for it: `monkey crawl`
  repo: string; // knottyyoga
  commit: string; // seven characters
  status: NightStatus;
  summary: string; // the result in one line, with numbers
  finding?: string; // for a failure: `[[note]]`, or why there is none
  rerun?: boolean;
}

export const NIGHT_LINE = /^NIGHT (passed|failed): (.+)$/m;

/** The line a check prints last, for gate.ps1 and record-night.mts to read. */
export function nightLine(status: 'passed' | 'failed', summary: string): string {
  return `NIGHT ${status}: ${summary.replace(/\s*\r?\n\s*/g, ' ')}`;
}

export function readNightLine(log: string): { status: 'passed' | 'failed'; summary: string } | undefined {
  const all = [...log.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').matchAll(new RegExp(NIGHT_LINE.source, 'gm'))];
  const last = all[all.length - 1];
  return last ? { status: last[1] as 'passed' | 'failed', summary: last[2].trim() } : undefined;
}

export function clockTime(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** A raw `<` outside a code span would be read as a tag by Obsidian (house rule): escape it. */
export function escapeAngle(text: string): string {
  return text.replace(/</g, '\\<');
}

export function formatNightEntry(result: NightResult, at: Date): string {
  const time = clockTime(at) + (result.rerun ? ' rerun' : '');
  let line = `- ${time} **${result.check}** (${result.repo}, \`${result.commit.slice(0, 7)}\`): ${result.status}: ${escapeAngle(result.summary)}`;
  if (result.status === 'failed') line += ` Finding: ${result.finding ?? 'none yet, findings have no folder before Phase 7: see Phase 6b.5 and 6d.2 in the plan'}`;
  return line;
}

/** The night begins the evening before: before 6 AM it belongs to the day before. */
export function nightDate(at: Date): Date {
  const shifted = new Date(at.getTime());
  if (at.getHours() < 6) shifted.setDate(shifted.getDate() - 1);
  return shifted;
}

export function isoDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function notePath(vault: string, at: Date): string {
  return join(vault, 'Night reports', `${isoDay(nightDate(at))}.md`);
}

export function summaryLine(entries: string[]): string {
  const failed = entries.filter((entry) => / failed: /.test(entry.split('**')[2] ?? ''));
  const names = failed.map((entry) => entry.split('**')[1]);
  const didNot = entries.filter((entry) => /\): didn't run: /.test(entry)).length;
  const passed = entries.length - failed.length - didNot;
  return `${passed} passed, ${failed.length} failed, ${didNot} didn't run.` + (names.length ? ` Failed: ${names.join(', ')}.` : '');
}

export function renderNote(at: Date, entries: string[]): string {
  const day = nightDate(at);
  const failed = entries.filter((entry) => / failed: /.test(entry.split('**')[2] ?? '')).length;
  return [
    '---',
    'fileClass: Night report',
    `date: ${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`,
    `checks: ${entries.length}`,
    `failed: ${failed}`,
    '---',
    `# Night of ${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`,
    '',
    '## Summary',
    summaryLine(entries),
    '',
    '## Checks',
    ...entries,
    '',
  ].join('\n');
}

export function readEntries(path: string): string[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const after = text.split(/^## Checks\s*$/m)[1] ?? '';
  return after.split(/\r?\n/).filter((line) => line.startsWith('- '));
}

/** Adds a line to tonight's note (making the note when it isn't there); a second line for the same check says `rerun`. */
export function appendNightResult(vault: string, result: NightResult, at: Date = new Date()): { path: string; entry: string } {
  const path = notePath(vault, at);
  const entries = readEntries(path);
  const rerun = entries.some((entry) => entry.includes(`**${result.check}** (${result.repo},`));
  const entry = formatNightEntry({ ...result, rerun }, at);
  mkdirSync(join(vault, 'Night reports'), { recursive: true });
  writeFileSync(path, renderNote(at, [...entries, entry]), 'utf8');
  return { path, entry };
}

/** Prints the closing line and sets the exit code; what every check's run.mts ends with. */
export function finishNight(status: 'passed' | 'failed', summary: string): void {
  console.log(nightLine(status, summary));
  process.exitCode = status === 'passed' ? 0 : 1;
}

export function logTo(path: string, line: string): void {
  appendFileSync(path, line + '\n');
}
