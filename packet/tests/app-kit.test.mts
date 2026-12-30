// node --no-warnings --experimental-strip-types --test packet/tests/app-kit.test.mts
// The desktop app's walkthrough kit, against fake-app.mjs, and how a slot's app is built and started.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameList, startAppWalkthrough, talkTo } from '../app-kit.mjs';
import { findFfmpeg, makeRecording } from '../record.mjs';
import { buildArguments, driveArguments, picturesArguments, readAppSlot } from '../../streams/slot-app.mts';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fake-app.mjs');
const fake = () => spawn(process.execPath, [FAKE], { stdio: ['pipe', 'pipe', 'pipe'] });
const noon = (() => { const from = Date.now(); return () => new Date(2026, 11, 8, 12, 0).getTime() + Date.now() - from; })();
const folder = () => mkdtempSync(join(tmpdir(), 'app-kit-'));

async function walkIt(out: string, more: Record<string, unknown> = {}) {
  const walk = await startAppWalkthrough({ out, launch: async () => fake(), clock: noon, pauseMs: 50, settleMs: 20, ...more });
  const app = await walk.newWindow('you');
  walk.part(app, 'A', 'Renaming');
  await walk.step(app, 'A1', 'Type **Evening class** and click **Rename**.');
  await app.type('Title', 'Evening class');
  await app.click('Rename');
  await app.waitFor('Renamed to Evening class', 5);
  walk.expect('It says "Renamed to Evening class"', await app.sees('Renamed to Evening class'));
  walk.expect('The title is Evening class', (await app.control('Title'))?.text === 'Evening class');
  await walk.shot(app, 'renamed');
  return { walk, app };
}

test('each frame of the video is shown until the next one, and the last to the end', () => {
  const list = frameList([{ file: 'C:\\a\\1.png', at: 0 }, { file: 'C:\\a\\2.png', at: 1.5 }], 4);
  assert.equal(list, "file 'C:/a/1.png'\nduration 1.500\nfile 'C:/a/2.png'\nduration 2.500\nfile 'C:/a/2.png'\n");
});

test('a walkthrough of the app leaves what one of a page does: the steps, a screenshot each, and a recording', { skip: !findFfmpeg() && 'no ffmpeg on this machine' }, async () => {
  const out = folder();
  try {
    const { walk } = await walkIt(out);
    assert.equal(await walk.finish(), 0);
    const run = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
    assert.deepEqual([run.expectCount, run.failed, run.rehearsal], [2, 0, undefined]);
    assert.deepEqual(run.steps[0].shots, ['01-a1-renamed.png']);
    assert.ok(existsSync(join(out, '01-a1-renamed.png')));
    assert.equal(run.windows.you, 'raw/window-1.mp4');
    assert.ok(run.activity.you.length > 3 && run.clicks.length === 2);
    const made = makeRecording(out);
    assert.ok(made.seconds >= 1);
    for (const f of ['walkthrough.mp4', 'contact-sheet.jpg']) assert.ok(existsSync(join(out, f)), f);
    assert.ok(!existsSync(join(out, 'raw')));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("an Expect that doesn't hold fails the run, and a rehearsal says it's one and draws no video", async () => {
  const out = folder();
  try {
    const { walk } = await walkIt(out, { rehearsal: true, ffmpeg: 'not needed' });
    walk.expect('It says "Deleted"', false);
    assert.equal(await walk.finish(), 1);
    const run = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
    assert.deepEqual([run.rehearsal, run.failed, run.windows.you], [true, 1, null]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('a control that is not there, an app that stops and one that says nothing each say so', async () => {
  let child = fake();
  let send = talkTo(child, { seconds: 1 });
  await assert.rejects(send({ do: 'click', name: 'Renam' }), /click "Renam": Nothing is called "Renam"\. There is: Rename, Title/);
  await assert.rejects(send({ do: 'click', name: 'Silence' }), /click "Silence": the app didn't answer in 1 seconds/);
  await assert.rejects(send({ do: 'click', name: 'Crash' }), /The app stopped \(exit 7\)\. It said: it fell over/);
  await assert.rejects(send({ do: 'look' }), /The app stopped/);
  child = fake();
  send = talkTo(child);
  assert.equal((await send({ do: 'look' })).ok, true);
  child.kill();
});

test("waiting for words that never come says what the window shows instead", async () => {
  const out = folder();
  try {
    const walk = await startAppWalkthrough({ out, launch: async () => fake(), clock: noon, rehearsal: true, ffmpeg: 'not needed' });
    const app = await walk.newWindow('you');
    await assert.rejects(app.waitFor('Deleted', 0.3), /"Deleted" never came, after 0\.3 seconds\. The window says: Sessions Morning class/);
    walk.part(app, 'A', '');
    await walk.step(app, 'A1', 'Nothing.');
    await walk.finish();
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a slot's app is built and run from its own volume, always on the demo and with no network", () => {
  const dir = folder();
  try {
    mkdirSync(dir, { recursive: true });
    const write = (more: object) => writeFileSync(join(dir, 'stream.json'), JSON.stringify({ slot: 'b', repo: 'creator_studio', linuxVolumes: { creator_app: 'creator-studio-app-linux-build-b' }, ...more }));
    write({});
    const slot = readAppSlot(dir);
    for (const args of [buildArguments(slot), picturesArguments(slot, join(dir, 'pictures')), driveArguments(slot, 'You two')]) {
      assert.equal(args[args.indexOf('--network') + 1], 'none');
      assert.ok(args.includes('creator-studio-app-linux-build-b:/build'));
    }
    for (const args of [picturesArguments(slot, dir), driveArguments(slot)]) assert.ok(args.includes('--demo'));
    const drive = driveArguments(slot, 'You two');
    assert.ok(drive.includes('-i') && drive.at(-1) === '--drive' && drive.includes('wst-app-drive-you-two-cs-b'));
    assert.ok(buildArguments(slot).some((a) => a.endsWith(':/src:ro')));
    write({ repo: 'knottyyoga' });
    assert.throws(() => readAppSlot(dir), /'knottyyoga' has no desktop app/);
    write({ linuxVolumes: {} });
    assert.throws(() => readAppSlot(dir), /no linuxVolumes\.creator_app/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The PATH with Git's own bash first: on Windows, plain `bash` can be WSL's stub, which runs nothing. */
function pathWithBash(): string {
  const git = process.platform === 'win32' ? spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).stdout.trim() : '';
  return git ? `${resolve(git, '..', '..', '..', 'usr', 'bin')}${delimiter}${process.env.PATH}` : process.env.PATH ?? '';
}

/** Runs what a container would (`bash -c <script> ...`), with a folder of this machine as its /build, and `cmake` doing nothing. */
function inVolume(volume: string, args: string[]) {
  const [script, ...rest] = args.slice(args.indexOf('-c') + 1);
  return spawnSync('bash', ['-c', `cmake() { :; }; ${script.replaceAll('/build', volume.replaceAll('\\', '/'))}`, ...rest], { encoding: 'utf8', env: { ...process.env, PATH: pathWithBash() }, windowsHide: true });
}

test('the app that starts is the one the build made, whatever else in the volume has its name', () => {
  const dir = folder();
  try {
    writeFileSync(join(dir, 'stream.json'), JSON.stringify({ slot: 'b', repo: 'creator_studio', linuxVolumes: { creator_app: 'v' } }));
    const slot = readAppSlot(dir);
    const volume = join(dir, 'volume');
    const program = (at: string) => {
      mkdirSync(join(volume, at), { recursive: true });
      writeFileSync(join(volume, at, 'creator_app'), `#!/bin/sh\necho "${at}: $*"\n`, { mode: 0o755 });
    };
    // Only others of its name: none of them is started, and a build that made only those has failed.
    for (const at of ['a_first/bin', 'plain/bin', 'zz']) program(at);
    for (const args of [driveArguments(slot), picturesArguments(slot, dir)]) {
      const none = inVolume(volume, args);
      assert.deepEqual([none.status, none.stdout], [3, '']);
      assert.match(none.stderr, /The app isn't built \(no .*\/bin\/creator_app\): run slot-app\.mts build first/);
    }
    const missing = inVolume(volume, buildArguments(slot));
    assert.equal(missing.status, 3);
    assert.match(missing.stderr, /The build made no .*\/bin\/creator_app: 'built' in streams\/slot-app\.mts/);
    // With the build's own there too, it's the one, and it gets the arguments.
    program('bin');
    assert.equal(inVolume(volume, driveArguments(slot)).stdout, 'bin: --demo --drive\n');
    assert.equal(inVolume(volume, picturesArguments(slot, dir)).stdout, 'bin: --demo --screenshots /out\n');
    assert.equal(inVolume(volume, buildArguments(slot)).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
