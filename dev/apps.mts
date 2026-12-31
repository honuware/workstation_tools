// The two apps (and honuware) as the Linux containers see them: where each checkout is, its build
// image, its programs, its usual server port, and the Docker volume each kind of build uses.
// Shared by `wst dev` (plan 6e.4), the slots' servers (6e.3, streams\slot-server.mts) and the
// nightly Windows run (6e.2), so a name is written once.
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOwner, testDatabase } from '../core/src/owner.ts';

export const TOOLS = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The Postgres that is always running (owner.config's `test_database`), as a program on its Docker network finds it. */
export function sharedDatabase(): { host: string; port: string; network: string } {
  const { host, network } = testDatabase();
  return { host, port: '5432', network };
}
export const CONAN_VOLUME = 'honuware-conan2';
/** What any slot on this machine has compiled (queue/linux/compile_cache.sh). */
export const CACHE_VOLUME = 'wst-ccache';
/** At most owner.config's `machine.cpus_per_build`, and never more than the machine has: cloud-1 has 8, and docker refuses --cpuset-cpus=0-11 there (12/23, a replay's build). */
export const cpusFor = (has: number, most = loadOwner().machine.cpus_per_build): number => Math.max(1, Math.min(most, has));
export const usualCpus = (): number => cpusFor(availableParallelism());

/** What a build machine at home has room for (core/src/hosts.ts machineLimits), in its slots' stream.json there (sync.ts): heavy jobs at once, and the processors of each. */
export interface HeavyJobs { lanes: number; cpusEach: number }
/** A build's processors: how many (its -j), and which (docker's --cpuset-cpus). */
export interface Cpus { count: number; set: string }
/** A build's own processors on such a machine, by the queue's lane it runs in, as its gates' (core/src/gatedefs.ts laneCpus); elsewhere the usual ones, from 0. */
export function buildCpus(jobs?: HeavyJobs, lane = 1): Cpus {
  if (!jobs) return { count: usualCpus(), set: `0-${usualCpus() - 1}` };
  return { count: jobs.cpusEach, set: `${(lane - 1) * jobs.cpusEach}-${lane * jobs.cpusEach - 1}` };
}

export interface App {
  name: string;
  short: string; // the repo note's short_name
  serverFolder: string; // the CMake source root under server\
  image: string;
  buildFunction: string; // from server/docker/build_common.sh
  tests: string;
  databaseHelper: string;
  testHelper: string;
  server: string;
  scheduler: string; // '' when it has none
  /** Sets up new sites (multi-tenant plan, Phase 13). Not one of `programs`: a checkout from before it has no such target. */
  worker?: string;
  /** What its build volumes' keys in stream.json start with, when that isn't its name. */
  volumeKey?: string;
  /** The database helper's runs after `--install_schema` on a slot's blank database: made-up accounts to walk through with. */
  slotSteps?: string[][];
  port: number; // your own checkout's server port (D1)
  database: string; // the database the server and its helper use, App::kDatabaseName
  /** `wst dev <app> db`: the database helper's runs, in order. */
  dbSteps: string[][];
  /**
   * Test keys the app's own code puts in a new database only in a debug build. The containers' builds are release
   * ones, so `wst dev <app> db` sets them itself: `file` (under serverFolder) holds them, and each secret's pattern
   * finds its value there.
   */
  testKeys?: { file: string; secrets: Record<string, string> };
}

/** Written in packs\honuware\apps.json, in the order of these fields. creator_studio's image is the one its server gate uses on a cloud host: a host without a CommunityFinder slot has no communityfinder_build (12/23, W6's replays). */
const TABLE = JSON.parse(readFileSync(join(TOOLS, 'packs', 'honuware', 'apps.json'), 'utf8')) as { library: { name: string; repo: string; image: string; volume: string }; apps: Record<string, Omit<App, 'name'>> };
export const APPS: Record<string, App> = Object.fromEntries(Object.entries(TABLE.apps).map(([name, app]) => [name, { name, ...app }]));
export const HONUWARE = TABLE.library;

export function appByName(name: string): App {
  const app = APPS[name];
  if (!app) throw new Error(`No app called '${name}': ${Object.keys(APPS).join(', ')}.`);
  return app;
}

export function appByRepo(repo: string): App | undefined {
  return APPS[repo];
}

/** Every program a build makes: the tests first, as the gates do. */
export function programs(app: App): string[] {
  return [app.tests, app.databaseHelper, app.scheduler, app.testHelper, app.server].filter(Boolean);
}

/** `wst dev`'s own build volume: `<app>-linux-build-dev`, and a separate one for your server_components checkout, so that setting never sticks. */
export function devVolume(app: App, localHonuware: boolean): string {
  return `${app.name}-linux-build-dev${localHonuware ? '-local' : ''}`;
}

/** Windows path to Docker's form: slashes, no trailing slash. */
export function dockerPath(path: string): string {
  return path.replace(/[\\/]+$/, '').replace(/\\/g, '/');
}

export function toolsMount(): string {
  return `${dockerPath(join(TOOLS, 'dev', 'linux'))}:/tools:ro`;
}

/** The gates' own shell files: compile_cache.sh. */
export function cacheMount(): string {
  return `${dockerPath(join(TOOLS, 'queue', 'linux'))}:/queue:ro`;
}

/** The names of the containers that run for as long as you want them (servers, Mailpit): the build queue doesn't wait for them. */
export function serverContainer(name: string): string {
  return `wst-server-${name}`;
}
export function schedulerContainer(name: string): string {
  return `wst-scheduler-${name}`;
}
export function workerContainer(name: string): string {
  return `wst-worker-${name}`;
}
