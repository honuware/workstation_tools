// node --no-warnings --experimental-strip-types --test streams/tests/slot-mail-cli.test.mts
// slot-mail.mts's command line returns its exit code (so it can be held open until it has one) instead of
// calling process.exit. Only the commands that start nothing are run here: `start` and `stop` need Docker.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, mailPorts } from '../slot-mail.mts';

const folder = mkdtempSync(join(tmpdir(), 'slot-mail-cli-'));
writeFileSync(join(folder, 'stream.json'), JSON.stringify({ name: 'b', slot: 'b', repo: 'knottyyoga' }));

/** What `cli` printed to the two streams, and what it returned. */
async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const [log, error] = [console.log, console.error];
  let out = '', err = '';
  console.log = (...a: unknown[]) => { out += `${a.join(' ')}\n`; };
  console.error = (...a: unknown[]) => { err += `${a.join(' ')}\n`; };
  try { return { code: await cli(argv), out: out.trim(), err: err.trim() }; } finally { console.log = log; console.error = error; }
}

test('ports prints the slot letter\'s Mailpit ports and returns 0', async () => {
  const r = await run('ports', folder);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), { host: '127.0.0.1', ...mailPorts('b') });
});

test('no command or folder, an unknown command, and secrets without the server program each say so and return 2', async () => {
  assert.deepEqual([(await run()).code, (await run('ports')).code], [2, 2]);
  assert.match((await run()).err, /^Usage: slot-mail\.mts/);
  const unknown = await run('sparkle', folder);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /Unknown command 'sparkle'/);
  const secrets = await run('secrets', folder);
  assert.equal(secrets.code, 2);
  assert.match(secrets.err, /secrets needs the server program/);
});
