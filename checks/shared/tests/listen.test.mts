// node --no-warnings --experimental-strip-types --test checks/shared/tests/listen.test.mts
import '../../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { listenLocal, LOWEST_PORT } from '../listen.mts';

test('a test server gets a port a browser opens, and takes another when one is in use', async () => {
  const first = createServer((_request, response) => response.end('first'));
  const second = createServer((_request, response) => response.end('second'));
  try {
    const port = await listenLocal(first);
    assert.ok(port >= LOWEST_PORT && port > 10080, String(port));
    const picks = [port, port, port + 1, port + 2, port + 3];
    const other = await listenLocal(second, () => picks.shift()!);
    assert.notEqual(other, port);
    assert.equal(await (await fetch(`http://127.0.0.1:${other}/`)).text(), 'second');
  } finally {
    first.close();
    second.close();
  }
});
