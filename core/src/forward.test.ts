// The wst forwarder (cloud design §4.5), over a real socket: the host's client and this machine's listener.
// The stand-in host (testing/cloud.ts) gives the path map; a stand-in wst shows what each call ran with.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import { forwardCall, spawnForwarder, startForwarder } from './forward.ts';
import type { ForwardedCall, ForwarderOptions } from './forward.ts';
import { toolsDir } from './paths.ts';
import { makeCloud } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;
let run: string;
let shadow: string;
let fakeWst: string;
const KEY = 'a'.repeat(48);

beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
  run = path.join(w.state, 'runs', '2026-12-21', 'beta-1-build-1');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ item: 'Beta 1', stage: 'build' }));
  shadow = w.slot('f');
  fs.mkdirSync(path.join(shadow, 'ui'), { recursive: true });
  fs.mkdirSync(`${cloud.root}/wt/ky/f/ui`, { recursive: true });
  fakeWst = path.join(w.root, 'fake-wst.mjs');
  fs.writeFileSync(fakeWst, [
    "import fs from 'node:fs';",
    'const [command, ...rest] = process.argv.slice(2);',
    "const stdin = fs.readFileSync(0, 'utf8');",
    "if (command === 'sleep') { await new Promise((r) => setTimeout(r, Number(rest[0]))); fs.writeFileSync(rest[1], 'done'); process.exit(0); }",
    'const e = process.env;',
    "const seen = JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), item: e.WST_ITEM, stage: e.WST_STAGE, run: e.WST_RUN, claim: e.WST_CLAIM, key: e.WST_FORWARD_KEY ?? null, stdin });",
    // What it ran with goes to a file too: what comes back to the host is mapped to the host's paths.
    `fs.writeFileSync(${JSON.stringify(path.join(w.root, 'seen.json'))}, seen);`,
    "process.stdout.write(seen + '\\n');",
    "process.stderr.write('ran in ' + process.cwd() + '\\n');",
    "process.exit(command === 'exit' ? Number(rest[0]) : 0);",
  ].join('\n'));
});

const options = (more: Partial<ForwarderOptions> = {}): ForwarderOptions => ({
  run, shadow, host: cloud.host(), key: KEY, wst: { program: process.execPath, prefix: [fakeWst] }, ...more,
});

/** What the stand-in wst last ran with, as this machine sees it. */
const seen = (): Record<string, any> => JSON.parse(fs.readFileSync(path.join(w.root, 'seen.json'), 'utf8'));

async function call(port: number, argv: string[], o: { key?: string; cwd?: string; stdin?: string } = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await forwardCall(argv, { port, key: o.key ?? KEY, cwd: o.cwd ?? `${cloud.root}/wt/ky/f`, stdin: o.stdin ?? '', out: (s) => { out += s; }, err: (s) => { err += s; } });
  return { code, out, err };
}

describe('the wst forwarder', () => {
  it("passes the exit code and output through, mapped to the host's paths, and runs in the shadow slot", async () => {
    const f = await startForwarder(options());
    try {
      const r = await call(f.port, ['exit', '5'], { cwd: `${cloud.root}/wt/ky/f/ui` });
      expect(r.code).toBe(5);
      expect(path.resolve(seen().cwd)).toBe(path.resolve(shadow, 'ui'));
      // What goes back to the host names the host's folders.
      expect(JSON.parse(r.out).cwd).toBe(`${cloud.root}/wt/ky/f/ui`);
      expect(r.err.trim()).toBe(`ran in ${cloud.root}/wt/ky/f/ui`);
      // A folder the shadow doesn't have, or one outside it: the shadow itself.
      await call(f.port, ['x'], { cwd: `${cloud.root}/wt/ky/f/nothing` });
      expect(path.resolve(seen().cwd)).toBe(path.resolve(shadow));
      await call(f.port, ['x'], { cwd: '/tmp' });
      expect(path.resolve(seen().cwd)).toBe(path.resolve(shadow));
    } finally {
      await f.close();
    }
  });

  it("maps a forwarded argument back to this machine's path", async () => {
    const f = await startForwarder(options());
    try {
      await call(f.port, ['submitReview', '--findings-file', `${cloud.root}/wst-state/runs/2026-12-21/beta-1-review-1/findings.md`]);
      expect(seen().argv).toEqual(['submitReview', '--findings-file', path.join(w.state, 'runs', '2026-12-21', 'beta-1-review-1', 'findings.md')]);
    } finally {
      await f.close();
    }
  });

  it('refuses a wrong key; the guard refuses with 2, and with no connection at all', async () => {
    const f = await startForwarder(options());
    try {
      const wrong = await call(f.port, ['getTaskStatus'], { key: 'b'.repeat(48) });
      expect(wrong).toMatchObject({ code: 1, out: '' });
      expect(wrong.err).toMatch(/key doesn't match/);
      expect((await call(f.port, ['hook', 'guard'], { key: 'short' })).code).toBe(2);
    } finally {
      await f.close();
    }
    expect((await call(f.port, ['hook', 'guard'])).code).toBe(2);
    const none = await call(0, ['hook', 'guard']);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/no connection to the kernel/);
  });

  it("sets WST_ITEM, WST_STAGE and WST_RUN from the run, never from the caller, and keeps the key from the child", async () => {
    const f = await startForwarder(options());
    try {
      // The real client, as bin/wst runs it, with another item in its environment.
      const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(toolsDir(), 'core', 'src', 'forward.ts'), 'getTaskStatus', '--item', 'Beta 1'], {
        cwd: `${cloud.root}/wt/ky/f`, env: { ...process.env, WST_FORWARD_PORT: String(f.port), WST_FORWARD_KEY: KEY, WST_ITEM: 'Other', WST_STAGE: 'merge', WST_RUN: '/elsewhere' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      const code = await new Promise<number | null>((r) => child.on('exit', r));
      expect(code).toBe(0);
      expect(seen()).toMatchObject({ item: 'Beta 1', stage: 'build', run, claim: '', key: null });
      expect(JSON.parse(out).run).toBe(`${cloud.root}/wst-state/runs/2026-12-21/beta-1-build-1`);
    } finally {
      await f.close();
    }
  });

  it("runs each call under the run's claim, whatever claim the environment here names", async () => {
    fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ item: 'Beta 1', stage: 'build', claim: 7 }));
    const f = await startForwarder(options({ env: { WST_CLAIM: '3' } }));
    try {
      expect((await call(f.port, ['getTaskStatus'])).code).toBe(0);
      expect(seen().claim).toBe('7');
    } finally {
      await f.close();
    }
  });

  it("maps the hook's input, and brings the session's changes back before every call but the guard and wait", async () => {
    const before: ForwardedCall[] = [];
    const after: number[] = [];
    const f = await startForwarder(options({ beforeCall: (c) => { before.push(c); }, afterCall: (c) => { after.push(c.code); } }));
    try {
      const input = { cwd: `${cloud.root}/wt/ky/f`, tool_name: 'Bash', tool_input: { command: `cat "${cloud.root}/Obsidian/vault/Active/Beta 1.md"` } };
      const r = await call(f.port, ['hook', 'guard'], { stdin: JSON.stringify(input) });
      // JSON inside JSON comes back to the host still whole.
      expect(JSON.parse(JSON.parse(r.out).stdin).cwd).toBe(`${cloud.root}/wt/ky/f`);
      expect(JSON.parse(seen().stdin)).toEqual({ cwd: shadow, tool_name: 'Bash', tool_input: { command: `cat "${path.join(w.vault, 'Active', 'Beta 1.md')}"` } });
      await call(f.port, ['wait']);
      expect(before).toEqual([]);
      await call(f.port, ['hook', 'stop'], { stdin: '{}' });
      await call(f.port, ['exit', '3']);
      expect(before.map((c) => c.argv)).toEqual([['hook', 'stop'], ['exit', '3']]);
      expect(after).toEqual([0, 3]);
    } finally {
      await f.close();
    }
  });

  it("refuses the call when the session's changes can't be brought back, and runs nothing", async () => {
    const f = await startForwarder(options({ beforeCall: () => { throw new Error('the note clashed in ## Hand-over'); } }));
    try {
      const r = await call(f.port, ['submitBuild']);
      expect(r).toMatchObject({ code: 1, out: '' });
      expect(r.err).toMatch(/didn't run: the note clashed in ## Hand-over/);
    } finally {
      await f.close();
    }
  });

  it('a dropped connection leaves the call running here', async () => {
    const f = await startForwarder(options());
    const marker = path.join(w.root, 'finished.txt');
    try {
      const socket = net.connect({ port: f.port, host: '127.0.0.1' });
      await new Promise<void>((r) => socket.on('connect', () => r()));
      socket.write(JSON.stringify({ key: KEY, argv: ['sleep', '700', marker], cwd: `${cloud.root}/wt/ky/f`, stdin: '' }) + '\n');
      await new Promise((r) => setTimeout(r, 200));
      socket.destroy();
      await new Promise((r) => setTimeout(r, 2_500));
      expect(fs.readFileSync(marker, 'utf8')).toBe('done');
    } finally {
      await f.close();
    }
  });

  it("runs as the runner's child process (wst forwardListen), serving the real wst", async () => {
    // A run of no item: nothing to bring back first (sync.test.ts and the scenarios cover an item's).
    fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ item: '', stage: 'dispatcher' }));
    const f = spawnForwarder({ run, host: 'cloud-1', shadow });
    try {
      expect(f.key).toHaveLength(48);
      const r = await call(f.port, ['hosts'], { key: f.key });
      expect(r.code, r.err).toBe(0);
      expect(r.out).toMatch(/^cloud-1 \(wst-cloud-1\): app f; use when-local-full/m);
      expect((await call(f.port, ['hosts'])).code).toBe(1);
    } finally {
      f.stop();
    }
  });

  it("bin/wst, the host's shim, is a short POSIX script with LF line ends that runs the client", () => {
    const text = fs.readFileSync(path.join(toolsDir(), 'bin', 'wst'), 'utf8');
    expect(text).not.toMatch(/\r/);
    expect(text.split('\n')[0]).toBe('#!/bin/sh');
    expect(text).toMatch(/exec node --no-warnings --experimental-strip-types "\$here\/core\/src\/forward\.ts" "\$@"/);
  });
});
