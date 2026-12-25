// The sites of a slot that runs several (multi-tenant plan, Phase 9): their names, databases and addresses, and
// the file that remembers them. Nothing here runs docker: slot-server.mts does.
//
// A slot's server normally has one site, on `stream_ky_a`. With `--sites=platform,acme` it runs in honuware's
// control mode: that database stays, `stream_ky_a_control` lists the sites, and each site has its own
// (`stream_ky_a_acme`) and the address `acme.localhost`, which Chromium sends to this machine by itself.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Beside stream.json in the slot's folder, and out of git the same way. Its shape: {"sites":[{"key":"acme","name":"Acme Yoga"}]}. */
export const SITES_FILE = 'stream-sites.json';
/** The site whose key is this is the platform's own (HONUWARE_PLATFORM_SITE_KEY). */
export const PLATFORM_SITE = 'platform';
export const SITES_DOMAIN = 'localhost';
/** What a new site's database is called from, for an app that adds sites itself. Not trusted: ownDatabasesSql is what holds it to that. */
export const DATABASE_PREFIX_VARIABLE = 'HONUWARE_SITE_DATABASE_PREFIX';
const CONTROL = 'control';
/** PostgreSQL cuts a longer name short without an error, so two sites could become one database. */
const LONGEST_NAME = 63;

export interface Site { key: string; name: string }

/** A slot may only use, and drop, its own stream_* database (D8). */
export function assertStreamDatabase(name: string): void {
  if (!/^stream_[a-z0-9_]+$/.test(name)) throw new Error(`Refusing '${name}': a slot may only use its own stream_* database (D8).`);
  if (name.length > LONGEST_NAME) throw new Error(`Refusing '${name}': it's ${name.length} characters, and PostgreSQL keeps only ${LONGEST_NAME}.`);
}

/** `platform,acme=Acme Yoga`: a key each, and a studio name where the key's own won't do. The platform comes first, as other sites may copy from it. */
export function parseSites(text: string, database: string): Site[] {
  return checkSites(text.split(',').map((part) => {
    const [key, ...name] = part.split('=');
    return { key: key.trim(), name: name.length ? name.join('=').trim() : key.trim().replace(/^./, (c) => c.toUpperCase()) };
  }), database);
}

function checkSites(sites: Site[], database: string): Site[] {
  for (const { key, name } of sites) {
    if (!/^[a-z0-9]+$/.test(key)) throw new Error(`Refusing the site '${key}': a slot's site is lower-case letters and digits, as it's part of its database's name.`);
    if (key === CONTROL) throw new Error(`Refusing the site '${key}': ${siteDatabase(database, key)} is the list of sites.`);
    if (!name || /[\x00-\x1f]/.test(name)) throw new Error(`The site '${key}' needs a name on one line.`);
    siteDatabase(database, key);
  }
  if (new Set(sites.map((s) => s.key)).size !== sites.length) throw new Error(`A site is listed twice: ${sites.map((s) => s.key).join(', ')}.`);
  return [...sites.filter((s) => s.key === PLATFORM_SITE), ...sites.filter((s) => s.key !== PLATFORM_SITE)];
}

export function siteDatabase(database: string, key: string): string {
  const name = `${database}_${key}`;
  assertStreamDatabase(name);
  return name;
}

export function controlDatabase(database: string): string {
  return siteDatabase(database, CONTROL);
}

export function siteDomain(key: string): string {
  return `${key}.${SITES_DOMAIN}`;
}

/** Control mode, for every program of a slot with sites; nothing for a slot without. */
export function sitesEnvironment(database: string, sites: Site[]): Record<string, string> {
  if (!sites.length) return {};
  return {
    HONUWARE_TENANT_MODE: 'control',
    HONUWARE_CONTROL_DB_NAME: controlDatabase(database),
    HONUWARE_PLATFORM_DOMAIN: SITES_DOMAIN,
    [DATABASE_PREFIX_VARIABLE]: `${database}_`,
    ...(sites.some((s) => s.key === PLATFORM_SITE) ? { HONUWARE_PLATFORM_SITE_KEY: PLATFORM_SITE } : {}),
  };
}

/** Gives a site its address, active and primary. An app whose --create_tenant does it already is left with the same row. */
export function siteDomainSql(key: string): string {
  return `INSERT INTO tenant_domains (tenant_id, domain, is_primary, dns_mode, status) SELECT id, '${siteDomain(key)}', TRUE, 'platform', 'active' FROM tenants WHERE site_key = '${key}'`
    + " ON CONFLICT (domain) DO UPDATE SET is_primary = TRUE, dns_mode = 'platform', status = 'active'";
}

/**
 * PostgreSQL then refuses a site whose database isn't the slot's own, whichever program adds it. honuware writes a
 * site's row before it creates the database, and opens only databases that have a row, so no other is made, dropped or
 * opened (D8). Safe to run again.
 */
export function ownDatabasesSql(database: string): string {
  assertStreamDatabase(database);
  return `ALTER TABLE tenants DROP CONSTRAINT IF EXISTS slot_own_databases_only, ADD CONSTRAINT slot_own_databases_only CHECK (starts_with(database_name, '${database}_'))`;
}

/** Every database this slot's sites have had, listed or not: those whose name starts with the slot's own and an underscore. */
export function siteDatabasesSql(database: string): string {
  assertStreamDatabase(database);
  return `SELECT datname FROM pg_database WHERE starts_with(datname, '${database}_') ORDER BY datname`;
}

export function siteDatabasesFrom(output: string, database: string): string[] {
  const names = output.split(/\r?\n/).map((line) => line.trim()).filter((name) => name.startsWith(`${database}_`));
  names.forEach(assertStreamDatabase);
  return names;
}

/** Whether the slot has sites, or had them: true too for a file that can't be read. */
export function hasSitesFile(folder: string): boolean {
  return existsSync(join(folder, SITES_FILE));
}

export function readSites(folder: string, database: string): Site[] {
  if (!hasSitesFile(folder)) return [];
  const file = join(folder, SITES_FILE);
  try {
    const { sites } = JSON.parse(readFileSync(file, 'utf8')) as { sites: Site[] };
    return checkSites(sites, database);
  } catch (error) {
    throw new Error(`${file} can't be read (${(error as Error).message}). Make the slot's database again: \`database <slot folder>\`, with --sites for several sites or without --sites for one. Leave the file there until then: it's how the slot's earlier sites are known to need clearing up.`);
  }
}

export function rememberSites(folder: string, sites: Site[]): void {
  excludeFromGit(folder);
  writeFileSync(join(folder, SITES_FILE), JSON.stringify({ sites }, null, 2) + '\n');
}

export function forgetSites(folder: string): void {
  rmSync(join(folder, SITES_FILE), { force: true });
}

/** In the repo's info/exclude, where the kernel puts stream.json, so a stage's `git status` never shows it. */
function excludeFromGit(folder: string): void {
  const found = spawnSync('git', ['-C', folder, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (found.status !== 0) return;
  const exclude = join(resolve(folder, found.stdout.trim()), 'info', 'exclude');
  const had = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (had.split(/\r?\n/).includes(`/${SITES_FILE}`)) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `${had && !had.endsWith('\n') ? '\n' : ''}/${SITES_FILE}\n`);
}
