// node --no-warnings --experimental-strip-types --test streams/tests/slot-sites.test.mts
// A slot with several sites (multi-tenant plan, Phase 9): `database <slot> --sites=platform,acme,birch`, what every
// program then gets, and that a slot without sites runs exactly what it ran before.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS } from '../../dev/apps.mts';
import { containerMailSecrets } from '../slot-mail.mts';
import {
  SCRATCH_SETTINGS, askedFor, databaseCommands, helperArguments, makeDatabase, psqlArguments, readSlot, readSlotWithOneSite,
  runningContainers, schedulerArguments, serverArguments, siteWorker, slotBuildCommand, slotEnvironment, slotFor, workerCommands,
} from '../slot-server.mts';
import type { Slot } from '../slot-server.mts';
import { SITES_FILE, parseSites, readSites, rememberSites } from '../slot-sites.mts';
import { APPS_WITH_SLOTS, commandsOf, everyCommand, slotFolder } from './slot-commands.mts';

const CONTROL_MODE = {
  HONUWARE_TENANT_MODE: 'control', HONUWARE_CONTROL_DB_NAME: 'stream_ky_z_control', HONUWARE_PLATFORM_DOMAIN: 'localhost',
  HONUWARE_SITE_DATABASE_PREFIX: 'stream_ky_z_', HONUWARE_PLATFORM_SITE_KEY: 'platform',
};

function threeSites(folder = slotFolder()): Slot {
  return askedFor(readSlot(folder), ['--sites=platform,acme=Acme Yoga,birch']);
}
function after(args: string[], flag: string): string[] { return args.filter((_, i) => args[i - 1] === flag); }
/** The settings a docker command passes. */
function settings(args: string[]): Record<string, string> {
  return Object.fromEntries(after(args, '-e').map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
}
/** makeDatabase with a stand-in docker: what it ran, `there` being the databases the server says the slot's sites have. */
function made(slot: Slot, there: string[] = []): string[][] {
  const ran: string[][] = [];
  makeDatabase(slot, () => {}, (args) => { ran.push(args); return args.includes('-Atc') ? `${there.join('\n')}\n` : ''; });
  return ran;
}
function dropped(ran: string[][]): string[] {
  return ran.flatMap((c) => c.at(-1)!.match(/(?<=^DROP DATABASE IF EXISTS )\w+/g) ?? []);
}
/** Every database a docker command makes, drops, opens or names in a setting. psql makes and drops them from `postgres`. */
function databasesIn(args: string[]): string[] {
  const env = settings(args);
  return [
    ...(args[0] === 'exec' ? after(args, '-d').filter((d) => d !== 'postgres') : []), // `docker run -d` is something else
    ...args.flatMap((a) => [...a.matchAll(/DATABASE (?:IF EXISTS )?(\w+)/g)].map((m) => m[1])),
    ...args.filter((a) => a.startsWith('--db_name=')).map((a) => a.slice('--db_name='.length)),
    ...[env.HONUWARE_DB_NAME, env.HONUWARE_CONTROL_DB_NAME, env.HONUWARE_SITE_DATABASE_PREFIX].filter((n) => n !== undefined),
  ];
}
/** Gives the slot's Knotty Yoga a site worker. */
function addWorker(folder: string): string {
  const src = join(folder, 'server', 'knottyyoga_server', 'src', 'site_worker');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'CMakeLists.txt'), 'add_executable(\n  knottyyoga_site_worker main.cpp)\n');
  return folder;
}

test("without --sites, every command gives docker word for word what it did before a slot could have several, but for the slot's own address", async () => {
  const before = JSON.parse(readFileSync(new URL('../../tests/fixtures/slot-server-one-site.json', import.meta.url), 'utf8'));
  for (const app of APPS_WITH_SLOTS) {
    const now = await commandsOf(TOOLS, everyCommand(app), app);
    // Since then a slot's emails link to the slot (12/28): two more settings, the last two.
    const address = `http://localhost:${app === 'knottyyoga' ? 4210 : '<port>'}`; // the other has no website, so its UI port is 0: its server's
    const last = before[app].database.at(-1) as string[];
    before[app].database.push(...[['website_address', address], ['website_address_login', `${address}/`]].map(([key, value]) => [...last.slice(0, -2), `--key=${key}`, `--value=${value}`]));
    assert.deepEqual(Object.keys(now), Object.keys(before[app]));
    for (const command of Object.keys(now)) assert.deepEqual(now[command], before[app][command], `${app}: ${command}`);
  }
});

test('with sites, the worker starts and stops with the rest, and every command runs in control mode', async () => {
  const now = await commandsOf(TOOLS, [['build'], ['start'], ['scheduler'], ['worker'], ['helper', '--site=acme', '--command=list_users'], ['stop']], 'knottyyoga', (folder) => {
    addWorker(folder);
    rememberSites(folder, parseSites('platform,acme', 'stream_ky_z'));
  });
  assert.equal(now.build[0].at(-1), 'knottyyoga_site_worker', 'built with the others');
  // Whatever was running goes first; the list of sites is held to the slot's own databases before the worker can add one.
  assert.deepEqual(now.worker.map((c) => c[0]), ['rm', 'exec', 'run']);
  assert.match(now.worker[1].at(-1)!, /^ALTER TABLE tenants .* CHECK \(starts_with\(database_name, 'stream_ky_z_'\)\)$/);
  assert.equal(now.worker[2].at(-1), 'knottyyoga_site_worker');
  for (const command of ['start', 'scheduler', 'worker', 'helper']) assert.equal(settings(now[command].at(-1)!).HONUWARE_TENANT_MODE, 'control', command);
  assert.deepEqual(now.stop, ['wst-worker-ky-z', 'wst-scheduler-ky-z', 'wst-server-ky-z', 'mailpit-z'].map((name) => ['rm', '-f', name]));
});

test('with sites: the same blank database first, then for each site its database, its address and its mail, the platform before the others', () => {
  const slot = askedFor(readSlot(slotFolder()), ['--sites=acme=Acme Yoga,platform']);
  const commands = databaseCommands(slot, {});
  const one = databaseCommands({ ...slot, sites: [] }, {});
  const words = (c: string[]): string[] => (c[0] === 'exec' ? c : c.slice(c.indexOf('bash')));
  assert.deepEqual(commands.slice(0, one.length).map(words), one.map(words));
  // The first site made the list of them; from there on PostgreSQL refuses one whose database isn't the slot's.
  const [held] = commands.splice(one.length + 1, 1);
  assert.deepEqual(after(held, '-d'), ['stream_ky_z_control']);
  assert.match(held.at(-1)!, /^ALTER TABLE tenants .*starts_with\(database_name, 'stream_ky_z_'\)/);
  const each = (commands.length - one.length) / 2;
  for (const [i, key, name] of [[0, 'platform', 'Platform'], [1, 'acme', 'Acme Yoga']] as const) {
    const mine = commands.slice(one.length + i * each, one.length + (i + 1) * each);
    assert.deepEqual(mine[0].slice(-5), ['knottyyoga_database_helper', '--create_tenant', `--site_key=${key}`, `--db_name=stream_ky_z_${key}`, `--display_name=${name}`]);
    // HONUWARE_DB_NAME stays the slot's own: a program that names no site can't reach knottyyoga.
    assert.deepEqual(settings(mine[0]), { ...settings(one[2]), ...CONTROL_MODE });
    assert.equal(settings(mine[0]).HONUWARE_DB_NAME, 'stream_ky_z');
    assert.deepEqual(after(mine[1], '-d'), ['stream_ky_z_control']);
    assert.match(mine[1].at(-1)!, new RegExp(`^INSERT INTO tenant_domains .* '${key}\\.localhost', TRUE, 'platform', 'active' FROM tenants WHERE site_key = '${key}'`));
    const set = Object.fromEntries(mine.slice(2).map((c) => {
      assert.equal(settings(c).HONUWARE_DB_NAME, `stream_ky_z_${key}`);
      assert.equal(c.at(-3), '--command=set_secret');
      return [c.at(-2)!.slice('--key='.length), c.at(-1)!.slice('--value='.length)];
    }));
    assert.deepEqual(set, {
      ...Object.fromEntries(Object.entries(containerMailSecrets('z')).filter(([, v]) => v !== '')), ...SCRATCH_SETTINGS,
      website_address: `${key}.localhost`, website_address_login: `http://${key}.localhost:4210/`,
    });
  }
});

test('the server, scheduler and helper of a slot with sites get control mode and nothing else new; the platform is named only when it is a site', () => {
  const slot = threeSites();
  const one = { ...slot, sites: [] };
  for (const program of [serverArguments, schedulerArguments, (s: Slot, from: NodeJS.ProcessEnv) => helperArguments(s, ['--command=list_users'], from)]) {
    assert.deepEqual(settings(program(slot, {})), { ...settings(program(one, {})), ...CONTROL_MODE });
    assert.deepEqual(program(slot, {}).filter((a) => !Object.keys(CONTROL_MODE).some((k) => a.startsWith(`${k}=`)) && a !== '-e'), program(one, {}).filter((a) => a !== '-e'));
  }
  assert.equal('HONUWARE_PLATFORM_SITE_KEY' in slotEnvironment(askedFor(slot, ['--sites=acme']), {}), false);
  // A setting left in stream.json can't point the slot at another list of sites.
  assert.equal(slotEnvironment({ ...slot, env: { HONUWARE_CONTROL_DB_NAME: 'honuware_control' } }, {}).HONUWARE_CONTROL_DB_NAME, 'stream_ky_z_control');
});

test("the helper runs on a site's database with --site, and refuses a site the slot hasn't got", () => {
  const slot = threeSites();
  const args = helperArguments(slot, ['--site=acme', '--command=list_users'], {});
  assert.equal(settings(args).HONUWARE_DB_NAME, 'stream_ky_z_acme');
  assert.deepEqual(args.slice(-2), ['knottyyoga_test_helper', '--command=list_users'], "--site is this tool's, not the helper's");
  assert.equal(settings(helperArguments(slot, ['--command=list_users'], {})).HONUWARE_DB_NAME, 'stream_ky_z');
  assert.throws(() => helperArguments(slot, ['--site=cedar'], {}), /no site 'cedar': platform, acme, birch/);
  assert.throws(() => helperArguments(slot, ['--site=acme', '--site=birch'], {}), /One --site/);
  assert.throws(() => helperArguments(readSlot(slotFolder()), ['--site=acme'], {}), /without --sites/);
});

test("refuses a site whose name, or whose database's name, can't be used", () => {
  const slot = readSlot(slotFolder());
  const asking = (sites: string) => () => askedFor(slot, [`--sites=${sites}`]);
  for (const bad of ['', 'acme,', 'Acme', 'acme-yoga', 'by-host', 'a_b', "x'; DROP DATABASE stream_ky_b", '../a']) assert.throws(asking(bad), /Refusing the site/, bad);
  assert.throws(asking('control'), /the list of sites/);
  assert.throws(asking('acme,acme'), /twice/);
  assert.throws(asking('acme='), /needs a name/);
  // PostgreSQL keeps 63 characters, and 'stream_ky_z_' is 12 of them.
  assert.equal(askedFor(slot, [`--sites=${'a'.repeat(51)}`]).sites.length, 1);
  assert.throws(asking('a'.repeat(52)), /64 characters/);
  assert.throws(() => askedFor(slot, ['--site=acme']), /only --sites=/);
  assert.throws(() => askedFor(slot, ['--sites=acme', '--sites=birch']), /only --sites=/);
});

test("no command makes, drops or opens a database that isn't the slot's own stream_* one, with sites or without", () => {
  const several = threeSites(addWorker(slotFolder()));
  const one = { ...several, sites: [] };
  const commands = [
    ...databaseCommands(one, {}), serverArguments(one, {}), schedulerArguments(one, {}), helperArguments(one, ['--command=list_users'], {}),
    ...databaseCommands(several, {}, ['stream_ky_z_old']), serverArguments(several, {}), schedulerArguments(several, {}),
    helperArguments(several, ['--command=list_users'], {}), helperArguments(several, ['--site=acme', '--command=list_users'], {}), ...workerCommands(several, {}),
  ];
  for (const c of commands) {
    assert.ok(databasesIn(c).length, `names its database: ${c.join(' ')}`);
    for (const name of databasesIn(c)) assert.match(name, /^stream_ky_z(_|$)/);
  }
  assert.throws(() => databaseCommands(several, {}, ['knottyyoga']), /stream_\*/);
  assert.throws(() => psqlArguments('SELECT 1', 'knottyyoga'), /stream_\*/);
});

test('the slot remembers its sites; made again, it drops every database they had, and without --sites it forgets them', () => {
  const folder = slotFolder();
  execFileSync('git', ['init', '-q', folder]);
  made(threeSites(folder));
  assert.deepEqual(readSlot(folder).sites, [{ key: 'platform', name: 'Platform' }, { key: 'acme', name: 'Acme Yoga' }, { key: 'birch', name: 'Birch' }]);
  assert.deepEqual(runningContainers(readSlot(folder)), ['wst-worker-ky-z', 'wst-scheduler-ky-z', 'wst-server-ky-z']);
  assert.equal(execFileSync('git', ['-C', folder, 'status', '--porcelain', '--', SITES_FILE], { encoding: 'utf8' }), '', 'out of git');
  rememberSites(folder, readSlot(folder).sites);
  assert.equal(readFileSync(join(folder, '.git', 'info', 'exclude'), 'utf8').split(/\r?\n/).filter((l) => l === `/${SITES_FILE}`).length, 1);

  // Birch isn't listed any more, and cedar was added from the console, so only the database server knows of it.
  const there = ['stream_ky_z_acme', 'stream_ky_z_birch', 'stream_ky_z_cedar', 'stream_ky_z_control'];
  const again = made(askedFor(readSlot(folder), ['--sites=acme']), there);
  assert.deepEqual(again[0], ['rm', '-f', 'wst-worker-ky-z'], 'a worker still running could make them again');
  assert.match(again[1].at(-1)!, /starts_with\(datname, 'stream_ky_z_'\)/);
  assert.deepEqual(dropped(again), [...there, 'stream_ky_z']);
  assert.deepEqual(readSlot(folder).sites.map((s) => s.key), ['acme']);

  // A run that stops part-way still knows the slot had sites, so the next one clears up.
  const oneSite = askedFor(readSlot(folder), []);
  assert.throws(() => makeDatabase(oneSite, () => {}, (args) => { if (args.includes('-Atc')) throw new Error('no Postgres'); return ''; }), /no Postgres/);
  assert.ok(existsSync(join(folder, SITES_FILE)));
  assert.deepEqual(dropped(made(oneSite, ['stream_ky_z_acme'])), ['stream_ky_z_acme', 'stream_ky_z']);
  assert.ok(!existsSync(join(folder, SITES_FILE)));
  assert.deepEqual(readSlot(folder).sites, []);
});

test("only the slot's own databases are dropped, whatever the server answers, and a site file with a bad name in it is refused", () => {
  const folder = slotFolder();
  assert.deepEqual(dropped(made(threeSites(folder), ['stream_ky_zb', 'stream_ky_b_acme', 'postgres'])), ['stream_ky_z']);
  writeFileSync(join(folder, SITES_FILE), JSON.stringify({ sites: [{ key: "x' OR 1", name: 'X' }] }));
  assert.throws(() => readSites(folder, 'stream_ky_z'), /`database .*without --sites.*Leave the file/);
});

test("a sites file that can't be read still says the slot had sites: stop stops the worker, and database clears them all up", async () => {
  // Empty: a write cut off. The others: not JSON, no list, and a site no slot can have.
  for (const text of ['', '{"sites":[{"key":', '{}', '{"sites":[{"key":"A_b","name":"X"}]}']) {
    const folder = slotFolder();
    const cutOff = (): void => writeFileSync(join(folder, SITES_FILE), text);
    cutOff();
    // These would need to know which sites.
    for (const command of ['start', 'scheduler', 'worker', 'helper']) assert.throws(() => slotFor(command, folder, []), /can't be read .*Leave the file/, command);

    const there = ['stream_ky_z_acme', 'stream_ky_z_control'];
    const several = made(slotFor('database', folder, ['--sites=birch']), there);
    assert.deepEqual(several[0], ['rm', '-f', 'wst-worker-ky-z'], text);
    assert.deepEqual(dropped(several), [...there, 'stream_ky_z'], text);
    assert.deepEqual(readSlot(folder).sites.map((s) => s.key), ['birch']);

    cutOff();
    const one = made(slotFor('database', folder, []), there);
    assert.deepEqual(one[0], ['rm', '-f', 'wst-worker-ky-z'], text);
    assert.deepEqual(dropped(one), [...there, 'stream_ky_z'], text);
    assert.ok(!existsSync(join(folder, SITES_FILE)));
    assert.deepEqual(readSlot(folder).sites, []);
  }
  const { stop } = await commandsOf(TOOLS, [['stop']], 'knottyyoga', (folder) => writeFileSync(join(folder, SITES_FILE), ''));
  assert.deepEqual(stop, ['wst-worker-ky-z', 'wst-scheduler-ky-z', 'wst-server-ky-z', 'mailpit-z'].map((name) => ['rm', '-f', name]));
});

test('an app whose honuware has no site addresses is told to move its pin', () => {
  const refuse = (args: string[]): string => {
    if (args.at(-1)!.startsWith('INSERT')) throw new Error('ERROR:  relation "tenant_domains" does not exist');
    return '';
  };
  assert.throws(() => makeDatabase(threeSites(), () => {}, refuse), /Move its pin/);
});

test('a replay and the night checks have one site, whatever sites the slot had', async () => {
  const folder = slotFolder();
  rememberSites(folder, parseSites('acme', 'stream_ky_z'));
  assert.equal(readSlot(folder).sites.length, 1);
  assert.deepEqual(slotEnvironment(readSlotWithOneSite(folder), {}), slotEnvironment(readSlot(slotFolder()), {}));
});

test('the site worker runs on a made-up AWS, with no AWS credentials', () => {
  const slot = threeSites(addWorker(slotFolder()));
  const args = workerCommands({ ...slot, env: { ...slot.env, AWS_ACCESS_KEY_ID: 'x', AWS_PROFILE: 'mine' } }, { AWS_SECRET_ACCESS_KEY: 'y' }).at(-1)!;
  assert.equal(args[args.indexOf('--name') + 1], 'wst-worker-ky-z');
  assert.equal(args[1], '-d');
  assert.ok(!args.includes('-p'), 'it opens no port');
  const env = settings(args);
  assert.equal(env.HONUWARE_AWS_STAND_IN, '1');
  assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('AWS_')), []);
  for (const [key, value] of Object.entries(CONTROL_MODE)) assert.equal(env[key], value);
});

test('the site worker is built and started only for a slot with sites, in an app that has one', () => {
  const folder = addWorker(slotFolder());
  assert.equal(siteWorker(readSlot(folder)), 'knottyyoga_site_worker');
  assert.throws(() => workerCommands(readSlot(folder), {}), /has one site/);
  assert.equal(siteWorker(readSlot(slotFolder())), undefined);
  assert.throws(() => workerCommands(threeSites(), {}), /has no site worker/);
  // A checkout from before it has no such target to build, and a slot with one site no use for it.
  const targets = (slot: Slot): string[] => { const { args } = slotBuildCommand(slot); return args.slice(args.indexOf('/tools/build.sh') + 1); };
  const usual = targets(readSlot(slotFolder()));
  assert.deepEqual(targets(readSlot(folder)), usual);
  assert.deepEqual(targets(threeSites()), usual);
  assert.deepEqual(targets(threeSites(folder)), [...usual, 'knottyyoga_site_worker']);
});
