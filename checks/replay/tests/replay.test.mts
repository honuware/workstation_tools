// node --no-warnings --experimental-strip-types --test checks/replay/tests/replay.test.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { onSlotDatabase, replayLine, uiPortTaken, usesUi } from '../run.mts';

test('a script that reads REPLAY_UI_URL gets the site, whichever slot its fallback names', () => {
  const inSlotB = "const BASE = process.env.REPLAY_UI_URL || 'http://localhost:4220';";
  assert.equal(usesUi(inSlotB, 4210), true);
  assert.equal(usesUi("await page.goto('http://localhost:4210/shop');", 4210), true);
  assert.equal(usesUi("await fetch(`${process.env.REPLAY_SERVER_URL}/api/me`);", 4210), false);
  // A repo with no site.
  assert.equal(usesUi(inSlotB, 0), false);
});

test("a script that couldn't connect is an error, never a reproduced bug", () => {
  assert.equal(replayLine(0, 'ok   it says so', true), 'REPLAY not reproduced');
  assert.equal(replayLine(1, 'FAIL the total is negative', true), 'REPLAY reproduced');
  assert.match(replayLine(1, 'TypeError: fetch failed\n  [cause]: AggregateError [ECONNREFUSED]:', true), /^REPLAY error: .*ECONNREFUSED/);
  assert.match(replayLine(1, 'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:4210/', true), /^REPLAY error: /);
  assert.match(replayLine(1, 'code: ERR_MODULE_NOT_FOUND', false), /^REPLAY error: /);
  // The script brought the server down: that's a bug.
  assert.equal(replayLine(1, 'connect ECONNREFUSED 127.0.0.1:18180', false), 'REPLAY reproduced');
});

test("a script written in another slot runs on this slot's database", () => {
  const inSlotB = "execFileSync('docker', ['exec', 'knotty-postgres-docker', 'psql', '-U', 'docker', '-d', 'stream_ky_b', '-qAtc', s]);";
  assert.equal(onSlotDatabase(inSlotB, 'stream_ky_a'), inSlotB.replace('stream_ky_b', 'stream_ky_a'));
  // Its own slot's, another app's, Mason's own, and a longer name are left as they are.
  assert.equal(onSlotDatabase(inSlotB, 'stream_ky_b'), inSlotB);
  for (const other of ["'stream_cf_b'", "'knottyyoga'", "'stream_ky_bookings'"]) assert.equal(onSlotDatabase(other, 'stream_ky_a'), other);
});

test("a site already answering on the slot's UI port isn't taken for the build's", async () => {
  const stray = createServer((_req, res) => res.end('<app-root></app-root>'));
  await new Promise<void>((done) => stray.listen(0, done));
  const port = (stray.address() as { port: number }).port;
  try {
    assert.match(await uiPortTaken(port), new RegExp(`^REPLAY error: something already answers on port ${port}`));
  } finally {
    await new Promise((done) => stray.close(done));
  }
  assert.equal(await uiPortTaken(port), '');
});
