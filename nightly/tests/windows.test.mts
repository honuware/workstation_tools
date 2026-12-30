// node --no-warnings --experimental-strip-types --test nightly/tests/windows.test.mts
// The nightly Windows run (plan 6e.2): a skipped night says so in the Night report; a failure
// becomes a `2 High` work item with the failing test or compiler error and the commits since the
// last green night, and a held notification for the 9 AM summary.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, failureDetails, nightRepos, parseOptions, readGateOutput, runNight } from '../windows.mts';
import { addMasterListLine, setFrontmatter, workItemText, yamlScalar } from '../work-item.mts';

const MSVC_LOG = [
  'STEP configure exit=0',
  '[12/310] Building CXX object src/endpoints/CMakeFiles/x.dir/health.cpp.obj',
  'FAILED: src/endpoints/CMakeFiles/x.dir/health.cpp.obj',
  'C:\\Users\\mason\\wt\\ky\\a\\server\\knottyyoga_server\\src\\endpoints\\health.cpp(14): error C2059: syntax error: \'constant\'',
  'C:\\Users\\mason\\wt\\ky\\a\\server\\knottyyoga_server\\src\\endpoints\\health.cpp(14): error C2059: syntax error: \'constant\'',
  'ninja: build stopped: subcommand failed.',
  'STEP knottyyoga_tests exit=1',
].join('\r\n');

test('the night runs every repo on Windows, honuware first, each C++ gate then its UI\'s, and nothing else', () => {
  // What nightly\\windows.mts had written in it before the notes' own group was read (12/30).
  assert.deepEqual(nightRepos(join(import.meta.dirname, '..', '..', 'owners', 'first-owner')), { missing: [], repos: [
    { repo: 'server_components', short: 'hw', gates: ['hw-win'] },
    { repo: 'knottyyoga', short: 'ky', gates: ['ky-win', 'ky-ui-win'], ui: 'ui' },
    { repo: 'communityfinder', short: 'cf', gates: ['cf-win', 'cf-ui-win'], ui: 'ui' },
    { repo: 'honuware-web-components', short: 'hwui', gates: ['hwui-win'], ui: '.' },
    { repo: 'creator_studio', short: 'cs', gates: ['obs-win', 'cs-win'] },
    { repo: 'workstation_tools', short: 'tools', gates: ['tools-core-win'] },
  ] });
});

test('the night finds the gates no repo note has a script for, and none where no note has the group', () => {
  const vault = mkdtempSync(join(tmpdir(), 'wst-night-'));
  mkdirSync(join(vault, 'Repos'));
  writeFileSync(join(vault, 'Repos', 'shop.md'), '---\nfileClass: Repo\nshort_name: sh\n---\n#### sh-win\n\n| Group | Gates |\n| --- | --- |\n| `nightly-win` | `sh-win`, `gone-win`: every night |\n');
  assert.deepEqual(nightRepos(vault), { repos: [{ repo: 'shop', short: 'sh', gates: ['sh-win'] }], missing: [{ gate: 'gone-win', namedIn: 'shop' }] });
  writeFileSync(join(vault, 'Repos', 'shop.md'), '---\nfileClass: Repo\nshort_name: sh\n---\nNo group here.\n');
  assert.deepEqual(nightRepos(vault), { repos: [], missing: [] });
});

test("a gate no note has a script for is in the Night report and the 9 AM summary, and every other gate still runs", async () => {
  const s = scratch();
  const note = join(s.vault, 'Repos', 'knottyyoga.md');
  writeFileSync(note, readFileSync(note, 'utf8').replace('`ky-win`, `ky-ui-win`', '`ky-win`, `gone-win`, `ky-ui-win`'));
  const gates: string[] = [];
  const run = (more: object) => runNight({ vault: s.vault, state: s.state, held: s.held, worktrees: { ky: s.repo }, force: true, dryRun: false,
    now: () => new Date(2026, 11, 10, 2, 0), runGate: (g) => { gates.push(g); return { stdout: `${g}: 10 passed\n`, status: 0 }; }, ...more }, () => undefined);
  const report = join(s.vault, 'Night reports', '2026-12-09.md');
  // A look at what would run writes nothing, and a run of one repo by hand is only about that one.
  assert.equal(await run({ dryRun: true }), 1);
  assert.deepEqual([gates, existsSync(report), existsSync(s.held)], [[], false, false]);
  assert.equal(await run({ repos: ['ky'] }), 0);
  assert.equal(existsSync(s.held), false);
  gates.length = 0;
  assert.equal(await run({}), 1);
  assert.deepEqual(gates, ['ky-win', 'ky-ui-win']);
  const text = readFileSync(report, 'utf8');
  assert.match(text, /\*\*Windows build and tests: gone-win\*\* \(knottyyoga, `.{7}`\): failed: couldn't run: the group nightly-win names gone-win, and no note in .* Finding: none, it's the repo note/);
  assert.match(text, /\*\*Windows build and tests\*\* \(knottyyoga, `.{7}`\): passed: ky-win: 10 passed; ky-ui-win: 10 passed/);
  assert.match(readFileSync(s.held, 'utf8'), /Windows nightly: gone-win couldn't run/);
});

test('a night whose master hasn\'t moved since the last run doesn\'t run, and says why', () => {
  assert.equal(decide({ lastRun: 'abc1234def' }, 'abc1234def').run, false);
  assert.match(decide({ lastRun: 'abc1234def' }, 'abc1234def').why, /nothing merged since the last night run on `abc1234`/);
  assert.equal(decide({ lastRun: 'abc1234def' }, 'fff').run, true);
  assert.equal(decide(undefined, 'fff').run, true);
  assert.equal(decide({ lastRun: 'x' }, 'x', true).run, true);
});

test('what failed: MSVC\'s errors first, once each; else the failing tests; else the failed steps', () => {
  assert.deepEqual(failureDetails(MSVC_LOG), ['C:\\Users\\mason\\wt\\ky\\a\\server\\knottyyoga_server\\src\\endpoints\\health.cpp(14): error C2059: syntax error: \'constant\'']);
  assert.deepEqual(failureDetails('[  FAILED  ] ClassHelperTest.Basic\n[  FAILED  ] ClassHelperTest.Basic\n[  FAILED  ] 1 test, listed below:'), ['test ClassHelperTest.Basic']);
  assert.deepEqual(failureDetails('Chrome Headless 1 (Windows) HeaderComponent shows the name FAILED\n'), ['spec HeaderComponent shows the name']);
  assert.deepEqual(failureDetails('LINK : fatal error LNK1168: cannot open x.exe for writing'), ['LINK : fatal error LNK1168: cannot open x.exe for writing']);
  assert.deepEqual(failureDetails('STEP npm-ci exit=1\nSTEP test exit=0'), ['step npm-ci exited 1']);
});

test('a failed test in a --gtest_brief=1 log is named, with what it said: the item\'s stage may not have the log (12/25)', () => {
  const log = ['[feedback_queue] event=worker_mail_failed', 'C:\\a_test.cpp(63): error: Expected equality of these values:', '  Find("good")', '    Which is: "good"', '',
    '[  FAILED  ] ATest.IsRight (2 ms)', 'CsrfGuard rejected request', '[  FAILED  ] BTest.IsRight/0, where GetParam() = 4 (0 ms)',
    '[==========] 9 tests from 2 test suites ran. (5 ms total)', '[  PASSED  ] 7 tests.', 'STEP tests exit=1'].join('\r\n');
  assert.deepEqual(failureDetails(log), ['test ATest.IsRight', 'test BTest.IsRight/0', 'C:\\a_test.cpp(63): error: Expected equality of these values:', '  Find("good")', '    Which is: "good"']);
  assert.deepEqual(failureDetails('ok 1 - fine\nnot ok 2 - a port is refused\nSTEP tools exit=1\n'), ['test a port is refused']);
});

test('reads gate.ps1\'s output: the log path and the result line', () => {
  const run = readGateOutput('ky-win', '  ky-win: queued\r\n  log: C:\\logs\\ky-win.log (12.3 min)\r\nky-win: knottyyoga Windows [pinned b4da168]: FAILED: no test count in the log\r\n', 1);
  assert.equal(run.log, 'C:\\logs\\ky-win.log');
  assert.match(run.result, /FAILED/);
  assert.equal(run.failed, true);
  assert.equal(readGateOutput('hw-win', 'hw-win: honuware Windows: 900 passed\n', 0).failed, false);
});

test('a work item\'s properties are written as the kernel writes them, and its line goes under its project', () => {
  assert.equal(yamlScalar('[[Knotty Yoga]]'), '"[[Knotty Yoga]]"');
  assert.equal(yamlScalar('2 High'), '2 High');
  assert.equal(yamlScalar('2026-12-10T03:00:00'), '2026-12-10T03:00:00');
  const text = setFrontmatter('---\nfileClass: Work item\npriority: 3 Normal\ntags:\n  - a\nstatus:\n---\n# x\n', { priority: '2 High', tags: [], status: 'queued', queued: 'now' });
  assert.equal(text, '---\nfileClass: Work item\npriority: 2 High\ntags: []\nstatus: queued\nqueued: now\n---\n# x\n');
  // The bare template (Agent Work has no Templates\Work item.md) still gets a sign-off box (12/21).
  const bare = workItemText({ vault: '', name: 'N', project: 'Knotty Yoga', repo: 'knottyyoga', priority: '2 High', plan: '**Plan:** none', touches: '**Touches:** none', body: '## Failed', queued: new Date(2026, 11, 20, 1, 0) },
    '---\nfileClass: Work item\n---\n# {{title}}\n\n**Plan:**\n\n**Touches:**\n\n## What I did and why\n');
  assert.match(bare, /^signed_off: false$/m);
  const list = '# Work items\n\n## Knotty Yoga\n- [[Queued/One|One]] · Queued\n\n## CommunityFinder\n- [[Queued/Two|Two]] · Queued\n';
  assert.equal(addMasterListLine(list, 'New', 'Queued', 'Queued', 'Knotty Yoga'),
    '# Work items\n\n## Knotty Yoga\n- [[Queued/One|One]] · Queued\n- [[Queued/New|New]] · Queued\n\n## CommunityFinder\n- [[Queued/Two|Two]] · Queued\n');
});

function git(folder: string, ...args: string[]): string {
  return execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
}

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'nightly-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'config', 'user.email', 'night@example.invalid');
  git(repo, 'config', 'user.name', 'Night');
  const commit = (message: string) => { writeFileSync(join(repo, 'f.txt'), message); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', message); return git(repo, 'rev-parse', 'HEAD'); };
  const green = commit('Green night');
  commit('Add the parser');
  const head = commit('Use far as a name');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, 'Repos'), { recursive: true });
  mkdirSync(join(vault, 'Templates'), { recursive: true });
  writeFileSync(join(vault, 'Repos', 'knottyyoga.md'), `---\nfileClass: Repo\nproject: "[[Knotty Yoga]]"\nshort_name: ky\nfolder: ${repo}\nmain_branch: master\nui_folder: ui\n---\n#### ky-win\n\n#### ky-ui-win\n\n| \`nightly-win\` | \`ky-win\`, \`ky-ui-win\`: every night |\n`);
  writeFileSync(join(vault, 'Templates', 'Work item.md'), '---\nfileClass: Work item\nproject:\nrepo:\npriority: 3 Normal\nstatus: queued\nqueued:\n---\n# {{title}}\n\n**Plan:** [[...]]\n\n**Touches:** repos: · hot files: · migration: · depends on:\n\n## What I did and why\n');
  writeFileSync(join(vault, 'Work items.md'), '# Work items\n\n## Knotty Yoga\n');
  const log = join(root, 'ky-win.log');
  writeFileSync(log, MSVC_LOG);
  const state = join(root, 'state');
  mkdirSync(state);
  writeFileSync(join(state, 'windows.json'), JSON.stringify({ knottyyoga: { lastRun: green, lastGreen: green } }));
  return { root, repo, vault, log, state, green, head, held: join(root, 'outbox.jsonl') };
}

test('a failure becomes a 2 High work item with the compiler\'s error and the commits since the last green night, in the Night report and the 9 AM summary', async () => {
  const s = scratch();
  const at = new Date(2026, 11, 10, 3, 5);
  const gates: string[] = [];
  const code = await runNight({
    vault: s.vault, state: s.state, held: s.held, repos: ['ky'], worktrees: { ky: s.repo }, force: false, dryRun: false, now: () => at,
    runGate: (gate) => {
      gates.push(gate);
      return gate === 'ky-win'
        ? { stdout: `  log: ${s.log} (3.1 min)\nky-win: knottyyoga Windows [pinned b4da168]: FAILED: no test count in the log, knottyyoga_tests exit 1\n`, status: 1 }
        : { stdout: 'ky-ui-win: knottyyoga ui Windows: 1200 passed\n', status: 0 };
    },
  }, () => undefined);
  assert.equal(code, 1);
  assert.deepEqual(gates, ['ky-win', 'ky-ui-win']);
  const name = 'Windows nightly knottyyoga 2026-12-10';
  const item = readFileSync(join(s.vault, 'Queued', `${name}.md`), 'utf8');
  assert.match(item, /^priority: 2 High$/m);
  assert.match(item, /^project: "\[\[Knotty Yoga\]\]"$/m);
  assert.match(item, /^status: queued$/m);
  assert.match(item, /^queued: 2026-12-10T03:05:00$/m);
  assert.match(item, /^signed_off: false$/m, 'a box for Mason to tick');
  assert.match(item, /health\.cpp\(14\): error C2059/);
  assert.equal(item.split('error C2059').length - 1, 1, 'once');
  assert.match(item, /Commits since the last green night \(`.{7}`\)/);
  assert.ok(item.includes(`\`${s.head.slice(0, 7)}\` Use far as a name`) && item.includes('Add the parser'));
  assert.ok(!item.includes('Green night'), 'the green commit itself is not a suspect');
  assert.ok(item.indexOf('## What failed on Windows') < item.indexOf('## What I did and why'));
  assert.match(readFileSync(join(s.vault, 'Work items.md'), 'utf8'), /## Knotty Yoga\n- \[\[Queued\/Windows nightly knottyyoga 2026-12-10\|Windows nightly knottyyoga 2026-12-10\]\] · Queued/);
  const report = readFileSync(join(s.vault, 'Night reports', '2026-12-09.md'), 'utf8');
  assert.match(report, /\*\*Windows build and tests\*\* \(knottyyoga, `.{7}`\): failed: .*Finding: \[\[Windows nightly knottyyoga 2026-12-10\]\]/);
  // A notice in the kernel's outbox, which the tick holds for the 9 AM summary.
  const notices = readFileSync(s.held, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(notices.length, 1);
  assert.equal(notices[0].item, name);
  assert.equal(notices[0].key, `nightWindows:${name}`);
  assert.match(notices[0].text, /error C2059/);
  const state = JSON.parse(readFileSync(join(s.state, 'windows.json'), 'utf8'));
  assert.equal(state.knottyyoga.lastRun, s.head);
  assert.equal(state.knottyyoga.lastGreen, s.green, 'still the last green');

  // The next night, master hasn't moved: it says so, and runs nothing.
  const next = new Date(2026, 11, 11, 3, 5);
  gates.length = 0;
  await runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['ky'], worktrees: { ky: s.repo }, force: false, dryRun: false, now: () => next, runGate: (g) => { gates.push(g); return { stdout: '', status: 0 }; } }, () => undefined);
  assert.deepEqual(gates, []);
  assert.match(readFileSync(join(s.vault, 'Night reports', '2026-12-10.md'), 'utf8'), /\*\*Windows build and tests\*\* \(knottyyoga, `.{7}`\): didn't run: nothing merged since the last night run on `.{7}`\./);

  // Forced again while the item is still open: no second item.
  await runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['ky'], worktrees: { ky: s.repo }, force: true, dryRun: false, now: () => next,
    runGate: () => ({ stdout: `  log: ${s.log} (1.0 min)\nky-win: FAILED: x\n`, status: 1 }) }, () => undefined);
  assert.equal(existsSync(join(s.vault, 'Queued', 'Windows nightly knottyyoga 2026-12-11.md')), false);
  assert.match(readFileSync(join(s.vault, 'Night reports', '2026-12-10.md'), 'utf8'), /Finding: \[\[Windows nightly knottyyoga 2026-12-10\]\] \(still open\)/);
});

test('a night worktree with files git thinks changed is checked out all the same (12/15 to 12/18)', async () => {
  const s = scratch();
  writeFileSync(join(s.repo, 'f.txt'), 'changed under the night run');
  const code = await runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['knottyyoga'], worktrees: { ky: s.repo }, force: false, dryRun: false,
    now: () => new Date(2026, 11, 10, 2, 0), runGate: (g) => ({ stdout: `${g}: 10 passed\n`, status: 0 }) }, () => undefined);
  assert.equal(code, 0);
  assert.equal(readFileSync(join(s.repo, 'f.txt'), 'utf8'), 'Use far as a name');
  assert.equal(JSON.parse(readFileSync(join(s.state, 'windows.json'), 'utf8')).knottyyoga.lastGreen, s.head);
});

test("a repo that can't be checked out says so in the Night report and the 9 AM summary, and isn't marked as run", async () => {
  const s = scratch();
  const missing = join(s.root, 'not-a-repo');
  mkdirSync(missing);
  const code = await runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['knottyyoga'], worktrees: { ky: missing }, force: false, dryRun: false,
    now: () => new Date(2026, 11, 10, 2, 0), runGate: () => { throw new Error('no gate should run'); } }, () => undefined);
  assert.equal(code, 1);
  assert.match(readFileSync(join(s.vault, 'Night reports', '2026-12-09.md'), 'utf8'), /\(knottyyoga, `.{7}`\): failed: couldn't run: /);
  assert.match(readFileSync(s.held, 'utf8'), /Windows nightly: knottyyoga couldn't run/);
  assert.equal(JSON.parse(readFileSync(join(s.state, 'windows.json'), 'utf8')).knottyyoga.lastRun, s.green);
});

test('everything the night run starts has its window hidden: the tick starts it with no console (12/19)', () => {
  const source = readFileSync(new URL('../windows.mts', import.meta.url), 'utf8');
  const calls = source.match(/spawnSync\([^;]*?\}\)/gs) ?? [];
  assert.ok(calls.length >= 3, 'git, the gates and npm ci');
  for (const call of calls) assert.match(call, /windowsHide: true/, call.slice(0, 80));
});

test('a green night records the commit as the last green one', async () => {
  const s = scratch();
  const code = await runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['knottyyoga'], worktrees: { ky: s.repo }, force: false, dryRun: false,
    now: () => new Date(2026, 11, 10, 2, 0), runGate: (g) => ({ stdout: `${g}: 10 passed\n`, status: 0 }) }, () => undefined);
  assert.equal(code, 0);
  assert.equal(JSON.parse(readFileSync(join(s.state, 'windows.json'), 'utf8')).knottyyoga.lastGreen, s.head);
  assert.equal(existsSync(join(s.vault, 'Queued')), false);
  assert.match(readFileSync(join(s.vault, 'Night reports', '2026-12-09.md'), 'utf8'), /\(knottyyoga, `.{7}`\): passed: ky-win: 10 passed; ky-ui-win: 10 passed/);
});

test("a gate the queue never started didn't run: no work item, a line in the 9 AM summary, and the next night tries that commit again (12/22)", async () => {
  const s = scratch();
  const gates: string[] = [];
  const night = (day: number, uiStarts: boolean) => runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['knottyyoga'], worktrees: { ky: s.repo }, force: false, dryRun: false,
    now: () => new Date(2026, 11, day, 2, 0),
    runGate: (g) => {
      gates.push(g);
      return g === 'ky-ui-win' && !uiStarts
        ? { stdout: '[4:24 AM] knottyyoga ui Windows for night: queued, priority 5 Someday\nWaiting for the machine: only 4.3 GB free, needs 10\n', stderr: 'Gave up after 180 minutes. Still busy: only 4.3 GB free, needs 10\n', status: 1 }
        : { stdout: `  log: ${s.log} (1.0 min)\n${g}: 10 passed\n`, status: 0 };
    } }, () => undefined);
  const state = () => JSON.parse(readFileSync(join(s.state, 'windows.json'), 'utf8')).knottyyoga;
  assert.equal(await night(10, false), 0);
  assert.equal(existsSync(join(s.vault, 'Queued')), false, 'nothing failed, so there is nothing to fix');
  assert.match(readFileSync(join(s.vault, 'Night reports', '2026-12-09.md'), 'utf8'), /\): didn't run: ky-win: 10 passed; ky-ui-win never started: Gave up after 180 minutes/);
  assert.match(readFileSync(s.held, 'utf8'), /wasn't all tested on .{7}: ky-ui-win never started/);
  assert.equal(state().lastRun, s.green);
  assert.equal(state().lastGreen, s.green);
  assert.equal(await night(11, true), 0);
  assert.deepEqual(gates, ['ky-win', 'ky-ui-win', 'ky-win', 'ky-ui-win']);
  assert.equal(state().lastGreen, s.head);
});

test("the night works in the owner's vault and state folder, unless it's told others", () => {
  const saved = process.env.WORKSTATION_TOOLS_STATE;
  const folder = mkdtempSync(join(tmpdir(), 'wst-night-state-'));
  try {
    process.env.WORKSTATION_TOOLS_STATE = folder;
    const owner = JSON.parse(readFileSync(process.env.WST_OWNER_CONFIG!, 'utf8'));
    const usual = parseOptions([]);
    assert.deepEqual([usual.vault, usual.state, usual.held], [owner.folders.work_vault, join(folder, 'nightly'), join(folder, 'outbox.jsonl')]);
    const told = parseOptions(['--vault', 'v', '--state', 's', '--held', 'h']);
    assert.deepEqual([told.vault, told.state, told.held], ['v', 's', 'h']);
  } finally {
    if (saved === undefined) delete process.env.WORKSTATION_TOOLS_STATE; else process.env.WORKSTATION_TOOLS_STATE = saved;
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the night worktree is in the owner's worktrees folder, and its builds use the processors the owner gives one", async () => {
  const s = scratch();
  const [config, worktrees] = [process.env.WST_OWNER_CONFIG!, join(s.root, 'wt')];
  try {
    process.env.WST_OWNER_CONFIG = join(s.root, 'owner.config');
    const owner = JSON.parse(readFileSync(config, 'utf8'));
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...owner, folders: { ...owner.folders, worktrees }, machine: { cpus_per_build: 6 } }));
    mkdirSync(join(worktrees, 'ky'), { recursive: true });
    const run = () => runNight({ vault: s.vault, state: s.state, held: s.held, repos: ['ky'], worktrees: {}, force: true, dryRun: false, runGate: (g) => ({ stdout: `${g}: 3 passed\n`, status: 0 }) }, () => undefined);
    await run();
    const night = join(worktrees, 'ky', 'night');
    assert.equal(git(night, 'rev-parse', 'HEAD'), s.head);
    const stream = JSON.parse(readFileSync(join(night, 'stream.json'), 'utf8'));
    assert.deepEqual([stream.cpus, stream.repos], [6, { knottyyoga: night }]);
    // A changed setting reaches the worktree the next night; a slot's own stream.json is left as it is.
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...owner, folders: { ...owner.folders, worktrees }, machine: { cpus_per_build: 3 } }));
    await run();
    assert.deepEqual(JSON.parse(readFileSync(join(night, 'stream.json'), 'utf8')), { ...stream, cpus: 3 });
    const slots = JSON.stringify({ name: 'a', slot: 'a', cpus: 6 });
    writeFileSync(join(night, 'stream.json'), slots);
    await run();
    assert.equal(readFileSync(join(night, 'stream.json'), 'utf8'), slots);
  } finally {
    process.env.WST_OWNER_CONFIG = config;
    rmSync(s.root, { recursive: true, force: true });
  }
});
