// The result line, read from excerpts of real gate logs (tests\fixtures, see its README): ported from
// the PowerShell queue's tests when gate.ps1 became `wst gate` (8.3).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatGateResult, libraryPatterns, readGateLog } from './gatelog.ts';

const fixtures = path.join(import.meta.dirname, '..', '..', 'tests', 'fixtures');
const fixture = (name: string): string => fs.readFileSync(path.join(fixtures, name), 'utf8');
const read = (name: string): ReturnType<typeof readGateLog> => readGateLog(fixture(name));

describe('readGateLog on real logs', () => {
  it('reads a passing gtest run', () => {
    expect(read('gtest_windows_pass.log')).toMatchObject({ kind: 'gtest', total: 6194, passed: 6194, failed: 0 });
  });
  it('reads a failing gtest run and names the test', () => {
    expect(read('gtest_windows_fail.log')).toMatchObject({ total: 2732, passed: 2731, failed: 1, failedTests: ['ListingTargetTest.OnlyAHealthServiceListingIsHealth'] });
  });
  it('names the test that failed in a --gtest_brief=1 run, which lists none at its end (12/25)', () => {
    const log = "a_test.cpp(63): error: Expected equality of these values:\r\n\r\n[  FAILED  ] ATest.IsRight (2 ms)\r\n"
      + '[  FAILED  ] Each/BTest.IsRight/0, where GetParam() = 4 (0 ms)\r\n'
      + '[==========] 4407 tests from 466 test suites ran. (588008 ms total)\r\n[  PASSED  ] 4405 tests.\r\nSTEP tests exit=1\r\n';
    const s = readGateLog(log);
    expect(s).toMatchObject({ total: 4407, passed: 4405, failed: 2, failedTests: ['ATest.IsRight', 'Each/BTest.IsRight/0'] });
    expect(formatGateResult('CommunityFinder Windows', s, 1)).toBe('CommunityFinder Windows: FAILED: 2 of 4407 failed (ATest.IsRight, Each/BTest.IsRight/0)');
  });
  it('counts no failure in a --gtest_brief=1 run that only skipped tests', () => {
    expect(readGateLog('[==========] 3 tests from 1 test suite ran. (1 ms total)\n[  PASSED  ] 2 tests.\n[  SKIPPED ] 1 test.\n').failed).toBe(0);
  });
  it("reads the Linux app gate and its honuware 'pinned' line", () => {
    expect(readGateLog(fixture('app_linux_pass.log'), libraryPatterns('honuware'))).toMatchObject({ passed: 6194, library: 'pinned' });
  });
  it('reads Karma on Windows and Linux', () => {
    expect(read('karma_windows_pass.log')).toMatchObject({ kind: 'karma', passed: 5352, failed: 0 });
    expect(read('karma_linux_pass.log').passed).toBe(5320);
  });
  it('reads a failing Karma run and names the specs', () => {
    const s = read('karma_windows_fail.log');
    expect(s).toMatchObject({ total: 434, failed: 9, passed: 425 });
    expect(s.failedTests).toHaveLength(9);
    expect(s.failedTests).toContain("AppComponent hands the page's own scroller to the router's scrolling");
  });
  it('reads vitest on Windows and Linux', () => {
    expect(read('vitest_windows_pass.log')).toMatchObject({ kind: 'vitest', passed: 713, total: 713 });
    expect(read('vitest_linux_pass.log').passed).toBe(733);
  });
});

describe("readGateLog on the gate scripts' own lines", () => {
  it('reads STEP lines, exits and skips', () => {
    const s = readGateLog('STEP tests exit=0\nSTEP knottyyoga_helper exit=2\nSTEP knottyyoga_the_server skipped running from this build folder\n');
    expect(s.steps).toHaveLength(3);
    expect(s.steps.find((x) => x.name === 'knottyyoga_helper')?.exit).toBe(2);
    expect(s.steps.find((x) => x.name === 'knottyyoga_the_server')?.skipped).toBe('running from this build folder');
  });
  it('reads a negative exit code (ninja reports -1)', () => {
    expect(readGateLog('STEP knottyyoga_tests exit=-1\n').steps[0].exit).toBe(-1);
  });
  it('reads the honuware source the scripts print', () => {
    expect(readGateLog('HONUWARE pinned a3fd7ef\n', libraryPatterns('honuware')).library).toBe('pinned a3fd7ef');
    expect(readGateLog('HONUWARE local C:/Users/mason/source/repos/server_components\n', libraryPatterns('honuware')).library).toBe('local C:/Users/mason/source/repos/server_components');
  });
  it("reads another library's by its label, and none when a repo builds on none", () => {
    expect(readGateLog('FRAME.KIT pinned a3fd7ef\n', libraryPatterns('frame.kit')).library).toBe('pinned a3fd7ef');
    expect(formatGateResult('shop', readGateLog('3 passed in 1s\nSTEP tests exit=0\nHONUWARE pinned a3fd7ef\n', libraryPatterns('frame.kit')))).not.toContain('a3fd7ef');
    expect(readGateLog('HONUWARE pinned a3fd7ef\n', libraryPatterns('')).library).toBeFalsy();
  });
  it('notices a Karma run that stopped part-way', () => {
    expect(readGateLog('Chrome Headless 157.0.0.0 (Windows 10): Executed 64 of 434 (1 FAILED) (0 secs / 0.433 secs)\n').stopped).toBe(64);
  });
  it('finds no count in a log with no tests', () => {
    expect(readGateLog('ninja: build stopped: subcommand failed.\n').total).toBeNull();
  });
});

describe('the logs of the tools other owners use', () => {
  it.each([
    ['pytest', 'pytest', 5, 4, ['test_cart.py::TestTotals::test_total_with_tax']],
    ['junit', 'junit', 4, 2, ['shop.CartTest.totalWithTax', 'shop.StockTest.counts']],
    ['go', 'go', 3, 2, ['TestTotals/with_tax']],
    ['dotnet', 'dotnet', 4, 3, ['Shop.CartTests.TotalWithTax']],
    ['cargo', 'cargo', 4, 3, ['tests::total_with_tax']],
    ['playwright', 'playwright', 3, 2, ['cart.spec.ts:4:7 \u203a totals \u203a with tax']],
  ] as const)('reads %s, passing and failing', (name, kind, passes, passesOfFailing, names) => {
    const good = readGateLog(fixture(`${name}_pass.log`));
    expect(good).toMatchObject({ kind, passed: passes, failed: 0, skipped: 1, total: passes + 1, failedTests: [] });
    expect(formatGateResult('shop', good)).toBe(`shop: ${passes} passed, 1 skipped`);
    const bad = readGateLog(fixture(`${name}_fail.log`));
    expect(bad).toMatchObject({ kind, passed: passesOfFailing, failed: names.length, skipped: 1, total: passes + 1, failedTests: names });
    expect(formatGateResult('shop', bad, 1)).toBe(`shop: FAILED: ${names.length} of ${passes + 1} failed (${names.join(', ')}), 1 skipped`);
    // The same from a Windows machine.
    expect(readGateLog(fixture(`${name}_fail.log`).replace(/\r?\n/g, '\r\n'))).toEqual(bad);
  });
  it("reads pytest's short form, and adds up several runs in one log", () => {
    expect(readGateLog(fixture('pytest_quiet.log'))).toMatchObject({ kind: 'pytest', passed: 5, skipped: 1 });
    expect(readGateLog(fixture('pytest_quiet.log') + fixture('pytest_fail.log'))).toMatchObject({ passed: 9, failed: 1, skipped: 2, total: 12 });
    expect(readGateLog(fixture('junit_pass.log') + fixture('junit_fail.log'))).toMatchObject({ passed: 6, failed: 2, skipped: 2, total: 10 });
  });
  it("reads pytest's summary whatever else it counts: its subtests, and a plugin's words", () => {
    const good = readGateLog(fixture('pytest_subtests_pass.log'));
    expect(good).toMatchObject({ kind: 'pytest', passed: 3, failed: 0, skipped: 1, total: 4, failedTests: [] });
    expect(formatGateResult('shop', good)).toBe('shop: 3 passed, 1 skipped');
    const bad = readGateLog(fixture('pytest_subtests_fail.log'));
    expect(bad).toMatchObject({ kind: 'pytest', passed: 2, failed: 2, skipped: 1, total: 5, failedTests: ['test_cart.py::test_prices'] });
    expect(readGateLog('2 passed, 2 subtests passed in 0.04s\n')).toMatchObject({ passed: 2, total: 2 });
    expect(readGateLog('2 rerun, 1 passed in 61.20s (0:01:01)\n')).toMatchObject({ passed: 1, total: 1 });
    // Another tool's line of the same shape has none of pytest's words.
    expect(readGateLog('123 modules transformed in 2.1s\n').kind).toBeNull();
  });
  it("finds no count in `go test` without -v, which names no test, and counts a package that didn't build as failed", () => {
    expect(formatGateResult('shop', readGateLog(fixture('go_plain.log')))).toBe('shop: FAILED: no test count in the log');
    expect(readGateLog(fixture('go_pass.log') + 'FAIL\texample.com/shop/pay [build failed]\n')).toMatchObject({ passed: 3, failed: 1, failedTests: ['example.com/shop/pay'] });
  });
  it('still fails one whose tests passed when a step or the exit code did not', () => {
    expect(formatGateResult('shop', readGateLog(fixture('cargo_pass.log')), 101)).toBe('shop: FAILED: 4 passed, 1 skipped; exit code 101');
    expect(formatGateResult('shop', readGateLog(`${fixture('pytest_pass.log')}STEP lint exit=1\n`))).toMatch(/^shop: FAILED: 5 passed, 1 skipped; lint failed$/);
  });
  it("leaves every kind it already knew to its own patterns: a vitest log with another tool's summary in it is vitest's", () => {
    expect(readGateLog(fixture('vitest_linux_pass.log') + fixture('playwright_fail.log'))).toMatchObject({ kind: 'vitest', passed: 733, failed: 0 });
  });
});

describe('formatGateResult', () => {
  it('says how many passed, and which honuware', () => {
    expect(formatGateResult('knottyyoga Windows', readGateLog(fixture('gtest_windows_pass.log') + 'HONUWARE pinned a3fd7ef\n', libraryPatterns('honuware')))).toBe('knottyyoga Windows (pinned a3fd7ef): 6194 passed');
  });
  it('says a local honuware build was used without the path', () => {
    const s = readGateLog('[  PASSED  ] 3 tests.\n[==========] 3 tests from 1 test suite ran. (1 ms total)\nHONUWARE local /honuware\n', libraryPatterns('honuware'));
    expect(formatGateResult('knottyyoga Linux', s)).toBe('knottyyoga Linux (local honuware): 3 passed');
  });
  it('names the failed tests', () => {
    expect(formatGateResult('CommunityFinder Windows', read('gtest_windows_fail.log'), 1)).toBe('CommunityFinder Windows: FAILED: 1 of 2732 failed (ListingTargetTest.OnlyAHealthServiceListingIsHealth)');
  });
  it('shows three failed specs and counts the rest', () => {
    expect(formatGateResult('knottyyoga ui Windows', read('karma_windows_fail.log'), 1)).toMatch(/^knottyyoga ui Windows: FAILED: 9 of 434 failed \(AppComponent .+, ShellScroller .+, ShellScroller .+, 6 more\)$/);
  });
  it('fails a program that did not build, even when every test passed', () => {
    const s = readGateLog(fixture('gtest_windows_pass.log') + 'STEP tests exit=0\nSTEP knottyyoga_the_server exit=1\n');
    expect(formatGateResult('knottyyoga Windows', s, 1)).toBe('knottyyoga Windows: FAILED: 6194 passed; knottyyoga_the_server failed');
  });
  it('passes, but says so, when a program was skipped because it is running', () => {
    const s = readGateLog(fixture('gtest_windows_pass.log') + 'STEP knottyyoga_the_server skipped running from this build folder\n');
    expect(formatGateResult('knottyyoga Windows', s)).toBe('knottyyoga Windows: 6194 passed; knottyyoga_the_server not built (running from this build folder)');
  });
  it('fails a log with no test count, even with exit code 0', () => {
    expect(formatGateResult('honuware Linux', readGateLog('Configuring done\n'))).toBe('honuware Linux: FAILED: no test count in the log');
  });
  it('fails on a non-zero exit code when nothing else explains it', () => {
    expect(formatGateResult('CommunityFinder ui Windows', read('vitest_windows_pass.log'), 1)).toBe('CommunityFinder ui Windows: FAILED: 713 passed; exit code 1');
  });
  it('reports a Karma run that stopped part-way', () => {
    expect(formatGateResult('knottyyoga ui Linux', readGateLog('Executed 64 of 434 (1 FAILED) (0 secs / 0.433 secs)\n'), 1)).toBe('knottyyoga ui Linux: FAILED: stopped after 64 of 434');
  });
  it("takes a night check's own summary as the line", () => {
    const s = readGateLog('crawling\nNIGHT passed: 0 findings in 12 pages\n');
    expect(s.kind).toBe('night');
    expect(formatGateResult('night: monkey crawl', s)).toBe('night: monkey crawl: 0 findings in 12 pages');
    expect(formatGateResult('night: monkey crawl', s, 2)).toBe('night: monkey crawl: FAILED: 0 findings in 12 pages; exit code 2');
    expect(formatGateResult('night: monkey crawl', readGateLog('NIGHT failed: 3 findings\n'), 1)).toBe('night: monkey crawl: FAILED: 3 findings');
  });
});
