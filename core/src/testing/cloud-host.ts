// A cloud slot host for the tests (the cloud design §7): a second scratch folder, outside the world's,
// that plays the host's disk, and a host note in the world's vault naming it, with the properties
// `wst cloudProvision` writes. WST_SSH and WST_AWS point at the stand-ins (fake-host-ssh.ts,
// fake-host-aws.ts), so every ssh to the host runs here in that folder, with the path map pointing
// there. Nothing touches AWS, ssh or the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getHost } from '../hosts.ts';
import type { Host } from '../hosts.ts';
import type { World } from './world.ts';

export interface Cloud {
  /** The host's folder (its `root`), with `/` separators. */
  root: string;
  name: string;
  note: string;
  host: () => Host;
  /** The host stops answering (a spot interruption, or stopped when idle); a command running there is cut off. */
  down: () => void;
  up: () => void;
  /** Where the AWS stand-in records its calls. */
  awsLog: string;
}

/**
 * The host runs its gates' sh blocks in bash. On Windows, where the host is played here, that's Git's bash
 * (WST_BASH for limited.ts, and first on the PATH): System32's is WSL's, which may have no distribution.
 */
export function useGitBash(): void {
  if (process.platform !== 'win32') return;
  const exec = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  const bin = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
  if (!fs.existsSync(path.join(bin, 'bash.exe'))) return;
  process.env.WST_BASH = path.join(bin, 'bash.exe');
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  if (!String(process.env[key]).startsWith(bin)) process.env[key] = `${bin}${path.delimiter}${process.env[key]}`;
}

export const FAKE_SSH = path.join(import.meta.dirname, 'fake-host-ssh.ts');
export const FAKE_AWS = path.join(import.meta.dirname, 'fake-host-aws.ts');

type HostProps = Record<string, string | number | boolean>;

/**
 * A machine at home, `build-1`, slot `n`, filled first, as `wst hostAdd` and `wst hostSetup` leave its note. The AWS
 * stand-in is on too, so a test can see that nothing called it (`awsLog` isn't there).
 */
export function makeHome(world: World, o: { name?: string; letter?: string; props?: HostProps } = {}): Cloud {
  return makeCloud(world, { name: o.name ?? 'build-1', letter: o.letter ?? 'n', props: o.props, home: true });
}

/** Makes a host `cloud-1` (or `name`) for the world's repo `app`, slot `f`, set up, with the stand-ins switched on. */
export function makeCloud(world: World, o: { name?: string; repo?: string; letter?: string; props?: HostProps; home?: boolean } = {}): Cloud {
  const name = o.name ?? 'cloud-1';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-cloud-')).replace(/\\/g, '/');
  for (const d of ['Obsidian', 'wst-state', 'wt', 'repos']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const slots = `${o.repo ?? 'app'}=${o.letter ?? 'f'}`;
  const props: HostProps = o.home ? {
    fileClass: 'Host', kind: 'home', ssh: `wst-${name}`, address: '192.168.1.50', root, slots, use: 'first', cpus: 32, memory_gb: 62, set_up: '2026-12-31 09:00', ...o.props,
  } : {
    fileClass: 'Host', ssh: `wst-${name}`, instance: `i-${name.replace(/\W/g, '')}0000`, region: 'us-west-2', root,
    slots, market: 'spot', price_per_hour: 0.4, disk_per_month: 12, cap_usd: 200,
    cap_until: '2027-01-03', use: 'when-local-full', auto_start: true, idle_stop_minutes: 30, set_up: '2026-12-21 09:00',
    ...o.props,
  };
  const note = path.join(world.vault, 'Hosts', `${name}.md`);
  fs.mkdirSync(path.dirname(note), { recursive: true });
  const line = (k: string, v: string | number | boolean): string => (v === '' ? `${k}:` : `${k}: ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`);
  fs.writeFileSync(note, ['---', ...Object.entries(props).map(([k, v]) => line(k, v)), '---', `# ${name}`, ''].join('\n'));
  const awsLog = path.join(world.root, `${name}-aws.jsonl`);
  const env = { WST_SSH: FAKE_SSH, WST_AWS: FAKE_AWS, WST_FAKE_AWS_LOG: awsLog };
  Object.assign(process.env, env);
  Object.assign(world.env, env);
  return {
    root, name, note, awsLog,
    host: () => getHost(name),
    down: () => fs.writeFileSync(`${root}.down`, 'down\n'),
    up: () => fs.rmSync(`${root}.down`, { force: true }),
  };
}
