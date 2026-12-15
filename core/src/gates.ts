// The build queue's record (results.log, written by gate.ps1 until Phase 8.3's queue): one line per
// gate run, tab-separated: started, stream, gate, exit code (0 = passed), minutes, result line, log,
// item, branch, commit.
import fs from 'node:fs';
import path from 'node:path';
import { resultsLog, workVault } from './paths.ts';
import { codeWords, readTable, readText, safeMarkdown } from './vault.ts';

export interface GateRow {
  started: string;
  stream: string;
  gate: string;
  passed: boolean;
  line: string;
  log: string;
  item: string;
  branch: string;
  commit: string;
}

export function readGateRows(item: string, file = resultsLog()): GateRow[] {
  if (!fs.existsSync(file)) return [];
  const rows: GateRow[] = [];
  for (const text of readText(file).split(/\r?\n/)) {
    const f = text.split('\t');
    if (f.length < 10 || f[7] !== item) continue;
    rows.push({ started: f[0], stream: f[1], gate: f[2], passed: f[3] === '0', line: f[5], log: f[6], item: f[7], branch: f[8], commit: f[9] });
  }
  return rows;
}

/** The latest row per gate, oldest gate first (Get-GateResultRow). */
export function latestPerGate(rows: GateRow[]): GateRow[] {
  const latest = new Map<string, GateRow>();
  for (const r of rows) {
    latest.delete(r.gate);
    latest.set(r.gate, r);
  }
  return [...latest.values()];
}

/** Short and full commit ids name the same commit. */
export const sameCommit = (a: string, b: string): boolean => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

/**
 * The gates in a Groups row's second cell: those before any note after a colon ("`ky-linux`, `ky-ui-linux`: an
 * item's gates (this note's `gates`)"). The queue and the closers' check both read it here: the check once took the
 * note's `gates` for a gate that never ran, so no item could close its build (the pilot, 12/15).
 */
export const groupMembers = (cell: string): string[] => codeWords(cell.split(/:\s/)[0]);

/** The gates a repo note's group runs, from its `## Gates` → `### Groups` table; [] when it has none. */
export function groupGates(repoName: string, group: string, vault = workVault()): string[] {
  if (!group) return [];
  const file = path.join(vault, 'Repos', `${repoName}.md`);
  if (!fs.existsSync(file)) return [];
  let rows;
  try {
    rows = readTable(readText(file), `${repoName}.md`, 'Groups', ['Group', 'Gates, in order']);
  } catch {
    return [];
  }
  const row = rows.find((r) => codeWords(r.cells.Group)[0] === group);
  return row ? groupMembers(row.cells['Gates, in order']) : [];
}

/**
 * Whether the gates passed on exactly `commit`: every gate of the repo's group (or, for a repo
 * with no group, every gate that ran) has its latest run on that commit, and it passed.
 */
export function gatesPassedOn(rows: GateRow[], commit: string, required: string[]): { ok: boolean; why: string } {
  const onCommit = latestPerGate(rows.filter((r) => sameCommit(r.commit, commit)));
  if (!onCommit.length) return { ok: false, why: `no gate has run on ${commit.slice(0, 7)}` };
  const failed = onCommit.filter((r) => !r.passed).map((r) => r.gate);
  if (failed.length) return { ok: false, why: `failed on ${commit.slice(0, 7)}: ${failed.join(', ')}` };
  const missing = required.filter((g) => !onCommit.some((r) => r.gate === g));
  if (missing.length) return { ok: false, why: `not run on ${commit.slice(0, 7)}: ${missing.join(', ')}` };
  return { ok: true, why: `passed on ${commit.slice(0, 7)}: ${onCommit.map((r) => r.gate).join(', ')}` };
}

/** The note's Gates section (Get-GateLines): each gate's latest line, and whether it ran on the branch's latest commit. */
export function gateLines(rows: GateRow[], commit: string): string[] {
  const latest = latestPerGate(rows);
  if (!latest.length) return ["No gate has run on this item's branch yet."];
  return latest.map((r) => {
    const where = !r.commit
      ? ''
      : commit && !sameCommit(commit, r.commit)
        ? ` (on \`${r.commit}\`; the branch has moved on since, so this needs a rerun)`
        : ` (on \`${r.commit}\`)`;
    return `- ${safeMarkdown(r.line)}${where}`;
  });
}
