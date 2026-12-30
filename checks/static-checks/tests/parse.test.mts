import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countByRule, overBaseline, parseClangTidy, parseCppcheck, parseGitleaks, parseNpmAudit, parseSemgrep, parseTrivy, summaryOf } from '../parse.mts';

test('npm audit: high and critical fail, lower severities are only counted', () => {
  const clean = parseNpmAudit(JSON.stringify({ metadata: { vulnerabilities: { low: 2, moderate: 1, high: 0, critical: 0 } }, vulnerabilities: {} }));
  assert.equal(clean.ok, true);
  assert.equal(clean.detail, '1 moderate, 2 low');
  const bad = parseNpmAudit(JSON.stringify({ metadata: { vulnerabilities: { high: 1, critical: 1 } }, vulnerabilities: { a: { severity: 'high', name: 'tar' }, b: { severity: 'low', name: 'x' } } }));
  assert.equal(bad.ok, false);
  assert.equal(bad.count, 2);
  assert.deepEqual(bad.lines, ['high tar']);
  assert.equal(parseNpmAudit(JSON.stringify({ error: { summary: 'offline' } })).ok, false);
});

test('gitleaks: an empty report passes, a finding fails and names file, rule and commit', () => {
  assert.equal(parseGitleaks('').ok, true);
  const bad = parseGitleaks(JSON.stringify([{ RuleID: 'generic-api-key', File: 'a/b.cpp', StartLine: 12, Commit: 'abcdef0123' }]));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.lines, ['a/b.cpp:12 generic-api-key (abcdef0)']);
});

test('trivy: counts high and critical, how many have a fix, and secrets', () => {
  const json = JSON.stringify({ Results: [{ Target: 'x', Vulnerabilities: [
    { VulnerabilityID: 'CVE-1', PkgName: 'libc', Severity: 'HIGH', FixedVersion: '2.1' },
    { VulnerabilityID: 'CVE-2', PkgName: 'ssl', Severity: 'CRITICAL' },
    { VulnerabilityID: 'CVE-3', PkgName: 'zlib', Severity: 'LOW' },
  ] }] });
  const result = parseTrivy(json);
  assert.equal(result.count, 2);
  assert.equal(result.detail, '1 critical, 1 high (1 with a fix), 0 secrets');
  assert.equal(parseTrivy('{}').ok, true);
});

test('cppcheck: errors and warnings count, style does not', () => {
  const text = '/src/a.cpp:3:error:nullPointer:Null pointer dereference\n/src/a.cpp:9:style:unusedVariable:x\n/src/b.cpp:4:warning:uninitvar:Uninitialized\nnoise';
  const result = parseCppcheck(text);
  assert.equal(result.count, 2);
  assert.equal(result.ok, false);
  assert.equal(parseCppcheck('').ok, true);
});

test('clang-tidy: our files only, repeats removed', () => {
  const line = '/src/knottyyoga_server/src/a.cpp:10:5: warning: use after move [bugprone-use-after-move]';
  const text = `${line}\n${line}\n/src/knottyyoga_server/out/build/x.cpp:1:1: warning: y [z]\n/usr/include/x.h:1:1: warning: w [v]`;
  const result = parseClangTidy(text);
  assert.equal(result.count, 1);
  assert.match(result.lines[0], /^knottyyoga_server\/src\/a\.cpp:10 bugprone-use-after-move/);
});

test('semgrep: errors and warnings count, info does not', () => {
  const json = JSON.stringify({ results: [
    { check_id: 'a.b.rule-x', path: 'ui/src/x.ts', start: { line: 3 }, extra: { severity: 'ERROR', message: '' } },
    { check_id: 'a.b.rule-y', path: 'ui/src/y.ts', start: { line: 4 }, extra: { severity: 'INFO', message: '' } },
  ] });
  const result = parseSemgrep(json);
  assert.equal(result.count, 1);
  assert.deepEqual(result.lines, ['ui/src/x.ts:3 rule-x']);
});

test('house rule counts per rule, and only a rule that grew is over the baseline', () => {
  const output = 'a.cpp:1 http-method-caps msg (src)\nb.cpp:2 http-method-caps msg (src)\nc.ts:3 inline-style msg (src)\n';
  const counts = countByRule(output);
  assert.deepEqual(counts, { 'http-method-caps': 2, 'inline-style': 1 });
  assert.deepEqual(overBaseline(counts, { 'http-method-caps': 2, 'inline-style': 3 }), []);
  assert.deepEqual(overBaseline(counts, { 'http-method-caps': 1 }), [
    { rule: 'http-method-caps', was: 1, now: 2 }, { rule: 'inline-style', was: 0, now: 1 },
  ]);
});

test('the summary says what each tool found and what did not run', () => {
  const text = summaryOf([
    { name: 'gitleaks', ok: true, count: 0, detail: '0 leaks', lines: [] },
    { name: 'trivy', ok: true, count: 0, detail: '', lines: [], skipped: 'no docker' },
  ]);
  assert.equal(text, 'gitleaks 0 leaks; trivy not run (no docker)');
});
