// node --no-warnings --experimental-strip-types --test streams/tests/slot-server.test.mts
// A slot's server in a container (plan 6e.3): its programs run from the slot's own Linux volume,
// on the shared network, published on 127.0.0.1 at the slot's port; only stream_* databases.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usualCpus } from '../../dev/apps.mts';
import { buildCommand } from '../../dev/docker.mts';
import { buildPrograms, builtArguments, databaseCommands, helperArguments, makeDatabase, psqlArguments, readSlot, schedulerArguments, serverArguments, slotEnvironment, slotUrl, sourceKey, assertStreamDatabase, SCRATCH_SETTINGS } from '../slot-server.mts';
import { containerMailSecrets, mailNetwork, runArguments } from '../slot-mail.mts';
import { moduleUrl, withFakeDocker } from './fake-docker.mts';

function slotFolder(extra: Record<string, unknown> = {}): string {
  const folder = mkdtempSync(join(tmpdir(), 'slot-'));
  writeFileSync(join(folder, 'stream.json'), JSON.stringify({
    name: 'a', slot: 'a', repo: 'knottyyoga', priority: 3, honuwareCoDev: false,
    repos: { knottyyoga: 'C:\\Users\\mason\\wt\\ky\\a' },
    linuxVolumes: { 'knottyyoga-pinned': 'knottyyoga-linux-build-pinned-a', 'knottyyoga-codev': 'knottyyoga-linux-build-a' },
    server: { port: 18180, bindAddress: '127.0.0.1', database: 'stream_ky_a' },
    env: { PORT: '18180', HONUWARE_BIND_ADDRESS: '127.0.0.1', HONUWARE_DB_NAME: 'stream_ky_a' },
    ui: { port: 4210, walkthroughPort: 4310 },
    ...extra,
  }));
  return folder;
}
function after(args: string[], flag: string): string[] { return args.filter((_, i) => args[i - 1] === flag); }

test('reads the slot: its port, database and the Linux volume its gate built (pinned, or co-dev)', () => {
  const slot = readSlot(slotFolder());
  assert.equal(slot.port, 18180);
  assert.equal(slot.database, 'stream_ky_a');
  assert.equal(slot.volume, 'knottyyoga-linux-build-pinned-a');
  const repos = { server_components: 'C:\\wt\\hw\\a' };
  const coDev = readSlot(slotFolder({ honuwareCoDev: true, repos }));
  assert.equal(coDev.volume, 'knottyyoga-linux-build-a');
  // Its programs build with the library's checkout (12/16: it wasn't mounted).
  assert.ok(buildCommand(coDev.app, coDev.folder, coDev.volume, coDev.honuware).args.some((a) => /hw\/a:\/honuware/.test(a)));
  assert.equal(slot.honuware, undefined);
  assert.throws(() => readSlot(slotFolder({ honuwareCoDev: true, repos: {} })), /no repos\.server_components/);
});

test("its builds wait in the queue at its item's priority", () => {
  assert.equal(readSlot(slotFolder()).priority, 3);
  assert.equal(readSlot(slotFolder({ priority: 1 })).priority, 1);
  assert.equal(readSlot(slotFolder({ priority: 0 })).priority, 3);
});

/** A slot's own build, through the real queue with jobs in `taken` lanes: the docker command it ran, or '' when it was still waiting after 20 seconds. */
async function builtBeside(taken: number[], which: 'server' | 'app', extra: Record<string, unknown>): Promise<string> {
  const state = mkdtempSync(join(tmpdir(), 'slot-queue-'));
  mkdirSync(join(state, 'queue'));
  for (const lane of taken) {
    writeFileSync(join(state, 'queue', lane === 1 ? 'running.json' : `running-${lane}.json`), JSON.stringify({ job: `gate${lane}-linux`, stream: 'o', priority: 3, pid: process.pid, since: new Date().toISOString() }));
  }
  const folder = slotFolder(which === 'app' ? { repo: 'creator_studio', linuxVolumes: { creator_app: 'cs-n' }, ...extra } : extra);
  const script = which === 'app'
    ? `const { buildApp, readAppSlot } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot-app.mts'))}); await buildApp(readAppSlot(process.argv[2]));`
    : `const { buildPrograms, readSlot } = await import(${JSON.stringify(moduleUrl(import.meta.dirname, '..', 'slot-server.mts'))}); await buildPrograms(readSlot(process.argv[2]));`;
  const { commands, output } = await withFakeDocker(`setTimeout(() => process.exit(9), 20_000).unref();\n${script}`, [folder], { WORKSTATION_TOOLS_STATE: state, WST_QUEUE_QUIET: '1', WST_QUEUE_LANES: '' });
  assert.ok(commands.length || /Queued behind/.test(output), output);
  return commands.find((c) => c[0] === 'run')?.join(' ') ?? '';
}

test("a slot's own build on a machine at home takes the third lane its gates have, and that lane's processors", async () => {
  const heavyJobs = { lanes: 3, cpusEach: 10 };
  const server = await builtBeside([1, 2], 'server', { heavyJobs });
  assert.match(server, /--cpuset-cpus=20-29 -e JOBS=10 /);
  const app = await builtBeside([1, 2], 'app', { heavyJobs });
  assert.match(app, /--cpuset-cpus=20-29 [^]*cmake --build \/build -j 10 /);
  // With a gate in the third lane only, the first is free.
  assert.match(await builtBeside([3], 'server', { heavyJobs }), /--cpuset-cpus=0-9 -e JOBS=10 /);
});

test("a slot's build elsewhere keeps the usual processors, whichever lane it has", async () => {
  assert.match(await builtBeside([1], 'server', {}), new RegExp(`--cpuset-cpus=0-${usualCpus() - 1} -e JOBS=${usualCpus()} `));
});

test('the server listens on every address inside its container; Docker publishes it on 127.0.0.1 at the slot\'s port', () => {
  const args = serverArguments(readSlot(slotFolder()), {});
  assert.equal(args[1], '-d');
  assert.equal(args[args.indexOf('--name') + 1], 'wst-server-ky-a');
  assert.deepEqual(after(args, '--network'), ['knotty-net']);
  assert.deepEqual(after(args, '-p'), ['127.0.0.1:18180:18180']);
  const env = after(args, '-e');
  assert.ok(env.includes('HONUWARE_BIND_ADDRESS=0.0.0.0') && !env.includes('HONUWARE_BIND_ADDRESS=127.0.0.1'));
  assert.ok(env.includes('PORT=18180') && env.includes('HONUWARE_DB_NAME=stream_ky_a') && env.includes('HONUWARE_DB_HOST=postgresql'));
  assert.ok(args.includes('knottyyoga-linux-build-pinned-a:/build'));
  assert.deepEqual(args.slice(-3), ['bash', '/tools/run.sh', 'knottyyoga_the_server']);
  assert.ok(args.includes('--memory=2g'), 'inside D2\'s caps beside a 6 GB Linux job');
});

test('a test clock the caller sets is passed on to every program; nothing else from the caller is', () => {
  const slot = readSlot(slotFolder());
  const from = { HONUWARE_TEST_CLOCK: '2027-03-14T01:59:00-08:00', HONUWARE_SECRET_KEY: 'mine' };
  assert.equal(slotEnvironment(slot, from).HONUWARE_TEST_CLOCK, '2027-03-14T01:59:00-08:00');
  assert.equal(slotEnvironment(slot, from).HONUWARE_SECRET_KEY, undefined);
  assert.ok(after(serverArguments(slot, from), '-e').includes('HONUWARE_TEST_CLOCK=2027-03-14T01:59:00-08:00'));
});

test('the database: dropped and made again by name (stream_* only), --install_schema, then mail pointed at the slot\'s Mailpit by its container name', () => {
  const commands = databaseCommands(readSlot(slotFolder()), {});
  assert.deepEqual(commands[0].slice(-1), ['DROP DATABASE IF EXISTS stream_ky_a WITH (FORCE)']);
  assert.deepEqual(commands[1].slice(-1), ['CREATE DATABASE stream_ky_a']);
  assert.deepEqual(commands[2].slice(-2), ['knottyyoga_database_helper', '--install_schema']);
  assert.ok(!commands.flat().includes('--recreate_database'), 'never: it drops "knottyyoga", yours');
  const secrets = commands.slice(3).map((c) => c.slice(-3));
  assert.deepEqual(secrets.map((s) => s[1]), [...Object.entries({ ...containerMailSecrets('a'), ...SCRATCH_SETTINGS }).filter(([, v]) => v !== '').map(([k]) => k), 'website_address', 'website_address_login'].map((k) => `--key=${k}`), 'an empty value is left out: the helper refuses one');
  assert.ok(!secrets.some((s) => s[2] === '--value='));
  assert.ok(secrets.some((s) => s[2] === '--value=mailpit-a') && secrets.some((s) => s[2] === '--value=1025'));
  for (const c of commands.slice(2)) assert.ok(after(c, '-e').includes('HONUWARE_DB_NAME=stream_ky_a'));
});

test('refuses any database that isn\'t a stream_* one (D8)', () => {
  assert.throws(() => assertStreamDatabase('knottyyoga'), /stream_\*/);
  assert.throws(() => assertStreamDatabase('stream_a; DROP DATABASE knottyyoga'), /stream_\*/);
  assert.throws(() => readSlot(slotFolder({ server: { port: 18180, database: 'knottyyoga' } })), /stream_\*/);
});

test('the scheduler signs in to the slot\'s server by its container name; the helper runs on the slot\'s database', () => {
  const slot = readSlot(slotFolder());
  const scheduler = schedulerArguments(slot, {});
  assert.deepEqual(scheduler.slice(-2), ['knottyyoga_helper', '--server_url=http://wst-server-ky-a:18180']);
  const helper = helperArguments(slot, ['--command=set_secret', '--key=k', '--value=v'], {});
  assert.deepEqual(helper.slice(-4), ['knottyyoga_test_helper', '--command=set_secret', '--key=k', '--value=v']);
  assert.equal(helper[1], '--rm');
});

test("the test helper isn't started without a --command: it would sit in its menu and hold the build queue", () => {
  const slot = readSlot(slotFolder());
  assert.throws(() => helperArguments(slot, ['seed_helpdesk_studio'], {}), /--command=seed_helpdesk_studio, not seed_helpdesk_studio/);
  for (const args of [[], ['--command='], ['--command'], ['--command', '--key=k'], ['--repl']]) assert.throws(() => helperArguments(slot, args, {}), /needs --command=<name>/, args.join(' '));
  assert.deepEqual(helperArguments(slot, ['--command', 'list_users'], {}).slice(-2), ['--command', 'list_users']);
});

test('the slot\'s Mailpit joins the shared network, so the server reaches it as mailpit-<slot>:1025', () => {
  assert.deepEqual(after(runArguments('a'), '--network'), ['knotty-net']);
  assert.deepEqual(after(runArguments('a'), '-p'), ['127.0.0.1:21125:1025', '127.0.0.1:28125:8025']);
  assert.equal(containerMailSecrets('b').mail_server_name, 'mailpit-b');
});

test("the creator app's demo site: its own image and volume names, its made-up accounts after the schema, and no scheduler", () => {
  const slot = readSlot(slotFolder({
    repo: 'creator_studio', linuxVolumes: { 'creator-server-pinned': 'creator-studio-server-linux-build-pinned-a', 'creator-server-codev': 'creator-studio-server-linux-build-a' },
    server: { port: 18182, bindAddress: '127.0.0.1', database: 'stream_cs_a' },
  }));
  assert.equal(slot.volume, 'creator-studio-server-linux-build-pinned-a');
  const commands = databaseCommands(slot, {});
  assert.deepEqual(commands.slice(2, 4).map((c) => c.slice(-2)), [['creator_database_helper', '--install_schema'], ['creator_database_helper', '--populate_sample_data']]);
  const build = buildCommand(slot.app, slot.folder, slot.volume).args;
  // The image its server gate uses on a cloud host. A host has CommunityFinder's only with a slot of its (12/23: W6's replays found none).
  assert.equal(build[build.indexOf('bash') - 1], 'knottyyoga_build:latest');
  assert.deepEqual(build.slice(-5), ['cs_build', 'creator_server_tests', 'creator_database_helper', 'creator_test_helper', 'creator_server']);
});

test("links in a slot's emails open the slot, at the address its walkthroughs use, and never the live site the schema names (12/25)", () => {
  const slot = readSlot(slotFolder());
  assert.equal(slotUrl(slot), 'http://localhost:4210');
  const commands = databaseCommands(slot, {});
  const valuesOf = (key: string): string[] => commands.filter((c) => c.at(-2) === `--key=${key}`).map((c) => c.at(-1)!);
  // An email adds its path to the first with a slash of its own, and to the second without one.
  assert.deepEqual(valuesOf('website_address'), ['--value=http://localhost:4210']);
  assert.deepEqual(valuesOf('website_address_login'), ['--value=http://localhost:4210/']);
  // After the schema, which writes the live site's.
  assert.ok(commands.findIndex((c) => c.includes('--install_schema')) < commands.findIndex((c) => c.includes('--key=website_address')));
  const said: string[] = [];
  makeDatabase(slot, (line) => said.push(line), () => '');
  assert.ok(said.includes('stream_ky_a: blank, with its schema; its mail goes to mailpit-a, with links to http://localhost:4210.'), said.join('\n'));
});

test("a slot whose repo has no website, UI port 0 in its stream.json, links to its server's port, never to port 0", () => {
  const server = { port: 20082, bindAddress: '127.0.0.1', database: 'stream_cs_t' };
  const linuxVolumes = { 'creator-server-pinned': 'creator-studio-server-linux-build-pinned-t' };
  for (const ui of [{ port: 0, walkthroughPort: 0 }, undefined]) {
    const slot = readSlot(slotFolder({ slot: 't', repo: 'creator_studio', linuxVolumes, server, ui }));
    assert.equal(slotUrl(slot), 'http://localhost:20082');
    const values = databaseCommands(slot, {}).map((c) => c.slice(-2)).filter(([key]) => key.startsWith('--key=website_address'));
    assert.deepEqual(values, [['--key=website_address', '--value=http://localhost:20082'], ['--key=website_address_login', '--value=http://localhost:20082/']]);
  }
});

test('a slot\'s blank database takes the short passwords walkthroughs sign up with (12/24)', () => {
  const commands = databaseCommands(readSlot(slotFolder()), {});
  const set = commands.filter((c) => c.includes('--command=set_secret')).map((c) => c.slice(-2));
  assert.ok(set.some(([k, v]) => k === '--key=auth_password_min_length' && v === '--value=1'));
  assert.ok(set.some(([k, v]) => k === '--key=auth_password_check_leaked' && v === '--value=false'));
  // After the schema: there is no table for them before it.
  assert.ok(commands.findIndex((c) => c.includes('--install_schema')) < commands.findIndex((c) => c.includes('--key=auth_password_min_length')));
});

/** buildPrograms with a stand-in docker and queue: what it did, in order. `answer` is built.sh's to `check`. */
async function built(keys: (string | undefined)[], answer: string | Error, build?: Error): Promise<string[]> {
  const did: string[] = [];
  const run = (args: string[]): string => {
    const action = args.includes('/tools/built.sh') ? args[args.indexOf('/tools/built.sh') + 1] : 'build';
    did.push(action === 'stamp' ? `stamp ${args[args.indexOf('stamp') + 1]}` : action);
    if (action === 'check') { if (answer instanceof Error) throw answer; return answer; }
    if (action === 'build' && build) throw build;
    return '';
  };
  const enter = async () => { did.push('queue'); return { release: async () => { did.push('release'); } }; };
  await buildPrograms(readSlot(slotFolder()), () => undefined, run, enter, () => (keys.length > 1 ? keys.shift() : keys[0])).catch((e: Error) => did.push(e.message));
  return did;
}

test('a slot whose volume still holds the programs of this code neither builds nor waits in the queue (12/30: 17 waits, up to 16 minutes each)', async () => {
  assert.deepEqual(await built(['k1'], 'STILL-BUILT k1\n'), ['check']);
});

test('anything else builds, in the queue: another key, no answer, an error, or code that no key can be given for', async () => {
  const builds = ['check', 'queue', 'build', 'stamp k1', 'release'];
  assert.deepEqual(await built(['k1'], 'STILL-BUILT k0'), builds);
  assert.deepEqual(await built(['k1'], ''), builds);
  assert.deepEqual(await built(['k1'], new Error('no such volume')), builds);
  assert.deepEqual(await built([undefined], 'STILL-BUILT undefined'), ['queue', 'build', 'release']);
});

test('a build that failed, or whose code changed while it ran, is not written down as built', async () => {
  assert.deepEqual(await built(['k1'], '', new Error('it failed')), ['check', 'queue', 'build', 'release', 'it failed']);
  assert.deepEqual(await built(['k1', 'k1', 'k2'], ''), ['check', 'queue', 'build', 'release']);
  assert.deepEqual(await built(['k1', 'k2', 'k2'], ''), ['check', 'queue', 'build', 'stamp k2', 'release'], 'changed during the wait: what was built is the new code');
});

test('the key goes by the committed server code and the image; uncommitted or untracked server code, co-dev or no git gives none', () => {
  const folder = slotFolder();
  const slot = readSlot(folder);
  const key = (image = 'sha256:1') => sourceKey(slot, () => image);
  assert.equal(key(), undefined, 'no git');
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  mkdirSync(join(folder, 'server'));
  writeFileSync(join(folder, 'server', 'a.cpp'), 'one\n');
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'one');
  const first = key();
  assert.ok(first);
  writeFileSync(join(folder, 'page.ts'), 'ui\n');
  assert.equal(key(), first, 'only the server is built');
  assert.notEqual(key('sha256:2'), first);
  assert.equal(key(''), undefined);
  writeFileSync(join(folder, 'server', 'b.cpp'), 'two\n');
  assert.equal(key(), undefined, 'an untracked file');
  git('add', 'server'); git('commit', '-qm', 'two');
  assert.ok(key() && key() !== first);
  writeFileSync(join(folder, 'server', 'a.cpp'), 'changed\n');
  assert.equal(key(), undefined, 'an uncommitted change');
  assert.equal(sourceKey({ ...slot, honuware: 'C:\\wt\\hw\\a' }, () => 'sha256:1'), undefined);
});

test('built.sh is asked about every program the build makes, on the slot\'s own volume, which a check only reads', () => {
  const slot = readSlot(slotFolder());
  const { args } = buildCommand(slot.app, slot.folder, slot.volume);
  const programs = args.slice(args.indexOf('/tools/build.sh') + 2);
  assert.ok(programs.includes('knottyyoga_the_server'));
  const check = builtArguments(slot, 'check', 'k1');
  assert.deepEqual(check.slice(check.indexOf('/tools/built.sh')), ['/tools/built.sh', 'check', 'k1', ...programs]);
  assert.ok(check.includes('knottyyoga-linux-build-pinned-a:/build:ro'));
  assert.ok(builtArguments(slot, 'stamp', 'k1').includes('knottyyoga-linux-build-pinned-a:/build'));
});

test("a slot's programs, its Mailpit and its SQL use the Postgres and the network of owner.config, whoever's it is", () => {
  const before = process.env.WST_OWNER_CONFIG!;
  const folder = mkdtempSync(join(tmpdir(), 'other-owner-'));
  try {
    process.env.WST_OWNER_CONFIG = join(folder, 'owner.config');
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...JSON.parse(readFileSync(before, 'utf8')), test_database: { network: 'shop-net', container: 'shop-postgres', host: 'shop-db', image: 'postgres:17' } }));
    const slot = readSlot(slotFolder());
    for (const args of [serverArguments(slot), schedulerArguments(slot), helperArguments(slot, ['--command=x'])]) {
      assert.deepEqual(after(args, '--network'), ['shop-net']);
      assert.ok(args.includes('HONUWARE_DB_HOST=shop-db'), args.join(' '));
    }
    assert.equal(mailNetwork(), 'shop-net');
    assert.deepEqual(after(runArguments('a'), '--network'), ['shop-net']);
    assert.deepEqual(psqlArguments('SELECT 1').slice(0, 3), ['exec', 'shop-postgres', 'psql']);
  } finally {
    process.env.WST_OWNER_CONFIG = before;
    rmSync(folder, { recursive: true, force: true });
  }
});
