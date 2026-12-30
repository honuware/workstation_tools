// The `docker` commands `wst dev` (plan 6e.4) and the slots' servers (6e.3) run. Pure: each
// returns the arguments, plus the values Docker reads from its own environment (`-e NAME` with no
// value), so a printed command never holds a secret. Tested in dev\tests\dev.test.mts.
import { CACHE_VOLUME, CONAN_VOLUME, HONUWARE, buildCpus, cacheMount, dockerPath, programs, toolsMount } from './apps.mts';
import type { App } from './apps.mts';

export interface DockerCommand {
  what: string; // one line for the person: "build every knottyyoga program"
  args: string[]; // after `docker`
  env: Record<string, string>; // what `-e NAME` reads; never printed
}

export interface Database { host: string; port: string; network: string }

export interface ProgramRun {
  app: App;
  volume: string;
  name: string; // the container's
  database: Database;
  program: string;
  args?: string[];
  plain?: Record<string, string>; // settings shown in the command: -e NAME=value
  hidden?: Record<string, string>; // settings passed by name only: -e NAME
  detached?: boolean; // a server: docker run -d, kept until it's stopped
  publish?: string; // 127.0.0.1:18080:18080
  memory?: string;
  interactive?: boolean; // -it, for a helper you type into
}

/** One of an app's programs, run from its build volume by /tools/run.sh. */
export function programRun(run: ProgramRun): string[] {
  const args = ['run', run.detached ? '-d' : '--rm'];
  if (run.interactive) args.push('-it');
  args.push('--name', run.name, '--network', run.database.network);
  if (run.publish) args.push('-p', run.publish);
  if (run.memory) args.push(`--memory=${run.memory}`);
  args.push('-v', `${run.volume}:/build`, '-v', toolsMount());
  const plain: Record<string, string> = {
    HONUWARE_DB_HOST: run.database.host, HONUWARE_DB_PORT: run.database.port, HONUWARE_DB_SSLMODE: 'disable', ...(run.plain ?? {}),
  };
  for (const [key, value] of Object.entries(plain)) args.push('-e', `${key}=${value}`);
  // A setting shown in the command (the port, the bind address) wins over launch_defaults' value of the same name.
  for (const key of Object.keys(run.hidden ?? {})) if (!(key in plain)) args.push('-e', key);
  args.push(run.app.image, 'bash', '/tools/run.sh', run.program, ...(run.args ?? []));
  return args;
}

/** The source mounts and settings a build needs: the app's server\ folder, the shared Conan cache, the build volume, and your server_components for --local-honuware. */
function sourceMounts(repoFolder: string, volume: string, honuwareFolder?: string): string[] {
  const args = ['-v', `${dockerPath(repoFolder)}/server:/src`];
  if (honuwareFolder) args.push('-v', `${dockerPath(honuwareFolder)}:/honuware`, '-e', 'HONUWARE_SRC_DIR=/honuware');
  args.push('-v', `${CONAN_VOLUME}:/root/.conan2`, '-v', `${volume}:/build`, '-v', `${CACHE_VOLUME}:/ccache`, '-v', cacheMount());
  return args;
}

/** `extra`: programs only some checkouts have (a slot's site worker). `cpus`: its lane's own, on a machine at home. */
export function buildCommand(app: App, repoFolder: string, volume: string, honuwareFolder?: string, extra: string[] = [], cpus = buildCpus()): DockerCommand {
  const targets = [...programs(app), ...extra];
  return {
    what: `build every ${app.name} program (${targets.join(', ')}) in ${volume}`,
    // Named for its volume: two slots' builds can run at once (12/19), and 12/18's collided on one name.
    args: ['run', '--rm', '--name', `wst-build-${volume}`, `--cpuset-cpus=${cpus.set}`, '-e', `JOBS=${cpus.count}`,
      ...sourceMounts(repoFolder, volume, honuwareFolder), '-v', toolsMount(), '-w', '/src',
      app.image, 'bash', '/tools/build.sh', app.buildFunction, ...targets],
    env: {},
  };
}

export function testCommand(app: App, repoFolder: string, volume: string, database: Database, env: Record<string, string>, filter?: string, honuwareFolder?: string): DockerCommand {
  const args = ['run', '--rm', '--name', `wst-dev-${app.name}-test`, '--network', database.network, `--cpuset-cpus=${buildCpus().set}`, '-e', `JOBS=${buildCpus().count}`,
    ...sourceMounts(repoFolder, volume, honuwareFolder),
    '-e', `HONUWARE_DB_HOST=${database.host}`, '-e', `HONUWARE_DB_PORT=${database.port}`, '-e', 'HONUWARE_DB_SSLMODE=disable'];
  for (const key of Object.keys(env)) args.push('-e', key);
  args.push('-w', '/src', app.image, 'bash', 'docker/build_and_test.sh', ...gtestFilter(filter));
  return { what: `the ${app.name} unit tests${filter ? ` (${filter})` : ''}, built first if they changed`, args, env };
}

export function honuwareTestCommand(honuwareFolder: string, database: Database, filter?: string): DockerCommand {
  return {
    what: `the honuware component tests${filter ? ` (${filter})` : ''}, built first if they changed`,
    args: ['run', '--rm', '--name', 'wst-dev-honuware-test', '--network', database.network, `--cpuset-cpus=${buildCpus().set}`,
      '-v', `${dockerPath(honuwareFolder)}:/src`, '-v', `${CONAN_VOLUME}:/root/.conan2`, '-v', `${HONUWARE.volume}:/build`,
      '-e', `HONUWARE_DB_HOST=${database.host}`, '-e', `HONUWARE_DB_PORT=${database.port}`, '-e', 'HONUWARE_DB_SSLMODE=disable',
      '-w', '/src', HONUWARE.image, 'bash', 'docker/build_and_test.sh', ...gtestFilter(filter)],
    env: {},
  };
}

/** `ClassHelperTest.*` becomes `--gtest_filter=ClassHelperTest.*`; a full `--gtest_...` argument is passed as it is. */
export function gtestFilter(filter?: string): string[] {
  if (!filter) return [];
  return [filter.startsWith('--') ? filter : `--gtest_filter=${filter}`];
}

/** A command as you'd type it: arguments with spaces or quotes are quoted. */
export function formatCommand(args: string[]): string {
  return ['docker', ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
}
