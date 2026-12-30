// The kernel's side of the cloud slots (the cloud design 6.2, 7.1): choosing a cloud slot, its gates' sh blocks
// on the host, a host lost during a gate, the prompt and trace checks with the host's paths, the slot-idle check,
// releasing the slot there, and the tick's resumes and cap notice. The host is the stand-in (testing/cloud-host.ts).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readClaim } from './claims.ts';
import { refuse } from './closers.ts';
import { separatorAfter } from './criteria.ts';
import type { Criterion } from './criteria.ts';
import { loadWorkflow } from './definitions.ts';
import { fillScript, gateForCloud, loadGates, settingsOnHost, streamSettings } from './gatedefs.ts';
import { HostUnreachable, machineLimits, notStartedLately, readingsFile, toRemote } from './hosts.ts';
import { getItem, getRepo, listItems, num, prop, SLOT_LETTERS } from './items.ts';
import { parseArgs, releaseSlot, writeItem } from './kernel.ts';
import { outboxPath, toolsDir } from './paths.ts';
import { borrowHost, lenders, mayBorrow } from './lend.ts';
import { runGates, runReplays } from './queue.ts';
import { buildPrompt, sessionHost, writeStreamJson } from './sessions.ts';
import { couldUseSlot, dispatchAgent, freeSlotsFor } from './state.ts';
import { pullUp, pushDown } from './sync.ts';
import { remoteBundle, remoteGet, remoteRoom } from './remote.ts';
import { cloudTick, neverStarted, syncFolders } from './tick.ts';
import { checkCommand, checkTrace, stageContext } from './validator.ts';
import { readNote } from './vault.ts';
import { makeCloud, makeHome, useGitBash } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { addLibrary, makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;

beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
});
afterEach(() => {
  delete process.env.WST_SIX_CALLS;
});

/** Both ways of starting a stage (Workflow.md § The six calls), by the setting. */
const WAYS = [['the present way', '0'], ['through the six calls', '2']];

const busy = (name: string, slot: string): string => writeItemNote(w, name, { status: 'active', stage: 'build', stage_state: 'running', slot, holds: [`slot:${slot}`], branch: `claude/ky/${name.toLowerCase().replace(/\W+/g, '-')}`, base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'Active');
const dispatch = (name: string, ...more: string[]): string[] => dispatchAgent(parseArgs([name, ...more]));
/** Takes the host down once the gate has started there: a timer went off while the code was still being sent (the nightly Windows run, 12/23). */
const downOnceStarted = (lines: string[] = []) => (l: string): void => {
  lines.push(l);
  if (l.startsWith(`  on ${cloud.name}: `)) cloud.down();
};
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

  it("keeps this machine's last free slot for a merge where there are three or more (12/24: four builds had them, and a signed-off page couldn't merge)", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^slots:.*$/m, 'slots: 3'));
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    writeItemNote(w, 'Next', {});
    expect(freeSlotsFor(getItem('Next'), listItems())).toEqual(['f']);
    expect(dispatch('Next').join('\n')).toMatch(/in slot f /);
    writeItemNote(w, 'After', {});
    expect(() => dispatch('After')).toThrow(/c is kept for a merge/);
    // One that has the slot already keeps it, and what's signed off may take the last.
    busy('Holder', 'c');
    writeItem(getItem('Holder'), { stage_state: 'pending' });
    expect(freeSlotsFor(getItem('Holder'), listItems())).toEqual(['c']);
    writeItem(getItem('Holder'), { status: 'completed', slot: '', holds: [] });
    writeItemNote(w, 'Signed off', { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true });
    expect(freeSlotsFor(getItem('Signed off'), listItems())).toEqual(['c']);
  });

  it("doesn't keep one while every host is off, as nothing can use a cloud slot instead (12/27: it stood empty while 20 items waited)", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^slots:.*$/m, 'slots: 3'));
    hostProps({ use: 'off' });
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    writeItemNote(w, 'Next', {});
    expect(dispatch('Next').join('\n')).toMatch(/in slot c /);
  });

  it('gives a slot that comes free partway down the line to the first item refused for want of one, and asks only once (12/27)', () => {
    hostProps({ use: 'off' });
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    // Tried in the line's order, which isn't their names': by name, each was sent back to the next one in turn.
    for (const name of ['Zebra', 'Middle', 'Later']) writeItemNote(w, name, {});
    const run = path.join(w.state, 'dispatcher-run');
    fs.mkdirSync(run, { recursive: true });
    const refused = (name: string): string => {
      let why = '';
      try { dispatch(name); } catch (e) { why = (e as Error).message; }
      fs.appendFileSync(path.join(run, 'wst.jsonl'), `${JSON.stringify({ command: 'dispatchAgent', args: [name], code: 1, out: [why] })}\n`);
      return why;
    };
    process.env.WST_RUN = run;
    try {
      expect(refused('Zebra')).toMatch(/^No free slot for Zebra: /);
      expect(refused('Middle')).toMatch(/^No free slot for Middle: /);
      writeItem(getItem('Busy B'), { status: 'completed', stage_state: 'done', slot: '', holds: [] });
      expect(refused('Later')).toMatch(/slot b came free after Zebra was tried\. Try Zebra again now/);
      expect(prop(getItem('Later'), 'status')).toBe('queued');
      // Zebra may be refused for a reason of its own now: Middle is next, and the slot isn't kept for either again.
      expect(refused('Later')).toMatch(/slot b came free after Middle was tried/);
      expect(dispatch('Zebra').join('\n')).toMatch(/in slot b /);
      writeItem(getItem('Zebra'), { status: 'completed', stage_state: 'done', slot: '', holds: [] });
      expect(dispatch('Later').join('\n')).toMatch(/in slot b /);
    } finally {
      delete process.env.WST_RUN;
    }
  });

  it("fills a host's second slot once its first is taken, whatever its letter (12/22: state.md stopped at m, and nothing could start in o)", () => {
    hostProps({ slots: 'app=f t' });
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    busy('Busy F', 'f');
    writeItemNote(w, 'Second there', {});
    expect(dispatch('Second there').join('\n')).toMatch(/in slot t /);
    expect(prop(getItem('Second there'), 'slot')).toBe('t');
    for (const letter of SLOT_LETTERS) writeItem(getItem('Second there'), { slot: letter });
  });

  it('keeps one free slot for an urgent item between stages, and gives another item the next free one on a host (12/22)', () => {
    for (const l of ['a', 'b']) busy(`Busy ${l.toUpperCase()}`, l);
    writeItemNote(w, 'Urgent', { priority: '1 Urgent', status: 'active', stage: 'breakit-fix', stage_state: 'pending', base: 'master' });
    writeItemNote(w, 'Other', { status: 'active', stage: 'breakit-fix', stage_state: 'pending', base: 'master' });
    expect(() => dispatch('Other')).toThrow(/the free slot is kept for Urgent/);
    hostProps({ slots: 'app=f g' });
    expect(dispatch('Other').join('\n')).toMatch(/in slot f /);
  });

  it('an item keeps its cloud slot for its next stage, even with a local slot free', () => {
    writeItemNote(w, 'Kept', { holds: ['slot:f'] });
    expect(dispatch('Kept').join('\n')).toMatch(/in slot f /);
  });

  it("takes a co-dev item, and the library's own, only on a host whose slots name the library", () => {
    addLibrary(w);
    for (const l of ['a', 'b']) busy(`Busy ${l.toUpperCase()}`, l);
    writeItemNote(w, 'Codev', { honuware_branch: 'claude/hw/lib' });
    writeItemNote(w, 'Library item', { repo: '[[server_components]]', project: '[[Honuware]]' });
    expect(freeSlotsFor(getItem('Codev'), listItems())).toEqual([]);
    expect(couldUseSlot(getItem('Codev'), 'f')).toBe(false);
    hostProps({ slots: 'app=f, server_components=f' });
    expect(couldUseSlot(getItem('Codev'), 'f')).toBe(true);
    expect(freeSlotsFor(getItem('Codev'), listItems())).toEqual(['f']);
    expect(dispatch('Codev').join('\n')).toMatch(/in slot f /);
    // One machine, one letter: the library's item can't share it.
    expect(() => dispatch('Library item')).toThrow(/f is Codev's/);
  });

  it("refuses the cloud slot for a co-dev item on a host without the library, at the cap, when the host is off, or when it doesn't answer and may not be started", () => {
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    addLibrary(w);
    writeItemNote(w, 'Codev', { honuware_branch: 'claude/hw/lib' });
    expect(() => dispatch('Codev')).toThrow(/f \(cloud-1\) can't: it builds on a library branch, and cloud-1's slots name none for server_components/);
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

  it.each(WAYS)("goes to the next cloud slot when AWS won't start a host, and tries that host again after 10 minutes (%s)", (_way, setting) => {
    process.env.WST_SIX_CALLS = setting;
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    const second = makeCloud(w, { name: 'cloud-2', letter: 'g' });
    writeItemNote(w, 'Moves on', {});
    cloud.down();
    // Each host loses the first connection that reads a file, so a dispatch names the host it chose and starts nothing.
    for (const c of [cloud, second]) fs.writeFileSync(`${c.root}.drop`, 'remote.ts get');
    process.env.WST_NO_START = '0';
    process.env.WST_FAKE_AWS_FAIL = 'no spot capacity';
    try {
      expect(() => dispatch('Moves on', '--slot', 'f')).toThrow(/can't start in cloud slot f: AWS wouldn't start cloud-1: .*no spot capacity/);
      // Asked for by name, it's refused, and the item is as it was: through the calls, its claim was given back.
      expect(getItem('Moves on').props).toMatchObject({ status: 'queued' });
      expect(prop(getItem('Moves on'), 'run')).toBe('');
      if (setting === '2') expect(readClaim(1)).toMatchObject({ item: 'Moves on', slot: 'f', state: 'given-up', why: expect.stringMatching(/^Moves on can't start in cloud slot f: AWS wouldn't start cloud-1/) });
      expect(() => dispatch('Moves on')).toThrow(/cloud-2 stopped answering while Moves on's files went to it/);
      // Neither host can start: the refusal says so for both, and AWS isn't asked about cloud-1 again.
      second.down();
      expect(() => dispatch('Moves on')).toThrow(/No free slot for Moves on: .*f \(cloud-1\) can't: AWS wouldn't start cloud-1: .*g \(cloud-2\) can't: AWS wouldn't start cloud-2/);
      // Both hosts' stand-ins write to the log of the one made last.
      const starts = fs.readFileSync(second.awsLog, 'utf8').split('\n').filter((l) => l.includes('start-instances') && l.includes(cloud.host().instance));
      expect(starts).toHaveLength(2);
      delete process.env.WST_FAKE_AWS_FAIL;
      const file = path.join(w.state, 'cloud', 'not-started.json');
      const noted = JSON.parse(fs.readFileSync(file, 'utf8'));
      noted['cloud-1'].at = new Date(Date.now() - 11 * 60_000).toISOString();
      fs.writeFileSync(file, JSON.stringify(noted));
      expect(() => dispatch('Moves on')).toThrow(/cloud-1 stopped answering while Moves on's files went to it/);
    } finally {
      process.env.WST_NO_START = '1';
      delete process.env.WST_FAKE_AWS_FAIL;
      for (const c of [cloud, second]) fs.rmSync(`${c.root}.drop`, { force: true });
    }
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
    '| `app-linux` | `app Linux` | |', '| `app-win` | `app Windows` | |', '| `app-docs` | `app docs` | |', '| `app-slow` | `app slow` | |', '| `slow-linux` | `slow Linux` | |', '| `app-cpus` | `app cpus` | |', '| `ky-replay` | `app replay` | |', '',
    '#### app-linux', '', '```bat', '@echo off', 'echo [  PASSED  ] 3 tests.', '```', '',
    '```sh', "echo 'built in {repo_folder} with {tools_folder}/queue/linux'", "echo '[  PASSED  ] 3 tests.'", "echo '[==========] 3 tests from 1 test suite ran. (1 ms total)'", '```', '',
    '#### app-win', '', '```bat', '@echo off', 'echo windows', '```', '',
    '#### app-docs', '', '```bat', '@echo off', 'echo docs', '```', '',
    '#### app-slow', '', '```sh', 'sleep 6', "echo '[  PASSED  ] 3 tests.'", '```', '',
    '#### slow-linux', '', '```sh', 'sleep 6', "echo '[==========] 3 tests from 1 test suite ran. (1 ms total)'", "echo '[  PASSED  ] 3 tests.'", '```', '',
    '#### ky-replay', '', '```bat', '@echo off', 'echo REPLAY reproduced here', '```', '',
    '```sh', 'echo "in {night_slot} at {replay_commit} from {tools_folder}"', 'cd "{night_slot}" && git cat-file -t "{replay_commit}"', 'if node "{replay_script}"; then echo "REPLAY not reproduced"; else echo "REPLAY reproduced"; fi', '```', '',
    '#### app-cpus', '', '```sh', 'echo "cpus {cpus} cpuset {cpuset}"', '```', '',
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

describe("the priority of a slot's gates", () => {
  it("is the item's own, and the first of all for a merge (12/26: a signed-off payment fix at 4 Low waited behind three builds)", () => {
    const priorityAt = (name: string, stage: string): number => {
      writeItemNote(w, name, { priority: '4 Low', status: 'active', stage, slot: 'a' });
      return streamSettings(writeStreamJson(getItem(name), getRepo('app'), 'a')).priority;
    };
    expect(priorityAt('Building', 'build')).toBe(4);
    expect(priorityAt('Merging', 'merge')).toBe(1);
  });
});

describe('the note of an item that starts', () => {
  it("is in Active before its host gets it, so what the session writes there comes back after a tick (12/22: a hand-over written in Queued never did)", () => {
    const { shadow, run } = cloudItem('Queued one');
    const active = path.join(w.vault, 'Active', 'Queued one.md');
    expect(JSON.parse(fs.readFileSync(path.join(run, 'start.json'), 'utf8')).notePath).toBe(active);
    // The session writes at the path its prompt gave it; the tick moves the notes to their folders meanwhile.
    const named = toRemote(cloud.host(), JSON.parse(fs.readFileSync(path.join(run, 'start.json'), 'utf8')).notePath);
    fs.appendFileSync(named, '\nWritten on the host.\n');
    syncFolders();
    pullUp({ run, host: cloud.host(), shadow, item: 'Queued one', stage: 'build' });
    expect(getItem('Queued one').text).toContain('Written on the host.');
  });
});

describe('a host with slots of two apps', () => {
  /** CommunityFinder beside the world's app: the template's own repo note, on a checkout of its own. */
  function addCommunityFinder(): void {
    const folder = path.join(w.root, 'communityfinder');
    w.git(w.root, 'init', '--quiet', '--initial-branch=master', folder);
    w.commit(folder, 'greeting.txt', 'hello from cf\n', 'start');
    const remote = path.join(w.root, 'communityfinder.git');
    w.git(w.root, 'init', '--quiet', '--bare', '--initial-branch=master', remote);
    w.git(folder, 'remote', 'add', 'origin', remote);
    w.git(folder, 'push', '--quiet', 'origin', 'master');
    fs.writeFileSync(path.join(w.vault, 'Projects', 'CommunityFinder.md'), '---\nfileClass: Project\nshort_name: cf\ndescription: test\npriority: 3 Normal\nrank: 3\nstate: active\n---\n# CommunityFinder\n');
    const template = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'Repos', 'communityfinder.md'), 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(w.vault, 'Repos', 'communityfinder.md'), template.replace(/^folder: .*$/m, `folder: ${JSON.stringify(folder)}`));
  }
  const cfItem = (name: string, props: Record<string, unknown> = {}): string => writeItemNote(w, name, { repo: '[[communityfinder]]', project: '[[CommunityFinder]]', ...props });

  beforeEach(() => {
    addLibrary(w, ['app', 'communityfinder']);
    addCommunityFinder();
    hostProps({ slots: 'app=f, communityfinder=f, server_components=f' });
    for (const l of ['a', 'b']) busy(`Busy ${l.toUpperCase()}`, l);
  });

  it("gives a CommunityFinder item that host's slot, with its own folder, ports, database and volumes", () => {
    cfItem('Events');
    expect(dispatch('Events').join('\n')).toMatch(/in slot f /);
    const item = getItem('Events');
    expect(sessionHost(item)?.name).toBe('cloud-1');
    const stream = JSON.parse(fs.readFileSync(writeStreamJson(item, getRepo('communityfinder'), 'f'), 'utf8'));
    expect(stream).toMatchObject({
      repo: 'communityfinder', slot: 'f', repos: { communityfinder: path.join(w.wt, 'cf', 'f') }, server: { port: 18681, database: 'stream_cf_f' },
      linuxVolumes: { 'communityfinder-pinned': 'communityfinder-linux-build-pinned-f' },
    });
    expect(toRemote(cloud.host(), stream.repos.communityfinder)).toBe(`${cloud.root}/wt/cf/f`);
    pushDown({ run: prop(item, 'run'), host: cloud.host(), shadow: path.join(w.wt, 'cf', 'f'), item: 'Events', stage: 'build' });
    expect(fs.readFileSync(`${cloud.root}/wt/cf/f/greeting.txt`, 'utf8')).toBe('hello from cf\n');
    expect(fs.existsSync(`${cloud.root}/wt/ky/f`)).toBe(false);
  });

  it("gives an item that builds on a library branch the slot's own volume for the library's gate too, and another item none (12/23: VAMP 25's hw-linux linked another branch's libraries)", () => {
    const lib = path.join(w.vault, 'Repos', 'server_components.md');
    fs.writeFileSync(lib, fs.readFileSync(lib, 'utf8').replace(/^slots: (.*)$/m, 'slots: $1\nlinux_volumes:\n  - honuware'));
    cfItem('Codev', { honuware_branch: 'claude/hw/lib' });
    const codev = streamSettings(writeStreamJson(getItem('Codev'), getRepo('communityfinder'), 'f'));
    expect(codev.volumes).toMatchObject({ honuware: 'honuware-linux-build-f', 'communityfinder-codev': 'communityfinder-linux-build-f' });
    cfItem('Alone');
    expect(JSON.parse(fs.readFileSync(writeStreamJson(getItem('Alone'), getRepo('communityfinder'), 'b'), 'utf8')).linuxVolumes).not.toHaveProperty('honuware');
  });

  it("gives the other app's item the same slot when it's free, and never both at once, so they can't share its server_components clone", () => {
    cfItem('Events', { honuware_branch: 'claude/hw/lib' });
    writeItemNote(w, 'Payroll', { honuware_branch: 'claude/hw/lib' });
    writeItemNote(w, 'Library item', { repo: '[[server_components]]', project: '[[Honuware]]' });
    for (const name of ['Events', 'Payroll', 'Library item']) expect(freeSlotsFor(getItem(name), listItems()), name).toEqual(['f']);
    expect(dispatch('Payroll').join('\n')).toMatch(/in slot f /);
    for (const name of ['Events', 'Library item']) {
      expect(freeSlotsFor(getItem(name), listItems()), name).toEqual([]);
      expect(() => dispatch(name), name).toThrow(/f is Payroll's/);
    }
    writeItem(getItem('Payroll'), { status: 'completed', slot: '', holds: [] });
    expect(dispatch('Events').join('\n')).toMatch(/in slot f /);
  });

  it('keeps the cap, use: off and use: first as they were, for either app', () => {
    cfItem('Events');
    const slots = 'app=f, communityfinder=f, server_components=f';
    hostProps({ slots, spent_usd: 200 });
    expect(() => dispatch('Events')).toThrow(/of their 200 USD cap/);
    hostProps({ slots, use: 'off' });
    expect(() => dispatch('Events')).toThrow(/cloud-1 is off/);
    for (const name of ['Busy A', 'Busy B']) writeItem(getItem(name), { status: 'completed', slot: '', holds: [] });
    hostProps({ slots, use: 'when-local-full' });
    expect(freeSlotsFor(getItem('Events'), listItems())).toEqual(['a', 'b', 'f']);
    hostProps({ slots, use: 'first' });
    expect(dispatch('Events').join('\n')).toMatch(/in slot f /);
  });

  it("the template's gates run on a host, and its image is built again there when its Dockerfile changes", () => {
    const c = loadGates();
    for (const name of ['cf-linux', 'cf-ui-linux']) {
      const gate = c.gates.get(name)!;
      const there = gateForCloud(gate, 'cloud-1');
      expect(there.lang).toBe('sh');
      // The same command as here, without cmd's first line.
      expect(there.script.trim()).toBe(gate.script.replace(/^@echo off\r?\n/, '').trim());
    }
    expect(readNote(path.join(w.vault, 'Repos', 'communityfinder.md')).props.cloud_images).toBe('communityfinder_build:latest=server/docker/Dockerfile');
  });

  it("a local slot's gate with only a bat script stays here, though a host has a slot of its repo", () => {
    const settings = { ...streamSettings(null), name: 'a', repo: 'communityfinder', repos: { communityfinder: path.join(w.wt, 'cf', 'a') } };
    const gate = loadGates().gates.get('cf-linux')!;
    expect(mayBorrow(gate, settings)).toBe(true);
    const said: string[] = [];
    expect(borrowHost({ ...gate, sh: undefined }, settings, (l) => said.push(l))).toBeUndefined();
    expect(said).toEqual([]);
  });
});

describe("a host lends its CPUs to this machine's slots (12/22)", () => {
  const start = (): { slot: string; there: string } => {
    addGates();
    useGitBash();
    writeItemNote(w, 'Local', {});
    dispatch('Local', '--slot', 'a');
    const slot = path.join(w.wt, 'ky', 'a');
    // The host's own slot, as cloudSetup makes it: the borrowed checkout is cloned from it.
    if (!fs.existsSync(`${cloud.root}/wt/ky/f`)) w.git(w.repo, 'clone', '-q', w.repo, `${cloud.root}/wt/ky/f`);
    writeStreamJson(getItem('Local'), getRepo('app'), 'a');
    return { slot, there: `${cloud.root}/wt/ky/a` };
  };
  const results = (): string => fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8');

  it('runs a local slot\'s Linux gate there, on the worktree as it stands, and changes nothing in it', () => {
    const { slot, there } = start();
    const lines: string[] = [];
    const gate = (): string => fs.readFileSync(runGates(['app-linux'], { stream: slot, again: true, print: (l) => lines.push(l) })[0].log, 'utf8');
    expect(gate(), lines.join('\n')).toContain(`built in ${there} with ${cloud.root}/workstation_tools/queue/linux`);
    expect(lines.join('\n')).toMatch(/app Linux for a: queued on cloud-1/);
    expect(results()).toMatch(/\ta\tapp-linux\t0\t/);
    expect(w.git(there, 'rev-parse', 'HEAD')).toBe(w.git(slot, 'rev-parse', 'HEAD'));

    // Changed, new and staged files go too; the slot's index, HEAD and files stay as they were.
    fs.writeFileSync(path.join(slot, 'greeting.txt'), 'changed here\n');
    fs.writeFileSync(path.join(slot, 'new.txt'), 'new\n');
    const before = [w.git(slot, 'status', '--porcelain'), w.git(slot, 'rev-parse', 'HEAD')];
    gate();
    expect([w.git(slot, 'status', '--porcelain'), w.git(slot, 'rev-parse', 'HEAD')]).toEqual(before);
    expect(fs.readFileSync(`${there}/greeting.txt`, 'utf8')).toBe('changed here\n');
    expect(fs.existsSync(`${there}/new.txt`)).toBe(true);
    expect(results()).toMatch(/uncommitted changes on [0-9a-f]+/);

    // What's gone here goes there as well: nothing of an earlier gate is left to build.
    fs.rmSync(path.join(slot, 'new.txt'));
    w.git(slot, 'checkout', '--', 'greeting.txt');
    gate();
    expect(fs.existsSync(`${there}/new.txt`)).toBe(false);
    expect(fs.readFileSync(`${there}/greeting.txt`, 'utf8')).toBe(fs.readFileSync(path.join(slot, 'greeting.txt'), 'utf8'));
  });

  it("makes the checkout there when the host has no slot of that repo yet (honuware's is made at its first co-dev item)", () => {
    const { slot, there } = start();
    fs.rmSync(`${cloud.root}/wt/ky/f`, { recursive: true, force: true });
    const [r] = runGates(['app-linux'], { stream: slot, again: true, print: () => undefined });
    expect(fs.readFileSync(r.log, 'utf8')).toContain(`built in ${there} with`);
    expect(w.git(there, 'rev-parse', 'HEAD')).toBe(w.git(slot, 'rev-parse', 'HEAD'));
  });

  it("runs here when no host answers, and when the host is lost during it", () => {
    const { slot } = start();
    const lines: string[] = [];
    process.env.WST_HOST_LOST_AFTER_MS = '500';
    try {
      const [r] = runGates(['slow-linux'], { stream: slot, again: true, print: downOnceStarted(lines) });
      expect(r.exitCode, lines.join('\n')).toBe(0);
      expect(lines.join('\n')).toMatch(/cloud-1 stopped answering during the gate: it runs on this machine instead/);
      lines.length = 0;
      runGates(['slow-linux'], { stream: slot, again: true, print: (l) => lines.push(l) });
      expect(lines.join('\n')).not.toMatch(/cloud-1/);
    } finally {
      delete process.env.WST_HOST_LOST_AFTER_MS;
      fs.rmSync(`${cloud.root}.down`, { force: true });
    }
  }, 60_000);

  it("goes to a host with room when its own host's lanes are full, and to its own when none has any (12/26: 40 minutes behind three builds, with the other host free)", () => {
    const { slot } = start();
    const second = makeCloud(w, { name: 'cloud-2', letter: 'g' });
    w.git(w.repo, 'clone', '-q', w.repo, `${second.root}/wt/ky/g`);
    const fill = (root: string): void => {
      const dir = `${root}/wst-state/queue`;
      fs.mkdirSync(dir, { recursive: true });
      for (const lane of ['running.json', 'running-2.json']) fs.writeFileSync(`${dir}/${lane}`, JSON.stringify({ job: 'cs-app-linux', stream: 'g', priority: 2, pid: process.pid, since: new Date().toISOString() }));
    };
    const settings = { ...streamSettings(null), name: 'a', repo: 'app', repos: { app: slot } };
    const gate = loadGates().gates.get('app-linux')!;
    const said: string[] = [];
    const chosen = (): string | undefined => borrowHost(gate, settings, (l) => said.push(l))?.name;
    expect(chosen()).toBe('cloud-1');
    expect(said).toEqual([]);
    fill(cloud.root);
    expect(chosen()).toBe('cloud-2');
    expect(said).toEqual(["cloud-1 has no room now: a's gate goes to cloud-2."]);
    fill(second.root);
    expect(chosen()).toBe('cloud-1');
  }, 60_000);

  it('only for a slot\'s own Linux gates, each letter from another host, and never past the cap', () => {
    const settings = { ...streamSettings(null), name: 'a', repos: { app: path.join(w.wt, 'ky', 'a') } };
    const gate = { name: 'app-linux', repo: 'app', night: null };
    expect(mayBorrow(gate, settings)).toBe(true);
    expect(mayBorrow({ ...gate, name: 'app-win' }, settings)).toBe(false);
    expect(mayBorrow(gate, { ...settings, name: 'dev' })).toBe(false);
    expect(mayBorrow(gate, { ...settings, repos: { app: w.repo } })).toBe(false);
    const second = makeCloud(w, { name: 'cloud-2', letter: 'g' });
    try {
      expect(lenders('a', ['app']).map((h) => h.name)).toEqual(['cloud-1', 'cloud-2']);
      expect(lenders('b', ['app']).map((h) => h.name)).toEqual(['cloud-2', 'cloud-1']);
      expect(lenders('a', ['app', 'nothing-there'])).toEqual([]);
      hostProps({ spent_usd: 500 });
      expect(lenders('a', ['app'])).toEqual([]);
    } finally {
      fs.rmSync(`${second.root}.drop`, { force: true });
    }
  });
});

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

  it("ask docker for no more CPUs than the host has (12/22: a c7i.2xlarge has 8, and --cpuset-cpus=0-11 was refused)", () => {
    addGates();
    useGitBash();
    const c = loadGates();
    const s = streamSettings(null);
    const gate = gateForCloud(c.gates.get('app-cpus')!, 'cloud-1');
    const filled = fillScript(c, gate, settingsOnHost(s, (p) => toRemote(cloud.host(), p)), { tools: toRemote(cloud.host(), toolsDir()), onHost: true });
    expect(filled).not.toContain('0-11');
    const out = spawnSync('bash', ['-c', filled.replace(/\$\(nproc\)/g, '8')], { encoding: 'utf8' }).stdout;
    expect(out.trim()).toBe('cpus 8 cpuset 0-7');
    const many = spawnSync('bash', ['-c', filled.replace(/\$\(nproc\)/g, '16')], { encoding: 'utf8' }).stdout;
    expect(many.trim()).toBe('cpus 12 cpuset 0-11');
    expect(fillScript(c, gate, s)).toContain('cpus 12 cpuset 0-11');
  });

  it("replays run on the host too, on the commit asked for, with the script's helpers and the host's paths (12/22)", () => {
    addGates();
    useGitBash();
    const { shadow, clone } = cloudItem();
    // A commit the host has never seen, and a script that imports a helper and names this machine's slot.
    const commit = w.commit(w.repo, 'later.txt', 'later\n', 'only here');
    const dir = path.join(w.vault, 'media', 'Gated', 'breakit');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib.mjs'), `import fs from 'node:fs';\nexport const there = () => fs.existsSync(${JSON.stringify(path.join(shadow, 'stream.json'))});\nexport const slot = ${JSON.stringify(shadow)};\n`);
    const script = (name: string, code: string): string => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, `import { slot, there } from './lib.mjs';\nconsole.log('slot', slot);\nprocess.exit(there() ? ${code} : 9);\n`);
      return f;
    };
    const fixed = script('fixed.mjs', '0');
    const before = fs.readFileSync(fixed, 'utf8');
    const [ok, bug] = runReplays('app', [fixed, script('bug.mjs', '1')], { commit, slot: shadow });
    const log = fs.readFileSync(ok.log, 'utf8');
    expect(ok.line, log).toBe('not reproduced');
    expect(bug.line).toBe('reproduced');
    expect(log).toContain(`in ${clone} at ${commit} from ${cloud.root}/workstation_tools`);
    expect(log).toMatch(/^commit\r?$/m);
    expect(log).toContain(`slot ${clone}`);
    // The originals, and the host's media folder, stay as they were.
    expect(fs.readFileSync(fixed, 'utf8')).toBe(before);
    expect(fs.existsSync(`${cloud.root}/Obsidian/vault/media/Gated/breakit/fixed.mjs`)).toBe(false);
    expect(() => runReplays('app', [fixed], { commit: 'f'.repeat(40), slot: shadow })).toThrow(/didn't reach cloud-1/);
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
      const [lost] = runGates(['app-slow'], { stream: shadow, again: true, print: downOnceStarted() });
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

  it("asks git status once more when the connection drops, and counts no attempt when the host doesn't answer (12/23)", () => {
    const { run, clone } = cloudItem('Asked');
    process.env.WST_RUN = run;
    const calls = `${cloud.root}.calls`;
    try {
      const ctx = stageContext('Asked', 'build');
      const clean: Criterion = { id: 'C2', kind: 'command', hard: true, must: true, only: [], not: [], text: '`git status --porcelain --untracked-files=no` prints nothing', line: 1 };
      fs.writeFileSync(`${cloud.root}.drop-once`, 'status --porcelain');
      fs.writeFileSync(calls, '');
      expect(checkCommand(clean, ctx)).toEqual({ id: 'C2', kind: 'command', ok: true, why: '' });
      const asked = fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('status --porcelain'));
      expect(asked).toHaveLength(2);
      for (const a of asked) expect(a).toContain('ServerAliveCountMax=3');

      fs.writeFileSync(`${cloud.root}.drop`, 'status --porcelain');
      const lost = checkCommand(clean, ctx);
      expect(lost).toMatchObject({ ok: false, lost: true, why: expect.stringContaining("cloud-1 didn't answer") });
      const refused = (...verdicts: (typeof lost)[]) => () => refuse('Asked', 'requestReview', { verdicts, ownership: [], judgesPending: [] }, { stage: 'build', run });
      expect(refused(lost)).toThrow(/no attempt counted[\s\S]*Call it again/);
      expect(num(getItem('Asked'), 'attempts')).toBe(0);
      fs.rmSync(`${cloud.root}.drop`);

      // Uncommitted work still counts, beside a lost check too.
      fs.writeFileSync(`${clone}/greeting.txt`, 'uncommitted on the host\n');
      const dirty = checkCommand(clean, ctx);
      expect(dirty.lost).toBeUndefined();
      expect(refused(lost, dirty)).toThrow(/attempt 1 of 3/);
      expect(num(getItem('Asked'), 'attempts')).toBe(1);
    } finally {
      delete process.env.WST_RUN;
      for (const f of ['.drop', '.drop-once', '.calls']) fs.rmSync(`${cloud.root}${f}`, { force: true });
    }
  });

  it('a closer that comes back after its item went on to another run counts nothing against that one (12/23)', () => {
    const { run } = cloudItem('Moved on');
    const v = { verdicts: [{ id: 'C2', kind: 'command' as const, ok: false, why: 'not met' }], ownership: [], judgesPending: [] };
    writeItem(getItem('Moved on'), { run: `${run}-later` });
    expect(() => refuse('Moved on', 'requestReview', v, { stage: 'build', run })).toThrow(/changed while its criteria were checked/);
    expect(num(getItem('Moved on'), 'attempts')).toBe(0);
  });

  it("a dropped connection gets one more try; a host that drops it twice doesn't answer", () => {
    const { clone } = cloudItem('Dropped');
    const head = `${clone}/.git/HEAD`;
    fs.writeFileSync(`${cloud.root}.drop-once`, 'remote.ts get');
    expect(remoteGet(cloud.host(), [head]).get(head)).toMatch(/^ref: |^[0-9a-f]{40}/);
    expect(fs.existsSync(`${cloud.root}.drop-once`)).toBe(false);
    fs.writeFileSync(`${cloud.root}.drop`, 'remote.ts get');
    try {
      expect(() => remoteGet(cloud.host(), [head])).toThrow(HostUnreachable);
      expect(() => remoteGet(cloud.host(), [head])).toThrow(/remote\.ts get on cloud-1 exited 255 twice/);
    } finally {
      fs.rmSync(`${cloud.root}.drop`, { force: true });
    }
  });

  it('gives a dead connection up early when it copies files, on both tries (12/23: 5 minutes with the lock held)', () => {
    const { clone } = cloudItem('Early');
    const calls = `${cloud.root}.calls`;
    fs.writeFileSync(calls, '');
    fs.writeFileSync(`${cloud.root}.drop-once`, 'remote.ts get');
    try {
      remoteGet(cloud.host(), [`${clone}/.git/HEAD`]);
      const gets = fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('remote.ts get'));
      expect(gets).toHaveLength(2);
      for (const g of gets) expect(g).toContain('ServerAliveCountMax=3');
    } finally {
      fs.rmSync(calls, { force: true });
      fs.rmSync(`${cloud.root}.drop-once`, { force: true });
    }
  });

  it('waits for ssh alone, not for a helper it leaves behind (12/23: the tick stood still for 20 minutes)', () => {
    const { clone } = cloudItem('Lingering');
    const linger = `${cloud.root}.linger`;
    const from = Date.now();
    try {
      fs.writeFileSync(linger, 'remote.ts');
      expect(() => remoteGet(cloud.host(), [`${clone}/.git/HEAD`])).toThrow(HostUnreachable);
      expect(() => remoteBundle(cloud.host(), { roots: [], have: {}, skip: [] } as unknown as Parameters<typeof remoteBundle>[1])).toThrow(/bundle on cloud-1 exited 255/);
    } finally {
      fs.rmSync(linger, { force: true });
    }
    expect(Date.now() - from).toBeLessThan(10_000);
  });

  it.each(WAYS)("a host that stops answering while a stage's files go down counts no attempt, and gives the slot back (%s)", (_way, setting) => {
    process.env.WST_SIX_CALLS = setting;
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    writeItemNote(w, 'Mid-dispatch', {});
    // The host answers the slot check, the git pushes and the files, then loses every connection that reads a file.
    fs.writeFileSync(`${cloud.root}.drop`, 'remote.ts get');
    // Sessions start here (should the dispatch get that far, a stand-in claude that does nothing runs).
    const noop = path.join(w.root, 'noop-claude.mjs');
    fs.writeFileSync(noop, 'process.exit(0);\n');
    process.env.WST_CLAUDE = noop;
    process.env.WST_NO_START = '0';
    try {
      expect(() => dispatch('Mid-dispatch')).toThrow(/cloud-1 stopped answering while Mid-dispatch's files went to it .*No attempt counted: its build waits for a slot again/);
    } finally {
      process.env.WST_NO_START = '1';
      delete process.env.WST_CLAUDE;
      fs.rmSync(`${cloud.root}.drop`, { force: true });
    }
    const after = getItem('Mid-dispatch');
    expect([prop(after, 'stage_state'), prop(after, 'slot'), num(after, 'attempts')]).toEqual(['pending', '', 0]);
    expect(String(after.props.holds ?? '')).not.toMatch(/slot:f/);
    // And the next dispatch takes it again.
    expect(dispatch('Mid-dispatch').join('\n')).toMatch(/in slot f /);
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
    expect(cloudTick([], state, at, false, () => undefined)).toEqual(['cloud slots: at the cap; the owner told']);
    expect(cloudTick([], state, at, false, () => undefined)).toEqual([]);
    const told = fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((n) => String(n.key).startsWith('cloud-cap:'));
    expect(told).toHaveLength(1);
    expect(told[0].text).toMatch(/250\.00 USD of their 200 USD cap/);
    hostProps({ spent_usd: 250, cap_usd: 240 });
    expect(cloudTick([], state, at, false, () => undefined)).toEqual(['cloud slots: at the cap; the owner told']);
  });

  it("gives back the slot of a stage whose session never started, after 15 minutes, with no attempt counted", () => {
    busy('Busy A', 'a');
    busy('Busy B', 'b');
    writeItemNote(w, 'Unstarted', {});
    dispatch('Unstarted');
    const run = prop(getItem('Unstarted'), 'run');
    expect(prop(getItem('Unstarted'), 'slot')).toBe('f');
    expect(fs.existsSync(path.join(run, 'session.json'))).toBe(false);
    // Just dispatched: its session may still be starting (a cloud slot's files take a while to go down).
    expect(neverStarted(new Date(), false)).toEqual([]);
    const old = new Date(Date.now() - 20 * 60_000);
    fs.utimesSync(path.join(run, 'start.json'), old, old);
    expect(neverStarted(new Date(), true).join('\n')).toMatch(/would put Unstarted's build back in line/);
    expect(prop(getItem('Unstarted'), 'slot')).toBe('f');
    expect(neverStarted(new Date(), false).join('\n')).toMatch(/Unstarted: its build session never started; back in line, slot f given back, no attempt counted/);
    const after = getItem('Unstarted');
    expect([prop(after, 'stage_state'), prop(after, 'slot'), num(after, 'attempts')]).toEqual(['pending', '', 0]);
    expect(String(after.props.holds ?? '')).not.toMatch(/slot:f/);
    // Dispatched again, its session starts this time (session.json): it is left alone however old the dispatch.
    expect(dispatch('Unstarted').join('\n')).toMatch(/in slot f /);
    const again = prop(getItem('Unstarted'), 'run');
    fs.writeFileSync(path.join(again, 'session.json'), JSON.stringify({ item: 'Unstarted', stage: 'build', host: 'cloud-1', cwd: path.join(w.wt, 'ky', 'f') }));
    fs.utimesSync(path.join(again, 'start.json'), old, old);
    expect(neverStarted(new Date(), false)).toEqual([]);
    expect(prop(getItem('Unstarted'), 'slot')).toBe('f');
  });

  it('starts a lost host again and resumes its stage, trying at most every 10 minutes', () => {
    const { run } = cloudItem('Lost');
    fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ exit: 255, interrupted: true, host_lost: true }));
    const item = getItem('Lost');
    const state: Record<string, string> = {};
    cloud.down();
    const at = new Date();
    process.env.WST_FAKE_AWS_FAIL = 'no spot capacity';
    try {
      expect(cloudTick([item], state, at, false, () => undefined).join('\n')).toMatch(/cloud-1 still doesn't answer \(AWS wouldn't start cloud-1: .*no spot capacity\); tried again in 10 minutes/);
    } finally {
      delete process.env.WST_FAKE_AWS_FAIL;
    }
    expect(() => dispatch('Lost', '--resume')).toThrow(/ran on cloud-1, which doesn't answer/);
    // Within 10 minutes of the last try: not tried again.
    expect(cloudTick([item], state, new Date(at.getTime() + 5 * 60_000), false, () => undefined)).toEqual([]);
    const later = cloudTick([item], state, new Date(at.getTime() + 11 * 60_000), false, () => undefined).join('\n');
    expect(later).toMatch(/resumed Lost's build \(resume 1 of \d+\)/);
    expect(num(getItem('Lost'), 'resumes')).toBe(1);
  });
});

describe('a machine at home', () => {
  let home: Cloud;
  beforeEach(() => {
    fs.rmSync(path.join(w.vault, 'Hosts', 'cloud-1.md'));   // each test that wants an AWS host makes it
    home = makeHome(w);
  });
  const notices = (start: string): { key: string; text: string }[] => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((n) => String(n.key).startsWith(start)) : []);

  it("is filled before this PC's slots with `use: first`, and after them with `use: when-local-full`", () => {
    writeItemNote(w, 'One', {});
    expect(dispatch('One').join('\n')).toMatch(/in slot n /);
    writeItemNote(w, 'Two', {});
    expect(dispatch('Two').join('\n')).toMatch(/in slot a /);   // only once it's full
    writeItem(getItem('One'), { status: 'completed', stage_state: 'done', slot: '', holds: [] });
    home = makeHome(w, { props: { use: 'when-local-full' } });
    writeItemNote(w, 'Three', {});
    expect(dispatch('Three').join('\n')).toMatch(/in slot b /);
    writeItemNote(w, 'Four', {});
    expect(dispatch('Four').join('\n')).toMatch(/in slot n /);
  });

  it('is used when the cloud cap is reached, and lends its processors then too, before any AWS host does', () => {
    makeCloud(w, { props: { use: 'first' } });
    expect(lenders('a', ['app']).map((h) => h.name)).toEqual(['build-1', 'cloud-1']);
    expect(lenders('b', ['app']).map((h) => h.name)).toEqual(['build-1', 'cloud-1']);
    makeCloud(w, { props: { spent_usd: 500, use: 'first' } });
    expect(lenders('a', ['app']).map((h) => h.name)).toEqual(['build-1']);
    writeItemNote(w, 'Past the cap', {});
    expect(dispatch('Past the cap').join('\n')).toMatch(/in slot n /);
    // With it full, the capped cloud slot is still refused.
    for (const l of ['a', 'b']) busy(`Busy ${l.toUpperCase()}`, l);
    writeItemNote(w, 'Waits', {});
    expect(() => dispatch('Waits')).toThrow(/f \(cloud-1\) can't: The cloud slots have spent/);
    expect(fs.existsSync(home.awsLog)).toBe(false);
  });

  it("with only machines at home, there is no cap to tell Mason of", () => {
    expect(cloudTick([], {}, new Date(), false, () => undefined)).toEqual([]);
    expect(notices('')).toEqual([]);
  });

  it('is passed over when it does not answer: said once, and used again when it answers', () => {
    const state: Parameters<typeof cloudTick>[1] = {};
    const at = new Date();
    const tickAt = (minutes: number): string[] => cloudTick([], state, new Date(at.getTime() + minutes * 60_000), false, () => undefined);
    const readings = (): { at: string; freeGb: number }[] => fs.readFileSync(readingsFile(home.host()), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(tickAt(0)).toEqual([]);
    expect(readings()).toEqual([expect.objectContaining({ at: at.toISOString(), freeGb: expect.any(Number) })]);   // each tick keeps one
    home.down();
    expect(tickAt(1)).toEqual(["build-1 doesn't answer; the owner told"]);
    expect(tickAt(2)).toEqual([]);
    expect(readings()).toHaveLength(1);
    expect(notices('host-down:')).toEqual([expect.objectContaining({ text: "build-1 doesn't answer: it's off, or this PC can't reach it. The queue goes on with this PC's slots, and uses build-1 again once it answers." })]);

    writeItemNote(w, 'Goes on', {});
    expect(freeSlotsFor(getItem('Goes on'), listItems())).toEqual(['a', 'b']);
    expect(dispatch('Goes on').join('\n')).toMatch(/in slot a /);
    expect(lenders('a', ['app'])).toEqual([]);

    home.up();
    expect(tickAt(3)).toEqual(["build-1 answers again: it's used again"]);
    expect(readings()).toHaveLength(2);
    expect(notStartedLately(home.host())).toBe('');
    writeItemNote(w, 'Back', {});
    expect(dispatch('Back').join('\n')).toMatch(/in slot n /);
    // It goes a second time: that's news again.
    home.down();
    tickAt(4);
    expect(notices('host-down:')).toHaveLength(2);
    expect(fs.existsSync(home.awsLog)).toBe(false);
  });

  it("isn't asked when it's off in its note, not set up, or in a dry run", () => {
    fs.writeFileSync(`${home.root}.calls`, '');
    const calls = (): string => fs.readFileSync(`${home.root}.calls`, 'utf8');
    cloudTick([], {}, new Date(), true, () => undefined);
    expect(calls()).toBe('');
    for (const props of [{ use: 'off' }, { set_up: '' }] as Record<string, string>[]) {
      const other = makeHome(w, { props });
      fs.writeFileSync(`${other.root}.calls`, '');
      other.down();
      expect(cloudTick([], {}, new Date(), false, () => undefined)).toEqual([]);
      expect(fs.readFileSync(`${other.root}.calls`, 'utf8')).toBe('');
    }
  });

  it('found off at the dispatch itself, before a tick has seen it: the item goes to the next slot, and no attempt counts', () => {
    for (const l of ['a', 'b']) busy(`Busy ${l.toUpperCase()}`, l);
    writeItemNote(w, 'Moves on', {});
    home.down();
    process.env.WST_NO_START = '0';
    try {
      expect(() => dispatch('Moves on', '--slot', 'n')).toThrow("Moves on can't start in slot n on build-1: build-1 doesn't answer: it's off, or this PC can't reach it.");
      expect(() => dispatch('Moves on')).toThrow(/No free slot for Moves on: .*n \(build-1\) can't: build-1 doesn't answer: it's off, or this PC can't reach it\.$/);
    } finally {
      process.env.WST_NO_START = '1';
    }
    expect(num(getItem('Moves on'), 'attempts')).toBe(0);
    expect(fs.existsSync(home.awsLog)).toBe(false);
  });

  it("keeps this PC's last free slot for a merge only while it answers", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^slots:.*$/m, 'slots: 3'));
    writeItemNote(w, 'Next', {});
    expect(freeSlotsFor(getItem('Next'), listItems())).toEqual(['a', 'b', 'n']);
    home.down();
    cloudTick([], {}, new Date(), false, () => undefined);
    expect(freeSlotsFor(getItem('Next'), listItems())).toEqual(['a', 'b', 'c']);
  });

  it("doesn't keep this PC's last free slot for a merge while the machine isn't set up, or its note has a problem", () => {
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace(/^slots:.*$/m, 'slots: 4'));
    writeItemNote(w, 'Next', {});
    const free = (): string[] => freeSlotsFor(getItem('Next'), listItems());
    makeHome(w, { props: { set_up: '' } });   // as wst hostAdd leaves it
    expect(free()).toEqual(['a', 'b', 'c', 'd']);
    makeHome(w, { props: { memory_gb: 10 } });   // no room for its one slot
    expect(free()).toEqual(['a', 'b', 'c', 'd']);
    makeHome(w);
    expect(free()).toEqual(['a', 'b', 'c', 'n']);
  });

  it('never takes a merge', () => {
    writeItemNote(w, 'Signed off', { status: 'for-you', stage: 'design', stage_state: 'done', signed_off: true });
    expect(() => dispatch('Signed off', '--slot', 'n')).toThrow(/Slot n on build-1 can't take Signed off: the merge runs on this machine/);
  });

  it('is called by its name when a slot there has work left in it', () => {
    writeItemNote(w, 'Left', {});
    dispatch('Left');
    const run = prop(getItem('Left'), 'run');
    const shadow = path.join(w.wt, 'ky', 'n');
    writeStreamJson(getItem('Left'), getRepo('app'), 'n');
    pushDown({ run, host: home.host(), shadow, item: 'Left', stage: 'build' });
    w.git(`${home.root}/wt/ky/n`, 'checkout', '-q', '-b', 'claude/ky/left');
    fs.writeFileSync(`${home.root}/wt/ky/n/greeting.txt`, 'half done\n');
    expect(releaseSlot(getItem('Left')).problem).toBe('uncommitted changes left in slot n on build-1');
  });

  it("gives each heavy job at once processors of its own, and its queue as many jobs as the machine has room for", () => {
    addGates();
    useGitBash();
    expect(machineLimits(home.host())).toMatchObject({ jobs: 3, cpusEach: 10 });
    const c = loadGates();
    const s = { ...streamSettings(null), name: 'n', repos: { app: path.join(w.wt, 'ky', 'n') } };
    const filled = fillScript(c, c.gates.get('app-cpus')!, settingsOnHost(s, (p) => toRemote(home.host(), p)), { tools: toRemote(home.host(), toolsDir()), onHost: true, cpusEach: 10 });
    const said = (lane: string): string => spawnSync('bash', ['-c', `nproc() { echo 32; }\n${filled}`], { encoding: 'utf8', env: { ...process.env, WST_QUEUE_LANE: lane } }).stdout.trim();
    expect(['1', '2', '3'].map(said)).toEqual(['cpus 10 cpuset 0-9', 'cpus 10 cpuset 10-19', 'cpus 10 cpuset 20-29']);
    // Two jobs run there: an AWS host's queue is full, this one's has a third lane.
    const dir = `${home.root}/wst-state/queue`;
    fs.mkdirSync(dir, { recursive: true });
    for (const lane of ['running.json', 'running-2.json']) fs.writeFileSync(`${dir}/${lane}`, JSON.stringify({ job: 'x', stream: 'o', priority: 2, pid: process.pid, since: new Date().toISOString() }));
    expect(remoteRoom(home.host())).toBe(true);
    const small = makeHome(w, { props: { cpus: 8 } });
    fs.mkdirSync(`${small.root}/wst-state/queue`, { recursive: true });
    fs.copyFileSync(`${dir}/running.json`, `${small.root}/wst-state/queue/running.json`);
    expect(remoteRoom(small.host())).toBe(false);
  });

  it("runs a slot's gates and replays there in its own lane, through the queue", () => {
    addGates();
    useGitBash();
    fs.appendFileSync(path.join(w.vault, 'Repos', 'app.md'), ['', '#### lane-linux', '', '```sh', 'echo "lane $WST_QUEUE_LANE of $WST_QUEUE_LANES, cpuset {cpuset}"', "echo '[  PASSED  ] 3 tests.'", "echo '[==========] 3 tests from 1 test suite ran. (1 ms total)'", '```', ''].join('\n'));
    const repo = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repo, fs.readFileSync(repo, 'utf8').replace('| `app-cpus` |', '| `lane-linux` | `lane Linux` | |\n| `app-cpus` |')
      .replace('echo "in {night_slot} at', 'echo "lane $WST_QUEUE_LANE, cpuset {cpuset}, in {night_slot} at'));
    writeItemNote(w, 'Gated', {});
    dispatch('Gated');
    const run = prop(getItem('Gated'), 'run');
    const shadow = path.join(w.wt, 'ky', 'n');
    writeStreamJson(getItem('Gated'), getRepo('app'), 'n');
    pushDown({ run, host: home.host(), shadow, item: 'Gated', stage: 'build' });
    // A walkthrough's own build there reads the same limits from its slot's stream.json (streams/tests/slot-server.test.mts).
    expect(JSON.parse(fs.readFileSync(`${home.root}/wt/ky/n/stream.json`, 'utf8')).heavyJobs).toEqual({ lanes: 3, cpusEach: 10 });
    const lines: string[] = [];
    const [r] = runGates(['lane-linux'], { stream: shadow, again: true, print: (l) => lines.push(l) });
    expect(r.exitCode, lines.join('\n')).toBe(0);
    expect(lines.join('\n')).toMatch(/lane Linux for n: queued on build-1/);
    expect(fs.readFileSync(r.log, 'utf8')).toContain('lane 1 of 3, cpuset 0-9');

    const script = path.join(w.vault, 'media', 'Gated', 'breakit', 'fixed.mjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, 'process.exit(0);\n');
    const [replay] = runReplays('app', [script], { commit: w.git(shadow, 'rev-parse', 'HEAD').trim(), slot: shadow });
    const log = fs.readFileSync(replay.log, 'utf8');
    expect(replay.line, log).toBe('not reproduced');
    expect(log).toContain('lane 1, cpuset 0-9, in ');
  });
});
