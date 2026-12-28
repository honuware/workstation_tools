// A slot's scratch database and server, for the night checks that need a running site
// (plan 6b.5, 6d.2): read stream.json, bring the server up from the slot's build, run SQL in the
// slot's own stream_* database. Never the database called knottyyoga: assertScratch refuses it.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TOOLS = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_SLOT = 'C:\\Users\\mason\\wt\\ky\\b';
export const POSTGRES_CONTAINER = 'knotty-postgres-docker';

export interface SlotInfo {
  folder: string;
  slot: string;
  database: string;
  port: number;
  baseUrl: string;
  uiPort: number;
  env: Record<string, string>;
}

export function readSlot(folder: string): SlotInfo {
  const stream = JSON.parse(readFileSync(join(folder, 'stream.json'), 'utf8').replace(/^﻿/, '')) as {
    slot: string; server?: { port: number; database: string }; ui?: { port: number }; env?: Record<string, string>;
  };
  if (!stream.server) throw new Error(`${folder}\\stream.json has no server section: not a slot.`);
  assertScratch(stream.server.database);
  return {
    folder, slot: stream.slot, database: stream.server.database, port: stream.server.port,
    baseUrl: `http://127.0.0.1:${stream.server.port}`, uiPort: stream.ui?.port ?? 0, env: stream.env ?? {},
  };
}

/** The night checks that bring a site up. Two can run side by side, so each has its own; a new one goes at the end. */
export const SITE_CHECKS = ['api-fuzzer', 'monkey-crawl', 'network-faults', 'passive-scan', 'public-pages', 'races', 'slow-queries'] as const;
export type SiteCheck = (typeof SITE_CHECKS)[number];

/**
 * The slot as a night check uses it: the slot's build, with a server name, a port and a database of the check's own.
 * An item's walkthrough may be using the slot's at the time (12/28: the monkey crawl dropped the database slot b's item
 * had just seeded, and the public pages check failed because that item's server had the name).
 */
export function nightSlot(slot: SlotInfo, check: SiteCheck): SlotInfo {
  const port = slot.port + 50 + SITE_CHECKS.indexOf(check);
  const database = slot.database.replace(/_([a-j])$/, `_night_${check.replaceAll('-', '_')}_$1`);
  assertScratch(database);
  // Its pages are served on any free port.
  return { ...slot, slot: `${slot.slot}-${check}`, database, port, baseUrl: `http://127.0.0.1:${port}`, uiPort: 0 };
}

/** The only databases a night check may touch are a slot's own `stream_*`, and its own beside them. */
export function assertScratch(database: string): void {
  if (!/^stream_[a-z]+_(night_[a-z_]+_)?[a-j]$/.test(database)) throw new Error(`Refusing database '${database}': a night check only uses a slot's own stream_* database.`);
}

/** Runs SQL in a scratch database through the Postgres container (psql), one value per cell, tab separated. */
export function psql(database: string, sql: string, container: string = POSTGRES_CONTAINER): string[][] {
  assertScratch(database);
  const out = execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'docker', '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', '-F', '\t', '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split(/\r?\n/).filter((line) => line.length).map((line) => line.split('\t'));
}

export async function waitForServer(baseUrl: string, seconds = 90): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    // A timer that keeps the process alive (AbortSignal.timeout's does not), or a fetch to a port Docker has opened and nothing serves yet can leave the program with nothing to wait on.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 3000);
    try { if ((await fetch(`${baseUrl}/api/health`, { signal: abort.signal })).ok) return; } catch { /* not up yet */ } finally { clearTimeout(timer); }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`The slot's server didn't answer ${baseUrl}/api/health within ${seconds} seconds.`);
}

/**
 * A blank database and the server on it, kept inside checks/ so a night check doesn't depend on the walkthrough's
 * streams\slot-server.mts commands: DROP/CREATE of the slot's own stream_* database, --install_schema, the server container.
 * No mail goes anywhere (the server only needs a non-empty mail password, which the scratch environment gives it).
 */
export async function startFreshSlot(slot: SlotInfo, extraEnv: Record<string, string> = {}): Promise<void> {
  for (const [key, value] of Object.entries(extraEnv)) process.env[key] = value;
  assertScratch(slot.database);
  const step = (what: string) => { if (process.env.NIGHT_TRACE) console.log(`  [slot] ${what}`); };
  step('remove old server');
  await removeServer(slot);
  step('drop and create database');
  const admin = (sql: string) => execFileSync('docker', ['exec', POSTGRES_CONTAINER, 'psql', '-U', 'docker', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
  admin(`DROP DATABASE IF EXISTS ${slot.database} WITH (FORCE)`);
  admin(`CREATE DATABASE ${slot.database}`);
  step('install schema');
  await slotProgram(slot, 'databaseHelper', SHARED_DATABASE, { args: ['--install_schema'], name: `night-db-${slot.slot}` });
  step('start server');
  await slotProgram(slot, 'server', SHARED_DATABASE, { name: await slotServerContainer(slot), detached: true });
  step('wait for health');
  await waitForServer(slot.baseUrl);
}

async function removeServer(slot: SlotInfo): Promise<void> {
  spawnSync('docker', ['rm', '-f', await slotServerContainer(slot)], { encoding: 'utf8' });
}

export async function stopSlot(slot: SlotInfo): Promise<void> {
  await removeServer(slot);
}

/** Where a slot's programs find Postgres. Default: the studio's container on the shared network (what slot-server.mts uses). */
export interface DatabaseTarget { host: string; port: string; network: string }
export const SHARED_DATABASE: DatabaseTarget = { host: 'postgresql', port: '5432', network: 'knotty-net' };

/**
 * One of the slot's programs (test helper, database helper, server) in a container from the slot's Linux
 * build volume, as slot-server.mts runs them, but towards a database of the caller's choosing (a private
 * Postgres for pg_stat_statements, Toxiproxy for network faults).
 */
export async function slotProgram(slot: SlotInfo, which: 'testHelper' | 'databaseHelper' | 'server', database: DatabaseTarget, options: { args?: string[]; name: string; detached?: boolean; extra?: Record<string, string> }): Promise<string> {
  const { readSlotWithOneSite, SCRATCH_ENV, slotEnvironment } = await import(pathToFileURL(join(TOOLS, 'streams', 'slot-server.mts')).href) as typeof import('../../streams/slot-server.mts');
  const { programRun } = await import(pathToFileURL(join(TOOLS, 'dev', 'docker.mts')).href) as typeof import('../../dev/docker.mts');
  const full = { ...readSlotWithOneSite(slot.folder), slot: slot.slot, port: slot.port, database: slot.database };
  const plain = { ...slotEnvironment(full), ...SCRATCH_ENV, ...options.extra };
  if (which === 'server') { delete plain.PORT; Object.assign(plain, { PORT: String(slot.port), HONUWARE_BIND_ADDRESS: '0.0.0.0' }); }
  const args = programRun({
    app: full.app, volume: full.volume, name: options.name, database, program: which === 'server' ? full.app.server : full.app[which],
    args: options.args, plain, detached: options.detached, memory: options.detached ? '2g' : undefined,
    publish: which === 'server' ? `127.0.0.1:${slot.port}:${slot.port}` : undefined,
  });
  return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** The knottyyoga_test_helper on the slot's database (create_test_user, set_secret, ...), through slot-server.mts. */
let helperTarget: DatabaseTarget = SHARED_DATABASE;
/** Points runTestHelper at another Postgres (a private one, or Toxiproxy) for the rest of the run. */
export function useDatabaseTarget(target: DatabaseTarget): void { helperTarget = target; }

export async function runTestHelper(slot: SlotInfo, ...args: string[]): Promise<string> {
  return slotProgram(slot, 'testHelper', helperTarget, { args, name: `night-helper-${slot.slot}` });
}

export function gitCommit(folder: string): string {
  try { return execFileSync('git', ['-C', folder, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

export function option(args: string[], name: string, fallback?: string): string {
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1] !== undefined) return args[index + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing --${name}`);
}

export function flag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

/** The slot's server container, as slot-server.mts names it (so a check can swap it for one on another database). */
export async function slotServerContainer(slot: SlotInfo): Promise<string> {
  const { readSlotWithOneSite, slotName } = await import(pathToFileURL(join(TOOLS, 'streams', 'slot-server.mts')).href) as typeof import('../../streams/slot-server.mts');
  const { serverContainer } = await import(pathToFileURL(join(TOOLS, 'dev', 'apps.mts')).href) as typeof import('../../dev/apps.mts');
  return serverContainer(slotName({ ...readSlotWithOneSite(slot.folder), slot: slot.slot }));
}
