// Made-up slots for the tests here, and every docker command of a slot with one site, for slot-sites.test.mts to compare
// with tests/fixtures/slot-server-one-site.json. The commit before slots could have several sites (3efce36) wrote that
// file, so it says what the commands were then.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Slot } from '../slot-server.mts';

export const ONE_SITE_CLOCK = { HONUWARE_TEST_CLOCK: '2027-03-14T01:59:00-08:00' };

export const ONE_SITE_STREAMS: Record<string, Record<string, unknown>> = {
  knottyyoga: {
    slot: 'a', repo: 'knottyyoga', priority: 3, repos: {}, linuxVolumes: { 'knottyyoga-pinned': 'knottyyoga-linux-build-pinned-a' },
    server: { port: 18180, database: 'stream_ky_a' }, env: { PORT: '18180', HONUWARE_BIND_ADDRESS: '127.0.0.1', HONUWARE_DB_NAME: 'stream_ky_a' }, ui: { port: 4210 },
  },
  creator_studio: {
    slot: 'a', repo: 'creator_studio', priority: 3, repos: {}, linuxVolumes: { 'creator-server-pinned': 'creator-studio-server-linux-build-pinned-a' },
    server: { port: 18182, database: 'stream_cs_a' }, env: { HONUWARE_DB_NAME: 'stream_cs_a' },
  },
};

export function oneSiteFolder(app = 'knottyyoga'): string {
  const folder = mkdtempSync(join(tmpdir(), 'slot-'));
  writeFileSync(join(folder, 'stream.json'), JSON.stringify(ONE_SITE_STREAMS[app]));
  return folder;
}

type SlotServer = Pick<typeof import('../slot-server.mts'), 'databaseCommands' | 'serverArguments' | 'schedulerArguments' | 'helperArguments'>;
type Build = typeof import('../../dev/docker.mts').buildCommand;

/** The checkout's own folder and the machine's processors are taken out: they aren't what a command is. */
export function oneSiteCommands(server: SlotServer, build: Build, slot: Slot): Record<string, string[] | string[][]> {
  const plain = (args: string[]): string[] => args.map((a) => a.replace(/^.*(\/dev\/linux:\/tools:ro|\/queue\/linux:\/queue:ro|\/server:\/src)$/, '<folder>$1').replace(/^JOBS=\d+$/, 'JOBS=<cpus>').replace(/^--cpuset-cpus=0-\d+$/, '--cpuset-cpus=<cpus>'));
  return {
    build: plain(build(slot.app, slot.folder, slot.volume, slot.honuware).args),
    database: server.databaseCommands(slot, ONE_SITE_CLOCK).map(plain),
    start: plain(server.serverArguments(slot, ONE_SITE_CLOCK)),
    ...(slot.app.scheduler ? { scheduler: plain(server.schedulerArguments(slot, ONE_SITE_CLOCK)) } : {}),
    helper: plain(server.helperArguments(slot, ['--command=list_users'], ONE_SITE_CLOCK)),
  };
}
