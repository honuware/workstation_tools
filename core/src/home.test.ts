// A build machine at home (home.ts): adding it and setting it up, against stand-ins for ssh and ssh-keygen
// (testing/fake-ssh.ts, fake-keygen.ts). Each pretend machine is a folder. The AWS stand-in is on, and logs any call.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudSetup, hostNotePath, setupScriptPath, warmMinutes } from './cloud.ts';
import { freeLetters, homeKey, homeSshBlock, hostAdd, hostSetup, routerBetween, sameNetwork } from './home.ts';
import { getHost, hostProblems, loadHosts } from './hosts.ts';
import { listRepos } from './items.ts';
import { parseArgs } from './kernel.ts';
import { makeCloud } from './testing/cloud-host.ts';
import { addLibrary, makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { readNote, readText, setNoteProperties } from './vault.ts';

const TESTING = path.join(import.meta.dirname, 'testing');
const ENV = ['WST_AWS', 'FAKE_AWS_STATE', 'FAKE_AWS_LOG', 'WST_FAKE_AWS_LOG', 'WST_SSH', 'FAKE_SSH_LOG', 'FAKE_CLOUD', 'WST_SSH_KEYGEN', 'WST_SSH_DIR', 'WST_CLOUD_QUIET', 'WST_NETWORKS', 'FAKE_CHECK', 'FAKE_NEEDS_KEY', 'FAKE_WRONG_PASSWORD', 'FAKE_SETUP_CODE'];
const ONE_NETWORK = { Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }] };
const CHECK = 'machine cpus=32 memory_gb=62 disk_free_gb=870\nhome /home/ubuntu\naddress 192.168.1.50\naddress 172.17.0.1\n';

let w: World;
let hosts: string;   // where the pretend machines are
let sshLog: string;
let awsLog: string;

beforeEach(() => {
  w = makeWorld();
  hosts = path.join(w.root, 'machines');
  sshLog = path.join(w.root, 'ssh.jsonl');
  awsLog = path.join(w.root, 'aws.jsonl');
  fs.mkdirSync(hosts);
  Object.assign(process.env, {
    WST_AWS: path.join(TESTING, 'fake-host-aws.ts'), WST_FAKE_AWS_LOG: awsLog, WST_SSH: path.join(TESTING, 'fake-ssh.ts'), FAKE_SSH_LOG: sshLog, FAKE_CLOUD: hosts,
    WST_SSH_KEYGEN: path.join(TESTING, 'fake-keygen.ts'), WST_SSH_DIR: path.join(w.root, 'dot-ssh'), WST_CLOUD_QUIET: '1', WST_NETWORKS: JSON.stringify(ONE_NETWORK), FAKE_CHECK: CHECK,
  });
  // The world's repo is one a host builds for: its note names its images (none).
  const note = path.join(w.vault, 'Repos', 'app.md');
  fs.writeFileSync(note, readText(note).replace(/^slots:/m, 'cloud_images:\nslots:'));
});
afterEach(() => {
  expect(fs.existsSync(awsLog), 'an aws command was run').toBe(false);
  for (const k of ENV) delete process.env[k];
});

const args = (...argv: string[]) => parseArgs(argv);
const add = (...more: string[]): string => hostAdd(args('--host', 'build-1', '--address', '192.168.1.50', ...more)).join('\n');
const setUp = (): string => hostSetup(args('--host', 'build-1')).join('\n');
const sshConfig = (): string => readText(path.join(w.root, 'dot-ssh', 'config'));
const commands = (): string[] => (fs.existsSync(sshLog) ? readText(sshLog).trim().split('\n').map((l) => JSON.parse(l).command as string) : []);

describe('wst hostAdd', () => {
  it('writes the note, a key for that machine alone and its SSH entry, and gives the machine the key', () => {
    process.env.FAKE_NEEDS_KEY = '1';
    fs.mkdirSync(path.join(w.root, 'dot-ssh'));
    fs.writeFileSync(path.join(w.root, 'dot-ssh', 'config'), 'Host mine\n  HostName example.org\n');
    const out = add();
    const note = readText(hostNotePath('build-1'));
    expect(note).toContain('kind: home\nssh: wst-build-1\naddress: 192.168.1.50\nroot: /home/ubuntu\nslots: app=n o p\nuse: first\n');
    expect(note.split('---')[1]).not.toMatch(/instance|region|price|cap_|auto_start|idle/);
    expect(getHost('build-1')).toMatchObject({ kind: 'home', address: '192.168.1.50', use: 'first', slots: new Map([['app', ['n', 'o', 'p']]]) });
    expect(sshConfig()).toBe(['Host mine', '  HostName example.org', '', ...homeSshBlock('build-1', '192.168.1.50'), ''].join('\n'));
    expect(sshConfig()).toContain('Host wst-build-1\n  HostName 192.168.1.50\n  User ubuntu\n');
    expect(sshConfig()).not.toMatch(/ProxyCommand|aws/);
    // Its own key, which the machine has now, and only the public half.
    expect(path.basename(homeKey('build-1'))).toBe('wst-build-1');
    expect(readText(path.join(hosts, 'wst-build-1', '.ssh', 'authorized_keys'))).toBe(readText(`${homeKey('build-1')}.pub`));
    expect(out).toContain('build-1: took the key');
    expect(out).not.toContain('PRIVATE');
    expect(out).toContain('Next, in this console: `wst hostSetup --host build-1`.');
    expect(hostProblems()).toEqual(['build-1: not set up yet (`wst hostSetup --host build-1` in a normal console).']);
  });

  it('run again with a new address, changes that alone: the key, the slots and `use` stay', () => {
    add();
    setNoteProperties(hostNotePath('build-1'), { use: 'when-local-full', slots: 'app=n' });
    const key = readText(homeKey('build-1'));
    const out = hostAdd(args('--host', 'build-1', '--address', '192.168.1.77')).join('\n');
    expect(readNote(hostNotePath('build-1')).props).toMatchObject({ address: '192.168.1.77', use: 'when-local-full', slots: 'app=n' });
    expect(sshConfig().match(/^Host /gm)).toHaveLength(1);
    expect(sshConfig()).toContain('HostName 192.168.1.77');
    expect(readText(homeKey('build-1'))).toBe(key);
    expect(out).toContain('answers, and has the key');
  });

  it('gives each machine a block and a key of its own', () => {
    add();
    hostAdd(args('--host', 'build-2', '--address', '192.168.1.51', '--slots', '1'));
    expect(sshConfig().match(/^Host .*$/gm)).toEqual(['Host wst-build-1', 'Host wst-build-2']);
    expect(readText(homeKey('build-1'))).toBeTruthy();
    expect(readText(`${homeKey('build-2')}.pub`)).not.toBe(readText(`${homeKey('build-1')}.pub`));
    expect(getHost('build-2').slots).toEqual(new Map([['app', ['q']]]));   // the next free letter
  });

  it('says what to look at when the machine does not take the key, and can be run again', () => {
    Object.assign(process.env, { FAKE_NEEDS_KEY: '1', FAKE_WRONG_PASSWORD: '1' });
    expect(() => add()).toThrow(/didn't take the key[^]*192\.168\.1\.50 is its address, then run the same command again[^]*ssh-keygen -R 192\.168\.1\.50/);
    delete process.env.FAKE_WRONG_PASSWORD;
    expect(add()).toContain('took the key');
  });

  it("names the repos with --repos, and asks for them when no repo's note is ready for a host", () => {
    const note = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(note, readText(note).replace('cloud_images:\n', ''));
    expect(() => add()).toThrow(/name the repos the machine gets slots for: --repos/);
    expect(fs.existsSync(hostNotePath('build-1'))).toBe(false);
    add('--repos', 'app');
    expect(getHost('build-1').slots).toEqual(new Map([['app', ['n', 'o', 'p']]]));
  });

  it('gives the library its apps are built with the same slots, without being asked', () => {
    addLibrary(w);
    const library = path.join(w.vault, 'Repos', 'server_components.md');
    fs.writeFileSync(library, readText(library).replace('cloud_images:\n', ''));   // a library has no images of its own
    expect(readText(library)).not.toContain('cloud_images');
    const out = add();
    expect(getHost('build-1').slots).toEqual(new Map([['app', ['n', 'o', 'p']], ['server_components', ['n', 'o', 'p']]]));
    expect(out).toContain('with slots n, o, p for app, server_components.');
  });

  it('refuses a name or an address it cannot use, and the note of a cloud host', () => {
    for (const name of ['cloud-3', 'cloud', 'Build 1', '../x']) expect(() => hostAdd(args('--host', name, '--address', '192.168.1.50')), name).toThrow(/takes --host with a name/);
    expect(() => hostAdd(args('--host', 'build-1'))).toThrow(/takes --address .* not nothing/);
    for (const address of ['build-1.local', '192.168.1', '192.168.1.500']) expect(() => hostAdd(args('--host', 'build-1', '--address', address)), address).toThrow(/takes --address/);
    expect(() => add('--slots', '0')).toThrow(/--slots takes 1 to 8/);
    fs.mkdirSync(path.join(w.vault, 'Hosts'), { recursive: true });
    fs.writeFileSync(hostNotePath('old-one'), '---\nfileClass: Host\nssh: x\n---\n');
    expect(() => hostAdd(args('--host', 'old-one', '--address', '192.168.1.50'))).toThrow(/isn't a home machine's note/);
  });

  it("takes letters after the cloud hosts' first, then theirs, and never one in use", () => {
    makeCloud(w, { letter: 'o' });
    process.env.WST_SSH = path.join(TESTING, 'fake-ssh.ts');
    // The world's repo has slots a and b, and c is the merges'.
    expect(freeLetters(3, loadHosts(), listRepos())).toEqual(['n', 'p', 'q']);
    expect(freeLetters(14, loadHosts(), listRepos()).slice(-3)).toEqual(['z', 'd', 'e']);
    expect(() => freeLetters(23, loadHosts(), listRepos())).toThrow(/only 22 free slot letters, not 23/);
  });
});

describe('the network between this PC and the machine', () => {
  it('is the same when the address is on one of its own networks, whatever their size', () => {
    expect(sameNetwork('192.168.1.50', ONE_NETWORK)).toEqual({ same: true, mine: ['192.168.1.20'] });
    expect(sameNetwork('192.168.2.50', ONE_NETWORK).same).toBe(false);
    const wide = { Ethernet: [{ address: '10.0.3.4', netmask: '255.255.0.0', family: 'IPv4', internal: false }] };
    expect(sameNetwork('10.0.200.9', wide).same).toBe(true);
    expect(sameNetwork('10.1.200.9', wide).same).toBe(false);
  });

  it("isn't fooled by Docker's and WSL's own networks, or this PC's own loopback", () => {
    const virtual = { ...ONE_NETWORK, 'vEthernet (WSL)': [{ address: '172.20.0.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }], Loopback: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }] };
    expect(sameNetwork('172.20.0.9', virtual)).toEqual({ same: false, mine: ['192.168.1.20'] });
  });

  it('says plainly when a second router stands between, here and at the machine', () => {
    expect(routerBetween('build-1', '192.168.1.50', ONE_NETWORK)).toBe('');
    expect(routerBetween('build-1', '192.168.86.20', ONE_NETWORK)).toMatch(/^A second router stands between this PC and build-1: this PC is at 192\.168\.1\.20, and 192\.168\.86\.20 is on another network\. .*bridge mode/);
    expect(hostAdd(args('--host', 'build-1', '--address', '192.168.86.20')).join('\n')).toContain('A second router stands between this PC and build-1');
  });
});

describe('wst hostSetup', () => {
  /** The machine added, with the clones setup.sh makes there (the stand-in only logs it). */
  function added(slots = 'app=n'): string {
    add();
    setNoteProperties(hostNotePath('build-1'), { slots });
    const clone = path.join(hosts, 'wst-build-1', 'wt', 'ky', 'n');
    fs.mkdirSync(clone, { recursive: true });
    w.git(clone, 'init', '-q', '--initial-branch=master');
    w.git(clone, 'config', 'receive.denyCurrentBranch', 'updateInstead');
    w.git(w.repo, 'config', 'user.name', 'Kernel Test');
    w.git(w.repo, 'config', 'user.email', 'kernel-test@example.com');
    fs.rmSync(sshLog);
    return clone;
  }

  it('checks the machine first, then sets it up with no idle power-off, pushes, warms, and notes what it has', () => {
    const clone = added();
    const out = setUp();
    const ran = commands().filter((c) => c !== 'true');
    expect(ran[0]).toBe('mkdir -p ~/wst-setup && cat > ~/wst-setup/setup.sh');
    expect(fs.readFileSync(path.join(hosts, 'wst-build-1', 'wst-setup', 'setup.sh'), 'utf8')).toBe(readText(setupScriptPath()).replace(/\r\n/g, '\n'));
    expect(ran[1]).toMatch(/^bash ~\/wst-setup\/setup\.sh check --home( --port \d+)* --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13\.1'$/);
    expect(ran[2]).toBe("bash ~/wst-setup/setup.sh install --slot 'wt/ky/n' --git-name 'Kernel Test' --git-email 'kernel-test@example.com' --home --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
    expect(ran[3]).toBe("git-receive-pack '/home/ubuntu/wt/ky/n'");
    expect(ran[4]).toBe("bash ~/wst-setup/setup.sh warm --slot 'wt/ky/n' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(w.git(w.repo, 'rev-parse', 'master'));
    expect(readNote(hostNotePath('build-1')).props).toMatchObject({ cpus: 32, memory_gb: 62, set_up: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    expect(out).toContain('build-1: 32 processors, 62 GB of memory, 870 GB of disk free. 1 slot, and up to 3 heavy jobs at once.');
    expect(out).toContain('build-1: on the same network as this PC.');
    expect(out).toContain('it stays on, with no idle power-off');
    expect(out).not.toMatch(/cloud|Account/);
    expect(hostProblems()).toEqual([]);
  });

  it("says which of a slot's gates it can't run, by its own name", () => {
    const note = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(note, readText(note).replace(/^gates: .*$/m, 'gates: app-win') + ['', '### The gates', '', '| Gate | Result label | Notes |', '|---|---|---|', '| `app-win` | `app Windows` | |', '', '#### app-win', '', '```bat', '@echo off', '```', ''].join('\n'));
    added();
    expect(setUp()).toContain(`Careful: app-win has only a bat script in app.md, so an item in a slot on build-1 can't run it.`);
  });

  it('has an hour for each slot it warms, when that is more than a cloud host gets', () => {
    expect([1, 2, 3, 4].map((n) => warmMinutes(n, true))).toEqual([150, 150, 180, 240]);
    expect([1, 4].map((n) => warmMinutes(n, false))).toEqual([150, 150]);
  });

  it('has a new slot added with the machine off, so no item takes it before it is warm: in its note and in the README', () => {
    added();
    const readme = readText(path.join(import.meta.dirname, '..', '..', 'cloud', 'README.md')).split('**For a fourth slot,**')[1] ?? '';
    for (const text of [readText(hostNotePath('build-1')).split('\n').find((l) => l.includes('**`slots` is yours')) ?? '', readme]) {
      expect(text).toMatch(/set `use: off`[^]*add (the|a) letter[^]*`wst hostSetup --host build-1`[^]*set `use` back/);
    }
  });

  it('asks about the ports its slots use', () => {
    const note = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(note, readText(note).replace(/^(server_port|walkthrough_port):.*\n/gm, '').replace(/^slots:/m, 'server_port: 18080\nwalkthrough_port: 4300\nslots:'));
    added();
    setUp();
    // Slot n is the 14th: 18080 + 1400 and 4300 + 140.
    expect(commands().find((c) => c.includes('setup.sh check'))).toMatch(/ --port 4440\b.* --port 19480\b/);
    // Its Mailpit's, as streams/slot-mail.mts starts it: 21025 + 1400 and 28025 + 1400, whatever the repo's note says.
    expect(commands().find((c) => c.includes('setup.sh check'))).toMatch(/ --port 22425\b.* --port 29425\b/);
  });

  it("stops with every problem named, and changes nothing there", () => {
    added();
    process.env.FAKE_CHECK = `${CHECK}problem it has 90 GB of disk free, and needs 300\nproblem something listens on port 5432 already\n`;
    expect(() => setUp()).toThrow(/build-1 isn't ready, and nothing was changed on it:\n- it has 90 GB of disk free, and needs 300\.\n- something listens on port 5432 already\.$/);
    expect(commands().some((c) => /setup\.sh install|receive-pack/.test(c))).toBe(false);
    expect(readNote(hostNotePath('build-1')).props).toMatchObject({ set_up: null, cpus: null });
  });

  it('gives the command that lets it use sudo when sudo asks for a password', () => {
    added();
    process.env.FAKE_CHECK = `${CHECK}problem sudo asks for a password on this machine, and the set-up can't type one (it's for installing packages)\n`;
    expect(() => setUp()).toThrow(/- sudo asks for a password[^]*run this in this console[^]*ssh -t wst-build-1 "echo 'ubuntu ALL=\(ALL\) NOPASSWD:ALL' \| sudo tee \/etc\/sudoers\.d\/wst"$/);
  });

  it('names a user that is not ubuntu, and more slots than its memory has room for', () => {
    added('app=n o p');
    process.env.FAKE_CHECK = 'machine cpus=12 memory_gb=31 disk_free_gb=870\nhome /home/mason\naddress 192.168.1.50\n';
    expect(() => setUp()).toThrow(/home folder is \/home\/mason, not \/home\/ubuntu: Ubuntu has to be installed with the user name ubuntu\.\n- its note names 3 slots \(n, o, p\), and 31 GB of memory has room for 2/);
  });

  it('says when the machine has another address than the one it is reached at, and when it is on Wi-Fi', () => {
    added();
    process.env.FAKE_CHECK = CHECK.replace('address 192.168.1.50', 'address 192.168.86.20') + 'wifi wlp3s0\n';
    const out = setUp();
    expect(out).toContain('A second router stands between this PC and build-1: it says its own address is 192.168.86.20 or 172.17.0.1, not 192.168.1.50.');
    expect(out).not.toContain('on the same network');
    expect(out).toContain("it's on Wi-Fi (wlp3s0), whose power saving is turned off");
  });

  it("says what to look at when the machine doesn't answer, and asks AWS nothing", () => {
    added();
    fs.writeFileSync(path.join(hosts, 'wst-build-1.down'), '1');
    expect(() => setUp()).toThrow(/build-1 doesn't answer at 192\.168\.1\.50\. Check that it's on[^]*run `wst hostSetup --host build-1` again/);
  });

  it('can be run again when the install fails, and names its own command', () => {
    added();
    process.env.FAKE_SETUP_CODE = '1';
    expect(() => setUp()).toThrow(/setup\.sh install failed \(exit 1\)\. It can be run again: `wst hostSetup --host build-1`/);
    expect(readNote(hostNotePath('build-1')).props.set_up).toBeNull();
  });

  it('is for a machine at home, as cloudSetup is for a cloud host', () => {
    expect(() => setUp()).toThrow(/`wst hostAdd --host build-1 --address <its address>` first/);
    expect(() => hostSetup(args())).toThrow(/No host note named/);
    add();
    expect(() => cloudSetup(args('--host', 'build-1'))).toThrow('build-1 is a machine at home: `wst hostSetup --host build-1` sets it up.');
    makeCloud(w);
    process.env.WST_FAKE_AWS_LOG = awsLog;
    expect(() => hostSetup(args('--host', 'cloud-1'))).toThrow(/cloud-1 isn't a machine at home: `wst cloudSetup --host cloud-1` sets it up/);
  });
});
