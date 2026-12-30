// The cloud design's workflow scenarios (7.2): whole stages run on the stand-in host. The stand-in claude runs
// there (in the host's clone, through remote.ts session), and calls wst through the forward client, as a real
// session's shim does; the forwarder here brings its work back before each call. Nothing touches AWS or ssh.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getItem, list, num, prop } from './items.ts';
import { parseArgs } from './kernel.ts';
import { outboxPath } from './paths.ts';
import { revParse } from './git.ts';
import { startSession } from './sessions.ts';
import { dispatchAgent } from './state.ts';
import { pushDown } from './sync.ts';
import { cloudTick } from './tick.ts';
import { toRemote } from './hosts.ts';
import { makeCloud, makeHome, useGitBash } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;
const ITEM = 'Cloud 1';
const BRANCH = 'claude/ky/cloud-1';

beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
  useGitBash();
  // The gate the item needs, with the sh block a cloud slot runs.
  const note = path.join(w.vault, 'Repos', 'app.md');
  fs.writeFileSync(note, fs.readFileSync(note, 'utf8').replace(/^gates: .*$/m, 'gates: app-linux') + [
    '', '### The gates', '', '| Gate | Result label | Notes |', '|---|---|---|', '| `app-linux` | `app Linux` | |', '',
    '#### app-linux', '', '```bat', '@echo off', 'echo [  PASSED  ] 3 tests.', '```', '',
    '```sh', "echo \"built $(cat greeting.txt) in $(pwd)\"", "echo '[  PASSED  ] 3 tests.'", "echo '[==========] 3 tests from 1 test suite ran. (1 ms total)'", '```', '',
  ].join('\n'));
});

afterEach(() => {
  for (const k of ['WST_CLAUDE', 'WST_ITEM', 'WST_STAGE', 'WST_RUN']) delete process.env[k];
  cloud.up();
});

/** Slots a and b taken, so the item goes to the cloud slot f. */
function fillLocalSlots(): void {
  for (const [name, slot] of [['Busy A', 'a'], ['Busy B', 'b']]) {
    writeItemNote(w, name, { status: 'active', stage: 'build', stage_state: 'running', slot, holds: [`slot:${slot}`], branch: `claude/ky/${name.toLowerCase().replace(' ', '-')}`, base: 'master', base_commit: w.git(w.repo, 'rev-parse', 'master') }, 'Active');
  }
}

/**
 * The stand-in claude for the host: `stages` is the body of an object whose keys are stage names and whose values
 * run that stage there (helpers: git, wst (forwarded), edit, setSection, note, doc, run, done, mason). A stage it
 * hasn't got just ends.
 */
function standIn(stages: string): string {
  const file = path.join(w.root, 'cloud-claude.mjs');
  fs.writeFileSync(file, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { spawnSync } from 'node:child_process';",
    "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
    "fs.readFileSync(0, 'utf8');",
    'const e = process.env;',
    "const tools = e.PATH.split(path.delimiter)[0].replace(/[\\\\/]bin$/, '');",
    `const log = (o) => fs.appendFileSync(${JSON.stringify(path.join(w.root, 'cloud-calls.jsonl'))}, JSON.stringify(o) + '\\n');`,
    "const wst = (...a) => { const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', tools + '/core/src/forward.ts', ...a], { encoding: 'utf8', env: e }); log({ stage: e.WST_STAGE, wst: a, code: r.status, out: r.stdout, err: r.stderr }); return r; };",
    "const git = (...a) => { const r = spawnSync('git', a, { encoding: 'utf8' }); if (r.status) throw new Error('git ' + a.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };",
    "const noteIn = (vault) => ['Active', 'Queued', 'For you'].map((f) => path.join(vault, f, e.WST_ITEM + '.md')).find((f) => fs.existsSync(f));",
    "const note = noteIn(e.WORKSTATION_WORK_VAULT);",
    "const doc = path.join(e.WORKSTATION_WORK_VAULT, '..', 'docs', 'Plan.md');",
    'const run = e.WST_RUN;',
    "const edit = (f, change) => fs.writeFileSync(f, change(fs.readFileSync(f, 'utf8')));",
    "const setSection = (t, h, body) => { const re = new RegExp('(^## ' + h + '\\\\r?\\\\n)([\\\\s\\\\S]*?)(?=^## |(?![\\\\s\\\\S]))', 'm'); return re.test(t) ? t.replace(re, (m, a) => a + '\\n' + body + '\\n\\n') : t + '\\n## ' + h + '\\n\\n' + body + '\\n'; };",
    // Mason, on his own machine, while the session works (the stand-in runs on the same machine in the tests).
    `const mason = { note: noteIn(${JSON.stringify(w.vault)}), repo: ${JSON.stringify(w.repo)} };`,
    "const done = () => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 3, total_cost_usd: 0 }) + '\\n'); process.exit(0); };",
    `const stages = {${stages}};`,
    '(stages[e.WST_STAGE] ?? done)();',
    'done();',
  ].join('\n'));
  process.env.WST_CLAUDE = file;
  return file;
}

/** The forwarded calls the stand-in made, and what came back. */
const calls = (): { stage: string; wst: string[]; code: number; out: string; err: string }[] => {
  const file = path.join(w.root, 'cloud-calls.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.wst) : [];
};

const notices = (): { key: string; text: string }[] => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

/** Lets the worker answer Vitest between long stretches of waiting on processes (see testing/breathe.ts). */
const breathe = (ms = 20): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * The session's runner as its own process (startSession without wait, as dispatchAgent starts it), waited for
 * here without blocking the worker: a stage on the host takes 20 to 50 seconds, and Vitest's messages go
 * unanswered if the worker is held that long (`Timeout calling "onTaskUpdate"`).
 */
async function runSession(o: Parameters<typeof startSession>[0]): Promise<void> {
  const pid = startSession({ ...o, wait: false });
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // Ended: its process is gone (after end.json and the note's last write).
  const done = (): boolean => !alive();
  for (const until = Date.now() + 240_000; !done(); await breathe(200)) {
    if (Date.now() > until) throw new Error(`The runner for ${o.run} didn't end in 4 minutes.\n${why(o.run)}`);
  }
}

/** dispatchAgent as the dispatcher calls it, then the session as its runner runs it (waited for here). */
async function runStage(expected: string, ...more: string[]): Promise<string> {
  const letter = [...cloud.host().slots.values()][0][0];
  await breathe();
  const out = dispatchAgent(parseArgs([ITEM, ...more])).join('\n');
  expect(out).toMatch(new RegExp(`dispatched ${ITEM}: ${expected} in slot ${letter} `));
  const item = getItem(ITEM);
  const run = prop(item, 'run');
  const shadow = path.join(w.wt, 'ky', letter);
  if (!more.includes('--resume')) pushDown({ run, host: cloud.host(), shadow, item: ITEM, stage: expected });
  await breathe();
  await runSession({ item, stage: expected, run, cwd: shadow, resume: more.includes('--resume') });
  await breathe();
  return run;
}

const end = (run: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(run, 'end.json'), 'utf8'));
/** What the run's runner and forwarder said, for a failing check's message. */
const why = (run: string): string => ['end.json', 'session.stderr.txt', 'session.jsonl', path.join('forward', 'listen.log')]
  .map((f) => path.join(run, f)).filter((f) => fs.existsSync(f)).map((f) => `${path.basename(f)}:\n${fs.readFileSync(f, 'utf8')}`).join('\n') + '\n';
const clone = (): string => `${cloud.root}/wt/ky/f`;

const BUILD = `
  build: () => {
    git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
    fs.writeFileSync('greeting.txt', 'hi from the cloud\\n');
    git('commit', '-q', '-am', 'Say hi from the cloud');
    edit(doc, (t) => t.replace('- [ ] Change it.', '- [x] Change it. *As built:* greeting.txt says hi.'));
    // Mason sets a property here while the session works; the kernel's own writes land too.
    edit(mason.note, (t) => t.replace(/^priority:.*$/m, 'priority: 1 Highest'));
    edit(note, (t) => setSection(t, 'Hand-over', '**Build, 12/21/2026:** the greeting says hi from the cloud (7.9 "Change it"). Gates: app-linux, 3 passed.'));
    const media = path.join(e.WORKSTATION_WORK_VAULT, 'media', e.WST_ITEM, 'run-1');
    fs.mkdirSync(media, { recursive: true });
    fs.writeFileSync(path.join(media, 'a1-greeting.png'), 'png');
    fs.writeFileSync(path.join(media, 'walkthrough.mp4'), 'mp4');
    wst('gate', 'app-linux');
    // The kernel's count, in the host's copy of the note by the time the gate's call returns.
    log({ gateRunsThere: /^gate_runs: (\\d+)$/m.exec(fs.readFileSync(note, 'utf8'))?.[1] });
    wst('requestReview');
  },`;

describe('the cloud design 7.2 scenarios', () => {
  it('1. an item runs its build and review on the cloud slot, and its merge on this machine', async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`${BUILD}
      review: () => {
        fs.writeFileSync(path.join(run, 'findings.md'), 'Nothing found.\\n');
        wst('submitReview', '--findings-file', path.join(run, 'findings.md'));
      },`);

    const build = await runStage('build');
    const made = calls();
    expect(made.map((c) => `${c.wst[0]} ${c.code}`), why(build) + JSON.stringify(made, null, 1)).toEqual(['gate 0', 'requestReview 0']);
    expect(made[0].out).toMatch(/queued on cloud-1/);
    expect(end(build)).toMatchObject({ exit: 0, interrupted: false });

    // The branch in Mason's checkout is the cloud's commit.
    const there = w.git(clone(), 'rev-parse', 'HEAD');
    expect(revParse(w.repo, `refs/heads/${BRANCH}`)).toBe(there);
    expect(w.git(w.repo, 'show', `${BRANCH}:greeting.txt`)).toBe('hi from the cloud');
    // The media came back; the doc's tick and the hand-over came back, and Mason's property survived.
    const media = path.join(w.vault, 'media', ITEM, 'run-1');
    expect(fs.readdirSync(media).sort()).toEqual(['a1-greeting.png', 'walkthrough.mp4']);
    expect(fs.readFileSync(w.doc, 'utf8')).toContain('- [x] Change it. *As built:* greeting.txt says hi.');
    const item = getItem(ITEM);
    expect(item.text).toContain('the greeting says hi from the cloud');
    expect(prop(item, 'priority')).toBe('1 Highest');
    expect(item.props).toMatchObject({ stage: 'review', stage_state: 'pending', slot: 'f' });
    // The gate's line and its count are here.
    const results = fs.readFileSync(path.join(w.state, 'queue', 'results.log'), 'utf8');
    expect(results).toMatch(new RegExp(`\\tapp-linux\\t0\\t.*\\t${ITEM}\\t${BRANCH}\\t${there.slice(0, 7)}`));
    expect(fs.readFileSync(path.join(w.root, 'cloud-calls.jsonl'), 'utf8')).toContain('{"gateRunsThere":"1"}');

    const review = await runStage('review');
    expect(calls().slice(2).map((c) => `${c.wst[0]} ${c.code}`)).toEqual(['submitReview 0']);
    expect(fs.readFileSync(path.join(review, 'findings.md'), 'utf8')).toBe('Nothing found.\n');
    expect(getItem(ITEM).props).toMatchObject({ slot: 'f' });
    expect(getItem(ITEM).props.stage).not.toBe('review');

    // Signed off, the merge runs in this machine's merge slot, not on the cloud.
    const note = getItem(ITEM).path;
    fs.writeFileSync(note, fs.readFileSync(note, 'utf8')
      .replace(/^status:.*$/m, 'status: for-you').replace(/^stage:.*$/m, 'stage: tweaks').replace(/^stage_state:.*$/m, 'stage_state: done').replace(/^signed_off:.*$/m, 'signed_off: true'));
    const merge = dispatchAgent(parseArgs([ITEM])).join('\n');
    expect(merge).toMatch(new RegExp(`dispatched ${ITEM}: merge in slot c`));
  });

  it('2. the host disappears mid-session: nothing resumes while it is gone; it resumes when it answers, with the commit fetched at the last call', async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        if (fs.existsSync(path.join(run, 'resumed-once'))) {
          fs.writeFileSync('greeting.txt', 'hi again\\n');
          git('commit', '-q', '-am', 'After the resume');
          wst('getTaskStatus');
          return;
        }
        fs.writeFileSync(path.join(run, 'resumed-once'), 'x');
        git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
        fs.writeFileSync('greeting.txt', 'hi\\n');
        git('commit', '-q', '-am', 'First commit');
        wst('getTaskStatus');
        // The spot interruption: ssh drops (255), with no result line.
        fs.writeFileSync(${JSON.stringify(`${cloud.root}.down`)}, 'down');
        process.exit(255);
      },`);

    const run = await runStage('build');
    expect(end(run)).toMatchObject({ exit: 255, interrupted: true, host_lost: true });
    const first = w.git(clone(), 'rev-parse', 'HEAD');
    expect(revParse(w.repo, `refs/heads/${BRANCH}`)).toBe(first);
    // Still running, no attempt counted.
    expect(getItem(ITEM).props).toMatchObject({ stage: 'build', stage_state: 'running', attempts: 0 });

    const state: Parameters<typeof cloudTick>[1] = {};
    const at = new Date();
    // AWS has no room for it yet, so it stays gone.
    process.env.WST_FAKE_AWS_FAIL = 'no spot capacity';
    try {
      // Another item's lost session, tried a minute before, doesn't make this one wait (12/22).
      const otherRun = `${run}-other`;
      fs.mkdirSync(otherRun);
      for (const f of ['session.json', 'end.json']) fs.copyFileSync(path.join(run, f), path.join(otherRun, f));
      const item = getItem(ITEM);
      const other = { ...item, name: 'Other', props: { ...item.props, run: otherRun } };
      expect(cloudTick([other], state, new Date(at.getTime() - 60_000), false, () => undefined).join('\n')).toMatch(/Other: .*still doesn't answer/);
      expect(cloudTick([other, item], state, at, false, () => undefined).join('\n')).toMatch(/^Cloud 1: .*still doesn't answer/);
      // Its own 10 minutes hold.
      expect(cloudTick([item], state, new Date(at.getTime() + 5 * 60_000), false, () => undefined)).toEqual([]);
      expect(() => dispatchAgent(parseArgs([ITEM, '--resume']))).toThrow(/doesn't answer/);
    } finally {
      delete process.env.WST_FAKE_AWS_FAIL;
    }

    // The tick's start and resume, then the session as its runner runs it.
    process.env.WST_NO_START = '1';
    const resumed = cloudTick([getItem(ITEM)], state, new Date(at.getTime() + 11 * 60_000), false, () => undefined).join('\n');
    expect(resumed).toMatch(/resumed Cloud 1's build/);
    expect(num(getItem(ITEM), 'resumes')).toBe(1);
    await breathe();
    await runSession({ item: getItem(ITEM), stage: 'build', run, cwd: path.join(w.wt, 'ky', 'f'), resume: true });
    expect(end(run)).toMatchObject({ exit: 0, interrupted: false });
    expect(w.git(w.repo, 'log', '--format=%s', '-2', BRANCH).split('\n')).toEqual(['After the resume', 'First commit']);
  });

  it('2b. the host comes back as a new machine: the stage starts again as a new attempt, from the commit fetched here', async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        if (fs.existsSync(path.join(run, '..', 'started-once'))) {
          // The new attempt: the branch the kernel pushed down holds the first commit.
          log({ again: git('log', '--format=%s', '-1') });
          return;
        }
        fs.writeFileSync(path.join(run, '..', 'started-once'), 'x');
        git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
        fs.writeFileSync('greeting.txt', 'hi\\n');
        git('commit', '-q', '-am', 'First commit');
        wst('getTaskStatus');
        fs.writeFileSync(${JSON.stringify(`${cloud.root}.down`)}, 'down');
        process.exit(255);
      },`);
    const first = await runStage('build');
    expect(end(first)).toMatchObject({ host_lost: true });
    // Terminated and made again: it answers, with nothing of the slot on its disk.
    fs.rmSync(`${cloud.root}/wt`, { recursive: true, force: true });
    fs.rmSync(`${cloud.root}/Obsidian`, { recursive: true, force: true });
    cloud.up();
    const out = cloudTick([getItem(ITEM)], {}, new Date(), false, () => undefined).join('\n');
    expect(out).toMatch(/attempt/);
    expect(getItem(ITEM).props).toMatchObject({ stage: 'build', attempts: 1 });
    const second = await runStage('build');
    expect(second).not.toBe(first);
    expect(fs.readFileSync(path.join(w.root, 'cloud-calls.jsonl'), 'utf8')).toContain('{"again":"First commit"}');
  });

  it("3. the guard refuses a push there, records it and tells Mason; with the tunnel gone it refuses everything", async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        // The PreToolUse hook as claude runs it (hooks.json: \`wst hook guard\`), with the host's cwd.
        const hook = (command, env = e) => {
          const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: process.cwd(), session_id: 's', hook_event_name: 'PreToolUse' });
          const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', tools + '/core/src/forward.ts', 'hook', 'guard'], { encoding: 'utf8', env, input });
          log({ stage: e.WST_STAGE, wst: ['hook', 'guard', command], code: r.status, out: r.stdout, err: r.stderr });
        };
        hook('git status');
        hook('git push origin HEAD');
        hook('git status', { ...e, WST_FORWARD_PORT: '' });
      },`);
    const run = await runStage('build');
    const [status, push, cut] = calls();
    expect(status.code, why(run) + status.err).toBe(0);
    expect(push.code).toBe(2);
    expect(cut.code).toBe(2);
    expect(cut.err).toMatch(/no connection to the kernel .* So the guard refuses every command until it is back/);
    const hooks = fs.readFileSync(path.join(run, 'hooks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((h) => h.hook === 'guard');
    expect(hooks.map((h) => `${h.command} ${h.allow}`)).toEqual(['git status true', 'git push origin HEAD false']);
    expect(list(getItem(ITEM), 'notified').join('\n')).toMatch(/guardRefused/);
  });

  it('4. at the cost cap the item waits for a local slot, and Mason is told once', () => {
    cloud = makeCloud(w, { props: { spent_usd: 200 } });
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    expect(() => dispatchAgent(parseArgs([ITEM]))).toThrow(/No free slot for Cloud 1: a is Busy A's, b is Busy B's, f \(cloud-1\) can't: The cloud slots have spent about 200\.00 USD/);
    const state: Record<string, string> = {};
    cloudTick([], state, new Date(), false, () => undefined);
    cloudTick([], state, new Date(), false, () => undefined);
    const told = fs.readFileSync(outboxPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((n) => String(n.key).startsWith('cloud-cap:'));
    expect(told).toHaveLength(1);
    // Slot a frees: the item goes there.
    const busy = getItem('Busy A');
    fs.writeFileSync(busy.path, fs.readFileSync(busy.path, 'utf8').replace(/^holds:\n  - "slot:a"$/m, 'holds:').replace(/^status:.*$/m, 'status: completed'));
    expect(dispatchAgent(parseArgs([ITEM])).join('\n')).toMatch(/in slot a /);
  });

  it('5. Mason and the session change the same lines of the note: nothing is written, the item is blocked, and both copies are kept', async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        edit(note, (t) => setSection(t, 'Hand-over', 'The session wrote this.'));
        edit(mason.note, (t) => setSection(t, 'Hand-over', 'Mason wrote this.'));
        wst('getTaskStatus');
      },`);
    const run = await runStage('build');
    const [c] = calls();
    expect(c.code).not.toBe(0);
    expect(c.err).toMatch(/the note was changed here and on cloud-1 in the same place \(Hand-over\)/);
    const item = getItem(ITEM);
    expect(prop(item, 'status')).toBe('blocked');
    expect(item.text).toContain('Mason wrote this.');
    expect(item.text).not.toContain('The session wrote this.');
    expect(fs.readFileSync(path.join(run, 'sync', 'note-from-cloud.md'), 'utf8')).toContain('The session wrote this.');
    expect(fs.readFileSync(toRemote(cloud.host(), item.path), 'utf8')).toContain('The session wrote this.');
    expect(prop(item, 'blocked_reason')).toMatch(/note-from-cloud\.md/);
  });

  it("6. the branch moved here while the session worked on it: the host's commit isn't taken, and the item is blocked", async () => {
    fillLocalSlots();
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
        fs.writeFileSync('greeting.txt', 'one\\n');
        git('commit', '-q', '-am', 'One');
        wst('getTaskStatus');
        // Someone moves the branch here meanwhile.
        spawnSync('git', ['-C', mason.repo, 'update-ref', 'refs/heads/' + ${JSON.stringify(BRANCH)}, 'master']);
        fs.writeFileSync('greeting.txt', 'two\\n');
        git('commit', '-q', '-am', 'Two');
        wst('getTaskStatus');
      },`);
    await runStage('build');
    const [first, second] = calls();
    expect(first.code).toBe(0);
    expect(second.code).not.toBe(0);
    expect(second.err).toMatch(/moved here/);
    expect(revParse(w.repo, `refs/heads/${BRANCH}`)).toBe(w.git(w.repo, 'rev-parse', 'master'));
    expect(prop(getItem(ITEM), 'status')).toBe('blocked');
    expect(prop(getItem(ITEM), 'blocked_reason')).toMatch(/moved here .* nothing was overwritten/);
  });

  it('7. a machine at home goes away while an item runs on it: no committed work is lost, other items start on this PC, and it resumes there once the machine answers', async () => {
    fs.rmSync(path.join(w.vault, 'Hosts', 'cloud-1.md'));
    cloud = makeHome(w);
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        if (fs.existsSync(path.join(run, 'resumed-once'))) {
          fs.writeFileSync('greeting.txt', 'hi again\\n');
          git('commit', '-q', '-am', 'After the resume');
          wst('getTaskStatus');
          return;
        }
        fs.writeFileSync(path.join(run, 'resumed-once'), 'x');
        git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
        fs.writeFileSync('greeting.txt', 'hi\\n');
        git('commit', '-q', '-am', 'First commit');
        wst('getTaskStatus');
        fs.writeFileSync('greeting.txt', 'hi there\\n');
        git('commit', '-q', '-am', 'Not fetched yet');
        // Its plug is pulled: ssh drops (255), with no result line.
        fs.writeFileSync(${JSON.stringify(`${cloud.root}.down`)}, 'down');
        process.exit(255);
      },`);

    // It's filled first, with this PC's slots free.
    const run = await runStage('build');
    const there = `${cloud.root}/wt/ky/n`;
    expect(end(run), why(run)).toMatchObject({ exit: 255, interrupted: true, host_lost: true });
    // The commit of its last wst call is here; the later one is on the machine's own disk.
    expect(w.git(w.repo, 'log', '--format=%s', '-1', BRANCH)).toBe('First commit');
    expect(w.git(there, 'log', '--format=%s', '-1')).toBe('Not fetched yet');
    expect(getItem(ITEM).props).toMatchObject({ stage: 'build', stage_state: 'running', attempts: 0, slot: 'n' });

    // The tick: Mason is told once, and the item waits as one on an AWS machine does, tried every 10 minutes.
    const state: Parameters<typeof cloudTick>[1] = {};
    const at = new Date();
    const tickAt = (minutes: number): string => cloudTick([getItem(ITEM)], state, new Date(at.getTime() + minutes * 60_000), false, () => undefined).join('\n');
    expect(tickAt(0)).toMatch(/^build-1 doesn't answer; the owner told\nCloud 1: build-1 still doesn't answer \(build-1 doesn't answer: it's off, or this PC can't reach it\); tried again in 10 minutes$/);
    expect(tickAt(5)).toBe('');
    expect(notices().filter((n) => n.key.startsWith('host-down:'))).toHaveLength(1);
    expect(() => dispatchAgent(parseArgs([ITEM, '--resume']))).toThrow(/ran on build-1, which doesn't answer/);
    expect(getItem(ITEM).props).toMatchObject({ stage_state: 'running', attempts: 0, resumes: 0 });

    // Other items keep starting, on this PC.
    for (const [name, slot] of [['Other 1', 'a'], ['Other 2', 'b']]) {
      writeItemNote(w, name, {});
      expect(dispatchAgent(parseArgs([name])).join('\n')).toMatch(new RegExp(`dispatched ${name}: build in slot ${slot} `));
    }

    // Switched on again: the session resumes there, on every commit it had made.
    cloud.up();
    process.env.WST_NO_START = '1';
    expect(tickAt(11)).toMatch(/^build-1 answers again: it's used again\nresumed Cloud 1's build/);
    await breathe();
    await runSession({ item: getItem(ITEM), stage: 'build', run, cwd: path.join(w.wt, 'ky', 'n'), resume: true });
    expect(end(run), why(run)).toMatchObject({ exit: 0, interrupted: false });
    expect(w.git(w.repo, 'log', '--format=%s', '-3', BRANCH).split('\n')).toEqual(['After the resume', 'Not fetched yet', 'First commit']);
    expect(fs.existsSync(cloud.awsLog)).toBe(false);
  });

  it("8. a machine at home that was installed again starts the stage again, from the commit fetched here; a clash there is kept under its name", async () => {
    fs.rmSync(path.join(w.vault, 'Hosts', 'cloud-1.md'));
    cloud = makeHome(w);
    writeItemNote(w, ITEM, {});
    standIn(`
      build: () => {
        git('checkout', '-q', '-b', ${JSON.stringify(BRANCH)}, 'master');
        fs.writeFileSync('greeting.txt', 'hi\\n');
        git('commit', '-q', '-am', 'First commit');
        wst('getTaskStatus');
        edit(note, (t) => setSection(t, 'Hand-over', 'The session wrote this.'));
        edit(mason.note, (t) => setSection(t, 'Hand-over', 'Mason wrote this.'));
        wst('getTaskStatus');
        fs.writeFileSync(${JSON.stringify(`${cloud.root}.down`)}, 'down');
        process.exit(255);
      },`);
    const run = await runStage('build');
    expect(fs.readFileSync(path.join(run, 'sync', 'note-from-build-1.md'), 'utf8')).toContain('The session wrote this.');
    fs.rmSync(`${cloud.root}/wt`, { recursive: true, force: true });
    cloud.up();
    // The clash blocked it; Mason has settled it, and the stage is where the machine left it.
    const file = getItem(ITEM).path;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: active').replace(/^stage_state:.*$/m, 'stage_state: running'));
    expect(cloudTick([getItem(ITEM)], {}, new Date(), false, () => undefined).join('\n')).toMatch(/attempt/);
    const ended = fs.readFileSync(path.join(run, 'wst.jsonl'), 'utf8') + getItem(ITEM).text;
    expect(ended).not.toMatch(/the instance was replaced/);
    expect(w.git(w.repo, 'log', '--format=%s', '-1', BRANCH)).toBe('First commit');
  });
});
