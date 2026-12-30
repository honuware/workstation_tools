// node --no-warnings --experimental-strip-types --test checks/replay/tests/replay.test.mts
import '../../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { doesNotCompile, onSlotDatabase, onSlotFolder, replayBuild, replayLine, stopListener, uiPortTaken, usesUi, withLocalImports } from '../run.mts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { moduleUrl, withFakeDocker, withHealth } from '../../../streams/tests/fake-docker.mts';
import { slotFolder } from '../../../streams/tests/slot-commands.mts';
import { usualCpus } from '../../../dev/apps.mts';
import { mailPorts } from '../../../streams/slot-mail.mts';
import { parseSites, rememberSites } from '../../../streams/slot-sites.mts';

test('a replay waiting only on an unreferenced timer is held open until the wait ends (12/18: exit 0, no REPLAY line)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keepalive-'));
  const run = pathToFileURL(join(import.meta.dirname, '..', 'run.mts')).href;
  const child = (held: boolean): string => {
    const file = join(dir, `${held}.mts`);
    const wait = 'new Promise<string>((r) => { setTimeout(() => r("settled"), 300).unref(); })';
    writeFileSync(file, held
      // As run.mts awaits: through .then, not a top-level await (which Node ends with exit 13, not silently).
      ? `const { keepAlive } = await import('${run}');\nkeepAlive(() => ${wait}).then((v) => console.log(v));\n`
      : `${wait}.then((v) => console.log(v));\n`);
    return execFileSync(process.execPath, ['--no-warnings', '--experimental-strip-types', file], { encoding: 'utf8', timeout: 30_000 }).trim();
  };
  assert.equal(child(false), '', 'unheld, Node ends the process before the timer fires');
  assert.equal(child(true), 'settled');
});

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

test("a script falling back to the slot that wrote it runs in this slot's folder (12/19: VAMP 10's replays made their users in slot c)", () => {
  const inSlotC = "const folder = existsSync(cwd + '/stream.json') ? cwd : 'C:/Users/mason/wt/ky/c';\nconst dir = 'C:\\\\Users\\\\mason\\\\wt\\\\ky\\\\c\\\\server';";
  assert.equal(onSlotFolder(inSlotC, 'C:\\Users\\mason\\wt\\ky\\b'), inSlotC.replace('ky/c', 'ky/b').replace('ky\\\\c', 'ky\\\\b'));
  assert.equal(onSlotFolder(inSlotC, 'C:/Users/mason/wt/ky/c'), inSlotC);
  // Another app's slots, and a folder that only starts like a slot's, are left as they are.
  for (const other of ["'C:/Users/mason/wt/cf/c'", "'C:/Users/mason/wt/ky/cache'", "'C:/Users/mason/wt/ky/c.txt'"]) assert.equal(onSlotFolder(other, 'C:/Users/mason/wt/ky/b'), other);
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

test("ng serve's own words say the site doesn't compile", () => {
  assert.equal(doesNotCompile('Application bundle generation failed. [12.3 seconds]\nX [ERROR] TS2531: Object is possibly null'), true);
  assert.equal(doesNotCompile('Application bundle generation complete. [12.3 seconds]'), false);
});

test("a server an earlier session left on the slot's UI port is stopped", async () => {
  const stray = spawn(process.execPath, ['-e', "const s = require('node:http').createServer((q, r) => r.end('old')); s.listen(0, () => console.log(s.address().port));"], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = Number(await new Promise((done) => stray.stdout.once('data', (d) => done(String(d)))));
  const ended = new Promise((done) => stray.once('exit', done));
  assert.notEqual(await uiPortTaken(port), '');
  const said: string[] = [];
  stopListener(port, (l) => said.push(l));
  await ended;
  assert.match(said.join(), new RegExp(`stopped a server left on port ${port}, process ${stray.pid}`));
  assert.equal(await uiPortTaken(port), '');
});

test("a co-dev slot's replay builds with its honuware mounted, like its own build", () => {
  const slot = { app: { name: 'knottyyoga' } as never, volume: 'ky-a-codev', honuware: 'C:/wt/server_components/a' };
  const seen: unknown[][] = [];
  replayBuild((...a: unknown[]) => { seen.push(a); return null; }, slot, 'C:/wt/ky/a');
  assert.deepEqual(seen[0].slice(0, 4), [slot.app, 'C:/wt/ky/a', 'ky-a-codev', 'C:/wt/server_components/a']);
});

test("a replay on a machine at home builds on its own lane's processors, and one elsewhere on the usual ones", async () => {
  const build = async (extra: Record<string, unknown>, env: Record<string, string>): Promise<string[]> => {
    const folder = mkdtempSync(join(tmpdir(), 'replay-lane-'));
    mkdirSync(join(folder, 'ui'));
    const script = join(folder, 'fixed.mjs');
    writeFileSync(script, 'process.exit(0);\n');
    const ran = await withHealth(() => withHealth(async (port) => {
      writeFileSync(join(folder, 'stream.json'), JSON.stringify({
        slot: 'n', repo: 'knottyyoga', linuxVolumes: { 'knottyyoga-pinned': 'ky-n' }, server: { port, database: 'stream_ky_n' }, ...extra,
      }));
      return withFakeDocker(`const { main } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'run.mts'))}); process.exitCode = await main(process.argv.slice(2));`, ['--slot', folder, '--script', script], env);
    }), mailPorts('n').web);
    return ran.commands.find((c) => c.includes('wst-build-ky-n')) ?? [ran.output];
  };
  const home = await build({ heavyJobs: { lanes: 3, cpusEach: 10 } }, { WST_QUEUE_LANE: '2' });
  assert.ok(home.includes('--cpuset-cpus=10-19') && home.includes('JOBS=10'), home.join(' '));
  const usual = await build({}, { WST_QUEUE_LANE: '2' });
  assert.ok(usual.includes(`--cpuset-cpus=0-${usualCpus() - 1}`) && usual.includes(`JOBS=${usualCpus()}`), usual.join(' '));
});

test('a script whose helper reads REPLAY_UI_URL gets the site (12/19: lib.mjs held it, and the replay ended with no result)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-imports-'));
  writeFileSync(join(dir, 'lib.mjs'), "import './more.mjs';\nexport const UI = process.env.REPLAY_UI_URL || 'http://localhost:4240';\n");
  writeFileSync(join(dir, 'more.mjs'), "import './lib.mjs';\n");
  const script = join(dir, 'today.mjs');
  writeFileSync(script, "import { UI, signIn } from './lib.mjs';\nawait signIn(UI);\n");
  assert.equal(usesUi(withLocalImports(script), 4230), true);
  writeFileSync(join(dir, 'api.mjs'), "import { execFileSync } from 'node:child_process';\nawait fetch(`${process.env.REPLAY_SERVER_URL}/api/me`);\n");
  assert.equal(usesUi(withLocalImports(join(dir, 'api.mjs')), 4230), false);
});

test("a replay runs on one site, though the slot's last walkthrough had several", async () => {
  const run = await withHealth(() => withHealth(async (port) => {
    const folder = slotFolder('knottyyoga', port);
    rememberSites(folder, parseSites('platform,acme', 'stream_ky_z'));
    mkdirSync(join(folder, 'ui'));
    const script = join(folder, 'finding.mjs');
    writeFileSync(script, 'process.exit(0);\n');
    return withFakeDocker(`const { main } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'run.mts'))}); process.exitCode = await main(process.argv.slice(2));`, ['--slot', folder, '--script', script]);
  }), mailPorts('z').web);
  assert.match(run.output, /REPLAY not reproduced/);
  const started = run.commands.filter((c) => c.includes('knottyyoga_the_server') && c.includes('-d'));
  assert.equal(started.length, 1);
  assert.ok(!run.commands.flat().some((a) => a.startsWith('HONUWARE_TENANT_MODE') || a === '--create_tenant'), run.output);
});
