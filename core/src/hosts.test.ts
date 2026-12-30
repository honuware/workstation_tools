// Cloud slot hosts (cloud design §4.2, §4.9): the host notes, the path map both ways, the prompt's backtick fix,
// ssh through the stand-in (fake-host-ssh.ts), starting a host through the AWS stand-in, and the shared cap.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  askHealth, aws, clearNotStarted, cloudSpent, fixPromptPaths, getHost, gitSshCommand, hostForSlot, hostProblems, hostSpent, hostsReport, isCloudSlot, leastFree, loadHosts, machineLimits, mapJson, mapText, notStartedLately,
  parseSlots, reachable, readHours, readingsFile, recordHours, recordNotStarted, recordReading, remoteCommand, ssh, sshArgs, startHost, toLocal, toRemote, underCap, withSessionManagerPlugin,
} from './hosts.ts';
import type { Host } from './hosts.ts';
import { toolsDir } from './paths.ts';
import { refreshSpent } from './remote.ts';
import { makeCloud, makeHome } from './testing/cloud-host.ts';
import { makeWorld, writeItemNote, writeLibraryNote, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
beforeEach(() => {
  w = makeWorld();
});

/** A host as the real notes give it, and this machine's real folders, as Windows strings (pure functions). */
const HOST: Host = {
  name: 'cloud-1', kind: 'aws', ssh: 'wst-cloud-1', instance: 'i-1', region: 'us-west-2', root: '/home/ubuntu', slots: new Map([['knottyyoga', ['f']]]),
  pricePerHour: 0.4, diskPerMonth: 12, capUsd: 200, capUntil: '2027-01-03', use: 'when-local-full', autoStart: true, idleStopMinutes: 30,
  market: 'spot', setUp: '2026-12-21 09:00', spentUsd: 0, address: '', cpus: 0, memoryGb: 0, path: '',
};
const WINDOWS = {
  WORKSTATION_WORK_VAULT: 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work',
  WORKSTATION_TOOLS_STATE: 'C:\\Users\\mason\\AppData\\Local\\workstation_tools',
  WORKSTATION_WORKTREE_ROOT: 'C:\\Users\\mason\\wt',
};
function onWindowsFolders(): void {
  Object.assign(process.env, WINDOWS);
}
afterEach(() => {
  Object.assign(process.env, { WORKSTATION_WORK_VAULT: w.vault, WORKSTATION_TOOLS_STATE: w.state, WORKSTATION_WORKTREE_ROOT: w.wt });
});

describe('the path map', () => {
  it('maps the four folders both ways, with spaces, backslashes and either case of a Windows path', () => {
    onWindowsFolders();
    const pairs: [string, string][] = [
      ['C:\\Users\\mason\\Documents\\Obsidian\\Agent Work\\media\\Beta 12.4f\\run-1\\contact-sheet.jpg', '/home/ubuntu/Obsidian/Agent Work/media/Beta 12.4f/run-1/contact-sheet.jpg'],
      ['C:\\Users\\mason\\Documents\\Obsidian\\Knotty Yoga\\Claude\\Better using Claude.md', '/home/ubuntu/Obsidian/Knotty Yoga/Claude/Better using Claude.md'],
      ['C:\\Users\\mason\\AppData\\Local\\workstation_tools\\runs\\2026-12-21\\beta-1-build-1', '/home/ubuntu/wst-state/runs/2026-12-21/beta-1-build-1'],
      ['C:\\Users\\mason\\wt\\ky\\f', '/home/ubuntu/wt/ky/f'],
      ['C:\\Users\\mason\\wt', '/home/ubuntu/wt'],
      [path.join(toolsDir(), 'workflow', 'settings', 'build.json'), '/home/ubuntu/workstation_tools/workflow/settings/build.json'],
    ];
    for (const [local, remote] of pairs) {
      expect(toRemote(HOST, local)).toBe(remote);
      expect(toLocal(HOST, remote)).toBe(local);
    }
    expect(toRemote(HOST, 'c:\\users\\MASON\\wt\\ky\\f')).toBe('/home/ubuntu/wt/ky/f');
    expect(toRemote(HOST, 'C:/Users/mason/wt/ky/f')).toBe('/home/ubuntu/wt/ky/f');
    // JSON's escaped backslashes are one separator.
    expect(mapText(HOST, JSON.stringify({ run: 'C:\\Users\\mason\\wt\\ky\\f\\ui' }), 'toRemote')).toBe('{"run":"/home/ubuntu/wt/ky/f/ui"}');
  });

  it('leaves alone paths that only nearly match, and paths in no folder of the map', () => {
    onWindowsFolders();
    for (const p of ['C:\\Users\\mason\\wt2\\ky\\k', 'C:\\Users\\mason\\Documents\\Obsidian2\\x.md', 'C:\\Users\\mason\\source\\repos\\knottyyoga', 'D:\\Users\\mason\\wt\\ky']) expect(toRemote(HOST, p)).toBe(p);
    for (const p of ['/home/ubuntu/wt2/ky/k', '/home/ubuntu/.claude/projects/x.jsonl', '/home/ubuntuX/wt', '/tmp/x']) expect(toLocal(HOST, p)).toBe(p);
  });

  it('maps paths inside running text: a gate log line, quoted and unquoted paths with spaces, a command', () => {
    onWindowsFolders();
    expect(mapText(HOST, '  log: C:\\Users\\mason\\AppData\\Local\\workstation_tools\\queue\\logs\\x.log (3 min)\n', 'toRemote')).toBe('  log: /home/ubuntu/wst-state/queue/logs/x.log (3 min)\n');
    expect(mapText(HOST, 'cat "C:\\Users\\mason\\Documents\\Obsidian\\Agent Work\\For you\\a b.md" | head', 'toRemote')).toBe('cat "/home/ubuntu/Obsidian/Agent Work/For you/a b.md" | head');
    expect(mapText(HOST, 'see C:\\Users\\mason\\Documents\\Obsidian\\Agent Work\\media\\x and more', 'toRemote')).toBe('see /home/ubuntu/Obsidian/Agent Work/media/x and more');
    expect(mapText(HOST, 'cd /home/ubuntu/wt/ky/k && git push origin HEAD', 'toLocal')).toBe('cd C:\\Users\\mason\\wt\\ky\\k && git push origin HEAD');
    expect(mapText(HOST, "Edit '/home/ubuntu/Obsidian/Agent Work/Active/Beta 1.md'", 'toLocal')).toBe("Edit 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work\\Active\\Beta 1.md'");
    expect(mapText(HOST, 'cp /home/ubuntu/wt/ky/k/a /tmp/b', 'toLocal')).toBe('cp C:\\Users\\mason\\wt\\ky\\k\\a /tmp/b');
    expect(mapText(HOST, 'x/home/ubuntu/wt/a and /home/ubuntu/wtx/a', 'toLocal')).toBe('x/home/ubuntu/wt/a and /home/ubuntu/wtx/a');
  });

  it("maps every string in a hook's input", () => {
    onWindowsFolders();
    const input = { cwd: '/home/ubuntu/wt/ky/k', tool_name: 'Bash', tool_input: { command: 'git -C /home/ubuntu/wt/ky/k status' }, n: 3 };
    expect(mapJson(HOST, input, 'toLocal')).toEqual({ cwd: 'C:\\Users\\mason\\wt\\ky\\k', tool_name: 'Bash', tool_input: { command: 'git -C C:\\Users\\mason\\wt\\ky\\k status' }, n: 3 });
  });

  it("fixes a cloud prompt's backticked paths and leaves its regexes alone", () => {
    const prompt = [
      'Write `/home/ubuntu/Obsidian/Agent Work\\media\\Beta 1\\walkthrough.mjs` and `templates\\sections\\break-it.md`.',
      'Run `node --experimental-strip-types /home/ubuntu/workstation_tools\\streams\\slot-server.mts helper /home/ubuntu/wt/ky/k <arguments>`.',
      'Never `git\\s+push`; outside backticks C:\\x\\y stays.',
    ].join('\n');
    expect(fixPromptPaths(HOST, prompt).split('\n')).toEqual([
      'Write `/home/ubuntu/Obsidian/Agent Work/media/Beta 1/walkthrough.mjs` and `templates/sections/break-it.md`.',
      'Run `node --experimental-strip-types /home/ubuntu/workstation_tools/streams/slot-server.mts helper /home/ubuntu/wt/ky/k <arguments>`.',
      'Never `git\\s+push`; outside backticks C:\\x\\y stays.',
    ]);
  });
});

describe('the host notes', () => {
  it('reads each note in Hosts with the properties cloudProvision writes, its slots, and which slots are cloud slots', () => {
    makeCloud(w, { name: 'cloud-1', letter: 'f' });
    makeCloud(w, { name: 'cloud-2', letter: 'g', props: { use: 'first', auto_start: false, market: 'on-demand', spent_usd: 3.25 } });
    fs.writeFileSync(path.join(w.vault, 'Hosts', 'Notes.md'), '# not a host\n');
    expect(loadHosts().map((h) => h.name)).toEqual(['cloud-1', 'cloud-2']);
    expect(getHost('cloud-2')).toMatchObject({ ssh: 'wst-cloud-2', use: 'first', autoStart: false, market: 'on-demand', setUp: '2026-12-21 09:00', spentUsd: 3.25, capUsd: 200, capUntil: '2027-01-03', idleStopMinutes: 30 });
    expect(hostForSlot('app', 'g')?.name).toBe('cloud-2');
    expect(isCloudSlot('app', 'f')).toBe(true);
    expect(isCloudSlot('app', 'a')).toBe(false);
    expect(isCloudSlot('other', 'f')).toBe(false);
    expect(hostProblems()).toEqual([]);
    expect([...parseSlots(['knottyyoga=f', 'server_components=f, knottyyoga=g'])]).toEqual([['knottyyoga', ['f', 'g']], ['server_components', ['f']]]);
    expect([...parseSlots('knottyyoga=f g; other=h')]).toEqual([['knottyyoga', ['f', 'g']], ['other', ['h']]]);
  });

  it("names a letter this machine's slots or merge slot use, a letter two hosts share, an unknown repo and a host not set up", () => {
    makeCloud(w, { name: 'cloud-1', letter: 'c' });
    makeCloud(w, { name: 'cloud-2', letter: 'f' });
    makeCloud(w, { name: 'cloud-3', letter: 'f', props: { set_up: '' } });
    makeCloud(w, { name: 'cloud-4', repo: 'nothing', letter: 'm' });
    const problems = hostProblems();
    expect(problems).toContain("cloud-1: app slot c is one of this machine's (a to c, the last for merges).");
    expect(problems).toContain("cloud-3: app slot f is also cloud-2's.");
    expect(problems).toContain('cloud-3: not set up yet (`wst cloudSetup --host cloud-3` in a normal console).');
    expect(problems).toContain('cloud-4: slots names nothing, which has no repo note.');
    expect(hostsReport().filter((l) => l.startsWith('Problem:'))).toHaveLength(problems.length);
  });

  it('refuses the production profile and the default one by name, before running the AWS CLI', () => {
    const cloud = makeCloud(w);
    for (const profile of ['knottyyoga-deploy', 'default', 'other']) expect(() => aws(cloud.host(), ['ec2', 'describe-instances'], { profile })).toThrow(new RegExp(`'${profile}' is refused`));
    expect(fs.existsSync(cloud.awsLog)).toBe(false);
  });

  it("maps a library's checkout here to its clone on the host (repos/<name>)", () => {
    const here = path.join(w.root, 'server_components');
    writeLibraryNote(w, here, ['app']);
    const cloud = makeCloud(w);
    expect(toRemote(cloud.host(), path.join(here, 'database_server', 'x.sql'))).toBe(`${cloud.root}/repos/server_components/database_server/x.sql`);
    expect(toLocal(cloud.host(), `${cloud.root}/repos/server_components`)).toBe(here);
  });
});

describe('ssh', () => {
  it('sends the words exactly as given, runs them in the host folder with none of this machine\'s folders', () => {
    const cloud = makeCloud(w);
    const words = ['x', "it's", 'a b', '$HOME', '', 'C:\\back\\slash'];
    const r = ssh(cloud.host(), ['node', '-e', 'process.stdout.write(JSON.stringify({ args: process.argv.slice(1), cwd: process.cwd(), vault: process.env.WORKSTATION_WORK_VAULT ?? null, root: process.env.WST_REMOTE_ROOT }))', ...words]);
    expect(r.code).toBe(0);
    const seen = JSON.parse(r.stdout);
    expect(seen.args).toEqual(words);
    expect(path.resolve(seen.cwd)).toBe(path.resolve(cloud.root));
    expect(seen.vault).toBeNull();
    expect(seen.root).toBe(cloud.root);
    expect(remoteCommand(['a b', "it's"])).toBe(`'a b' 'it'\\''s'`);
  });

  it('a host that is down answers 255, and reachable says so', () => {
    const cloud = makeCloud(w);
    expect(reachable(cloud.host())).toBe(true);
    cloud.down();
    expect(reachable(cloud.host())).toBe(false);
    expect(ssh(cloud.host(), ['true']).code).toBe(255);
    cloud.up();
    expect(reachable(cloud.host())).toBe(true);
  });

  it('git pushes to and fetches from the host\'s clone through the same ssh (GIT_SSH_COMMAND)', () => {
    const cloud = makeCloud(w);
    const clone = `${cloud.root}/wt/ky/f`;
    w.git(w.root, 'clone', '--quiet', w.repo, clone);
    w.git(clone, 'config', 'receive.denyCurrentBranch', 'updateInstead');
    const env = { ...process.env, GIT_SSH_COMMAND: gitSshCommand() };
    const head = w.commit(w.repo, 'greeting.txt', 'hi there\n', 'a change here');
    const push = spawnSync('git', ['push', `wst-cloud-1:${clone}`, 'master'], { cwd: w.repo, env, encoding: 'utf8' });
    expect(push.status, push.stderr).toBe(0);
    expect(fs.readFileSync(`${clone}/greeting.txt`, 'utf8')).toBe('hi there\n');
    const back = w.commit(clone, 'greeting.txt', 'from the cloud\n', 'a change there');
    const fetch = spawnSync('git', ['fetch', `wst-cloud-1:${clone}`, 'master:refs/remotes/cloud/master'], { cwd: w.repo, env, encoding: 'utf8' });
    expect(fetch.status, fetch.stderr).toBe(0);
    expect(w.git(w.repo, 'rev-parse', 'refs/remotes/cloud/master')).toBe(back);
    expect(w.git(w.repo, 'rev-parse', 'refs/remotes/cloud/master~1')).toBe(head);
  });
});

describe("the Session Manager plugin on an ssh or aws child's PATH", () => {
  const there = (): boolean => true;
  const PLUGIN = 'C:\\Program Files\\Amazon\\SessionManagerPlugin\\bin';
  // Where it is comes from owner.config; the tests' world has none (testing/world.ts).
  const withPlugin = (env: NodeJS.ProcessEnv, o: Parameters<typeof withSessionManagerPlugin>[1]): NodeJS.ProcessEnv => withSessionManagerPlugin(env, { folder: PLUGIN, ...o });

  it('goes first on Windows when its folder is there and the PATH lacks it, whatever the PATH key is called', () => {
    expect(withPlugin({ Path: 'C:\\Windows;C:\\Tools' }, { platform: 'win32', exists: there })).toEqual({ Path: `${PLUGIN};C:\\Windows;C:\\Tools` });
    expect(withPlugin({ PATH: 'C:\\Windows' }, { platform: 'win32', exists: there }).PATH).toBe(`${PLUGIN};C:\\Windows`);
    expect(withPlugin({}, { platform: 'win32', exists: there }).Path).toBe(PLUGIN);
  });

  it('changes nothing when it is on the PATH already (any case, a trailing slash), not installed, or off Windows', () => {
    const on = { Path: `C:\\Windows;${PLUGIN.toLowerCase()}\\` };
    expect(withPlugin(on, { platform: 'win32', exists: there })).toBe(on);
    const env = { Path: 'C:\\Windows' };
    expect(withPlugin(env, { platform: 'win32', exists: () => false })).toBe(env);
    expect(withPlugin({ PATH: '/usr/bin' }, { platform: 'linux', exists: there })).toEqual({ PATH: '/usr/bin' });
  });

  it('is looked for where owner.config says, and nowhere when it says nothing', () => {
    const env = { Path: 'C:\\Windows' };
    const folders = { work_vault: w.vault, repos: w.root, worktrees: w.wt };
    const given = process.env.WST_SESSION_MANAGER_PLUGIN;
    delete process.env.WST_SESSION_MANAGER_PLUGIN;
    try {
      writeOwner(w.state, folders, { machine: { cpus_per_build: 4, aws_session_plugin: 'D:\\aws plugin\\bin' } });
      expect(withSessionManagerPlugin(env, { platform: 'win32', exists: there })).toEqual({ Path: 'D:\\aws plugin\\bin;C:\\Windows' });
      writeOwner(w.state, folders, { machine: { cpus_per_build: 4 } });
      expect(withSessionManagerPlugin(env, { platform: 'win32', exists: there })).toBe(env);
    } finally {
      if (given !== undefined) process.env.WST_SESSION_MANAGER_PLUGIN = given;
    }
  });

  it('is on the PATH ssh runs with (12/21: a tick started before the plugin was installed lost every host)', () => {
    const cloud = makeCloud(w);
    const plugin = path.join(w.root, 'SessionManagerPlugin', 'bin');
    fs.mkdirSync(plugin, { recursive: true });
    process.env.WST_SESSION_MANAGER_PLUGIN = plugin;
    try {
      const r = ssh(cloud.host(), ['node', '-e', 'process.stdout.write(process.env.PATH ?? process.env.Path ?? "")']);
      expect(r.code, r.stderr).toBe(0);
      const first = r.stdout.split(path.delimiter)[0];
      if (process.platform === 'win32') expect(first).toBe(plugin);
      else expect(r.stdout.split(path.delimiter)).not.toContain(plugin);
    } finally {
      delete process.env.WST_SESSION_MANAGER_PLUGIN;
    }
  });
});

describe('starting a host', () => {
  const accountOk = (): string => '222222222222';

  it('checks the account, starts a stopped host with the cloud profile and region, then waits for ssh', () => {
    const cloud = makeCloud(w);
    cloud.down();
    let checked = 0;
    expect(startHost(cloud.host(), { checkAccount: () => { checked++; return accountOk(); }, pollMs: 50, waitMs: 5_000 })).toEqual({ ok: true, why: '' });
    expect(checked).toBe(1);
    const calls = fs.readFileSync(cloud.awsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(calls).toEqual([['ec2', 'start-instances', '--instance-ids', 'i-cloud10000', '--region', 'us-west-2', '--profile', 'wst-cloud', '--output', 'json']]);
  });

  it("starts nothing when the account check refuses (the profile reaches production)", () => {
    const cloud = makeCloud(w);
    cloud.down();
    const r = startHost(cloud.host(), { checkAccount: () => { throw new Error('The profile wst-cloud reaches account 111111111111, which is the production account.'); }, pollMs: 50, waitMs: 1_000 });
    expect(r).toEqual({ ok: false, why: "cloud-1 wasn't started: The profile wst-cloud reaches account 111111111111, which is the production account." });
    expect(fs.existsSync(cloud.awsLog)).toBe(false);
  });

  it("says why when AWS refuses, and doesn't call AWS for a running host or one with auto_start off", () => {
    const cloud = makeCloud(w);
    expect(startHost(cloud.host(), { checkAccount: accountOk }).ok).toBe(true);
    expect(fs.existsSync(cloud.awsLog)).toBe(false);
    cloud.down();
    process.env.WST_FAKE_AWS_FAIL = 'no spot capacity';
    try {
      const r = startHost(cloud.host(), { checkAccount: accountOk, pollMs: 50, waitMs: 1_000 });
      expect(r.ok).toBe(false);
      expect(r.why).toMatch(/^AWS wouldn't start cloud-1: .*no spot capacity/);
    } finally {
      delete process.env.WST_FAKE_AWS_FAIL;
    }
    const off = makeCloud(w, { name: 'cloud-2', letter: 'g', props: { auto_start: false } });
    off.down();
    expect(startHost(off.host(), { checkAccount: accountOk })).toEqual({ ok: false, why: "cloud-2 doesn't answer, and auto_start is off in its note." });
  });

  it('gives ssh only -o options, then the alias: the shape both ssh stand-ins read', () => {
    const cloud = makeCloud(w);
    const args = sshArgs(cloud.host(), { forwardPort: 40123 });
    expect(args.slice(-1)).toEqual(['wst-cloud-1']);
    for (let i = 0; i < args.length - 1; i += 2) expect(args[i]).toBe('-o');
    expect(args).toContain('RemoteForward=127.0.0.1:40123 127.0.0.1:40123');
    expect(args).toContain('ServerAliveInterval=15');
    // A session's own connection rides out 2 minutes of silence; a short call that's safe to repeat, 45 s.
    expect(args).toContain('ServerAliveCountMax=8');
    expect(sshArgs(cloud.host(), { quick: true })).toEqual(expect.arrayContaining(['ServerAliveCountMax=3', 'ConnectTimeout=30']));
  });
});

describe('the cap', () => {
  it('counts boot hours times the price, and the disk by each day begun from the first boot', () => {
    const cloud = makeCloud(w);
    // 10 h x 0.40 = 4.00; 22nd, 23rd and part of the 24th: 3 days x 12 x 12 / 365 = 1.18.
    const hours = { hours: 10, since: new Date(2026, 11, 22, 9).toISOString(), at: '' };
    expect(hostSpent(cloud.host(), hours, new Date(2026, 11, 24, 10))).toBeCloseTo(5.18, 2);
    expect(cloudSpent(new Date(2026, 11, 24, 10), loadHosts(), { 'cloud-1': hours })).toEqual({ usd: 5.18, byHost: { 'cloud-1': 5.18 } });
    // Nothing heard from the host yet: its note's spent_usd stands.
    const noted = makeCloud(w, { name: 'cloud-2', letter: 'g', props: { spent_usd: 7.5 } });
    expect(hostSpent(noted.host(), undefined)).toBe(7.5);
  });

  it('is under the cap, then at it across hosts together, and refuses after cap_until', () => {
    makeCloud(w, { name: 'cloud-1', letter: 'f' });
    makeCloud(w, { name: 'cloud-2', letter: 'g' });
    const at = new Date(2026, 11, 26, 12);
    recordHours(getHost('cloud-1'), { hours: 200, since: '' }, at);
    recordHours(getHost('cloud-2'), { hours: 200, since: '' }, at);
    // 80 + 80 of 200: under.
    expect(underCap(at)).toEqual({ ok: true });
    expect(recordHours(getHost('cloud-2'), { hours: 300, since: '' }, at)).toBe(120);
    // 80 + 120 = 200: at the cap.
    const full = underCap(at);
    expect(full.ok).toBe(false);
    expect(full.why).toBe('The cloud slots have spent about 200.00 USD of their 200 USD cap (to 2027-01-03), so no cloud slot starts until the cap is raised in the host notes.');
    // The note gets spent_usd only; the hours stay in the kernel's state.
    expect(fs.readFileSync(getHost('cloud-2').path, 'utf8')).toMatch(/^spent_usd: 120$/m);
    expect(fs.readFileSync(getHost('cloud-2').path, 'utf8')).not.toMatch(/hours/);
    expect(readHours()['cloud-2']).toMatchObject({ hours: 300 });
    recordHours(getHost('cloud-2'), { hours: 1, since: '' }, at);
    expect(underCap(new Date(2027, 0, 3, 23, 0)).ok).toBe(true);
    const after = underCap(new Date(2027, 0, 4, 0, 1));
    expect(after).toEqual({ ok: false, why: 'The cloud cap ran until 2027-01-03: set a new cap_until and cap_usd in the host notes to use the cloud slots again.' });
  });

  it("holds the smallest cap of the notes, and refuses with no host notes", () => {
    expect(underCap()).toEqual({ ok: false, why: 'There are no host notes in Hosts.' });
    makeCloud(w, { name: 'cloud-1', letter: 'f', props: { spent_usd: 12 } });
    makeCloud(w, { name: 'cloud-2', letter: 'g', props: { cap_usd: 10 } });
    expect(underCap(new Date(2026, 11, 26)).why).toMatch(/about 12\.00 USD of their 10 USD cap/);
  });
});

describe('a machine at home', () => {
  const write = (name: string, lines: string[]): void => {
    fs.mkdirSync(path.join(w.vault, 'Hosts'), { recursive: true });
    fs.writeFileSync(path.join(w.vault, 'Hosts', `${name}.md`), ['---', 'fileClass: Host', ...lines, '---', `# ${name}`, ''].join('\n'));
  };

  it('is read from its note, with nothing of AWS, whatever the note says of it', () => {
    write('build-1', ['kind: home', 'ssh: wst-build-1', 'address: 192.168.1.50', 'root: /home/ubuntu', 'slots: app=n o p', 'use: first', 'cpus: 32', 'memory_gb: 62', 'set_up: 2026-12-31T09:00:00',
      'instance: i-1', 'region: us-west-2', 'price_per_hour: 0.4', 'disk_per_month: 12', 'cap_usd: 1', 'cap_until: 2020-01-01', 'auto_start: true', 'spent_usd: 500']);
    expect(getHost('build-1')).toEqual({
      name: 'build-1', kind: 'home', ssh: 'wst-build-1', address: '192.168.1.50', root: '/home/ubuntu', slots: new Map([['app', ['n', 'o', 'p']]]), use: 'first', cpus: 32, memoryGb: 62,
      setUp: '2026-12-31T09:00:00', instance: '', region: '', pricePerHour: 0, diskPerMonth: 0, capUsd: 0, capUntil: '', autoStart: false, idleStopMinutes: 0, market: '', spentUsd: 0,
      path: path.join(w.vault, 'Hosts', 'build-1.md'),
    });
    expect(hostProblems()).toEqual([]);
  });

  it("leaves today's two AWS notes, which have no kind, as they were: every property, no problem, the same cap", () => {
    // The two notes as they stood on 12/29/2026, less their account's ids.
    const note = (n: number, slots: string, price: number, spent: number): string[] => [`ssh: wst-cloud-${n}`, `instance: i-${n}`, 'region: us-west-2', 'root: /home/ubuntu', `slots: ${slots}`, 'market: spot', `price_per_hour: ${price}`,
      'disk_per_month: 12', 'cap_usd: 102', 'cap_until: 2027-01-03', 'use: off', 'auto_start: true', 'idle_stop_minutes: 30', 'set_up: 2026-12-22T02:38:32', `spent_usd: ${spent}`];
    write('cloud-1', note(1, 'app=f', 0.1872, 18.43));
    write('cloud-2', note(2, 'app=g o u', 0.2832, 24.87));
    const both = loadHosts();
    expect(both[0]).toEqual({
      name: 'cloud-1', kind: 'aws', ssh: 'wst-cloud-1', instance: 'i-1', region: 'us-west-2', root: '/home/ubuntu', slots: new Map([['app', ['f']]]), pricePerHour: 0.1872, diskPerMonth: 12, capUsd: 102,
      capUntil: '2027-01-03', use: 'off', autoStart: true, idleStopMinutes: 30, market: 'spot', setUp: '2026-12-22T02:38:32', spentUsd: 18.43, address: '', cpus: 0, memoryGb: 0, path: path.join(w.vault, 'Hosts', 'cloud-1.md'),
    });
    expect(both[1]).toMatchObject({ kind: 'aws', slots: new Map([['app', ['g', 'o', 'u']]]), pricePerHour: 0.2832, spentUsd: 24.87, autoStart: true });
    expect(hostProblems()).toEqual([]);
    const at = new Date(2026, 11, 29);
    const alone = { cap: underCap(at), spent: cloudSpent(at), report: hostsReport() };
    expect(alone.report).toEqual([
      'cloud-1 (wst-cloud-1): app f; use off; auto_start on; about 18.43 USD',
      'cloud-2 (wst-cloud-2): app g, o, u; use off; auto_start on; about 24.87 USD',
      expect.stringMatching(/^Together about 43\.30 USD\. /),
    ]);
    // A machine at home beside them changes none of it.
    makeHome(w);
    expect({ cap: underCap(at), spent: cloudSpent(at), report: hostsReport().filter((l) => !l.startsWith('build-1')) }).toEqual(alone);
    expect(loadHosts().filter((h) => h.name !== 'build-1')).toEqual(both);
  });

  it('never has an AWS command run for it, answering or not', () => {
    const home = makeHome(w);
    const accounts: string[] = [];
    const checkAccount = (): void => void accounts.push('asked');
    expect(startHost(home.host(), { checkAccount })).toEqual({ ok: true, why: '' });
    home.down();
    expect(startHost(home.host(), { checkAccount, pollMs: 50, waitMs: 1_000 })).toEqual({ ok: false, why: "build-1 doesn't answer: it's off, or this PC can't reach it." });
    hostsReport({ reach: true });
    home.up();
    hostsReport({ reach: true });
    expect(refreshSpent(home.host())).toBe(0);
    expect(() => aws(home.host(), ['ec2', 'start-instances'])).toThrow('build-1 is a machine at home: no AWS command is run for it.');
    expect(accounts).toEqual([]);
    expect(fs.existsSync(home.awsLog)).toBe(false);
  });

  it('is no part of the cap: it spends nothing, and its note sets none', () => {
    const home = makeHome(w);
    expect(hostSpent(home.host(), { hours: 1000, since: new Date(2026, 0, 1).toISOString(), at: '' })).toBe(0);
    expect(underCap()).toMatchObject({ ok: false });   // no AWS host, so no cloud slot
    makeCloud(w, { props: { spent_usd: 12 } });
    expect(cloudSpent().byHost).toEqual({ 'cloud-1': 12 });
    expect(underCap(new Date(2026, 11, 26))).toEqual({ ok: true });
  });

  it('gets its limits from its own memory and processors', () => {
    const limits = (memoryGb: number, cpus: number) => machineLimits({ kind: 'home', memoryGb, cpus });
    expect(limits(62, 32)).toEqual({ slots: 4, jobs: 3, cpusEach: 10 });
    expect(limits(125, 64)).toEqual({ slots: 8, jobs: 4, cpusEach: 16 });
    expect(limits(31, 12)).toEqual({ slots: 2, jobs: 1, cpusEach: 12 });
    expect(limits(15, 4)).toEqual({ slots: 1, jobs: 1, cpusEach: 4 });
    expect(limits(0, 0)).toBeUndefined();   // not measured yet
    expect(machineLimits({ kind: 'aws', memoryGb: 62, cpus: 32 })).toBeUndefined();
  });

  it("names more slots than its memory holds, a kind it doesn't know, and its own set-up command", () => {
    makeHome(w, { props: { slots: 'app=n o p q r' } });
    expect(hostProblems()).toEqual(['build-1: 5 slots (n, o, p, q, r), and its 62 GB of memory has room for 4, at 15 GB each.']);
    makeHome(w, { props: { set_up: '' } });
    expect(hostProblems()).toEqual(['build-1: not set up yet (`wst hostSetup --host build-1` in a normal console).']);
    makeHome(w);
    makeCloud(w, { props: { kind: 'hom' } });
    expect(hostProblems()).toEqual(["cloud-1: kind is 'hom'; it takes home or aws."]);
  });

  it('is given up after 10 seconds without a connection, an AWS host as before', () => {
    expect(sshArgs(makeHome(w).host(), { quick: true })).toContain('ConnectTimeout=10');
    expect(sshArgs(makeCloud(w).host())).toContain('ConnectTimeout=60');
  });

  it('shows its free memory, free disk, load and what runs on it, by its name', () => {
    const home = makeHome(w);
    writeItemNote(w, 'At work', { status: 'active', stage: 'build', stage_state: 'running', slot: 'n', holds: ['slot:n'] }, 'Active');
    writeItemNote(w, 'Elsewhere', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a'] }, 'Active');
    writeItemNote(w, 'Between stages', { status: 'active', stage: 'review', stage_state: 'pending', slot: 'n' }, 'Active');
    const asked = askHealth(home.host());
    expect(asked.answers).toBe(true);
    for (const n of Object.values(asked.health!)) expect(Number.isFinite(n)).toBe(true);
    expect(asked.health!.totalGb).toBeGreaterThan(asked.health!.freeGb);
    const [line, ...rest] = hostsReport();
    expect(line).toMatch(/^build-1 \(wst-build-1, at home\): app n; use first; up to 3 heavy jobs at once, 10 processors each; answers: [\d.]+ of [\d.]+ GB memory free, \d+ GB disk free, load [\d.]+ on \d+ processors; running: At work \(build, slot n\)$/);
    expect(line).not.toMatch(/cloud|USD/);
    expect(rest).toEqual([]);   // no cap to report
    for (const [hoursAgo, freeGb] of [[5, 9.4], [1, 21]]) recordReading(home.host(), { freeGb, totalGb: 62, diskFreeGb: 800, load: 1, cpus: 32 }, new Date(Date.now() - hoursAgo * 3_600_000));
    expect(hostsReport()[0]).toMatch(/ processors; least memory free in the last 5 h: 9\.4 GB; running: At work \(build, slot n\)$/);
    fs.rmSync(readingsFile(home.host()));
    home.down();
    expect(hostsReport()[0]).toMatch(/; doesn't answer; running: At work \(build, slot n\)$/);
  });

  it('says so when its copy of the tools is too old to tell how it is doing', () => {
    const home = makeHome(w);
    fs.writeFileSync(`${home.root}.broken`, 'remote.ts health');
    expect(askHealth(home.host())).toEqual({ answers: true });
    expect(hostsReport()[0]).toContain("answers, but its copy of the tools can't say how it's doing yet");
    fs.rmSync(`${home.root}.broken`);
  });

  it('keeps two days of readings, and says the least memory free in the last one', () => {
    const host = makeHome(w).host();
    const at = new Date(2027, 0, 5, 12);
    const reading = (hoursAgo: number, freeGb: number): void => recordReading(host, { freeGb, totalGb: 62, diskFreeGb: 800, load: 1, cpus: 32 }, new Date(at.getTime() - hoursAgo * 3_600_000));
    expect(leastFree(host, at)).toBeUndefined();
    for (const [hoursAgo, freeGb] of [[60, 1], [30, 5], [20, 18.5], [2, 11.2], [0, 40]]) reading(hoursAgo, freeGb);
    expect(leastFree(host, at)).toEqual({ gb: 11.2, hours: 20 });
    expect(fs.readFileSync(readingsFile(host), 'utf8').trim().split('\n')).toHaveLength(4);   // the one from 60 hours ago is gone
    fs.appendFileSync(readingsFile(host), '{"at":"2027-');   // cut off by a restart
    expect(leastFree(host, at)).toEqual({ gb: 11.2, hours: 20 });
  });

  it("is used again as soon as it answers, not when its 10 minutes are up", () => {
    const host = makeHome(w).host();
    recordNotStarted(host, 'off');
    expect(notStartedLately(host)).toBe('off');
    clearNotStarted(host);
    expect(notStartedLately(host)).toBe('');
  });
});
