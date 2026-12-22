// The kernel's side of the cloud slots (the cloud design 6.2, 7.1): choosing a cloud slot, its gates' sh blocks
// on the host, a host lost during a gate, the prompt and trace checks with the host's paths, the slot-idle check,
// releasing the slot there, and the tick's resumes and cap notice. The host is the stand-in (testing/cloud-host.ts).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import { separatorAfter } from './criteria.ts';
import type { Criterion } from './criteria.ts';
import { loadWorkflow } from './definitions.ts';
import { fillScript, gateForCloud, loadGates, settingsOnHost, streamSettings } from './gatedefs.ts';
import { toRemote } from './hosts.ts';
import { getItem, getRepo, num, prop } from './items.ts';
import { parseArgs, releaseSlot } from './kernel.ts';
import { outboxPath, toolsDir } from './paths.ts';
import { runGates } from './queue.ts';
import { buildPrompt, writeStreamJson } from './sessions.ts';
import { dispatchAgent } from './state.ts';
import { pushDown } from './sync.ts';
import { cloudTick } from './tick.ts';
import { checkCommand, checkTrace, stageContext } from './validator.ts';
import { makeCloud, useGitBash } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;

beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
});

const busy = (name: string, slot: string): string => writeItemNote(w, name, { status: 'active', stage: 'build', stage_state: 'running', slot, holds: [`slot:${slot}`], branch: `claude/ky/${name.toLowerCase().replace(/\W+/g, '-')}`, base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'Active');
const dispatch = (name: string, ...more: string[]): string[] => dispatchAgent(parseArgs([name, ...more]));
const hostProps = (props: Record<string, string | number | boolean>): void => {
  cloud = makeCloud(w, { props });
};

describe('choosing a cloud slot (design 4.3.1)', () => {
  it("takes this machine's slots first, and the cloud slot only when they're all full", () => {
    writeItemNote(w, 'First', {});
    expect(dispatch('First').join('\n')).toMatch(/in slot a /);
    busy('Busy B', 'b');
    writeItemNote(w, 'Second', {});
    expect(dispatch('Second').join('\n')).toMatch(/in slot f /);
    expect(prop(getItem('Second'), 'slot')).toBe('f');
  });

  it('an item keeps its cloud slot for its next stage, even with a local slot free', () => {
    writeItemNote(w, 'Kept', { holds: ['slot:f'] });
    expect(dispatch('Kept').join('\n')).toMatch(/in slot f /);
  });

  it("refuses the cloud slot for a co-dev item, at the cap, when the host is off, or when it doesn't answer and may not be started", () => {
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    writeItemNote(w, 'Codev', { honuware_branch: 'claude/hw/lib' });
    expect(() => dispatch('Codev')).toThrow(/f \(cloud-1\) can't: it builds on a library branch, and co-dev items stay on this machine/);
    writeItemNote(w, 'Waits', {});
    hostProps({ spent_usd: 200 });
    expect(() => dispatch('Waits')).toThrow(/f \(cloud-1\) can't: The cloud slots have spent about 200\.00 USD of their 200 USD cap/);
    hostProps({ use: 'off' });
    expect(() => dispatch('Waits')).toThrow(/cloud-1 is off/);
    hostProps({ auto_start: false });
    cloud.down();
    expect(() => dispatch('Waits')).toThrow(/doesn't answer, and auto_start is off/);
    // auto_start on: chosen, to be started at dispatch.
    hostProps({ auto_start: true });
    cloud.down();
    expect(dispatch('Waits').join('\n')).toMatch(/in slot f /);
  });

  it('a host with use: first is tried before this machine', () => {
    hostProps({ use: 'first' });
    writeItemNote(w, 'Eager', {});
    expect(dispatch('Eager').join('\n')).toMatch(/in slot f /);
  });

  it('a cloud slot asked for by name says why it can\'t take the item', () => {
    writeItemNote(w, 'Asks', {});
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    // Requested by name: the refusal says why.
    hostProps({ spent_usd: 500 });
    expect(() => dispatch('Asks', '--slot', 'f')).toThrow(/Cloud slot f \(cloud-1\) can't take Asks: The cloud slots have spent/);
  });
});

// ---------------------------------------------------------------- gates

function addGates(): void {
  fs.appendFileSync(path.join(w.vault, 'Repos', 'app.md'), [
    '', '### The gates', '', '| Gate | Result label | Notes |', '|---|---|---|',
    '| `app-linux` | `app Linux` | |', '| `app-win` | `app Windows` | |', '| `app-docs` | `app docs` | |', '| `app-slow` | `app slow` | |', '',
    '#### app-linux', '', '```bat', '@echo off', 'echo [  PASSED  ] 3 tests.', '```', '',
    '```sh', "echo 'built in {repo_folder} with {tools_folder}/queue/linux'", "echo '[  PASSED  ] 3 tests.'", "echo '[==========] 3 tests from 1 test suite ran. (1 ms total)'", '```', '',
    '#### app-win', '', '```bat', '@echo off', 'echo windows', '```', '',
    '#### app-docs', '', '```bat', '@echo off', 'echo docs', '```', '',
    '#### app-slow', '', '```sh', 'sleep 6', "echo '[  PASSED  ] 3 tests.'", '```', '',
  ].join('\n'));
}

/** An item in cloud slot f, its slot on the host, as a dispatch leaves them. */
function cloudItem(name = 'Gated'): { shadow: string; run: string; clone: string } {
  busy('Busy A', 'a');
  busy('Busy B', 'b');
  writeItemNote(w, name, {});
  dispatch(name);
  const item = getItem(name);
  const run = prop(item, 'run');
  const shadow = path.join(w.wt, 'ky', 'f');
  fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ item: name, stage: 'build', host: 'cloud-1', cwd: shadow }));
  writeStreamJson(item, getRepo('app'), 'f');
  pushDown({ run, host: cloud.host(), shadow, item: name, stage: 'build' });
  return { shadow, run, clone: `${cloud.root}/wt/ky/f` };
}

describe("a cloud slot's gates (design 3.5.2, 4.7)", () => {
  it('keep the sh block beside the bat one, run it there, and refuse a gate with only a bat block', () => {
    addGates();
    const c = loadGates();
    const linux = c.gates.get('app-linux')!;
    expect(linux.lang).toBe('bat');
    expect(gateForCloud(linux, 'cloud-1')).toMatchObject({ lang: 'sh', script: expect.stringContaining('built in {repo_folder}') });
    expect(() => gateForCloud(c.gates.get('app-win')!, 'cloud-1')).toThrow(/app-win has only a bat script .* give its "#### app-win" a second, ```sh block/);
    const s = streamSettings(null);
    const filled = fillScript(c, gateForCloud(linux, 'cloud-1'), settingsOnHost(s, (p) => toRemote(cloud.host(), p)), { tools: toRemote(cloud.host(), toolsDir()) });
    expect(filled).toContain(`built in ${cloud.root}/Obsidian/repo with ${cloud.root}/workstation_tools/queue/linux`);
  });

  it('run on the host from the shadow, with the results line here; a host lost during one is given back, with no result', () => {
    addGates();
    useGitBash();
    const { shadow, clone } = cloudItem();
    process.env.WST_ITEM = 'Gated';
    try {
      const lines: string[] = [];
      const [r] = runGates(['app-linux'], { stream: shadow, print: (l) => lines.push(l) });
      expect(r.exitCode, lines.join('\n') + fs.readFileSync(r.log, 'utf8')).toBe(0);
      expect(fs.readFileSync(r.log, 'utf8')).toContain(`built in ${clone} with ${cloud.root}/workstation_tools/queue/linux`);
      expect(lines.join('\n')).toMatch(/queued on cloud-1/);
      const results = fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8');
      expect(results).toContain('\tapp-linux\t0\t');
      expect(results).toContain('\tGated\t');
      // A gate the Windows note has only a bat block for is refused before anything runs.
      expect(() => runGates(['app-docs'], { stream: shadow, print: () => undefined })).toThrow(/app-docs has only a bat script/);

      // Uncommitted work on the host makes the result count for nothing, as here.
      fs.writeFileSync(`${clone}/greeting.txt`, 'changed on the host\n');
      runGates(['app-linux'], { stream: shadow, again: true, print: () => undefined });
      expect(fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8')).toMatch(/uncommitted changes on [0-9a-f]+/);

      // The host goes away during the gate: no result, and the run is given back.
      fs.writeFileSync(`${clone}/greeting.txt`, 'hello\n');
      const before = fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8');
      const item = getItem('Gated');
      fs.writeFileSync(item.path, fs.readFileSync(item.path, 'utf8').replace(/^gate_runs:.*$/m, 'gate_runs: 3'));
      process.env.WST_HOST_LOST_AFTER_MS = '500';
      const down = JSON.stringify(`${cloud.root}.down`);
      spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${down}, 'down'), 1500)`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      const [lost] = runGates(['app-slow'], { stream: shadow, again: true, print: () => undefined });
      expect(lost.line).toMatch(/app slow: FAILED: cloud-1 stopped answering during the gate; it wasn't counted/);
      expect(num(getItem('Gated'), 'gate_runs')).toBe(2);
      expect(fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8')).toBe(before);
      // Down before it starts, the dirty check can't ask the host, and says so.
      expect(() => runGates(['app-linux'], { stream: shadow, again: true, print: () => undefined })).toThrow(/cloud-1/);
    } finally {
      delete process.env.WST_ITEM;
      delete process.env.WST_HOST_LOST_AFTER_MS;
      cloud.up();
    }
  });
});

// ---------------------------------------------------------------- prompts, traces, checks, release

describe("a cloud run's prompt and checks see the host's paths (design 3.3.5, 3.6.10)", () => {
  it("fills the prompt with the host's folders, `/` after a placeholder, and {tools} is the host's workstation_tools", () => {
    const { run } = cloudItem('Prompted');
    const def = loadWorkflow().stages.get('build')!;
    const prompt = buildPrompt(def, getItem('Prompted'), run, {}, cloud.host());
    const local = [w.root, w.root.replace(/\\/g, '/')];
    for (const l of local) expect(prompt.includes(l), `the prompt names ${l}`).toBe(false);
    expect(prompt).toContain(`${cloud.root}/Obsidian/vault/`);
    expect(buildPrompt(def, getItem('Prompted'), run).includes(w.root)).toBe(true);
    expect(separatorAfter('\\', false, '/')).toBe('/');
    expect(separatorAfter('\\', false, '\\')).toBe('\\');
  });

  it("matches a trace against the host's paths in session.jsonl, and asks the host's clone for git status", () => {
    const { run, clone } = cloudItem('Traced');
    const runThere = toRemote(cloud.host(), run);
    fs.writeFileSync(path.join(run, 'session.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: `${runThere}/breakit.md`, content: '**Plan** try it' } }] } }) + '\n');
    process.env.WST_RUN = run;
    try {
      const ctx = stageContext('Traced', 'build');
      const c: Criterion = { id: 'C9', kind: 'trace', hard: true, must: true, only: [], not: [], text: 'a Write of `{run}\\breakit.md` that contains `**Plan**`', line: 1 };
      expect(checkTrace(c, ctx, JSON.parse('[]').concat([{ name: 'Write', input: { file_path: `${runThere}/breakit.md`, content: '**Plan** try it' } }]))).toMatchObject({ ok: true });
      // The shadow here is always clean; the host's clone holds the session's uncommitted work.
      const clean: Criterion = { id: 'C10', kind: 'command', hard: true, must: true, only: [], not: [], text: '`git status --porcelain --untracked-files=no` prints nothing', line: 2 };
      expect(checkCommand(clean, ctx)).toMatchObject({ ok: true });
      fs.writeFileSync(`${clone}/greeting.txt`, 'uncommitted on the host\n');
      expect(checkCommand(clean, ctx)).toMatchObject({ ok: false, why: expect.stringContaining('greeting.txt') });
    } finally {
      delete process.env.WST_RUN;
    }
  });

  it('releasing a cloud slot detaches its clone there, and names uncommitted changes left there', () => {
    const { clone } = cloudItem('Released');
    w.git(clone, 'checkout', '-q', '-b', 'claude/ky/released');
    expect(releaseSlot(getItem('Released')).problem).toBe('');
    expect(spawnSync('git', ['-C', clone, 'symbolic-ref', '-q', 'HEAD']).status).not.toBe(0);
    w.git(clone, 'checkout', '-q', 'claude/ky/released');
    fs.writeFileSync(`${clone}/greeting.txt`, 'left behind\n');
    expect(releaseSlot(getItem('Released')).problem).toBe('uncommitted changes left in cloud slot f on cloud-1');
  });
});

describe("the tick and the cloud slots (design 4.8, 4.9)", () => {
  it('tells Mason once at the cap, and again only for a new cap', () => {
    hostProps({ spent_usd: 250 });
    const state: Record<string, string> = {};
    const at = new Date('2026-12-21T10:00:00');
    expect(cloudTick([], state, at, false, () => undefined)).toEqual(['cloud slots: at the cap; Mason told']);
    expect(cloudTick([], state, at, false, () => undefined)).toEqual([]);
    const told = fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((n) => String(n.key).startsWith('cloud-cap:'));
    expect(told).toHaveLength(1);
    expect(told[0].text).toMatch(/250\.00 USD of their 200 USD cap/);
    hostProps({ spent_usd: 250, cap_usd: 240 });
    expect(cloudTick([], state, at, false, () => undefined)).toEqual(['cloud slots: at the cap; Mason told']);
  });

  it('resumes a stage whose host was lost once the host answers, trying at most every 10 minutes', () => {
    const { run } = cloudItem('Lost');
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ exit: 255, interrupted: true, host_lost: true }));
    const item = getItem('Lost');
    const state: Record<string, string> = {};
    cloud.down();
    const at = new Date();
    expect(cloudTick([item], state, at, false, () => undefined).join('\n')).toMatch(/cloud-1 still doesn't answer/);
    expect(() => dispatch('Lost', '--resume')).toThrow(/ran on cloud-1, which doesn't answer/);
    cloud.up();
    // Within 10 minutes of the last try: not tried again.
    expect(cloudTick([item], state, new Date(at.getTime() + 5 * 60_000), false, () => undefined)).toEqual([]);
    const later = cloudTick([item], state, new Date(at.getTime() + 11 * 60_000), false, () => undefined).join('\n');
    expect(later).toMatch(/resumed Lost's build \(resume 1 of \d+\)/);
    expect(num(getItem('Lost'), 'resumes')).toBe(1);
  });
});
