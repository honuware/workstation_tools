// The build queue and `wst gate` (8.3): the order jobs run in, the gates read from a repo note, two
// gates started at once running one after the other (Done when C3), and `wst replay` (C5).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { fillScript, gateForCloud, loadGates, mountReadBeside, resolveGates, streamSettings } from './gatedefs.ts';
import { gateCoverage, gateLines, gatesPassedOn, groupGates, readBeside, readGateRows, sameCode } from './gates.ts';
import type { GateRow } from './gates.ts';
import { runCheck } from './checks.ts';
import { getFinding, getRepo, prop } from './items.ts';
import { recordFinding } from './tasks.ts';
import { parseArgs } from './kernel.ts';
import { stoppedLine, effectivePriority, enterQueue, exitQueue, quietFor, gatesForFilter, isDockerJob, isTwin, jobMinutes, mayJoin, normalizeGateArgs, queueOrder, refuseOtherWindowsGates, removeLeftContainer, replaysGive, runningJobs } from './queue.ts';
import { busyReasons, ciJobs, dockerContainers, freeDockerCache, heavyWork, inContainer, namedContainers, PROCESS_LIST, parseProcesses, processes, runnerHasJob, spareGB, usedGB, workRules } from './machine.ts';
import { ownerAlive, selfStarted, setProperties, withLock } from './vault.ts';
import type { Ticket } from './queue.ts';
import { makeWorld, writeItemNote, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');

/**
 * The environment for running a shell script with a bash that works. On Windows `bash` on the PATH can be WSL's stub
 * (System32\bash.exe), which prints nothing and exits 1 where no distribution is installed (the nightly run, 12/20), and a
 * script that calls `bash` itself gets it too: Git's own bash sits beside the git that is running these tests, so its folder goes first.
 */
function envWithGitBash(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (process.platform !== 'win32') return env;
  const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  const folder = execPath ? path.resolve(execPath, '..', '..', '..', 'usr', 'bin') : '';
  if (!folder || !fs.existsSync(path.join(folder, 'bash.exe'))) return env;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path';
  env[key] = `${folder}${path.delimiter}${env[key] ?? ''}`;
  return env;
}
const WIN = process.platform === 'win32';

function wst(argv: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { env: process.env, cwd, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

const PASSED = ['echo [  PASSED  ] 3 tests.', 'echo [==========] 3 tests from 1 test suite ran. (1 ms total)'];

/** The scratch repo note's gates: a quick one, a slow one that writes when it starts and ends, a replay, and night checks. */
function addGates(w: World): void {
  const order = path.join(w.root, 'order.txt');
  const lang = WIN ? 'bat' : 'sh';
  const slow = WIN
    ? [`echo start>>"${order}"`, 'ping -n 3 127.0.0.1 >nul', `echo end>>"${order}"`, ...PASSED]
    : [`echo start >> "${order}"`, 'sleep 2', `echo end >> "${order}"`, ...PASSED.map((l) => l.replace(/^echo (.*)$/, "echo '$1'"))];
  const quick = WIN ? PASSED : PASSED.map((l) => l.replace(/^echo (.*)$/, "echo '$1'"));
  const replay = WIN
    ? ['node "{replay_script}"', 'if errorlevel 1 (echo REPLAY reproduced) else (echo REPLAY not reproduced)']
    : ['if node "{replay_script}"; then echo "REPLAY not reproduced"; else echo "REPLAY reproduced"; fi'];
  // Hangs in a program it started, which writes for as long as it runs. It ends by itself after a minute, so a
  // test that fails to stop it leaves nothing behind.
  const beat = path.join(w.root, 'beat.mjs');
  fs.writeFileSync(beat, `import fs from 'node:fs';\nsetInterval(() => fs.appendFileSync(${JSON.stringify(path.join(w.root, 'beats.txt'))}, '.'), 100);\nsetTimeout(() => process.exit(), 60_000);\n`);
  const hang = [`echo start>>"${order}"`, `"${process.execPath}" "${beat}"`, `echo end>>"${order}"`, ...(WIN ? PASSED : slow.slice(3))];
  const block = (name: string, lines: string[]): string[] => [`#### ${name}`, '', '```' + lang, ...lines, '```', ''];
  const note = path.join(w.vault, 'Repos', 'app.md');
  fs.appendFileSync(note, [
    '',
    '### The gates',
    '',
    '| Gate | Result label | Notes |',
    '|---|---|---|',
    '| `app-win` | `app Windows` | |',
    '| `app-linux` | `app Linux` | |',
    '| `app-slow` | `app slow` | |',
    '| `app-slow-too` | `app slow too` | |',
    '| `app-hang` | `app hang` | |',
    '| `ky-replay` | `app replay` | |',
    '',
    '| Group | Gates, in order |',
    '|---|---|',
    "| `app-quick` | `app-win`, `app-linux`: an item's gates (this note's `gates`) |",
    '',
    '### Night checks',
    '',
    '| Gate | Night report check | Kind | Script | How often | Notes |',
    '|---|---|---|---|---|---|',
    '| `app-crawl` | monkey crawl | `night` | | nightly | Result label `night: crawl` |',
    '| `app-fuzz` | api fuzz | `night` | | weekly | Result label `night: fuzz` |',
    '| `app-mutation` | mutation | `night` | | after each merge | Result label `night: mutation` |',
    '',
    ...block('app-win', quick),
    ...block('app-linux', [...quick, 'echo {repo_folder}']),
    ...block('app-slow', slow),
    ...block('app-slow-too', slow),
    ...block('app-hang', hang),
    ...block('ky-replay', replay),
    ...block('app-crawl', ['echo NIGHT passed: 0 findings']),
    ...block('app-fuzz', ['echo NIGHT passed: 0 findings']),
    ...block('app-mutation', ['echo NIGHT passed: 0 findings']),
  ].join('\n'));
}

const ticket = (file: string, priority: number, since: string): Ticket => ({ job: file, stream: 'master', priority, pid: 1, since, file });

describe("a stage's gates", () => {
  it("are its item's own: no other Windows gate, which runs once a night (OQ-40; the pilot, 12/15)", () => {
    const w = makeWorld();
    addGates(w);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build' });
    const c = loadGates();
    c.gates.set('other-win', { ...c.gates.get('app-win')!, name: 'other-win' });
    const own = getRepo('app').gates;
    expect(() => refuseOtherWindowsGates(c, ['app-linux', 'other-win'], 'Beta 1')).toThrow(/other-win: an item doesn't run Windows gates/);
    expect(() => refuseOtherWindowsGates(c, ['app-linux', ...(own ? resolveGates(c, [own]) : [])], 'Beta 1')).not.toThrow();
    // Mason's own run, and the nightly one, are in no item.
    expect(() => refuseOtherWindowsGates(c, ['other-win'], '')).not.toThrow();
  });
});

describe('the order jobs run in', () => {
  it('is priority, moving up a level for every 2 hours waited, then arrival', () => {
    const at = new Date('2026-12-11T12:00:00');
    expect(effectivePriority(5, '2026-12-11T11:00:00', at)).toBe(5);
    expect(effectivePriority(5, '2026-12-11T07:30:00', at)).toBe(3);
    expect(effectivePriority(2, '2026-12-10T12:00:00', at)).toBe(1);
    const order = queueOrder([
      ticket('late-urgent', 1, '2026-12-11T11:59:00'),
      ticket('old-low', 4, '2026-12-11T05:00:00'),
      ticket('normal', 3, '2026-12-11T11:00:00'),
      ticket('also-urgent-earlier', 1, '2026-12-11T11:00:00'),
    ], at);
    // old-low has waited 7 hours: 4 Low has risen to 1 Urgent, and it came first.
    expect(order.map((t) => t.file)).toEqual(['old-low', 'also-urgent-earlier', 'late-urgent', 'normal']);
  });

  it("counts a call's later gates from when the call began, but never past a higher priority, and they rise by their own wait", () => {
    const at = new Date('2026-12-26T16:05:00');
    const later = { ...ticket('call-later-gate', 2, '2026-12-26T16:02:00'), asked: '2026-12-26T12:47:00' };
    const order = queueOrder([ticket('came-meanwhile', 2, '2026-12-26T15:36:00'), later, ticket('urgent', 1, '2026-12-26T16:04:00')], at);
    expect(order.map((t) => t.file)).toEqual(['urgent', 'call-later-gate', 'came-meanwhile']);
  });

  it("takes gate.ps1's parameters as wst flags", () => {
    expect(normalizeGateArgs(['ky-item', '-Stream', 'x', '-Priority', '2', '-NoWait', '-MinFreeGB', '6'])).toEqual(['ky-item', '--stream', 'x', '--priority', '2', '--no-wait=true', '--min-free-gb', '6']);
    // PowerShell's own ways: any case, the colon form, and a switch before the gates.
    expect(normalizeGateArgs(['-stream', 'x', '-priority:2', '-nowait', 'ky'])).toEqual(['--stream', 'x', '--priority=2', '--no-wait=true', 'ky']);
    const args = parseArgs(normalizeGateArgs(['-NoWait', 'ky', '-Status']));
    expect(args._).toEqual(['ky']);
    expect(args['no-wait']).toBe('true');
    expect(args.status).toBe('true');
    // A gate name that starts with a dash isn't a parameter we know: left alone.
    expect(normalizeGateArgs(['-Whatever'])).toEqual(['-Whatever']);
  });

  it('a reused process id is not the ticket\'s owner', () => {
    // This process, as itself, is alive; as a process that started an hour earlier, it isn't.
    expect(ownerAlive(process.pid, selfStarted())).toBe(true);
    const parent = process.ppid;
    expect(ownerAlive(parent)).toBe(true);
    expect(ownerAlive(parent, Date.now() - 3_600_000 * 24 * 365)).toBe(false);
    expect(ownerAlive(999_999_999)).toBe(false);
  });
});

describe('taking the queue', () => {
  it("waits first in line for a quiet machine, so a higher-priority job that comes meanwhile goes first (12/19: a Someday crawl held five High gates)", () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-queue-'));
    const before = process.env.WORKSTATION_TOOLS_STATE;
    process.env.WORKSTATION_TOOLS_STATE = state;
    writeOwner(state, { work_vault: state, repos: state, worktrees: state });
    try {
      const waiting = path.join(state, 'queue', 'waiting');
      let asked = 0;
      // The machine is busy while the crawl is first in line; a High gate arrives meanwhile.
      const ready = (): boolean => {
        asked++;
        if (asked === 1) fs.writeFileSync(path.join(waiting, '29991231235959999-1.json'), JSON.stringify({ job: 'ky-linux', stream: 'e', priority: 2, pid: process.pid, started: selfStarted(), since: new Date().toISOString() }));
        return false;
      };
      expect(() => enterQueue('night-monkey-crawl', { priority: 5, maxWaitMinutes: 0.03, ready })).toThrow(/Gave up waiting/);
      expect(asked).toBe(1);
      expect(fs.existsSync(path.join(state, 'queue', 'running.json'))).toBe(false);
      // Once quiet, first in line takes it.
      fs.rmSync(waiting, { recursive: true, force: true });
      const h = enterQueue('night-monkey-crawl', { priority: 5, ready: () => true });
      expect(JSON.parse(fs.readFileSync(h.running, 'utf8')).job).toBe('night-monkey-crawl');
      exitQueue(h);
    } finally {
      if (before === undefined) delete process.env.WORKSTATION_TOOLS_STATE;
      else process.env.WORKSTATION_TOOLS_STATE = before;
    }
  });

  it("a job goes by the rules it started with, though a merge changes them while it waits (12/30: a gate held the queue, waiting for the database to end)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-rules-'));
    const rules = (gb: string): void => fs.writeFileSync(path.join(dir, 'Workflow.md'), `## Build queue\n\n- at least **${gb} GB** free, after **1 hours**\n`);
    const was = { dir: process.env.WST_WORKFLOW_DIR, quiet: process.env.WST_QUEUE_QUIET, state: process.env.WORKSTATION_TOOLS_STATE };
    writeOwner(dir, { work_vault: dir, repos: dir, worktrees: dir });
    Object.assign(process.env, { WST_WORKFLOW_DIR: dir, WST_QUEUE_QUIET: '0', WORKSTATION_TOOLS_STATE: dir });
    try {
      rules('100000');
      const quiet = quietFor({ noWait: true });
      expect(() => quiet.ready()).toThrow(/needs 100000/);
      rules('0');
      expect(() => quiet.wait()).toThrow(/needs 100000/);
    } finally {
      for (const [k, v] of [['WST_WORKFLOW_DIR', was.dir], ['WST_QUEUE_QUIET', was.quiet], ['WORKSTATION_TOOLS_STATE', was.state]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("a wst dev part (holdQueue) waits for a quiet machine in line too (12/19: a dev build held three High gates behind CI)", async () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-queue-'));
    writeOwner(state, { work_vault: state, repos: state, worktrees: state });
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, 'holdQueue', '--job', 'ky-build', '--stream', 'dev', '--priority', '2', '--min-free-gb', '100000'], {
      env: { ...process.env, WORKSTATION_TOOLS_STATE: state, WST_QUEUE_QUIET: '0' }, windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    try {
      for (let i = 0; i < 300 && !/Waiting for the machine/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
      expect(out).toMatch(/Waiting for the machine: .*needs 100000/);
      expect(fs.existsSync(path.join(state, 'queue', 'running.json'))).toBe(false);
    } finally {
      child.kill();
    }
  }, 60_000);
});

describe('the gates, from the repo notes', () => {
  it('reads each gate, its label and script, the groups, and how often a night check runs', () => {
    const w = makeWorld();
    addGates(w);
    const c = loadGates();
    expect(c.gates.get('app-win')).toMatchObject({ repo: 'app', label: 'app Windows', lang: WIN ? 'bat' : 'sh' });
    expect(resolveGates(c, ['app-item', 'app-slow'])).toEqual(['app-win', 'app-linux', 'app-slow']);
    // A note after the gates, with code in it, isn't a gate.
    expect(c.groups.get('app-quick')).toEqual(['app-win', 'app-linux']);
    expect(() => resolveGates(c, ['nope'])).toThrow(/Unknown gate 'nope'/);
    expect(['app-crawl', 'app-fuzz', 'app-mutation'].map((g) => c.gates.get(g)?.night?.everyDays)).toEqual([1, 7, 0]);
    expect(fillScript(c, c.gates.get('app-linux')!, streamSettings(null))).toContain(w.repo);
    expect(() => fillScript(c, { ...c.gates.get('app-win')!, script: 'echo {no_such_thing}' }, streamSettings(null))).toThrow(/\{no_such_thing\}, which nothing fills in/);
  });
});

describe('a repo with several Linux builds (creator_studio: the app, its server and the OBS probe)', () => {
  it("builds each in its own volume, a slot's own in a slot, and the server on the right honuware", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    const volumeOf = (gate: string, s: ReturnType<typeof streamSettings>) => fillScript(c, c.gates.get(gate)!, s).match(/-v (\S+):\/build\b/)?.[1];
    const own = streamSettings(null);
    expect(volumeOf('cs-app-linux', own)).toBe('creator-studio-app-linux-build');
    expect(volumeOf('cs-server-linux', own)).toBe('creator-studio-server-linux-build-pinned');
    expect(volumeOf('cs-server-linux', { ...own, coDev: true })).toBe('creator-studio-server-linux-build');
    expect(volumeOf('obs-linux', own)).toBe('creator-studio-obs-probe-linux-build');
    const slot = { ...own, volumes: { ...own.volumes, creator_app: 'creator-studio-app-linux-build-a', obs_probe: 'creator-studio-obs-probe-linux-build-a' } };
    expect(volumeOf('cs-app-linux', slot)).toBe('creator-studio-app-linux-build-a');
    expect(volumeOf('obs-linux', slot)).toBe('creator-studio-obs-probe-linux-build-a');
  });

  it("runs an item's gates on Linux only, and the app's with no network", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    expect(resolveGates(c, ['cs-item'])).toEqual(['cs-app-linux', 'cs-server-linux', 'cs-ui-linux', 'obs-linux']);
    expect(fillScript(c, c.gates.get('cs-app-linux')!, streamSettings(null))).toContain(' --network none ');
    expect(resolveGates(c, ['nightly-win'])).toContain('cs-win');
  });

  it("gives a filter only to the gates it's for (12/27: the UI gate failed on every C++ filter)", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    const cs = resolveGates(c, ['cs-item']);
    expect(gatesForFilter(c, cs)).toEqual(cs);
    expect(gatesForFilter(c, cs, 'AfterRecordingTest.*:ShortClipTest.*')).toEqual(['cs-app-linux', 'cs-server-linux', 'obs-linux']);
    expect(gatesForFilter(c, cs, 'src/app/**/*cart*.spec.ts')).toEqual(['cs-ui-linux', 'obs-linux']);
    const ky = resolveGates(c, ['ky-item']);
    expect(gatesForFilter(c, ky, '{src/app/a.spec.ts,src/app/b.spec.ts}')).toEqual(['ky-ui-linux']);
    expect(gatesForFilter(c, ky, 'BookEventTest.*')).toEqual(['ky-linux']);
    // Asked for by name, with nothing the filter fits: it runs, and says what it found.
    expect(gatesForFilter(c, ['cs-ui-linux'], 'AfterRecordingTest.*')).toEqual(['cs-ui-linux']);
  });
});

describe("a closer's gates check", () => {
  const row = (gate: string, passed = true): GateRow => ({ started: '2026-12-15 02:05', stream: 'b', gate, passed, line: '', log: '', item: 'Beta 12.4f', branch: '', commit: 'de36afc' });

  it("asks for the gates the queue runs, in every repo note's groups (the pilot, 12/15: it asked for one called `gates`)", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    let item = 0;
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) {
      fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    }
    const catalog = loadGates();
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) {
      const gates = fs.readFileSync(path.join(template, file), 'utf8').match(/^gates: *(\S+)\s*$/m)?.[1] ?? '';
      if (!catalog.groups.has(gates)) continue;
      const required = groupGates(path.basename(file, '.md'), gates);
      expect(required, file).toEqual(resolveGates(catalog, [gates]));
      expect(required.length, file).toBeGreaterThan(0);
      if (gates.endsWith('-item')) item++;
    }
    expect(item).toBeGreaterThan(2);
    const ky = groupGates('knottyyoga', 'ky-item');
    expect(gatesPassedOn([row('ky-linux'), row('ky-ui-linux')], 'de36afcc', ky).ok).toBe(true);
    expect(gatesPassedOn([row('ky-linux')], 'de36afcc', ky)).toEqual({ ok: false, why: 'not run on de36afc: ky-ui-linux' });
    expect(gatesPassedOn([row('ky-linux'), row('ky-ui-linux', false)], 'de36afcc', ky).ok).toBe(false);
  });
});

describe('one spec file through the queue (12/19: a stage ran Karma by hand to try one, holding the second lane)', () => {
  it("fills every Angular Linux gate's filter, and only when there is one", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    for (const name of ['ky-ui-linux', 'cf-ui-linux', 'hwui-linux']) {
      const gate = c.gates.get(name)!;
      const filled = fillScript(c, gate, streamSettings(null), { filter: 'src/app/portal/payroll/*.spec.ts' });
      expect(filled, name).toContain(' -e "GATE_INCLUDE=src/app/portal/payroll/*.spec.ts" -e ');
      expect(fillScript(c, gate, streamSettings(null)), name).not.toContain('GATE_INCLUDE');
    }
  });

  it('runs only the test step, on the specs asked for', () => {
    const script = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'queue', 'linux', 'angular_gate.sh'), 'utf8').replace(/\r\n/g, '\n');
    // The step loop alone: setup and npm ci need a container.
    const loop = script.slice(script.indexOf('failed=0'));
    const run = (env: Record<string, string>): string => {
      const r = spawnSync('bash', ['-c', loop], { encoding: 'utf8', env: envWithGitBash(env), windowsHide: true });
      return r.stdout.replace(/\r/g, '');
    };
    const steps = { GATE_STEP_1: 'test=echo ng test', GATE_STEP_2: 'lint=echo lint', GATE_STEP_3: 'npmtest=echo npm' };
    expect(run(steps)).toBe('ng test\nSTEP test exit=0\nlint\nSTEP lint exit=0\nnpm\nSTEP npmtest exit=0\n');
    expect(run({ ...steps, GATE_INCLUDE: 'src/a.spec.ts' })).toBe('ng test --include=src/a.spec.ts\nSTEP test exit=0\n');
    expect(run({ GATE_STEP_1: 'test=npm test', GATE_INCLUDE: 'src/a.spec.ts' }).split('\n').at(-2)).toBe('STEP test exit=1');
    expect(run({ GATE_STEP_1: 'test=echo npm', GATE_INCLUDE: 'x' })).toBe('npm --include=x\nSTEP test exit=0\n');
  });
});

describe("what a gate's tests read beside the folder it mounts (12/24: a stale copy of the helpdesk's labels passed the Linux UI gate)", () => {
  it("gives knottyyoga's UI gate the server's source, read-only, where its tests look, here and on a cloud host", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos');
    for (const file of fs.readdirSync(template).filter((x) => x.endsWith('.md'))) fs.copyFileSync(path.join(template, file), path.join(w.vault, 'Repos', file));
    const c = loadGates();
    const settings = streamSettings(null);
    const ky = { ...settings, repos: { ...settings.repos, knottyyoga: 'C:\\wt\\ky\\a' } };
    const gate = c.gates.get('ky-ui-linux')!;
    const filled = fillScript(c, gate, ky);
    expect(filled).toContain('docker run --rm -v "C:/wt/ky/a/server:/server:ro" --name ');
    expect(filled).toContain(' -v "C:/wt/ky/a/ui:/src:ro" ');
    const there = fillScript(c, gateForCloud({ ...gate, sh: gate.script.replace('@echo off\n', '') }, 'cloud-1'), { ...ky, repos: { knottyyoga: '/home/u/wt/ky/f' } }, { tools: '/home/u/workstation_tools', onHost: true });
    expect(there).toContain('docker run --rm -v "/home/u/wt/ky/f/server:/server:ro" --name ');
    // The tests run in the script's copy of the project, and look for the server beside it.
    const script = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'queue', 'linux', 'angular_gate.sh'), 'utf8');
    const copy = script.match(/ \/src\/ (\/\S+)/)![1];
    expect(filled).toContain(`:${path.posix.join(copy, '..', 'server')}:ro"`);
    // No other gate changes.
    for (const name of ['ky-linux', 'cf-ui-linux', 'hwui-linux']) expect(fillScript(c, c.gates.get(name)!, settings), name).not.toContain(':/server:ro');
  });

  it('names only parts of the folder it mounts', () => {
    expect(readBeside(['ui=server: server/a, server/b/c'], 'shop.md').get('ui')).toEqual({ mount: 'server', reads: ['server/a', 'server/b/c'] });
    for (const wrong of ['ui', 'ui=server', 'ui=server: other/a', 'ui=server: server/a, b']) expect(() => readBeside([wrong], 'shop.md'), wrong).toThrow(/shop\.md: `gates_read_beside`/);
  });

  it('leaves a script that mounts it itself, another gate, and a container started in the background as written', () => {
    const own = ['docker run --rm -v "{repo_folder_docker}/server:/server:ro" image'];
    expect(mountReadBeside(own, 'server')).toEqual(own);
    expect(mountReadBeside(['docker run --rm image'], undefined)).toEqual(['docker run --rm image']);
    expect(mountReadBeside(['docker run -d image', 'docker run image'], 'server')).toEqual(['docker run -d image', 'docker run -v "{repo_folder_docker}/server:/server:ro" image']);
  });
});

describe("a passed gate, until what it covers changes (the pilot, 12/15: 14 of 28 server runs compiled nothing)", () => {
  const row = (gate: string, commit: string, passed = true): GateRow => ({ started: '2026-12-15 02:05', stream: 'a', gate, passed, line: `${gate} 5 passed`, log: '', item: 'X', branch: '', commit });

  it('counts at a later commit only while nothing in its folders differs', () => {
    const w = makeWorld();
    addGates(w);
    const note = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(note, `${fs.readFileSync(note, 'utf8').trimEnd()}\n\n### What each gate covers\n\n| A pass of | Covers |\n|---|---|\n| \`server-gate\` | \`server\` |\n| \`ui-gate\` | \`ui\` |\n`);
    const slot = w.slot('a');
    for (const d of ['server', 'ui']) fs.mkdirSync(path.join(slot, d), { recursive: true });
    w.commit(slot, 'server/a.cpp', '1', 'Server');
    const tested = w.git(slot, 'rev-parse', '--short', 'HEAD');
    w.commit(slot, 'ui/a.html', '1', 'A page');
    const head = w.git(slot, 'rev-parse', 'HEAD');
    const same = sameCode(slot, 'app');
    expect(same('server-gate', tested, head)).toBe(true);
    expect(same('ui-gate', tested, head)).toBe(false);
    expect(same('not-in-the-table', tested, head)).toBe(false);
    expect(same('server-gate', `uncommitted changes on ${tested}`, head)).toBe(false);
    const rows = [row('server-gate', tested), row('ui-gate', tested)];
    expect(gatesPassedOn(rows, head, ['server-gate'], same).ok).toBe(true);
    expect(gatesPassedOn(rows, head, ['server-gate', 'ui-gate'], same).why).toMatch(/not run on .*: ui-gate/);
    expect(gateLines(rows, head, same)).toEqual([
      `- server-gate 5 passed (on \`${tested}\`; nothing it covers has changed since)`,
      `- ui-gate 5 passed (on \`${tested}\`; the branch has moved on since, so this needs a rerun)`,
    ]);
    // A later failure on a commit the branch was reset away from isn't the branch's result.
    expect(gateLines([...rows, row('ui-gate', head), row('ui-gate', tested, false)], head, same)).toEqual([
      `- server-gate 5 passed (on \`${tested}\`; nothing it covers has changed since)`,
      `- ui-gate 5 passed (on \`${head}\`)`,
    ]);
    // A failure on the same code after the pass is the one that counts.
    expect(gatesPassedOn([...rows, row('server-gate', head, false)], head, ['server-gate'], same).ok).toBe(false);
    // Put back as it was, the code is what passed.
    w.commit(slot, 'server/a.cpp', '2', 'Changed');
    expect(same('server-gate', tested, w.git(slot, 'rev-parse', 'HEAD'))).toBe(false);
    w.commit(slot, 'server/a.cpp', '1', 'Put back');
    expect(same('server-gate', tested, w.git(slot, 'rev-parse', 'HEAD'))).toBe(true);
  });

  it("a pass of knottyyoga's UI gate ends when the server's helpdesk text changes, which its tests read, and not with the rest of the server (12/24)", () => {
    const w = makeWorld();
    const template = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos', 'knottyyoga.md');
    fs.copyFileSync(template, path.join(w.vault, 'Repos', 'knottyyoga.md'));
    expect(gateCoverage('knottyyoga').get('ky-linux')).toEqual(['server']);
    const slot = w.slot('a');
    const server = 'server/knottyyoga_server/src';
    for (const d of ['ui', `${server}/business_logic/assistant`, `${server}/endpoints/assistant_tools`]) fs.mkdirSync(path.join(slot, d), { recursive: true });
    const change = (file: string): string => { w.commit(slot, file, file, file); return w.git(slot, 'rev-parse', 'HEAD'); };
    const same = sameCode(slot, 'knottyyoga');
    const tested = change('ui/a.html');
    const elsewhere = change(`${server}/main.cpp`);
    expect(same('ky-ui-linux', tested, elsewhere)).toBe(true);
    expect(same('ky-linux', tested, elsewhere)).toBe(false);
    const labels = change(`${server}/business_logic/assistant/knowledge_text.cpp`);
    expect(same('ky-ui-linux', elsewhere, labels)).toBe(false);
    const cart = change(`${server}/endpoints/assistant_tools/cart_lines_fixture.h`);
    expect(same('ky-ui-linux', labels, cart)).toBe(false);
    expect(same('ky-ui-linux', cart, change('ui/b.html'))).toBe(false);
  });

  it('a run of part of the tests is never an item\'s result', () => {
    const w = makeWorld();
    const file = path.join(w.root, 'results.log');
    const line = (filter: string[]): string => ['2026-12-15 02:05', 'a', 'server-gate', '0', '1', '5 passed', 'x.log', 'X', 'claude/x', 'abc1234', ...filter].join('\t');
    fs.writeFileSync(file, `${line(['Person*'])}\n${line([])}\n`);
    expect(readGateRows('X', file)).toHaveLength(1);
  });
});

/** Runs fn with environment variables set, then puts them back. */
async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T> | T): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

describe('two jobs at once (Mason, 12/19)', () => {
  // Its owner.config names the Postgres that is always running.
  beforeEach(() => { makeWorld(); });

  it("reads the lanes, the queue's own containers and the second job's memory from Workflow.md", () => {
    const r = workRules();
    expect(r.lanes).toBe(2);
    expect(r.secondJobGB).toBe(14);
    expect(r.queueContainers).toEqual(['wq-*', 'wst-build-*', 'wst-dev-*', 'wst-db-*', 'wst-helper-*']);
  });

  it("doesn't wait for a slot's programs that stay up: its server, scheduler, site worker and Mailpit", () => {
    expect(heavyWork([], ['wst-server-ky-a', 'wst-scheduler-ky-a', 'wst-worker-ky-a', 'mailpit-a'], workRules())).toEqual([]);
  });

  it("doesn't wait for the owner's own Postgres, whatever its container is called, and does for another owner's", () => {
    const w = makeWorld();
    const base = { procs: [], ignorePids: new Set<number>(), queueJobs: 0, windowsJob: false, minFreeGB: 10, freeGB: () => 20, dockerRoomGB: () => 20 };
    const reasons = (container: string): string[] => busyReasons({ ...base, containers: [container], rules: workRules() });
    const folders = { work_vault: w.vault, repos: w.root, worktrees: w.wt };
    writeOwner(w.state, folders, { test_database: { network: 'shop-net', container: 'shop-postgres', host: 'db', image: 'postgres:16' } });
    expect(reasons('shop-postgres')).toEqual([]);
    expect(reasons('knotty-postgres-docker')).toEqual(['container knotty-postgres-docker']);
    writeOwner(w.state, folders, { test_database: undefined });
    expect(reasons('shop-postgres')).toEqual(['container shop-postgres']);
  });

  it("doesn't wait for the demo app a walkthrough drives, but does for an app build (12/26: a walkthrough's own gate waited for the app it had left open)", () => {
    expect(heavyWork([], ['wst-app-drive-probe-cs-o', 'wst-app-drive-you-cs-a'], workRules())).toEqual([]);
    expect(heavyWork([], ['eval-scenarios-all', 'eval-postgres-scenarios-all', 'sl-build'], workRules())).toEqual(['container sl-build']);   // tries on the real model, not a build
    expect(heavyWork([], ['wst-app-build-cs-o'], workRules())).toEqual(['container wst-app-build-cs-o']);
  });

  it("doesn't count the queue's own containers as outside work beside a running job, but still counts CI's and Mason's", () => {
    const containers = ['wq-ky-linux-a', 'wst-build-knottyyoga-linux-build-pinned-c', 'runner-abc-build', 'knotty-postgres-docker'];
    expect(heavyWork([], containers, workRules())).toEqual(['container wq-ky-linux-a', 'container wst-build-knottyyoga-linux-build-pinned-c', 'container runner-abc-build']);
    expect(heavyWork([], containers, workRules(), new Set(), true)).toEqual(['container runner-abc-build']);
  });

  it("knows a process in a container by its cgroup, however Docker names it", () => {
    const id = '3f1c0a9b7d2e4f5a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c';
    expect(inContainer(`0::/system.slice/docker-${id}.scope\n`)).toBe(true);
    expect(inContainer(`12:pids:/docker/${id}\n`)).toBe(true);
    expect(inContainer('0::/system.slice/docker.service\n')).toBe(false);
    expect(inContainer('0::/user.slice/user-1000.slice/session-4.scope\n')).toBe(false);
    expect(inContainer('')).toBe(false);
  });

  it.runIf(process.platform === 'linux')("leaves a container's processes out on a Linux host, as Windows never shows them (12/24)", () => {
    const outside = processes(() => '0::/user.slice/session-4.scope');
    expect(outside.some((p) => p.pid === process.pid)).toBe(true);
    const inside = processes((pid) => (pid === process.pid ? '0::/system.slice/docker-3f1c0a9b7d2e4f5a.scope' : ''));
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.some((p) => p.pid === process.pid)).toBe(false);
  });

  it('counts a CI job on this machine as one of the two jobs, not as work that stops both (12/21)', () => {
    const rules = workRules();
    expect(rules.ciContainers).toEqual(['runner-*-project-*', 'github-job-*', 'job in github-runner*']);
    const ciA = ['runner-rctvdlgk6-project-19889610-concurrent-0-d967aa5db0c643d8-build', 'runner-rctvdlgk6-project-19889610-concurrent-0-d967aa5db0c643d8-postgres-0'];
    const ciB = ['runner-rctvdlgk6-project-19889610-concurrent-1-67a0638eac758b6c-build'];
    expect(ciJobs([...ciA, ...ciB, 'knotty-postgres-docker'], rules)).toHaveLength(2);
    const base = { procs: [], rules, ignorePids: new Set<number>(), windowsJob: false, minFreeGB: 10, freeGB: () => 30, dockerRoomGB: () => 20 };
    // One CI job and nothing in the queue: a job starts beside it.
    expect(busyReasons({ ...base, containers: ciA, queueJobs: 0 })).toEqual([]);
    // ...but only with the second job's Docker memory.
    expect(busyReasons({ ...base, containers: ciA, queueJobs: 0, dockerRoomGB: () => 9 })).toEqual(["Docker has 9.0 GB its containers don't use, a second job needs 14"]);
    // CI and a queue job, or two CI jobs: both lanes are taken.
    expect(busyReasons({ ...base, containers: ciA, queueJobs: 1 })).toContain(`container ${ciA[0]}`);
    expect(busyReasons({ ...base, containers: [...ciA, ...ciB], queueJobs: 0 })).toContain(`container ${ciB[0]}`);
    // A Windows job still waits for CI to end.
    expect(busyReasons({ ...base, containers: ciA, queueJobs: 0, windowsJob: true })).toContain(`container ${ciA[0]}`);
    // Other outside work still stops it.
    expect(busyReasons({ ...base, containers: [...ciA, 'wq-mine'], queueJobs: 0 })).toEqual(['container wq-mine']);
    // With no CI, nothing changes: Windows' free memory decides.
    expect(busyReasons({ ...base, containers: [], queueJobs: 0, freeGB: () => 4 })).toEqual(['only 4.0 GB free, needs 10']);
  });

  // docker ps as it would be on this machine; the job's names and network are a real run's (server_components' run
  // 50722637793 on 12/20: its log's docker create lines).
  const NETWORK = 'github_network_6d22e71ef73048508e809f5f4f8b4978';
  const GITHUB_JOB = [`b1b22ba8e35b46d487a94320487798cd_gcc1420_f80d2b\t${NETWORK}`, `328c7aa97a5944eb891424eeee3923e6_postgres131_d47154\t${NETWORK}`];
  const TOP = (busy: boolean): string => ['UID   PID   PPID  C  STIME  TTY  TIME      CMD', '1001  2310  2290  0  12:01  ?    00:00:02  /home/runner/bin/Runner.Listener run',
    ...(busy ? ['1001  4410  2310  9  12:07  ?    00:00:11  /home/runner/bin/Runner.Worker spawnclient 119 122'] : [])].join('\n');

  it("knows a GitHub runner's job by its process, and the containers GitHub made for it by their network", () => {
    expect([runnerHasJob(TOP(true)), runnerHasJob(TOP(false)), runnerHasJob('')]).toEqual([true, false, false]);
    const ps = ['github-runner\tbridge', ...GITHUB_JOB, 'github-job-50722637793-1-test-backend-tests\tknotty-net', 'knotty-postgres-docker\tbridge,knotty-net', ''].join('\r\n');
    const asked: string[] = [];
    expect(namedContainers(ps, (r) => { asked.push(r); return true; })).toEqual([
      'github-runner', 'job in github-runner', 'github-job-b1b22ba8e35b46d487a94320487798cd_gcc1420_f80d2b', 'github-job-328c7aa97a5944eb891424eeee3923e6_postgres131_d47154',
      'github-job-50722637793-1-test-backend-tests', 'knotty-postgres-docker',
    ]);
    expect(asked).toEqual(['github-runner']);   // no docker top for the others
    expect(namedContainers('github-runner\tbridge\ngithub-runner-2\tbridge', (r) => r === 'github-runner-2')).toEqual(['github-runner', 'github-runner-2', 'job in github-runner-2']);
    expect(namedContainers(`github-job-own\t${NETWORK}`, () => false)).toEqual(['github-job-own']);
  });

  it.runIf(process.platform === 'linux')('asks docker for the names and networks, and what runs in a GitHub runner (a stand-in docker)', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-docker-'));
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
[ "$1 $2 $3" = 'ps --format {{.Names}}\t{{.Networks}}' ] && printf 'github-runner\\tbridge\\nabc_postgres131_d47154\\t${NETWORK}\\n' && exit
[ "$1 $2" = 'top github-runner' ] && echo '1001 4410 /home/runner/bin/Runner.Worker spawnclient 119 122' && exit
exit 1
`, { mode: 0o755 });
    await withEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }, () => {
      expect(dockerContainers()).toEqual(['github-runner', 'job in github-runner', 'github-job-abc_postgres131_d47154']);
    });
  });

  it("counts a GitHub job on this machine as one of the two jobs, as it does GitLab's", () => {
    const rules = workRules();
    const base = { procs: [], rules, ignorePids: new Set<number>(), windowsJob: false, minFreeGB: 10, freeGB: () => 30, dockerRoomGB: () => 20 };
    // The runner waiting for work holds nothing up, a Windows job included.
    const idle = namedContainers('github-runner\tbridge', () => false);
    expect(ciJobs(idle, rules)).toEqual([]);
    for (const windowsJob of [false, true]) expect(busyReasons({ ...base, containers: idle, queueJobs: 0, windowsJob })).toEqual([]);
    // One job, with its own container and its Postgres, or running inside the runner: one of the two.
    const own = namedContainers(['github-runner\tbridge', ...GITHUB_JOB, 'github-job-50722637793-1-test-backend-postgres\tgithub-job-50722637793-1-test-backend'].join('\n'), () => true);
    const inside = namedContainers('github-runner\tbridge', () => true);
    for (const containers of [own, inside]) {
      expect(ciJobs(containers, rules)).toEqual(['job in github-runner']);
      expect(busyReasons({ ...base, containers, queueJobs: 0 })).toEqual([]);
      expect(busyReasons({ ...base, containers, queueJobs: 0, dockerRoomGB: () => 9 })).toEqual(["Docker has 9.0 GB its containers don't use, a second job needs 14"]);
      expect(busyReasons({ ...base, containers, queueJobs: 1 })).toContain('container job in github-runner');
      expect(busyReasons({ ...base, containers, queueJobs: 0, windowsJob: true })).toContain('container job in github-runner');
    }
    // Two runners at work, or GitHub's beside GitLab's (both are there during the move): both lanes are taken.
    const two = namedContainers('github-runner\tbridge\ngithub-runner-2\tbridge', () => true);
    expect(ciJobs(two, rules)).toHaveLength(2);
    expect(busyReasons({ ...base, containers: two, queueJobs: 0 })).toEqual(['container job in github-runner', 'container job in github-runner-2']);
    expect(ciJobs([...own, 'runner-rctvdlgk6-project-19889610-concurrent-0-d967aa5db0c643d8-build'], rules)).toHaveLength(2);
    // What a job left behind with no runner at work is one job, however many containers.
    expect(ciJobs(namedContainers(GITHUB_JOB.join('\n'), () => false), rules)).toEqual(['github-job']);
    // A container a workflow's step started under a name of its own is stray work, and says so.
    expect(busyReasons({ ...base, containers: [...inside, 'nostalgic_volhard'], queueJobs: 0 })).toEqual(['container nostalgic_volhard']);
  });

  it("reads a process whose command line has a symbol PowerShell wrote as a control character (12/22)", () => {
    const line = (c: string): string => `[{"ProcessId":7,"Name":"node.exe","ExecutablePath":null,"CommandLine":"node a ${c} b"}]\r\n`;
    expect(() => JSON.parse(line('\u001a'))).toThrow(/control character/);
    expect(parseProcesses(line('\u001a'))).toEqual([{ pid: 7, name: 'node.exe', path: '', commandLine: 'node a   b' }]);
  });

  it('lists the processes in ASCII, so a curly quote in a command line stays inside its JSON text (12/28)', () => {
    // What the console's code page made of it, and what the list writes instead.
    expect(() => parseProcesses('[{"ProcessId":7,"Name":"node.exe","ExecutablePath":null,"CommandLine":"node "a" b"}]')).toThrow(/JSON/);
    expect(parseProcesses(String.raw`[{"ProcessId":7,"Name":"node.exe","ExecutablePath":null,"CommandLine":"node \u201ca\u201d b"}]`)[0].commandLine).toBe('node “a” b');
    expect(PROCESS_LIST).toMatch(/ConvertTo-Json -Compress; \[regex\]::Replace\(\$j, '\[\^\\x00-\\x7f\]', \{ param\(\$m\) '\\u\{0:x4\}' -f \[int\]\[char\]\$m\.Value \}\)$/);
  });

  it.runIf(process.platform === 'win32')('reads a running process with curly quotes and other symbols in its command line (12/28)', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'say “hello” → é'], { windowsHide: true, stdio: 'ignore' });
    try {
      await new Promise((resolve) => { child.once('spawn', resolve); });
      expect(processes().find((p) => p.pid === child.pid)?.commandLine).toContain('say “hello” → é');
    } finally {
      child.kill();
    }
  }, 60_000);

  it('counts the memory Docker holds and does not use for a job in Docker, never for a Windows one (12/27)', () => {
    expect(spareGB(14.3 * 1024 ** 3, 0.7)).toBe(11.6);
    expect(spareGB(0, 0.7)).toBe(0);
    const base = { procs: [], containers: [], rules: workRules(), ignorePids: new Set<number>(), queueJobs: 0, windowsJob: false, minFreeGB: 10, freeGB: () => 7.9, dockerRoomGB: () => 20 };
    expect(busyReasons({ ...base, dockerSpareGB: () => 11.6 })).toEqual([]);
    expect(busyReasons({ ...base, dockerSpareGB: () => 1.5 })).toEqual(['only 7.9 GB free and 1.5 GB spare in Docker, needs 10']);
    expect(busyReasons({ ...base, dockerSpareGB: undefined })).toEqual(['only 7.9 GB free, needs 10']);
    expect(busyReasons({ ...base, dockerSpareGB: () => 11.6, windowsJob: true })).toEqual(['only 7.9 GB free, needs 10']);
    expect(['ky-linux', 'hw-asan', 'ky-replay', 'ky-build', 'dev-knottyyoga-test'].every(isDockerJob)).toBe(true);
    expect(['ky-win', 'ky-ui-win', 'night-races', 'dev'].some(isDockerJob)).toBe(false);
  });

  it("asks Docker for its file cache only when memory is all a Windows job waits for (12/30)", () => {
    let asked = 0;
    const base = { procs: [], containers: [], rules: workRules(), ignorePids: new Set<number>(), queueJobs: 0, windowsJob: true, minFreeGB: 10, freeGB: () => 7.5, dockerRoomGB: () => 20, freeDockerCache: () => { asked++; } };
    // It still waits: only memory that Windows really has free starts it.
    expect(busyReasons(base)).toEqual(['only 7.5 GB free, needs 10']);
    expect(asked).toBe(1);
    busyReasons({ ...base, containers: ['wq-ky-linux-a'] });
    busyReasons({ ...base, windowsJob: false });
    busyReasons({ ...base, queueJobs: 1, dockerRoomGB: () => 5 });
    expect(busyReasons({ ...base, freeGB: () => 12 })).toEqual([]);
    expect(asked).toBe(1);

    const ran: string[][] = [];
    const run = ((cmd: string, args: string[]) => { ran.push([cmd, ...args]); return { status: 0 }; }) as unknown as typeof spawnSync;
    freeDockerCache(run, 'linux');
    expect(ran).toEqual([]);
    freeDockerCache(run, 'win32');
    expect(ran).toEqual([['wsl.exe', '-d', 'docker-desktop', '-u', 'root', '--', 'sh', '-c', 'echo 1 > /proc/sys/vm/drop_caches']]);
  });

  it("adds up docker stats' memory", () => {
    expect(usedGB(['3.289GiB / 31.34GiB', '30.54MiB / 31.34GiB', '512KiB / 31.34GiB', ''].join('\n'))).toBeCloseTo(3.289 + 30.54 / 1024 + 512 / 1024 / 1024, 4);
  });

  it('lets a second job in beside a Linux one, never beside or as a Windows job', () => withEnv({ WST_QUEUE_LANES: '2', WST_OWNER_CONFIG: path.join(process.env.WORKSTATION_TOOLS_STATE!, 'owner.config'), WORKSTATION_TOOLS_STATE: fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lanes-')) }, () => {
    expect(mayJoin('ky-linux', [])).toBe(true);
    expect(mayJoin('ky-linux', [{ job: 'ky-ui-linux' }])).toBe(true);
    expect(mayJoin('ky-win', [{ job: 'ky-linux' }])).toBe(false);
    expect(mayJoin('ky-linux', [{ job: 'ky-ui-win' }])).toBe(false);
    const first = enterQueue('ky-linux', { ready: () => true });
    const second = enterQueue('ky-replay', { ready: () => true });
    expect([first.lane, second.lane]).toEqual([1, 2]);
    expect(runningJobs().map((r) => r.job)).toEqual(['ky-linux', 'ky-replay']);
    expect(() => enterQueue('ky-ui-linux', { ready: () => true, maxWaitMinutes: 0.02 })).toThrow(/Gave up waiting/);
    exitQueue(first);
    exitQueue(second);
    const windows = enterQueue('ky-win', { ready: () => true });
    expect(() => enterQueue('ky-linux', { ready: () => true, maxWaitMinutes: 0.02 })).toThrow(/Gave up waiting/);
    exitQueue(windows);
    expect(runningJobs()).toEqual([]);
  }));
});

describe('the same gate of the same slot (12/26: docker refused the second one its container name)', () => {
  it('waits for the first to end, and holds up nobody else', () => withEnv({ WST_QUEUE_LANES: '2', WST_OWNER_CONFIG: path.join(process.env.WORKSTATION_TOOLS_STATE!, 'owner.config'), WORKSTATION_TOOLS_STATE: fs.mkdtempSync(path.join(os.tmpdir(), 'wst-twin-')) }, () => {
    expect(isTwin({ job: 'cs-app-linux', stream: 'o' }, [{ job: 'cs-app-linux', stream: 'g' }])).toBe(false);
    const first = enterQueue('cs-app-linux', { stream: 'o', ready: () => true });
    expect(() => enterQueue('cs-app-linux', { stream: 'o', ready: () => true, maxWaitMinutes: 0.02 })).toThrow(/Gave up waiting/);
    // A twin first in line, more urgent and there before it, doesn't keep another slot's gate from the free lane.
    const waiting = path.join(process.env.WORKSTATION_TOOLS_STATE!, 'queue', 'waiting');
    const twin = path.join(waiting, '20261226115316000-1.json');
    fs.writeFileSync(twin, JSON.stringify({ job: 'cs-app-linux', stream: 'o', priority: 1, pid: process.pid, started: selfStarted(), since: '2026-12-26T19:53:16.000Z' }));
    const other = enterQueue('cs-app-linux', { stream: 'g', priority: 4, ready: () => true, maxWaitMinutes: 0.05 });
    expect(other.lane).toBe(2);
    fs.rmSync(twin);
    exitQueue(other);
    exitQueue(first);
    exitQueue(enterQueue('cs-app-linux', { stream: 'o', ready: () => true, maxWaitMinutes: 0.05 }));
  }));

  it('removes the container a stopped gate left, and no other', () => {
    const removed: string[] = [];
    const docker = { list: () => ['wq-cs-app-linux-o', 'wq-cs-app-linux-g', 'wst-server-o'], remove: (name: string) => void removed.push(name) };
    expect(removeLeftContainer('cs-app-linux', 'o', docker)).toBe(true);
    expect(removeLeftContainer('ky-linux', 'o', docker)).toBe(false);
    expect(removed).toEqual(['wq-cs-app-linux-o']);
  });
});

describe('wst gate', () => {
  it("runs a call's second gate before a call that came while its first ran (12/26: each waited its turn again)", async () => {
    const w = makeWorld();
    addGates(w);
    await withEnv({ WST_QUEUE_LANES: '1' }, async () => {
      const first = wst(['gate', 'app-slow', 'app-linux'], w.root);
      const began = path.join(w.root, 'order.txt');
      for (let i = 0; i < 300 && !fs.existsSync(began); i++) await new Promise((r) => setTimeout(r, 50));
      await Promise.all([first, wst(['gate', 'app-slow-too'], w.root)]);
    });
    const results = fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8').trim().split(/\r?\n/);
    expect(results.map((r) => r.split('\t')[2])).toEqual(['app-slow', 'app-linux', 'app-slow-too']);
  }, 60_000);

  it('runs two gates started at once side by side with two lanes, and one after the other with one', async () => {
    const both = makeWorld();
    addGates(both);
    await withEnv({ WST_QUEUE_LANES: '2' }, () => Promise.all([wst(['gate', 'app-slow'], both.root), wst(['gate', 'app-slow-too', '-Priority', '2'], both.root)]));
    expect(fs.readFileSync(path.join(both.root, 'order.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).toEqual(['start', 'start', 'end', 'end']);
    const w = makeWorld();
    addGates(w);
    const [a, b] = await withEnv({ WST_QUEUE_LANES: '1' }, () => Promise.all([wst(['gate', 'app-slow'], w.root), wst(['gate', 'app-slow', '-Priority', '2'], w.root)]));
    expect(a.code, a.out).toBe(0);
    expect(b.code, b.out).toBe(0);
    expect(a.out).toContain('app slow: 3 passed');
    expect(fs.readFileSync(path.join(w.root, 'order.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).toEqual(['start', 'end', 'start', 'end']);
    const results = fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8').trim().split('\n');
    expect(results).toHaveLength(2);
    for (const r of results) expect(r.split('\t').slice(1, 6)).toEqual(['master', 'app-slow', '0', expect.any(String), 'app slow: 3 passed']);
    expect(fs.existsSync(path.join(w.state, 'queue', 'running.json'))).toBe(false);
  }, 60_000);

  it('stops a gate that hangs, with what it started, and lets the next one in (12/14: one hung for 8 hours)', async () => {
    const w = makeWorld();
    addGates(w);
    // Six seconds: time for the script and its program to start on a busy machine.
    process.env.WST_GATE_MINUTES = '0.1';
    let r;
    try {
      r = await wst(['gate', 'app-hang'], w.root);
    } finally {
      delete process.env.WST_GATE_MINUTES;
    }
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('app hang: FAILED: stopped after 0.1 minutes');
    expect(fs.existsSync(path.join(w.state, 'queue', 'running.json'))).toBe(false);
    // The program it had started was running, and was stopped too: it writes nothing more.
    const beats = (): number => fs.statSync(path.join(w.root, 'beats.txt')).size;
    const stopped = beats();
    expect(stopped).toBeGreaterThan(0);
    await new Promise((done) => setTimeout(done, 2000));
    expect(beats()).toBe(stopped);
    // The script itself was stopped: it never reached its last line. (It hangs for a minute, not 2 seconds as it did: on
    // 12/25 Windows took nearly a second to stop it, and it had finished by then.)
    expect(fs.readFileSync(path.join(w.root, 'order.txt'), 'utf8').trim()).toBe('start');
    const next = await wst(['gate', 'app-win'], w.root);
    expect(next.out, next.out).toContain('app Windows: 3 passed');
  }, 60_000);

  it("limits a gate by its own record: four times its longest pass, from 20 minutes to 2 hours", () => {
    const w = makeWorld();
    const file = path.join(w.root, 'results.log');
    const row = (gate: string, code: number, minutes: number): string => ['2026-12-15 03:00', 'a', gate, code, minutes, '', '', '', '', ''].join('\t');
    expect(jobMinutes('quick', file)).toBe(120);
    fs.writeFileSync(file, [row('quick', 0, 1.4), row('quick', 1, 18.7), row('usual', 0, 5.1), row('usual', 0, 13.3), row('long', 0, 37), row('never', 1, 3)].join('\n') + '\n');
    expect(['quick', 'usual', 'long', 'never', 'new'].map((g) => jobMinutes(g, file))).toEqual([20, 54, 120, 120, 120]);
    // A run a worker reported (calls.ts) says nothing of how long one takes here.
    fs.appendFileSync(file, [row('usual', 0, 25), '', 'laptop'].join('\t') + '\n');
    expect(jobMinutes('usual', file)).toBe(54);
    // A pass with no tests to run says nothing of how long the tests take.
    const empty = row('empty', 0, 0).split('\t');
    empty[5] = 'creator_app Windows: 0 passed; creator_app not built (no creator_app folder yet)';
    fs.appendFileSync(file, empty.join('\t') + '\n');
    expect(jobMinutes('empty', file)).toBe(120);
  });

  it('refuses an unknown gate', async () => {
    const w = makeWorld();
    addGates(w);
    const r = await wst(['gate', 'nope'], w.root);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/Unknown gate 'nope'/);
  }, 60_000);
});

describe('wst replay', () => {
  function finding(w: World, name: string, script: string, exit: number): void {
    const dir = path.join(w.vault, 'media', 'explore', '2026-12-11');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, script), `process.exit(${exit});\n`);
    fs.writeFileSync(path.join(w.vault, 'Findings', `${name}.md`), [
      '---', 'fileClass: Finding', `fingerprint: "bug|/portal|${script}"`, 'kind: bug', 'source: explore', 'persona: 1', 'page: /portal',
      `replay_script: media/explore/2026-12-11/${script}`, 'reproduced:', 'related_item:', 'found_commit:', 'decision:', 'work_item:', 'status: open', 'replays: 0', 'found_date: 12/11/2026', 'triaged_date:',
      '---', `# ${name}`, '', '## What became of it', '- 12/11/2026 2:00 AM: recorded by explore', '',
    ].join('\n'));
  }

  it('marks a planted bug reproduced, and a non-bug not reproduced (which drops it)', async () => {
    const w = makeWorld();
    addGates(w);
    finding(w, '2026-12-11 bug The card overflows', 'bug.mjs', 1);
    finding(w, '2026-12-11 bug Not a bug', 'fine.mjs', 0);
    const bug = await wst(['replay', '2026-12-11 bug The card overflows', '--repo', 'app'], w.root);
    expect(bug.code, bug.out).toBe(0);
    expect(bug.out).toMatch(/^reproduced$/m);
    const fine = await wst(['replay', '2026-12-11 bug Not a bug', '--repo', 'app'], w.root);
    expect(fine.out).toMatch(/^not reproduced$/m);
    const found = getFinding('2026-12-11 bug The card overflows');
    expect(['reproduced', 'status', 'replays'].map((k) => prop(found, k))).toEqual(['reproduced', 'open', '1']);
    const dropped = getFinding('2026-12-11 bug Not a bug');
    expect(['reproduced', 'status', 'decision'].map((k) => prop(dropped, k))).toEqual(['not reproduced', 'dropped', 'dropped: did not reproduce']);
    expect(dropped.text).toContain('replayed: not reproduced');
    // No second try.
    const again = await wst(['replay', '2026-12-11 bug The card overflows', '--repo', 'app'], w.root);
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/replayed already/);
    expect(prop(getFinding('2026-12-11 bug The card overflows'), 'replays')).toBe('1');
  }, 60_000);

  it('replays each finding on the commit it was found on, not on what the slot has now (12/22)', async () => {
    const w = makeWorld();
    addGates(w);
    // The replay gate here says which commit it was given, and reproduces only on the first.
    const note = path.join(w.vault, 'Repos', 'app.md');
    const gate = path.join(w.root, 'replay-gate.mjs');
    fs.writeFileSync(gate, `console.log('AT ' + process.argv[2]);\nconsole.log(process.argv[2] === 'aaaaaaa' ? 'REPLAY reproduced' : 'REPLAY not reproduced');\n`);
    const text = fs.readFileSync(note, 'utf8');
    const at = text.indexOf('#### ky-replay');
    const start = text.indexOf('```', at);
    const end = text.indexOf('```', start + 3) + 3;
    fs.writeFileSync(note, `${text.slice(0, start)}\`\`\`${WIN ? 'bat' : 'sh'}\nnode "${gate}" "{replay_commit}" "{replay_script}"\n\`\`\`${text.slice(end)}`);
    const names = ['2026-12-11 bug One', '2026-12-11 bug Two', '2026-12-11 bug Three'];
    ['aaaaaaa', 'bbbbbbb', 'aaaaaaa'].forEach((commit, i) => {
      finding(w, names[i], `s${i}.mjs`, 0);
      const f = getFinding(names[i]);
      withLock(() => fs.writeFileSync(f.path, setProperties(f.text, { found_commit: commit })));
    });
    const r = await wst(['replay', ...names, '--repo', 'app'], w.root);
    expect(r.code, r.out).toBe(0);
    expect(names.map((n) => prop(getFinding(n), 'reproduced')), r.out).toEqual(['reproduced', 'not reproduced', 'reproduced']);
    // A build asked for by name is still the one tried.
    const named = await wst(['replay', names[0], '--repo', 'app', '--commit', 'ccccccc'], w.root);
    expect(named.out).toMatch(/^not reproduced$/m);
    expect(prop(getFinding(names[0]), 'reproduced')).toBe('reproduced');
  }, 60_000);

  it('replayAgain takes back a wrong drop and a broken script, only on proof, only for the break-it fix stage', async () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    const head = w.git(w.repo, 'rev-parse', 'HEAD').trim();
    const name = '2026-12-11 bug Wrongly dropped';
    finding(w, name, 'wrong.mjs', 0);
    const set = (more: Record<string, string>): void => withLock(() => {
      const f = getFinding(name);
      fs.writeFileSync(f.path, setProperties(f.text, more));
    });
    set({ related_item: '[[Beta 1]]', found_commit: head, status: 'dropped', reproduced: 'not reproduced', decision: 'dropped: did not reproduce' });
    const beta = (stage: string): string => writeItemNote(w, 'Beta 1', { status: 'active', stage, stage_state: 'running', slot: 'a', holds: ['slot:a'] }, 'Active');
    const script = path.join(w.root, 'right.mjs');
    fs.writeFileSync(script, 'process.exit(1);\n');
    const ask = (...more: string[]): ReturnType<typeof wst> => wst(['replayAgain', name, '--reason', 'it read another server', ...more], slot);
    const state = (): string[] => ['reproduced', 'status', 'decision'].map((k) => prop(getFinding(name), k));
    beta('breakit');
    expect((await ask('--script', script)).out).toMatch(/is the break-it fix stage's/);
    beta('breakit-fix');
    // The recorded script still passes on the code it was found on: no proof, so nothing changes.
    const same = await ask();
    expect(same.code).toBe(1);
    expect(same.out).toMatch(/doesn't reproduce/);
    expect(state()).toEqual(['not reproduced', 'dropped', 'dropped: did not reproduce']);
    const right = await ask('--script', script);
    expect(right.code, right.out).toBe(0);
    expect(state()).toEqual(['reproduced', 'open', 'fixed in the item']);
    const dir = path.join(w.vault, 'media', 'explore', '2026-12-11');
    expect(fs.readFileSync(path.join(dir, 'wrong.mjs'), 'utf8')).toContain('exit(1)');
    expect(fs.readFileSync(path.join(dir, 'wrong.first.mjs'), 'utf8')).toContain('exit(0)');
    // One Mason dropped stays dropped.
    set({ status: 'dropped', decision: '' });
    expect((await ask()).out).toMatch(/that stands/);
  }, 90_000);

  it("replayAgain corrects the script in the build stage of the finding's own item, only when it fails on the base and passes on HEAD (12/22, no-shows)", async () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    const base = w.git(slot, 'rev-parse', 'HEAD').trim();
    w.commit(slot, 'fixed.txt', 'x', 'The fix');
    const name = '2026-12-11 bug Stops at the waiver';
    finding(w, name, 'waiver.mjs', 1);
    withLock(() => {
      const f = getFinding(name);
      fs.writeFileSync(f.path, setProperties(f.text, { related_item: '[[Beta 0]]', work_item: '[[Beta 1]]', found_commit: base, status: 'queued', reproduced: 'reproduced', decision: 'new work item' }));
    });
    writeItemNote(w, 'Beta 0', { status: 'active', stage: 'merge' }, 'Active');
    const beta = (stage: string): string => writeItemNote(w, 'Beta 1', { status: 'active', stage, stage_state: 'running', slot: 'a', holds: ['slot:a'], doc: '', phase: '', finding: `[[${name}]]`, base_commit: base }, 'Active');
    beta('build');
    const recorded = path.join(w.vault, 'media', 'explore', '2026-12-11', 'waiver.mjs');
    const script = path.join(w.root, 'right.mjs');
    const ask = (...more: string[]): ReturnType<typeof wst> => wst(['replayAgain', name, '--reason', 'it stopped at the waiver', ...more], slot);
    // The recorded script fails on any code, so the finished fix can't be proved with it.
    expect((await runCheck('finding-fixed', parseArgs(['--item', 'Beta 1']))).ok).toBe(false);
    expect((await ask()).out).toMatch(/--script/);
    fs.writeFileSync(script, 'process.exit(1);\n');
    expect((await ask('--script', script)).out).toMatch(/still reproduces on HEAD/);
    fs.writeFileSync(script, 'process.exit(0);\n');
    expect((await ask('--script', script)).out).toMatch(/doesn't reproduce on .*the item's base/);
    expect(fs.readFileSync(recorded, 'utf8')).toBe('process.exit(1);\n');
    fs.writeFileSync(script, `import fs from 'node:fs';\nprocess.exit(fs.existsSync(${JSON.stringify(path.join(slot, 'fixed.txt'))}) ? 0 : 1);\n`);
    beta('fix');
    expect((await ask('--script', script)).out).toMatch(/or the build stage's/);
    beta('build');
    // The world's replay gate doesn't check a commit out, as a repo's does: this one does.
    const note = path.join(w.vault, 'Repos', 'app.md');
    const text = fs.readFileSync(note, 'utf8');
    const line = WIN ? 'node "{replay_script}"' : 'if node "{replay_script}"';
    expect(text).toContain(line);
    fs.writeFileSync(note, text.replace(line, `git -C "${slot}" checkout -q --detach {replay_commit}\n${line}`));
    const branch = w.git(slot, 'rev-parse', 'HEAD').trim();
    const back = (): string => w.git(slot, 'checkout', '-q', '--detach', branch);
    const right = await ask('--script', script);
    back();
    expect(right.code, right.out).toBe(0);
    expect(fs.readFileSync(recorded, 'utf8')).toContain('fixed.txt');
    expect(fs.readFileSync(recorded.replace('.mjs', '.first.mjs'), 'utf8')).toBe('process.exit(1);\n');
    expect(['reproduced', 'status', 'decision'].map((k) => prop(getFinding(name), k))).toEqual(['reproduced', 'queued', 'new work item']);
    const fixed = await runCheck('finding-fixed', parseArgs(['--item', 'Beta 1']));
    expect(fixed.ok, fixed.lines.join(' ')).toBe(true);
  }, 90_000);

  it("runs in the item's own slot, and refuses the default one while another item works there", async () => {
    const w = makeWorld();
    addGates(w);
    finding(w, '2026-12-11 bug Where', 'where.mjs', 1);
    const slot = w.slot('a');
    w.slot('b');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'a', holds: ['slot:a'] }, 'Active');
    writeItemNote(w, 'Beta 2', { status: 'active', stage: 'build', stage_state: 'running', slot: 'b', holds: ['slot:b'] }, 'Active');
    const ask = ['replay', '2026-12-11 bug Where', '--repo', 'app', '--commit', 'HEAD'];
    const outside = await wst(ask, w.root);
    expect(outside.code).toBe(1);
    expect(outside.out).toMatch(/Beta 2 is working in slot b/);
    process.env.WST_ITEM = 'Beta 1';
    try {
      const inside = await wst(ask, slot);
      expect(inside.code, inside.out).toBe(0);
      expect(inside.out).toMatch(/^reproduced$/m);
    } finally {
      process.env.WST_ITEM = '';
    }
  }, 60_000);

  it('a result a fix stage has proved at a commit is not run again; a wrong one is', () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    const ran = path.join(w.root, 'ran.txt');
    const script = path.join(w.root, 'fixed.mjs');
    const write = (exit: number): void => fs.writeFileSync(script, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ran)}, 'x');\nprocess.exit(${exit});\n`);
    const runs = (): number => fs.readFileSync(ran, 'utf8').length;
    write(0);
    expect(replaysGive('not reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(true);
    expect(replaysGive('not reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(true);
    expect(runs()).toBe(1);
    // Wanted the other way, it runs, and a result that isn't wanted is never kept.
    expect(replaysGive('reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(false);
    expect(replaysGive('reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(false);
    expect(runs()).toBe(3);
    // A changed script has proved nothing yet, and nor has another commit.
    write(1);
    expect(replaysGive('not reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(false);
    write(0);
    w.commit(slot, 'x.txt', 'x', 'Another commit');
    expect(replaysGive('not reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(true);
    expect(runs()).toBe(5);
  }, 60_000);

  it("finding-fixed on an item with no change from its base builds once, not twice (12/19, header avatar: 2 hours queued)", async () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    const ran = path.join(w.root, 'ran.txt');
    const script = path.join(w.root, 'avatar.mjs');
    fs.writeFileSync(script, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ran)}, 'x');\nprocess.exit(0);\n`);
    writeItemNote(w, 'Beta 0', { status: 'active', stage: 'breakit' });
    const body = path.join(w.root, 'avatar.md');
    fs.writeFileSync(body, 'The avatar asks and gets a 400.');
    const finding = withLock(() => recordFinding(parseArgs(['--kind', 'bug', '--source', 'explore', '--page', '/', '--element', 'img:avatar', '--title', 'Avatar 400', '--body-file', body, '--replay', script])));
    const base = w.git(slot, 'rev-parse', 'HEAD');
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', slot: 'a', doc: '', phase: '', finding: `[[${finding}]]`, base_commit: base });
    const r = await runCheck('finding-fixed', parseArgs(['--item', 'Beta 1']));
    expect(r.ok).toBe(false);
    expect(r.lines.join(' ')).toMatch(/same code as .*already fixed before the item started/);
    expect(fs.readFileSync(ran, 'utf8').length).toBe(1);
  }, 60_000);

  it('two checks asking for the same replay at once run it once; a stopped one holds nobody up', async () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    const ran = path.join(w.root, 'ran.txt');
    const script = path.join(w.root, 'slow.mjs');
    fs.writeFileSync(script, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ran)}, 'x');\nawait new Promise((r) => setTimeout(r, 2000));\n`);
    const ask = path.join(w.root, 'ask.mts');
    fs.writeFileSync(ask, `import { replaysGive } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'queue.ts')).href)};\nconsole.log('GIVES ' + replaysGive('not reproduced', 'app', [${JSON.stringify(script)}], { commit: 'HEAD', slot: ${JSON.stringify(slot)} })[0].ok);\n`);
    const one = (): Promise<string> => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', ask], { env: process.env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('close', () => resolve(out));
    });
    const both = await Promise.all([one(), one()]);
    for (const out of both) expect(out).toContain('GIVES true');
    expect(fs.readFileSync(ran, 'utf8')).toBe('x');
    // One stopped in the middle left its turn behind: the next takes it.
    const proving = path.join(process.env.WORKSTATION_TOOLS_STATE!, 'queue', 'proving');
    expect(fs.readdirSync(proving)).toEqual([]);
    const key = ['app', w.git(slot, 'rev-parse', 'HEAD^{tree}'), 'reproduced'].join(' ');
    fs.writeFileSync(path.join(proving, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`), JSON.stringify({ pid: 999999, started: 1 }));
    expect(replaysGive('reproduced', 'app', [script], { commit: 'HEAD', slot })[0].ok).toBe(false);
    expect(fs.readdirSync(proving)).toEqual([]);
  }, 60_000);

  it('runs them all in one job, and one that stops loses only its own result', () => {
    const w = makeWorld();
    addGates(w);
    const slot = w.slot('a');
    // A replay gate that takes them together, as knottyyoga's does.
    const runner = path.join(w.root, 'run-all.mjs');
    const jobs = path.join(w.root, 'jobs.txt');
    fs.writeFileSync(runner, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
fs.appendFileSync(${JSON.stringify(jobs)}, 'x');
const all = process.argv[2].split('|');
for (const s of all) {
  if (all.length > 1) console.log('REPLAY SCRIPT ' + s);
  const code = spawnSync(process.execPath, [s]).status;
  console.log(code === 9 ? 'REPLAY error: stopped' : code ? 'REPLAY reproduced' : 'REPLAY not reproduced');
}
`);
    const note = path.join(w.vault, 'Repos', 'app.md');
    const before = fs.readFileSync(note, 'utf8');
    const one = WIN ? /node "\{replay_script\}"\r?\nif errorlevel 1 .*/ : /if node "\{replay_script\}"; .*/;
    expect(before).toMatch(one);
    fs.writeFileSync(note, before.replace(one, () => `node "${runner}" "{replay_scripts}"`));
    const script = (name: string, code: number): string => {
      const file = path.join(w.root, name);
      fs.writeFileSync(file, `// ${name}\nprocess.exit(${code});\n`);
      return file;
    };
    const [bug, fine, other] = [script('bug.mjs', 1), script('fine.mjs', 0), script('other.mjs', 0)];
    expect(replaysGive('not reproduced', 'app', [bug, fine, other], { commit: 'HEAD', slot }).map((r) => r.ok)).toEqual([false, true, true]);
    expect(fs.readFileSync(jobs, 'utf8')).toBe('x');
    // The one that stopped is said, and what the others proved is kept: only it runs again.
    const stops = script('stops.mjs', 9);
    const extra = script('extra.mjs', 0);
    expect(() => replaysGive('not reproduced', 'app', [extra, stops], { commit: 'HEAD', slot })).toThrow(/printed no "REPLAY reproduced"/);
    expect(replaysGive('not reproduced', 'app', [extra, fine], { commit: 'HEAD', slot }).map((r) => r.ok)).toEqual([true, true]);
    expect(fs.readFileSync(jobs, 'utf8')).toBe('xx');
    // Where no result is an answer too, it doesn't stop the others'.
    expect(replaysGive('reproduced', 'app', [bug, stops], { commit: 'HEAD', slot, noResultOk: true }).map((r) => r.ok)).toEqual([true, false]);
  }, 60_000);

  it('records several findings from one command, each with its own result', async () => {
    const w = makeWorld();
    addGates(w);
    finding(w, '2026-12-11 bug One', 'one.mjs', 1);
    finding(w, '2026-12-11 bug Two', 'two.mjs', 0);
    const r = await wst(['replay', '2026-12-11 bug One', '2026-12-11 bug Two', '--repo', 'app'], w.root);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/^2026-12-11 bug One: reproduced$/m);
    expect(r.out).toMatch(/^2026-12-11 bug Two: not reproduced$/m);
    expect(prop(getFinding('2026-12-11 bug One'), 'reproduced')).toBe('reproduced');
    expect(prop(getFinding('2026-12-11 bug Two'), 'status')).toBe('dropped');
  }, 60_000);
});

describe("a gate limited.ts stopped", () => {
  it('says why in its result, and nothing for one that ended by itself', () => {
    expect(stoppedLine('creator_app Windows', 124, 20)).toBe('creator_app Windows: FAILED: stopped after 20 minutes, the limit for one gate');
    expect(stoppedLine('creator_app Windows', 123, 20)).toContain("FAILED: a program crashed and waited on Windows' error box");
    for (const code of [0, 1, 127]) expect(stoppedLine('x', code, 20)).toBe('');
  });
});
