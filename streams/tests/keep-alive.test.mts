// node --no-warnings --experimental-strip-types --test streams/tests/keep-alive.test.mts
// The slot server's start (12/17) and a replay (12/18) both ended with exit 0 and nothing said while they waited
// for Mailpit: Node ends a process whose only pending wait is an unreferenced timer.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const module = pathToFileURL(join(import.meta.dirname, '..', 'keep-alive.mts')).href;
const dir = mkdtempSync(join(tmpdir(), 'keep-alive-'));
let count = 0;

function run(body: string): { code: number | null; out: string; err: string } {
  const file = join(dir, `case-${++count}.mts`);
  writeFileSync(file, `import { runToTheEnd } from '${module}';\n${body}\n`);
  const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', file], { encoding: 'utf8', timeout: 30_000 });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const WAIT = 'new Promise<void>((r) => { setTimeout(r, 300).unref(); })';

test('without it, a process waiting only on an unreferenced timer ends at once, exit 0, saying nothing', () => {
  const r = run(`${WAIT}.then(() => console.log('settled'));`);
  assert.deepEqual(r, { code: 0, out: '', err: '' });
});

test('held open, the same wait ends and the command has its exit code', () => {
  const r = run(`runToTheEnd(async () => { await ${WAIT}; console.log('settled'); return 0; });`);
  assert.deepEqual(r, { code: 0, out: 'settled', err: '' });
  assert.equal(run(`runToTheEnd(async () => { await ${WAIT}; return 2; });`).code, 2);
});

test('a main that throws says why and exits 1, or the code given', () => {
  const r = run(`runToTheEnd(async () => { await ${WAIT}; throw new Error('the server did not answer'); }, undefined, 'slot-server');`);
  assert.equal(r.code, 1);
  assert.equal(r.err, 'the server did not answer');
  const given = run(`runToTheEnd(async () => { throw new Error('no'); }, (line) => console.log('SAID ' + line), 'the replay', 2);`);
  assert.deepEqual({ code: given.code, out: given.out }, { code: 2, out: 'SAID no' });
});

test('a process that ends before main has a result says so and exits 2, never 0 with nothing said', () => {
  const r = run(`runToTheEnd(async () => { setTimeout(() => process.exit(0), 50); await new Promise(() => {}); return 0; }, undefined, 'slot-server');`);
  assert.equal(r.code, 2);
  assert.equal(r.err, 'slot-server ended before it had a result');
});
