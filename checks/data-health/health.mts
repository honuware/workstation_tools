// Data health (plan D19.2.1, 6d.2): invariant queries that must return no rows, kept in the repo's
// note (`Repos\knottyyoga.md`, section "Data health") and run against a slot's scratch database
// after every walkthrough, break-it and explore run, and after each race and network fault.
//
// In the note, each invariant is a ```sql block whose first two lines are
//   -- invariant: <name>
//   -- <what a returned row means>
// and the query returns one row per violation.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workVaultFolder } from '../../core/src/owner.ts';
import { psql } from '../shared/slot.mts';

/** The note of the repo this pack was written for. */
export const productNote = (): string => join(workVaultFolder(), 'Repos', 'knottyyoga.md');

export interface Invariant { name: string; meaning: string; sql: string }
export interface Violation { invariant: string; meaning: string; rows: string[][] }

/** The invariants in a repo note's "Data health" section. */
export function parseInvariants(note: string): Invariant[] {
  const start = note.search(/^## Data health\s*$/m);
  if (start < 0) return [];
  const rest = note.slice(start + 1);
  const end = rest.search(/^## /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  const found: Invariant[] = [];
  for (const block of section.matchAll(/```sql\r?\n([\s\S]*?)```/g)) {
    const lines = block[1].split(/\r?\n/);
    const name = /^--\s*invariant:\s*([\w-]+)\s*$/.exec(lines[0] ?? '');
    if (!name) throw new Error(`A Data health query doesn't start with "-- invariant: <name>": ${lines[0]}`);
    const meaning = (lines[1] ?? '').replace(/^--\s*/, '').trim();
    found.push({ name: name[1], meaning, sql: lines.slice(2).join('\n').trim() });
  }
  const names = found.map((invariant) => invariant.name);
  const duplicate = names.find((n, i) => names.indexOf(n) !== i);
  if (duplicate) throw new Error(`Two Data health queries are called ${duplicate}.`);
  return found;
}

export function loadInvariants(noteFile: string = productNote()): Invariant[] {
  const invariants = parseInvariants(readFileSync(noteFile, 'utf8'));
  if (!invariants.length) throw new Error(`${noteFile} has no "Data health" section with queries.`);
  return invariants;
}

/** Runs every invariant; a violation is an invariant that returned rows. A query that fails to run is itself reported. */
export function runInvariants(database: string, invariants: Invariant[], run: (db: string, sql: string) => string[][] = psql): { checked: number; violations: Violation[] } {
  const violations: Violation[] = [];
  for (const invariant of invariants) {
    let rows: string[][];
    try { rows = run(database, invariant.sql.replace(/;\s*$/, '') + ';'); } catch (error) {
      violations.push({ invariant: invariant.name, meaning: invariant.meaning, rows: [[`the query failed: ${(error as Error).message.split('\n').find((l) => /error/i.test(l)) ?? (error as Error).message.slice(0, 200)}`]] });
      continue;
    }
    if (rows.length) violations.push({ invariant: invariant.name, meaning: invariant.meaning, rows });
  }
  return { checked: invariants.length, violations };
}

export function describeViolations(result: { checked: number; violations: Violation[] }): string {
  if (!result.violations.length) return `${result.checked} invariants, none broken`;
  const names = result.violations.map((violation) => `${violation.invariant} (${violation.rows.length})`).join(', ');
  return `${result.checked} invariants, ${result.violations.length} broken: ${names}`;
}
