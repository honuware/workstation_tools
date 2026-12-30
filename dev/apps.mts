// The two apps (and honuware) as the Linux containers see them: where each checkout is, its build
// image, its programs, its usual server port, and the Docker volume each kind of build uses.
// Shared by `wst dev` (plan 6e.4), the slots' servers (6e.3, streams\slot-server.mts) and the
// nightly Windows run (6e.2), so a name is written once.
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOLS = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPOS_ROOT = 'C:\\Users\\mason\\source\\repos';
export const WORKTREE_ROOT = 'C:\\Users\\mason\\wt';
export const NETWORK = 'knotty-net';
/** The Postgres container's name on the network (honuware's own default host on Linux). */
export const DB_HOST = 'postgresql';
export const DB_PORT = '5432';
export const CONAN_VOLUME = 'honuware-conan2';
/** What any slot on this machine has compiled (queue/linux/compile_cache.sh). */
export const CACHE_VOLUME = 'wst-ccache';
/** At most 12, and never more than the machine has: cloud-1 has 8, and docker refuses --cpuset-cpus=0-11 there (12/23, a replay's build). */
export const cpusFor = (has: number): number => Math.max(1, Math.min(12, has));
export const CPUS = cpusFor(availableParallelism());

/** What a build machine at home has room for (core/src/hosts.ts machineLimits), in its slots' stream.json there (sync.ts): heavy jobs at once, and the processors of each. */
export interface HeavyJobs { lanes: number; cpusEach: number }
/** A build's processors: how many (its -j), and which (docker's --cpuset-cpus). */
export interface Cpus { count: number; set: string }
/** A build's own processors on such a machine, by the queue's lane it runs in, as its gates' (core/src/gatedefs.ts laneCpus); elsewhere the usual ones, from 0. */
export function buildCpus(jobs?: HeavyJobs, lane = 1): Cpus {
  if (!jobs) return { count: CPUS, set: `0-${CPUS - 1}` };
  return { count: jobs.cpusEach, set: `${(lane - 1) * jobs.cpusEach}-${lane * jobs.cpusEach - 1}` };
}

export type AppName = 'knottyyoga' | 'communityfinder' | 'creator_studio';

export interface App {
  name: AppName;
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
}

export const APPS: Record<AppName, App> = {
  knottyyoga: {
    name: 'knottyyoga', short: 'ky', serverFolder: 'knottyyoga_server', image: 'knottyyoga_build:latest',
    buildFunction: 'knotty_yoga_build', tests: 'knottyyoga_tests', databaseHelper: 'knottyyoga_database_helper',
    testHelper: 'knottyyoga_test_helper', server: 'knottyyoga_the_server', scheduler: 'knottyyoga_helper',
    worker: 'knottyyoga_site_worker',
    port: 18080, database: 'knottyyoga',
    dbSteps: [['--recreate_database']],
  },
  communityfinder: {
    name: 'communityfinder', short: 'cf', serverFolder: 'communityfinder_server', image: 'communityfinder_build:latest',
    buildFunction: 'cf_build', tests: 'communityfinder_tests', databaseHelper: 'communityfinder_database_helper',
    testHelper: 'communityfinder_test_helper', server: 'communityfinder_server', scheduler: 'communityfinder_helper',
    port: 18081, database: 'communityfinder',
    // Mason's note on OQ-40: CommunityFinder needs both, in this order.
    dbSteps: [['--recreate_database'], ['--populate_sample_data']],
  },
  // The demo server and site of the creator app's repo (the video plan's W6 builds them with these names).
  // Its image is the one its server gate uses on a cloud host: a host without a CommunityFinder slot has no communityfinder_build (12/23, W6's replays).
  creator_studio: {
    name: 'creator_studio', short: 'cs', serverFolder: 'creator_server', image: 'knottyyoga_build:latest',
    buildFunction: 'cs_build', tests: 'creator_server_tests', databaseHelper: 'creator_database_helper',
    testHelper: 'creator_test_helper', server: 'creator_server', scheduler: '',
    port: 18082, database: 'creator_studio', volumeKey: 'creator-server',
    dbSteps: [['--recreate_database'], ['--populate_sample_data']], slotSteps: [['--populate_sample_data']],
  },
};

export const HONUWARE = { name: 'honuware', repo: 'server_components', image: 'honuware_build:latest', volume: 'honuware-linux-build-dev' };

export function appByName(name: string): App {
  const app = (APPS as Record<string, App>)[name];
  if (!app) throw new Error(`No app called '${name}': knottyyoga, communityfinder or creator_studio.`);
  return app;
}

export function appByRepo(repo: string): App | undefined {
  return (APPS as Record<string, App>)[repo];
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
