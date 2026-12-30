// A slot's desktop app (creator_studio's creator app), built and run in its Linux build image from the
// slot's own build volume, as its gate does: no screen, no network, and only ever on made-up data (--demo).
//
//   node --no-warnings --experimental-strip-types slot-app.mts build <slot folder>
//   node --no-warnings --experimental-strip-types slot-app.mts pictures <slot folder> <folder for the pictures>
//
// `build` makes the program from what's in the folder now, holding the build queue. `pictures` writes a PNG
// of every page. The walkthrough kit (packet\app-kit.mjs) starts the app itself, with driveArguments().
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCpus, dockerPath } from '../dev/apps.mts';
import type { HeavyJobs } from '../dev/apps.mts';
import { requirePack } from '../core/src/packs.ts';
import { enterQueue } from '../dev/queue.mts';
import { readStreamFile } from './slot-mail.mts';

export interface DesktopApp { repo: string; short: string; image: string; source: string; volume: string; program: string; built: string }

/** By repo: the build image, the source folder in the repo, the build volume's key in stream.json, the program, and the file the build makes it as, in the volume. */
export const DESKTOP_APPS: Record<string, DesktopApp> = {
  creator_studio: { repo: 'creator_studio', short: 'cs', image: 'creator_studio_app_build:latest', source: 'creator_app', volume: 'creator_app', program: 'creator_app', built: 'bin/creator_app' },
};

export interface AppSlot { app: DesktopApp; folder: string; slot: string; volume: string; priority: number; heavyJobs?: HeavyJobs }

export function readAppSlot(folder: string): AppSlot {
  const stream = readStreamFile(folder) as ReturnType<typeof readStreamFile> & { linuxVolumes?: Record<string, string>; priority?: number };
  const app = DESKTOP_APPS[stream.repo ?? ''];
  if (!app) throw new Error(`${folder}: stream.json's repo '${stream.repo}' has no desktop app.`);
  const volume = stream.linuxVolumes?.[app.volume];
  if (!volume) throw new Error(`${folder}: stream.json has no linuxVolumes.${app.volume}.`);
  return { app, folder, slot: stream.slot, volume, priority: [1, 2, 3, 4, 5].includes(stream.priority ?? 0) ? stream.priority! : 3, heavyJobs: stream.heavyJobs };
}

const name = (s: AppSlot, what: string): string => `wst-app-${what}-${s.app.short}-${s.slot}`;

/** Every run is without a network: the app can't reach OBS, YouTube or a real site, whatever it tries. */
const base = (s: AppSlot, what: string): string[] => ['run', '--rm', '--name', name(s, what), '--network', 'none'];

/**
 * The program `build` makes, by its own path and never by its name: the volume can hold others called the same (the
 * gate builds the app a second time without its preview, in /build/plain). "$@" is what the caller passes on.
 */
const START = (s: AppSlot): string => `app=/build/${s.app.built}; [ -f "$app" ] && [ -x "$app" ] || { echo "The app isn't built (no $app): run slot-app.mts build first." >&2; exit 3; }; exec "$app" "$@"`;

/** After a build: the program is where START looks, or the build fails and says which setting to change. */
const CHECK = (s: AppSlot): string => `[ -f /build/${s.app.built} ] && [ -x /build/${s.app.built} ] || { echo "The build made no /build/${s.app.built}: 'built' in streams/slot-app.mts says where the program is." >&2; exit 3; }`;

export function buildArguments(s: AppSlot, lane = 1): string[] {
  const cpus = buildCpus(s.heavyJobs, lane);
  return [...base(s, 'build'), `--cpuset-cpus=${cpus.set}`, '-v', `${dockerPath(s.folder)}:/src:ro`, '-v', `${s.volume}:/build`, s.app.image, 'bash', '-c',
    `set -e; cmake -S /src/${s.app.source} -B /build -G Ninja -DCMAKE_BUILD_TYPE=Debug; cmake --build /build -j ${cpus.count} --target ${s.app.program}; ${CHECK(s)}`];
}

export function picturesArguments(s: AppSlot, out: string): string[] {
  return [...base(s, 'pictures'), '-v', `${s.volume}:/build`, '-v', `${dockerPath(out)}:/out`, s.app.image, 'bash', '-c', START(s), 'app', '--demo', '--screenshots', '/out'];
}

/** The app for a walkthrough: it reads a command a line on its input, and answers each on its output (the plan's W19). */
export function driveArguments(s: AppSlot, window = 'you'): string[] {
  return [...base(s, `drive-${window.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`), '-i', '-v', `${s.volume}:/build`, s.app.image, 'bash', '-c', START(s), 'app', '--demo', '--drive'];
}

function docker(args: string[]): void {
  const r = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed (exit ${r.status}): ${`${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split(/\r?\n/).slice(-25).join('\n')}`);
}

export async function buildApp(s: AppSlot, log: (line: string) => void = console.log): Promise<void> {
  const hold = await enterQueue(`${s.app.short}-build`, s.priority, log, s.heavyJobs?.lanes);
  try {
    docker(buildArguments(s, hold.lane));
    log(`${s.app.program} is built from ${s.folder}.`);
  } finally {
    await hold.release();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [command, folder, out] = process.argv.slice(2);
  try {
    requirePack('honuware', 'streams\\slot-app.mts');
    if (command === 'build' && folder) await buildApp(readAppSlot(folder));
    else if (command === 'pictures' && folder && out) {
      mkdirSync(out, { recursive: true });
      docker(picturesArguments(readAppSlot(folder), out));
      console.log(`Every page's picture is in ${out}.`);
    } else {
      console.error('Usage: slot-app.mts build <slot folder> | pictures <slot folder> <folder for the pictures>');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
