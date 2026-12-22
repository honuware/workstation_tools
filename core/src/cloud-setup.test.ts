// cloud/setup.sh, the cloud host's set-up, run for real in bash against a scratch home and /etc, with
// stand-ins on PATH for apt-get, docker, curl, npm and the rest (each logs what it was asked). git,
// sha256sum, stat and touch are the real ones. Linux only, like the hosts it runs on: the gate's
// Linux container runs these; on Windows they're skipped.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const SETUP = path.join(import.meta.dirname, '..', '..', 'cloud', 'setup.sh');
const onLinux = process.platform === 'linux';

const STUBS: Record<string, string> = {
  'apt-get': 'exit 0',
  usermod: 'exit 0',
  systemctl: 'exit 0',
  dpkg: '[ "$1" = --print-architecture ] && echo amd64',
  // curl -o FILE writes a pretend key; piped (NodeSource) isn't reached, as node says v22.
  curl: 'while [ $# -gt 0 ]; do [ "$1" = -o ] && { echo key > "$2"; }; shift; done',
  node: '[ "$1" = --version ] && echo v22.11.0',
  npm: '[ "$1" = ci ] && mkdir -p node_modules; exit 0',
  npx: 'exit 0',
  pgrep: 'case "$*" in *claude*) [ "${FAKE_CLAUDE:-}" = 1 ];; *sshd*) [ "${FAKE_SSHD:-}" = 1 ];; *) exit 1;; esac',
  // Docker's state is files in FAKE_DOCKER: net-<name>, container-<name>, label (the build image's), ps (running names).
  docker: [
    'd="$FAKE_DOCKER"',
    'case "$1 $2" in',
    '  "network inspect") [ -f "$d/net-$3" ] ;;',
    '  "network create") touch "$d/net-${@: -1}" ;;',
    '  "container inspect") [ -f "$d/container-$3" ] ;;',
    '  "image inspect") [ -f "$d/label" ] && cat "$d/label" || exit 1 ;;',
    '  "ps --format") cat "$d/ps" 2> /dev/null; exit 0 ;;',
    '  *)',
    '    if [ "$1" = run ] && [ "$2" = -d ]; then touch "$d/container-$4"; fi',
    '    if [ "$1" = build ]; then for a in "$@"; do case "$a" in wst.dockerfile_sha256=*) echo "${a#*=}" > "$d/label";; esac; done; fi',
    '    exit 0 ;;',
    'esac',
  ].join('\n'),
};

interface Box { root: string; home: string; etc: string; lib: string; log: string; docker: string; env: NodeJS.ProcessEnv }
let box: Box;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: box.env });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repo with the given files, committed on master. */
function repoWith(dir: string, files: Record<string, string>): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'master');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  return dir;
}

beforeEach(() => {
  if (!onLinux) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-setup-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const etc = path.join(root, 'etc');
  const docker = path.join(root, 'docker');
  for (const d of [bin, home, etc, docker]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(etc, 'os-release'), 'VERSION_CODENAME=noble\nUBUNTU_CODENAME=noble\n');
  const log = path.join(root, 'calls.log');
  for (const [name, body] of Object.entries(STUBS)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> "$STUB_LOG"\n${body}\n`, { mode: 0o755 });
  }
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, STUB_LOG: log, FAKE_DOCKER: docker,
    WST_SETUP_ETC: etc, WST_SETUP_LIB: path.join(root, 'lib'), WST_SETUP_SUDO: '', WST_IDLE_STATE: path.join(root, 'last-busy'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  box = { root, home, etc, lib: path.join(root, 'lib'), log, docker, env };
  box.env.WST_TOOLS_REMOTE = repoWith(path.join(root, 'tools-origin'), { 'core/package-lock.json': '{"lockfileVersion":3}\n', 'queue/linux/app_gate.sh': 'exit 0\n' });
});

function setup(...args: string[]): { code: number; out: string; calls: string[] } {
  fs.rmSync(box.log, { force: true });
  const r = spawnSync('bash', [SETUP, ...args], { encoding: 'utf8', env: box.env });
  const calls = fs.existsSync(box.log) ? fs.readFileSync(box.log, 'utf8').trim().split('\n') : [];
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}`, calls };
}

const INSTALL = ['install', '--slot', 'wt/ky/f', '--repo', 'repos/server_components', '--git-name', 'Kernel Test', '--git-email', 'kernel-test@example.com', '--idle-minutes', '30'];

describe('cloud/setup.sh as a file', () => {
  it('has LF line ends only, a bash shebang, and parses', () => {
    const text = fs.readFileSync(SETUP, 'utf8');
    expect(text.includes('\r')).toBe(false);
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    if (onLinux) expect(spawnSync('bash', ['-n', SETUP]).status).toBe(0);
  });
});

describe.skipIf(!onLinux)('setup.sh install', () => {
  it('sets the host up: Docker from its own repo, the network, Postgres 13.1, the clones, the tools and the idle timer', () => {
    const r = setup(...INSTALL);
    expect(r.code, r.out).toBe(0);
    expect(fs.readFileSync(path.join(box.etc, 'apt', 'sources.list.d', 'docker.list'), 'utf8')).toBe('deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable\n');
    expect(r.calls).toContain('apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg git ffmpeg tar jq');
    expect(r.calls).toContain('apt-get install -y -qq --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin');
    expect(r.calls.some((c) => /^usermod -aG docker \S+$/.test(c))).toBe(true);
    expect(r.calls).toContain('npm install -g --no-audit --no-fund @anthropic-ai/claude-code');
    expect(r.calls).toContain('docker network create --driver bridge knotty-net');
    expect(r.calls).toContain('docker run -d --name knotty-postgres-docker --network knotty-net --network-alias postgresql -p 127.0.0.1:5432:5432 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker -v knotty-postgres-data:/var/lib/postgresql/data --restart unless-stopped postgres:13.1');

    for (const clone of ['wt/ky/f', 'repos/server_components', 'workstation_tools']) {
      expect(git(path.join(box.home, clone), 'config', 'receive.denyCurrentBranch'), clone).toBe('updateInstead');
    }
    expect(fs.existsSync(path.join(box.home, 'workstation_tools', 'core', 'package-lock.json'))).toBe(true);
    expect(r.calls).toContain('npm ci --no-audit --no-fund');
    expect(git(box.home, 'config', '--global', 'user.name')).toBe('Kernel Test');
    expect(git(box.home, 'config', '--global', 'user.email')).toBe('kernel-test@example.com');

    const service = fs.readFileSync(path.join(box.etc, 'systemd', 'system', 'wst-idle.service'), 'utf8');
    expect(service).toContain(`ExecStart=/bin/bash ${box.lib}/setup.sh idle-check 30`);
    const timer = fs.readFileSync(path.join(box.etc, 'systemd', 'system', 'wst-idle.timer'), 'utf8');
    expect(timer).toContain('OnBootSec=5min\nOnUnitActiveSec=5min');
    expect(fs.readFileSync(path.join(box.lib, 'setup.sh'), 'utf8')).toBe(fs.readFileSync(SETUP, 'utf8'));
    expect(r.calls).toContain('systemctl enable --now wst-idle.timer');
  });

  it('run again, makes nothing twice', () => {
    expect(setup(...INSTALL).code).toBe(0);
    const again = setup(...INSTALL);
    expect(again.code, again.out).toBe(0);
    expect(again.calls.filter((c) => /^docker (network create|run)|^curl .*docker|^npm ci/.test(c))).toEqual([]);
    expect(again.calls).toContain('docker start knotty-postgres-docker');
    expect(again.out).not.toMatch(/made the clone|== workstation_tools/);
  });

  it('makes clones a push from this machine checks out in place', () => {
    expect(setup(...INSTALL).code).toBe(0);
    const here = repoWith(path.join(box.root, 'here'), { 'greeting.txt': 'hello\n' });
    const clone = path.join(box.home, 'wt', 'ky', 'f');
    git(here, 'push', '-q', clone, 'master:master');
    expect(fs.readFileSync(path.join(clone, 'greeting.txt'), 'utf8')).toBe('hello\n');
    fs.writeFileSync(path.join(here, 'greeting.txt'), 'hi\n');
    git(here, 'commit', '-q', '-am', 'again');
    git(here, 'push', '-q', clone, 'master:master');
    expect(fs.readFileSync(path.join(clone, 'greeting.txt'), 'utf8')).toBe('hi\n');
  });

  it('needs a slot', () => {
    expect(setup('install').code).toBe(2);
    expect(setup('sparkle').code).toBe(2);
  });
});

describe.skipIf(!onLinux)('setup.sh warm', () => {
  function pushed(): string {
    expect(setup(...INSTALL).code).toBe(0);
    const here = repoWith(path.join(box.root, 'knottyyoga'), { 'server/docker/Dockerfile': 'FROM ubuntu:24.04\n', 'ui/package-lock.json': '{"lockfileVersion":3}\n' });
    const clone = path.join(box.home, 'wt', 'ky', 'f');
    git(here, 'push', '-q', clone, 'master:master');
    return clone;
  }

  it("builds the image, runs a first Linux build in the slot's volume, and fills the UI's packages and browsers", () => {
    const clone = pushed();
    const r = setup('warm', '--slot', 'wt/ky/f');
    expect(r.code, r.out).toBe(0);
    const hash = spawnSync('sha256sum', [path.join(clone, 'server', 'docker', 'Dockerfile')], { encoding: 'utf8' }).stdout.split(' ')[0];
    expect(r.calls).toContain(`docker build -q -t knottyyoga_build:latest --label wst.dockerfile_sha256=${hash} -f ${clone}/server/docker/Dockerfile ${clone}/server/docker`);
    const build = r.calls.find((c) => c.startsWith('docker run --rm --name wst-warm-f '))!;
    expect(build).toContain(`-v ${clone}/server:/src -v honuware-conan2:/root/.conan2 -v knottyyoga-linux-build-pinned-f:/build`);
    expect(build).toContain('knottyyoga_build:latest bash /tools/app_gate.sh --gtest_filter=ClockEdgeTest.*');
    expect(r.calls).toContain('npm ci --no-audit --no-fund');
    expect(fs.readFileSync(path.join(clone, 'ui', 'node_modules', '.wst-lock-sha256'), 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(r.calls).toContain('npx --no-install playwright install --with-deps chromium firefox webkit');
    expect(r.calls.some((c) => c.startsWith('docker run --rm -v') && c.includes('workstation-tools-npm-cache:/root/.npm node:22-bookworm bash /tools/angular_gate.sh'))).toBe(true);
  });

  it('run again, builds the image and installs the packages only when their files changed', () => {
    pushed();
    expect(setup('warm', '--slot', 'wt/ky/f').code).toBe(0);
    const again = setup('warm', '--slot', 'wt/ky/f');
    expect(again.code, again.out).toBe(0);
    expect(again.calls.filter((c) => c.startsWith('docker build') || c.startsWith('npm ci'))).toEqual([]);
    expect(again.calls.some((c) => c.startsWith('docker run --rm --name wst-warm-f'))).toBe(true);
  });

  it('refuses a slot with no clone yet', () => {
    const r = setup('warm', '--slot', 'wt/ky/g');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no clone at .*wt\/ky\/g; run install first/);
  });
});

describe.skipIf(!onLinux)('setup.sh idle-check', () => {
  const state = (): string => box.env.WST_IDLE_STATE!;
  const aged = (minutes: number): void => {
    fs.writeFileSync(state(), '');
    const at = new Date(Date.now() - minutes * 60_000);
    fs.utimesSync(state(), at, at);
  };
  const poweredOff = (r: { calls: string[] }): boolean => r.calls.includes('systemctl poweroff');

  it('starts counting at the first check after a boot', () => {
    const r = setup('idle-check', '30');
    expect(poweredOff(r)).toBe(false);
    expect(fs.existsSync(state())).toBe(true);
  });

  it('powers off after the idle minutes, not counting Postgres, Mailpit or the slot server', () => {
    fs.writeFileSync(path.join(box.docker, 'ps'), 'knotty-postgres-docker\nmailpit-f\nwst-server-f\nwst-scheduler-f\n');
    aged(40);
    expect(poweredOff(setup('idle-check', '30'))).toBe(true);
    aged(20);
    expect(poweredOff(setup('idle-check', '30'))).toBe(false);
    expect(poweredOff(setup('idle-check', '10'))).toBe(true);
  });

  it('runs with no HOME, as systemd starts it, and still powers off', () => {
    delete box.env.HOME;
    aged(40);
    const r = setup('idle-check', '30');
    expect(r.out).not.toContain('unbound variable');
    expect(r.code).toBe(0);
    expect(poweredOff(r)).toBe(true);
  });

  it('stays up while claude runs, an ssh login is open, or a gate container runs, and counts again from then', () => {
    for (const busy of [{ FAKE_CLAUDE: '1' }, { FAKE_SSHD: '1' }]) {
      aged(40);
      Object.assign(box.env, busy);
      expect(poweredOff(setup('idle-check', '30'))).toBe(false);
      expect(Date.now() - fs.statSync(state()).mtimeMs).toBeLessThan(60_000);
      delete box.env.FAKE_CLAUDE;
      delete box.env.FAKE_SSHD;
    }
    fs.writeFileSync(path.join(box.docker, 'ps'), 'knotty-postgres-docker\nwst-gate-ky-linux-f\n');
    aged(40);
    expect(poweredOff(setup('idle-check', '30'))).toBe(false);
  });
});
