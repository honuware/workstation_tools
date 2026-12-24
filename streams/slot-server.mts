// A slot's walkthrough server in a container (plan 6e.3, D1): its programs run from the slot's own
// Linux build volume (built by the slot's Linux gate), in the repo's build image, on the shared
// Docker network. Inside the container the server listens on every address; Docker publishes it
// on 127.0.0.1 at the slot's port from stream.json, so the walkthrough kit, ng serve's proxy and
// Mailpit see no difference, and no knottyyoga or CommunityFinder program runs on Windows from a
// slot (so the firewall never asks again).
//
//   node --experimental-strip-types streams/slot-server.mts database  <slot folder>   builds the programs, then a blank stream_* database, mail to Mailpit
//   node --experimental-strip-types streams/slot-server.mts start     <slot folder>   Mailpit, then the server; waits for /api/health
//   node --experimental-strip-types streams/slot-server.mts scheduler <slot folder>   the scheduler program, signed in to the slot's server
//   node --experimental-strip-types streams/slot-server.mts stop      <slot folder>   the server, the scheduler and Mailpit
//   node --experimental-strip-types streams/slot-server.mts helper    <slot folder> <args...>   the test helper on the slot's database
//   node --experimental-strip-types streams/slot-server.mts logs      <slot folder>   the server's output
//
// The database is made with CREATE DATABASE and --install_schema, never --recreate_database
// (which drops "knottyyoga", your own). Only databases named stream_* are ever dropped (D8).
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { DB_HOST, DB_PORT, NETWORK, appByRepo, schedulerContainer, serverContainer } from '../dev/apps.mts';
import type { App } from '../dev/apps.mts';
import { buildCommand, formatCommand, programRun } from '../dev/docker.mts';
import type { Database } from '../dev/docker.mts';
import { enterQueue } from '../dev/queue.mts';
import { runToTheEnd } from './keep-alive.mts';
import { containerMailSecrets, readStreamFile, startMailpit, stopMailpit } from './slot-mail.mts';

export const POSTGRES_CONTAINER = 'knotty-postgres-docker';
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
}

export function readSlot(folder: string): Slot {
  const stream = readStreamFile(folder) as ReturnType<typeof readStreamFile> & {
    server?: { port: number; database: string }; linuxVolumes?: Record<string, string>; honuwareCoDev?: boolean; priority?: number; repos?: Record<string, string>;
  };
  const app = appByRepo(stream.repo ?? '');
  if (!app) throw new Error(`${folder}: stream.json's repo '${stream.repo}' has no server.`);
  if (!stream.server) throw new Error(`${folder}: stream.json has no server section.`);
  assertStreamDatabase(stream.server.database);
  const key = `${app.volumeKey ?? app.name}-${stream.honuwareCoDev ? 'codev' : 'pinned'}`;
  const volume = stream.linuxVolumes?.[key];
  if (!volume) throw new Error(`${folder}: stream.json has no linuxVolumes.${key}.`);
  const honuware = stream.honuwareCoDev ? stream.repos?.server_components : undefined;
  if (stream.honuwareCoDev && !honuware) throw new Error(`${folder}: stream.json says co-dev, and has no repos.server_components.`);
  const priority = [1, 2, 3, 4, 5].includes(stream.priority ?? 0) ? stream.priority! : 3;
  return { priority, honuware, folder, slot: stream.slot, repo: app.name, app, short: app.short, port: stream.server.port, database: stream.server.database, volume, env: stream.env ?? {} };
}

/** A slot may only use, and drop, its own stream_* database (D8). */
export function assertStreamDatabase(name: string): void {
  if (!/^stream_[a-z0-9_]+$/.test(name)) throw new Error(`Refusing '${name}': a slot may only use its own stream_* database (D8).`);
}

export function slotName(slot: Slot): string {
  return `${slot.short}-${slot.slot}`;
}

const DATABASE: Database = { host: DB_HOST, port: DB_PORT, network: NETWORK };

/** The environment every program of the slot gets: stream.json's env, its database, and what the caller passes through. */
export function slotEnvironment(slot: Slot, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { ...slot.env, HONUWARE_DB_NAME: slot.database };
  delete env.HONUWARE_BIND_ADDRESS; // the container listens on every address; Docker publishes 127.0.0.1 only
  delete env.PORT;
  for (const key of PASSED_THROUGH) if (from[key]) env[key] = from[key]!;
  return env;
}

export function psqlArguments(sql: string): string[] {
  return ['exec', POSTGRES_CONTAINER, 'psql', '-U', 'docker', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql];
}

/** docker's arguments, in order, that give the slot a blank database whose mail goes to its Mailpit. */
export function databaseCommands(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[][] {
  assertStreamDatabase(slot.database);
  const env = { ...slotEnvironment(slot, from), ...SCRATCH_ENV };
  const helper = (args: string[], name: string) => programRun({ app: slot.app, volume: slot.volume, name, database: DATABASE, program: slot.app.testHelper, args, plain: env });
  return [
    psqlArguments(`DROP DATABASE IF EXISTS ${slot.database} WITH (FORCE)`),
    psqlArguments(`CREATE DATABASE ${slot.database}`),
    programRun({ app: slot.app, volume: slot.volume, name: `wst-db-${slotName(slot)}`, database: DATABASE, program: slot.app.databaseHelper, args: ['--install_schema'], plain: env }),
    ...(slot.app.slotSteps ?? []).map((args) => programRun({ app: slot.app, volume: slot.volume, name: `wst-db-${slotName(slot)}`, database: DATABASE, program: slot.app.databaseHelper, args, plain: env })),
    // The test helper refuses an empty value; Mailpit takes any login, so an empty one is left as it is.
    ...Object.entries({ ...containerMailSecrets(slot.slot), ...SCRATCH_SETTINGS }).filter(([, value]) => value !== '').map(([key, value]) =>
      helper(['--command=set_secret', `--key=${key}`, `--value=${value}`], `wst-helper-${slotName(slot)}`)),
  ];
}

export function serverArguments(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[] {
  return programRun({
    app: slot.app, volume: slot.volume, name: serverContainer(slotName(slot)), database: DATABASE, program: slot.app.server,
    detached: true, memory: '2g', publish: `127.0.0.1:${slot.port}:${slot.port}`,
    plain: { ...slotEnvironment(slot, from), PORT: String(slot.port), HONUWARE_BIND_ADDRESS: '0.0.0.0' },
  });
}

/** The scheduler signs in to the server through /api/login: by its container name, on the network. */
export function schedulerArguments(slot: Slot, from: NodeJS.ProcessEnv = process.env): string[] {
  return programRun({
    app: slot.app, volume: slot.volume, name: schedulerContainer(slotName(slot)), database: DATABASE, program: slot.app.scheduler,
    detached: true, memory: '1g', args: [`--server_url=http://${serverContainer(slotName(slot))}:${slot.port}`],
    plain: { ...slotEnvironment(slot, from), SCHEDULER_SERVICE_ACCOUNT_PASSWORD: SCRATCH_ENV.SCHEDULER_SERVICE_ACCOUNT_PASSWORD },
  });
}

export function helperArguments(slot: Slot, args: string[], from: NodeJS.ProcessEnv = process.env): string[] {
  return programRun({ app: slot.app, volume: slot.volume, name: `wst-helper-${slotName(slot)}`, database: DATABASE, program: slot.app.testHelper, args, plain: slotEnvironment(slot, from) });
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

export function makeDatabase(slot: Slot, log: (line: string) => void = console.log): void {
  for (const args of databaseCommands(slot)) docker(args, log);
  log(`${slot.database}: blank, with its schema; its mail goes to ${containerMailSecrets(slot.slot).mail_server_name}.`);
}

/**
 * Builds the slot's programs from what's in its folder, holding the build queue. The slot's volume keeps whatever
 * was built last: a replay's older commit, or another item's code. About 20 seconds when nothing changed.
 */
export async function buildPrograms(slot: Slot, log: (line: string) => void = console.log): Promise<void> {
  const command = buildCommand(slot.app, slot.folder, slot.volume, slot.honuware);
  const hold = await enterQueue(`${slot.short}-build`, slot.priority, log);
  try {
    log(`> ${command.what}`);
    docker(command.args, log, true);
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

export function stopAll(slot: Slot, log: (line: string) => void = console.log): void {
  for (const name of [schedulerContainer(slotName(slot)), serverContainer(slotName(slot))]) {
    const result = spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    log(result.status === 0 && !/No such container/.test(result.stderr) ? `Stopped ${name}.` : `Not running: ${name}`);
  }
  stopMailpit(slot.slot, log);
}

export async function main(argv: string[]): Promise<number> {
  const [command, folder, ...rest] = argv;
  if (!command || !folder) { console.error('Usage: slot-server.mts database|start|scheduler|stop|logs <slot folder>, or helper <slot folder> <args...>'); return 2; }
  const slot = readSlot(folder);
  if (command === 'database') { await buildPrograms(slot); makeDatabase(slot); }
  else if (command === 'start') await startServer(slot);
  else if (command === 'scheduler') startScheduler(slot);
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
