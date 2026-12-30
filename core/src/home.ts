// A build machine at home as a slot host ("One orchestrator and many execution nodes", Phase 1c). Two commands
// the owner runs in a normal console:
//   wst hostAdd --host build-1 --address 192.168.1.50 [--slots 3] [--repos a,b]   its note, its key and its SSH entry
//   wst hostSetup --host build-1                                                  checks it, then sets it up (cloud/setup.sh)
// The queue then uses it over SSH as it uses the cloud hosts (hosts.ts), except that nothing of AWS is ever asked:
// there is no instance, price or cap, and nothing here switches the machine on or off.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mailPorts } from '../../streams/slot-mail.mts';
import { CLOUD_LETTERS, databaseArgs, hostNotePath, replaceMarkedBlock, setUpMachine, shq, sshDir, sshPath, sshRun } from './cloud.ts';
import { GB_PER_SLOT, hostLetters, loadHosts, machineLimits, programFor, sshProgram } from './hosts.ts';
import type { Host } from './hosts.ts';
import { getRepo, listRepos, SLOT_LETTERS, slotPlace } from './items.ts';
import type { Repo } from './items.ts';
import { coDevLibraries } from './libraries.ts';
import { flag, flags, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { workVault } from './paths.ts';
import { asString, readNote, readText, setNoteProperties, withLock, writeText } from './vault.ts';

const ROOT = '/home/ubuntu';
/** What a machine starts with; a fourth is tried after a day of memory readings (`wst hosts` shows them). */
const FIRST_SLOTS = 3;

// ---------------------------------------------------------------- the network between here and there

type Interfaces = Record<string, { address: string; netmask: string; family: string | number; internal: boolean }[] | undefined>;

const asInt = (ip: string): number => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
const isIpv4 = (s: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((n) => Number(n) <= 255);

/** This PC's networks, less Docker's and WSL's own, which reach nothing in the house. WST_NETWORKS stands in for them in the tests. */
function myNetworks(): Interfaces {
  return process.env.WST_NETWORKS ? JSON.parse(process.env.WST_NETWORKS) as Interfaces : os.networkInterfaces() as Interfaces;
}

/** Whether an address is on one of this PC's own networks, and the addresses this PC has on them. */
export function sameNetwork(address: string, interfaces: Interfaces = myNetworks()): { same: boolean; mine: string[] } {
  const real = Object.entries(interfaces).filter(([name]) => !/vEthernet|WSL|docker/i.test(name)).flatMap(([, list]) => list ?? [])
    .filter((i) => !i.internal && (i.family === 'IPv4' || i.family === 4));
  const network = (ip: string, mask: string): number => Number(BigInt(asInt(ip)) & BigInt(asInt(mask)));
  return { same: real.some((i) => network(i.address, i.netmask) === network(address, i.netmask)), mine: real.map((i) => i.address) };
}

const BEHIND = 'Usually that is a mesh unit, or a second router, that hands out addresses of its own. In its app, set it to bridge mode (also called access point mode), or plug this PC and the machine into the same router';

/** What stands between this PC and the machine, as seen from here; '' when they're on one network. */
export function routerBetween(name: string, address: string, interfaces?: Interfaces): string {
  const { same, mine } = sameNetwork(address, interfaces);
  if (same) return '';
  return `A second router stands between this PC and ${name}: this PC is at ${mine.join(' and ') || 'no address'}, and ${address} is on another network. ${BEHIND}. Then add it again with its new address: \`wst hostAdd --host ${name} --address <its address>\`.`;
}

// ---------------------------------------------------------------- wst hostAdd

/** The repos a machine gets slots for when none are named: those whose note says which images a host builds (`cloud_images`, even empty), and the libraries they're built with. */
function preparedRepos(): string[] {
  const names = listRepos().filter((r) => 'cloud_images' in readNote(path.join(workVault(), 'Repos', `${r.name}.md`)).props).map((r) => r.name);
  return names.length ? [...names, ...coDevLibraries().map((r) => r.name).filter((n) => !names.includes(n))] : [];
}

/**
 * Letters for a new machine's slots: none of this PC's or another host's, and those after the AWS hosts' (f to m) first.
 * So `wst cloudProvision` can still make a host with the letter it always gives it, and this PC can get another slot.
 */
export function freeLetters(count: number, hosts: Host[], repos: Repo[]): string[] {
  const most = Math.max(1, ...repos.map((r) => r.slots || 0));
  const taken = new Set([...SLOT_LETTERS.slice(0, Math.min(most, 9) + 1), ...hosts.flatMap(hostLetters)]);
  const free = SLOT_LETTERS.split('').filter((l) => !taken.has(l));
  const last = CLOUD_LETTERS[CLOUD_LETTERS.length - 1];
  const letters = [...free.filter((l) => l > last), ...free.filter((l) => l <= last)].slice(0, count);
  if (letters.length < count) throw new Refusal(`There are only ${free.length} free slot letters, not ${count}: take some off the notes in Hosts.`);
  return letters;
}

export const homeAlias = (name: string): string => `wst-${name}`;
/** The key made for this machine alone, so it can be taken away without touching another's. */
export const homeKey = (name: string): string => path.join(sshDir(), homeAlias(name));

export function homeSshBlock(name: string, address: string): string[] {
  return [
    `# BEGIN ${homeAlias(name)}`, '# Written by `wst hostAdd`, which replaces only the lines from BEGIN to END.',
    `Host ${homeAlias(name)}`,
    `  HostName ${address}`,
    '  User ubuntu',
    `  IdentityFile ${sshPath(homeKey(name))}`,
    '  IdentitiesOnly yes',
    '  StrictHostKeyChecking accept-new',
    '  ServerAliveInterval 15',
    `# END ${homeAlias(name)}`,
  ];
}

export function homeNoteText(name: string, h: { address: string; slots: string }): string {
  return [
    '---',
    'fileClass: Host',
    'kind: home',
    `ssh: ${homeAlias(name)}`,
    `address: ${h.address}`,
    `root: ${ROOT}`,
    `slots: ${h.slots}`,
    'use: first',
    'cpus:',
    'memory_gb:',
    'set_up:',
    '---',
    `# ${name}`,
    '',
    'A build machine at home. The queue uses it over SSH, and nothing of AWS: it has no price and no cap, and it stays on.',
    '',
    `- **\`use\` is yours to change:** \`first\` fills this machine before this PC's slots, \`when-local-full\` after them, and \`off\` starts nothing new here.`,
    `- **\`slots\` is yours to change:** each letter is one item at a time, and takes about ${GB_PER_SLOT} GB of memory. To add a letter, first set \`use: off\`, so nothing starts in the new slot before it's ready; then add the letter, run \`wst hostSetup --host ${name}\` in a normal console, and set \`use\` back when it has ended.`,
    `- \`wst hostSetup\` writes \`cpus\` and \`memory_gb\` from the machine, and the limits on heavy jobs come from them.`,
    `- \`wst hosts\` shows its free memory and disk, its load, the least memory free in the last day, and what runs on it.`,
    `- When its address changes: \`wst hostAdd --host ${name} --address <the new one>\`.`,
    '',
  ].join('\n');
}

function makeKey(name: string, out: string[]): string {
  const file = homeKey(name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const k = programFor('WST_SSH_KEYGEN', 'ssh-keygen');
    const made = spawnSync(k.program, [...k.prefix, '-q', '-t', 'ed25519', '-N', '', '-C', homeAlias(name), '-f', file], { encoding: 'utf8', windowsHide: true });
    if (made.status !== 0 || !fs.existsSync(`${file}.pub`)) throw new Refusal(`ssh-keygen couldn't make ${file}: ${(made.stderr ?? '').trim().split(/\r?\n/).pop() || made.error?.message || ''}`);
    out.push(`SSH key: made ${file}, for ${name} alone (it stays on this PC).`);
  } else out.push(`SSH key: ${file} is there.`);
  if (!fs.existsSync(`${file}.pub`)) throw new Refusal(`${file} has no ${path.basename(file)}.pub beside it; move ${file} aside and run this again to make a new pair.`);
  return readText(`${file}.pub`).trim();
}

/** Puts the key on the machine. ssh asks for the machine's password in this console, so it has the console itself. */
function giveKey(alias: string, publicLine: string): boolean {
  const key = shq(publicLine);
  const command = `umask 077; mkdir -p ~/.ssh && { grep -qxF ${key} ~/.ssh/authorized_keys 2> /dev/null || echo ${key} >> ~/.ssh/authorized_keys; }`;
  const s = sshProgram();
  const r = spawnSync(s.program, [...s.prefix, '-o', 'ConnectTimeout=10', alias, command], { stdio: process.env.WST_CLOUD_QUIET === '1' ? 'ignore' : 'inherit', windowsHide: true, timeout: 5 * 60_000 });
  return r.status === 0;
}

/** wst hostAdd --host <name> --address <ip> [--slots N] [--repos a,b]: the note, the key and the SSH entry. Run again, it changes only the address. */
export function hostAdd(args: Args): string[] {
  const name = flag(args, 'host');
  const address = flag(args, 'address');
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || /^cloud(-|$)/.test(name)) throw new Refusal(`wst hostAdd takes --host with a name of small letters, digits and dashes, build-1 say, and not a cloud host's (cloud-1); not ${name || 'nothing'}.`);
  if (!isIpv4(address)) throw new Refusal(`wst hostAdd takes --address with the machine's address in the house, 192.168.1.50 say, not ${address || 'nothing'}. Your router's page lists it.`);
  const count = args.slots === undefined ? FIRST_SLOTS : Number(flag(args, 'slots'));
  if (!Number.isInteger(count) || count < 1 || count > 8) throw new Refusal(`--slots takes 1 to 8, not ${flag(args, 'slots')}.`);
  const file = hostNotePath(name);
  const there = fs.existsSync(file) ? readNote(file) : null;
  if (there && asString(there.props.kind) !== 'home') throw new Refusal(`${file} is there already, and isn't a home machine's note. Choose another name.`);

  const out: string[] = [];
  if (there) {
    withLock(() => setNoteProperties(file, { address }));
    out.push(`Hosts\\${name}.md: address ${address}; everything else in it is as it was.`);
  } else {
    const repos = args.repos === undefined ? preparedRepos() : flags(args, 'repos').map((r) => getRepo(r).name);
    if (!repos.length) throw new Refusal('No repo note has a cloud_images property, so name the repos the machine gets slots for: --repos <repo>,<repo>.');
    const letters = freeLetters(count, loadHosts(), listRepos());
    withLock(() => writeText(file, homeNoteText(name, { address, slots: repos.map((r) => `${r}=${letters.join(' ')}`).join(', ') })));
    out.push(`Hosts\\${name}.md: written, with ${count === 1 ? 'slot' : 'slots'} ${letters.join(', ')} for ${repos.join(', ')}.`);
  }
  const publicLine = makeKey(name, out);
  const config = path.join(sshDir(), 'config');
  const before = fs.existsSync(config) ? readText(config) : '';
  const after = replaceMarkedBlock(before, homeSshBlock(name, address));
  if (after !== before) fs.writeFileSync(config, after);
  out.push(`${config}: ${homeAlias(name)} is ${address}.`);

  const between = routerBetween(name, address);
  if (between) out.push(between);
  const alias = homeAlias(name);
  if (sshRun(alias, 'true', { timeoutMs: 30_000 }).code !== 0) {
    if (process.env.WST_CLOUD_QUIET !== '1') process.stdout.write(`${name} asks for its password now: the one you chose when you installed Ubuntu. Nothing shows as you type.\n`);
    if (!giveKey(alias, publicLine) || sshRun(alias, 'true', { timeoutMs: 30_000 }).code !== 0) {
      throw new Refusal([...out, `${name} didn't take the key, so this PC can't sign in there yet. Check that it's on and that ${address} is its address, then run the same command again. If ssh says its host identification has changed (Ubuntu was installed again), first run \`ssh-keygen -R ${address}\`.`].join('\n'));
    }
    out.push(`${name}: took the key; this PC signs in without a password now.`);
  } else out.push(`${name}: answers, and has the key.`);
  out.push(`Next, in this console: \`wst hostSetup --host ${name}\`.`);
  return out;
}

// ---------------------------------------------------------------- wst hostSetup

/** The ports a machine's slots use there, for the check that nothing else has them. Mailpit's are those slot-mail.mts starts it on, not the repo note's. */
function slotPorts(slots: Host['slots']): number[] {
  const ports = [...slots].flatMap(([repo, letters]) => letters.flatMap((l) => {
    const p = slotPlace(getRepo(repo), l);
    const mail = mailPorts(l);
    return [p.serverPort, p.ngServePort, p.walkthroughPort, mail.smtp, mail.web];
  }));
  return [...new Set(ports.filter(Boolean))].sort((a, b) => a - b);
}

/** The command that lets the set-up use sudo there: one file, which can be deleted once the machine is set up. */
const allowSudo = (alias: string): string => `ssh -t ${alias} "echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/wst"`;

/** wst hostSetup --host <name>: looks at the machine and says what's in the way, then sets it up as cloudSetup does a cloud host. */
export function hostSetup(args: Args): string[] {
  const name = flag(args, 'host');
  const file = hostNotePath(name || 'none');
  if (!name || !fs.existsSync(file)) throw new Refusal(`No host note ${name ? file : 'named'}: \`wst hostAdd --host ${name || 'build-1'} --address <its address>\` first.`);
  if (asString(readNote(file).props.kind) !== 'home') throw new Refusal(`${name} isn't a machine at home: \`wst cloudSetup --host ${name}\` sets it up.`);
  const host = loadHosts().find((h) => h.name === name)!;
  const command = `wst hostSetup --host ${name}`;
  const out = [`Setting up ${name} (${host.address}) as ${host.ssh}.`];
  const between = routerBetween(name, host.address);
  if (sshRun(host.ssh, 'true', { timeoutMs: 30_000 }).code !== 0) {
    throw new Refusal(`${name} doesn't answer at ${host.address}. Check that it's on, that its cable is in, and that the address is still its own (your router's page lists it); then run \`${command}\` again.${between ? `\n${between}` : ''}`);
  }
  if (between) out.push(between);

  const check = (): void => {
    const r = sshRun(host.ssh, ['bash ~/wst-setup/setup.sh check --home', ...slotPorts(host.slots).map((p) => `--port ${p}`), ...databaseArgs()].join(' '), { timeoutMs: 5 * 60_000 });
    if (r.code !== 0) throw new Refusal(`${name}: setup.sh check failed (exit ${r.code}). ${r.stderr.trim().split(/\r?\n/).pop() ?? ''}`);
    const said = (word: string): string[] => [...r.stdout.matchAll(new RegExp(`^${word} (.+?)\\r?$`, 'gm'))].map((m) => m[1]);
    const number = (key: string): number => Number(said('machine')[0]?.match(new RegExp(`\\b${key}=(\\d+)`))?.[1] ?? 0);
    const machine = { cpus: number('cpus'), memoryGb: number('memory_gb') };
    const problems = said('problem');
    const home = said('home')[0] ?? '';
    if (home !== host.root) problems.push(`its user's home folder is ${home || 'unknown'}, not ${host.root}: Ubuntu has to be installed with the user name ubuntu`);
    const letters = hostLetters(host);
    const room = machineLimits({ kind: 'home', ...machine });
    if (room && room.slots > 0 && letters.length > room.slots) problems.push(`its note names ${letters.length} slots (${letters.join(', ')}), and ${machine.memoryGb} GB of memory has room for ${room.slots}, at ${GB_PER_SLOT} GB each: take the last letters off \`slots\` in Hosts\\${name}.md`);
    if (problems.length) {
      const sudo = problems.some((p) => p.startsWith('sudo asks')) ? [`To let it use sudo, run this in this console (it asks for ${name}'s password), then \`${command}\` again. Once the machine is set up you can delete that file there.`, `  ${allowSudo(host.ssh)}`] : [];
      throw new Refusal([...out, `${name} isn't ready, and nothing was changed on it:`, ...problems.map((p) => `- ${p}.`), ...sudo].join('\n'));
    }
    withLock(() => setNoteProperties(file, { cpus: machine.cpus, memory_gb: machine.memoryGb }));
    out.push(`${name}: ${machine.cpus} processors, ${machine.memoryGb} GB of memory, ${number('disk_free_gb')} GB of disk free. ${letters.length} slot${letters.length === 1 ? '' : 's'}, and up to ${room?.jobs ?? 1} heavy job${room?.jobs === 1 ? '' : 's'} at once.`);
    const addresses = said('address');
    if (addresses.length && !addresses.includes(host.address)) out.push(`A second router stands between this PC and ${name}: it says its own address is ${addresses.filter(isIpv4).join(' or ') || addresses[0]}, not ${host.address}. ${BEHIND}.`);
    else if (!between) out.push(`${name}: on the same network as this PC.`);
    const wifi = said('wifi')[0];
    if (wifi) out.push(`${name}: it's on Wi-Fi (${wifi}), whose power saving is turned off. A cable is steadier.`);
  };
  const lines = setUpMachine({ name, file, alias: host.ssh, root: host.root.replace(/\/+$/, ''), command, out, home: { check } });
  return [...lines, `\`wst hosts\` shows how ${name} is doing.`];
}
