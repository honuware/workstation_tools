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
