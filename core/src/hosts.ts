// Cloud slot hosts (agentic plan D9.2, D9.3, Phase 12; the cloud design §4.2, §4.9). Each host is a
// vault note Hosts\cloud-<n>.md, written by `wst cloudProvision` (cloud.ts) and kept by the owner. This file
// reads them, maps paths between this machine and a host (four folder pairs, built from the host's
// `root`), runs ssh to a host, starts a stopped one through the AWS CLI, and sums what the hosts have
// cost against the cap. What runs on a host is remote.ts; the `wst` forwarder is forward.ts.
//
// A host is one of two kinds (`kind` in its note). `aws`, or no kind: an EC2 instance, as above. `home`: a machine in
// the house, reached at its own address (home.ts adds it and sets it up). It has no instance, region, price or cap:
// no AWS call is ever made for it, nothing here starts or stops it, and the cap neither counts it nor holds it back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listItems, listRepos, prop, SLOT_LETTERS } from './items.ts';
import { coDevLibraries } from './libraries.ts';
import { loadOwner, refusedProfiles } from './owner.ts';
import { now, stateDir, toolsDir, workVault, worktreeRoot } from './paths.ts';
import { asBool, asList, asNumber, asString, linkTarget, readNote, readText, setProperties, sleep, writeText } from './vault.ts';

export interface Host {
  name: string;              // 'cloud-1'
  /** `aws` (also a note with no kind), or `home`: a machine in the house, never touched through AWS. */
  kind: 'aws' | 'home';
  ssh: string;               // the ~/.ssh/config alias, 'wst-cloud-1'
  instance: string;          // EC2 instance id
  region: string;            // 'us-west-2'
  root: string;              // '/home/ubuntu'
  slots: Map<string, string[]>; // repo -> letters
  pricePerHour: number; diskPerMonth: number;
  capUsd: number; capUntil: string; // shared cap: read from every host note; the sum of spent counts
  use: 'when-local-full' | 'first' | 'off'; autoStart: boolean; idleStopMinutes: number;
  /** `spot` or `on-demand` (cloudProvision). */
  market: string;
  /** When `wst cloudSetup` set the host up; empty until then, and the host isn't used. */
  setUp: string;
  /** What the kernel last wrote as the host's spend (recordHours). */
  spentUsd: number;
  /** A home machine's address in the house, its processors and its memory in GB (hostSetup reads the two there); '' and 0 for an AWS one. */
  address: string; cpus: number; memoryGb: number;
  path: string;
}

export const isHome = (h: Pick<Host, 'kind'>): boolean => h.kind === 'home';
/** The hosts that cost money: only they have a cap, and count towards it. */
export const awsHosts = (hosts: Host[]): Host[] => hosts.filter((h) => !isHome(h));
/** A host's slot in a message: an AWS one is a cloud slot, a home machine's is called by the machine's name. */
export const slotOn = (h: Pick<Host, 'kind' | 'name'>, letter: string): string => (isHome(h) ? `slot ${letter} on ${h.name}` : `cloud slot ${letter}`);

export const HOSTS_FOLDER = 'Hosts';
/** The cloud slots' own account's profile. The owner's refused ones and the CLI's default are refused by name. */
export const CLOUD_PROFILE = 'wst-cloud';

/** `knottyyoga=f` (or `knottyyoga=f g, other=h`, or a list of those): repo -> letters, as cloud.ts reads them. */
export function parseSlots(value: unknown): Map<string, string[]> {
  const slots = new Map<string, string[]>();
  for (const part of asList(value).flatMap((v) => v.split(/[,;]/))) {
    const m = part.trim().match(/^([\w.-]+)\s*=\s*(.+)$/);
    if (!m) continue;
    slots.set(m[1], [...(slots.get(m[1]) ?? []), ...m[2].split(/[^a-z]+/).filter(Boolean)]);
  }
  return slots;
}

function hostFrom(file: string): Host | null {
  const note = readNote(file);
  if (asString(note.props.fileClass) !== 'Host') return null;
  const p = note.props;
  const use = asString(p.use) || 'when-local-full';
  const home = asString(p.kind) === 'home';
  const host: Host = {
    name: note.name,
    kind: home ? 'home' : 'aws',
    ssh: asString(p.ssh),
    instance: asString(p.instance),
    region: asString(p.region) || 'us-west-2',
    root: asString(p.root) || '/home/ubuntu',
    slots: parseSlots(p.slots),
    pricePerHour: asNumber(p.price_per_hour),
    diskPerMonth: asNumber(p.disk_per_month),
    capUsd: asNumber(p.cap_usd),
    capUntil: asString(p.cap_until),
    use: (['when-local-full', 'first', 'off'].includes(use) ? use : 'off') as Host['use'],
    autoStart: p.auto_start === undefined ? true : asBool(p.auto_start),
    idleStopMinutes: asNumber(p.idle_stop_minutes, 30),
    market: asString(p.market),
    setUp: asString(p.set_up),
    spentUsd: asNumber(p.spent_usd),
    address: asString(p.address),
    cpus: asNumber(p.cpus),
    memoryGb: asNumber(p.memory_gb),
    path: file,
  };
  // Whatever a home machine's note says of AWS, there is nothing to start, stop, price or cap.
  return home ? { ...host, instance: '', region: '', pricePerHour: 0, diskPerMonth: 0, capUsd: 0, capUntil: '', autoStart: false, idleStopMinutes: 0, market: '', spentUsd: 0 } : host;
}

/** The memory one slot is given: cloud-1 has 16 GB (15 and a bit, as Linux counts it) and runs whole items in its one slot. */
export const GB_PER_SLOT = 15;
/** What each heavy job at once is given of the machine: with the slots' sessions beside them, one job for every 20 GB and 8 processors. */
const GB_PER_JOB = 20;
const CPUS_PER_JOB = 8;

/**
 * What a home machine has room for, from its own memory and processors: its slots, its heavy jobs at once, and the
 * processors each job gets. 64 GB and 32 threads: 4 slots, 3 jobs, 10 threads each. Undefined for an AWS host (the
 * queue's own limits hold there, as before) and for a machine that hasn't been measured yet.
 */
export function machineLimits(h: Pick<Host, 'kind' | 'cpus' | 'memoryGb'>): { slots: number; jobs: number; cpusEach: number } | undefined {
  if (!isHome(h) || !h.cpus || !h.memoryGb) return undefined;
  const jobs = Math.min(4, Math.max(1, Math.min(Math.floor(h.cpus / CPUS_PER_JOB), Math.floor(h.memoryGb / GB_PER_JOB))));
  return { slots: Math.floor(h.memoryGb / GB_PER_SLOT), jobs, cpusEach: Math.max(1, Math.floor(h.cpus / jobs)) };
}

/** The letters a host's note names, each once: one letter is one item at a time, whichever repo it's for. */
export const hostLetters = (h: Pick<Host, 'slots'>): string[] => [...new Set([...h.slots.values()].flat())].sort();

/** Every host note in the work vault's Hosts folder, by name. */
export function loadHosts(vault = workVault()): Host[] {
  const dir = path.join(vault, HOSTS_FOLDER);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
    .map((f) => hostFrom(path.join(dir, f))).filter((h): h is Host => !!h);
}

export function hostForSlot(repo: string, letter: string, hosts = loadHosts()): Host | undefined {
  return hosts.find((h) => h.slots.get(repo)?.includes(letter));
}

export function isCloudSlot(repo: string, letter: string, hosts = loadHosts()): boolean {
  return !!hostForSlot(repo, letter, hosts);
}

export function getHost(name: string, hosts = loadHosts()): Host {
  const h = hosts.find((x) => x.name === name);
  if (!h) throw new Error(`No host note called '${name}' in ${path.join(workVault(), HOSTS_FOLDER)}.`);
  return h;
}

/**
 * What's wrong with the host notes, one sentence each. A host with a problem is never used. A cloud
 * letter may not be one this machine's slots or its merge slot use (state.ts mergeSlot: the letter
 * after the most slots any repo has; with knottyyoga's 4 that is e, so f to m are free).
 */
export function hostProblems(hosts = loadHosts()): string[] {
  const out: string[] = [];
  const repos = listRepos();
  const most = Math.max(1, ...repos.map((r) => r.slots || 0));
  const reserved = SLOT_LETTERS.slice(0, Math.min(most, 9) + 1);
  const seen = new Map<string, string>();
  for (const h of hosts) {
    const kind = asString(readNote(h.path).props.kind);
    if (!['', 'aws', 'home'].includes(kind)) out.push(`${h.name}: kind is '${kind}'; it takes home or aws.`);
    const room = machineLimits(h);
    if (room && hostLetters(h).length > room.slots) out.push(`${h.name}: ${hostLetters(h).length} slots (${hostLetters(h).join(', ')}), and its ${h.memoryGb} GB of memory has room for ${room.slots}, at ${GB_PER_SLOT} GB each.`);
    if (!h.ssh) out.push(`${h.name}: no ssh alias.`);
    if (!/^([A-Za-z]:)?\//.test(h.root)) out.push(`${h.name}: root '${h.root}' isn't an absolute path on the host.`);
    if (h.autoStart && !h.instance) out.push(`${h.name}: auto_start is on but there's no instance id.`);
    if (!h.setUp) out.push(`${h.name}: not set up yet (\`wst ${isHome(h) ? 'hostSetup' : 'cloudSetup'} --host ${h.name}\` in a normal console).`);
    if (!h.slots.size) out.push(`${h.name}: no slots.`);
    for (const [repo, letters] of h.slots) {
      if (!repos.some((r) => r.name === repo)) out.push(`${h.name}: slots names ${repo}, which has no repo note.`);
      for (const l of letters) {
        if (l.length !== 1 || !SLOT_LETTERS.includes(l)) out.push(`${h.name}: '${l}' isn't a slot letter (a to z).`);
        else if (reserved.includes(l)) out.push(`${h.name}: ${repo} slot ${l} is one of this machine's (a to ${reserved.slice(-1)}, the last for merges).`);
        const key = `${repo}:${l}`;
        if (seen.has(key)) out.push(`${h.name}: ${repo} slot ${l} is also ${seen.get(key)}'s.`);
        else seen.set(key, h.name);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- the path map (design §4.2)

export interface PathPair { local: string; remote: string; windows: boolean }

const isWindowsPath = (p: string): boolean => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
const trimEnd = (p: string): string => p.replace(/[\\/]+$/, '');
/** The folder a path is in, whichever separators it uses (path.dirname on Linux doesn't know `\`). */
const parentOf = (p: string): string => {
  const t = trimEnd(p);
  const at = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  return at > 0 ? t.slice(0, at) : t;
};

/**
 * The folder pairs, longest local folder first: both vaults' folder, the state, the worktrees, workstation_tools,
 * and the checkout here (its repo note's folder) of each library apps build on, with its clone there (cloudSetup).
 */
export function pathPairs(host: Host): PathPair[] {
  const r = trimEnd(host.root.replace(/\\/g, '/'));
  const libraries = coDevLibraries().filter((x) => x.folder).map((x) => ({ local: x.folder, remote: `${r}/repos/${x.name}` }));
  return [
    { local: parentOf(workVault()), remote: `${r}/Obsidian` },
    { local: stateDir(), remote: `${r}/wst-state` },
    { local: worktreeRoot(), remote: `${r}/wt` },
    { local: toolsDir(), remote: `${r}/workstation_tools` },
    ...libraries,
  ].map((p) => ({ local: trimEnd(p.local), remote: p.remote, windows: isWindowsPath(p.local) }))
    .sort((a, b) => b.local.length - a.local.length);
}

/** The rest of `p` after the pair's local folder ('' for the folder itself, else starting with `/`), or null. */
function underLocal(pair: PathPair, p: string): string | null {
  const norm = (s: string): string => (pair.windows ? s.replace(/\\/g, '/').toLowerCase() : s);
  const whole = norm(p);
  const base = norm(pair.local);
  if (whole === base) return '';
  return whole.startsWith(base + '/') ? p.replace(/\\/g, '/').slice(pair.local.length) : null;
}

/** A path here as the host sees it. A path in none of the four folders comes back unchanged. */
export function toRemote(host: Host, localPath: string): string {
  for (const pair of pathPairs(host)) {
    const rest = underLocal(pair, localPath);
    if (rest !== null) return pair.remote + rest;
  }
  return localPath;
}

/** A path on the host as this machine sees it. A path in none of the four folders comes back unchanged. */
export function toLocal(host: Host, remotePath: string): string {
  const pairs = pathPairs(host).sort((a, b) => b.remote.length - a.remote.length);
  for (const pair of pairs) {
    if (remotePath !== pair.remote && !remotePath.startsWith(pair.remote + '/')) continue;
    const rest = remotePath.slice(pair.remote.length);
    return pair.local + (pair.windows ? rest.replace(/\//g, '\\') : rest);
  }
  return remotePath;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A folder in running text: either separator, no name character on either side. */
function folderPattern(folder: string, windows: boolean): RegExp {
  const body = folder.split(/[\\/]+/).map(escapeRe).join('[\\\\/]+');
  return new RegExp(`(?<![\\w.\\\\/-])${body}(?![\\w.-])`, windows ? 'gi' : 'g');
}

const STOPS = new Set(['"', "'", '`', '<', '>', '|', '*', '?', '\r', '\n']);

/**
 * How far a path runs after its folder in running text. Inside quotes, to the closing quote. Otherwise to the
 * next space, and on over each space whose next word has a separator in it ("Agent Work\media\x"), unless that
 * word starts a path of its own (a separator, a drive or an option).
 */
function pathEnd(text: string, from: number, quote: string): number {
  if (quote) {
    let i = from;
    while (i < text.length && text[i] !== quote && text[i] !== '\n') i++;
    return i;
  }
  const wordEnd = (i: number): number => {
    while (i < text.length && !/\s/.test(text[i]) && !STOPS.has(text[i])) i++;
    return i;
  };
  let end = wordEnd(from);
  for (;;) {
    let next = end;
    while (next < text.length && text[next] === ' ') next++;
    if (next === end || next >= text.length) return end;
    const after = wordEnd(next);
    const word = text.slice(next, after);
    if (!/[\\/]/.test(word) || /^([\\/-]|[A-Za-z]:)/.test(word)) return end;
    end = after;
  }
}

/** The hash of the owner.config a host was last sent. A machine that's set up again starts without it (cloud.ts setUpMachine). */
export const ownerSentFile = (host: string): string => path.join(stateDir(), 'hosts', `${host}-owner.sha`);

/** Every path in the four folders inside `text`, mapped one way: forwarded output, argv, hook input, commands. */
export function mapText(host: Host, text: string, direction: 'toRemote' | 'toLocal', pairs = pathPairs(host)): string {
  const finders = pairs.map((pair) => ({ pair, re: direction === 'toRemote' ? folderPattern(pair.local, pair.windows) : folderPattern(pair.remote, false) }));
  let out = '';
  let at = 0;
  for (;;) {
    let best: { pair: PathPair; index: number; length: number } | null = null;
    for (const f of finders) {
      f.re.lastIndex = at;
      const m = f.re.exec(text);
      if (m && (!best || m.index < best.index || (m.index === best.index && m[0].length > best.length))) best = { pair: f.pair, index: m.index, length: m[0].length };
    }
    if (!best) return out + text.slice(at);
    const start = best.index + best.length;
    const quote = ['"', "'", '`'].includes(text[best.index - 1] ?? '') ? text[best.index - 1] : '';
    const end = /[\\/]/.test(text[start] ?? '') ? pathEnd(text, start, quote) : start;
    const rest = text.slice(start, end);
    // A run of separators is one: JSON output writes `C:\\Users\\someone`, and the host's `/home/ubuntu` needs no escape.
    // Backslashes the path ends with stay as they are: they escape what follows (`\\\"` in JSON inside JSON).
    const trail = direction === 'toRemote' ? (rest.match(/\\+$/)?.[0] ?? '') : '';
    const mapped = direction === 'toRemote'
      ? best.pair.remote + rest.slice(0, rest.length - trail.length).replace(/[\\/]+/g, '/') + trail
      : best.pair.local + (best.pair.windows ? rest.replace(/\//g, '\\') : rest);
    out += text.slice(at, best.index) + mapped;
    at = end;
  }
}

/** Every string in a JSON value mapped (the hook input on stdin: its `cwd`, `tool_input.command`, file paths). */
export function mapJson(host: Host, value: unknown, direction: 'toRemote' | 'toLocal', pairs = pathPairs(host)): unknown {
  if (typeof value === 'string') return mapText(host, value, direction, pairs);
  if (Array.isArray(value)) return value.map((v) => mapJson(host, v, direction, pairs));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapJson(host, v, direction, pairs)]));
  return value;
}

/** A prompt's values (Workflow.md § Placeholders) as the host sees them. */
export function mapValues(host: Host, values: Record<string, string>): Record<string, string> {
  const pairs = pathPairs(host);
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, mapText(host, v, 'toRemote', pairs)]));
}

const PROMPT_FOLDERS = ['templates\\', 'prompts\\', 'settings\\', 'media\\', 'checks\\', 'packet\\', 'streams\\'];

/**
 * A cloud run's prompt (design 3.6.10): the prompts join placeholders with backslashes (`{vault}\media\{item}`).
 * Inside each backticked span that names one of the host's folders, or starts with a workflow folder
 * (`templates\…`), every backslash becomes `/`. Backticked regexes (`git\s+push`) name neither, so they stay.
 */
export function fixPromptPaths(host: Host, text: string): string {
  const roots = pathPairs(host).map((p) => p.remote + '/');
  return text.replace(/`([^`\n]+)`/g, (whole, span: string) => {
    const names = roots.some((r) => span.includes(r)) || PROMPT_FOLDERS.some((f) => span.startsWith(f));
    return names ? `\`${span.replace(/\\/g, '/')}\`` : whole;
  });
}

// ---------------------------------------------------------------- ssh

/** A program, or the stand-in a variable names for tests (as WST_CLAUDE: a .mjs, .js or .ts runs with node). */
export function programFor(variable: string, fallback: string): { program: string; prefix: string[] } {
  const fake = process.env[variable];
  if (fake) return /\.(m?js|ts)$/.test(fake) ? { program: process.execPath, prefix: ['--no-warnings', '--experimental-strip-types', fake] } : { program: fake, prefix: [] };
  return { program: fallback, prefix: [] };
}

/**
 * The environment for an ssh, aws or git-over-ssh child: on Windows, the Session Manager plugin's folder first on
 * its PATH (owner.config's `machine.aws_session_plugin`; ssh's ProxyCommand needs it) when the folder is there and the
 * PATH lacks it. A process started before the owner installed the plugin
 * (the tick's, the runner's) has the PATH of then, and without the plugin ssh's ProxyCommand fails with
 * "SessionManagerPlugin is not found" and ssh exits 255, which looks like a lost host. Elsewhere it's the same env.
 */
export function withSessionManagerPlugin(env: NodeJS.ProcessEnv = process.env, o: { platform?: string; folder?: string; exists?: (folder: string) => boolean } = {}): NodeJS.ProcessEnv {
  // WST_SESSION_MANAGER_PLUGIN: another folder, for the tests.
  const folder = o.folder ?? (process.env.WST_SESSION_MANAGER_PLUGIN || loadOwner().machine.aws_session_plugin);
  if (!folder || (o.platform ?? process.platform) !== 'win32' || !(o.exists ?? fs.existsSync)(folder)) return env;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path';
  const current = String(env[key] ?? '');
  const norm = (p: string): string => p.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  if (current.split(';').some((p) => norm(p) === norm(folder))) return env;
  return { ...env, [key]: current ? `${folder};${current}` : folder };
}

/**
 * A file opened for a child's output at its end, without append mode: Git for Windows' ssh, handed an append handle,
 * exits 1 at once and writes nothing (12/22: no gate on cloud-1 ever came back, and each session's log stayed empty,
 * since the kernel finds that ssh first when Git Bash started it). The child writes from where this handle stands.
 */
export function openAtEnd(file: string): number {
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT);
  const chunk = Buffer.alloc(1024 * 1024);
  while (fs.readSync(fd, chunk, 0, chunk.length, null) > 0) { /* on to the end */ }
  return fd;
}

/** The ssh program: WST_SSH (testing/fake-ssh.ts in the tests), else the system's ssh. */
export const sshProgram = (): { program: string; prefix: string[] } => programFor('WST_SSH', 'ssh');

/**
 * ssh's options and the host's alias. The keep-alives notice a dead host within 2 minutes (15 s x 8): without
 * them a half-open SSM connection hangs the runner for hours. BatchMode: nothing ever waits at a prompt. With
 * `forwardPort`, the host's 127.0.0.1:<port> comes back to this machine's (the `wst` forwarder), and ssh gives
 * up at once if it can't listen there. Every option is an `-o` pair, then the alias, then the command as one
 * word: the shape both ssh stand-ins (testing/fake-host-ssh.ts, and cloud.ts's fake-ssh.ts) read.
 */
export function sshArgs(host: Host, o: { forwardPort?: number; quick?: boolean } = {}): string[] {
  return sshAliasArgs(host.ssh, { ...o, home: isHome(host) });
}

/**
 * sshArgs for an alias alone (cloud.ts sets a host up before its note is complete). `quick`: a short call that's safe
 * to run again gives a dead connection up after 45 s (15 s x 3). A dispatch copies its files with wst's lock held, and
 * on 12/23 one dead connection to cloud-8, tried twice at 2 minutes each, kept every other command waiting 5 minutes.
 * `home`: a machine in the house takes a connection within a second or is off, so 10 s is enough to know.
 */
export function sshAliasArgs(alias: string, o: { forwardPort?: number; quick?: boolean; home?: boolean } = {}): string[] {
  return [
    '-o', 'ServerAliveInterval=15', '-o', `ServerAliveCountMax=${o.quick ? 3 : 8}`, '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${o.home ? 10 : o.quick ? 30 : 60}`,
    ...(o.forwardPort ? ['-o', 'ExitOnForwardFailure=yes', '-o', `RemoteForward=127.0.0.1:${o.forwardPort} 127.0.0.1:${o.forwardPort}`] : []),
    alias,
  ];
}

/** The host a run's session ran on (its session.json's `host`), or undefined for a run here. */
export function runHost(run: string, hosts?: Host[]): Host | undefined {
  if (!run) return undefined;
  try {
    const name = String(JSON.parse(fs.readFileSync(path.join(run, 'session.json'), 'utf8')).host ?? '');
    return name ? (hosts ?? loadHosts()).find((h) => h.name === name) : undefined;
  } catch {
    return undefined;
  }
}

/** The host a stream.json names (`host`, written for a cloud slot's shadow), or undefined. */
export function streamHost(streamFile: string | null, hosts?: Host[]): Host | undefined {
  if (!streamFile) return undefined;
  try {
    const name = String(JSON.parse(fs.readFileSync(streamFile, 'utf8').replace(/^﻿/, '')).host ?? '');
    return name ? (hosts ?? loadHosts()).find((h) => h.name === name) : undefined;
  } catch {
    return undefined;
  }
}

/** One word for the host's shell: as it is when that's safe, else in single quotes. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_\-+=.,/:@%]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** The remote command as ssh sends it: the host's shell splits it back into exactly these words. */
export const remoteCommand = (args: string[]): string => args.map(shellQuote).join(' ');

/** node running one of workstation_tools' TypeScript files on the host (`core/src/remote.ts`, say). */
export function remoteNode(host: Host, file: string, args: string[] = []): string[] {
  return ['node', '--no-warnings', '--experimental-strip-types', `${trimEnd(host.root.replace(/\\/g, '/'))}/workstation_tools/${file}`, ...args];
}

export interface SshResult { code: number; stdout: string; stderr: string }

/**
 * The host didn't answer or the connection dropped: ssh's own 255, or our time-out's 124. Never the stage's
 * fault. On 12/22 Session Manager closed a connection ("Service temporarily unavailable") and ssh waited 5 minutes.
 */
export class HostUnreachable extends Error {}
export const lostConnection = (code: number): boolean => code === 255 || code === 124;

/**
 * Runs ssh, or git over ssh, and waits for that program alone: what it says goes to files, not pipes. A pipe stays
 * open as long as anything holds it, and when a connection dies ssh can end while its Session Manager helper lives on:
 * on 12/23 the tick waited 20 minutes for such a helper, starting nothing. `stdout`: a file the caller has open.
 */
export function runToFiles(program: string, args: string[], o: { input?: string; timeout: number; env: NodeJS.ProcessEnv; cwd?: string; stdout?: number }): { status: number | null; error?: Error; stdout: Buffer; stderr: Buffer } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-ssh-'));
  const files = [path.join(dir, 'out'), path.join(dir, 'err')];
  const fds = files.map((f) => fs.openSync(f, 'w'));
  try {
    const r = spawnSync(program, args, {
      cwd: o.cwd, env: o.env, timeout: o.timeout, windowsHide: true,
      ...(o.input === undefined ? {} : { input: o.input }), stdio: [o.input === undefined ? 'ignore' : 'pipe', o.stdout ?? fds[0], fds[1]],
    });
    return { status: r.status, error: r.error, stdout: fs.readFileSync(files[0]), stderr: fs.readFileSync(files[1]) };
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* a helper that outlived its ssh still has them open on Windows: they're a few bytes in the temp folder */
    }
  }
}

/** Runs a command on the host and waits. Exit 255 is ssh's own: the host didn't answer, or the connection dropped. */
export function ssh(host: Host, args: string[], opts: { input?: string; timeoutMs?: number; forwardPort?: number; quick?: boolean } = {}): SshResult {
  const s = sshProgram();
  const r = runToFiles(s.program, [...s.prefix, ...sshArgs(host, { forwardPort: opts.forwardPort, quick: opts.quick }), remoteCommand(args)], {
    input: opts.input ?? '', timeout: opts.timeoutMs ?? 300_000, env: withSessionManagerPlugin(),
  });
  const stdout = r.stdout.toString('utf8');
  const stderr = r.stderr.toString('utf8');
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') return { code: 124, stdout, stderr: `${stderr}ssh to ${host.name} gave up after ${Math.round((opts.timeoutMs ?? 300_000) / 1000)} s.` };
  if (r.error) return { code: 255, stdout: '', stderr: r.error.message };
  return { code: r.status ?? 255, stdout, stderr };
}

/**
 * GIT_SSH_COMMAND for git's pushes to and fetches from the host's clone (sync.ts), so git goes through the same
 * ssh, keep-alives and stand-in. git runs it through a shell, so the stand-in's paths are given with `/`.
 */
export function gitSshCommand(): string {
  const s = sshProgram();
  const q = (w: string): string => `"${w.replace(/\\/g, '/')}"`;
  return [q(s.program), ...s.prefix.map(q), '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'BatchMode=yes'].join(' ');
}

/** Whether the host answers ssh now (a short `true`). */
export function reachable(host: Host): boolean {
  return ssh(host, ['true'], { timeoutMs: 60_000 }).code === 0;
}

// ---------------------------------------------------------------- starting a host (design §4.9)

/** The AWS CLI: WST_AWS (testing/fake-host-aws.ts in these tests), else `aws`. */
export const awsProgram = (): { program: string; prefix: string[] } => programFor('WST_AWS', 'aws');

/** Refuses any profile but the cloud slots' own, naming the production one and the CLI's default. */
export function assertCloudProfile(profile: string): void {
  const refused = refusedProfiles();
  if (refused.some((p) => p.toLowerCase() === profile.toLowerCase()) || profile !== CLOUD_PROFILE) throw new Error(`The AWS profile '${profile}' is refused: the cloud slots use ${CLOUD_PROFILE}, their own account, never ${refused.join(' or ')}.`);
}

/**
 * Runs the AWS CLI for a host, with the cloud slots' profile and the host's region. The environment's own AWS
 * credentials and profile are dropped, so only --profile picks the account.
 */
export function aws(host: Host, args: string[], o: { profile?: string; timeoutMs?: number } = {}): SshResult {
  const profile = o.profile ?? CLOUD_PROFILE;
  assertCloudProfile(profile);
  if (isHome(host)) throw new Error(`${host.name} is a machine at home: no AWS command is run for it.`);
  const env: NodeJS.ProcessEnv = { ...withSessionManagerPlugin(), AWS_PAGER: '' };
  for (const k of ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) delete env[k];
  const a = awsProgram();
  const r = spawnSync(a.program, [...a.prefix, ...args, '--region', host.region, '--profile', profile, '--output', 'json'], { encoding: 'utf8', windowsHide: true, timeout: o.timeoutMs ?? 120_000, env });
  if (r.error) return { code: 127, stdout: '', stderr: r.error.message };
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * Starts a stopped host and waits up to 5 minutes for ssh to answer. `checkAccount` (cloud.ts checkAccount: the
 * profile doesn't reach the production account) runs before any AWS call, and a refusal there starts nothing.
 * Nothing else on AWS: the host stops itself after its idle minutes (setup.sh's timer). A home machine is only asked
 * whether it answers.
 */
export function startHost(host: Host, o: { checkAccount: () => unknown; waitMs?: number; pollMs?: number; say?: (line: string) => void }): { ok: boolean; why: string } {
  if (reachable(host)) return { ok: true, why: '' };
  if (isHome(host)) return { ok: false, why: notAnswering(host) };
  if (!host.autoStart) return { ok: false, why: `${host.name} doesn't answer, and auto_start is off in its note.` };
  if (!host.instance) return { ok: false, why: `${host.name} has no instance id in its note.` };
  try {
    o.checkAccount();
  } catch (e) {
    return { ok: false, why: `${host.name} wasn't started: ${(e as Error).message}` };
  }
  o.say?.(`Starting ${host.name} (${host.instance}).`);
  const r = aws(host, ['ec2', 'start-instances', '--instance-ids', host.instance]);
  if (r.code !== 0) return { ok: false, why: `AWS wouldn't start ${host.name}: ${(r.stderr || r.stdout).trim().split(/\r?\n/)[0] ?? ''}` };
  const deadline = Date.now() + (o.waitMs ?? 300_000);
  for (;;) {
    if (reachable(host)) return { ok: true, why: '' };
    if (Date.now() > deadline) return { ok: false, why: `${host.name} was started but ssh didn't answer within ${Math.round((o.waitMs ?? 300_000) / 60_000)} minutes.` };
    sleep(o.pollMs ?? 10_000);
  }
}

/** Why a home machine isn't used now. Nothing here can switch it on. */
export const notAnswering = (host: Pick<Host, 'name'>): string => `${host.name} doesn't answer: it's off, or this PC can't reach it.`;

/** How long a host that couldn't be started is passed over for another slot. */
const NOT_STARTED_MS = 10 * 60_000;
const notStartedFile = (): string => path.join(stateDir(), 'cloud', 'not-started.json');

function readNotStarted(): Record<string, { at: string; why: string }> {
  try {
    return JSON.parse(fs.readFileSync(notStartedFile(), 'utf8')) as Record<string, { at: string; why: string }>;
  } catch {
    return {};
  }
}

/** Notes that a host couldn't be started just now (AWS had no spot capacity, say). */
export function recordNotStarted(host: Host, why: string): void {
  fs.mkdirSync(path.dirname(notStartedFile()), { recursive: true });
  fs.writeFileSync(notStartedFile(), JSON.stringify({ ...readNotStarted(), [host.name]: { at: now().toISOString(), why } }, null, 2));
}

/** Why a host couldn't be started in the last 10 minutes, or '' (none noted, or long enough ago to try again). */
export function notStartedLately(host: Host): string {
  const noted = readNotStarted()[host.name];
  return noted && now().getTime() - new Date(noted.at).getTime() < NOT_STARTED_MS ? noted.why : '';
}

/** The host answers again: it's used at once, not when its 10 minutes are up. */
export function clearNotStarted(host: Host): void {
  const all = readNotStarted();
  if (!all[host.name]) return;
  delete all[host.name];
  fs.writeFileSync(notStartedFile(), JSON.stringify(all, null, 2));
}

// ---------------------------------------------------------------- how a home machine is doing

/** What remote.ts `health` says of the machine it runs on. */
export interface Health { freeGb: number; totalGb: number; diskFreeGb: number; load: number; cpus: number }

/** Asks a host how it's doing, in one ssh call: whether it answers, and its health when its copy of the tools can say. */
export function askHealth(host: Host): { answers: boolean; health?: Health } {
  const r = ssh(host, remoteNode(host, 'core/src/remote.ts', ['health']), { timeoutMs: 30_000, quick: true });
  if (lostConnection(r.code)) return { answers: false };
  try {
    return r.code === 0 ? { answers: true, health: JSON.parse(r.stdout.trim().split(/\r?\n/).slice(-1)[0]) as Health } : { answers: true };
  } catch {
    return { answers: true };
  }
}

/** A home machine's readings, one a tick, for the last two days: what a fourth slot is decided on. */
export const readingsFile = (host: Pick<Host, 'name'>): string => path.join(stateDir(), 'cloud', `readings-${host.name}.jsonl`);

function readReadings(host: Pick<Host, 'name'>): (Health & { at: string })[] {
  if (!fs.existsSync(readingsFile(host))) return [];
  return fs.readFileSync(readingsFile(host), 'utf8').split('\n').filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as Health & { at: string }];
    } catch {
      return [];   // a line cut off by a restart
    }
  });
}

export function recordReading(host: Pick<Host, 'name'>, health: Health, at: Date = now()): void {
  const kept = readReadings(host).filter((r) => at.getTime() - new Date(r.at).getTime() < 2 * DAY_MS);
  fs.mkdirSync(path.dirname(readingsFile(host)), { recursive: true });
  fs.writeFileSync(readingsFile(host), [...kept, { at: at.toISOString(), ...health }].map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** The least memory the machine had free in the last 24 hours, and over how many hours of readings; undefined with none. */
export function leastFree(host: Pick<Host, 'name'>, at: Date = now()): { gb: number; hours: number } | undefined {
  const day = readReadings(host).filter((r) => at.getTime() - new Date(r.at).getTime() < DAY_MS);
  if (!day.length) return undefined;
  return { gb: Math.min(...day.map((r) => r.freeGb)), hours: Math.round((at.getTime() - new Date(day[0].at).getTime()) / 3_600_000) };
}

// ---------------------------------------------------------------- the cap (design §4.9, plan OQ-44)

const DAY_MS = 86_400_000;
const dayStart = (d: string): Date => { const [y, m, day] = d.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, day); };
const dayEnd = (d: string): Date => new Date(dayStart(d).getTime() + DAY_MS - 1);

/** What the kernel last heard from a host's journal (refreshSpent): its boot hours, and when its first boot began. */
export interface HostHours { hours: number; since: string; at: string }

/** The kernel's own record of each host's hours, beside its state (the note keeps only spent_usd). */
export const hoursFile = (): string => path.join(stateDir(), 'cloud', 'hours.json');

export function readHours(): Record<string, HostHours> {
  try {
    return JSON.parse(fs.readFileSync(hoursFile(), 'utf8')) as Record<string, HostHours>;
  } catch {
    return {};
  }
}

/**
 * One host's spend: its boot hours times its price, plus its disk by the day from its first boot (each day begun
 * counts, to the cap's last day). With no hours heard yet, the note's spent_usd stands.
 */
export function hostSpent(host: Host, hours: HostHours | undefined, at: Date = now()): number {
  if (isHome(host)) return 0;
  if (!hours) return host.spentUsd;
  let disk = 0;
  if (hours.since && host.diskPerMonth) {
    const end = host.capUntil ? Math.min(at.getTime(), dayEnd(host.capUntil).getTime()) : at.getTime();
    const days = Math.max(0, Math.ceil((end - dayStart(localDay(new Date(hours.since))).getTime()) / DAY_MS));
    disk = days * host.diskPerMonth * 12 / 365;
  }
  return hours.hours * host.pricePerHour + disk;
}

const localDay = (d: Date): string => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export function cloudSpent(at: Date = now(), hosts = loadHosts(), hours = readHours()): { usd: number; byHost: Record<string, number> } {
  const byHost: Record<string, number> = {};
  for (const h of awsHosts(hosts)) byHost[h.name] = Math.round(hostSpent(h, hours[h.name], at) * 100) / 100;
  return { usd: Math.round(Object.values(byHost).reduce((a, b) => a + b, 0) * 100) / 100, byHost };
}

/**
 * Whether a cloud slot may start: the hosts together are under the cap, before its last day. The cap and its
 * last day are shared: the smallest cap_usd and earliest cap_until of the notes hold. Home machines have no part in it.
 */
export function underCap(at: Date = now(), all = loadHosts(), hours = readHours()): { ok: boolean; why?: string } {
  const hosts = awsHosts(all);
  if (!hosts.length) return { ok: false, why: `There are no host notes in ${HOSTS_FOLDER}.` };
  const caps = hosts.map((h) => h.capUsd).filter((c) => c > 0);
  const untils = hosts.map((h) => h.capUntil).filter(Boolean).sort();
  if (!caps.length || !untils.length) return { ok: false, why: 'No host note sets cap_usd and cap_until, so no cloud slot starts.' };
  const cap = Math.min(...caps);
  const until = untils[0];
  if (at > dayEnd(until)) return { ok: false, why: `The cloud cap ran until ${until}: set a new cap_until and cap_usd in the host notes to use the cloud slots again.` };
  const spent = cloudSpent(at, hosts, hours).usd;
  if (spent >= cap) return { ok: false, why: `The cloud slots have spent about ${spent.toFixed(2)} USD of their ${cap} USD cap (to ${until}), so no cloud slot starts until the cap is raised in the host notes.` };
  return { ok: true };
}

/** A home machine's line. It's always asked how it is: it's in the house, and `--reach` is for the ones that may be stopped. */
function homeReport(h: Host, slots: string): string {
  const here = (repo: string, slot: string): boolean => !!slot && !!h.slots.get(repo)?.includes(slot);
  const running = listItems().filter((i) => prop(i, 'stage_state') === 'running' && here(linkTarget(i.props.repo), prop(i, 'slot')))
    .map((i) => `${i.name} (${prop(i, 'stage')}, slot ${prop(i, 'slot')})`);
  const room = machineLimits(h);
  const parts = [`${h.name} (${h.ssh}, at home): ${slots || 'no slots'}`, `use ${h.use}`, ...(room ? [`up to ${room.jobs} heavy job${room.jobs === 1 ? '' : 's'} at once, ${room.cpusEach} processors each`] : [])];
  const asked = askHealth(h);
  if (!asked.answers) parts.push("doesn't answer");
  else if (!asked.health) parts.push("answers, but its copy of the tools can't say how it's doing yet");
  else {
    const { freeGb, totalGb, diskFreeGb, load, cpus } = asked.health;
    parts.push(`answers: ${freeGb.toFixed(1)} of ${totalGb.toFixed(1)} GB memory free, ${Math.round(diskFreeGb)} GB disk free, load ${load.toFixed(1)} on ${cpus} processors`);
  }
  const least = leastFree(h);
  if (least) parts.push(`least memory free in the last ${Math.max(1, least.hours)} h: ${least.gb.toFixed(1)} GB`);
  parts.push(`running: ${running.join(', ') || 'nothing'}`);
  return parts.join('; ');
}

/** `wst hosts [--reach]`: each host, its slots and spend, the cap, and any problem in the notes. */
export function hostsReport(o: { reach?: boolean } = {}): string[] {
  const hosts = loadHosts();
  if (!hosts.length) return [`No host notes in ${path.join(workVault(), HOSTS_FOLDER)}, so there are no cloud slots.`];
  const spent = cloudSpent(now(), hosts);
  const lines = hosts.map((h) => {
    const slots = [...h.slots].map(([repo, letters]) => `${repo} ${letters.join(', ')}`).join('; ');
    if (isHome(h)) return homeReport(h, slots);
    const answers = o.reach ? `; ${reachable(h) ? 'answers' : "doesn't answer"}` : '';
    return `${h.name} (${h.ssh}): ${slots || 'no slots'}; use ${h.use}; auto_start ${h.autoStart ? 'on' : 'off'}; about ${spent.byHost[h.name].toFixed(2)} USD${answers}`;
  });
  if (awsHosts(hosts).length) {
    const cap = underCap(now(), hosts);
    lines.push(`Together about ${spent.usd.toFixed(2)} USD. ${cap.ok ? 'Under the cap: cloud slots may start.' : cap.why}`);
  }
  for (const p of hostProblems(hosts)) lines.push(`Problem: ${p}`);
  return lines;
}

/**
 * Keeps what the host's journal said in the kernel's state and writes the spend it makes into the host note's
 * spent_usd (the one property the kernel writes there). Under the caller's lock. Returns the spend.
 */
export function recordHours(host: Host, heard: { hours: number; since: string }, at: Date = now()): number {
  const all = readHours();
  all[host.name] = { hours: Math.round(heard.hours * 100) / 100, since: heard.since, at: at.toISOString() };
  fs.mkdirSync(path.dirname(hoursFile()), { recursive: true });
  fs.writeFileSync(hoursFile(), JSON.stringify(all, null, 2) + '\n');
  const spent = Math.round(hostSpent(host, all[host.name], at) * 100) / 100;
  const text = readText(host.path);
  writeText(host.path, setProperties(text, { spent_usd: spent }), text);
  return spent;
}
