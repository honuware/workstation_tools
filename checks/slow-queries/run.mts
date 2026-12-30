// Night check "slow queries" (plan N7, 6b.5): the ten slowest queries from `pg_stat_statements`.
// The studio's Postgres container doesn't preload the extension (that needs a restart of it), so
// this starts its own, `pgstat-b` (postgres:13.1 with the extension), makes the slot's scratch
// database in it, runs the slot's server against it, plays a fixed workload through the API, reads
// the statistics, and compares them with the last run's snapshot. Everything is removed after.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--rounds 5] [--state <snapshot file>]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '../shared/client.mts';
import { finishNight } from '../shared/night.mts';
import { nightSlot, option, psql, readSlot, slotProgram, useDatabaseTarget, waitForServer } from '../shared/slot.mts';
import { seedWorld, makeWorkshop } from '../shared/world.mts';
import { hasTag, loadRoutes } from '../api-fuzzer/routes.mts';
import { describeStatements, parseStatements, READ_STATEMENTS, slowerThanLast } from './statements.mts';
import type { Statement } from './statements.mts';
import { requirePack } from '../../core/src/packs.ts';

const CONTAINER = 'pgstat-b';
const SERVER = 'night-server-b';
const TARGET = { host: CONTAINER, port: '5432', network: 'knotty-net' };
requirePack('studio-checks', 'checks\\slow-queries');
const args = process.argv.slice(2);
const slot = nightSlot(readSlot(option(args, 'slot')), 'slow-queries');
const rounds = Number(option(args, 'rounds', '5'));
const state = option(args, 'state', join(process.env.LOCALAPPDATA ?? '.', 'workstation_tools', 'night', 'slow-queries.json'));

const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const exec = (sql: string, database = 'postgres') => execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'docker', '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql], { encoding: 'utf8' });

let statements: Statement[] = [];
try { docker('rm', '-f', CONTAINER); } catch { /* none */ }
docker('run', '-d', '--name', CONTAINER, '--network', 'knotty-net', '-e', 'POSTGRES_USER=docker', '-e', 'POSTGRES_PASSWORD=docker', 'postgres:13.1',
  '-c', 'shared_preload_libraries=pg_stat_statements', '-c', 'pg_stat_statements.track=all', '-c', 'max_connections=200');
try { docker('rm', '-f', SERVER); } catch { /* none */ }
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = spawnSync('docker', ['exec', CONTAINER, 'pg_isready', '-U', 'docker'], { encoding: 'utf8' });
    if (ready.status === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
  exec(`CREATE DATABASE ${slot.database}`);
  exec('CREATE EXTENSION IF NOT EXISTS pg_stat_statements', slot.database);
  useDatabaseTarget(TARGET);
  await slotProgram(slot, 'databaseHelper', TARGET, { args: ['--install_schema'], name: 'night-db-b' });
  await slotProgram(slot, 'server', TARGET, { name: SERVER, detached: true });
  await waitForServer(slot.baseUrl);

  const world = await seedWorld(slot, { members: 3, container: CONTAINER });
  await makeWorkshop(world, 'Slow query workload', 12, 4500);
  const routes = loadRoutes().filter((route) => route.method === 'GET' && !hasTag(route.rule));
  exec('SELECT pg_stat_statements_reset()', slot.database);
  const clients: [Client, string][] = [[new Client(slot.baseUrl), 'kPublicAccess'], [world.member, 'kSignedInAccess'], [world.admin, 'kAdminAccess']];
  let requests = 0;
  for (let round = 0; round < rounds; round++) {
    for (const [client, access] of clients) {
      for (const route of routes) {
        if (access === 'kPublicAccess' && route.access !== 'kPublicAccess') continue;
        if (access === 'kSignedInAccess' && route.access === 'kAdminAccess') continue;
        await client.get(route.rule, { timeoutMs: 30000 }); requests++;
      }
    }
  }
  console.log(`Workload: ${requests} requests in ${rounds} rounds.`);
  statements = parseStatements(psql(slot.database, `${READ_STATEMENTS};`, CONTAINER));
} finally {
  for (const name of [SERVER, CONTAINER]) { try { docker('rm', '-f', name); } catch { /* gone */ } }
}

const last: Statement[] = existsSync(state) ? (JSON.parse(readFileSync(state, 'utf8')) as { statements: Statement[] }).statements : [];
const changes = slowerThanLast(statements, last);
statements.forEach((statement, index) => console.log(`${index + 1}. ${statement.meanMs} ms avg, ${statement.calls} calls, ${statement.rows} rows: ${statement.query.slice(0, 160)}`));
for (const change of changes) console.log(`SLOWER ${change.percent}% (${change.was} -> ${change.now} ms): ${change.query.slice(0, 160)}`);
mkdirSync(dirname(state), { recursive: true });
writeFileSync(state, JSON.stringify({ at: new Date().toISOString(), statements }, null, 2));
finishNight(changes.length ? 'failed' : 'passed', describeStatements(statements, changes, last.length > 0));
