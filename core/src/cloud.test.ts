// The cloud hosts' commands (Phase 12.3) against stand-ins for the AWS CLI, ssh and ssh-keygen: no
// real AWS, SSH or network. The pretend accounts live in a JSON file (testing/fake-aws.ts); each
// pretend host is a folder (testing/fake-ssh.ts).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOUD_LETTERS, cloudProvision, cloudSetup, cloudStatus, cloudStop, hostNotePath, keyFile, launchRequest, parseOnDemand, parseSlots, parseSpot, perDay,
  publicKeyFingerprint, replaceMarkedBlock, setupScriptPath, SSH_BEGIN, sshConfigBlock,
} from './cloud.ts';
import { ownerSentFile } from './hosts.ts';
import { parseArgs } from './kernel.ts';
import { freshState } from './testing/fake-aws.ts';
import type { FakeAccount, FakeState } from './testing/fake-aws.ts';
import { makeWorld, writeLibraryNote, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { readNote, readText, setNoteProperties } from './vault.ts';

const TESTING = path.join(import.meta.dirname, 'testing');
const CLOUD_ACCOUNT = '222222222222';
const ENV = ['WST_AWS', 'FAKE_AWS_STATE', 'FAKE_AWS_LOG', 'WST_SSH', 'FAKE_SSH_LOG', 'FAKE_CLOUD', 'WST_SSH_KEYGEN', 'WST_SSH_DIR', 'WST_CLOUD_POLL_MS', 'WST_CLOUD_QUIET', 'FAKE_SETUP_CODE', 'FAKE_AT_WORK','AWS_ACCESS_KEY_ID', 'AWS_PROFILE'];
let w: World;
let stateFile: string;
let awsLog: string;
let sshLog: string;
let cloud: string;

beforeEach(() => {
  w = makeWorld();
  fs.writeFileSync(path.join(w.vault, 'Repos', 'knottyyoga.md'), '---\nfileClass: Repo\nshort_name: ky\n---\n# knottyyoga\n');
  writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { cloud_repos: ['knottyyoga'] });
  stateFile = path.join(w.root, 'aws.json');
  awsLog = path.join(w.root, 'aws.jsonl');
  sshLog = path.join(w.root, 'ssh.jsonl');
  cloud = path.join(w.root, 'cloud');
  fs.mkdirSync(cloud);
  fs.writeFileSync(stateFile, JSON.stringify(freshState()));
  Object.assign(process.env, {
    WST_AWS: path.join(TESTING, 'fake-aws.ts'), FAKE_AWS_STATE: stateFile, FAKE_AWS_LOG: awsLog,
    WST_SSH: path.join(TESTING, 'fake-ssh.ts'), FAKE_SSH_LOG: sshLog, FAKE_CLOUD: cloud,
    WST_SSH_KEYGEN: path.join(TESTING, 'fake-keygen.ts'), WST_SSH_DIR: path.join(w.root, 'dot-ssh'),
    WST_CLOUD_POLL_MS: '0', WST_CLOUD_QUIET: '1',
  });
});
afterEach(() => {
  for (const k of ENV) delete process.env[k];
});

const args = (...argv: string[]) => parseArgs(argv);
const state = (): FakeState => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const account = (): FakeAccount => state().accounts[CLOUD_ACCOUNT];
const changeState = (change: (s: FakeState) => void): void => {
  const s = state();
  change(s);
  fs.writeFileSync(stateFile, JSON.stringify(s));
};
interface AwsCall { argv: string[]; profile: string; region: string; envKey: string; envProfile: string }
const awsCalls = (): AwsCall[] => (fs.existsSync(awsLog) ? readText(awsLog).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const named = (calls: AwsCall[]): string[] => calls.map((c) => `${c.argv[0]} ${c.argv[1]}`);
const MAKING = ['iam create-role', 'iam create-instance-profile', 'iam add-role-to-instance-profile', 'ec2 create-security-group', 'ec2 import-key-pair', 'ec2 run-instances', 'ec2 revoke-security-group-ingress', 'ec2 authorize-security-group-egress'];
const sshCalls = (): { host: string; command: string; options: string[]; stdinBytes: number }[] => (fs.existsSync(sshLog) ? readText(sshLog).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sshConfig = (): string => readText(path.join(w.root, 'dot-ssh', 'config'));

describe('the AWS profile', () => {
  it('refuses knottyyoga-deploy and the default profile by name, before any AWS call', () => {
    for (const command of [cloudProvision, cloudStatus, cloudStop, cloudSetup]) {
      expect(() => command(args('--profile', 'knottyyoga-deploy', '--host', 'cloud-1'))).toThrow(/knottyyoga-deploy is one of the profiles owner\.config says nothing may touch/);
      expect(() => command(args('--profile', 'default', '--host', 'cloud-1'))).toThrow(/default AWS profile is never used/);
      expect(() => command(args('--profile', 'someone-else', '--host', 'cloud-1'))).toThrow(/wst-cloud only, not someone-else/);
    }
    expect(awsCalls()).toEqual([]);
  });

  it('refuses wst-cloud when it reaches the production account, and makes nothing', () => {
    changeState((s) => { s.profiles['wst-cloud'] = '111111111111'; });
    expect(() => cloudProvision(args())).toThrow(/reaches account 111111111111, which is the production account/);
    const calls = awsCalls();
    expect(named(calls)).toEqual(['sts get-caller-identity', 'configure list-profiles', 'sts get-caller-identity']);
    expect(calls.filter((c) => c.profile === 'knottyyoga-deploy').map((c) => c.argv.slice(0, 2).join(' '))).toEqual(['sts get-caller-identity']);
  });

  it('compares with every other profile while owner.config has no list of the ones that are production', () => {
    const file = path.join(w.state, 'owner.config');
    const { never_touch: _never, ...without } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify(without));
    changeState((s) => { s.profiles['wst-cloud'] = '111111111111'; });
    expect(() => cloudProvision(args())).toThrow(/reaches account 111111111111, which is the production account \(knottyyoga-deploy reaches it too\)/);
    // The default one is never used, not even to ask.
    expect(awsCalls().map((c) => c.profile)).not.toContain('default');
  });

  it('goes on when there is no knottyyoga-deploy profile to compare with', () => {
    changeState((s) => { delete s.profiles['knottyyoga-deploy']; });
    expect(cloudProvision(args('--hosts', '1'))[0]).toMatch(/Account 222222222222/);
    expect(awsCalls().some((c) => c.profile === 'knottyyoga-deploy')).toBe(false);
  });

  it("ignores this console's own AWS keys and profile: only --profile wst-cloud picks the account", () => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIAPRODUCTION';
    process.env.AWS_PROFILE = 'knottyyoga-deploy';
    cloudProvision(args('--hosts', '1'));
    const calls = awsCalls();
    expect(calls.every((c) => c.envKey === '' && c.envProfile === '')).toBe(true);
    expect(calls.filter((c) => c.argv[0] !== 'configure' && c.profile !== 'wst-cloud').map((c) => `${c.profile}: ${c.argv.slice(0, 2).join(' ')}`)).toEqual(['knottyyoga-deploy: sts get-caller-identity']);
  });
});

describe('wst cloudProvision', () => {
  it('starts a smaller host with --type c7i.2xlarge, prices that size, and refuses other sizes', () => {
    expect(() => cloudProvision(args('--hosts', '1', '--type', 'm7i.48xlarge'))).toThrow(/--type takes c7i\.4xlarge or c7i\.2xlarge, not m7i\.48xlarge/);
    expect(awsCalls()).toEqual([]);
    const out = cloudProvision(args('--hosts', '1', '--type', 'c7i.2xlarge'));
    expect(account().instances.map((i) => i.request.InstanceType)).toEqual(['c7i.2xlarge']);
    expect(out.join('\n')).toMatch(/Expected price of a c7i\.2xlarge/);
    const prices = awsCalls().filter((c) => c.argv.slice(0, 2).join(' ') === 'ec2 describe-spot-price-history');
    expect(prices.every((c) => c.argv.includes('c7i.2xlarge'))).toBe(true);
    // The next run without --type is back to the default.
    cloudProvision(args('--hosts', '2'));
    expect(account().instances.map((i) => i.request.InstanceType)).toEqual(['c7i.2xlarge', 'c7i.4xlarge']);
  });

  it('starts nothing when owner.config names no repo to give a host a slot for, and says which setting', () => {
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { cloud_repos: undefined });
    expect(() => cloudProvision(args('--hosts', '1'))).toThrow(`${path.join(w.state, 'owner.config')}: \`cloud_repos\` is missing`);
    expect(awsCalls()).toEqual([]);
    expect(fs.existsSync(hostNotePath('cloud-1'))).toBe(false);
  });

  it('starts nothing when owner.config names a repo with no note, and says which', () => {
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { cloud_repos: ['knottyyoga', 'nosuch'] });
    expect(() => cloudProvision(args('--hosts', '1'))).toThrow(`${path.join(w.state, 'owner.config')}: \`cloud_repos\` names 'nosuch', with no repo note in ${path.join(w.vault, 'Repos')}.`);
    expect(awsCalls()).toEqual([]);
    expect(fs.existsSync(hostNotePath('cloud-1'))).toBe(false);
  });

  it('makes eight hosts from nothing: the role, the security group, the key, the instances, the ssh block and the notes', () => {
    // The slots a new host gets: owner.config's cloud_repos, and the library each builds on.
    writeLibraryNote(w, path.join(w.root, 'server_components'), ['knottyyoga']);
    const out = cloudProvision(args());
    const a = account();
    expect(a.roles).toEqual(['wst-cloud-slot']);
    expect(a.attached['wst-cloud-slot']).toEqual(['arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore']);
    expect(a.instanceProfiles['wst-cloud-slot']).toEqual(['wst-cloud-slot']);
    expect(a.groups).toHaveLength(1);
    expect(a.groups[0].name).toBe('wst-cloud-slots');
    expect(a.groups[0].ingress).toEqual([]);
    expect(a.groups[0].egress).toEqual([{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }]);
    expect(a.keys.map((k) => k.name)).toEqual(['wst-cloud']);

    expect(a.instances).toHaveLength(8);
    for (const [index, i] of a.instances.entries()) {
      const r = i.request;
      expect(i.host).toBe(`cloud-${index + 1}`);
      expect(r.InstanceType).toBe('c7i.4xlarge');
      expect(r.ImageId).toBe('ami-0ubuntu2404');
      expect(r.KeyName).toBe('wst-cloud');
      expect(r.IamInstanceProfile).toEqual({ Name: 'wst-cloud-slot' });
      expect(r.SecurityGroupIds).toEqual([a.groups[0].id]);
      expect(r.BlockDeviceMappings).toEqual([{ DeviceName: '/dev/sda1', Ebs: { VolumeSize: 150, VolumeType: 'gp3', DeleteOnTermination: true } }]);
      expect(r.InstanceInitiatedShutdownBehavior).toBe('stop');
      expect(r.MetadataOptions).toEqual({ HttpTokens: 'required', HttpEndpoint: 'enabled' });
      expect(r.InstanceMarketOptions).toEqual({ MarketType: 'spot', SpotOptions: { SpotInstanceType: 'persistent', InstanceInterruptionBehavior: 'stop' } });
      expect(r.TagSpecifications.map((t: { ResourceType: string }) => t.ResourceType)).toEqual(['instance', 'volume', 'spot-instances-request']);
      expect(i.lifecycle).toBe('spot');
    }
    // Spread over the default VPC's four zones, starting at each host's own.
    expect(a.instances.map((i) => i.zone)).toEqual(['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd'].map((z) => `us-west-2${z}`));

    const config = sshConfig();
    expect(config.match(/^# BEGIN wst-cloud$/gm)).toHaveLength(1);
    expect(config.match(/^# END wst-cloud$/gm)).toHaveLength(1);
    for (const [index, i] of a.instances.entries()) expect(config).toContain(`Host wst-cloud-${index + 1}\n  HostName ${i.id}\n  User ubuntu\n`);
    expect(config).toContain(`  IdentityFile ${keyFile().replaceAll('\\', '/').includes(' ') ? `"${keyFile().replaceAll('\\', '/')}"` : keyFile().replaceAll('\\', '/')}\n`);
    expect(config).toContain('  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p --profile wst-cloud --region us-west-2\n');
    expect(config).toContain('  StrictHostKeyChecking accept-new\n  ServerAliveInterval 15\n');

    // The private key is made here and never printed.
    expect(fs.existsSync(keyFile())).toBe(true);
    expect(out.join('\n')).not.toContain('PRIVATE KEY');

    for (let n = 1; n <= 8; n++) {
      const note = readNote(hostNotePath(`cloud-${n}`));
      expect(note.props).toMatchObject({
        fileClass: 'Host', ssh: `wst-cloud-${n}`, instance: a.instances[n - 1].id, region: 'us-west-2', root: '/home/ubuntu', slots: `knottyyoga=${CLOUD_LETTERS[n - 1]}, server_components=${CLOUD_LETTERS[n - 1]}`,
        market: 'spot', price_per_hour: 0.31, disk_per_month: 12, cap_usd: 200, cap_until: '2027-01-03', use: 'when-local-full', auto_start: true, idle_stop_minutes: 30,
      });
    }
    expect(CLOUD_LETTERS).toBe('fghijklm');

    const text = out.join('\n');
    expect(text).toContain('spot 0.2600 to 0.3100 USD an hour across the zones (the host notes take the highest), on-demand 0.7140.');
    expect(text).toContain('For 8 hosts running all day: 59.52 USD a day for the instances, plus 3.16 for the 8 x 150 GB disks (kept while stopped): 62.68 USD a day.');
    // Pricing is asked in us-east-1 (the only region with the price list); everything else in us-west-2.
    const calls = awsCalls().filter((c) => c.argv[0] !== 'configure');
    expect(calls.filter((c) => c.region === 'us-east-1').map((c) => `${c.argv[0]} ${c.argv[1]}`)).toEqual(['pricing get-products']);
    expect(calls.filter((c) => c.region !== 'us-east-1' && c.profile === 'wst-cloud').every((c) => c.region === 'us-west-2')).toBe(true);
  });

  it('run again, makes nothing new, replaces only its own ssh block and keeps what Mason changed in the notes', () => {
    cloudProvision(args('--hosts', '2'));
    const file = path.join(w.root, 'dot-ssh', 'config');
    fs.writeFileSync(file, `Host before\n  HostName example.com\n\n${readText(file)}\nHost after\n  HostName example.org\n`);
    setNoteProperties(hostNotePath('cloud-1'), { cap_usd: 150, spent_usd: 3.5, use: 'first' });
    fs.rmSync(awsLog);

    const out = cloudProvision(args('--hosts', '2'));
    expect(named(awsCalls()).filter((c) => MAKING.includes(c))).toEqual([]);
    expect(out).toContain(`cloud-1: ${account().instances[0].id} is there (pending, spot, us-west-2a).`);
    const config = readText(file);
    expect(config.match(/# BEGIN wst-cloud/g)).toHaveLength(1);
    expect(config.startsWith('Host before\n  HostName example.com\n')).toBe(true);
    expect(config).toContain('Host after\n  HostName example.org\n');
    expect(readNote(hostNotePath('cloud-1')).props).toMatchObject({ cap_usd: 150, spent_usd: 3.5, use: 'first' });
  });

  it('never takes away a slot added to the note by hand, even when the host is a new machine', () => {
    cloudProvision(args('--hosts', '1'));
    const slots = 'knottyyoga=f, communityfinder=f, server_components=f';
    setNoteProperties(hostNotePath('cloud-1'), { slots });
    cloudProvision(args('--hosts', '1'));
    expect(readNote(hostNotePath('cloud-1')).props.slots).toBe(slots);
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].instances = []; s.accounts[CLOUD_ACCOUNT].spotRequests = []; });   // Mason terminated it
    setNoteProperties(hostNotePath('cloud-1'), { instance: 'i-gone' });
    cloudProvision(args('--hosts', '1'));
    const note = readNote(hostNotePath('cloud-1')).props;
    expect(note.instance).toBe(account().instances[0].id);
    expect(note.slots).toBe(slots);
  });

  it('with more hosts asked for, starts only the missing ones', () => {
    cloudProvision(args('--hosts', '3'));
    fs.rmSync(awsLog);
    cloudProvision(args('--hosts', '5'));
    expect(named(awsCalls()).filter((c) => c === 'ec2 run-instances')).toHaveLength(2);
    expect(account().instances.map((i) => i.host)).toEqual(['cloud-1', 'cloud-2', 'cloud-3', 'cloud-4', 'cloud-5']);
    expect(sshConfig().match(/^Host wst-cloud-\d$/gm)).toHaveLength(5);
  });

  it('falls back to on-demand for a host when spot is refused in every zone, and says so', () => {
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].spotRefused = ['*']; });
    const out = cloudProvision(args('--hosts', '2'));
    const a = account();
    expect(a.instances.map((i) => i.lifecycle)).toEqual(['', '']);
    expect(a.instances[0].request.InstanceMarketOptions).toBeUndefined();
    expect(a.instances[0].request.InstanceInitiatedShutdownBehavior).toBe('stop');
    expect(out).toContain('cloud-1: spot capacity was refused in every zone (InsufficientInstanceCapacity), so it runs on-demand instead, at about three times the price.');
    expect(readNote(hostNotePath('cloud-1')).props).toMatchObject({ market: 'on-demand', price_per_hour: 0.714 });
    expect(out.join('\n')).toContain('For 2 hosts running all day: 34.27 USD a day');
  });

  it('tries the next zone before giving spot up', () => {
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].spotRefused = ['us-west-2a']; });
    cloudProvision(args('--hosts', '1'));
    expect(account().instances.map((i) => [i.zone, i.lifecycle])).toEqual([['us-west-2b', 'spot']]);
  });

  it('waits for a new instance profile to reach EC2', () => {
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].profileLag = 2; });
    cloudProvision(args('--hosts', '1'));
    expect(named(awsCalls()).filter((c) => c === 'ec2 run-instances')).toHaveLength(3);
    expect(account().instances).toHaveLength(1);
  });

  it("refuses a key pair in AWS that isn't this machine's, and starts nothing", () => {
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].keys = [{ name: 'wst-cloud', fingerprint: 'c29tZW9uZSBlbHNlJ3M=' }]; });
    expect(() => cloudProvision(args())).toThrow(/key pair wst-cloud in AWS isn't the one in/);
    expect(account().instances).toEqual([]);
  });

  it('takes the inbound rules off a security group that has some', () => {
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].groups = [{ id: 'sg-old', name: 'wst-cloud-slots', vpc: 'vpc-default', ingress: [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }], egress: [] }]; });
    const out = cloudProvision(args('--hosts', '1'));
    expect(account().groups[0].ingress).toEqual([]);
    expect(account().groups[0].egress).toEqual([{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }]);
    expect(out).toContain('Security group wst-cloud-slots: had 1 inbound rule(s); removed. The slots take no inbound connections.');
  });

  it('takes a host relaunched by its persistent spot request back, by tagging it', () => {
    changeState((s) => {
      const a = s.accounts[CLOUD_ACCOUNT];
      a.instances.push({ id: 'i-relaunched', host: '', state: 'running', lifecycle: 'spot', zone: 'us-west-2a', request: {}, tags: [] });
      a.spotRequests.push({ id: 'sir-1', host: 'cloud-1', state: 'active', instance: 'i-relaunched' });
    });
    cloudProvision(args('--hosts', '1'));
    expect(account().instances.map((i) => [i.id, i.host])).toEqual([['i-relaunched', 'cloud-1']]);
    expect(readNote(hostNotePath('cloud-1')).props.instance).toBe('i-relaunched');
  });

  it('takes --hosts 1 to 8 only', () => {
    expect(() => cloudProvision(args('--hosts', '9'))).toThrow(/--hosts takes 1 to 8/);
    expect(() => cloudProvision(args('--hosts', '0'))).toThrow(/--hosts takes 1 to 8/);
    expect(awsCalls()).toEqual([]);
  });
});

describe('wst cloudStatus and wst cloudStop', () => {
  it('lists the hosts, and stops only the running ones (never terminates)', () => {
    cloudProvision(args('--hosts', '3'));
    changeState((s) => {
      const a = s.accounts[CLOUD_ACCOUNT];
      a.instances[0].state = 'running';
      a.instances[1].state = 'stopped';
      a.instances[2].state = 'running';
    });
    const status = cloudStatus(args()).join('\n');
    expect(status).toMatch(/cloud-1: i-\d+ running, spot, us-west-2a; not set up yet\./);
    expect(status).toMatch(/cloud-2: i-\d+ stopped/);
    expect(status).toContain('2 of 3 running now.');
    expect(status).toContain('has the wst-cloud block');

    fs.rmSync(awsLog);
    const out = cloudStop(args());
    const stops = awsCalls().filter((c) => c.argv[1] === 'stop-instances');
    expect(stops).toHaveLength(1);
    expect(stops[0].argv.slice(stops[0].argv.indexOf('--instance-ids') + 1, stops[0].argv.indexOf('--profile'))).toEqual([account().instances[0].id, account().instances[2].id]);
    expect(awsCalls().some((c) => /terminate/.test(c.argv[1]))).toBe(false);
    expect(out.join('\n')).toMatch(/cloud-2: i-\d+ is already stopped/);
    expect(account().instances.map((i) => i.state)).toEqual(['stopped', 'stopped', 'stopped']);
  });

  it('stops one host when named', () => {
    cloudProvision(args('--hosts', '2'));
    changeState((s) => { for (const i of s.accounts[CLOUD_ACCOUNT].instances) i.state = 'running'; });
    cloudStop(args('--host', 'cloud-2'));
    expect(account().instances.map((i) => i.state)).toEqual(['running', 'stopped']);
    expect(() => cloudStop(args('--host', 'ky'))).toThrow(/--host takes a host's name/);
  });
});

describe('wst cloudSetup', () => {
  /** One provisioned host whose slot is the world's repo (app, short name ky), and a server_components to push too. */
  function oneHost(): { clone: string; library: string; libraryRepo: string } {
    cloudProvision(args('--hosts', '1'));
    setNoteProperties(hostNotePath('cloud-1'), { slots: 'app=f' });
    const libraryRepo = path.join(w.root, 'server_components');
    w.git(w.root, 'init', '--initial-branch=master', libraryRepo);
    w.commit(libraryRepo, 'README.md', 'honuware\n', 'start');
    writeLibraryNote(w, libraryRepo, ['app', 'communityfinder']);
    w.git(w.repo, 'config', 'user.name', 'Kernel Test');
    w.git(w.repo, 'config', 'user.email', 'kernel-test@example.com');
    // What setup.sh install makes there (the stand-in only logs setup.sh): clones that take pushes.
    const host = path.join(cloud, 'wst-cloud-1');
    const clone = path.join(host, 'wt', 'ky', 'f');
    const library = path.join(host, 'repos', 'server_components');
    for (const dir of [clone, library]) {
      fs.mkdirSync(dir, { recursive: true });
      w.git(dir, 'init', '-q', '--initial-branch=master');
      w.git(dir, 'config', 'receive.denyCurrentBranch', 'updateInstead');
    }
    return { clone, library, libraryRepo };
  }

  it("sets the machine up with the owner's own network and Postgres, says only what it was told to install, and passes none when there is none", () => {
    oneHost();
    const folders = { work_vault: w.vault, repos: w.root, worktrees: w.wt };
    writeOwner(w.state, folders, { test_database: { network: 'shop-net', container: 'shop-postgres', host: 'db', image: 'postgres:16' } });
    const ran = (): string[] => sshCalls().map((c) => c.command).filter((c) => /setup\.sh (install|warm)/.test(c));
    expect(cloudSetup(args('--host', 'cloud-1')).join('\n')).toContain('Claude Code, shop-net, postgres:16, the clones');
    expect(ran()).toHaveLength(2);
    for (const c of ran()) expect(c).toMatch(/ --network 'shop-net' --postgres 'shop-postgres' --postgres-host 'db' --postgres-image 'postgres:16'$/);
    fs.rmSync(sshLog);
    writeOwner(w.state, folders, { test_database: undefined });
    expect(cloudSetup(args('--host', 'cloud-1')).join('\n')).toContain('Claude Code, the clones');
    expect(ran()).toHaveLength(2);
    for (const c of ran()) expect(c).not.toMatch(/--network|--postgres/);
  });

  it('copies setup.sh, installs, pushes master to the slot and server_components, warms, and notes it', () => {
    const { clone, library, libraryRepo } = oneHost();
    // What says the machine has this owner.config: a machine just set up hasn't, so the next stage sends it.
    fs.mkdirSync(path.dirname(ownerSentFile('cloud-1')), { recursive: true });
    for (const host of ['cloud-1', 'cloud-2']) fs.writeFileSync(ownerSentFile(host), 'sent before');
    const out = cloudSetup(args('--host', 'cloud-1'));
    expect(['cloud-1', 'cloud-2'].map((host) => fs.existsSync(ownerSentFile(host)))).toEqual([false, true]);
    expect(fs.readFileSync(path.join(cloud, 'wst-cloud-1', 'wst-setup', 'setup.sh'), 'utf8')).toBe(readText(setupScriptPath()).replace(/\r\n/g, '\n'));
    const commands = sshCalls().map((c) => c.command).filter((c) => c !== 'true');
    expect(commands[0]).toBe('mkdir -p ~/wst-setup && cat > ~/wst-setup/setup.sh');
    expect(commands[1]).toBe("bash ~/wst-setup/setup.sh install --slot 'wt/ky/f' --repo 'repos/server_components' --git-name 'Kernel Test' --git-email 'kernel-test@example.com' --idle-minutes 30 --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
    expect(commands.slice(2, 4)).toEqual(["git-receive-pack '/home/ubuntu/wt/ky/f'", "git-receive-pack '/home/ubuntu/repos/server_components'"]);
    expect(commands[4]).toBe("bash ~/wst-setup/setup.sh warm --slot 'wt/ky/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
    expect(sshCalls().every((c) => c.host === 'wst-cloud-1' && c.options.join(' ').includes('ServerAliveInterval=15'))).toBe(true);
    // The pushes checked the branch out there (updateInstead), from this machine's own master.
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(w.git(w.repo, 'rev-parse', 'master'));
    expect(fs.readFileSync(path.join(clone, 'greeting.txt'), 'utf8')).toBe('hello\n');
    expect(w.git(library, 'rev-parse', 'HEAD')).toBe(w.git(libraryRepo, 'rev-parse', 'master'));
    expect(readNote(hostNotePath('cloud-1')).props.set_up).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(out.join('\n')).toContain('Claude Code, knotty-net, postgres:13.1, the clones, workstation_tools, LayoutLens, the 30-minute idle power-off');
    expect(out.join('\n')).toContain('wst-cloud-1: warmed');
  });

  it("says nothing of a test database when the owner's gates share none", () => {
    oneHost();
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { test_database: undefined });
    expect(cloudSetup(args('--host', 'cloud-1')).join('\n')).toContain('ffmpeg, Claude Code, the clones, workstation_tools');
  });

  it('starts a stopped host first, and waits for it to answer', () => {
    oneHost();
    changeState((s) => { s.accounts[CLOUD_ACCOUNT].instances[0].state = 'stopped'; });
    fs.writeFileSync(path.join(cloud, 'wst-cloud-1.down'), '2');
    const out = cloudSetup(args('--host', 'cloud-1'));
    expect(out.join('\n')).toMatch(/wst-cloud-1: i-\d+ was stopped; started it\./);
    expect(named(awsCalls())).toContain('ec2 start-instances');
    expect(account().instances[0].state).toBe('running');
  });

  it('stops before the push when the install fails, and can be run again', () => {
    const { clone } = oneHost();
    process.env.FAKE_SETUP_CODE = '1';
    expect(() => cloudSetup(args('--host', 'cloud-1'))).toThrow(/setup\.sh install failed \(exit 1\)[^\n]*\n== progress of setup\.sh install$/);
    expect(sshCalls().some((c) => c.command.startsWith('git-receive-pack'))).toBe(false);
    expect(fs.readdirSync(clone)).toEqual(['.git']);
    expect(readNote(hostNotePath('cloud-1')).props.set_up).toBeNull();
  });

  /** The same host with a CommunityFinder repo (short name cf) in its note too, and its clone there when `made`. */
  function withCommunityFinder(made: boolean): { cf: string; cfRepo: string } {
    const cfRepo = path.join(w.root, 'communityfinder');
    w.git(w.root, 'init', '--initial-branch=master', cfRepo);
    w.commit(cfRepo, 'README.md', 'CommunityFinder\n', 'start');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'communityfinder.md'), `---\nfileClass: Repo\nproject: "[[Knotty]]"\nshort_name: cf\nfolder: ${JSON.stringify(cfRepo)}\nmain_branch: master\nslots: 2\n---\n# communityfinder\n`);
    setNoteProperties(hostNotePath('cloud-1'), { slots: 'app=f, communityfinder=f' });
    const cf = path.join(cloud, 'wst-cloud-1', 'wt', 'cf', 'f');
    if (made) {
      fs.mkdirSync(cf, { recursive: true });
      w.git(cf, 'init', '-q', '--initial-branch=master');
      w.git(cf, 'config', 'receive.denyCurrentBranch', 'updateInstead');
    }
    return { cf, cfRepo };
  }
  const setupCommands = (): string[] => sshCalls().map((c) => c.command).filter((c) => /setup\.sh (install|warm)|receive-pack/.test(c));

  it('sets up a host with a slot of each app: one install, a push to each, and one warm-up naming both', () => {
    oneHost();
    const { cf, cfRepo } = withCommunityFinder(true);
    cloudSetup(args('--host', 'cloud-1'));
    const commands = setupCommands();
    expect(commands[0]).toMatch(/setup\.sh install --slot 'wt\/ky\/f' --slot 'wt\/cf\/f' --repo 'repos\/server_components' /);
    expect(commands.slice(1, 4)).toEqual(["git-receive-pack '/home/ubuntu/wt/ky/f'", "git-receive-pack '/home/ubuntu/wt/cf/f'", "git-receive-pack '/home/ubuntu/repos/server_components'"]);
    expect(commands[4]).toBe("bash ~/wst-setup/setup.sh warm --slot 'wt/ky/f' --slot 'wt/cf/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
    expect(w.git(cf, 'rev-parse', 'HEAD')).toBe(w.git(cfRepo, 'rev-parse', 'master'));
  });

  it('on a host already set up, adds only the slot it has not got, and leaves the one it has alone', () => {
    const { clone } = oneHost();
    cloudSetup(args('--host', 'cloud-1'));
    const before = w.git(clone, 'rev-parse', 'HEAD');
    w.commit(w.repo, 'greeting.txt', 'later\n', 'after the set-up');
    const { cf, cfRepo } = withCommunityFinder(true);   // the install only logs here, so its clone is made for it: empty, as install leaves it
    fs.rmSync(sshLog);
    const out = cloudSetup(args('--host', 'cloud-1')).join('\n');
    expect(setupCommands()).toEqual([
      "bash ~/wst-setup/setup.sh install --slot 'wt/ky/f' --slot 'wt/cf/f' --repo 'repos/server_components' --git-name 'Kernel Test' --git-email 'kernel-test@example.com' --idle-minutes 30 --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'",
      "git-receive-pack '/home/ubuntu/wt/cf/f'", "git-receive-pack '/home/ubuntu/repos/server_components'",
      "bash ~/wst-setup/setup.sh warm --slot 'wt/cf/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'",
    ]);
    expect(out).toContain('already set up; adding wt/cf/f, and leaving wt/ky/f alone.');
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(w.git(cf, 'rev-parse', 'HEAD')).toBe(w.git(cfRepo, 'rev-parse', 'master'));

    // Its warm-up didn't finish (the real setup.sh leaves this mark): the next run carries on with it alone.
    fs.writeFileSync(path.join(cf, '.git', 'wst-not-warm'), '');
    fs.rmSync(sshLog);
    cloudSetup(args('--host', 'cloud-1'));
    expect(setupCommands().at(-1)).toBe("bash ~/wst-setup/setup.sh warm --slot 'wt/cf/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
  });

  /** Slot wt/ky/f with master in it and wt/cf/f empty, on a host whose note has no set_up: a first set-up stopped between the two. */
  function halfDone(): { cf: string; cfRepo: string } {
    const { clone } = oneHost();
    const both = withCommunityFinder(true);
    w.git(w.repo, 'push', '-q', clone, 'master:master');
    return both;
  }

  it('finishes a first set-up that stopped part-way for every slot, the ones already there too', () => {
    const { cf, cfRepo } = halfDone();
    expect(readNote(hostNotePath('cloud-1')).props.set_up).toBeNull();
    const out = cloudSetup(args('--host', 'cloud-1')).join('\n');
    expect(setupCommands().slice(1)).toEqual([
      "git-receive-pack '/home/ubuntu/wt/ky/f'", "git-receive-pack '/home/ubuntu/wt/cf/f'", "git-receive-pack '/home/ubuntu/repos/server_components'",
      "bash ~/wst-setup/setup.sh warm --slot 'wt/ky/f' --slot 'wt/cf/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'",
    ]);
    expect(out).not.toContain('already set up; adding');
    expect(w.git(cf, 'rev-parse', 'HEAD')).toBe(w.git(cfRepo, 'rev-parse', 'master'));
  });

  it("in a console, shows the install's progress as it goes and still reads which slots it added", () => {
    halfDone();
    setNoteProperties(hostNotePath('cloud-1'), { set_up: '2026-12-22T15:15:54' });
    const env = { ...process.env, ...w.env };
    delete env.WST_CLOUD_QUIET;
    const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(import.meta.dirname, 'wst.ts'), 'cloudSetup', '--host', 'cloud-1'], { encoding: 'utf8', env, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('== progress of setup.sh install');
    expect(r.stdout).toContain('already set up; adding wt/cf/f, and leaving wt/ky/f alone.');
    // The install's own stdout is read, not shown; the warm-up's is shown.
    expect(r.stdout).not.toContain('the stand-in ran: bash ~/wst-setup/setup.sh install');
    expect(r.stdout).toContain("the stand-in ran: bash ~/wst-setup/setup.sh warm --slot 'wt/cf/f' --network 'knotty-net' --postgres 'knotty-postgres-docker' --postgres-host 'postgresql' --postgres-image 'postgres:13.1'");
  });

  it('run again with nothing missing, sends every command it sent the first time, and no other', () => {
    oneHost();
    cloudSetup(args('--host', 'cloud-1'));
    const all = (): string[] => sshCalls().map((c) => c.command);
    const first = all();
    fs.rmSync(sshLog);
    cloudSetup(args('--host', 'cloud-1'));
    expect(all()).toEqual(first);
  });

  it('pushes and warms nothing for a slot put back while a stage is at work in the other', () => {
    const { clone } = oneHost();
    const { cf } = withCommunityFinder(true);
    cloudSetup(args('--host', 'cloud-1'));
    const note = hostNotePath('cloud-1');
    setNoteProperties(note, { slots: 'app=f' });
    setNoteProperties(note, { slots: 'app=f, communityfinder=f', set_up: '2026-12-22T15:15:54' });
    const heads = (): string[] => [clone, cf].map((c) => w.git(c, 'rev-parse', 'master'));
    const before = heads();
    w.commit(w.repo, 'greeting.txt', 'later\n', 'after the set-up');
    fs.rmSync(sshLog);
    process.env.FAKE_AT_WORK = 'a claude process';
    const out = cloudSetup(args('--host', 'cloud-1')).join('\n');
    expect(setupCommands()).toHaveLength(1);
    expect(setupCommands()[0]).toContain('setup.sh install ');
    expect(out).toContain('already set up, with wt/ky/f, wt/cf/f there and warm: nothing to add. There is a claude process at work there, so nothing was changed.');
    expect(out).not.toContain('installed (');
    expect(heads()).toEqual(before);
    expect(readNote(note).props.set_up).toBe('2026-12-22T15:15:54');

    // A first set-up that never finished isn't called done.
    setNoteProperties(note, { set_up: null });
    expect(() => cloudSetup(args('--host', 'cloud-1'))).toThrow(/first set-up never finished, and a claude process is running there/);
    expect(readNote(note).props.set_up).toBeNull();
  });

  it("says which of a slot's gates no host can run", () => {
    oneHost();
    withCommunityFinder(true);
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos', 'communityfinder.md');
    const note = path.join(w.vault, 'Repos', 'communityfinder.md');
    const text = readText(template).replace(/\r\n/g, '\n').replace(/^folder: .*$/m, `folder: ${JSON.stringify(path.join(w.root, 'communityfinder'))}`);
    fs.writeFileSync(note, text);
    expect(cloudSetup(args('--host', 'cloud-1')).filter((l) => /^Careful: cf/.test(l))).toEqual([]);
    fs.writeFileSync(note, text.replace(/```sh\n[\s\S]*?```\n/g, ''));
    expect(cloudSetup(args('--host', 'cloud-1')).filter((l) => /^Careful: cf/.test(l)).map((l) => l.split(',')[0]))
      .toEqual(['Careful: cf-linux has only a bat script in communityfinder.md', 'Careful: cf-ui-linux has only a bat script in communityfinder.md']);
  });

  it('refuses a host without a note, and a name that is not a host', () => {
    expect(() => cloudSetup(args('--host', 'cloud-3'))).toThrow(/No host note .*cloud-3\.md: run `wst cloudProvision` first/);
    expect(() => cloudSetup(args())).toThrow(/takes --host cloud-1 to cloud-8, not nothing/);
    expect(() => cloudSetup(args('--host', 'cloud-9'))).toThrow(/not cloud-9/);
  });
});

describe('the pieces', () => {
  it('replaces only the marked block, adds it at the end when missing, and keeps CRLF', () => {
    const block = ['# BEGIN wst-cloud', 'Host wst-cloud-1', '# END wst-cloud'];
    expect(replaceMarkedBlock('', block)).toBe('# BEGIN wst-cloud\nHost wst-cloud-1\n# END wst-cloud\n');
    expect(replaceMarkedBlock('Host a\n  User x\n\n\n', block)).toBe('Host a\n  User x\n\n# BEGIN wst-cloud\nHost wst-cloud-1\n# END wst-cloud\n');
    const crlf = 'Host a\r\n# BEGIN wst-cloud\r\nHost old\r\n# END wst-cloud\r\nHost b\r\n';
    expect(replaceMarkedBlock(crlf, block)).toBe('Host a\r\n# BEGIN wst-cloud\r\nHost wst-cloud-1\r\n# END wst-cloud\r\nHost b\r\n');
    expect(() => replaceMarkedBlock('# BEGIN wst-cloud\nHost old\n', block)).toThrow(/no "# END wst-cloud"/);
  });

  it('writes one Host per host, in order, quoting a key path with a space', () => {
    const block = sshConfigBlock([{ n: 2, instance: 'i-2' }, { n: 1, instance: 'i-1' }], 'C:\\Users\\A Person\\.ssh\\wst-cloud');
    expect(block[0]).toBe(SSH_BEGIN);
    expect(block.filter((l) => l.startsWith('Host '))).toEqual(['Host wst-cloud-1', 'Host wst-cloud-2']);
    expect(block).toContain('  IdentityFile "C:/Users/A Person/.ssh/wst-cloud"');
  });

  it("reads the newest spot price of each zone, and the on-demand price from the price list", () => {
    expect(parseSpot(freshState().spotHistory)).toEqual({ low: 0.26, high: 0.31 });
    expect(parseSpot([])).toBeNull();
    expect(parseOnDemand([JSON.stringify({ terms: { OnDemand: { a: { priceDimensions: { b: { pricePerUnit: { USD: '0.0000000000' } }, c: { pricePerUnit: { USD: '0.7140000000' } } } } } } })])).toBe(0.714);
    expect(parseOnDemand([])).toBeNull();
  });

  it('counts a day as every host all day, plus the disks', () => {
    const day = perDay([0.31, 0.714]);
    expect(day.instances).toBeCloseTo(24.576, 6);
    expect(day.disks).toBeCloseTo((2 * 12 * 12) / 365, 6);
  });

  it("fingerprints a public key as AWS and ssh-keygen do: the blob's SHA-256 in base64, without padding", () => {
    // `ssh-keygen -l -E sha256` of this key said SHA256:HYZ9wcx7Vf2KgKc7rOT8BxrSX6SCQ7mldQfrTDXXOlU (12/21).
    const line = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPzZEOJGvfDGmPcA8ZPp5PlSAtDH7WdmFUUTYSHNUvrA wst-cloud\n';
    expect(publicKeyFingerprint(line)).toBe('HYZ9wcx7Vf2KgKc7rOT8BxrSX6SCQ7mldQfrTDXXOlU');
  });

  it('reads the slots of a host note', () => {
    expect([...parseSlots('knottyyoga=f')]).toEqual([['knottyyoga', ['f']]]);
    expect([...parseSlots('knottyyoga=f g, communityfinder=h')]).toEqual([['knottyyoga', ['f', 'g']], ['communityfinder', ['h']]]);
    expect([...parseSlots(['knottyyoga=f', 'knottyyoga=g'])]).toEqual([['knottyyoga', ['f', 'g']]]);
    expect(parseSlots('').size).toBe(0);
  });

  it('asks on-demand for no spot options and tags no spot request', () => {
    const r = launchRequest(3, { image: 'ami-1', rootDevice: '/dev/sda1', subnet: 'subnet-a', group: 'sg-1', spot: false });
    expect(r.InstanceMarketOptions).toBeUndefined();
    expect((r.TagSpecifications as { ResourceType: string }[]).map((t) => t.ResourceType)).toEqual(['instance', 'volume']);
    expect((r.TagSpecifications as { Tags: { Key: string; Value: string }[] }[])[0].Tags).toEqual([{ Key: 'wst:host', Value: 'cloud-3' }, { Key: 'Name', Value: 'wst-cloud-3' }]);
  });
});

describe('wst cloud* on the command line', () => {
  it('refuses the production profile with exit 1, naming it', () => {
    const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(import.meta.dirname, 'wst.ts'), 'cloudProvision', '--profile', 'knottyyoga-deploy'], { encoding: 'utf8', env: process.env, windowsHide: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/knottyyoga-deploy is one of the profiles owner\.config says nothing may touch/);
    expect(awsCalls()).toEqual([]);
  });
});

describe('the ssh block names the key wst cloudProvision made', () => {
  it('in the key folder WST_SSH_DIR names (USERPROFILE\\.ssh for Mason)', () => {
    cloudProvision(args('--hosts', '1'));
    expect(keyFile()).toBe(path.join(w.root, 'dot-ssh', 'wst-cloud'));
    expect(fs.readFileSync(`${keyFile()}.pub`, 'utf8')).toMatch(/^ssh-ed25519 \S+ wst-cloud\n$/);
    expect(sshConfig()).toContain(SSH_BEGIN);
  });
});
