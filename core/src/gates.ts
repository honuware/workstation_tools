// The build queue's record (results.log, written by gate.ps1 until Phase 8.3's queue): one line per
// gate run, tab-separated: started, stream, gate, exit code (0 = passed), minutes, result line, log,
// item, branch, commit, test filter (only for a run of part of the tests), worker (only for one a worker reported).
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.ts';
import { resultsLog, workVault } from './paths.ts';
import { asList, codeWords, readNote, readTable, readText, safeMarkdown, VaultError } from './vault.ts';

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
  /** The worker whose word it is (calls.ts), when the queue here didn't run it. */
  reportedBy?: string;
}

/** An item's gate results. Part of the tests passing says nothing about the rest: never an item's result. */
export function readGateRows(item: string, file = resultsLog()): GateRow[] {
  return allRows(item, file).filter((r) => !r.filter);
}

/** The results the queue here ran itself. A merge counts only these, and a gate a worker says it ran is run again. */
export const provenRows = (item: string, file = resultsLog()): GateRow[] => readGateRows(item, file).filter((r) => !r.reportedBy);

/** An item's runs, those of part of the tests (`filter`) too. */
function allRows(item: string, file: string): (GateRow & { filter: string })[] {
  if (!fs.existsSync(file)) return [];
  const rows: (GateRow & { filter: string })[] = [];
  for (const text of readText(file).split(/\r?\n/)) {
    const f = text.split('\t');
    if (f.length < 10 || f[7] !== item) continue;
    rows.push({ started: f[0], stream: f[1], gate: f[2], passed: f[3] === '0', line: f[5], log: f[6], item: f[7], branch: f[8], commit: f[9], filter: f[10] ?? '', ...(f[11] ? { reportedBy: f[11] } : {}) });
  }
  return rows;
}

/**
 * The runs of part of the tests that a restack's check reads (restack step 3 asks for those, not the full gates;
 * 12/23: 90 of 102 restacks were refused for doing so, and two blocked on a full gate that failed on master's own
 * tests). Only those on `commit` itself, not on uncommitted changes. The latest of each gate and filter, so a
 * narrower run doesn't hide a failure; a full pass on `commit` since then does clear it. One that passed no test
 * proves nothing, and is left out.
 */
export function filteredRows(item: string, commit: string, since: (r: GateRow) => boolean, same: SameCode, file = resultsLog()): GateRow[] {
  const latest = new Map<string, GateRow>();
  for (const r of allRows(item, file)) {
    if (!since(r) || !same(r.gate, r.commit, commit)) continue;
    if (r.passed && !/(^|\D)[1-9]\d* passed/.test(r.line)) continue;
    if (r.filter) latest.set(`${r.gate}\t${r.filter}`, r);
    else if (r.passed) for (const k of [...latest.keys()]) if (k.startsWith(`${r.gate}\t`)) latest.delete(k);
  }
  return [...latest.values()];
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
 * What a gate's tests read beside the folder its script mounts: `mount` is the repo's folder put beside the copy under
 * test, `reads` the parts of it the tests open. It's the repo note's `gates_read_beside`, a line for each gate:
 * `<gate>=<mount>: <path>, <path>`. knottyyoga's `ui/tools/assistant-knowledge.test.cjs` compares the UI's
 * copy of the helpdesk's labels with the server's source, and skips that where the source isn't there: the Linux gate
 * had only `ui`, so a stale copy passed it (12/24). `reads` counts as covered, or a pass from before a change to the
 * server's labels would stand for the commit after it; the rest of `mount` doesn't, so other server changes don't run
 * the UI's gate again. A property and not a line of the gate's script, so that a script rewritten there can't leave it out.
 */
export function readBeside(value: unknown, note: string): Map<string, { mount: string; reads: string[] }> {
  return new Map(asList(value).map((line) => {
    const m = line.match(/^([\w.-]+)\s*=\s*([\w./-]+)\s*:\s*(.+)$/);
    const reads = m ? m[3].split(',').map((r) => r.trim()).filter(Boolean) : [];
    if (!m || !reads.length || reads.some((r) => !r.startsWith(`${m[2]}/`))) throw new VaultError(`${note}: \`gates_read_beside\` should read like \`<gate>=<folder>: <folder>/<path>, <folder>/<path>\`, not '${line}'.`);
    return [m[1], { mount: m[2], reads }];
  }));
}

/** The folders each gate tests, from a repo note's `### What each gate covers` table, and those it reads beside them; none for a gate that isn't in it. */
export function gateCoverage(repoName: string, vault = workVault()): Map<string, string[]> {
  const file = path.join(vault, 'Repos', `${repoName}.md`);
  if (!repoName || !fs.existsSync(file)) return new Map();
  const text = readText(file);
  const beside = readBeside(readNote(file).props.gates_read_beside, `${repoName}.md`);
  if (!/^### What each gate covers\s*$/m.test(text)) return new Map();
  return new Map(readTable(text, `${repoName}.md`, 'What each gate covers', ['A pass of', 'Covers']).map((r) => {
    const gate = codeWords(r.cells['A pass of'])[0];
    return [gate, [...new Set([...codeWords(r.cells.Covers), ...(beside.get(gate)?.reads ?? [])])]];
  }));
}

export type SameCode = (gate: string, a: string, b: string) => boolean;
const onlyCommit: SameCode = (_, a, b) => sameCommit(a, b);

/**
 * Whether a gate's result at one commit holds at another: the same commit, or nothing in the folders it covers differs
 * between them. The pilot's items ran the 5-minute server tests again after a change to a stylesheet, a doc or nothing
 * at all: 14 of 28 runs compiled no file (12/15).
 */
export function sameCode(folder: string, repoName: string): SameCode {
  const covers = gateCoverage(repoName);
  return (gate, a, b) => {
    if (sameCommit(a, b)) return true;
    const paths = covers.get(gate);
    if (!paths?.length || !/^[0-9a-f]{7,40}$/.test(a) || !/^[0-9a-f]{7,40}$/.test(b)) return false;
    return git(folder, 'diff', '--quiet', a, b, '--', ...paths).code === 0;
  };
}

/**
 * Whether the gates passed on exactly `commit`: every gate of the repo's group (or, for a repo
 * with no group, every gate that ran) has its latest run on that commit, or on one whose code it
 * covers is the same, and it passed.
 */
export function gatesPassedOn(rows: GateRow[], commit: string, required: string[], same: SameCode = onlyCommit): { ok: boolean; why: string } {
  const onCommit = latestPerGate(rows.filter((r) => same(r.gate, r.commit, commit)));
  if (!onCommit.length) return { ok: false, why: `no gate has run on ${commit.slice(0, 7)}` };
  const failed = onCommit.filter((r) => !r.passed).map((r) => r.gate);
  if (failed.length) return { ok: false, why: `failed on ${commit.slice(0, 7)}: ${failed.join(', ')}` };
  const missing = required.filter((g) => !onCommit.some((r) => r.gate === g));
  if (missing.length) return { ok: false, why: `not run on ${commit.slice(0, 7)}: ${missing.join(', ')}` };
  return { ok: true, why: `passed on ${commit.slice(0, 7)}: ${onCommit.map((r) => r.gate).join(', ')}` };
}

/**
 * The note's Gates section (Get-GateLines): each gate's latest line on the branch's latest commit (or on code it covers
 * that hasn't changed since), else its latest line anywhere, and whether it ran on that commit. A run on a commit the
 * branch has since been reset away from isn't the branch's result: a design-fix stage took a commit out, its gate
 * failed, it put the commit back, and the Gates section was held to the failure on the commit no longer there, while
 * `wst gate` found HEAD already passed and ran nothing (12/17).
 */
export function gateLines(rows: GateRow[], commit: string, same: SameCode = onlyCommit): string[] {
  const latest = latestPerGate(rows).map((r) => (commit && latestPerGate(rows.filter((o) => o.gate === r.gate && same(o.gate, o.commit, commit)))[0]) || r);
  if (!latest.length) return ["No gate has run on this item's branch yet."];
  return latest.map((r) => {
    const where = !r.commit
      ? ''
      : commit && !sameCommit(commit, r.commit) && same(r.gate, r.commit, commit)
        ? ` (on \`${r.commit}\`; nothing it covers has changed since)`
        : commit && !sameCommit(commit, r.commit)
        ? ` (on \`${r.commit}\`; the branch has moved on since, so this needs a rerun)`
        : ` (on \`${r.commit}\`)`;
    return `- ${safeMarkdown(r.line)}${where}`;
  });
}
