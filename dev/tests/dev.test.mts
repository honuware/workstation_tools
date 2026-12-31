// node --no-warnings --experimental-strip-types --test dev/tests/dev.test.mts
// `wst dev` (plan 6e.4): the docker command built for each part and app; CommunityFinder's db runs
// both steps in order; no secret appears in a printed command or in a program's output;
// --local-honuware uses its own volume; and it refuses a slot.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS, appByName, appByRepo, cpusFor, devVolume, programs } from '../apps.mts';
import { formatCommand, gtestFilter } from '../docker.mts';
import { PRIORITY, USAGE, parseArgs, planSteps, refuseInStream, usageText } from '../dev.mts';
import type { Step } from '../dev.mts';
import { enterQueue, holderArgs } from '../queue.mts';
import { programEnvironment, readTestKeys, redact, secretValues, targetMatches } from '../secrets.mts';

const DEV = fileURLToPath(new URL('../dev.mts', import.meta.url));
const SECRET_MAIL = 'abcd efgh ijkl mnop';
const SECRET_SCHEDULER = 'sched-secret-9f8e7d';
const DEFAULTS = {
  _comment: 'notes',
  all: { env: { HONUWARE_DB_HOST: 'localhost', HONUWARE_DB_PORT: '5432', HONUWARE_DB_USER: 'docker', HONUWARE_DB_PASSWORD: 'docker', HONUWARE_DB_SSLMODE: 'disable', SCHEDULER_SERVICE_ACCOUNT_PASSWORD: SECRET_SCHEDULER } },
  targets: {
    '*database_helper.exe*': { args: ['--recreate_database'], env: { HONUWARE_ALLOW_DESTRUCTIVE: '1', HONUWARE_MAIL_APP_PASSWORD: SECRET_MAIL } },
    _comment_scheduler_url: 'a note',
    '*tests.exe*': { args: ['--gtest_filter=*'] },
  },
};
const SQUARE = { payment_square_test_access_token: 'square-token-1a2b3c', payment_square_test_application_id: 'sandbox-app-4d5e6f', payment_square_test_location_id: 'LOCATION7G8H' };
const context = { launchDefaults: DEFAULTS, testKeys: SQUARE };
/** app_secret_values.cpp as knottyyoga writes it: the token in a constant, the other two where they're added. */
const SECRET_VALUES = `#ifdef _DEBUG
inline constexpr std::string_view kSquareAccessTokenValue = "${SQUARE.payment_square_test_access_token}";
#else
inline constexpr std::string_view kSquareAccessTokenValue = "";
#endif
        addSecret(Payments::KeySecretName(squareTest, Payments::KeyField::SquareAccessToken),
                  kSquareAccessTokenValue);
        addSecret(Payments::KeySecretName(squareTest, Payments::KeyField::SquareApplicationId),
                  "${SQUARE.payment_square_test_application_id}");
        addSecret(Payments::KeySecretName(squareTest, Payments::KeyField::SquareLocationId),
                  "${SQUARE.payment_square_test_location_id}");
        {Payments::KeySecretName(squareTest, Payments::KeyField::SquareLocationId), ""},
`;
function writeSecretValues(repo: string, text = SECRET_VALUES): void {
  const folder = join(repo, 'server', 'knottyyoga_server', 'src', 'business_logic');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'app_secret_values.cpp'), text);
}

function dockerSteps(steps: Step[]) {
  return steps.filter((s): s is Extract<Step, { kind: 'docker' }> => s.kind === 'docker');
}
function plan(argv: string[]) { return planSteps(parseArgs(argv), context); }
function after(args: string[], flag: string): string[] { return args.filter((_, i) => args[i - 1] === flag); }

test('wst dev with no arguments lists every command with one line on what it does', () => {
  const text = usageText();
  for (const part of ['build', 'db', 'test [filter]', 'helper [args...]', 'server', 'stop', 'logs [--follow]']) assert.ok(text.includes(`wst dev <app> ${part}`), part);
  assert.ok(text.includes('wst dev honuware test'));
  assert.ok(text.includes('--local-honuware'));
  assert.equal(USAGE.length, 8);
  const run = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', DEV], { encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /wst dev <app> build/);
});

test('build: every program in one container, from your checkout, in <app>-linux-build-dev, after stopping a running server', () => {
  for (const app of Object.values(APPS)) {
    const steps = dockerSteps(plan([app.name, 'build']));
    assert.deepEqual(steps[0].command.args, ['rm', '-f', `wst-server-${app.name}`]);
    assert.equal(steps[0].mayFail, true);
    const args = steps[1].command.args;
    assert.equal(steps[1].queue, `dev-${app.name}-build`);
    assert.ok(args.includes(`C:/Users/mason/source/repos/${app.name}/server:/src`));
    assert.ok(args.includes(`${app.name}-linux-build-dev:/build`));
    assert.ok(args.includes('honuware-conan2:/root/.conan2'));
    assert.ok(args.includes('wst-ccache:/ccache'));
    assert.ok(!args.some((a) => a.includes(':/honuware')), 'the pinned honuware, like your Windows tree');
    assert.deepEqual(args.slice(args.indexOf(app.image)), [app.image, 'bash', '/tools/build.sh', app.buildFunction, ...programs(app)]);
    // An app with no scheduler (creator_studio's is '') builds the other four, and never a program with no name.
    const named = [app.databaseHelper, app.scheduler, app.server, app.testHelper, app.tests].filter((name) => name !== '');
    assert.deepEqual(programs(app).slice().sort(), named.sort());
    assert.ok(!args.includes(''), `${app.name}: no empty program name reaches build.sh`);
  }
  assert.equal(APPS.creator_studio.scheduler, '');
  assert.equal(programs(APPS.creator_studio).length, 4);
  assert.equal(programs(APPS.knottyyoga).length, 5);
});

test('db: knottyyoga runs --recreate_database, then sets Square\'s test keys; CommunityFinder runs --recreate_database, then --populate_sample_data', () => {
  const ky = dockerSteps(plan(['knottyyoga', 'db']));
  assert.equal(ky.length, 4);
  assert.deepEqual(ky[0].command.args.slice(-4), ['bash', '/tools/run.sh', 'knottyyoga_database_helper', '--recreate_database']);
  const cf = dockerSteps(plan(['communityfinder', 'db']));
  assert.deepEqual(cf.map((s) => s.command.args.slice(-2)), [
    ['communityfinder_database_helper', '--recreate_database'],
    ['communityfinder_database_helper', '--populate_sample_data'],
  ]);
  Object.entries(SQUARE).forEach(([name, value], i) => {
    const { args, env, what } = ky[i + 1].command;
    assert.deepEqual(args.slice(-5), ['knottyyoga_test_helper', '--nosend_real_email', '--command=set_secret', `--key=${name}`, '--value=@env:WST_TEST_SECRET']);
    assert.ok(after(args, '-e').includes('WST_TEST_SECRET'), 'by name');
    assert.equal(env.WST_TEST_SECRET, value);
    assert.ok(!formatCommand(args).includes(value) && !what.includes(value), 'never printed');
    assert.equal(redact(`Secret '${name}' set to '${value}'.`, secretValues(env)), `Secret '${name}' set to '***'.`);
    assert.equal(ky[i + 1].queue, 'dev-knottyyoga-db');
    assert.equal(ky[i + 1].mayFail, undefined, 'a key that could not be saved fails the reset');
  });
  for (const step of [ky[0], ...cf]) {
    const args = step.command.args;
    assert.equal(step.queue?.endsWith('-db'), true);
    assert.deepEqual(after(args, '--network'), ['knotty-net']);
    const settings = after(args, '-e');
    assert.ok(settings.includes('HONUWARE_DB_HOST=postgresql') && settings.includes('HONUWARE_DB_PORT=5432') && settings.includes('HONUWARE_DB_SSLMODE=disable'));
    assert.ok(!settings.includes('HONUWARE_DB_HOST=localhost'), "launch_defaults' Windows-side host is replaced");
    assert.ok(settings.includes('HONUWARE_MAIL_APP_PASSWORD') && settings.includes('SCHEDULER_SERVICE_ACCOUNT_PASSWORD') && settings.includes('HONUWARE_ALLOW_DESTRUCTIVE'), 'by name');
    assert.equal(step.command.env.HONUWARE_MAIL_APP_PASSWORD, SECRET_MAIL);
  }
});

test('db: the test keys come from the app\'s own code, and one that isn\'t there stops the reset before it wipes anything', () => {
  const repo = mkdtempSync(join(tmpdir(), 'wst-dev-keys-'));
  try {
    const app = appByName('knottyyoga');
    writeSecretValues(repo);
    assert.deepEqual(readTestKeys(repo, app), SQUARE);
    assert.deepEqual(readTestKeys(repo, appByName('communityfinder')), {}, 'it has none');
    const db = parseArgs(['knottyyoga', 'db', '--repo', repo]);
    assert.equal(planSteps(db, { launchDefaults: DEFAULTS }).length, 4);
    writeSecretValues(repo, SECRET_VALUES.replace(SQUARE.payment_square_test_application_id, ''));
    assert.throws(() => planSteps(db, { launchDefaults: DEFAULTS }), /No value for payment_square_test_application_id in .*app_secret_values\.cpp.*Nothing was changed/);
    rmSync(join(repo, 'server'), { recursive: true });
    assert.throws(() => planSteps(db, { launchDefaults: DEFAULTS }), /No value for payment_square_test_access_token/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('db against another Postgres: --db-host, --db-port and --db-network (a scratch one, for testing)', () => {
  const args = dockerSteps(plan(['communityfinder', 'db', '--db-host', 'scratch-pg', '--db-port', '5433', '--db-network', 'scratch-net']))[0].command.args;
  assert.deepEqual(after(args, '--network'), ['scratch-net']);
  assert.ok(after(args, '-e').includes('HONUWARE_DB_HOST=scratch-pg') && after(args, '-e').includes('HONUWARE_DB_PORT=5433'));
});

test('test: the unit tests with a filter passed through as --gtest_filter', () => {
  for (const app of Object.values(APPS)) {
    const step = dockerSteps(plan([app.name, 'test', 'ClassHelperTest.*']))[0];
    assert.equal(step.queue, `dev-${app.name}-test`);
    assert.deepEqual(step.command.args.slice(-3), ['bash', 'docker/build_and_test.sh', '--gtest_filter=ClassHelperTest.*']);
    assert.ok(step.command.args.includes(`${app.name}-linux-build-dev:/build`));
    assert.deepEqual(dockerSteps(plan([app.name, 'test']))[0].command.args.slice(-1), ['docker/build_and_test.sh']);
  }
  assert.deepEqual(gtestFilter('--gtest_filter=A.*:B.*'), ['--gtest_filter=A.*:B.*']);
});

test('helper: the test helper with whatever you pass it; wst dev\'s own options are taken out', () => {
  const step = dockerSteps(plan(['knottyyoga', 'helper', '--command=set_secret', '--key=site_name', '--value=Studio', '--dry-run']))[0];
  assert.deepEqual(step.command.args.slice(-5), ['knottyyoga_test_helper', '--command=set_secret', '--key=site_name', '--value=Studio'].reduce<string[]>((a, x) => a.concat(x), ['/tools/run.sh']));
  assert.ok(!step.command.args.includes('--dry-run'));
  assert.equal(step.queue, 'dev-knottyyoga-helper');
});

test('server: in the background on the usual port, both at once; listening on every address inside, published on 127.0.0.1 only', () => {
  for (const [name, port] of [['knottyyoga', 18080], ['communityfinder', 18081]] as const) {
    const steps = plan([name, 'server']);
    const run = dockerSteps(steps)[1].command.args;
    assert.equal(run[1], '-d');
    assert.deepEqual(after(run, '-p'), [`127.0.0.1:${port}:${port}`]);
    assert.ok(after(run, '-e').includes(`PORT=${port}`) && after(run, '-e').includes('HONUWARE_BIND_ADDRESS=0.0.0.0'));
    assert.equal(run[run.indexOf('--name') + 1], `wst-server-${name}`);
    assert.ok(steps.some((s) => s.kind === 'health' && s.url === `http://127.0.0.1:${port}/api/health`));
    assert.equal(dockerSteps(steps).every((s) => s.queue === null), true, "a server isn't a heavy job: it doesn't hold the queue");
  }
  assert.deepEqual(after(dockerSteps(plan(['knottyyoga', 'server', '--port', '18099']))[1].command.args, '-p'), ['127.0.0.1:18099:18099']);
  const withPort = planSteps(parseArgs(['knottyyoga', 'server', '--port', '18099']), { launchDefaults: { all: { env: { PORT: '18080', HONUWARE_BIND_ADDRESS: '127.0.0.1' } } } });
  const settings = after(dockerSteps(withPort)[1].command.args, '-e');
  assert.ok(settings.includes('PORT=18099') && !settings.includes('PORT'), 'the port shown in the command wins over launch_defaults\'');
  assert.ok(settings.includes('HONUWARE_BIND_ADDRESS=0.0.0.0') && !settings.includes('HONUWARE_BIND_ADDRESS'));
  assert.deepEqual(dockerSteps(plan(['knottyyoga', 'stop']))[0].command.args, ['rm', '-f', 'wst-server-knottyyoga']);
  assert.deepEqual(dockerSteps(plan(['communityfinder', 'logs', '--follow']))[0].command.args, ['logs', '--tail', '200', '--follow', 'wst-server-communityfinder']);
});

test('honuware test: the component tests from your server_components, in their own volume', () => {
  const step = dockerSteps(plan(['honuware', 'test', 'DbCrud*']))[0];
  assert.equal(step.queue, 'dev-honuware-test');
  assert.ok(step.command.args.includes('C:/Users/mason/source/repos/server_components:/src'));
  assert.ok(step.command.args.includes('honuware-linux-build-dev:/build'));
  assert.deepEqual(step.command.args.slice(-3), ['bash', 'docker/build_and_test.sh', '--gtest_filter=DbCrud*']);
  assert.throws(() => plan(['honuware', 'server']), /one part/);
});

test('--local-honuware builds against your server_components in its own volume, and every part then uses that volume', () => {
  for (const app of Object.values(APPS)) {
    assert.equal(devVolume(app, true), `${app.name}-linux-build-dev-local`);
    const build = dockerSteps(plan([app.name, 'build', '--local-honuware']))[1].command.args;
    assert.ok(build.includes(`${app.name}-linux-build-dev-local:/build`));
    assert.ok(build.includes('C:/Users/mason/source/repos/server_components:/honuware') && build.includes('HONUWARE_SRC_DIR=/honuware'));
    for (const part of ['db', 'test', 'server']) {
      const all = dockerSteps(plan([app.name, part, '--local-honuware'])).map((s) => s.command.args.join(' ')).join('\n');
      assert.ok(all.includes(`${app.name}-linux-build-dev-local:/build`), part);
      assert.ok(!all.includes(`${app.name}-linux-build-dev:/build`), part);
    }
  }
});

test('build, db, test and helper wait in the build queue at priority 1; the holder is wst holdQueue', () => {
  assert.equal(PRIORITY, 1);
  const args = holderArgs('dev-knottyyoga-build', PRIORITY);
  assert.match(args[2], /core[\\/]src[\\/]wst\.ts$/);
  assert.deepEqual(args.slice(3), ['holdQueue', '--job', 'dev-knottyyoga-build', '--stream', 'dev', '--priority', '1', '--min-free-gb', '10']);
  assert.throws(() => holderArgs("x'; Remove-Item", 1), /job name/);
  assert.throws(() => holderArgs('ok', 0), /priority/);
});

test('the holder takes the queue, and lets it go when released', async () => {
  const state = mkdtempSync(join(tmpdir(), 'dev-queue-'));
  const saved = { state: process.env.WORKSTATION_TOOLS_STATE, quiet: process.env.WST_QUEUE_QUIET };
  process.env.WORKSTATION_TOOLS_STATE = state;
  process.env.WST_QUEUE_QUIET = '1';
  try {
    const hold = await enterQueue('dev-test', 1, () => undefined);
    const running = join(state, 'queue', 'running.json');
    assert.equal(JSON.parse(readFileSync(running, 'utf8')).job, 'dev-test');
    await hold.release();
    assert.equal(existsSync(running), false);
  } finally {
    if (saved.state === undefined) delete process.env.WORKSTATION_TOOLS_STATE; else process.env.WORKSTATION_TOOLS_STATE = saved.state;
    if (saved.quiet === undefined) delete process.env.WST_QUEUE_QUIET; else process.env.WST_QUEUE_QUIET = saved.quiet;
    rmSync(state, { recursive: true, force: true });
  }
});

test('no secret appears in a printed command, and every one is replaced by *** in a program\'s output', () => {
  for (const app of ['knottyyoga', 'communityfinder']) {
    for (const part of ['build', 'db', 'test', 'helper', 'server', 'stop', 'logs']) {
      for (const step of dockerSteps(plan([app, part]))) {
        const printed = formatCommand(step.command.args) + step.command.what;
        assert.ok(!printed.includes(SECRET_MAIL) && !printed.includes(SECRET_SCHEDULER), `${app} ${part}`);
      }
    }
  }
  const env = programEnvironment(DEFAULTS, 'knottyyoga_database_helper');
  assert.deepEqual(secretValues(env).sort(), [SECRET_MAIL, SECRET_SCHEDULER].sort(), "the local database's docker/docker is a plain setting, not a secret");
  assert.equal(redact(`login with ${SECRET_MAIL} and ${SECRET_SCHEDULER}; user docker`, secretValues(env)), 'login with *** and ***; user docker');
});

test('launch_defaults.local.json: all.env plus each matching target\'s env, without the Windows-side connection settings', () => {
  assert.ok(targetMatches('*database_helper.exe*', 'knottyyoga_database_helper'));
  assert.ok(targetMatches('*tests.exe*', 'communityfinder_tests'));
  assert.ok(!targetMatches('*knottyyoga_helper.exe*', 'knottyyoga_test_helper'));
  const helper = programEnvironment(DEFAULTS, 'knottyyoga_database_helper');
  assert.equal(helper.HONUWARE_ALLOW_DESTRUCTIVE, '1');
  assert.equal(helper.HONUWARE_DB_HOST, undefined);
  assert.equal(programEnvironment(DEFAULTS, 'knottyyoga_the_server').HONUWARE_MAIL_APP_PASSWORD, undefined, "the server doesn't get the database helper's");
});

test('the CLI\'s --dry-run prints every command, and a secret from launch_defaults.local.json appears nowhere in its output', () => {
  const repo = mkdtempSync(join(tmpdir(), 'wst-dev-'));
  for (const app of ['knottyyoga', 'communityfinder']) {
    const server = join(repo, app, 'server', `${app}_server`);
    mkdirSync(server, { recursive: true });
    writeFileSync(join(server, 'launch_defaults.local.json'), JSON.stringify(DEFAULTS));
    if (app === 'knottyyoga') writeSecretValues(join(repo, app));
    for (const part of ['build', 'db', 'test', 'helper', 'server']) {
      const run = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', DEV, 'dev', app, part, '--dry-run', '--repo', join(repo, app)], { encoding: 'utf8', cwd: repo });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /> docker /);
      const all = run.stdout + run.stderr;
      for (const secret of [SECRET_MAIL, SECRET_SCHEDULER, ...Object.values(SQUARE)]) assert.ok(!all.includes(secret), `${app} ${part}`);
    }
    const db = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', DEV, app, 'db', '--dry-run', '--repo', join(repo, app)], { encoding: 'utf8', cwd: repo });
    assert.match(db.stdout, /-e HONUWARE_MAIL_APP_PASSWORD /);
  }
});

test('refuses a slot or a worktree: those have their own server and database', () => {
  assert.throws(() => refuseInStream(['C:\\Users\\mason\\wt\\ky\\a']), /not a slot or worktree/);
  const slot = mkdtempSync(join(tmpdir(), 'slot-'));
  writeFileSync(join(slot, 'stream.json'), '{"slot":"a"}');
  mkdirSync(join(slot, 'ui'));
  assert.throws(() => refuseInStream([join(slot, 'ui')]), /doesn't run in a slot/);
  assert.doesNotThrow(() => refuseInStream([mkdtempSync(join(tmpdir(), 'mine-'))]));
});

function imageThere(image: string): boolean {
  try { execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('a real container\'s output has the secret replaced by ***, and the docker command line never had it',
  { skip: imageThere('knottyyoga_build:latest') ? false : 'Docker or knottyyoga_build:latest isn\'t there', timeout: 120000 }, () => {
    const script = `import { runDocker } from ${JSON.stringify(new URL('../dev.mts', import.meta.url).href)};
      process.exitCode = await runDocker({ what: 'echo', args: ['run', '--rm', '-e', 'WST_TEST_PASSWORD', 'knottyyoga_build:latest', 'bash', '-c', 'echo "the password is $WST_TEST_PASSWORD"'], env: { WST_TEST_PASSWORD: ${JSON.stringify(SECRET_SCHEDULER)} } });`;
    const run = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', '--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /the password is \*\*\*/);
    assert.ok(!(run.stdout + run.stderr).includes(SECRET_SCHEDULER));
  });

test("a build uses at most the owner's cpus_per_build, and never more than the machine has (cloud-1 has 8; 12/23)", () => {
  assert.deepEqual([4, 8, 12, 16, 32].map((has) => cpusFor(has)), [4, 8, 12, 12, 12]);
  assert.deepEqual([4, 8, 32].map((has) => cpusFor(has, 6)), [4, 6, 6]);
  assert.equal(cpusFor(0), 1);
});

test("with the honuware pack off it says so and plans nothing, and still lists its commands", () => {
  const folder = mkdtempSync(join(tmpdir(), 'dev-packs-'));
  try {
    const file = join(folder, 'owner.config');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(process.env.WST_OWNER_CONFIG!, 'utf8')), packs: [] }));
    const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', DEV, ...args], { encoding: 'utf8', cwd: folder, env: { ...process.env, WST_OWNER_CONFIG: file } });
    const off = run('knottyyoga', 'build', '--dry-run');
    assert.equal(off.status, 2);
    assert.match(off.stderr, /This command is part of the pack 'honuware', which is off/);
    assert.doesNotMatch(off.stdout, /docker/);
    assert.equal(run('help').status, 0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("your own run uses the Postgres of owner.config unless it's told another, and an app there is none of is refused with the ones there are", () => {
  const before = process.env.WST_OWNER_CONFIG!;
  const folder = mkdtempSync(join(tmpdir(), 'other-owner-'));
  try {
    process.env.WST_OWNER_CONFIG = join(folder, 'owner.config');
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...JSON.parse(readFileSync(before, 'utf8')), test_database: { network: 'shop-net', container: 'shop-postgres', host: 'shop-db', image: 'postgres:17' } }));
    assert.deepEqual(parseArgs(['knottyyoga', 'test']).database, { host: 'shop-db', port: '5432', network: 'shop-net' });
    assert.deepEqual(parseArgs(['knottyyoga', 'test', '--db-host', 'mine', '--db-port', '5433']).database, { host: 'mine', port: '5433', network: 'shop-net' });
    assert.equal(appByRepo('communityfinder'), APPS.communityfinder);
    assert.equal(appByRepo('shop'), undefined);
    assert.throws(() => appByName('shop'), /No app called 'shop': knottyyoga, communityfinder, creator_studio\./);
  } finally {
    process.env.WST_OWNER_CONFIG = before;
    rmSync(folder, { recursive: true, force: true });
  }
});
