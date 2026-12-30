// A slot's walkthrough server in a container (plan 6e.3, D1): its programs run from the slot's own
// Linux build volume (built by the slot's Linux gate), in the repo's build image, on the shared
// Docker network. Inside the container the server listens on every address; Docker publishes it
// on 127.0.0.1 at the slot's port from stream.json, so the walkthrough kit, ng serve's proxy and
// Mailpit see no difference, and no knottyyoga or CommunityFinder program runs on Windows from a
// slot (so the firewall never asks again).
//
//   node --experimental-strip-types streams/slot-server.mts database  <slot folder>   builds the programs, then a blank stream_* database, mail to Mailpit, its links to the slot
//   node --experimental-strip-types streams/slot-server.mts start     <slot folder>   Mailpit, then the server; waits for /api/health
//   node --experimental-strip-types streams/slot-server.mts scheduler <slot folder>   the scheduler program, signed in to the slot's server
//   node --experimental-strip-types streams/slot-server.mts stop      <slot folder>   the server, the scheduler, the site worker and Mailpit
//   node --experimental-strip-types streams/slot-server.mts helper    <slot folder> <args...>   the test helper on the slot's database
//   node --experimental-strip-types streams/slot-server.mts logs      <slot folder>   the server's output
//
// Several sites on one server (multi-tenant plan, Phase 9): `database <slot folder> --sites=platform,acme,birch`
// (`acme="Acme Yoga"` to name one). The slot remembers them, so `start`, `scheduler` and `helper` need nothing more,
// until `database` runs without --sites. Two more with sites only:
//   ... helper <slot folder> --site=acme <args...>   the test helper on that site's database
//   ... worker <slot folder>                         the app's site worker, on a made-up AWS
//
// The database is made with CREATE DATABASE and --install_schema, never --recreate_database
// (which drops "knottyyoga", your own). Only databases named stream_* are ever dropped (D8).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabase } from '../core/src/owner.ts';
import { requirePack } from '../core/src/packs.ts';
import { appByRepo, buildCpus, HONUWARE, schedulerContainer, serverContainer, sharedDatabase, toolsMount, workerContainer } from '../dev/apps.mts';
import type { App, HeavyJobs } from '../dev/apps.mts';
import { buildCommand, formatCommand, programRun } from '../dev/docker.mts';
import { enterQueue } from '../dev/queue.mts';
import { runToTheEnd } from './keep-alive.mts';
import { containerMailSecrets, readStreamFile, startMailpit, stopMailpit } from './slot-mail.mts';
import {
  assertStreamDatabase, controlDatabase, forgetSites, hasSitesFile, ownDatabasesSql, parseSites, readSites, rememberSites,
  siteDatabase, siteDatabasesFrom, siteDatabasesSql, siteDomain, siteDomainSql, sitesEnvironment,
} from './slot-sites.mts';
import type { Site } from './slot-sites.mts';

export { assertStreamDatabase };

/** Seeding needs these; scratch values, never real ones (a walkthrough's mail goes to Mailpit). */
export const SCRATCH_ENV = { HONUWARE_MAIL_APP_PASSWORD: 'scratch-not-a-real-password', SCHEDULER_SERVICE_ACCOUNT_PASSWORD: 'scratch-only' };
/** Settings a caller may hand on to the slot's programs from its own environment (a night check's test clock, 6b.2). */
/**
 * A walkthrough's people sign up with passwords like `kit`, and a slot never asks the internet whether one has leaked.
 * honuware's password rules (Mindbody plan, A4a) read these; before them the rows do nothing. A walkthrough of the
 * rules sets its own.
 */
export const SCRATCH_SETTINGS = { auth_password_min_length: '1', auth_password_check_leaked: 'false' };

export const PASSED_THROUGH = ['HONUWARE_TEST_CLOCK'];

export interface Slot {
  folder: string; slot: string; repo: string; app: App; short: string;
  port: number; database: string; volume: string; env: Record<string, string>;
  /** Its item's, for the build queue: at a fixed High, another item's build went before VAMP 1's (12/16). */
  priority: number;
  /** Co-dev: the library checkout its programs build with. */
  honuware?: string;
  /** The port its pages are served on (`npm run serve:stream`); its server's when its repo has no website, which the kernel writes as 0. */
  uiPort: number;
  /** On a build machine at home: its heavy jobs at once, and the processors of each. */
  heavyJobs?: HeavyJobs;
  /** Empty for a slot with one site, as nearly all have. */
  sites: Site[];
}

export function readSlot(folder: string): Slot {
  const slot = readSlotWithOneSite(folder);
  return { ...slot, sites: readSites(folder, slot.database) };
}

/**
 * The same slot as one site, for a check that makes its own blank database (a replay, a night check): whatever sites
 * the slot's last walkthrough had, its requests name none, and a server with several would refuse them. It never opens
 * the sites file, so it works when that can't be read.
 */
export function readSlotWithOneSite(folder: string): Slot {
  const stream = readStreamFile(folder) as ReturnType<typeof readStreamFile> & {
    server?: { port: number; database: string }; linuxVolumes?: Record<string, string>; honuwareCoDev?: boolean; priority?: number; repos?: Record<string, string>;
    ui?: { port?: number };
  };
  const app = appByRepo(stream.repo ?? '');
  if (!app) throw new Error(`${folder}: stream.json's repo '${stream.repo}' has no server.`);
  if (!stream.server) throw new Error(`${folder}: stream.json has no server section.`);
  assertStreamDatabase(stream.server.database);
  const key = `${app.volumeKey ?? app.name}-${stream.honuwareCoDev ? 'codev' : 'pinned'}`;
  const volume = stream.linuxVolumes?.[key];
  if (!volume) throw new Error(`${folder}: stream.json has no linuxVolumes.${key}.`);
  const honuware = stream.honuwareCoDev ? stream.repos?.[HONUWARE.repo] : undefined;
  if (stream.honuwareCoDev && !honuware) throw new Error(`${folder}: stream.json says co-dev, and has no repos.${HONUWARE.repo}.`);
  const priority = [1, 2, 3, 4, 5].includes(stream.priority ?? 0) ? stream.priority! : 3;
  return { priority, honuware, folder, slot: stream.slot, repo: app.name, app, short: app.short, port: stream.server.port, database: stream.server.database, volume, env: stream.env ?? {},
    uiPort: stream.ui?.port || stream.server.port, heavyJobs: stream.heavyJobs, sites: [] };
}

export function slotName(slot: Slot): string {
  return `${slot.short}-${slot.slot}`;
}

/** The environment every program of the slot gets: stream.json's env, its database, its sites, and what the caller passes through. */
export function slotEnvironment(slot: Slot, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { ...slot.env, HONUWARE_DB_NAME: slot.database, ...sitesEnvironment(slot.database, slot.sites) };
  delete env.HONUWARE_BIND_ADDRESS; // the container listens on every address; Docker publishes 127.0.0.1 only
  delete env.PORT;
  for (const key of PASSED_THROUGH) if (from[key]) env[key] = from[key]!;
  return env;
}

/** Runs SQL as the administrator (`postgres`, to make and drop databases), or in one of the slot's own. */
export function psqlArguments(sql: string, database?: string): string[] {
  if (database !== undefined) assertStreamDatabase(database);
  return ['exec', testDatabase().container, 'psql', '-U', 'docker', '-d', database ?? 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql];
}

/** The same, answering one bare value a line. */
export function psqlListArguments(sql: string): string[] {
  return [...psqlArguments(sql).slice(0, -2), '-Atc', sql];
}

/**
 * docker's arguments, in order, that give the slot a blank database whose mail goes to its Mailpit; then its list of
 * sites and a database each, when it has them. `leftovers`: databases earlier sites had, dropped first.
 */
export function databaseCommands(slot: Slot, from: NodeJS.ProcessEnv = process.env, leftovers: string[] = []): string[][] {
  assertStreamDatabase(slot.database);
  leftovers.forEach(assertStreamDatabase);
  const env = { ...slotEnvironment(slot, from), ...SCRATCH_ENV };
  const helper = (args: string[], database: string) => programRun({ app: slot.app, volume: slot.volume, name: `wst-helper-${slotName(slot)}`, database: sharedDatabase(), program: slot.app.testHelper, args, plain: { ...env, HONUWARE_DB_NAME: database } });
  const databaseHelper = (args: string[]) => programRun({ app: slot.app, volume: slot.volume, name: `wst-db-${slotName(slot)}`, database: sharedDatabase(), program: slot.app.databaseHelper, args, plain: env });
  // The test helper refuses an empty value; Mailpit takes any login, so an empty one is left as it is.
  const settings = (values: Record<string, string>, database: string) => Object.entries(values).filter(([, value]) => value !== '').map(([key, value]) =>
    helper(['--command=set_secret', `--key=${key}`, `--value=${value}`], database));
  const scratch = { ...containerMailSecrets(slot.slot), ...SCRATCH_SETTINGS };
  return [
    ...leftovers.map((name) => psqlArguments(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)),
    psqlArguments(`DROP DATABASE IF EXISTS ${slot.database} WITH (FORCE)`),
    psqlArguments(`CREATE DATABASE ${slot.database}`),
    databaseHelper(['--install_schema']),
    ...(slot.app.slotSteps ?? []).map(databaseHelper),
    // Knotty Yoga's schema names the live site's address, which every link in its emails starts with (12/25: a rehearsal opened one).
    ...settings({ ...scratch, website_address: slotUrl(slot), website_address_login: `${slotUrl(slot)}/` }, slot.database),
    // One site whole before the next: a new studio may take its mailbox from the platform's, which has to be Mailpit by then.
    ...slot.sites.flatMap(({ key, name }, i) => {
      const database = siteDatabase(slot.database, key);
      return [
        databaseHelper(['--create_tenant', `--site_key=${key}`, `--db_name=${database}`, `--display_name=${name}`]),
        // The first one made the list.
        ...(i === 0 ? [psqlArguments(ownDatabasesSql(slot.database), controlDatabase(slot.database))] : []),
        psqlArguments(siteDomainSql(key), controlDatabase(slot.database)),
        // A site's settings name its primary address (honuware's SetPrimaryDomain), here as a browser on this machine reaches it: links in its emails open.
        ...settings({ ...scratch, website_address: siteDomain(key), website_address_login: `${siteUrl(slot, key)}/` }, database),
      ];
    }),
  ];
}

/** Where a slot's pages open, once `npm run serve:stream` runs: the address the walkthroughs use (WALK_BASE), so whoever is signed in there still is after a link. */
export function slotUrl(slot: Slot): string {
  return `http://localhost:${slot.uiPort}`;
}

/** Where a site's pages open, once `npm run serve:stream` runs. */
export function siteUrl(slot: Slot, key: string): string {
  return `http://${siteDomain(key)}:${slot.uiPort}`;
}

export function serverArguments(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[] {
  return programRun({
    app: slot.app, volume: slot.volume, name: serverContainer(slotName(slot)), database: sharedDatabase(), program: slot.app.server,
    detached: true, memory: '2g', publish: `127.0.0.1:${slot.port}:${slot.port}`,
    plain: { ...slotEnvironment(slot, from), PORT: String(slot.port), HONUWARE_BIND_ADDRESS: '0.0.0.0' },
  });
}

/** The scheduler signs in to the server through /api/login: by its container name, on the network. */
export function schedulerArguments(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[] {
  return programRun({
    app: slot.app, volume: slot.volume, name: schedulerContainer(slotName(slot)), database: sharedDatabase(), program: slot.app.scheduler,
    detached: true, memory: '1g', args: [`--server_url=http://${serverContainer(slotName(slot))}:${slot.port}`],
    plain: { ...slotEnvironment(slot, from), SCHEDULER_SERVICE_ACCOUNT_PASSWORD: SCRATCH_ENV.SCHEDULER_SERVICE_ACCOUNT_PASSWORD },
  });
}

/**
 * The test helper on the slot's database, or with `--site=<key>` on that site's. Without a `--command` it opens its menu,
 * which nobody here can answer (12/29: `helper <slot> seed_helpdesk_studio` sat in it, and its container kept the build
 * queue from starting anything for 9 minutes), so that is refused before a container starts.
 */
export function helperArguments(slot: Slot, args: string[], from: NodeJS.ProcessEnv = process.env): string[] {
  const keys = args.filter((a) => a.startsWith('--site=')).map((a) => a.slice('--site='.length));
  const missing = keys.find((key) => !slot.sites.some((s) => s.key === key));
  if (missing !== undefined) throw new Error(`Slot ${slotName(slot)} has no site '${missing}': ${slot.sites.map((s) => s.key).join(', ') || 'its database was made without --sites'}.`);
  if (keys.length > 1) throw new Error('One --site at a time.');
  if (!args.some((a, i) => /^--?command=./.test(a) || (/^--?command$/.test(a) && !!args[i + 1] && !args[i + 1].startsWith('-')))) {
    const bare = args.find((a) => !a.startsWith('-'));
    throw new Error(`The test helper needs --command=<name>${bare ? `: --command=${bare}, not ${bare}` : ' (--command=help lists them)'}. Without it, it opens a menu and never ends.`);
  }
  const plain = slotEnvironment(slot, from);
  if (keys.length) plain.HONUWARE_DB_NAME = siteDatabase(slot.database, keys[0]);
  return programRun({ app: slot.app, volume: slot.volume, name: `wst-helper-${slotName(slot)}`, database: sharedDatabase(), program: slot.app.testHelper, args: args.filter((a) => !a.startsWith('--site=')), plain });
}

/** The app's site worker, when this checkout has the program. */
export function siteWorker(slot: Slot): string | undefined {
  const { worker } = slot.app;
  if (!worker) return undefined;
  const root = join(slot.folder, 'server', slot.app.serverFolder, 'src');
  let files: string[];
  try { files = readdirSync(root, { recursive: true, encoding: 'utf8' }); } catch { return undefined; }
  const target = new RegExp(`add_executable\\s*\\(\\s*${worker}\\b`);
  return files.some((f) => basename(f) === 'CMakeLists.txt' && target.test(readFileSync(join(root, f), 'utf8'))) ? worker : undefined;
}

/**
 * What starts the site worker, in order. It makes databases itself, for the sites a person adds, so first the slot's list
 * of sites is held to the slot's own names again: with no list there, that fails and the worker doesn't start. Its AWS is
 * made up, and keeps its state in a file in the container, for a walkthrough to change (`docker exec`).
 */
export function workerCommands(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[][] {
  if (!slot.sites.length) throw new Error(`Slot ${slotName(slot)} has one site: make its database with --sites first.`);
  const program = siteWorker(slot);
  if (!program) throw new Error(`${slot.app.name} has no site worker in ${slot.folder}.`);
  const plain = Object.fromEntries(Object.entries(slotEnvironment(slot, from)).filter(([key]) => !key.startsWith('AWS_')));
  return [
    psqlArguments(ownDatabasesSql(slot.database), controlDatabase(slot.database)),
    programRun({
      app: slot.app, volume: slot.volume, name: workerContainer(slotName(slot)), database: sharedDatabase(), program, detached: true, memory: '1g',
      plain: {
        ...plain, ...SCRATCH_ENV, HONUWARE_AWS_STAND_IN: '1', HONUWARE_AWS_STAND_IN_FILE: '/tmp/aws-stand-in.json',
        // It won't start without these two; the made-up AWS takes any.
        HONUWARE_CLOUDFRONT_TEMPLATE_ID: 'stand-in-template', HONUWARE_CLOUDFRONT_CONNECTION_GROUP_ID: 'stand-in-group',
      },
    }),
  ];
}

function docker(args: string[], log: (line: string) => void, quiet = false): string {
  if (!quiet) log(`> ${formatCommand(args)}`);
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed (exit ${result.status}): ${(result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-15).join('\n')}`);
  return result.stdout;
}

function removeContainer(name: string): void {
  spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
}

export async function waitForHealth(url: string, seconds = 90): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** `run` is docker, except in a test. */
export function makeDatabase(slot: Slot, log: (line: string) => void = console.log, run: typeof docker = docker): void {
  // Only a slot that has sites, or had them, does anything more than a slot always did.
  const several = slot.sites.length > 0 || hasSitesFile(slot.folder);
  let leftovers: string[] = [];
  if (several) {
    try { run(['rm', '-f', workerContainer(slotName(slot))], log, true); } catch { /* none was running */ }
    leftovers = siteDatabasesFrom(run(psqlListArguments(siteDatabasesSql(slot.database)), log), slot.database);
  }
  // Before the first one is made, so a run that stops part-way is still known to have some.
  if (slot.sites.length) rememberSites(slot.folder, slot.sites);
  for (const args of databaseCommands(slot, process.env, leftovers)) {
    try { run(args, log); } catch (error) {
      if (/relation "tenant(s|_domains)" does not exist/.test((error as Error).message)) throw new Error(`This build of ${slot.app.name} can't run several sites: its honuware is from before site addresses (multi-tenant plan, Phase 8). Move its pin, and run this again.\n${(error as Error).message}`);
      throw error;
    }
  }
  if (!slot.sites.length) forgetSites(slot.folder);
  log(`${slot.database}: blank, with its schema; its mail goes to ${containerMailSecrets(slot.slot).mail_server_name}, with links to ${slotUrl(slot)}.`);
  for (const { key, name } of slot.sites) log(`  ${name}: ${siteDatabase(slot.database, key)}, at ${siteUrl(slot, key)}`);
}

/** The slot's programs, and its app's site worker when it has sites to add to. */
export function slotBuildCommand(slot: Slot, lane = 1): ReturnType<typeof buildCommand> {
  const worker = slot.sites.length ? siteWorker(slot) : undefined;
  return buildCommand(slot.app, slot.folder, slot.volume, slot.honuware, worker ? [worker] : [], buildCpus(slot.heavyJobs, lane));
}

/**
 * What the slot's programs would be built from: its committed server code, the build image and the build's own command.
 * Undefined when that can't be told for sure (uncommitted changes, the library's own checkout, no git): it then always builds.
 */
export function sourceKey(slot: Slot, imageId: () => string = () => docker(['image', 'inspect', '--format', '{{.Id}}', slot.app.image], () => undefined, true)): string | undefined {
  if (slot.honuware) return undefined;
  const git = (...args: string[]) => execFileSync('git', ['-C', slot.folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    if (git('status', '--porcelain', '--untracked-files=all', '--', 'server')) return undefined;
    const image = imageId().trim();
    if (!image) return undefined;
    return createHash('sha256').update(JSON.stringify([git('rev-parse', 'HEAD:server'), image, slotBuildCommand(slot).args])).digest('hex');
  } catch { return undefined; }
}

/** docker's arguments for dev\linux\built.sh on the slot's volume. */
export function builtArguments(slot: Slot, action: 'check' | 'stamp', key: string): string[] {
  const { args } = slotBuildCommand(slot);
  const targets = args.slice(args.indexOf('/tools/build.sh') + 2);
  return ['run', '--rm', '-v', `${slot.volume}:/build${action === 'check' ? ':ro' : ''}`, '-v', toolsMount(), slot.app.image, 'bash', '/tools/built.sh', action, key, ...targets];
}

/**
 * Builds the slot's programs from what's in its folder, holding the build queue. The slot's volume keeps whatever
 * was built last: a replay's older commit, or another item's code. When it still holds the programs of exactly this
 * code, there's nothing to build and no turn to wait for: a rehearsal's blank database waited up to 16 minutes
 * behind other slots' gates for a build that did nothing, 17 times in one walkthrough (12/30).
 * `run`, `enter` and `keyOf` are the real ones, except in a test.
 */
export async function buildPrograms(slot: Slot, log: (line: string) => void = console.log, run: typeof docker = docker, enter: typeof enterQueue = enterQueue, keyOf: (slot: Slot) => string | undefined = sourceKey): Promise<void> {
  const key = keyOf(slot);
  if (key) {
    let answer = '';
    try { answer = run(builtArguments(slot, 'check', key), log, true); } catch { /* not built from this, or not known: build */ }
    if (answer.trim() === `STILL-BUILT ${key}`) {
      log(`${slot.volume} still holds the programs built from this code: nothing to build.`);
      return;
    }
  }
  const hold = await enter(`${slot.short}-build`, slot.priority, log, slot.heavyJobs?.lanes);
  try {
    // Again: the wait can be long, and the code may have changed in it.
    const before = keyOf(slot);
    const command = slotBuildCommand(slot, hold.lane);
    log(`> ${command.what}`);
    run(command.args, log, true);
    if (before && keyOf(slot) === before) {
      try { run(builtArguments(slot, 'stamp', before), log, true); } catch { /* the next one builds again */ }
    }
  } finally {
    await hold.release();
  }
}

export async function startServer(slot: Slot, log: (line: string) => void = console.log): Promise<string> {
  // The server starts without its Mailpit (its mail then fails to send, and a walkthrough step that
  // reads an email fails there), so a Mailpit that can't start is said loudly, not fatal.
  try { await startMailpit(slot.slot, log); } catch (error) {
    const why = (error as Error).message;
    log(`WARNING: the slot's Mailpit didn't start, so its mail won't arrive: ${why.split(/\r?\n/).find((l) => /Ports are not available|Error/.test(l)) ?? why}`);
    if (/forbidden by its access permissions/.test(why)) log('  (Windows has reserved that port: netsh int ipv4 show excludedportrange protocol=tcp)');
  }
  removeContainer(serverContainer(slotName(slot)));
  docker(serverArguments(slot), log);
  const url = `http://127.0.0.1:${slot.port}`;
  if (!(await waitForHealth(`${url}/api/health`))) {
    const tail = spawnSync('docker', ['logs', '--tail', '40', serverContainer(slotName(slot))], { encoding: 'utf8' });
    throw new Error(`The slot's server didn't answer ${url}/api/health within 90 seconds. Its last output:\n${tail.stdout}${tail.stderr}`);
  }
  log(`Server ${serverContainer(slotName(slot))} at ${url} (docker logs ${serverContainer(slotName(slot))})`);
  return url;
}

export function startScheduler(slot: Slot, log: (line: string) => void = console.log): void {
  removeContainer(schedulerContainer(slotName(slot)));
  docker(schedulerArguments(slot), log);
  log(`Scheduler ${schedulerContainer(slotName(slot))}, signed in to http://${serverContainer(slotName(slot))}:${slot.port}`);
}

export function startWorker(slot: Slot, log: (line: string) => void = console.log): void {
  const commands = workerCommands(slot);
  const name = workerContainer(slotName(slot));
  removeContainer(name);
  for (const args of commands) docker(args, log);
  log(`Site worker ${name}, on a made-up AWS (docker logs ${name})`);
}

/** The slot's containers that stop with it, the ones that use the server first. A sites file, even one that can't be read, means a site worker may be running. */
export function runningContainers(slot: Slot): string[] {
  const name = slotName(slot);
  return [...(slot.sites.length || hasSitesFile(slot.folder) ? [workerContainer(name)] : []), schedulerContainer(name), serverContainer(name)];
}

export function stopAll(slot: Slot, log: (line: string) => void = console.log): void {
  for (const name of runningContainers(slot)) {
    const result = spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    log(result.status === 0 && !/No such container/.test(result.stderr) ? `Stopped ${name}.` : `Not running: ${name}`);
  }
  stopMailpit(slot.slot, log);
}

/** The slot as `database` should make it: with the sites asked for, or one site when none are. */
export function askedFor(slot: Slot, args: string[]): Slot {
  const wrong = args.find((a) => !a.startsWith('--sites='));
  if (wrong !== undefined || args.length > 1) throw new Error(`database takes only --sites=<site>,<site>, not '${wrong ?? args.join(' ')}'.`);
  return { ...slot, sites: args.length ? parseSites(args[0].slice('--sites='.length), slot.database) : [] };
}

/**
 * The slot a command works on. Only those that run a program on the slot's sites read which it has: `database` is told,
 * and `stop` and `logs` don't need to know, so a sites file that can't be read never stops the slot being cleared up.
 */
export function slotFor(command: string, folder: string, args: string[]): Slot {
  if (command === 'database') return askedFor(readSlotWithOneSite(folder), args);
  return command === 'stop' || command === 'logs' ? readSlotWithOneSite(folder) : readSlot(folder);
}

export async function main(argv: string[]): Promise<number> {
  const [command, folder, ...rest] = argv;
  if (!command || !folder) { console.error('Usage: slot-server.mts database|start|scheduler|worker|stop|logs <slot folder>, database <slot folder> --sites=<site>,<site>, or helper <slot folder> [--site=<site>] --command=<name> <args...>'); return 2; }
  requirePack('honuware', 'streams\\slot-server.mts');
  const slot = slotFor(command, folder, rest);
  if (command === 'database') { await buildPrograms(slot); makeDatabase(slot); }
  else if (command === 'start') await startServer(slot);
  else if (command === 'scheduler') startScheduler(slot);
  else if (command === 'worker') startWorker(slot);
  else if (command === 'stop') stopAll(slot);
  else if (command === 'helper') process.stdout.write(docker(helperArguments(slot, rest), () => undefined, true));
  else if (command === 'logs') process.stdout.write(execFileSync('docker', ['logs', '--tail', '200', serverContainer(slotName(slot))], { encoding: 'utf8' }));
  else { console.error(`Unknown command '${command}'.`); return 2; }
  return 0;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  // Held open: a start that waits on Mailpit or the server's health must say how it ended, never exit 0 with nothing said (12/17).
  runToTheEnd(() => main(process.argv.slice(2)), undefined, 'slot-server');
}
