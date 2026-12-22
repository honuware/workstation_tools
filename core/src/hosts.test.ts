// Cloud slot hosts (cloud design §4.2, §4.9): the host notes, the path map both ways, the prompt's backtick fix,
// ssh through the stand-in (fake-ssh.ts), starting a host through the AWS stand-in, and the shared cap.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aws, cloudSpent, fixPromptPaths, getHost, gitSshCommand, hostForSlot, hostProblems, hostSpent, hostsReport, isCloudSlot, loadHosts, mapJson, mapText,
  parseSlots, reachable, recordHours, remoteCommand, ssh, startHost, toLocal, toRemote, underCap,
} from './hosts.ts';
import type { Host } from './hosts.ts';
import { toolsDir } from './paths.ts';
import { makeCloud } from './testing/cloud.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
beforeEach(() => {
  w = makeWorld();
});

/** A host as the real notes give it, and this machine's real folders, as Windows strings (pure functions). */
const HOST: Host = {
  name: 'cloud-1', ssh: 'wst-cloud-1', instance: 'i-1', region: 'us-west-2', root: '/home/ubuntu', slots: new Map([['knottyyoga', ['k']]]),
  pricePerHour: 0.4, diskPerMonth: 12, capUsd: 200, capUntil: '2027-01-03', use: 'when-local-full', autoStart: true, idleStopMinutes: 30,
  awsProfile: 'wst-cloud', capFrom: '2026-12-21', diskSince: '', bootHours: 0, path: '',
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
      ['C:\\Users\\mason\\wt\\ky\\k', '/home/ubuntu/wt/ky/k'],
      ['C:\\Users\\mason\\wt', '/home/ubuntu/wt'],
      [path.join(toolsDir(), 'workflow', 'settings', 'build.json'), '/home/ubuntu/workstation_tools/workflow/settings/build.json'],
    ];
    for (const [local, remote] of pairs) {
      expect(toRemote(HOST, local)).toBe(remote);
      expect(toLocal(HOST, remote)).toBe(local);
    }
    expect(toRemote(HOST, 'c:\\users\\MASON\\wt\\ky\\k')).toBe('/home/ubuntu/wt/ky/k');
    expect(toRemote(HOST, 'C:/Users/mason/wt/ky/k')).toBe('/home/ubuntu/wt/ky/k');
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
  it('reads each note in Hosts, its slots, and which slots are cloud slots', () => {
    makeCloud(w, { name: 'cloud-1', letter: 'k' });
    makeCloud(w, { name: 'cloud-2', letter: 'l', props: { use: 'first', auto_start: false } });
    fs.writeFileSync(path.join(w.vault, 'Hosts', 'Notes.md'), '# not a host\n');
    expect(loadHosts().map((h) => h.name)).toEqual(['cloud-1', 'cloud-2']);
    expect(getHost('cloud-2')).toMatchObject({ ssh: 'wst-cloud-2', use: 'first', autoStart: false, capUsd: 200, capUntil: '2027-01-03', awsProfile: 'wst-cloud' });
    expect(hostForSlot('app', 'l')?.name).toBe('cloud-2');
    expect(isCloudSlot('app', 'k')).toBe(true);
    expect(isCloudSlot('app', 'a')).toBe(false);
    expect(isCloudSlot('other', 'k')).toBe(false);
    expect(hostProblems()).toEqual([]);
    expect([...parseSlots(['knottyyoga=k', 'server_components=k, knottyyoga=l'])]).toEqual([['knottyyoga', ['k', 'l']], ['server_components', ['k']]]);
  });

  it("names a letter this machine's slots or merge slot use, a letter two hosts share, an unknown repo and the production profile", () => {
    makeCloud(w, { name: 'cloud-1', letter: 'c' });
    makeCloud(w, { name: 'cloud-2', letter: 'k' });
    makeCloud(w, { name: 'cloud-3', letter: 'k', props: { aws_profile: 'knottyyoga-deploy' } });
    makeCloud(w, { name: 'cloud-4', repo: 'nothing', letter: 'm' });
    const problems = hostProblems();
    expect(problems).toContain("cloud-1: app slot c is one of this machine's (a to c, the last for merges).");
    expect(problems).toContain("cloud-3: app slot k is also cloud-2's.");
    expect(problems.some((p) => p.startsWith("cloud-3: aws_profile 'knottyyoga-deploy' is refused"))).toBe(true);
    expect(problems).toContain('cloud-4: slots names nothing, which has no repo note.');
    expect(() => aws(getHost('cloud-3'), ['ec2', 'describe-instances'])).toThrow(/knottyyoga-deploy' is refused/);
    expect(hostsReport().filter((l) => l.startsWith('Problem:'))).toHaveLength(problems.length);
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
    const clone = `${cloud.root}/wt/ky/k`;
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

describe('starting a host', () => {
  it('starts a stopped host with the cloud profile and region, then waits for ssh', () => {
    const cloud = makeCloud(w);
    cloud.down();
    expect(startHost(cloud.host(), { pollMs: 50, waitMs: 5_000 })).toEqual({ ok: true, why: '' });
    const calls = fs.readFileSync(cloud.awsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(calls).toEqual([['ec2', 'start-instances', '--instance-ids', 'i-cloud10000', '--region', 'us-west-2', '--profile', 'wst-cloud', '--output', 'json']]);
  });

  it("says why when AWS refuses, and doesn't call AWS for a running host or one with auto_start off", () => {
    const cloud = makeCloud(w);
    expect(startHost(cloud.host()).ok).toBe(true);
    expect(fs.existsSync(cloud.awsLog)).toBe(false);
    cloud.down();
    process.env.WST_FAKE_AWS_FAIL = 'no spot capacity';
    try {
      const r = startHost(cloud.host(), { pollMs: 50, waitMs: 1_000 });
      expect(r.ok).toBe(false);
      expect(r.why).toMatch(/^AWS wouldn't start cloud-1: .*no spot capacity/);
    } finally {
      delete process.env.WST_FAKE_AWS_FAIL;
    }
    const off = makeCloud(w, { name: 'cloud-2', letter: 'l', props: { auto_start: false } });
    off.down();
    expect(startHost(off.host())).toEqual({ ok: false, why: "cloud-2 doesn't answer, and auto_start is off in its note." });
  });
});

describe('the cap', () => {
  it('counts boot hours times the price, and the disk by each day begun', () => {
    const cloud = makeCloud(w, { props: { boot_hours: 10, disk_since: '2026-12-22' } });
    // 10 h x 0.40 = 4.00; 22nd, 23rd and part of the 24th: 3 days x 12 x 12 / 365 = 1.18.
    expect(hostSpent(cloud.host(), new Date(2026, 11, 24, 10))).toBeCloseTo(5.18, 2);
    expect(cloudSpent(new Date(2026, 11, 24, 10))).toEqual({ usd: 5.18, byHost: { 'cloud-1': 5.18 } });
  });

  it('is under the cap, then at it across hosts together, and refuses after cap_until', () => {
    makeCloud(w, { name: 'cloud-1', letter: 'k', props: { boot_hours: 200 } });
    makeCloud(w, { name: 'cloud-2', letter: 'l', props: { boot_hours: 200 } });
    const at = new Date(2026, 11, 26, 12);
    // 80 + 80 of 200: under.
    expect(underCap(at)).toEqual({ ok: true });
    recordHours(getHost('cloud-2'), 300, at);
    // 80 + 120 = 200: at the cap.
    const full = underCap(at);
    expect(full.ok).toBe(false);
    expect(full.why).toBe('The cloud slots have spent about 200.00 USD of their 200 USD cap (to 2027-01-03), so no cloud slot starts until the cap is raised in the host notes.');
    expect(fs.readFileSync(getHost('cloud-2').path, 'utf8')).toMatch(/^boot_hours: 300\nhours_at: 2026-12-26T12:00:00\nspent_usd: 120$/m);
    recordHours(getHost('cloud-2'), 1, at);
    expect(underCap(new Date(2027, 0, 3, 23, 0)).ok).toBe(true);
    const after = underCap(new Date(2027, 0, 4, 0, 1));
    expect(after).toEqual({ ok: false, why: 'The cloud cap ran until 2027-01-03: set a new cap_until and cap_usd in the host notes to use the cloud slots again.' });
  });

  it("holds the smallest cap of the notes, and refuses with no host notes", () => {
    expect(underCap()).toEqual({ ok: false, why: 'There are no host notes in Hosts.' });
    makeCloud(w, { name: 'cloud-1', letter: 'k', props: { boot_hours: 30 } });
    makeCloud(w, { name: 'cloud-2', letter: 'l', props: { cap_usd: 10 } });
    expect(underCap(new Date(2026, 11, 26)).why).toMatch(/about 12\.00 USD of their 10 USD cap/);
  });
});
