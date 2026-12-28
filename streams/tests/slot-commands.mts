// Made-up slots for the tests here, and every docker command each slot-server.mts command runs, as docker is given it.
// tests/fixtures/slot-server-one-site.json holds those of a slot with one site, written by this file on the commit
// before slots could have several (3efce36), for slot-sites.test.mts to compare.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mailPorts } from '../slot-mail.mts';
import { moduleUrl, withFakeDocker, withHealth } from './fake-docker.mts';

// Slot z: its Mailpit's port is the one a test has to answer on.
const STREAMS: Record<string, Record<string, unknown>> = {
  knottyyoga: {
    slot: 'z', repo: 'knottyyoga', priority: 3, repos: {}, linuxVolumes: { 'knottyyoga-pinned': 'knottyyoga-linux-build-pinned-z' },
    server: { port: 18180, database: 'stream_ky_z' }, env: { PORT: '18180', HONUWARE_BIND_ADDRESS: '127.0.0.1', HONUWARE_DB_NAME: 'stream_ky_z' }, ui: { port: 4210 },
  },
  creator_studio: {
    slot: 'z', repo: 'creator_studio', priority: 3, repos: {}, linuxVolumes: { 'creator-server-pinned': 'creator-studio-server-linux-build-pinned-z' },
    server: { port: 18182, database: 'stream_cs_z' }, env: { HONUWARE_DB_NAME: 'stream_cs_z' },
    ui: { port: 0, walkthroughPort: 0 }, // what the kernel writes for a repo with no ng_serve_port
  },
};
export const APPS_WITH_SLOTS = Object.keys(STREAMS);

export function slotFolder(app = 'knottyyoga', port?: number): string {
  const folder = mkdtempSync(join(tmpdir(), 'slot-'));
  const stream = STREAMS[app];
  writeFileSync(join(folder, 'stream.json'), JSON.stringify(port ? { ...stream, server: { ...(stream.server as object), port } } : stream));
  return folder;
}

/**
 * What each command gives docker, run for real through main(), but for `database`: its build waits in the build queue, so
 * that one is makeDatabase, and the build's own command is `build`. The checkout's folder, the port and the machine's
 * processors are taken out, as they aren't what a command is.
 */
export async function commandsOf(tools: string, commands: string[][], app = 'knottyyoga', prepare: (folder: string) => void = () => {}): Promise<Record<string, string[][]>> {
  const script = `
    const [streams, docker, folder, ...command] = process.argv.slice(2);
    const server = await import(streams);
    const slot = ['database', 'build'].includes(command[0]) ? server.readSlot(folder) : undefined;
    if (command[0] === 'database') server.makeDatabase(slot, () => {});
    else if (command[0] === 'build') console.log(JSON.stringify(server.slotBuildCommand ? server.slotBuildCommand(slot).args : (await import(docker)).buildCommand(slot.app, slot.folder, slot.volume, slot.honuware).args));
    else process.exitCode = await server.main([command[0], folder, ...command.slice(1)]);
  `;
  return withHealth(() => withHealth(async (port) => {
    const folder = slotFolder(app, port);
    prepare(folder);
    const plain = (args: string[]): string[] => args.map((a) => a
      .replace(/^.*(\/dev\/linux:\/tools:ro|\/queue\/linux:\/queue:ro|\/server:\/src)$/, '<folder>$1')
      .replace(/^JOBS=\d+$/, 'JOBS=<cpus>').replace(/^--cpuset-cpus=0-\d+$/, '--cpuset-cpus=<cpus>').replaceAll(String(port), '<port>'));
    const all = await Promise.all(commands.map(async (command) => {
      const run = await withFakeDocker(script, [moduleUrl(tools, 'streams', 'slot-server.mts'), moduleUrl(tools, 'dev', 'docker.mts'), folder, ...command], { HONUWARE_TEST_CLOCK: '2027-03-14T01:59:00-08:00' });
      if (run.code !== 0) throw new Error(`${command.join(' ')} ended ${run.code}: ${run.output}`);
      return [command[0], (command[0] === 'build' ? [JSON.parse(run.output) as string[]] : run.commands).map(plain)] as const;
    }));
    return Object.fromEntries(all);
  }), mailPorts('z').web);
}

export function everyCommand(app: string): string[][] {
  return [['build'], ['database'], ['start'], ...(app === 'creator_studio' ? [] : [['scheduler']]), ['stop'], ['helper', '--command=list_users'], ['logs']];
}
