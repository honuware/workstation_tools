import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseChangedLines } from '../../shared/diff.mts';
import { findRecord, findUntested, formatFindings, normalizePath, parseLcov } from '../untested.mts';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'untested.mts');

const LCOV = `TN:
SF:/work/server/knottyyoga_server/src/business_logic/payment/refund.cpp
DA:10,4
DA:11,4
DA:12,0
DA:13,0
DA:14,0
DA:20,0
DA:30,2
end_of_record
SF:src/app/cart/cart.component.ts
DA:5,1
DA:6,0
end_of_record
SF:/work/server/knottyyoga_server/src/business_logic/payment/refund.cpp
DA:12,3
end_of_record
`;

const DIFF = `diff --git a/server/knottyyoga_server/src/business_logic/payment/refund.cpp b/server/knottyyoga_server/src/business_logic/payment/refund.cpp
--- a/server/knottyyoga_server/src/business_logic/payment/refund.cpp
+++ b/server/knottyyoga_server/src/business_logic/payment/refund.cpp
@@ -9,0 +10,5 @@ int x
+a
@@ -19 +25,0 @@ int y
-gone
@@ -25 +20 @@ int z
+changed
@@ -29,0 +30 @@
+tail
diff --git a/ui/src/app/cart/cart.component.ts b/ui/src/app/cart/cart.component.ts
--- a/ui/src/app/cart/cart.component.ts
+++ b/ui/src/app/cart/cart.component.ts
@@ -4,0 +5,2 @@
+a
+b
diff --git a/ui/src/app/cart/cart.component.spec.ts b/ui/src/app/cart/cart.component.spec.ts
--- a/ui/src/app/cart/cart.component.spec.ts
+++ b/ui/src/app/cart/cart.component.spec.ts
@@ -1,0 +1,3 @@
+t
diff --git a/server/knottyyoga_server/src/business_logic/payment/brand_new.cpp b/server/knottyyoga_server/src/business_logic/payment/brand_new.cpp
--- /dev/null
+++ b/server/knottyyoga_server/src/business_logic/payment/brand_new.cpp
@@ -0,0 +1,4 @@
+x
`;

test('parseChangedLines reads added and changed line numbers, not deletions', () => {
  const changed = parseChangedLines(DIFF);
  const refund = changed.get('server/knottyyoga_server/src/business_logic/payment/refund.cpp');
  assert.deepEqual([...(refund ?? [])].sort((a, b) => a - b), [10, 11, 12, 13, 14, 20, 30]);
  assert.deepEqual([...(changed.get('ui/src/app/cart/cart.component.ts') ?? [])], [5, 6]);
  assert.deepEqual([...(changed.get('server/knottyyoga_server/src/business_logic/payment/brand_new.cpp') ?? [])], [1, 2, 3, 4]);
});

test('parseLcov adds records for one file together and normalizes paths', () => {
  const coverage = parseLcov(LCOV, ['/work/']);
  const refund = coverage.get('server/knottyyoga_server/src/business_logic/payment/refund.cpp');
  assert.equal(refund?.get(12), 3, 'hits from two records add up');
  assert.equal(refund?.get(13), 0);
  assert.equal(normalizePath('C:\\work\\a\\b.cpp', ['C:\\work\\']), 'a/b.cpp');
});

test('findRecord matches an absolute container path to a repo-relative one by its tail', () => {
  const coverage = parseLcov(LCOV);
  assert.ok(findRecord(coverage, 'server/knottyyoga_server/src/business_logic/payment/refund.cpp'));
  assert.ok(findRecord(coverage, 'ui/src/app/cart/cart.component.ts'), 'tail src/app/cart/cart.component.ts');
  assert.equal(findRecord(coverage, 'ui/src/app/other/thing.ts'), undefined);
});

test('findRecord refuses an ambiguous tail', () => {
  const coverage = parseLcov('SF:/a/x/util/types.cpp\nDA:1,0\nend_of_record\nSF:/b/y/util/types.cpp\nDA:1,0\nend_of_record\n');
  assert.equal(findRecord(coverage, 'components/util/types.cpp'), undefined);
});

test('findUntested lists only executable changed lines with zero hits, as ranges', () => {
  const coverage = parseLcov(LCOV);
  const findings = findUntested(parseChangedLines(DIFF), coverage);
  const lines = formatFindings(findings);
  assert.deepEqual(lines, [
    'server/knottyyoga_server/src/business_logic/payment/brand_new.cpp:1 not-in-coverage-report 4 changed lines in a file the coverage run never saw',
    // refund.cpp: 12 has hits from the second record, 10-11 are hit, 13-14 and 20 are not, 30 is hit
    'server/knottyyoga_server/src/business_logic/payment/refund.cpp:13-14 untested-changed-lines 2 changed lines no test reaches',
    'server/knottyyoga_server/src/business_logic/payment/refund.cpp:20 untested-changed-lines 1 changed lines no test reaches',
    'ui/src/app/cart/cart.component.ts:6 untested-changed-lines 1 changed lines no test reaches',
  ]);
});

test('spec files and config files are never reported', () => {
  const findings = findUntested(parseChangedLines(DIFF), parseLcov(LCOV));
  assert.ok(!findings.some((finding) => finding.file.endsWith('.spec.ts')));
});

test('a fully covered change reports nothing', () => {
  const coverage = parseLcov('SF:src/a.ts\nDA:1,1\nDA:2,5\nend_of_record\n');
  const changed = new Map([['ui/src/a.ts', new Set([1, 2, 3])]]);
  assert.deepEqual(findUntested(changed, coverage), []);
});

test('the command line compares a real diff with an lcov file and exits 1, or 0 with --report-only', () => {
  const repo = mkdtempSync(join(tmpdir(), 'untested-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { stdio: 'ignore' });
    git('init', '-q');
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport function b() {\n  return 2;\n}\n');
    git('add', '.');
    git('commit', '-q', '-m', 'change');
    const lcov = join(repo, 'coverage.lcov');
    writeFileSync(lcov, 'SF:/work/src/a.ts\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record\n');
    const run = (...extra: string[]) =>
      spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, '--repo', repo, '--base', 'HEAD~1', '--lcov', lcov, ...extra], { encoding: 'utf8' });
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout.trim(), 'src/a.ts:2-3 untested-changed-lines 2 changed lines no test reaches');
    assert.equal(run('--report-only').status, 0);
    assert.equal(JSON.parse(run('--json', '--report-only').stdout)[0].startLine, 2);
    assert.equal(spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], { encoding: 'utf8' }).status, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
