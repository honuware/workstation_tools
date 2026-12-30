// `wst` on a cloud slot host, forwarded to the kernel here (the cloud design §4.5).
//
// The host's side, the client: bin/wst runs `node core/src/forward.ts <wst args>`. It connects to
// 127.0.0.1:$WST_FORWARD_PORT (the ssh connection's reverse forward), sends one JSON line (the run's key from
// $WST_FORWARD_KEY, argv, cwd, and stdin for a hook), writes back what comes, and exits with the code that
// comes. With no connection it refuses: a guard hook exits 2, so every shell command is refused (fails closed).
//
// This machine's side, the listener: it runs beside the session's runner (`wst forwardListen`, or
// startForwarder in a process). For each call it checks the key, maps argv, cwd and the hook's input to this
// machine's paths, brings the session's changes back (beforeCall: sync.ts) unless the call is the guard or
// `wst wait`, runs `wst` here in the shadow slot with the run's own WST_ITEM, WST_STAGE and WST_RUN (never the
// caller's), streams its output back through the map, and sends the kernel's changes down (afterCall). The
// child writes to files and is detached, so a dropped connection leaves it (a gate, say) running here.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { Host } from './hosts.ts';
import { toolsDir } from './paths.ts';

/** One JSON line each way: the call, then output chunks ({o} stdout, {e} stderr) and the exit code ({x}). */
interface Request { key: string; argv: string[]; cwd: string; stdin: string }
type Reply = { o: string } | { e: string } | { x: number };

const isGuard = (argv: string[]): boolean => argv[0] === 'hook' && argv[1] === 'guard';

// ---------------------------------------------------------------- the host's side

function readStdin(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** The client: forwards one `wst` call and resolves with its exit code. */
export function forwardCall(argv: string[], o: { port?: number; key?: string; cwd?: string; stdin?: string; out?: (s: string) => void; err?: (s: string) => void } = {}): Promise<number> {
  const out = o.out ?? ((s: string) => void process.stdout.write(s));
  const err = o.err ?? ((s: string) => void process.stderr.write(s));
  const port = o.port ?? Number(process.env.WST_FORWARD_PORT);
  const key = o.key ?? process.env.WST_FORWARD_KEY ?? '';
  const refused = (why: string): number => {
    err(`${why} ${isGuard(argv) ? 'So the guard refuses every command until it is back.' : `wst ${argv[0] ?? ''} didn't run.`}\n`);
    return isGuard(argv) ? 2 : 1;
  };
  if (!port || !key) return Promise.resolve(refused("This session has no connection to the kernel (WST_FORWARD_PORT and WST_FORWARD_KEY aren't set)."));
  const stdin = o.stdin ?? (argv[0] === 'hook' ? readStdin() : '');
  return new Promise((resolve) => {
    let code: number | null = null;
    let buffer = '';
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ key, argv, cwd: o.cwd ?? process.cwd(), stdin } satisfies Request) + '\n'));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const m = JSON.parse(line) as Reply;
        if ('o' in m) out(m.o);
        else if ('e' in m) err(m.e);
        else if ('x' in m) code = m.x;
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(code ?? refused("The connection to the kernel closed before it answered (the host's ssh connection dropped?).")));
  });
}

// ---------------------------------------------------------------- this machine's side

export interface ForwardedCall { argv: string[]; cwd: string; stdin: string }

/** Where sync.ts plugs in: bring the session's changes here before a call, and send the kernel's back after. */
export interface SyncHooks {
  beforeCall?: (call: ForwardedCall) => void | Promise<void>;
  afterCall?: (call: ForwardedCall & { code: number }) => void | Promise<void>;
}

export interface ForwarderOptions extends SyncHooks {
  /** The run folder here: its session.json names the item and stage; the children's output goes in `forward\`. */
  run: string;
  /** The shadow slot here: where every call runs. */
  shadow: string;
  host: Host;
  key: string;
  /** 0 or none: a free one. */
  port?: number;
  item?: string;
  stage?: string;
  /** The program to run (tests); else this workstation_tools' wst.ts. */
  wst?: { program: string; prefix: string[] };
  env?: Record<string, string>;
}

export interface Forwarder { port: number; close: () => Promise<void> }

const sameKey = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function sessionRecord(run: string): { item?: string; stage?: string; claim?: number } {
  try {
    return JSON.parse(fs.readFileSync(path.join(run, 'session.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** Starts the listener on 127.0.0.1. Calls are served at once; beforeCall and afterCall run one at a time. */
export async function startForwarder(o: ForwarderOptions): Promise<Forwarder> {
  const { mapJson, mapText } = await import('./hosts.ts');
  const record = sessionRecord(o.run);
  const item = o.item ?? record.item ?? '';
  const stage = o.stage ?? (item ? record.stage ?? '' : '');
  const wst = o.wst ?? { program: process.execPath, prefix: ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts')] };
  const outDir = path.join(o.run, 'forward');
  let serial: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const next = serial.then(fn, fn);
    serial = next.catch(() => undefined);
    return next;
  };
  let calls = 0;

  const serve = (socket: net.Socket): void => {
    socket.setEncoding('utf8');
    let open = true;
    socket.on('error', () => { open = false; });
    socket.on('close', () => { open = false; });
    const send = (r: Reply): void => {
      if (open) socket.write(JSON.stringify(r) + '\n');
    };
    let buffer = '';
    let started = false;
    socket.on('data', (chunk: string) => {
      if (started) return;
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl < 0) {
        if (buffer.length > 64 * 1024 * 1024) socket.destroy();
        return;
      }
      started = true;
      let req: Request;
      try {
        req = JSON.parse(buffer.slice(0, nl));
      } catch {
        send({ e: 'The kernel refused the call: it was not a forwarded wst call.\n' });
        send({ x: 1 });
        socket.end();
        return;
      }
      if (typeof req.key !== 'string' || !sameKey(req.key, o.key) || !Array.isArray(req.argv)) {
        send({ e: "The kernel refused the call: this run's key doesn't match.\n" });
        send({ x: isGuard(req.argv ?? []) ? 2 : 1 });
        socket.end();
        return;
      }
      void handle(req, send, () => { if (open) socket.end(); });
    });
  };

  const handle = async (req: Request, send: (r: Reply) => void, end: () => void): Promise<void> => {
    const argv = req.argv.map((a) => mapText(o.host, String(a), 'toLocal'));
    let stdin = req.stdin ?? '';
    if (stdin) {
      try {
        stdin = JSON.stringify(mapJson(o.host, JSON.parse(stdin.replace(/^﻿/, '')), 'toLocal'));
      } catch {
        stdin = mapText(o.host, stdin, 'toLocal');
      }
    }
    const mapped = mapText(o.host, String(req.cwd ?? ''), 'toLocal');
    const inside = mapped && !path.relative(o.shadow, mapped).startsWith('..') && !path.isAbsolute(path.relative(o.shadow, mapped)) && fs.existsSync(mapped);
    const call: ForwardedCall = { argv, cwd: inside ? mapped : o.shadow, stdin };
    const pulls = !isGuard(argv) && argv[0] !== 'wait';
    if (pulls && o.beforeCall) {
      try {
        await inTurn(() => o.beforeCall!(call));
      } catch (e) {
        send({ e: `The kernel couldn't bring the session's changes back, so wst ${argv[0] ?? ''} didn't run: ${(e as Error).message}\n` });
        send({ x: 1 });
        end();
        return;
      }
    }
    fs.mkdirSync(outDir, { recursive: true });
    const stem = path.join(outDir, `${process.pid}-${++calls}`);
    fs.writeFileSync(`${stem}.in`, stdin);
    const fds = [fs.openSync(`${stem}.in`, 'r'), fs.openSync(`${stem}.out`, 'w'), fs.openSync(`${stem}.err`, 'w')];
    const env: NodeJS.ProcessEnv = { ...process.env, ...o.env, WST_ITEM: item, WST_STAGE: stage, WST_RUN: o.run, WST_CLAIM: record.claim ? String(record.claim) : '', PATH: `${toolsDir()}${path.delimiter}${process.env.PATH ?? ''}` };
    delete env.WST_FORWARD_KEY;
    delete env.WST_FORWARD_PORT;
    const child = spawn(wst.program, [...wst.prefix, ...argv], { cwd: call.cwd, env, detached: true, stdio: fds, windowsHide: true });
    for (const fd of fds) fs.closeSync(fd);
    child.unref();

    // Follows the child's two files, line by line through the map (a partial line waits for its end).
    const streams = [{ file: `${stem}.out`, kind: 'o' as const }, { file: `${stem}.err`, kind: 'e' as const }].map((s) => ({ ...s, at: 0, text: '', decoder: new StringDecoder('utf8') }));
    const pump = (final: boolean): void => {
      for (const s of streams) {
        try {
          const size = fs.statSync(s.file).size;
          if (size > s.at) {
            const fd = fs.openSync(s.file, 'r');
            const chunk = Buffer.alloc(size - s.at);
            const n = fs.readSync(fd, chunk, 0, chunk.length, s.at);
            fs.closeSync(fd);
            s.at += n;
            s.text += s.decoder.write(chunk.subarray(0, n));
          }
        } catch {
          /* not there yet */
        }
        if (final) s.text += s.decoder.end();
        const cut = final ? s.text.length : s.text.lastIndexOf('\n') + 1;
        if (cut > 0) {
          const text = mapText(o.host, s.text.slice(0, cut), 'toRemote');
          s.text = s.text.slice(cut);
          send(s.kind === 'o' ? { o: text } : { e: text });
        }
      }
    };
    const timer = setInterval(() => pump(false), 100);
    const code = await new Promise<number>((resolve) => {
      child.on('error', (e) => {
        fs.appendFileSync(`${stem}.err`, `wst didn't start here: ${e.message}\n`);
        resolve(127);
      });
      child.on('exit', (c) => resolve(c ?? 1));
    });
    clearInterval(timer);
    pump(true);
    if (pulls && o.afterCall) {
      try {
        await inTurn(() => o.afterCall!({ ...call, code }));
      } catch (e) {
        send({ e: `The kernel's changes didn't reach the host: ${(e as Error).message}\n` });
      }
    }
    send({ x: code });
    end();
    for (const ext of ['in', 'out', 'err']) fs.rmSync(`${stem}.${ext}`, { force: true });
  };

  const server = net.createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/**
 * sync.ts's pull and push for a run: `wst forwardListen` uses these. sync.ts (and the kernel behind it) is loaded
 * only here, on this machine: the host's client needs none of it.
 */
export function defaultSyncHooks(run: string, host: Host, shadow: string): SyncHooks {
  let hooks: ReturnType<typeof import('./sync.ts').syncHooks> | null = null;
  const load = async (): Promise<NonNullable<typeof hooks>> => (hooks ??= (await import('./sync.ts')).syncHooks(run, host, shadow));
  return {
    beforeCall: async () => (await load()).beforeCall(),
    afterCall: async (call) => (await load()).afterCall(call),
  };
}

/**
 * `wst forwardListen <run> --host <name> --shadow <folder> [--port <n>] [--parent <pid>]`, the key in
 * WST_FORWARD_KEY: the listener as its own process, for the runner (which waits on ssh and can't serve).
 * Writes `<run>\forward.json` (its port) once it listens, and ends when its parent process does.
 */
export async function listenCommand(run: string, hostName: string, shadow: string, port = 0, parent = 0): Promise<{ code: number; out: string[] }> {
  const key = process.env.WST_FORWARD_KEY ?? '';
  if (!run || !hostName || !shadow || key.length < 16) return { code: 2, out: ['wst forwardListen <run> --host <name> --shadow <folder>, with the key in WST_FORWARD_KEY.'] };
  const { getHost } = await import('./hosts.ts');
  const host = getHost(hostName);
  const f = await startForwarder({ run, shadow, host, key, port, ...defaultSyncHooks(run, host, shadow) });
  fs.writeFileSync(path.join(run, 'forward.json'), JSON.stringify({ port: f.port, pid: process.pid, at: new Date().toISOString() }));
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      clearInterval(watch);
      void f.close().then(resolve);
    };
    const watch = setInterval(() => {
      if (!parent) return;
      try {
        process.kill(parent, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EPERM') stop();
      }
    }, 2_000);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  });
  return { code: 0, out: [] };
}

/**
 * For the runner: starts `wst forwardListen` as a child process with a new key and waits (up to 15 s) for it
 * to listen. The key goes to the host in the session's stdin header, never on a command line.
 */
export function spawnForwarder(o: { run: string; host: string; shadow: string; timeoutMs?: number }): { port: number; key: string; pid: number; stop: () => void } {
  const key = randomBytes(24).toString('hex');
  const file = path.join(o.run, 'forward.json');
  fs.rmSync(file, { force: true });
  const log = fs.openSync(path.join(o.run, 'forward.log'), 'a');
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'wst.ts'), 'forwardListen', o.run, '--host', o.host, '--shadow', o.shadow, '--parent', String(process.pid)], {
    stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, WST_FORWARD_KEY: key, WST_ITEM: '', WST_STAGE: '', WST_RUN: '' },
  });
  fs.closeSync(log);
  const stop = (): void => {
    try {
      child.kill();
    } catch {
      /* gone */
    }
  };
  const deadline = Date.now() + (o.timeoutMs ?? 15_000);
  for (;;) {
    try {
      const f = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (f.pid === child.pid && f.port) return { port: Number(f.port), key, pid: child.pid!, stop };
    } catch {
      /* not yet */
    }
    if (Date.now() > deadline || child.exitCode !== null) {
      stop();
      throw new Error(`The wst forwarder for ${o.run} didn't start listening; see ${path.join(o.run, 'forward.log')}.`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (invoked) void forwardCall(process.argv.slice(2)).then((code) => { process.exitCode = code; });
