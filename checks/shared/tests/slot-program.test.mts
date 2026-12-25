// node --no-warnings --experimental-strip-types --test checks/shared/tests/slot-program.test.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moduleUrl, withFakeDocker } from '../../../streams/tests/fake-docker.mts';
import { slotFolder } from '../../../streams/tests/slot-commands.mts';
import { parseSites, rememberSites } from '../../../streams/slot-sites.mts';

test("a night check's programs run on one site, though the slot's last walkthrough had several", async () => {
  // The night's slots end at j, so its reader is given the slot itself, not slot z's folder to read.
  const script = `
    const { SHARED_DATABASE, slotProgram } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot.mts'))});
    const slot = { folder: process.argv[2], slot: 'z', database: 'stream_ky_z', port: 18180, baseUrl: '', uiPort: 0, env: {} };
    for (const which of ['databaseHelper', 'testHelper', 'server']) await slotProgram(slot, which, SHARED_DATABASE, { name: 'night-' + which });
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
