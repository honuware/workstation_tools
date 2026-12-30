// What runs on a cloud slot host (the cloud design §4.4, §4.5, §4.7, §4.9), called over ssh from the kernel:
//   node core/src/remote.ts session --run <run> --cwd <slot> [--npm-ci <folder>] [--image <name>=<Dockerfile>] -- <claude args>
//       stdin: one JSON line {token, forwardPort, forwardKey, env}, then the prompt. Runs claude in the slot.
//   node core/src/remote.ts gate <job> [--lang sh] [--stream s] [--priority n] [--asked t] [--minutes m] [--min-free-gb g] [--lanes n]
//       stdin: the filled gate script. Starts it through this host's own queue, detached; prints {id, log}.
//   node core/src/remote.ts follow <id> [--from <bytes>]   the gate's log from that byte on, until it ends
//   node core/src/remote.ts bundle        stdin: {roots, have, skip, slot}; a JSON line, then a tar of what's new
//   node core/src/remote.ts status <folder>   node core/src/remote.ts ports <port>...   node core/src/remote.ts hours [--since <date>]
//   node core/src/remote.ts room [--lanes n]   whether a gate sent now would start at once
//   node core/src/remote.ts health        this machine's free memory, free disk, load and processors
// Every path here is the host's own, with `/`. Nothing here writes the Claude token anywhere: it lives only in
// claude's environment. Below the host's side is this machine's: the calls the kernel makes to it.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { HostUnreachable, isHome, lostConnection, machineLimits, openAtEnd, programFor, reachable, recordHours, remoteNode, runToFiles, ssh, sshArgs, remoteCommand, sshProgram, withSessionManagerPlugin } from './hosts.ts';
import type { Health, Host } from './hosts.ts';
import { parseArgs } from './kernel.ts';
import type { Args } from './kernel.ts';
import { toolsDir } from './paths.ts';
import { ownerAlive, sleep, withLock } from './vault.ts';

const slash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');
/** The host's home: WST_REMOTE_ROOT (the ssh stand-in sets it), else the folder workstation_tools is in. */
export const remoteRoot = (): string => slash(process.env.WST_REMOTE_ROOT || path.dirname(toolsDir()));
const tools = (): string => slash(toolsDir());

/** The folders the kernel's code reads on the host (paths.ts), all inside its home. A value already set wins. */
export function cloudEnv(root = remoteRoot()): Record<string, string> {
  return {
    WORKSTATION_TOOLS_STATE: `${root}/wst-state`,
    WORKSTATION_WORK_VAULT: `${root}/Obsidian/Agent Work`,
    WORKSTATION_WORKTREE_ROOT: `${root}/wt`,
    WST_WORKFLOW_DIR: `${tools()}/workflow`,
    FFMPEG: '/usr/bin/ffmpeg',
  };
}

const say = (line: string): void => void process.stderr.write(`wst-remote: ${line}\n`);
const state = (): string => slash(process.env.WORKSTATION_TOOLS_STATE || `${remoteRoot()}/wst-state`);
const sha256 = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function readStdin(): Buffer {
  try {
    return fs.readFileSync(0);
  } catch {
    return Buffer.alloc(0);
  }
}

/** Runs a program with its output on stderr (stdout is claude's stream-json); returns its exit code. */
function runToStderr(variable: string, fallback: string, args: string[], cwd: string): number {
  const p = programFor(variable, fallback);
  const r = spawnSync(p.program, [...p.prefix, ...args], { cwd, stdio: ['ignore', 2, 2], windowsHide: true, shell: !p.prefix.length && process.platform === 'win32' });
  return r.status ?? 1;
}

/**
 * `npm ci` in a folder of the slot when its package-lock.json isn't the one last installed: the host's
 * node_modules is its own. The lock's hash is kept inside node_modules (.wst-lock-sha256, as cloud/setup.sh keeps it),
 * so a deleted node_modules installs again.
 */
export function npmCiIfChanged(folder: string): boolean {
  const lock = `${folder}/package-lock.json`;
  if (!fs.existsSync(lock)) return false;
  const mark = `${folder}/node_modules/.wst-lock-sha256`;
  const hash = sha256(lock);
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === hash) return false;
  say(`npm ci in ${folder}: its package-lock.json changed since the last install.`);
  if (runToStderr('WST_NPM', 'npm', ['ci', '--no-audit', '--no-fund'], folder) !== 0) {
    say(`npm ci failed in ${folder}; the session goes on without it.`);
    return true;
  }
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, hash + '\n');
  return true;
}

/**
 * The same for a slot on this machine, before its session starts. Slot a had no jsqr on 12/28, which VAMP 23 had added
 * from another slot, so an item's break-it couldn't build the site there and was blocked. Here it's `npm install`, which
 * adds what's missing: `npm ci` removes node_modules first, and Windows stops it halfway when a program left running
 * holds a file. A slot without node_modules (the merge slot builds in Docker) stays without.
 */
export function npmInstallIfChanged(folder: string): boolean {
  const lock = `${folder}/package-lock.json`;
  if (!fs.existsSync(lock) || !fs.existsSync(`${folder}/node_modules`)) return false;
  const mark = `${folder}/node_modules/.wst-lock-sha256`;
  const hash = sha256(lock);
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === hash) return false;
  const asCommitted = fs.readFileSync(lock);
  const failed = runToStderr('WST_NPM', 'npm', ['install', '--no-audit', '--no-fund'], folder) !== 0;
  // The branch's lock file is the item's to change, never this.
  if (sha256(lock) !== hash) fs.writeFileSync(lock, asCommitted);
  if (failed) say(`npm install failed in ${folder}; the session goes on without it.`);
  else fs.writeFileSync(mark, hash + '\n');
  return true;
}

/**
 * Rebuilds a build image when its Dockerfile isn't the one it was built from. On this machine CI rebuilds it;
 * nothing would on the host (design 3.5.3). `spec` is `<image>=<Dockerfile, from the slot>`. The image carries
 * its Dockerfile's hash as the label wst.dockerfile_sha256, the one cloud/setup.sh writes when it builds it.
 */
export const DOCKERFILE_LABEL = 'wst.dockerfile_sha256';

export function rebuildImageIfChanged(spec: string, cwd: string): boolean {
  const [image, file] = spec.split('=');
  const dockerfile = path.posix.isAbsolute(file) || /^[A-Za-z]:/.test(file) ? file : `${cwd}/${file}`;
  if (!image || !file || !fs.existsSync(dockerfile)) return false;
  const hash = sha256(dockerfile);
  const d = programFor('WST_DOCKER', 'docker');
  const have = spawnSync(d.program, [...d.prefix, 'image', 'inspect', image, '--format', `{{ index .Config.Labels "${DOCKERFILE_LABEL}" }}`], { cwd, encoding: 'utf8', windowsHide: true });
  if (have.status === 0 && (have.stdout ?? '').trim() === hash) return false;
  say(`Building ${image}: ${file} changed since it was built.`);
  if (runToStderr('WST_DOCKER', 'docker', ['build', '-q', '-t', image, '--label', `${DOCKERFILE_LABEL}=${hash}`, '-f', dockerfile, path.posix.dirname(slash(dockerfile))], cwd) !== 0) {
    say(`docker build of ${image} failed; the gates will say so.`);
  }
  return true;
}

export interface SessionHeader { token?: string; forwardPort?: number; forwardKey?: string; env?: Record<string, string> }

/** claude's environment on the host: the host's folders, the kernel's values, the forwarder, the token, and `bin` (the wst shim) first on PATH. */
export function sessionEnv(header: SessionHeader, run: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...cloudEnv(), ...(header.env ?? {}) };
  env.WST_RUN = run;
  env.PATH = `${tools()}/bin${path.delimiter}${base.PATH ?? ''}`;
  env.DISABLE_AUTOUPDATER = '1';
  env.WST_FORWARD_PORT = String(header.forwardPort ?? '');
  env.WST_FORWARD_KEY = header.forwardKey ?? '';
  delete env.ANTHROPIC_API_KEY;
  if (header.token) env.CLAUDE_CODE_OAUTH_TOKEN = header.token;
  else delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return env;
}

async function session(argv: string[]): Promise<number> {
  const split = argv.indexOf('--');
  const a = parseArgs(split < 0 ? argv : argv.slice(0, split));
  const claudeArgs = split < 0 ? [] : argv.slice(split + 1);
  const run = String(a.run ?? '');
  const cwd = String(a.cwd ?? '');
  if (!run || !cwd) {
    say('session needs --run and --cwd.');
    return 2;
  }
  const input = readStdin();
  const nl = input.indexOf(10);
  let header: SessionHeader;
  try {
    header = JSON.parse(input.subarray(0, nl < 0 ? input.length : nl).toString('utf8'));
  } catch {
    say("stdin's first line isn't the session's header (JSON).");
    return 2;
  }
  const prompt = nl < 0 ? Buffer.alloc(0) : input.subarray(nl + 1);
  for (const f of list(a, 'npm-ci')) npmCiIfChanged(path.posix.isAbsolute(f) ? f : `${cwd}/${f}`);
  for (const spec of list(a, 'image')) rebuildImageIfChanged(spec, cwd);
  const claude = programFor('WST_CLAUDE', 'claude');
  const child = spawn(claude.program, [...claude.prefix, ...claudeArgs], { cwd, env: sessionEnv(header, run), stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  // The connection dropped (ssh's end hangs up): claude stops too, to be resumed when the host answers again.
  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'] as const) process.on(signal, () => child.kill('SIGTERM'));
  child.stdin.on('error', () => undefined);
  child.stdin.end(prompt);
  return new Promise((resolve) => {
    child.on('error', (e) => {
      say(`claude didn't start: ${e.message}`);
      resolve(127);
    });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

const list = (a: Args, key: string): string[] => {
  const v = a[key];
  return v === undefined || typeof v === 'boolean' ? [] : Array.isArray(v) ? v : [v];
};

// ---------------------------------------------------------------- gates (design §4.7)

const gateDir = (id: string): string => `${state()}/remote-gates/${id}`;

interface GateJob { job: string; lang: 'sh' | 'bat'; stream: string; priority: number; asked?: string; minutes: number; minFreeGB?: number }

/** `--lanes`: the heavy jobs at once a home machine has room for (hosts.ts machineLimits); without it, the queue's own number. The worker inherits it. */
function useLanes(a: Args): void {
  if (a.lanes) process.env.WST_QUEUE_LANES = String(Number(a.lanes) || 1);
}

/** Starts a gate: its script on stdin. The worker runs detached, so a dropped connection leaves it running. */
function gate(a: Args): number {
  const job = a._[0];
  if (!job) {
    say('gate needs the gate name.');
    return 2;
  }
  useLanes(a);
  const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${job.replace(/[^\w.-]+/g, '_')}-${randomBytes(3).toString('hex')}`;
  const dir = gateDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const spec: GateJob = {
    job, lang: a.lang === 'bat' ? 'bat' : 'sh', stream: String(a.stream ?? 'master'), priority: Number(a.priority ?? 3) || 3, minutes: Number(a.minutes ?? 120) || 120,
    ...(a.asked ? { asked: String(a.asked) } : {}),
    ...(a['min-free-gb'] ? { minFreeGB: Number(a['min-free-gb']) } : {}),
  };
  fs.writeFileSync(`${dir}/script`, readStdin());
  fs.writeFileSync(`${dir}/job.json`, JSON.stringify(spec));
  fs.writeFileSync(`${dir}/gate.log`, '');
  const worker = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', import.meta.filename, 'run-gate', id], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  fs.writeFileSync(`${dir}/worker.json`, JSON.stringify({ pid: worker.pid, started: Date.now() }));
  worker.unref();
  process.stdout.write(JSON.stringify({ id, log: `${dir}/gate.log` }) + '\n');
  return 0;
}

/** The detached worker: the host's own queue (one heavy job at a time there too), then the script; its code goes in exit.json. */
async function runGate(id: string): Promise<number> {
  const dir = gateDir(id);
  const spec: GateJob = JSON.parse(fs.readFileSync(`${dir}/job.json`, 'utf8'));
  const log = `${dir}/gate.log`;
  const q = await import('./queue.ts');
  const started = new Date();
  let exitCode = 1;
  try {
    const handle = q.enterQueue(spec.job, { stream: spec.stream, priority: spec.priority, asked: spec.asked, log, ready: q.quietCheck({ minFreeGB: spec.minFreeGB, job: spec.job }) });
    try {
      q.waitQuiet({ minFreeGB: spec.minFreeGB, job: spec.job });
      // Which of the jobs at once this is: a home machine's script takes that lane's processors (gatedefs.ts, cpusEach).
      process.env.WST_QUEUE_LANE = String(handle.lane);
      if (process.env.WST_QUEUE_QUIET !== '1') q.removeLeftContainer(spec.job, spec.stream);
      exitCode = q.runScript(fs.readFileSync(`${dir}/script`, 'utf8'), spec.lang, log, spec.minutes);
    } finally {
      q.exitQueue(handle);
    }
  } catch (e) {
    fs.appendFileSync(log, `\nThe gate didn't run on the host: ${(e as Error).message}\n`);
  }
  fs.writeFileSync(`${dir}/exit.json`, JSON.stringify({ exitCode, started: started.toISOString(), ended: new Date().toISOString() }));
  return exitCode;
}

export const EXIT_MARK = 'wst-remote-exit';
export const LOST_MARK = 'wst-remote-lost';

/** Writes the gate's log from byte `from` on as it grows; at the end, `wst-remote-exit <code>` on stderr. */
async function follow(id: string, from: number): Promise<number> {
  const dir = gateDir(id);
  if (!fs.existsSync(`${dir}/job.json`)) {
    say(`no gate ${id} on this host.`);
    return 2;
  }
  let offset = from;
  const log = `${dir}/gate.log`;
  for (;;) {
    const ended = fs.existsSync(`${dir}/exit.json`);
    const size = fs.existsSync(log) ? fs.statSync(log).size : 0;
    if (size > offset) {
      const fd = fs.openSync(log, 'r');
      const chunk = Buffer.alloc(Math.min(size - offset, 1024 * 1024));
      const n = fs.readSync(fd, chunk, 0, chunk.length, offset);
      fs.closeSync(fd);
      offset += n;
      if (!process.stdout.write(chunk.subarray(0, n))) await new Promise((r) => process.stdout.once('drain', r));
      continue;
    }
    if (ended) {
      const { exitCode } = JSON.parse(fs.readFileSync(`${dir}/exit.json`, 'utf8'));
      process.stderr.write(`${EXIT_MARK} ${exitCode}\n`);
      return 0;
    }
    const worker = JSON.parse(fs.readFileSync(`${dir}/worker.json`, 'utf8'));
    if (!ownerAlive(Number(worker.pid), Number(worker.started))) {
      process.stderr.write(`${LOST_MARK} the gate's worker on the host ended without an exit code\n`);
      return 3;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

// ---------------------------------------------------------------- files, git, ports and hours

export interface BundleRequest {
  /** The host's folders to look in (the run folder, `media/<item>`). */
  roots: string[];
  /** What this machine has already, by the host's path: anything new, bigger or newer comes back. */
  have?: Record<string, { size: number; mtimeMs: number }>;
  /** Regexes for paths (relative to a root, with `/`) never sent: videos and raw frames until the end. */
  skip?: string[];
  /** The slot, for its HEAD and `git status`. */
  slot?: string;
  /** Co-dev: the library's clone, for its branches. */
  library?: string;
}

export interface BundleFile { path: string; size: number; mtimeMs: number }

/** What a bundle would send: each file under the roots that this machine hasn't, or has smaller or older. */
export function bundleFiles(req: BundleRequest): BundleFile[] {
  const skip = (req.skip ?? []).map((s) => new RegExp(s));
  const out: BundleFile[] = [];
  const walk = (root: string, dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(root, full);
      else if (e.isFile()) {
        const rel = full.slice(root.length + 1);
        if (skip.some((r) => r.test(rel))) continue;
        const st = fs.statSync(full);
        const had = req.have?.[full];
        if (!had || st.size > had.size || st.mtimeMs > had.mtimeMs + 2000) out.push({ path: full, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
      }
    }
  };
  for (const r of req.roots) walk(slash(r), slash(r));
  return out;
}

export interface SlotStatus { head: string; branch: string; dirty: string[] }

/** A clone's local branches and their commits (co-dev: the library's, beside the slot's own HEAD). */
export function branchTips(folder: string): Record<string, string> {
  const r = spawnSync('git', ['-C', folder, 'for-each-ref', '--format=%(objectname) %(refname:short)', 'refs/heads'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return {};
  return Object.fromEntries((r.stdout ?? '').split(/\r?\n/).filter(Boolean).map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]));
}

export function slotStatus(folder: string): SlotStatus {
  const g = (...args: string[]): string => {
    const r = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? r.stdout ?? '' : '';
  };
  // Porcelain lines start with a space for a change not staged: only the ends are trimmed.
  const dirty = g('status', '--porcelain', '--untracked-files=no').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  return { head: g('rev-parse', 'HEAD').trim(), branch: g('symbolic-ref', '--short', '-q', 'HEAD').trim(), dirty };
}

/** One JSON line (what's sent, the slot's HEAD and status), then a tar of those files, by path from the host's home. */
function bundle(): number {
  const req: BundleRequest = JSON.parse(readStdin().toString('utf8') || '{}');
  const root = remoteRoot();
  const files = bundleFiles(req).filter((f) => f.path.startsWith(root + '/'));
  const slot = req.slot ? slotStatus(req.slot) : null;
  fs.writeSync(1, JSON.stringify({ root, files, ...(slot ? { slot } : {}), ...(req.library ? { library: branchTips(req.library) } : {}) }) + '\n');
  if (!files.length) return 0;
  const listFile = `${state()}/bundle-${process.pid}.txt`;
  fs.mkdirSync(path.dirname(listFile), { recursive: true });
  fs.writeFileSync(listFile, files.map((f) => f.path.slice(root.length + 1)).join('\n') + '\n');
  try {
    const r = spawnSync('tar', ['-c', '-f', '-', '-C', root, '-T', listFile], { stdio: ['ignore', 'inherit', 2], windowsHide: true });
    return r.status ?? 1;
  } finally {
    fs.rmSync(listFile, { force: true });
  }
}

/**
 * A file sent down or read back by sync.ts: its host path, and its bytes in base64 (null: not there). With `copyOf`
 * its bytes are already on the host, at that path (its own, when nothing changed), and don't cross the line again.
 */
export interface SentFile { path: string; data: string | null; mtimeMs?: number; copyOf?: string }

/** A file as the host is asked about it: whether it holds these bytes at this path already. */
export interface FileMark { path: string; size: number; sha: string }

const insideRoot = (p: string): boolean => {
  const root = remoteRoot();
  return slash(p).startsWith(root + '/') && !slash(p).split('/').includes('..');
};

/** `put`: stdin {files}: each written under the host's home (a null one removed); a path outside it is refused. */
function put(): number {
  const req: { files: SentFile[] } = JSON.parse(readStdin().toString('utf8') || '{"files":[]}');
  const bad = req.files.filter((f) => !insideRoot(f.path) || (f.copyOf !== undefined && !insideRoot(f.copyOf)));
  if (bad.length) {
    say(`put refuses paths outside ${remoteRoot()}: ${bad.map((f) => f.path).join(', ')}`);
    return 2;
  }
  for (const f of req.files) {
    if (f.data === null && !f.copyOf) {
      fs.rmSync(f.path, { force: true });
      continue;
    }
    fs.mkdirSync(path.posix.dirname(slash(f.path)), { recursive: true });
    if (f.data !== null) fs.writeFileSync(f.path, Buffer.from(f.data, 'base64'));
    else if (f.copyOf !== f.path) fs.copyFileSync(f.copyOf!, f.path);
    if (f.mtimeMs) fs.utimesSync(f.path, new Date(f.mtimeMs), new Date(f.mtimeMs));
  }
  process.stdout.write(JSON.stringify({ wrote: req.files.length }) + '\n');
  return 0;
}

/** `has`: stdin {files: FileMark[]}: one JSON line with the paths that hold those very bytes already. */
function has(): number {
  const req: { files: FileMark[] } = JSON.parse(readStdin().toString('utf8') || '{"files":[]}');
  const same = req.files.filter((f) => {
    if (!insideRoot(f.path)) return false;
    const st = fs.statSync(f.path, { throwIfNoEntry: false });
    return !!st?.isFile() && st.size === f.size && createHash('sha256').update(fs.readFileSync(f.path)).digest('hex') === f.sha;
  });
  process.stdout.write(JSON.stringify({ same: same.map((f) => f.path) }) + '\n');
  return 0;
}

/** `get`: stdin {paths}: one JSON line with each file's bytes (null when it isn't there), and the host's CPU count. */
function get(): number {
  const req: { paths: string[] } = JSON.parse(readStdin().toString('utf8') || '{"paths":[]}');
  const files: SentFile[] = req.paths.map((p) => ({ path: p, data: insideRoot(p) && fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p).toString('base64') : null }));
  process.stdout.write(JSON.stringify({ files, cpus: os.availableParallelism() }) + '\n');
  return 0;
}

/** Which of these ports something listens on, on the host's 127.0.0.1. */
export async function listening(ports: number[]): Promise<number[]> {
  const probe = (port: number): Promise<boolean> => new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (ok: boolean): void => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(1000, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
  const up = await Promise.all(ports.map(probe));
  return ports.filter((_, i) => up[i]);
}

/**
 * Hours the host ran, from `journalctl --list-boots -o json` (each boot's first and last entry, in microseconds),
 * counting only time after `since`, and when the first boot began (the disk was made then, and costs from that day).
 * journald must keep its journal on disk (setup.sh), or only this boot shows.
 */
export function hoursFromBoots(json: string, since?: string): { hours: number; boots: number; first: string } {
  const boots = JSON.parse(json) as { first_entry: number; last_entry: number }[];
  const from = since ? new Date(since).getTime() : 0;
  let ms = 0;
  for (const b of boots) ms += Math.max(0, b.last_entry / 1000 - Math.max(b.first_entry / 1000, from));
  const earliest = Math.min(...boots.map((b) => b.first_entry / 1000));
  return { hours: Math.round(ms / 36_000) / 100, boots: boots.length, first: boots.length ? new Date(earliest).toISOString() : '' };
}

function hours(a: Args): number {
  const j = programFor('WST_JOURNALCTL', 'journalctl');
  const r = spawnSync(j.program, [...j.prefix, '--list-boots', '-o', 'json', '--no-pager'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) {
    say(`journalctl --list-boots failed: ${(r.stderr ?? '').trim()}`);
    return 1;
  }
  process.stdout.write(JSON.stringify(hoursFromBoots(r.stdout, a.since ? String(a.since) : undefined)) + '\n');
  return 0;
}

/** This machine's memory, disk (where its home is), load and processors. */
export function machineHealth(): Health {
  const gb = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 10) / 10;
  const disk = fs.statfsSync(remoteRoot());
  return { freeGb: gb(os.freemem()), totalGb: gb(os.totalmem()), diskFreeGb: gb(disk.bavail * disk.bsize), load: Math.round(os.loadavg()[0] * 10) / 10, cpus: os.availableParallelism() };
}

export async function remoteMain(argv: string[]): Promise<number> {
  for (const [k, v] of Object.entries(cloudEnv())) if (!process.env[k]) process.env[k] = v;
  const [command, ...rest] = argv;
  const a = parseArgs(rest);
  switch (command) {
    case 'session': return session(rest);
    case 'gate': return gate(a);
    case 'run-gate': return runGate(a._[0]);
    case 'follow': return follow(a._[0], Number(a.from ?? 0) || 0);
    case 'bundle': return bundle();
    case 'put': return put();
    case 'has': return has();
    case 'get': return get();
    case 'status': process.stdout.write(JSON.stringify(slotStatus(a._[0])) + '\n'); return 0;
    case 'ports': process.stdout.write(JSON.stringify({ listening: await listening(a._.map(Number).filter(Boolean)) }) + '\n'); return 0;
    case 'hours': return hours(a);
    case 'health': process.stdout.write(JSON.stringify(machineHealth()) + '\n'); return 0;
    case 'room': {
      useLanes(a);
      const q = await import('./queue.ts');
      process.stdout.write(JSON.stringify({ room: q.hasRoom() }) + '\n');
      return 0;
    }
    default:
      say(`not a remote.ts command: ${command ?? ''}. They are session, gate, follow, bundle, put, has, get, status, ports, hours, room, health.`);
      return 2;
  }
}

// ---------------------------------------------------------------- this machine's side: the kernel's calls to a host

const REMOTE_TS = 'core/src/remote.ts';

/** remote.ts on the host, over ssh. */
export function callRemote(host: Host, command: string, args: string[] = [], o: { input?: string; timeoutMs?: number; quick?: boolean } = {}): { code: number; stdout: string; stderr: string } {
  return ssh(host, remoteNode(host, REMOTE_TS, [command, ...args]), o);
}

function remoteJson<T>(host: Host, command: string, args: string[], o: { input?: string; timeoutMs?: number } = {}): T {
  // Each command sent this way is safe to run twice (it reads, or writes the same files again), so a dropped
  // connection gets one more try before it counts as the host not answering, and a dead one is given up early.
  let r = callRemote(host, command, args, { ...o, quick: true });
  if (lostConnection(r.code)) r = callRemote(host, command, args, { ...o, quick: true });
  if (lostConnection(r.code)) throw new HostUnreachable(`remote.ts ${command} on ${host.name} exited ${r.code} twice: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-1)[0] ?? ''}`);
  if (r.code !== 0) throw new Error(`remote.ts ${command} on ${host.name} exited ${r.code}: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-1)[0] ?? ''}`);
  return JSON.parse(r.stdout.trim().split(/\r?\n/).slice(-1)[0]) as T;
}

/** The cloud slot's HEAD, branch and uncommitted changes (the queue's dirty check; releasing the slot). */
export const remoteStatus = (host: Host, folder: string): SlotStatus => remoteJson(host, 'status', [folder], { timeoutMs: 60_000 });

/** Writes files on the host (sync.ts: the note, the doc, the run folder, media), all under its home. */
export function remotePut(host: Host, files: SentFile[]): void {
  if (!files.length) return;
  remoteJson(host, 'put', [], { input: JSON.stringify({ files }), timeoutMs: 30 * 60_000 });
}

/** Which of these files the host holds already, byte for byte, at their paths. */
export const remoteHas = (host: Host, files: FileMark[]): Set<string> =>
  new Set(files.length ? remoteJson<{ same: string[] }>(host, 'has', [], { input: JSON.stringify({ files }), timeoutMs: 2 * 60_000 }).same : []);

/**
 * Reads files on the host (sync.ts: the note and the doc), by the host's paths: their text, or null; and how many
 * CPUs the host has (a slot's stream.json there asks for no more: 12/22, cloud-1 has 8 and the slots' default is 12).
 */
export function remoteGetWithCpus(host: Host, paths: string[]): { files: Map<string, string | null>; cpus?: number } {
  const r = remoteJson<{ files: SentFile[]; cpus?: number }>(host, 'get', [], { input: JSON.stringify({ paths }), timeoutMs: 2 * 60_000 });
  return { files: new Map(r.files.map((f) => [f.path, f.data === null ? null : Buffer.from(f.data, 'base64').toString('utf8')])), cpus: r.cpus };
}

export function remoteGet(host: Host, paths: string[]): Map<string, string | null> {
  return paths.length ? remoteGetWithCpus(host, paths).files : new Map();
}

/** Which ports listen on the host (the slot-idle and listening checks). */
export const remotePorts = (host: Host, ports: number[]): number[] => remoteJson<{ listening: number[] }>(host, 'ports', ports.map(String), { timeoutMs: 60_000 }).listening;

/** The option that tells a home machine's queue how many heavy jobs it has room for; an AWS host's keeps its own number. */
const laneArgs = (host: Host): string[] => {
  const room = machineLimits(host);
  return room ? ['--lanes', String(room.jobs)] : [];
};

/** Whether the host's queue has a lane free and nobody waiting for it (lend.ts). */
export const remoteRoom = (host: Host): boolean => remoteJson<{ room: boolean }>(host, 'room', laneArgs(host), { timeoutMs: 60_000 }).room;

/**
 * Asks the host its boot hours (every boot: the hosts were made for the cap), keeps them in the kernel's state,
 * and writes the spend they make into its note's spent_usd. A home machine costs nothing, so it isn't asked.
 */
export function refreshSpent(host: Host): number {
  if (isHome(host)) return 0;
  const h = remoteJson<{ hours: number; first: string }>(host, 'hours', [], { timeoutMs: 60_000 });
  return withLock(() => recordHours(host, { hours: h.hours, since: h.first }));
}

/** A bundle from the host: its JSON line, and the tar of the files it lists (empty when none). sync.ts unpacks it. */
export function remoteBundle(host: Host, req: BundleRequest, timeoutMs = 30 * 60_000): { root: string; files: BundleFile[]; slot?: SlotStatus; library?: Record<string, string>; tar: Buffer } {
  const s = sshProgram();
  const r = runToFiles(s.program, [...s.prefix, ...sshArgs(host), remoteCommand(remoteNode(host, REMOTE_TS, ['bundle']))], { input: JSON.stringify(req), timeout: timeoutMs, env: withSessionManagerPlugin() });
  if (r.status !== 0) throw new Error(`remote.ts bundle on ${host.name} exited ${r.status ?? 'without a code'}: ${r.stderr.toString('utf8').trim().split(/\r?\n/).slice(-1)[0] ?? ''}`);
  const out = r.stdout;
  const nl = out.indexOf(10);
  const head = JSON.parse(out.subarray(0, nl).toString('utf8'));
  return { ...head, tar: out.subarray(nl + 1) };
}

export interface RemoteGateRun { exitCode: number; hostLost: boolean; remoteLog: string }

/**
 * Runs a filled gate script on the host's own queue and follows its log into `log` here. A dropped connection
 * is followed again from the bytes already here; a host that stays unreachable for `lostAfterMs` (10 minutes)
 * or one whose gate ended with no exit code (it was shut down), is lost (`hostLost`), which the kernel doesn't count against the stage's gate runs.
 */
export function runRemoteGate(host: Host, o: { job: string; script: string; lang?: 'sh' | 'bat'; stream?: string; priority?: number; asked?: string; minutes?: number; minFreeGB?: number; log: string; lostAfterMs?: number; retryMs?: number; say?: (line: string) => void }): RemoteGateRun {
  fs.mkdirSync(path.dirname(o.log), { recursive: true });
  fs.writeFileSync(o.log, '');
  const minutes = o.minutes ?? 120;
  const startArgs = [o.job, '--lang', o.lang ?? 'sh', '--stream', o.stream ?? 'master', '--priority', String(o.priority ?? 3), '--minutes', String(minutes), ...(o.asked ? ['--asked', o.asked] : []), ...(o.minFreeGB ? ['--min-free-gb', String(o.minFreeGB)] : []), ...laneArgs(host)];
  const lostAfter = o.lostAfterMs ?? 10 * 60_000;
  let started: { id: string; log: string } | null = null;
  let unreachableSince = 0;
  let failed = 0;
  const gone = (): boolean => {
    if (!unreachableSince) unreachableSince = Date.now();
    return Date.now() - unreachableSince > lostAfter;
  };
  for (;;) {
    if (!started) {
      const r = callRemote(host, 'gate', startArgs, { input: o.script, timeoutMs: 120_000 });
      if (r.code === 0) started = JSON.parse(r.stdout.trim().split(/\r?\n/).slice(-1)[0]);
      else if (r.code !== 255 && r.code !== 124) {
        fs.appendFileSync(o.log, `The gate didn't start on ${host.name}: ${r.stderr.trim()}\n`);
        return { exitCode: 1, hostLost: false, remoteLog: '' };
      } else if (gone()) return { exitCode: 1, hostLost: true, remoteLog: '' };
      else {
        sleep(o.retryMs ?? 5_000);
        continue;
      }
      unreachableSince = 0;
      o.say?.(`  on ${host.name}: ${started!.log}`);
    }
    const before = fs.statSync(o.log).size;
    const out = openAtEnd(o.log);
    let r: ReturnType<typeof runToFiles>;
    try {
      const s = sshProgram();
      const args = remoteNode(host, REMOTE_TS, ['follow', started!.id, '--from', String(before)]);
      r = runToFiles(s.program, [...s.prefix, ...sshArgs(host), remoteCommand(args)], { stdout: out, timeout: (minutes + 30) * 60_000, env: withSessionManagerPlugin() });
    } finally {
      fs.closeSync(out);
    }
    const err = r.stderr.toString('utf8');
    const exit = new RegExp(`${EXIT_MARK} (-?\\d+)`).exec(err);
    if (exit) return { exitCode: Number(exit[1]), hostLost: false, remoteLog: started!.log };
    if (err.includes(LOST_MARK)) {
      fs.appendFileSync(o.log, `\nThe gate's runner on ${host.name} ended without an exit code (the host restarted?).\n`);
      // Lost, not failed: on 12/22 AWS took cloud-5 back mid-gate, and a gate with no result was recorded as failed.
      return { exitCode: 1, hostLost: true, remoteLog: started!.log };
    }
    // Neither a result nor a dropped connection: ssh or the follower itself fails here. Said after a few tries, not
    // tried for ever: on 12/22 two gates that had passed on the host were followed for hours, and the item was blocked.
    if (!lostConnection(r.status ?? 255) && fs.statSync(o.log).size === before) {
      if (++failed >= 5) {
        fs.appendFileSync(o.log, `\nThe gate's log didn't come back from ${host.name} (ssh exited ${r.status}: ${err.trim() || 'no message'}). It's there: ${started!.log}\n`);
        return { exitCode: 1, hostLost: true, remoteLog: started!.log };
      }
    } else failed = 0;
    // The connection dropped: follow again once the host answers, from what's here.
    if (reachable(host)) unreachableSince = 0;
    else if (gone()) return { exitCode: 1, hostLost: true, remoteLog: started!.log };
    sleep(o.retryMs ?? 5_000);
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (invoked) void remoteMain(process.argv.slice(2)).then((code) => { process.exitCode = code; });
