// Phase 8's whole-item script (plan Phase 8, Done when C2): on a scratch world, every stage's part
// played with `wst` calls (as processes, as sessions run them) and git commands, through one item:
// the build (with a refused closer first), the review, the fix, the walkthrough, Mason's tweak, the
// tweaks stage, his sign-off, the merge, the kernel's push to a scratch bare remote, and ci. After
// each move the folders and the master list are synced and checked, and at the end every stage
// change is in the record (the item's history, and each run's verdicts).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { dueRequests } from './batch.ts';
import { latestRun, walkthroughLines } from './checks.ts';
import { gateLines, readGateRows } from './gates.ts';
import { getFinding, getItem, num, prop } from './items.ts';
import { parseArgs } from './kernel.ts';
import { letWorkerRead } from './testing/pause.ts';
import { makeWorld } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { decideFinding, recordFinding, writeFinding } from './tasks.ts';
import { syncFolders } from './tick.ts';
import { getSection, setProperties, setSection, withLock } from './vault.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');
const ITEM = 'Greeting 1';
const EXPECT = 'The greeting is on the page.';
const TWEAK = 'Say hello, not hi.';

interface As {
  stage?: string;
}

afterEach(() => {
  for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) process.env[k] = '';
});

describe("one item's whole way (Phase 8, Done when C2)", () => {
  it('goes from queued to completed with every stage played by wst calls and git', async () => {
    const w: World = makeWorld({ gates: 'app-item' });
    // Ports nothing real uses (slot a: 28181 and 24210), so the slot-idle check can't see Mason's own server.
    const repoNote = path.join(w.vault, 'Repos', 'app.md');
    fs.writeFileSync(repoNote, fs.readFileSync(repoNote, 'utf8').replace('server_port: 18080', 'server_port: 28081').replace('ng_serve_port: 4200', 'ng_serve_port: 24200'));
    // The phase has a walkthrough with an Expect, as a real phase does.
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('- [ ] Change it.\n', `- [ ] Change it.\n\n**Walkthrough**\n\n1. Open the greeting.\n   - Expect: ${EXPECT}\n`));
    let folder = w.slot('a');

    const item = (): ReturnType<typeof getItem> => getItem(ITEM);
    const run = (): string => prop(item(), 'run');
    const head = (): string => w.git(folder, 'rev-parse', 'HEAD');

    /** `wst` as a process: the dispatcher's calls (no stage), or a stage session's (WST_ITEM, WST_STAGE, WST_RUN set). */
    const wst = (cwd: string, as: As, ...argv: string[]): { code: number; out: string; err: string } => {
      const env = { ...process.env, WST_ITEM: as.stage ? ITEM : '', WST_STAGE: as.stage ?? '', WST_RUN: as.stage ? run() : '' };
      const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { cwd, encoding: 'utf8', env, windowsHide: true });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    };
    const ok = (cwd: string, as: As, ...argv: string[]): string => {
      const r = wst(cwd, as, ...argv);
      expect(r.code, `wst ${argv.join(' ')}: ${r.err}${r.out}`).toBe(0);
      return r.out;
    };
    /**
     * The dispatcher starts the item's next stage. The worker reads its messages first: this one test ran for 62 seconds
     * without a pause on 12/25, and Vitest failed the nightly Windows run for it (testing/pause.ts).
     */
    const dispatch = async (stage: string): Promise<void> => {
      await letWorkerRead();
      expect(ok(w.repo, {}, 'dispatchAgent', ITEM)).toMatch(new RegExp(`dispatched ${ITEM}: ${stage}\\b`));
      expect(item().props).toMatchObject({ stage, stage_state: 'running' });
    };
    /** The tick's folder and master-list sync; returns the note's folder, vault-relative. */
    const sync = (): string => {
      withLock(() => syncFolders());
      const where = path.relative(w.vault, path.dirname(item().path));
      const master = fs.readFileSync(path.join(w.vault, 'Work items.md'), 'utf8');
      expect(master).toContain(`[[${where.replaceAll('\\', '/')}/${ITEM}|${ITEM}]]`);
      return where;
    };
    const editNote = (change: (text: string) => string): void => {
      const file = item().path;
      fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
    };
    const gates = (commit: string, linuxPasses = true): void => {
      w.gate(ITEM, commit, 'app-win', true);
      w.gate(ITEM, commit, 'app-linux', linuxPasses);
    };
    /** A finished walkthrough run, as the kit and record.mjs leave it. */
    const walkthroughRun = (n: number): void => {
      const dir = path.join(w.vault, 'media', ITEM, `run-${n}`);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of ['walkthrough.mp4', 'contact-sheet.jpg', 'a1-greeting.png']) fs.writeFileSync(path.join(dir, f), 'x');
      fs.writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify({
        started: new Date().toISOString(),
        parts: [{ label: 'A', title: 'The greeting' }],
        steps: [{ id: 'A1', part: 'A', text: 'Open the greeting.', shots: ['a1-greeting.png'], expects: [{ text: EXPECT, ok: true }] }],
        failed: 0, expectCount: 1, recordingSeconds: 14, recording: 'walkthrough.mp4',
      }));
    };
    /** `## Walkthrough` and `## Gates` from the latest run and the queue's record, as walkthrough.md and gates.md lay them out. */
    const writePacket = (): void => {
      const latest = latestRun(ITEM)!;
      editNote((t) => setSection(setSection(t, 'Walkthrough', walkthroughLines(latest)), 'Gates', gateLines(readGateRows(ITEM), head())));
    };

    // ---- Mason (or the planner) makes the item.
    ok(w.repo, {}, 'createTask', '--name', ITEM, '--repo', 'app', '--doc', w.doc, '--phase', '7.9');
    expect(sync()).toBe('Queued');

    // ---- build: on its branch, a commit, the phase ticked, the hand-over; a closer refused while a gate fails.
    await dispatch('build');
    expect(sync()).toBe('Active');
    const branch = prop(item(), 'branch');
    expect(branch).toBe('claude/ky/greeting-1');
    w.git(folder, 'checkout', '-b', branch, prop(item(), 'base_commit'));
    const built = w.commit(folder, 'greeting.txt', 'hi\n', 'Say hi');
    fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('- [ ] Change it.', '- [x] Change it. *As built:* `greeting.txt` says hi.'));
    editNote((t) => setSection(t, 'Hand-over', ['**Build, 12/11/2026:** the greeting says hi (7.9 "Change it"). Gates: app-win and app-linux, 10 passed each.']));
    gates(built, false);
    const refused = wst(folder, { stage: 'build' }, 'requestReview');
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/requestReview refused \(attempt 1 of 3\)/);
    expect(refused.err).toMatch(/C4 \(command\): `wst getGateResults --commit HEAD --passed` exited 1/);
    expect(num(item(), 'attempts')).toBe(1);
    gates(built);
    expect(ok(folder, { stage: 'build' }, 'requestReview')).toMatch(/goes to code review/);
    expect(item().props).toMatchObject({ status: 'active', stage: 'review', stage_state: 'pending', slot: 'a', attempts: 0 });

    // ---- review: one finding, written to the run's findings file; the kernel copies it into the note.
    await dispatch('review');
    const finding = '- **Finding 1.** `greeting.txt:1`: "hi" starts with a small letter, so the page reads "hi" where the phase asks for a greeting; no test checks the capital.';
    const findingsFile = path.join(run(), 'findings.md');
    fs.writeFileSync(findingsFile, `${finding}\n`);
    expect(ok(folder, { stage: 'review' }, 'submitReview', '--findings-file', findingsFile)).toMatch(/1 finding\(s\): Greeting 1 goes to the fix stage/);
    expect(item().props).toMatchObject({ stage: 'fix', stage_state: 'pending', findings: 1, review_rounds: 1 });
    expect(getSection(item().text, 'Review findings')).toEqual([finding]);

    // ---- fix: a commit for the finding, the gates, and the answer under it.
    await dispatch('fix');
    fs.writeFileSync(path.join(folder, 'greeting.test.txt'), 'says Hi\n');
    w.git(folder, 'add', 'greeting.test.txt');
    const fixed = w.commit(folder, 'greeting.txt', 'Hi\n', 'Capitalise the greeting');
    gates(fixed);
    editNote((t) => setSection(t, 'Review findings', [finding, `  - **Fixed** in \`${fixed.slice(0, 7)}\`: the greeting starts with a capital. Test: \`greeting.test.txt\`, "says Hi".`]));
    editNote((t) => setSection(t, 'Hand-over', [...(getSection(t, 'Hand-over') ?? []), '', '**Fix, 12/11/2026:**', '- **For the walkthrough:** the greeting starts with a capital now.']));
    expect(ok(folder, { stage: 'fix' }, 'submitFixes')).toMatch(/goes to break it/);
    expect(item().props).toMatchObject({ stage: 'breakit', stage_state: 'pending' });

    // ---- break it: nothing a user can reach changed, so it closes at once; the walkthrough comes after it.
    await dispatch('breakit');
    fs.writeFileSync(path.join(run(), 'surface.md'), 'none\nnone\nnone\n');
    fs.writeFileSync(path.join(run(), 'breakit.md'), 'Nothing a user can reach changed.\n');
    fs.writeFileSync(path.join(run(), 'session.jsonl'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: path.join(run(), 'breakit.md'), content: '**Plan**' } }] } })}\n`);
    expect(ok(folder, { stage: 'breakit' }, 'submitBreakit', '--file', path.join(run(), 'breakit.md'))).toMatch(/goes to its walkthrough/);
    expect(item().props).toMatchObject({ stage: 'walkthrough', stage_state: 'pending', slot: 'a', user_surface: 0 });

    // ---- walkthrough: a run after the last commit, the packet, the two reports, the slot left detached.
    await dispatch('walkthrough');
    walkthroughRun(1);
    writePacket();
    editNote((t) => setSection(setSection(t, 'What I did and why', ['- The greeting says Hi (7.9 "Change it"). No choices made without asking.']), 'Try it yourself', ['Nothing: the recording shows it all.']));
    ok(folder, { stage: 'walkthrough' }, 'report', '--changed-steps', '0');
    w.git(folder, 'checkout', '--detach');
    expect(ok(folder, { stage: 'walkthrough' }, 'submitWalkthrough')).toMatch(/ready for the owner/);
    expect(item().props).toMatchObject({ status: 'for-you', stage: 'walkthrough', stage_state: 'done', slot: null });
    expect(sync()).toBe('For you');

    // ---- Mason writes a tweak; the dispatcher starts the tweaks stage.
    editNote((t) => setSection(t, "Anything you'd like different?", [`- [ ] ${TWEAK}`, '- [ ] ']));
    await dispatch('tweaks');
    expect(sync()).toBe('Active');
    w.git(folder, 'checkout', branch);
    const tweaked = w.commit(folder, 'greeting.txt', 'Hello\n', 'Say hello');
    gates(tweaked);
    walkthroughRun(2);
    writePacket();
    editNote((t) => {
      let x = setSection(t, "Anything you'd like different?", [
        `- [x] ${TWEAK}`,
        `  - Done in \`${tweaked.slice(0, 7)}\`: the greeting says Hello. Test: \`greeting.test.txt\`.`,
        '  - A1, before (run 1) and after (run 2):',
        `    ![[media/${ITEM}/run-1/a1-greeting.png|360]] ![[media/${ITEM}/run-2/a1-greeting.png|360]]`,
        '- [ ] ',
      ]);
      x = setSection(x, 'What I did and why', ['- The greeting says Hi (7.9 "Change it"). No choices made without asking.', `- Your tweak: it says Hello (\`${tweaked.slice(0, 7)}\`).`]);
      return setSection(x, 'Opportunities for improvement', [`- **O1** (your tweak) "${TWEAK}" *Where:* A1. *Commit:* \`${tweaked.slice(0, 7)}\`.`]);
    });
    w.git(folder, 'checkout', '--detach');
    expect(ok(folder, { stage: 'tweaks' }, 'submitTweaks')).toMatch(/tweaks are made/);
    expect(item().props).toMatchObject({ status: 'for-you', stage: 'tweaks', stage_state: 'done', slot: null });
    expect(sync()).toBe('For you');

    // ---- Mason signs it off; the dispatcher starts the merge.
    editNote((t) => setProperties(t, { signed_off: true }));
    await dispatch('merge');
    expect(sync()).toBe('Active');
    // A merge has a slot of its own, after the repo's two.
    expect(item().props.slot).toBe('c');
    folder = path.join(path.dirname(folder), 'c');
    w.git(folder, 'checkout', '--detach', 'master');
    w.git(folder, 'merge', '--no-ff', '-m', `Merge ${branch}: ${ITEM}`, branch);
    const merge = head();
    ok(folder, { stage: 'merge' }, 'report', '--merge-conflicts', '0');
    gates(merge);
    const d = new Date();
    const summary = [
      `**Completed ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}** (${ITEM}, merged as \`${merge.slice(0, 7)}\`; [the work item's note](obsidian://open?vault=vault&file=Greeting%201) has the screenshots and recording for a month):`,
      '- Built: The greeting says Hello (7.9 "Change it")',
      '- Choices made without asking: none.',
      '- Code review: The greeting started with a small letter: fixed',
      `- Your tweaks: ${TWEAK.replace(/\.$/, '')}: done`,
      '- Gates on the merged tree:',
      '  - app-win: 10 passed',
      '  - app-linux: 10 passed',
    ].join('\n');
    const docBefore = fs.readFileSync(w.doc, 'utf8');
    // The note has walkthrough runs, so a first line that ends at the link is refused (rule 2).
    fs.writeFileSync(w.doc, docBefore.replace('`git status`\n\n## Phase 7.10', `\`git status\`\n\n${summary.replace(') has the screenshots and recording for a month):', ')):')}\n\n## Phase 7.10`));
    const noRecording = wst(folder, { stage: 'merge' }, 'check', 'summary');
    expect(noRecording.code).toBe(1);
    expect(noRecording.out + noRecording.err).toMatch(/has a walkthrough run, so the first line ends "has the screenshots and recording/);
    fs.writeFileSync(w.doc, docBefore.replace('`git status`\n\n## Phase 7.10', `\`git status\`\n\n${summary}\n\n## Phase 7.10`));
    expect(ok(folder, { stage: 'merge' }, 'check', 'summary')).toMatch(/in order/);
    w.git(w.repo, 'merge', '--ff-only', merge);
    const before = w.git(w.remote, 'rev-parse', 'refs/heads/master');
    expect(ok(folder, { stage: 'merge' }, 'submitMerge')).toMatch(new RegExp(`pushed ${merge.slice(0, 7)} to master`));
    // The push: the scratch remote's master is the merge, and only this item's commits came with it.
    expect(w.git(w.remote, 'rev-parse', 'refs/heads/master')).toBe(merge);
    expect(w.git(w.remote, 'rev-list', '--count', `${before}..${merge}`)).toBe('4');
    expect(item().props).toMatchObject({ status: 'active', stage: 'ci', stage_state: 'pending', merge_commit: merge, pushed_commit: merge, ci_state: 'running', slot: null, holds: ['merge:app'], merge_conflicts: 0 });
    // The tweak's entry in Opportunities for improvement goes to the sorting request; the walkthrough's packet and the tweaks' to the screenshot requests.
    const due = dueRequests().map((r) => r.due).filter((r) => r.item === ITEM).map((r) => r.purpose).sort();
    expect(due).toEqual(['screenshots', 'screenshots', 'sorting']);
    expect(sync()).toBe('Active');

    // ---- ci: the pipeline looked up for exactly the pushed commit (the session's record), green, the branch deleted.
    await dispatch('ci');
    fs.writeFileSync(path.join(run(), 'session.jsonl'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: `gh run list --commit ${merge} --json databaseId,name,status,conclusion,url` } }] } })}\n`);
    editNote((t) => setSection(t, 'CI', ['- 12/11/2026 3:10 PM · [pipeline 1](https://ci.invalid/runs/1) · green']));
    w.git(w.repo, 'branch', '-d', branch);
    // Three findings: one fixed in this item, one left for Mason, and the one this item was made from.
    const body = path.join(w.root, 'finding.md');
    fs.writeFileSync(body, 'The greeting is lost.');
    const found = (element: string, source = 'breakit'): string => withLock(() => recordFinding(parseArgs(['--kind', 'friction', '--source', source, '--item', ITEM, '--page', '/', '--element', element, '--title', `The ${element} is lost`, '--body-file', body])));
    const [mended, left, from] = [found('greeting'), found('link'), found('name', 'explore')];
    withLock(() => {
      decideFinding(mended, 'fixed in the item');
      writeFinding(getFinding(from), { decision: 'new work item', status: 'queued', work_item: `[[${ITEM}]]` }, 'made a work item');
    });
    expect(() => found('greeting')).toThrow(/Already recorded/);
    expect(ok(w.repo, { stage: 'ci' }, 'submitCi', '--state', 'green')).toMatch(new RegExp(`is complete: CI is green on ${merge.slice(0, 7)}`));
    const done = item();
    expect(done.props).toMatchObject({ status: 'completed', ci_state: 'green', stage_state: 'done', holds: null });
    expect(prop(done, 'completed_on')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect([mended, left, from].map((f) => prop(getFinding(f), 'status'))).toEqual(['fixed', 'open', 'done']);
    expect(getFinding(mended).text).toMatch(new RegExp(`fixed in \\[\\[${ITEM}\\]\\], on master as ${merge.slice(0, 7)}`));
    // The same thing breaking again later is a new finding, not "already recorded".
    expect(found('greeting')).toMatch(/The greeting is lost 2$/);
    const [yyyy, mm, dd] = prop(done, 'completed_on').split('-');
    expect(sync()).toBe(path.join('Completed', yyyy, mm, dd));

    // ---- the record: every stage change, in order, with the refused closer counted.
    const history = ok(w.repo, {}, 'getTaskStatus', ITEM, '--history').trim().split(/\r?\n/);
    const moves = history.map((l) => l.match(/: wst (dispatchAgent|requestReview|submit\w+) .*-> (\d+)/)).filter((m) => !!m).map((m) => `${m![1]} ${m![2]}`);
    expect(moves).toEqual([
      'dispatchAgent 0', 'requestReview 1', 'requestReview 0',
      'dispatchAgent 0', 'submitReview 0',
      'dispatchAgent 0', 'submitFixes 0',
      'dispatchAgent 0', 'submitBreakit 0',
      'dispatchAgent 0', 'submitWalkthrough 0',
      'dispatchAgent 0', 'submitTweaks 0',
      'dispatchAgent 0', 'submitMerge 0',
      'dispatchAgent 0', 'submitCi 0',
    ]);
    expect(history.filter((l) => / wst report /.test(l))).toHaveLength(2);
    // Each stage's last closer passed every criterion, and the build's first one is on record as refused.
    const runs = fs.readdirSync(path.join(w.state, 'runs')).flatMap((day) => fs.readdirSync(path.join(w.state, 'runs', day)).filter((r) => r.startsWith('greeting-1-')).map((r) => path.join(w.state, 'runs', day, r)));
    expect(runs.map((r) => path.basename(r).replace(/-\d+$/, '')).sort()).toEqual(['breakit', 'build', 'ci', 'fix', 'merge', 'review', 'tweaks', 'walkthrough'].map((s) => `greeting-1-${s}`));
    for (const r of runs) {
      const verdicts = fs.readFileSync(path.join(r, 'verdicts.jsonl'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
      // A closer's verdicts start with C1; the last call's are those from the last C1 on.
      const last = verdicts.slice(verdicts.map((v) => v.id).lastIndexOf('C1'));
      expect(last.length, path.basename(r)).toBeGreaterThan(1);
      expect(last.filter((v) => !v.ok), path.basename(r)).toEqual([]);
      if (path.basename(r).startsWith('greeting-1-build')) expect(verdicts.some((v) => v.id === 'C4' && !v.ok)).toBe(true);
    }
    // What Mason was told is on record too.
    expect(fs.readFileSync(path.join(w.state, 'outbox.jsonl'), 'utf8')).toContain(ITEM);
  }, 300_000);
});
