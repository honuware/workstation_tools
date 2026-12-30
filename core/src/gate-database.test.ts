// No two gates share a test database (12/23: creator_studio's server gate stopped twice with "database
// test_creator_studio_linux is being accessed by other users", slot y's gate having it open): the queue gives each
// gate on the shared Postgres network a throwaway Postgres of its own (gatedefs.ts ownTestDatabase), and the
// scripts in queue/linux wait for it and use it (wait_for_database.sh, app_gate.sh, with_cache.sh, sanitizer_gate.sh).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { containerName, fillScript, gateForCloud, loadGates, ownTestDatabase, runsInCloud, streamSettings } from './gatedefs.ts';
import type { TestDatabase } from './owner.ts';
import { repoNoteProblems } from './reponotes.ts';
import { useGitBash } from './testing/cloud-host.ts';
import { makeWorld, writeOwner } from './testing/world.ts';

const LINUX = path.join(import.meta.dirname, '..', '..', 'queue', 'linux').replace(/\\/g, '/');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
const SHARED: TestDatabase = { network: 'knotty-net', container: 'knotty-postgres-docker', host: 'postgresql', image: 'postgres:13.1' };
let root: string;
beforeAll(() => useGitBash());
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-db-')).replace(/\\/g, '/'); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Every repo note this repo keeps a copy of, in a scratch vault, as the queue reads them. */
function templateGates(): ReturnType<typeof loadGates> {
  const w = makeWorld();
  for (const file of fs.readdirSync(TEMPLATE).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(TEMPLATE, file), path.join(w.vault, 'Repos', file));
  return loadGates();
}

/** The test runs of a filled script: each `docker run` that isn't a database started beside it. */
const testRuns = (script: string): string[] => script.split('\n').filter((l) => /^docker run (?!-d\b)/.test(l));
/** As the kernel calls it for a repo whose tests are told their server in HONUWARE_DB_HOST, with the first owner's test database. */
const withOwn = (lines: string[], lang: 'bat' | 'sh', database: TestDatabase | undefined = SHARED): string[] => ownTestDatabase(lines, lang, database, { name: 'repo', variable: 'HONUWARE_DB_HOST' });
const onSharedNetwork = (line: string): boolean => /--network knotty-net\b/.test(line);

describe('a gate on the shared Postgres network', () => {
  const RUN = 'docker run --rm --name {container} --network knotty-net -e HONUWARE_DB_SSLMODE=disable image bash /tools/app_gate.sh{filter_arg}';

  it('gets a Postgres of its own, is told to use it, and keeps its exit code once that is removed', () => {
    const bat = withOwn(['@echo off', RUN], 'bat');
    expect(bat).toEqual([
      '@echo off',
      'docker rm -f wst-scratch-{container} >nul 2>&1',
      'docker run -d --rm --name wst-scratch-{container} --network knotty-net --tmpfs /data:mode=777 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker -e GATE_SHARDS=1 -v "{tools_folder_docker}/queue/linux:/tools:ro" postgres:13.1 bash /tools/test_databases.sh >nul',
      'docker run --rm --name {container} --network knotty-net -e HONUWARE_DB_HOST=wst-scratch-{container} -e HONUWARE_DB_SSLMODE=disable image bash /tools/app_gate.sh{filter_arg}',
      'set WST_SCRATCH_CODE=%ERRORLEVEL%',
      'docker rm -f wst-scratch-{container} >nul 2>&1',
      'cmd /c exit %WST_SCRATCH_CODE%',
    ]);
    const sh = withOwn([RUN], 'sh');
    expect(sh).toHaveLength(6);
    expect(sh[0]).toBe('docker rm -f wst-scratch-{container} > /dev/null 2>&1');
    expect(sh[1]).toMatch(/^docker run -d --rm --name wst-scratch-\{container\} .* bash \/tools\/test_databases\.sh > \/dev\/null$/);
    expect(sh.slice(3)).toEqual(['wst_scratch_code=$?', 'docker rm -f wst-scratch-{container} > /dev/null 2>&1', '(exit $wst_scratch_code)']);
  });

  it('is left as written when it has no network to the shared Postgres, or arranges its own database', () => {
    const none = ['docker run --rm --name {container} --network none image bash /src/docker/app_gate.sh', 'docker run --rm --name {container} image npm test'];
    expect(withOwn(none, 'bat')).toEqual(none);
    const own = ['docker run -d --rm --name wst-scratch-{container} --network knotty-net postgres:13.1 bash /tools/test_databases.sh >nul', `${RUN} -e GATE_TEST_DATABASES=wst-scratch-{container}`];
    expect(withOwn(own, 'bat')).toEqual(own);
    const named = [RUN.replace('--network knotty-net', '--network knotty-net -e HONUWARE_DB_HOST=elsewhere')];
    expect(withOwn(named, 'sh')).toEqual(named);
    // Another network whose name starts the same.
    const other = [RUN.replace('knotty-net', 'knotty-net-2')];
    expect(withOwn(other, 'sh')).toEqual(other);
    // A container left running on the network (a database, a server) isn't a test run.
    const detached = ['docker run -d --rm --name pg --network knotty-net postgres:13.1'];
    expect(withOwn(detached, 'sh')).toEqual(detached);
  });

  it('is refused, naming the property and the note, when nothing says how its tests are told their server', () => {
    const none = { name: 'shop', variable: '' };
    expect(() => ownTestDatabase([RUN], 'sh', SHARED, none)).toThrow(/^shop\.md: `database_host_variable` is missing, and a gate of shop's runs on knotty-net/);
    // One that can't reach the shared Postgres needs none.
    const alone = ['docker run --rm --name {container} image npm test'];
    expect(ownTestDatabase(alone, 'sh', SHARED, none)).toEqual(alone);
  });

  it('is refused, naming test_database and the file, when owner.config has none', () => {
    const shop = { name: 'shop', variable: 'SHOP_DB_HOST' };
    const says = /owner.*\.config: `test_database` is missing, and a gate of shop's runs its tests on the network knotty-net:/;
    for (const lang of ['bat', 'sh'] as const) expect(() => ownTestDatabase(['echo start', RUN], lang, undefined, shop)).toThrow(says);
    // One with no network to a Postgres, one that arranges its own, and a repo whose tests need no server are left as written.
    const fine = [
      ['docker run --rm --name {container} --network none image npm test'], ['docker run --rm image npm test'], [RUN.replace('--rm', '--rm -e SHOP_DB_HOST=elsewhere')],
      [`${RUN} -e GATE_TEST_DATABASES=wst-scratch-{container}`], ['docker run -d --name pg --network knotty-net postgres:13.1'],
    ];
    for (const lines of fine) expect(ownTestDatabase(lines, 'sh', undefined, shop)).toEqual(lines);
    expect(ownTestDatabase([RUN], 'sh', undefined, { name: 'shop', variable: '' })).toEqual([RUN]);
  });

  it("stops the first owner's own gates without test_database, and `wst check repos` says so", () => {
    const w = makeWorld();
    for (const file of fs.readdirSync(TEMPLATE).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(TEMPLATE, file), path.join(w.vault, 'Repos', file));
    const about = (): string[] => repoNoteProblems().filter((p) => p.includes('test_database'));
    expect(about()).toEqual([]);
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { test_database: undefined });
    const c = loadGates();
    expect(() => fillScript(c, c.gates.get('cs-server-linux')!, streamSettings(null))).toThrow(`${path.join(w.state, 'owner.config')}: \`test_database\` is missing`);
    expect(about()).toEqual(expect.arrayContaining([expect.stringMatching(/^creator_studio: \S+ can't run\. .*owner\.config: `test_database` is missing/)]));
  });

  it("never tests in the shared Postgres, whichever repo's gate it is, and two slots' gates never in the same one", () => {
    const c = templateGates();
    const a = { ...streamSettings(null), name: 'a' };
    const y = { ...streamSettings(null), name: 'y' };
    const databaseOf = (line: string): string | undefined => line.match(/-e (?:HONUWARE_DB_HOST|GATE_TEST_DATABASES)=(\S+)/)?.[1];
    const checked: string[] = [];
    for (const gate of c.gates.values()) {
      const forms = [{ gate, how: 'here' }, ...(runsInCloud(gate) && gate.lang === 'bat' ? [{ gate: gateForCloud(gate, 'cloud-1'), how: 'on a cloud host' }] : [])];
      for (const form of forms) {
        // Only a gate that could reach the shared Postgres is filled in (a replay needs its own placeholders).
        if (!testRuns(form.gate.script).some(onSharedNetwork)) continue;
        for (const filter of [undefined, 'A.*']) {
          const filled = fillScript(c, form.gate, a, { filter });
          const shared = testRuns(filled).filter(onSharedNetwork);
          if (!shared.length) continue;
          const what = `${gate.name} ${form.how}${filter ? ' filtered' : ''}`;
          for (const line of shared) expect(databaseOf(line), what).toBe(`wst-scratch-${containerName(gate.name, 'a')}`);
          // The database is started before the tests and removed after them.
          const lines = filled.split('\n');
          const started = lines.findIndex((l) => l.startsWith(`docker run -d --rm --name wst-scratch-${containerName(gate.name, 'a')} `));
          expect(started, what).toBeGreaterThanOrEqual(0);
          expect(started, what).toBeLessThan(lines.indexOf(shared[0]));
          expect(lines.findLastIndex((l) => l.startsWith(`docker rm -f wst-scratch-${containerName(gate.name, 'a')} `)), what).toBeGreaterThan(lines.indexOf(shared.at(-1)!));
          const other = testRuns(fillScript(c, form.gate, y, { filter })).filter(onSharedNetwork).map(databaseOf);
          expect(other, what).toEqual(shared.map(() => `wst-scratch-${containerName(gate.name, 'y')}`));
          if (!filter && form.how === 'here') checked.push(gate.name);
        }
      }
    }
    // The server gate that failed on 12/23, and the others that shared its Postgres.
    for (const name of ['cs-server-linux', 'cf-linux', 'hw-linux', 'ky-linux', 'hw-asan']) expect(checked).toContain(name);
  });

  it("runs as written around its database, and ends with the tests' own exit code", () => {
    fs.mkdirSync(`${root}/bin`);
    // A stand-in for docker: says what it was asked, and the test run (the one that isn't `-d` or `rm`) exits 7.
    fs.writeFileSync(`${root}/bin/docker`, `#!/bin/bash\necho "docker $*" >> '${root}/calls'\n[ "$1" = run ] && [ "$2" != -d ] && exit 7\nexit 0\n`, { mode: 0o755 });
    const script = [...withOwn(['docker run --rm --name wq-cs-server-linux-a --network knotty-net image bash /tools/app_gate.sh'], 'sh'), 'echo "after: $?"'].join('\n')
      .replaceAll('{container}', 'wq-cs-server-linux-a').replaceAll('{tools_folder_docker}', '/tools-folder');
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${root}/bin${path.delimiter}${process.env.PATH}` }, windowsHide: true });
    expect(r.stdout.replace(/\r/g, '')).toBe('after: 7\n');
    const calls = fs.readFileSync(`${root}/calls`, 'utf8').trim().split('\n').map((l) => l.split(' ').slice(0, 5).join(' '));
    expect(calls).toEqual([
      'docker rm -f wst-scratch-wq-cs-server-linux-a',
      'docker run -d --rm --name',
      'docker run --rm --name wq-cs-server-linux-a',
      'docker rm -f wst-scratch-wq-cs-server-linux-a',
    ]);
  });
});

describe("a gate's own Postgres, inside the gate's container", () => {
  const bash = (script: string, env: Record<string, string> = {}, ...args: string[]): { code: number | null; out: string } => {
    const r = spawnSync('bash', ['-c', script, 'test', ...args], { encoding: 'utf8', env: { ...process.env, HONUWARE_DB_HOST: '', HONUWARE_DB_PORT: '', CCACHE_ROOT: `${root}/volume`, BUILD_DIR: `${root}/build`, ...env }, windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}`.replace(/\r/g, '') };
  };
  const WAIT = `. '${LINUX}/wait_for_database.sh'; wait_for_database; echo "waited=$?"`;
  const listening = (): Promise<net.Server> => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => resolve(s)); });
  const portOf = (s: net.Server): string => String((s.address() as net.AddressInfo).port);
  /** A port nothing listens on: one that was just given back. */
  const closedPort = async (): Promise<string> => { const s = await listening(); const port = portOf(s); await new Promise((done) => s.close(done)); return port; };

  it('is waited for until it answers, and a gate with none waits for nothing', async () => {
    expect(bash(WAIT).out).toBe('waited=0\n');
    const server = await listening();
    try {
      expect(bash(WAIT, { HONUWARE_DB_HOST: '127.0.0.1', HONUWARE_DB_PORT: portOf(server) }).out).toBe('waited=0\n');
    } finally { server.close(); }
    const closed = await closedPort();
    const r = bash(WAIT, { HONUWARE_DB_HOST: '127.0.0.1', HONUWARE_DB_PORT: closed, GATE_DATABASE_WAIT: '1' });
    expect(r.out).toContain(`ERROR: this gate's own database, 127.0.0.1, doesn't answer on port ${closed}\n`);
    expect(r.out).toContain('waited=1\n');
  });

  it("with_cache.sh runs the tests once it answers, and fails without running them when it never does", async () => {
    fs.writeFileSync(`${root}/build.sh`, 'echo "tests ran in $HONUWARE_DB_HOST"; exit 3\n');
    const run = `bash '${LINUX}/with_cache.sh' "$1"`;
    const server = await listening();
    try {
      const r = bash(run, { HONUWARE_DB_HOST: '127.0.0.1', HONUWARE_DB_PORT: portOf(server) }, `${root}/build.sh`);
      expect(r).toMatchObject({ code: 3, out: expect.stringContaining('tests ran in 127.0.0.1') });
    } finally { server.close(); }
    const r = bash(run, { HONUWARE_DB_HOST: '127.0.0.1', HONUWARE_DB_PORT: await closedPort(), GATE_DATABASE_WAIT: '1' }, `${root}/build.sh`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("this gate's own database, 127.0.0.1, doesn't answer");
    expect(r.out).not.toContain('tests ran');
  });

  it("app_gate.sh tests in the gate's own databases when its run is filtered too, and waits for whichever it was given", () => {
    const gate = fs.readFileSync(`${LINUX}/app_gate.sh`, 'utf8').replace(/\r\n/g, '\n');
    // The part that runs the tests alone: the rest needs the build image. Its two scripts are stand-ins.
    const tests = gate.slice(gate.indexOf('[ -n "$GATE_TEST_DATABASES" ]'), gate.indexOf('code=$?'))
      .replace('"$(dirname "$0")/wait_for_database.sh"', `'${LINUX}/wait_for_database.sh'`)
      .replace('bash /tools/split_tests.sh', 'echo "split over $GATE_TEST_DATABASES"')
      .replace('bash docker/build_and_test.sh "$@"', 'echo "one run in ${HONUWARE_DB_HOST:-the shared Postgres} $*"');
    expect(tests).toContain('wait_for_database && echo "one run');
    const wait = 'wait_for_database() { echo "waited for ${HONUWARE_DB_HOST:-nothing}"; }';
    const run = (env: Record<string, string>, ...args: string[]): string => bash(tests.replace(/^\. .*wait_for_database\.sh'$/m, wait), { GATE_TEST_DATABASES: '', ...env }, ...args).out;
    expect(run({ GATE_TEST_DATABASES: 'wst-scratch-wq-ky-linux-a' })).toBe('split over wst-scratch-wq-ky-linux-a\n');
    expect(run({ GATE_TEST_DATABASES: 'wst-scratch-wq-ky-linux-a' }, '--gtest_filter=A.*')).toBe('waited for wst-scratch-wq-ky-linux-a\none run in wst-scratch-wq-ky-linux-a --gtest_filter=A.*\n');
    expect(run({ HONUWARE_DB_HOST: 'wst-scratch-wq-cf-linux-a' })).toBe('waited for wst-scratch-wq-cf-linux-a\none run in wst-scratch-wq-cf-linux-a \n');
    expect(run({})).toBe('waited for nothing\none run in the shared Postgres \n');
  });

  it('sanitizer_gate.sh waits for it before its tests', () => {
    const gate = fs.readFileSync(`${LINUX}/sanitizer_gate.sh`, 'utf8').replace(/\r\n/g, '\n');
    expect(gate).toContain('. /tools/wait_for_database.sh\nwait_for_database && "$test_bin" --gtest_brief=1 "$@" 2>&1 | tee /tmp/tests.log\ncode=${PIPESTATUS[0]}\n');
  });

  it('is one server for a gate that runs its tests in one part', () => {
    const databases = fs.readFileSync(`${LINUX}/test_databases.sh`, 'utf8');
    expect(databases).toContain('for i in $(seq 0 $((${GATE_SHARDS:-8} - 1))); do');
    expect(withOwn(['docker run --rm --network knotty-net image'], 'sh')[1]).toContain(' -e GATE_SHARDS=1 ');
  });
});
