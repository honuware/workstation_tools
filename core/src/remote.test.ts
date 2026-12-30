// remote.ts, run on the stand-in host (testing/cloud-host.ts: a second scratch folder that ssh runs in): the session
// wrapper, npm ci and the build image only when they changed, gates run detached and followed across a dropped
// connection, bundles, the slot's status, ports, and boot hours.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import { getHost, openAtEnd, readHours, remoteNode, ssh } from './hosts.ts';
import { toolsDir } from './paths.ts';
import {
  bundleFiles, callRemote, hoursFromBoots, npmCiIfChanged, npmInstallIfChanged, rebuildImageIfChanged, refreshSpent, remoteBundle, remotePorts, remoteStatus, runRemoteGate, sessionEnv,
} from './remote.ts';
import { makeCloud } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;
beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
});

const TOKEN = 'sk-ant-oat01-not-a-real-token-for-the-tests';
const windows = process.platform === 'win32';

/** Every file under a folder that holds `text`. */
function filesHolding(dir: string, text: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesHolding(full, text));
    else if (fs.readFileSync(full).includes(text)) out.push(full);
  }
  return out;
}

/** A script that writes `file`'s lines to a log each run, as a stand-in npm or docker. */
function recorder(name: string): { script: string; log: string; calls: () => string[] } {
  const log = path.join(w.root, `${name}.log`);
  const script = path.join(w.root, `${name}.mjs`);
  fs.writeFileSync(script, [
    "import fs from 'node:fs';",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');`,
    "if (process.argv[2] === 'ci') { fs.rmSync('node_modules', { recursive: true, force: true }); fs.mkdirSync('node_modules'); }",
  ].join('\n'));
  return { script, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []) };
}

describe('remote.ts session', () => {
  it("gives claude the token in its environment only, the host's folders, the forwarder and the shim first on PATH, and its exit code", () => {
    const claude = path.join(w.root, 'fake-claude.mjs');
    fs.writeFileSync(claude, [
      "import fs from 'node:fs';",
      'const e = process.env;',
      "const prompt = fs.readFileSync(0, 'utf8');",
      'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), prompt, token: e.CLAUDE_CODE_OAUTH_TOKEN ?? null, run: e.WST_RUN, port: e.WST_FORWARD_PORT, key: e.WST_FORWARD_KEY, path: e.PATH, vault: e.WORKSTATION_WORK_VAULT, play: e.PLAYWRIGHT_CLI_SESSION, auto: e.DISABLE_AUTOUPDATER }) + "\\n");',
      'process.exit(7);',
    ].join('\n'));
    process.env.WST_CLAUDE = claude;
    const slot = `${cloud.root}/wt/ky/f`;
    const run = `${cloud.root}/wst-state/runs/2026-12-21/beta-1-build-1`;
    fs.mkdirSync(slot, { recursive: true });
    fs.mkdirSync(run, { recursive: true });
    const header = { token: TOKEN, forwardPort: 40123, forwardKey: 'k'.repeat(48), env: { PLAYWRIGHT_CLI_SESSION: 'beta-1-build-1-abc', WORKSTATION_WORK_VAULT: `${cloud.root}/Obsidian/Agent Work` } };
    try {
      const r = ssh(cloud.host(), remoteNode(cloud.host(), 'core/src/remote.ts', ['session', '--run', run, '--cwd', slot, '--', '-p', '--model', 'claude-opus-5-6']), { input: `${JSON.stringify(header)}\nDo the stage.\nSecond line.\n` });
      expect(r.code, r.stderr).toBe(7);
      const seen = JSON.parse(r.stdout);
      expect(seen.args).toEqual(['-p', '--model', 'claude-opus-5-6']);
      expect(path.resolve(seen.cwd)).toBe(path.resolve(slot));
      expect(seen.prompt).toBe('Do the stage.\nSecond line.\n');
      expect(seen).toMatchObject({ token: TOKEN, run, port: '40123', key: 'k'.repeat(48), vault: `${cloud.root}/Obsidian/Agent Work`, play: 'beta-1-build-1-abc', auto: '1' });
      expect(seen.path.split(path.delimiter)[0]).toBe(`${toolsDir().replace(/\\/g, '/')}/bin`);
      expect(filesHolding(cloud.root, TOKEN)).toEqual([]);
    } finally {
      delete process.env.WST_CLAUDE;
    }
  });

  it("drops this machine's API key and keeps the saved sign-in when no token is sent", () => {
    const env = sessionEnv({}, '/r', { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-api', CLAUDE_CODE_OAUTH_TOKEN: 'old' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(sessionEnv({ token: TOKEN }, '/r', { PATH: '/usr/bin' }).CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
  });

  it('runs npm ci only when package-lock.json changed since the last install, or node_modules went', () => {
    const npm = recorder('npm');
    process.env.WST_NPM = npm.script;
    const ui = `${cloud.root}/wt/ky/f/ui`;
    fs.mkdirSync(ui, { recursive: true });
    fs.writeFileSync(`${ui}/package-lock.json`, '{"v":1}');
    try {
      expect(npmCiIfChanged(ui)).toBe(true);
      expect(npmCiIfChanged(ui)).toBe(false);
      fs.writeFileSync(`${ui}/package-lock.json`, '{"v":2}');
      expect(npmCiIfChanged(ui)).toBe(true);
      fs.rmSync(`${ui}/node_modules`, { recursive: true });
      expect(npmCiIfChanged(ui)).toBe(true);
      expect(npmCiIfChanged(ui)).toBe(false);
      expect(npm.calls()).toHaveLength(3);
      expect(npmCiIfChanged(`${cloud.root}/wt/ky/f`)).toBe(false);
    } finally {
      delete process.env.WST_NPM;
    }
  });

  it('on this machine adds what a slot lacks, keeps its lock file, and installs nothing in a slot without node_modules (12/28)', () => {
    const calls = `${cloud.root}/npm-install.txt`;
    const npm = `${cloud.root}/npm-install.mjs`;
    fs.writeFileSync(npm, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');\nfs.writeFileSync('package-lock.json', 'rewritten');\nprocess.exit(fs.existsSync('fail') ? 1 : 0);\n`);
    process.env.WST_NPM = npm;
    const ui = `${cloud.root}/wt/ky/a/ui`;
    const lock = `${ui}/package-lock.json`;
    fs.mkdirSync(ui, { recursive: true });
    fs.writeFileSync(lock, '{"v":1}');
    const times = (): number => fs.readFileSync(calls, 'utf8').trim().split('\n').length;
    try {
      expect(npmInstallIfChanged(ui)).toBe(false);
      expect(fs.existsSync(calls)).toBe(false);
      fs.mkdirSync(`${ui}/node_modules`);
      expect(npmInstallIfChanged(ui)).toBe(true);
      expect(fs.readFileSync(calls, 'utf8')).toMatch(/^install /);
      expect(fs.readFileSync(lock, 'utf8')).toBe('{"v":1}');
      expect(npmInstallIfChanged(ui)).toBe(false);
      fs.writeFileSync(lock, '{"v":2}');
      fs.writeFileSync(`${ui}/fail`, '');
      expect(npmInstallIfChanged(ui)).toBe(true);
      fs.rmSync(`${ui}/fail`);
      // The one that failed is tried again.
      expect(npmInstallIfChanged(ui)).toBe(true);
      expect(npmInstallIfChanged(ui)).toBe(false);
      expect(times()).toBe(3);
    } finally {
      delete process.env.WST_NPM;
    }
  });

  it("rebuilds the build image only when its Dockerfile isn't the one its wst.dockerfile_sha256 label names", () => {
    // A docker that keeps the label each build gives, and answers image inspect with it.
    const label = path.join(w.root, 'docker-label.txt');
    const log = path.join(w.root, 'docker.log');
    const docker = path.join(w.root, 'docker.mjs');
    fs.writeFileSync(docker, [
      "import fs from 'node:fs';",
      'const args = process.argv.slice(2);',
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');`,
      `if (args[0] === 'image') { if (!fs.existsSync(${JSON.stringify(label)})) process.exit(1); process.stdout.write(fs.readFileSync(${JSON.stringify(label)}, 'utf8') + '\\n'); }`,
      `if (args[0] === 'build') fs.writeFileSync(${JSON.stringify(label)}, args[args.indexOf('--label') + 1].split('=')[1]);`,
    ].join('\n'));
    process.env.WST_DOCKER = docker;
    const slot = `${cloud.root}/wt/ky/f`;
    fs.mkdirSync(`${slot}/server/docker`, { recursive: true });
    fs.writeFileSync(`${slot}/server/docker/Dockerfile`, 'FROM ubuntu:24.04\n');
    try {
      expect(rebuildImageIfChanged('knottyyoga_build:latest=server/docker/Dockerfile', slot)).toBe(true);
      expect(rebuildImageIfChanged('knottyyoga_build:latest=server/docker/Dockerfile', slot)).toBe(false);
      fs.appendFileSync(`${slot}/server/docker/Dockerfile`, 'RUN true\n');
      expect(rebuildImageIfChanged('knottyyoga_build:latest=server/docker/Dockerfile', slot)).toBe(true);
      const builds = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a[0] === 'build');
      expect(builds).toHaveLength(2);
      const hash = createHash('sha256').update(fs.readFileSync(`${slot}/server/docker/Dockerfile`)).digest('hex');
      expect(builds[1]).toEqual(['build', '-q', '-t', 'knottyyoga_build:latest', '--label', `wst.dockerfile_sha256=${hash}`, '-f', `${slot}/server/docker/Dockerfile`, `${slot}/server/docker`]);
    } finally {
      delete process.env.WST_DOCKER;
    }
  });
});
// ---------------------------------------------------------------- gates

const lang = windows ? 'bat' : 'sh';
/** A gate script that prints `n` lines a second apart and exits with `code`. */
function script(n: number, code: number): string {
  const lines: string[] = windows ? ['@echo off'] : [];
  for (let i = 1; i <= n; i++) {
    lines.push(`echo line ${i}`);
    if (i < n) lines.push(windows ? 'ping -n 2 127.0.0.1 >nul' : 'sleep 1');
  }
  lines.push(windows ? `exit /b ${code}` : `exit ${code}`);
  return lines.join('\n');
}

/** Takes the host down after `downMs` and, with `upMs`, brings it back: from another process, as the runs below wait. */
function flap(downMs: number, upMs?: number): void {
  const file = JSON.stringify(`${cloud.root}.down`);
  const code = `const fs = require('fs'); setTimeout(() => fs.writeFileSync(${file}, 'down'), ${downMs});${upMs ? ` setTimeout(() => fs.rmSync(${file}, { force: true }), ${upMs});` : ''}`;
  spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function waitFor(file: string, ms = 60_000): void {
  const until = Date.now() + ms;
  while (!fs.existsSync(file)) {
    if (Date.now() > until) throw new Error(`${file} never appeared`);
    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 200)']);
  }
}

describe('gates on the host', () => {
  // As the kernel sends it before anything runs there (sync.ts pushOwner).
  beforeEach(() => fs.copyFileSync(path.join(w.state, 'owner.config'), path.join(cloud.root, 'wst-state', 'owner.config')));

  it('run through the host queue and come back here: the log, the exit code and where the log is there', () => {
    const log = path.join(w.state, 'queue', 'logs', 'toy.log');
    const r = runRemoteGate(cloud.host(), { job: 'toy-linux', script: script(2, 3), lang, stream: 'k', priority: 2, asked: '2026-12-26T22:47:18.000Z', minutes: 5, log });
    expect(r).toMatchObject({ exitCode: 3, hostLost: false });
    expect(r.remoteLog.startsWith(`${cloud.root}/wst-state/remote-gates/`)).toBe(true);
    expect(fs.readFileSync(log, 'utf8')).toMatch(/line 1\r?\nline 2/);
    expect(fs.readFileSync(log)).toEqual(fs.readFileSync(r.remoteLog));
    // The host's queue is told when the call began, so its later gates keep its place there too.
    expect(JSON.parse(fs.readFileSync(path.join(path.dirname(r.remoteLog), 'job.json'), 'utf8'))).toMatchObject({ priority: 2, asked: '2026-12-26T22:47:18.000Z' });
  });

  it('run detached, so the call that starts one returns at once, and follow resumes from any byte', () => {
    const started = callRemote(cloud.host(), 'gate', ['slow', '--lang', lang, '--minutes', '5'], { input: script(3, 0) });
    expect(started.code, started.stderr).toBe(0);
    const { id, log } = JSON.parse(started.stdout);
    const dir = path.dirname(log);
    expect(fs.existsSync(`${dir}/exit.json`)).toBe(false);
    waitFor(`${dir}/exit.json`);
    const all = fs.readFileSync(log);
    const rest = callRemote(cloud.host(), 'follow', [id, '--from', '6']);
    expect(rest.stdout).toBe(all.subarray(6).toString('utf8'));
    expect(rest.stderr).toMatch(/wst-remote-exit 0/);
  });

  it('a dropped connection is followed again from what is here, with nothing lost or twice', () => {
    flap(1_200, 2_600);
    const log = path.join(w.state, 'queue', 'logs', 'flap.log');
    const r = runRemoteGate(cloud.host(), { job: 'flap', script: script(5, 0), lang, minutes: 5, log, retryMs: 200, lostAfterMs: 60_000 });
    expect(r).toMatchObject({ exitCode: 0, hostLost: false });
    expect(fs.readFileSync(log)).toEqual(fs.readFileSync(r.remoteLog));
  });

  it('a host that stays away is lost, not failed', () => {
    flap(1_000);
    const log = path.join(w.state, 'queue', 'logs', 'lost.log');
    const r = runRemoteGate(cloud.host(), { job: 'lost', script: script(4, 0), lang, minutes: 5, log, retryMs: 200, lostAfterMs: 1_000 });
    expect(r.hostLost).toBe(true);
    cloud.up();
    waitFor(`${path.dirname(r.remoteLog)}/exit.json`);
  });

  it('one shut down during a gate is lost, not failed, though it answers again (12/22, cloud-5)', () => {
    const gates = JSON.stringify(`${cloud.root}/wst-state/remote-gates`);
    const kill = `const fs = require('fs'); const t = setInterval(() => { for (const d of fs.existsSync(${gates}) ? fs.readdirSync(${gates}) : []) {
      const f = ${gates} + '/' + d; if (!d.includes('-shut-') || !fs.existsSync(f + '/worker.json') || !fs.readFileSync(f + '/gate.log', 'utf8').includes('line 1')) continue;
      process.kill(JSON.parse(fs.readFileSync(f + '/worker.json', 'utf8')).pid, 'SIGKILL'); clearInterval(t); } }, 50); setTimeout(() => process.exit(), 30000);`;
    spawn(process.execPath, ['-e', kill], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    const log = path.join(w.state, 'queue', 'logs', 'shut.log');
    const r = runRemoteGate(cloud.host(), { job: 'shut', script: script(8, 0), lang, minutes: 5, log, retryMs: 200, lostAfterMs: 60_000 });
    expect(r.hostLost).toBe(true);
    expect(fs.readFileSync(log, 'utf8')).toMatch(/ended without an exit code/);
  });

  it("whose log can't be followed is given up and says so, not followed for ever", () => {
    fs.writeFileSync(`${cloud.root}.broken`, 'follow');
    const log = path.join(w.state, 'queue', 'logs', 'broken.log');
    const r = runRemoteGate(cloud.host(), { job: 'broken', script: script(1, 0), lang, minutes: 5, log, retryMs: 50 });
    expect(r).toMatchObject({ exitCode: 1, hostLost: true });
    expect(fs.readFileSync(log, 'utf8')).toContain(`It's there: ${r.remoteLog}`);
    waitFor(`${path.dirname(r.remoteLog)}/exit.json`);
  });

  it("the file a child's output goes to is opened at its end, and not for appending (Git's ssh writes nothing to that)", () => {
    const log = path.join(w.root, 'out.log');
    for (const line of ['one', 'two', 'three']) {
      const fd = openAtEnd(log);
      spawnSync(process.execPath, ['-e', `process.stdout.write('${line}\\n')`], { stdio: ['ignore', fd, 'ignore'] });
      fs.closeSync(fd);
    }
    expect(fs.readFileSync(log, 'utf8')).toBe('one\ntwo\nthree\n');
    for (const f of ['remote.ts', 'sessions.ts']) {
      const code = fs.readFileSync(path.join(toolsDir(), 'core', 'src', f), 'utf8');
      expect(code, f).toContain('openAtEnd(');
    }
    expect(fs.readFileSync(path.join(toolsDir(), 'core', 'src', 'remote.ts'), 'utf8')).not.toMatch(/openSync\([^)]*, 'a'\)/);
  });
});

// ---------------------------------------------------------------- files, git, ports, hours

describe('bundles, status, ports and hours', () => {
  it('sends only what this machine lacks, or has smaller or older, never what it skips, with the slot\'s HEAD', () => {
    const run = `${cloud.root}/wst-state/runs/2026-12-21/beta-1-build-1`;
    const media = `${cloud.root}/Obsidian/Agent Work/media/Beta 1`;
    fs.mkdirSync(`${media}/run-1`, { recursive: true });
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(`${run}/findings.md`, 'Nothing found.\n');
    fs.writeFileSync(`${run}/wst.jsonl`, '{}\n');
    fs.writeFileSync(`${media}/run-1/shot 1.png`, 'png');
    fs.writeFileSync(`${media}/run-1/walkthrough.mp4`, 'video');
    const stat = (p: string): { size: number; mtimeMs: number } => ({ size: fs.statSync(p).size, mtimeMs: fs.statSync(p).mtimeMs });
    const req = { roots: [run, media], have: { [`${run}/findings.md`]: stat(`${run}/findings.md`), [`${run}/wst.jsonl`]: { size: 100, mtimeMs: Date.now() + 60_000 } }, skip: ['\\.mp4$'] };
    expect(bundleFiles(req).map((f) => f.path)).toEqual([`${media}/run-1/shot 1.png`]);
    // Rewritten there later, even smaller: it comes back.
    const later = new Date(Date.now() + 10_000);
    fs.writeFileSync(`${run}/findings.md`, 'x');
    fs.utimesSync(`${run}/findings.md`, later, later);
    expect(bundleFiles(req).map((f) => f.path).sort()).toEqual([`${media}/run-1/shot 1.png`, `${run}/findings.md`].sort());

    const slot = `${cloud.root}/wt/ky/f`;
    w.git(w.root, 'clone', '--quiet', w.repo, slot);
    const b = remoteBundle(cloud.host(), { ...req, slot });
    expect(b.files.map((f) => f.path).sort()).toEqual([`${media}/run-1/shot 1.png`, `${run}/findings.md`].sort());
    expect(b.slot?.head).toBe(w.git(w.repo, 'rev-parse', 'HEAD'));
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-unbundle-'));
    fs.writeFileSync(path.join(dest, 'b.tar'), b.tar);
    expect(spawnSync('tar', ['-x', '-f', 'b.tar'], { cwd: dest }).status).toBe(0);
    expect(fs.readFileSync(path.join(dest, 'Obsidian', 'Agent Work', 'media', 'Beta 1', 'run-1', 'shot 1.png'), 'utf8')).toBe('png');
    expect(remoteBundle(cloud.host(), { roots: [run], have: { [`${run}/findings.md`]: stat(`${run}/findings.md`), [`${run}/wst.jsonl`]: stat(`${run}/wst.jsonl`) } })).toMatchObject({ files: [], tar: Buffer.alloc(0) });
  });

  it("reads the cloud slot's HEAD, branch and uncommitted changes", () => {
    const slot = `${cloud.root}/wt/ky/f`;
    w.git(w.root, 'clone', '--quiet', w.repo, slot);
    fs.writeFileSync(`${slot}/greeting.txt`, 'changed\n');
    expect(remoteStatus(cloud.host(), slot)).toEqual({ head: w.git(w.repo, 'rev-parse', 'HEAD'), branch: 'master', dirty: [' M greeting.txt'] });
  });

  it("says which of the slot's ports listen on the host", async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const open = (server.address() as net.AddressInfo).port;
    const closed = await new Promise<number>((r) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => r(p));
      });
    });
    try {
      expect(remotePorts(cloud.host(), [open, closed])).toEqual([open]);
    } finally {
      server.close();
    }
  });

  it("counts every boot's hours and the first boot, keeps them in the kernel's state, and writes the spend into the host note", () => {
    const t = (iso: string): number => new Date(iso).getTime() * 1000;
    const boots = [
      { index: -1, boot_id: 'a', first_entry: t('2026-12-20T22:00:00Z'), last_entry: t('2026-12-21T02:00:00Z') },
      { index: 0, boot_id: 'b', first_entry: t('2026-12-22T10:00:00Z'), last_entry: t('2026-12-22T11:30:00Z') },
    ];
    expect(hoursFromBoots(JSON.stringify(boots), '2026-12-21T00:00:00Z')).toEqual({ hours: 3.5, boots: 2, first: '2026-12-20T22:00:00.000Z' });
    expect(hoursFromBoots(JSON.stringify(boots))).toEqual({ hours: 5.5, boots: 2, first: '2026-12-20T22:00:00.000Z' });
    expect(hoursFromBoots('[]')).toEqual({ hours: 0, boots: 0, first: '' });
    const journal = path.join(w.root, 'fake-journalctl.mjs');
    fs.writeFileSync(journal, `process.stdout.write(${JSON.stringify(JSON.stringify(boots))});`);
    process.env.WST_JOURNALCTL = journal;
    try {
      // 5.5 hours at 0.40 USD is 2.20, and the disk (12 USD a month) from the first boot's day to today.
      const spent = refreshSpent(getHost('cloud-1'));
      expect(readHours()['cloud-1']).toMatchObject({ hours: 5.5, since: '2026-12-20T22:00:00.000Z' });
      expect(spent).toBeGreaterThan(2.2);
      expect(fs.readFileSync(cloud.note, 'utf8')).toMatch(new RegExp(`^spent_usd: ${spent}$`, 'm'));
    } finally {
      delete process.env.WST_JOURNALCTL;
    }
  });
});
