// `wst dev`: your own runs of knottyyoga and CommunityFinder in the Linux build containers, part by
// part, the way you run them from Visual Studio today (plan OQ-40, Phase 6e.4).
//
//   wst dev                                   lists every command
//   wst dev <app> build|db|test|helper|server|stop|logs
//   wst dev honuware test
//
// Each prints the docker command it runs, so nothing is hidden (secrets go by name only, `-e NAME`,
// and anything a program prints has them replaced by ***). build, db, test and helper wait their
// turn in the machine's build queue at priority 1 (Urgent), so they never run beside a heavy job.
// They use your own checkouts in source\repos, never a slot or a worktree, and refuse to run from one.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { reposFolder, worktreesFolder } from '../core/src/owner.ts';
import { requirePack } from '../core/src/packs.ts';
import { APPS, HONUWARE, appByName, devVolume, serverContainer, sharedDatabase } from './apps.mts';
import type { App } from './apps.mts';
import { buildCommand, formatCommand, honuwareTestCommand, programRun, testCommand } from './docker.mts';
import type { Database, DockerCommand } from './docker.mts';
import { enterQueue } from './queue.mts';
import { launchDefaultsPath, programEnvironment, readLaunchDefaults, readTestKeys, redact, secretValues } from './secrets.mts';

export const PRIORITY = 1; // your own runs: Urgent (6e.4)

export const USAGE: [string, string][] = [
  ['wst dev <app> build', 'Builds every program (tests, database helper, scheduler, test helper, server) from your checkout, in <app>-linux-build-dev.'],
  ['wst dev <app> db', 'The database helper on your local database: knottyyoga --recreate_database, then Square\'s test keys, so the card form loads; communityfinder --recreate_database, then --populate_sample_data.'],
  ['wst dev <app> test [filter]', 'The unit tests (built first if they changed); a filter such as ClassHelperTest.* is passed as --gtest_filter.'],
  ['wst dev <app> helper [args...]', 'The test helper, with whatever you pass it (--command=set_secret --key=... --value=...).'],
  ['wst dev <app> server', 'The server in the background, on its usual port (knottyyoga 18080, communityfinder 18081), so ng serve works unchanged.'],
  ['wst dev <app> stop', 'Stops that server.'],
  ['wst dev <app> logs [--follow]', "The server's output (the last 200 lines; --follow keeps watching)."],
  ['wst dev honuware test [filter]', 'The honuware component tests, from your server_components checkout.'],
];
export const OPTIONS: [string, string][] = [
  ['--local-honuware', 'Build and run against your server_components checkout, in its own volume (<app>-linux-build-dev-local), so the setting never sticks.'],
  ['--dry-run', 'Prints the docker commands and runs nothing.'],
  ['--port <n>', "server: another port than the app's usual one."],
  ['--db-host <h> --db-port <p> --db-network <n>', 'Another Postgres (a scratch one for testing); default postgresql:5432 on knotty-net, your own.'],
];

export function usageText(): string {
  const width = Math.max(...USAGE.map(([c]) => c.length), ...OPTIONS.map(([c]) => c.length)) + 2;
  return [
    'wst dev: your own runs of the apps in Linux containers (<app> is knottyyoga or communityfinder).', '',
    ...USAGE.map(([c, w]) => `  ${c.padEnd(width)}${w}`), '', 'Options:',
    ...OPTIONS.map(([c, w]) => `  ${c.padEnd(width)}${w}`), '',
    'build, db, test and helper wait their turn in the build queue at priority 1. Every command it runs is printed first.',
  ].join('\n');
}

export interface Parsed {
  app: string; part: string; rest: string[];
  localHonuware: boolean; dryRun: boolean; follow: boolean;
  port?: number; database: Database; repo?: string; honuwareRepo?: string;
}

const VALUE_OPTIONS = ['--port', '--db-host', '--db-port', '--db-network', '--repo', '--honuware-repo'];
const FLAG_OPTIONS = ['--local-honuware', '--dry-run', '--follow'];

/** wst dev's own options are taken out wherever they are; for `helper`, everything else goes to the helper. */
export function parseArgs(argv: string[]): Parsed {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [name, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    if (VALUE_OPTIONS.includes(name)) {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Error(`${name} needs a value.`);
      values[name] = v;
    } else if (FLAG_OPTIONS.includes(a)) flags.add(a);
    else positional.push(a);
  }
  const port = values['--port'] !== undefined ? Number(values['--port']) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`--port must be a port number, not '${values['--port']}'.`);
  const shared = sharedDatabase();
  return {
    app: positional[0] ?? '', part: positional[1] ?? '', rest: positional.slice(2),
    localHonuware: flags.has('--local-honuware'), dryRun: flags.has('--dry-run'), follow: flags.has('--follow'), port,
    database: { host: values['--db-host'] ?? shared.host, port: values['--db-port'] ?? shared.port, network: values['--db-network'] ?? shared.network },
    repo: values['--repo'], honuwareRepo: values['--honuware-repo'],
  };
}

/** One thing `wst dev` does: a docker command (queued or not; its output shown or followed), a wait for a server, or a note. */
export type Step =
  | { kind: 'docker'; command: DockerCommand; queue: string | null; interactive?: boolean; mayFail?: boolean }
  | { kind: 'health'; url: string; container: string; env: Record<string, string> }
  | { kind: 'say'; text: string };

/** Refuses a slot or a worktree: these are yours, and a stream has its own server (6e.3) and database. */
export function refuseInStream(folders: string[]): void {
  for (const folder of folders) {
    const full = resolve(folder);
    if (full.toLowerCase().startsWith(resolve(worktreesFolder()).toLowerCase() + sep)) throw new Error(`wst dev is for your own checkouts, not a slot or worktree (${full}). A slot's server is streams\\slot-server.mts's.`);
    let dir = full;
    for (;;) {
      if (existsSync(join(dir, 'stream.json'))) throw new Error(`wst dev doesn't run in a slot (${join(dir, 'stream.json')}): a slot's server is streams\\slot-server.mts's.`);
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
}

export interface Context { launchDefaults?: ReturnType<typeof readLaunchDefaults>; testKeys?: Record<string, string> }

const TEST_KEY = 'WST_TEST_SECRET'; // its name has SECRET in it, so what a program prints of it is ***

/** What a command does, in order. Pure apart from reading launch_defaults.local.json and the app's test keys (or Context's). */
export function planSteps(p: Parsed, context: Context = {}): Step[] {
  if (p.app === 'honuware') {
    if (p.part !== 'test') throw new Error("honuware has one part: wst dev honuware test [filter].");
    const folder = p.honuwareRepo ?? join(reposFolder(), HONUWARE.repo);
    return [{ kind: 'docker', command: honuwareTestCommand(folder, p.database, p.rest[0]), queue: 'dev-honuware-test' }];
  }
  const app: App = appByName(p.app);
  const repo = p.repo ?? join(reposFolder(), app.name);
  const honuware = p.localHonuware ? (p.honuwareRepo ?? join(reposFolder(), HONUWARE.repo)) : undefined;
  const volume = devVolume(app, p.localHonuware);
  const defaults = context.launchDefaults ?? readLaunchDefaults(launchDefaultsPath(repo, app));
  const envFor = (program: string) => programEnvironment(defaults, program);
  const server = serverContainer(app.name);
  const port = p.port ?? app.port;
  switch (p.part) {
    case 'build':
      return [
        { kind: 'docker', command: { what: `stop the ${app.name} server if it's running, so its program can be relinked`, args: ['rm', '-f', server], env: {} }, queue: null, mayFail: true },
        { kind: 'docker', command: buildCommand(app, repo, volume, honuware), queue: `dev-${app.name}-build` },
      ];
    case 'db': {
      const env = envFor(app.databaseHelper);
      // Read before the first step, which wipes the database: a key that can't be found stops it there (12/30: every
      // reset left Square's test keys blank, and the site had no card form).
      const keys = Object.entries(app.testKeys ? context.testKeys ?? readTestKeys(repo, app) : {});
      const total = app.dbSteps.length + keys.length;
      const step = (what: string, i: number, program: string, args: string[], hidden: Record<string, string>): Step => ({
        kind: 'docker', queue: `dev-${app.name}-db`,
        command: {
          what: `${what} on ${p.database.host}:${p.database.port} (step ${i + 1} of ${total})`,
          args: programRun({ app, volume, name: `wst-dev-${app.name}-db`, database: p.database, program, args, hidden }),
          env: hidden,
        },
      });
      return [
        ...app.dbSteps.map((args, i) => step(`${app.databaseHelper} ${args.join(' ')}`, i, app.databaseHelper, args, env)),
        ...keys.map(([name, value], i) => step(`set the test key ${name}`, app.dbSteps.length + i, app.testHelper,
          ['--nosend_real_email', '--command=set_secret', `--key=${name}`, `--value=@env:${TEST_KEY}`], { ...envFor(app.testHelper), [TEST_KEY]: value })),
      ];
    }
    case 'test':
      return [{ kind: 'docker', command: testCommand(app, repo, volume, p.database, envFor(app.tests), p.rest[0], honuware), queue: `dev-${app.name}-test` }];
    case 'helper': {
      const env = envFor(app.testHelper);
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      return [{
        kind: 'docker', queue: `dev-${app.name}-helper`, interactive,
        command: {
          what: `${app.testHelper} ${p.rest.join(' ')}`.trim(),
          args: programRun({ app, volume, name: `wst-dev-${app.name}-helper`, database: p.database, program: app.testHelper, args: p.rest, hidden: env, interactive }),
          env,
        },
      }];
    }
    case 'server': {
      const env = envFor(app.server);
      return [
        { kind: 'docker', command: { what: `remove an old ${server} container, if there is one`, args: ['rm', '-f', server], env: {} }, queue: null, mayFail: true },
        {
          kind: 'docker', queue: null,
          command: {
            what: `${app.server} in the background, on http://127.0.0.1:${port}`,
            // Inside the container it listens on every address; Docker publishes it on this machine's own address only.
            args: programRun({
              app, volume, name: server, database: p.database, program: app.server, detached: true, memory: '2g',
              publish: `127.0.0.1:${port}:${port}`, plain: { PORT: String(port), HONUWARE_BIND_ADDRESS: '0.0.0.0' }, hidden: env,
            }),
            env,
          },
        },
        { kind: 'health', url: `http://127.0.0.1:${port}/api/health`, container: server, env },
        { kind: 'say', text: `${app.name} server: http://127.0.0.1:${port}. wst dev ${app.name} logs shows its output; wst dev ${app.name} stop stops it.` },
      ];
    }
    case 'stop':
      return [{ kind: 'docker', command: { what: `stop the ${app.name} server`, args: ['rm', '-f', server], env: {} }, queue: null }];
    case 'logs':
      return [{ kind: 'docker', command: { what: `the ${app.name} server's output`, args: ['logs', '--tail', '200', ...(p.follow ? ['--follow'] : []), server], env: envFor(app.server) }, queue: null }];
    default:
      throw new Error(p.part ? `No part called '${p.part}'. ${partsLine()}` : `Which part? ${partsLine()}`);
  }
}

function partsLine(): string { return 'Parts: build, db, test, helper, server, stop, logs.'; }

/** Runs a docker command, its output shown line by line with every secret replaced by ***. */
export function runDocker(command: DockerCommand, interactive = false, quietIfMissing = false): Promise<number> {
  const secrets = secretValues(command.env);
  return new Promise((done) => {
    const child = spawn('docker', command.args, { env: { ...process.env, ...command.env }, stdio: interactive ? 'inherit' : ['inherit', 'pipe', 'pipe'] });
    if (!interactive) {
      createInterface({ input: child.stdout! }).on('line', (line) => process.stdout.write(redact(line, secrets) + '\n'));
      createInterface({ input: child.stderr! }).on('line', (line) => {
        if (quietIfMissing && /No such container/.test(line)) return;
        process.stderr.write(redact(line, secrets) + '\n');
      });
    }
    child.on('close', (code) => done(code ?? 1));
    child.on('error', (error) => { console.error(`docker didn't start: ${error.message}`); done(127); });
  });
}

async function waitForHealth(url: string, seconds = 90): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

export async function main(argv: string[]): Promise<number> {
  if (!argv.length || argv[0] === 'help' || argv[0] === '--help') { console.log(usageText()); return 0; }
  requirePack('honuware', 'This command');
  const parsed = parseArgs(argv);
  if (parsed.app !== 'honuware' && !(parsed.app in APPS)) { console.error(`No app called '${parsed.app}'.\n\n${usageText()}`); return 2; }
  const folders = [process.cwd()];
  if (parsed.repo) folders.push(parsed.repo);
  if (parsed.honuwareRepo) folders.push(parsed.honuwareRepo);
  refuseInStream(folders);
  const steps = planSteps(parsed);
  let hold: { release(): Promise<void> } | null = null;
  let held = '';
  try {
    for (const step of steps) {
      if (step.kind === 'say') { console.log(step.text); continue; }
      if (step.kind === 'health') {
        if (parsed.dryRun) { console.log(`(then wait for ${step.url})`); continue; }
        if (await waitForHealth(step.url)) { console.log(`Up: ${step.url} answers.`); continue; }
        console.error(`${step.url} didn't answer within 90 seconds. The container's last output:`);
        await runDocker({ what: 'logs', args: ['logs', '--tail', '60', step.container], env: step.env });
        return 1;
      }
      console.log(`\n${step.command.what}:\n> ${formatCommand(step.command.args)}`);
      if (parsed.dryRun) continue;
      if (step.queue && held !== step.queue) {
        if (hold) await hold.release();
        console.log(`Waiting for the build queue (priority ${PRIORITY})...`);
        hold = await enterQueue(step.queue, PRIORITY);
        held = step.queue;
      }
      const code = await runDocker(step.command, step.interactive, step.mayFail);
      if (code !== 0 && !step.mayFail) { console.error(`Stopped: that command exited with ${code}.`); return code; }
    }
    return 0;
  } finally {
    if (hold) await hold.release();
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  // wst.cmd passes its own arguments on, `dev` first.
  const args = process.argv.slice(2);
  main(args[0] === 'dev' ? args.slice(1) : args).then((code) => { process.exitCode = code; }, (error) => { console.error((error as Error).message); process.exitCode = 2; });
}
