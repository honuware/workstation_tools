// House-rule checker (plan D19.3.1, 6d.1, 6e.1). Run:
//   node --experimental-strip-types --no-warnings checks/house-rules/check.mts --repo <dir> [mode] [options]
//
// Modes (default --all):
//   --all                 every file git tracks (the weekly sweep)
//   --changed <base>      files changed from <base> to --head (default HEAD), merge-base style (base...head);
//                         reports only findings on the lines the diff added or changed (a ratchet:
//                         old violations in a touched file do not fail the stage), plus file-level
//                         ones (CMake listing). --whole-files reports every finding in those files.
//   --files <path...>     these repo-relative files
// Options:
//   --repo <dir>          repository root; repeat for several (findings get a <repo>/ prefix)
//   --semgrep             also run the semgrep rules on .ts/.html/.scss files (needs Docker)
//   --phrases <file>      studio phrase list (default studio-phrases.txt beside this script)
//   --allow <file>        allow-list (default allowlist.json beside this script)
//   --summary             print counts per rule to stderr
// Output: one line per finding, `file:line rule-id message (source)`. Exit 1 if any finding.

import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedLines, git } from '../shared/diff.mts';
import type { Allowlist } from './engine.mts';
import { checkFiles, formatFinding, isAllowed } from './engine.mts';
import type { Finding } from './lib.mts';
import { makeRules } from './rules.mts';
import { runSemgrep } from './semgrep.mts';
import { requirePack } from '../../core/src/packs.ts';

const here = dirname(fileURLToPath(import.meta.url));

type Options = {
  repos: string[];
  mode: 'all' | 'changed' | 'files';
  base?: string;
  head: string;
  files: string[];
  semgrep: boolean;
  phrasesFile: string;
  allowFile: string;
  summary: boolean;
  wholeFiles: boolean;
};

function parseArguments(argv: string[]): Options {
  const options: Options = {
    repos: [], mode: 'all', head: 'HEAD', files: [], semgrep: false, wholeFiles: false,
    phrasesFile: join(here, 'studio-phrases.txt'), allowFile: join(here, 'allowlist.json'), summary: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--repo') options.repos.push(resolve(argv[++index]));
    else if (argument === '--all') options.mode = 'all';
    else if (argument === '--changed') { options.mode = 'changed'; options.base = argv[++index]; }
    else if (argument === '--head') options.head = argv[++index];
    else if (argument === '--files') {
      options.mode = 'files';
      while (index + 1 < argv.length && !argv[index + 1].startsWith('--')) options.files.push(argv[++index]);
    } else if (argument === '--semgrep') options.semgrep = true;
    else if (argument === '--phrases') options.phrasesFile = resolve(argv[++index]);
    else if (argument === '--allow') options.allowFile = resolve(argv[++index]);
    else if (argument === '--summary') options.summary = true;
    else if (argument === '--whole-files') options.wholeFiles = true;
    else throw new Error(`unknown argument ${argument}`);
  }
  if (options.repos.length === 0) throw new Error('--repo <dir> is required');
  if (options.mode === 'changed' && !options.base) throw new Error('--changed needs a base ref');
  return options;
}

// Rules whose finding is about the whole file (reported at line 1), so a changed file always counts.
const FILE_LEVEL_RULES = new Set(['cmake-test-file-not-listed', 'cmake-source-not-listed']);

export function onlyChangedLines(findings: Finding[], changed: Map<string, Set<number>>): Finding[] {
  return findings.filter((finding) => FILE_LEVEL_RULES.has(finding.rule) || changed.get(finding.file)?.has(finding.line));
}

function listPaths(repo: string, options: Options): string[] {
  if (options.mode === 'files') return options.files.map((path) => path.replace(/\\/g, '/'));
  if (options.mode === 'changed') {
    return git(repo, ['diff', '--name-only', '--diff-filter=ACMR', '-z', `${options.base}...${options.head}`]).split('\0').filter(Boolean);
  }
  return git(repo, ['ls-files', '-z']).split('\0').filter(Boolean);
}

export function loadPhrases(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function main(): number {
  const options = parseArguments(process.argv.slice(2));
  const rules = makeRules(loadPhrases(options.phrasesFile));
  const allowlist = JSON.parse(readFileSync(options.allowFile, 'utf8')) as Allowlist;
  const counts = new Map<string, number>();
  let total = 0;
  for (const repo of options.repos) {
    const prefix = options.repos.length > 1 ? basename(repo) + '/' : '';
    const paths = listPaths(repo, options);
    const findings: Finding[] = checkFiles(repo, paths, rules, allowlist);
    if (options.semgrep) {
      const run = runSemgrep(repo, paths, join(here, 'semgrep', 'rules'));
      findings.push(...run.findings.filter((finding) => !isAllowed(finding, allowlist)));
      for (const error of run.errors) process.stderr.write(`semgrep: ${error}\n`);
    }
    if (options.mode === 'changed' && !options.wholeFiles) {
      const kept = onlyChangedLines(findings, changedLines(repo, options.base as string, options.head));
      findings.splice(0, findings.length, ...kept);
    }
    findings.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
    for (const finding of findings) {
      process.stdout.write(formatFinding(finding, prefix) + '\n');
      counts.set(finding.rule, (counts.get(finding.rule) ?? 0) + 1);
    }
    total += findings.length;
  }
  if (options.summary) {
    for (const [rule, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) process.stderr.write(`${String(count).padStart(6)}  ${rule}\n`);
    process.stderr.write(`${String(total).padStart(6)}  total\n`);
  }
  return total > 0 ? 1 : 0;
}

try {
  requirePack('studio-checks', 'checks\\house-rules');
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`house-rules: ${(error as Error).message}\n`);
  process.exitCode = 2;
}
