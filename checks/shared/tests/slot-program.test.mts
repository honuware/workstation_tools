// node --no-warnings --experimental-strip-types --test checks/shared/tests/slot-program.test.mts
import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { moduleUrl, withFakeDocker, withHealth } from '../../../streams/tests/fake-docker.mts';
import { slotFolder } from '../../../streams/tests/slot-commands.mts';
import { SITE_CHECKS, nightSlot } from '../slot.mts';
import { SITES_FILE, parseSites, rememberSites } from '../../../streams/slot-sites.mts';

test("a night check's programs run on one site, though the slot's last walkthrough had several", async () => {
  // The night's slots end at j, so its reader is given the slot itself, not slot z's folder to read.
  const script = `
    const { sharedTarget, slotProgram } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot.mts'))});
    const slot = { folder: process.argv[2], slot: 'z', database: 'stream_ky_z', port: 18180, baseUrl: '', uiPort: 0, env: {} };
    for (const which of ['databaseHelper', 'testHelper', 'server']) await slotProgram(slot, which, sharedTarget(), { name: 'night-' + which });
  `;
  const programs = async (sites: string): Promise<string[][]> => {
    const folder = slotFolder();
    if (sites) rememberSites(folder, parseSites(sites, 'stream_ky_z'));
    const run = await withFakeDocker(script, [folder]);
    assert.equal(run.code, 0, run.output);
    return run.commands;
  };
  const one = await programs('');
  assert.equal(one.length, 3);
  assert.ok(one.every((c) => c.includes('HONUWARE_DB_NAME=stream_ky_z')));
  assert.deepEqual(await programs('platform,acme'), one);
});

test("a night check that runs a site uses none of the slot's own: not its server, its port or its database", async () => {
  // Slot b's item was walking its site through while the night's checks ran (12/28): one dropped its database, another failed on its server.
  const script = `
    const { SITE_CHECKS, nightSlot, readSlot, slotProgram, startFreshSlot, stopSlot, sharedTarget } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot.mts'))});
    const own = readSlot(process.argv[2]);
    for (const check of SITE_CHECKS) {
      const slot = nightSlot(own, check);
      await slotProgram(slot, 'testHelper', sharedTarget(), { name: 'night-helper-' + slot.slot });
    }
    // The health answers on one port only, so that check's port is made the slot's plus what it adds.
    const slot = nightSlot({ ...own, port: own.port - 50 - SITE_CHECKS.indexOf('monkey-crawl') }, 'monkey-crawl');
    await startFreshSlot(slot);
    await stopSlot(slot);
  `;
  await withHealth(async (port) => {
    const folder = slotFolder('knottyyoga', port);
    const stream = join(folder, 'stream.json');
    writeFileSync(stream, readFileSync(stream, 'utf8').replaceAll('"z"', '"j"').replaceAll('stream_ky_z', 'stream_ky_j'));
    const run = await withFakeDocker(script, [folder]);
    assert.equal(run.code, 0, run.output);
    const words = run.commands.flat();
    assert.deepEqual(words.filter((w) => w === 'wst-server-ky-j' || /\bstream_ky_j\b/.test(w)), []);
    assert.ok(words.includes('wst-server-ky-j-monkey-crawl'));
    assert.ok(words.includes('DROP DATABASE IF EXISTS stream_ky_night_monkey_crawl_j WITH (FORCE)'));
    assert.ok(words.includes(`127.0.0.1:${port}:${port}`));
    const databases = words.filter((w) => w.startsWith('HONUWARE_DB_NAME='));
    assert.equal(new Set(databases).size, SITE_CHECKS.length, 'each check has its own');
    const slots = SITE_CHECKS.map((check) => nightSlot({ folder, slot: 'j', database: 'stream_ky_j', port, baseUrl: '', uiPort: 0, env: {} }, check));
    assert.equal(new Set(slots.map((s) => s.port)).size, SITE_CHECKS.length);
    assert.ok(slots.every((s) => s.port !== port));
  });
});

test("a night check brings its site up and stops it, though the slot's sites file can't be read", async () => {
  const script = `
    const { readSlot, startFreshSlot, stopSlot } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot.mts'))});
    const slot = readSlot(process.argv[2]);
    await startFreshSlot(slot);
    await stopSlot(slot);
  `;
  await withHealth(async (port) => {
    const commands = async (sites?: string): Promise<string[][]> => {
      const folder = slotFolder('knottyyoga', port);
      // The night's slots end at j, so slot z's folder is made slot j's.
      const stream = join(folder, 'stream.json');
      writeFileSync(stream, readFileSync(stream, 'utf8').replaceAll('"z"', '"j"').replaceAll('stream_ky_z', 'stream_ky_j'));
      if (sites !== undefined) writeFileSync(join(folder, SITES_FILE), sites);
      const run = await withFakeDocker(script, [folder]);
      assert.equal(run.code, 0, run.output);
      return run.commands;
    };
    const usual = await commands();
    const remove = ['rm', '-f', 'wst-server-ky-j'];
    assert.deepEqual([usual[0], usual.at(-1)], [remove, remove]);
    assert.ok(usual.some((c) => c[0] === 'run' && c.includes('wst-server-ky-j')), 'the server starts under the name that is removed');
    for (const cutOff of ['', '{"sites":[{"key":"acme"']) assert.deepEqual(await commands(cutOff), usual);
  });
});
