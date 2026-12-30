import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendNightResult, clockTime, formatNightEntry, nightDate, nightLine, readNightLine, summaryLine } from '../night.mts';
import { firstErrorLine, resultFromLog, summarizeGtest, summarizeKarma } from '../record-night.mts';
import { Client } from '../client.mts';
import { assertScratch } from '../slot.mts';
import { listenLocal } from '../listen.mts';

const base = { check: 'clock edges', repo: 'knottyyoga', commit: '4be07a1abc', status: 'passed' as const, summary: '15 tests, none failed' };

test('a passed line is the template format, with a 7 character commit', () => {
  const line = formatNightEntry(base, new Date(2026, 11, 10, 14, 5));
  assert.equal(line, '- 2:05 PM **clock edges** (knottyyoga, `4be07a1`): passed: 15 tests, none failed');
});

test('a failed line always has a Finding, and a raw angle bracket is escaped', () => {
  const line = formatNightEntry({ ...base, status: 'failed', summary: 'GET /api/x/<int> answered 500' }, new Date(2026, 11, 10, 0, 40));
  assert.match(line, /^- 12:40 AM \*\*clock edges\*\*/);
  assert.ok(line.includes('/api/x/\\<int>'));
  assert.match(line, / Finding: \S/);
});

test('clock time uses 12 for midnight and noon', () => {
  assert.equal(clockTime(new Date(2026, 0, 1, 0, 0)), '12:00 AM');
  assert.equal(clockTime(new Date(2026, 0, 1, 12, 30)), '12:30 PM');
});

test('before 6 AM a line belongs to the night that began the day before', () => {
  assert.equal(nightDate(new Date(2026, 11, 11, 3, 0)).getDate(), 10);
  assert.equal(nightDate(new Date(2026, 11, 10, 22, 0)).getDate(), 10);
});

test('the note is made, counted, and a second line for the same check says rerun', () => {
  const vault = mkdtempSync(join(tmpdir(), 'night-'));
  try {
    const at = new Date(2026, 11, 10, 15, 0);
    appendNightResult(vault, base, at);
    const second = appendNightResult(vault, { ...base, status: 'failed', summary: '1 of 15 failed' }, new Date(2026, 11, 10, 16, 0));
    assert.ok(second.entry.includes('4:00 PM rerun'));
    const text = readFileSync(second.path, 'utf8');
    assert.match(text, /^---\nfileClass: Night report\ndate: 12\/10\/2026\nchecks: 2\nfailed: 1\n---\n# Night of 12\/10\/2026/);
    assert.match(text, /## Summary\n1 passed, 1 failed, 0 didn't run\. Failed: clock edges\./);
  } finally { rmSync(vault, { recursive: true, force: true }); }
});

test('summaryLine counts passed, failed and not run', () => {
  const entries = [
    formatNightEntry(base, new Date(2026, 0, 1, 1, 0)),
    formatNightEntry({ ...base, check: 'a', status: "didn't run", summary: 'waited' }, new Date(2026, 0, 1, 2, 0)),
  ];
  assert.equal(summaryLine(entries), "1 passed, 0 failed, 1 didn't run.");
});

test('the NIGHT line is read from a log, the last one winning', () => {
  const log = `${nightLine('failed', 'old')}\nnoise\n\x1b[32m${nightLine('passed', '3 pages, 0 errors')}\x1b[0m\n`;
  assert.deepEqual(readNightLine(log), { status: 'passed', summary: '3 pages, 0 errors' });
});

const gtestPass = `Note: Randomizing tests' orders with a seed of 111 .\n[==========] 10 tests from 2 test suites ran. (5 ms total)\n[  PASSED  ] 10 tests.\nNote: Randomizing tests' orders with a seed of 222 .\n[==========] 10 tests from 2 test suites ran. (5 ms total)\n[  PASSED  ] 10 tests.\n`;
const gtestFail = `[==========] 10 tests from 2 test suites ran. (5 ms total)\n[  PASSED  ] 9 tests.\n[  FAILED  ] 1 test, listed below:\n[  FAILED  ] ThreadPoolTest.Order\n`;

test('gtest summaries: repeats and seeds, and failed names', () => {
  assert.equal(summarizeGtest(gtestPass)?.summary, '10 tests, none failed, 2 runs, seeds 111, 222');
  assert.deepEqual(summarizeGtest(gtestFail), { status: 'failed', summary: '1 of 10 tests failed (ThreadPoolTest.Order), 1 run' });
  assert.equal(summarizeGtest('nothing'), undefined);
});

test('karma summaries read the last Executed line and the seed', () => {
  const log = 'Randomized with seed 4242\nChrome: Executed 5 of 100 SUCCESS\nChrome: Executed 100 of 100 (2 FAILED) (0.2 secs)\n';
  assert.deepEqual(summarizeKarma(log), { status: 'failed', summary: '2 of 100 specs failed in random order, seed 4242' });
  assert.equal(summarizeKarma('Chrome: Executed 100 of 100 SUCCESS')?.summary, '100 specs, none failed in random order, no seed printed');
});

test('a log with no summary and a non-zero exit is a crash with a finding that says so', () => {
  const result = resultFromLog('static checks', 'knottyyoga', 'abc1234', 'starting\nError: docker not found\n', 1, 'night');
  assert.equal(result.status, 'failed');
  assert.match(result.finding ?? '', /^none, the check crashed: Error: docker not found/);
  assert.equal(firstErrorLine(''), 'no output');
});

test('a gtest gate that passed but exited non-zero fails', () => {
  const result = resultFromLog('tests in random order', 'knottyyoga', 'abc1234', gtestPass, 1, 'gtest');
  assert.equal(result.status, 'failed');
  assert.match(result.summary, /exit code 1/);
});

test('only a slot\'s own stream database may be touched', () => {
  assert.doesNotThrow(() => assertScratch('stream_ky_b'));
  assert.throws(() => assertScratch('knottyyoga'));
  assert.throws(() => assertScratch('postgres'));
});

test('the client keeps cookies and echoes the csrf token on writes', async () => {
  const { createServer } = await import('node:http');
  const seen: Record<string, string | string[] | undefined>[] = [];
  const server = createServer((request, response) => {
    seen.push({ ...request.headers });
    response.setHeader('Set-Cookie', ['csrft=tok%3D; Path=/', 'session_token=abc; Path=/; HttpOnly']);
    response.end('{"ok":true}');
  });
  const port = await listenLocal(server);
  try {
    const client = new Client(`http://127.0.0.1:${port}`);
    await client.get('/first');
    const reply = await client.post('/second', { a: 1 });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json, { ok: true });
    assert.equal(seen[1]['x-csrf-token'], 'tok=');
    assert.match(String(seen[1].cookie), /session_token=abc/);
    assert.equal(seen[0]['x-csrf-token'], undefined);
  } finally { server.close(); }
});

test("a check's line goes in the owner's vault, unless another is named", () => {
  const folder = mkdtempSync(join(tmpdir(), 'night-vault-'));
  try {
    const log = join(folder, 'gate.log');
    writeFileSync(log, 'NIGHT passed: 3 pages, none failed\n');
    const file = join(folder, 'owner.config');
    const owner = JSON.parse(readFileSync(process.env.WST_OWNER_CONFIG!, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...owner, folders: { ...owner.folders, work_vault: join(folder, 'theirs') } }));
    const record = (...more: string[]): string => {
      const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', join(import.meta.dirname, '..', 'record-night.mts'), '--check', 'monkey crawl', '--repo', 'shop', '--folder', folder, '--log', log, ...more],
        { encoding: 'utf8', env: { ...process.env, WST_OWNER_CONFIG: file } });
      assert.equal(r.status, 0, r.stderr);
      return /^Night report: (.*)$/m.exec(r.stdout)![1].trim();
    };
    const usual = record();
    assert.ok(usual.startsWith(join(folder, 'theirs')) && existsSync(usual), usual);
    assert.ok(record('--vault', join(folder, 'named')).startsWith(join(folder, 'named')));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
