// A cloud slot host for the tests (the cloud design §7): a second scratch folder, outside the world's,
// that plays the host's disk, and a host note in the world's vault naming it. WST_SSH and WST_AWS point
// at the stand-ins (fake-ssh.ts, fake-aws.ts), so every ssh to the host runs here in that folder, with
// the path map pointing there. Nothing touches AWS, ssh or the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

export const FAKE_SSH = path.join(import.meta.dirname, 'fake-ssh.ts');
export const FAKE_AWS = path.join(import.meta.dirname, 'fake-aws.ts');

/** Makes a host `cloud-1` (or `name`) for the world's repo `app`, slot `k`, with the stand-ins switched on. */
export function makeCloud(world: World, o: { name?: string; repo?: string; letter?: string; props?: Record<string, string | number | boolean> } = {}): Cloud {
  const name = o.name ?? 'cloud-1';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-cloud-')).replace(/\\/g, '/');
  for (const d of ['Obsidian', 'wst-state', 'wt']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const props: Record<string, string | number | boolean> = {
    fileClass: 'Host', ssh: `wst-${name}`, instance: `i-${name.replace(/\W/g, '')}0000`, region: 'us-west-2', aws_profile: 'wst-cloud', root,
    slots: `${o.repo ?? 'app'}=${o.letter ?? 'k'}`, price_per_hour: 0.4, disk_per_month: 12, disk_since: '', cap_usd: 200, cap_from: '2026-12-21',
    cap_until: '2027-01-03', use: 'when-local-full', auto_start: true, idle_stop_minutes: 30, boot_hours: 0, hours_at: '', spent_usd: 0,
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
