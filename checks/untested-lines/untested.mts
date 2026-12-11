// Untested changed lines (plan D19.3.2, 6d.1): the lines a diff adds or changes that no test reaches.
// A short TypeScript stand-in for diff-cover. Run:
//   node --experimental-strip-types --no-warnings checks/untested-lines/untested.mts \
//        --repo <dir> --base <ref> [--head <ref>] --lcov <file> [--lcov <file> ...] [options]
//
// Options:
//   --strip-prefix <p>   remove <p> from the front of every path in the lcov files (repeatable);
//                        paths are otherwise matched by their tail, so this is rarely needed
//   --ignore <glob>      changed files to leave out (repeatable); defaults already skip tests,
//                        specs, .d.ts and config files
//   --json               print the findings as JSON instead of lines
//   --report-only        always exit 0 (the validator wants an explanation per untested range;
//                        the exit code is for a stage that wants to fail instead)
//
// Output, one line per range:   file:12-18 untested-changed-lines 7 changed lines no test reaches
// and per file the coverage run never saw:   file:1 not-in-coverage-report 12 changed lines
// Exit 1 if there is any, 0 if none (or with --report-only), 2 on a usage error.
//
// WHAT THE GATES MUST EMIT (lcov, "SF:/DA:" records):
//   UI (Karma): add { type: 'lcovonly' } to coverageReporter.reporters in karma.conf.js and run
//     `ng test --watch=false --code-coverage`; the file is coverage/ui/lcov.info.
//   C++ (Linux gate, app_gate.sh): a coverage build with clang: configure with
//     -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_CXX_FLAGS="-fprofile-instr-generate -fcoverage-mapping",
//     run the tests with LLVM_PROFILE_FILE=/work/cov/%p.profraw, then
//       llvm-profdata merge -sparse /work/cov/*.profraw -o /work/cov/all.profdata
//       llvm-cov export -format=lcov -instr-profile=/work/cov/all.profdata <test exe> > coverage.lcov
//     and copy coverage.lcov out beside the gate log. Several lcov files may be passed together.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedLines } from '../shared/diff.mts';
import { globToRegExp } from '../house-rules/lib.mts';

export type Coverage = Map<string, Map<number, number>>; // normalized path -> line -> hit count

export type UntestedFinding = {
  file: string;
  kind: 'untested-changed-lines' | 'not-in-coverage-report';
  startLine: number;
  endLine: number;
  lines: number[];
};

export function normalizePath(path: string, stripPrefixes: string[] = []): string {
  let result = path.replace(/\\/g, '/');
  for (const prefix of stripPrefixes) {
    const normalized = prefix.replace(/\\/g, '/');
    if (result.startsWith(normalized)) result = result.slice(normalized.length);
  }
  return result.replace(/^\/+/, '');
}

// lcov: `SF:<path>` starts a record, `DA:<line>,<hits>[,<checksum>]` a line, `end_of_record` ends it.
// Several records for one file (templates, several test runs) add up.
export function parseLcov(text: string, stripPrefixes: string[] = [], into: Coverage = new Map()): Coverage {
  let current: Map<number, number> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const path = normalizePath(line.slice(3), stripPrefixes);
      current = into.get(path) ?? new Map<number, number>();
      into.set(path, current);
    } else if (line.startsWith('DA:') && current) {
      const [lineNumber, hits] = line.slice(3).split(',');
      const number = Number(lineNumber);
      const count = Number(hits);
      if (Number.isFinite(number) && Number.isFinite(count)) current.set(number, (current.get(number) ?? 0) + count);
    } else if (line === 'end_of_record') {
      current = undefined;
    }
  }
  return into;
}

// The coverage record for a repo-relative path. lcov paths are absolute inside a container or relative
// to the project, so match on the longest tail the two share (at least the file name and one folder).
export function findRecord(coverage: Coverage, repoPath: string): Map<number, number> | undefined {
  const exact = coverage.get(repoPath);
  if (exact) return exact;
  const segments = repoPath.split('/');
  for (let start = 0; start < segments.length; start++) {
    const tail = segments.slice(start).join('/');
    if (start > 0 && segments.length - start < 2) break;
    const matches = [...coverage.entries()].filter(([path]) => path === tail || path.endsWith('/' + tail));
    if (matches.length === 1) return matches[0][1];
    if (matches.length > 1) return undefined; // ambiguous: better silent than wrong
  }
  return undefined;
}

const DEFAULT_IGNORES = [
  '**/*_test.cpp', '**/*_test_util.cpp', '**/*_test_helper.*', '**/test/**', '**/testing/**', '**/test_helper/**',
  '**/*.spec.ts', '**/*.d.ts', '**/*.config.ts', '**/*.config.js', '**/*.config.mjs', '**/environments/**', '**/e2e/**',
  '**/CMakeLists.txt', '**/*.scss', '**/*.html', '**/*.json', '**/*.md',
];
const SOURCE_FILE = /\.(cpp|cc|h|hpp|ts)$/;

function toRanges(lines: number[]): { start: number; end: number; lines: number[] }[] {
  const sorted = [...lines].sort((a, b) => a - b);
  const ranges: { start: number; end: number; lines: number[] }[] = [];
  for (const line of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && line - last.end <= 1) {
      last.end = line;
      last.lines.push(line);
    } else {
      ranges.push({ start: line, end: line, lines: [line] });
    }
  }
  return ranges;
}

export function findUntested(changed: Map<string, Set<number>>, coverage: Coverage, ignores: string[] = DEFAULT_IGNORES): UntestedFinding[] {
  const ignored = ignores.map(globToRegExp);
  const findings: UntestedFinding[] = [];
  for (const [file, lines] of [...changed.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (!SOURCE_FILE.test(file) || ignored.some((pattern) => pattern.test(file))) continue;
    const record = findRecord(coverage, file);
    if (!record) {
      const all = [...lines].sort((a, b) => a - b);
      if (all.length > 0) findings.push({ file, kind: 'not-in-coverage-report', startLine: 1, endLine: all[all.length - 1], lines: all });
      continue;
    }
    // Only lines the coverage run counted as executable (a DA record) can be untested: a comment,
    // a blank line or a closing brace has no record and is never reported.
    const untested = [...lines].filter((line) => record.has(line) && record.get(line) === 0);
    for (const range of toRanges(untested)) {
      findings.push({ file, kind: 'untested-changed-lines', startLine: range.start, endLine: range.end, lines: range.lines });
    }
  }
  return findings;
}

export function formatFindings(findings: UntestedFinding[]): string[] {
  return findings.map((finding) => {
    if (finding.kind === 'not-in-coverage-report') {
      return `${finding.file}:1 not-in-coverage-report ${finding.lines.length} changed lines in a file the coverage run never saw`;
    }
    const where = finding.startLine === finding.endLine ? `${finding.startLine}` : `${finding.startLine}-${finding.endLine}`;
    return `${finding.file}:${where} untested-changed-lines ${finding.lines.length} changed lines no test reaches`;
  });
}

function main(): number {
  const argv = process.argv.slice(2);
  let repo = '';
  let base = '';
  let head = 'HEAD';
  const lcovFiles: string[] = [];
  const stripPrefixes: string[] = [];
  const ignores = [...DEFAULT_IGNORES];
  let json = false;
  let reportOnly = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--repo') repo = resolve(argv[++index]);
    else if (argument === '--base') base = argv[++index];
    else if (argument === '--head') head = argv[++index];
    else if (argument === '--lcov') lcovFiles.push(resolve(argv[++index]));
    else if (argument === '--strip-prefix') stripPrefixes.push(argv[++index]);
    else if (argument === '--ignore') ignores.push(argv[++index]);
    else if (argument === '--json') json = true;
    else if (argument === '--report-only') reportOnly = true;
    else throw new Error(`unknown argument ${argument}`);
  }
  if (!repo || !base || lcovFiles.length === 0) throw new Error('--repo, --base and at least one --lcov are required');
  const coverage: Coverage = new Map();
  for (const file of lcovFiles) parseLcov(readFileSync(file, 'utf8'), stripPrefixes, coverage);
  const findings = findUntested(changedLines(repo, base, head), coverage, ignores);
  if (json) process.stdout.write(JSON.stringify(findings, null, 2) + '\n');
  else for (const line of formatFindings(findings)) process.stdout.write(line + '\n');
  return findings.length > 0 && !reportOnly ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`untested-lines: ${(error as Error).message}\n`);
    process.exitCode = 2;
  }
}
