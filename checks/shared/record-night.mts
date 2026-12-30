// Writes a night check's line into the Night report, from the check's gate log.
// gate.ps1 calls it after each gate whose name starts `night-`:
//
//   node --experimental-strip-types record-night.mts --check "monkey crawl" --repo knottyyoga
//        --folder <repo folder> --log <gate log> --exit <code> [--kind night|gtest|karma] [--vault <folder>]
//
// A node check prints its own `NIGHT passed|failed: ...` line. A gtest or Karma gate (random order,
// clock edges) has the runner's summary, which `summarizeGtest` / `summarizeKarma` read.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appendNightResult, readNightLine } from './night.mts';
import type { NightResult } from './night.mts';
import { workVaultFolder } from '../../core/src/owner.ts';

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export interface RunnerSummary { status: 'passed' | 'failed'; summary: string }

/** gtest output, possibly repeated and shuffled: the last run's counts, the failed names, every seed. */
export function summarizeGtest(log: string): RunnerSummary | undefined {
  const text = log.replace(ANSI, '');
  const runs = [...text.matchAll(/^\[==========\] (\d+) tests? from \d+ test (?:suites?|cases?) ran/gm)];
  if (!runs.length) return undefined;
  const total = Number(runs[runs.length - 1][1]);
  const failedNames = [...new Set([...text.matchAll(/^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*)?\r?$/gm)].map((m) => m[1]))];
  const seeds = [...text.matchAll(/Randomizing tests' orders with a seed of (\d+)/g)].map((m) => m[1]);
  const where = `${runs.length} run${runs.length === 1 ? '' : 's'}${seeds.length ? `, seeds ${seeds.join(', ')}` : ''}`;
  if (failedNames.length) {
    const shown = failedNames.slice(0, 3).join(', ') + (failedNames.length > 3 ? `, ${failedNames.length - 3} more` : '');
    return { status: 'failed', summary: `${failedNames.length} of ${total} tests failed (${shown}), ${where}` };
  }
  return { status: 'passed', summary: `${total} tests, none failed, ${where}` };
}

/** Karma/Jasmine output: the last Executed line, and the random seed it printed. */
export function summarizeKarma(log: string): RunnerSummary | undefined {
  const text = log.replace(ANSI, '');
  const executed = [...text.matchAll(/Executed (\d+) of (\d+)(?: \((\d+) FAILED\))?/g)];
  if (!executed.length) return undefined;
  // A run's last line is the one where everything executed; with two seeds there are two such lines.
  const finals = executed.filter((m) => m[1] === m[2]);
  const last = executed[executed.length - 1];
  const finished = finals.length ? finals : [last];
  const failed = finished.reduce((sum, m) => sum + (m[3] ? Number(m[3]) : 0), 0);
  const seeds = [...text.matchAll(/[Rr]andomi[sz]ed with seed (\d+)/g)].map((m) => m[1]);
  const where = seeds.length ? `, seed${seeds.length === 1 ? '' : 's'} ${seeds.join(', ')}` : ', no seed printed';
  return failed
    ? { status: 'failed', summary: `${failed} of ${last[2]} specs failed in random order${where}` }
    : { status: 'passed', summary: `${last[2]} specs, none failed in random order${where}` };
}

export function firstErrorLine(log: string): string {
  const lines = log.replace(ANSI, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const error = lines.find((line) => /error|exception|failed|cannot|refused/i.test(line)) ?? lines[lines.length - 1] ?? 'no output';
  return error.slice(0, 200);
}

export function resultFromLog(check: string, repo: string, commit: string, log: string, exitCode: number, kind: string): NightResult {
  const night = readNightLine(log);
  const runner = kind === 'gtest' ? summarizeGtest(log) : kind === 'karma' ? summarizeKarma(log) : undefined;
  const read = night ?? runner;
  if (read) {
    const failed = read.status === 'failed' || (exitCode !== 0 && !night);
    return { check, repo, commit, status: failed ? 'failed' : 'passed', summary: failed && read.status === 'passed' ? `${read.summary}; exit code ${exitCode}` : read.summary };
  }
  const reason = firstErrorLine(log);
  return { check, repo, commit, status: 'failed', summary: `the check crashed: ${reason}`, finding: `none, the check crashed: ${reason}` };
}

function option(args: string[], name: string, fallback?: string): string {
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1] !== undefined) return args[index + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing --${name}`);
}

function commitOf(folder: string): string {
  try { return execFileSync('git', ['-C', folder, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const result = resultFromLog(
    option(args, 'check'), option(args, 'repo'), commitOf(option(args, 'folder')),
    readFileSync(option(args, 'log'), 'utf8'), Number(option(args, 'exit', '0')), option(args, 'kind', 'night'),
  );
  const written = appendNightResult(option(args, 'vault', '') || workVaultFolder(), result);
  console.log(`Night report: ${written.path}\n${written.entry}`);
}
