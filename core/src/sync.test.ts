// sync.ts (the cloud design 4.3, 4.6, 7.1 item 2): a cloud slot's git and files between this machine and the
// stand-in host (testing/cloud-host.ts), merges both ways, the compare-and-swap, a restack's rewritten branch, the
// bundle, and the vault files each stage gets against what its prompt names.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadWorkflow } from './definitions.ts';
import { getItem, getRepo, prop, slotPlace } from './items.ts';
import { writeStreamJson } from './sessions.ts';
import { lockPath, workflowDir } from './paths.ts';
import { placeLibrary } from './state.ts';
import { gitHere, mergeThree, pullUp, pushDown, sendFiles, sendMediaAhead, stageFiles, SyncRefusal, syncTexts, takeLeftBehind } from './sync.ts';
import type { SyncTarget } from './sync.ts';
import { makeCloud } from './testing/cloud-host.ts';
import type { Cloud } from './testing/cloud-host.ts';
import { addLibrary, makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

let w: World;
let cloud: Cloud;
let shadow: string;
let run: string;
let note: string;
let clone: string;
const BRANCH = 'claude/ky/cloud-1';
const NOTE_BODY = '\n## Hand-over\n\n(none yet)\n\n## Notes\n\nMason: first thoughts.\n';

beforeEach(() => {
  w = makeWorld();
  cloud = makeCloud(w);
  shadow = w.slot('f');
  clone = `${cloud.root}/wt/ky/f`;
  run = path.join(w.state, 'runs', '2026-12-21', 'cloud-1-build-1');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ item: 'Cloud 1', stage: 'build' }));
  fs.writeFileSync(path.join(run, 'known-issues.md'), 'None.\n');
  note = writeItemNote(w, 'Cloud 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'f', holds: ['slot:f'], branch: BRANCH, run }, 'Active');
  fs.appendFileSync(note, NOTE_BODY);
});

const target = (stage = 'build'): SyncTarget => ({ run, host: cloud.host(), shadow, item: 'Cloud 1', stage });
const there = (local: string): string => local.replace(/\\/g, '/').replace(w.root.replace(/\\/g, '/'), `${cloud.root}/Obsidian`);
const cloudNote = (): string => there(note);

/** The session's work on the host: a branch from where the slot was, a commit, and the note's Hand-over. */
function sessionBuilds(text = 'built on the cloud\n'): string {
  w.git(clone, 'checkout', '-q', '-b', BRANCH);
  return w.commit(clone, 'greeting.txt', text, 'build on the host');
}

describe('git across to a host that hangs (12/23: one push held every tick for 14 minutes)', () => {
  /** A git command that notes each try, and hangs the first `hangs` times. */
  const slow = (hangs: number): string[] => ['-c', `alias.slow=!echo x >> tries.txt; if [ $(wc -l < tries.txt) -le ${hangs} ]; then exec sleep 20; fi; echo there`, 'slow'];
  const tries = (): number => fs.readFileSync(path.join(shadow, 'tries.txt'), 'utf8').trim().split('\n').length;

  it('is ended and tried again, and what the second try says counts', () => {
    expect(gitHere(shadow, slow(1), [2000, 20_000])).toEqual({ code: 0, out: 'there' });
    expect(tries()).toBe(2);
  });

  it('fails, saying so, when every try hangs', () => {
    const r = gitHere(shadow, slow(9), [1000, 1000]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('gave up after 1 s, 2 times');
    expect(tries()).toBe(2);
  });

  it("doesn't repeat a command that failed by itself", () => {
    expect(gitHere(shadow, ['-c', 'alias.no=!echo x >> tries.txt; exit 3', 'no'], [20_000, 20_000]).code).toBe(3);
    expect(tries()).toBe(1);
  });
});

describe('the screenshots go over the line once', () => {
  const picture = (run: string, name: string, fill: number): string => {
    const file = path.join(w.vault, 'media', 'Cloud 1', run, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(700_000, fill));
    return file;
  };
  const send = (files: string[]): string[] => {
    const crossed: string[] = [];
    sendFiles(cloud.host(), files, (f) => { if (f.data !== null) crossed.push(path.posix.basename(path.posix.dirname(f.path)) + '/' + path.posix.basename(f.path)); });
    return crossed;
  };

  it('sends the same picture of two runs once, and nothing the host holds already', () => {
    const files = [picture('run-1', 'a.png', 1), picture('run-1', 'b.png', 2), picture('run-2', 'a.png', 1), picture('run-2', 'b.png', 3)];
    expect(send(files)).toEqual(['run-1/a.png', 'run-1/b.png', 'run-2/b.png']);
    for (const f of files) {
      expect(fs.readFileSync(there(f)).equals(fs.readFileSync(f))).toBe(true);
      expect(Math.abs(fs.statSync(there(f)).mtimeMs - fs.statSync(f).mtimeMs)).toBeLessThan(2);
    }
    expect(send(files)).toEqual([]);
    // A picture changed there, though it has the same size, comes again; so does one that went missing.
    fs.writeFileSync(there(files[1]), Buffer.alloc(700_000, 9));
    fs.rmSync(there(files[3]));
    expect(send(files)).toEqual(['run-1/b.png', 'run-2/b.png']);
    for (const f of files) expect(fs.readFileSync(there(f)).equals(fs.readFileSync(f))).toBe(true);
  });

  it('goes ahead of the dispatch only for a waiting stage that walks the site, and never fails it', () => {
    const file = picture('run-1', 'a.png', 1);
    expect(sendMediaAhead(cloud.host(), getItem('Cloud 1'), 'design-fix')).toBe(0);   // it's running: the host's files are newer
    writeItemNote(w, 'Cloud 1', { status: 'active', stage: 'design-fix', stage_state: 'pending', slot: 'f', holds: ['slot:f'], branch: BRANCH, run }, 'Active');
    expect(sendMediaAhead(cloud.host(), getItem('Cloud 1'), 'fix')).toBe(0);
    expect(fs.existsSync(there(file))).toBe(false);
    expect(sendMediaAhead(cloud.host(), getItem('Cloud 1'), 'design-fix')).toBe(1);
    expect(fs.existsSync(there(file))).toBe(true);
    expect(sendMediaAhead({ ...cloud.host(), root: '/nowhere' }, getItem('Cloud 1'), 'design-fix')).toBe(0);
  });
});

describe('down to the host and back', () => {
  it("sends the reports in the item's media folder with its note, without the screenshots, and never to a hostile stage (12/23)", () => {
    const media = path.join(w.vault, 'media', 'Cloud 1');
    const report = path.join(media, 'live-run-2.md');
    const shot = path.join(media, 'run-1', 'a.png');
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    fs.writeFileSync(report, '# Live run 2\n');
    fs.writeFileSync(shot, 'png');
    pushDown(target('review'));
    expect(fs.existsSync(there(report))).toBe(false);
    pushDown(target('build'));
    expect(fs.readFileSync(there(report), 'utf8')).toBe('# Live run 2\n');
    expect(fs.existsSync(there(shot))).toBe(false);
  });

  it('brings the finished recording back while the session runs, and its raw videos only at the end (12/22)', () => {
    pushDown(target('walkthrough'));
    const media = path.join(w.vault, 'media', 'Cloud 1', 'run-1');
    const onHost = (name: string): void => {
      fs.mkdirSync(path.posix.dirname(`${there(media)}/${name}`), { recursive: true });
      fs.writeFileSync(`${there(media)}/${name}`, name);
    };
    for (const name of ['walkthrough.mp4', 'raw/page.webm', 'frames/1.png', 'shot.png']) onHost(name);
    const here = (name: string): boolean => fs.existsSync(path.join(media, name));
    pullUp(target('walkthrough'));
    expect([here('walkthrough.mp4'), here('shot.png'), here('raw/page.webm'), here('frames/1.png')]).toEqual([true, true, false, false]);
    pullUp(target('walkthrough'), { final: true });
    expect([here('raw/page.webm'), here('frames/1.png')]).toEqual([true, true]);
  });

  it("puts the host's clone where the slot is, sends the note, doc and run folder, and brings the build's branch back here", () => {
    const streamFile = writeStreamJson(getItem('Cloud 1'), getRepo('app'), 'f');
    fs.writeFileSync(streamFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(streamFile, 'utf8')), cpus: 999 }));
    const sent = pushDown(target());
    expect(sent.tools).toBe(''); // the stand-in host's workstation_tools is this one: the same commit, nothing pushed
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(w.git(shadow, 'rev-parse', 'HEAD'));
    expect(fs.readFileSync(cloudNote(), 'utf8')).toBe(fs.readFileSync(note, 'utf8'));
    expect(fs.existsSync(there(w.doc))).toBe(true);
    expect(fs.readFileSync(`${cloud.root}/wst-state/${path.relative(w.state, run).replace(/\\/g, '/')}/known-issues.md`, 'utf8')).toBe('None.\n');
    // The cloud's stream.json has the host's folders; the shadow's names the host.
    expect(JSON.parse(fs.readFileSync(`${clone}/stream.json`, 'utf8')).repos.app).toBe(clone);
    // No more CPUs than the host has (12/22: cloud-1 has 8, and docker refused the slot's 12); the shadow keeps its own.
    expect(JSON.parse(fs.readFileSync(`${clone}/stream.json`, 'utf8')).cpus).toBe(os.availableParallelism());
    expect(JSON.parse(fs.readFileSync(`${clone}/stream.json`, 'utf8')).heavyJobs).toBeUndefined(); // a machine at home's only
    expect(JSON.parse(fs.readFileSync(path.join(shadow, 'stream.json'), 'utf8')).cpus).toBe(999);
    expect(JSON.parse(fs.readFileSync(path.join(shadow, 'stream.json'), 'utf8')).host).toBe('cloud-1');
    expect(fs.readFileSync(`${clone}/.git/info/exclude`, 'utf8')).toContain('/stream.json');

    const head = sessionBuilds();
    fs.writeFileSync(`${cloud.root}/wst-state/${path.relative(w.state, run).replace(/\\/g, '/')}/findings.md`, 'Nothing found.\n');
    const back = pullUp(target());
    expect(back.moved).toBe(true);
    expect(w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(head);
    expect(w.git(shadow, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(fs.readFileSync(path.join(shadow, 'greeting.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('built on the cloud\n');
    expect(fs.readFileSync(path.join(run, 'findings.md'), 'utf8')).toBe('Nothing found.\n');
  });

  it('merges a session write and a kernel write in different sections, both ways, and the base moves on', () => {
    pushDown(target());
    fs.writeFileSync(cloudNote(), fs.readFileSync(cloudNote(), 'utf8').replace('(none yet)', 'Built the thing.'));
    fs.writeFileSync(note, fs.readFileSync(note, 'utf8').replace('Mason: first thoughts.', 'Mason: first thoughts. And a second.'));
    const back = pullUp(target());
    expect(back.texts.find((t) => t.kind === 'note')).toMatchObject({ wroteHere: true, wroteThere: true });
    for (const text of [fs.readFileSync(note, 'utf8'), fs.readFileSync(cloudNote(), 'utf8')]) {
      expect(text).toContain('Built the thing.');
      expect(text).toContain('And a second.');
    }
    expect(fs.readFileSync(path.join(run, 'sync', 'note-base.md'), 'utf8')).toBe(fs.readFileSync(note, 'utf8'));
    // Nothing new on either side: nothing written.
    expect(pullUp(target()).texts.find((t) => t.kind === 'note')).toMatchObject({ wroteHere: false, wroteThere: false });
  });

  it("doesn't wait for the kernel's lock when nothing changed, and takes it as soon as something did (12/23)", () => {
    pushDown(target());
    // Held by a live process: withLock would wait two minutes for it, then throw.
    fs.writeFileSync(lockPath(), JSON.stringify({ pid: process.ppid, at: new Date().toISOString() }));
    const asked = Date.now();
    expect(syncTexts(target()).find((x) => x.kind === 'note')).toEqual({ kind: 'note', wroteHere: false, wroteThere: false });
    expect(Date.now() - asked).toBeLessThan(30_000);
    // Freed only by the timer's process: a change waits for that, then is merged under the lock.
    fs.writeFileSync(cloudNote(), fs.readFileSync(cloudNote(), 'utf8').replace('(none yet)', 'Built the thing.'));
    const freed = path.join(w.root, 'freed.txt');
    spawn(process.execPath, ['-e', `setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(freed)}, 'x'); require('fs').rmSync(${JSON.stringify(lockPath())}); }, 1500)`], { stdio: 'ignore', windowsHide: true });
    expect(syncTexts(target()).find((x) => x.kind === 'note')).toMatchObject({ wroteHere: true });
    expect(fs.existsSync(freed)).toBe(true);
    expect(fs.readFileSync(note, 'utf8')).toContain('Built the thing.');
  });

  it('a clash writes nothing on either side, keeps the host copy, and blocks the item', () => {
    pushDown(target());
    fs.writeFileSync(cloudNote(), fs.readFileSync(cloudNote(), 'utf8').replace('Mason: first thoughts.', 'Session: my thoughts.'));
    fs.writeFileSync(note, fs.readFileSync(note, 'utf8').replace('Mason: first thoughts.', 'Mason: other thoughts.'));
    const cloudText = fs.readFileSync(cloudNote(), 'utf8');
    expect(() => pullUp(target())).toThrow(SyncRefusal);
    const item = getItem('Cloud 1');
    expect(prop(item, 'status')).toBe('blocked');
    expect(prop(item, 'blocked_reason')).toMatch(/changed here and on cloud-1 in the same place \(Notes\)/);
    expect(item.text).toContain('Mason: other thoughts.');
    expect(item.text).not.toContain('Session: my thoughts.');
    expect(fs.readFileSync(cloudNote(), 'utf8')).toBe(cloudText);
    expect(fs.readFileSync(path.join(run, 'sync', 'note-from-cloud.md'), 'utf8')).toBe(cloudText);
  });

  describe("two sessions on one host, whose copy of the plan doc they share (12/23: VAMP 31 was blocked over VAMP 23's phase)", () => {
    let other: SyncTarget;
    const docThere = (): string => fs.readFileSync(there(w.doc), 'utf8');
    const session = (r: string, item: string): void => fs.writeFileSync(path.join(r, 'session.json'), JSON.stringify({ item, stage: 'build', host: 'cloud-1' }));

    beforeEach(() => {
      cloud = makeCloud(w, { props: { slots: 'app=f g' } });
      const run2 = path.join(w.state, 'runs', '2026-12-21', 'cloud-2-build-1');
      fs.mkdirSync(run2, { recursive: true });
      writeItemNote(w, 'Cloud 2', { status: 'active', stage: 'build', stage_state: 'running', slot: 'g', holds: ['slot:g'], branch: 'claude/ky/cloud-2', phase: '7.8', run: run2 }, 'Active');
      other = { run: run2, host: cloud.host(), shadow: w.slot('g'), item: 'Cloud 2', stage: 'build' };
      session(run, 'Cloud 1');
      session(run2, 'Cloud 2');
      fs.appendFileSync(w.doc, '\n- [ ] the box\n');
    });

    it("one's edit, taken home half done by its own sync, doesn't clash in the other's", () => {
      pushDown(target());
      pushDown(other);
      fs.writeFileSync(there(w.doc), docThere().replace('- [ ] the box', '- [x] the box'));
      pullUp(target());
      fs.writeFileSync(there(w.doc), docThere().replace('- [x] the box', '- [x] the box\n  - *As built:* so.'));
      pullUp(other);
      expect(prop(getItem('Cloud 2'), 'status')).toBe('active');
      expect(fs.readFileSync(w.doc, 'utf8')).toContain('- [x] the box\n  - *As built:* so.');
      expect(pullUp(target()).texts.find((x) => x.kind === 'doc')).toMatchObject({ wroteHere: false, wroteThere: false });
    });

    it("a dispatch keeps what a running session there wrote since its last sync, and brings what changed here", () => {
      pushDown(target());
      fs.writeFileSync(there(w.doc), docThere().replace('- [ ] the box', '- [x] the box'));
      const text = fs.readFileSync(w.doc, 'utf8');
      fs.writeFileSync(w.doc, `Mason's line.\n${text}`);
      pushDown(other);
      for (const doc of [docThere(), fs.readFileSync(w.doc, 'utf8')]) {
        expect(doc).toContain('- [x] the box');
        expect(doc).toContain("Mason's line.");
      }
    });

    it('a dispatch sends the doc over what an ended session left there', () => {
      pushDown(target());
      fs.writeFileSync(there(w.doc), docThere().replace('- [ ] the box', '- [x] left behind'));
      fs.writeFileSync(path.join(run, 'end.json'), '{}');
      pushDown(other);
      expect(docThere()).toBe(fs.readFileSync(w.doc, 'utf8'));
      expect(docThere()).not.toContain('left behind');
    });

    it('an edit of the same place here and there still blocks', () => {
      pushDown(target());
      fs.writeFileSync(there(w.doc), docThere().replace('- [ ] the box', '- [x] theirs'));
      fs.writeFileSync(w.doc, fs.readFileSync(w.doc, 'utf8').replace('- [ ] the box', '- [x] ours'));
      expect(() => pullUp(target())).toThrow(SyncRefusal);
      expect(prop(getItem('Cloud 1'), 'status')).toBe('blocked');
      expect(fs.readFileSync(w.doc, 'utf8')).toContain('- [x] ours');
    });
  });

  it("commits made and left detached between two calls move the item's branch, but a merge's or the main branch's don't (12/23)", () => {
    pushDown(target());
    const first = sessionBuilds();
    pullUp(target());
    const tip = (): string => w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`);
    const second = w.commit(clone, 'greeting.txt', 'more\n', 'then detached');
    w.git(clone, 'checkout', '-q', '--detach');
    pullUp(target('merge'));
    expect(tip()).toBe(first);
    pullUp(target());
    expect(tip()).toBe(second);
    expect(w.git(shadow, 'rev-parse', 'HEAD')).toBe(second);
    expect(w.git(shadow, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it("a new attempt's branch takes what the last one left detached, only forward and only from where it last came back", () => {
    pushDown(target());
    const first = sessionBuilds();
    pullUp(target());
    w.git(shadow, 'checkout', '-q', '--detach');
    const second = w.commit(shadow, 'greeting.txt', 'more\n', 'then detached');
    const end = (head: string, stage = 'build'): void => {
      fs.writeFileSync(path.join(run, 'start.json'), JSON.stringify({ stage }));
      fs.writeFileSync(path.join(run, 'end.json'), JSON.stringify({ head }));
    };
    const tip = (): string => w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`);
    end(second, 'merge');
    expect(takeLeftBehind(run, w.repo, BRANCH, 'master')).toBe('');
    end(w.git(w.repo, 'rev-parse', 'master'));
    expect(takeLeftBehind(run, w.repo, BRANCH, 'master')).toBe('');
    expect(tip()).toBe(first);
    end(second);
    expect(takeLeftBehind(run, w.repo, BRANCH, 'master')).toBe(second);
    expect(tip()).toBe(second);
    // The branch moved since it last came back: left alone.
    w.git(w.repo, 'update-ref', `refs/heads/${BRANCH}`, w.git(w.repo, 'rev-parse', 'master'));
    expect(takeLeftBehind(run, w.repo, BRANCH, 'master')).toBe('');
  });

  it('refuses, and blocks the item, when the branch moved here since it went down', () => {
    w.git(w.repo, 'branch', BRANCH, 'master');
    w.git(shadow, 'checkout', '-q', BRANCH);
    pushDown(target('fix'));
    w.commit(clone, 'greeting.txt', 'fixed on the cloud\n', 'fix on the host');
    // Meanwhile here (Mason in another worktree, say), the branch moves.
    const elsewhere = path.join(w.root, 'elsewhere');
    w.git(w.repo, 'worktree', 'add', '-q', '--detach', elsewhere, 'master');
    const mine = w.commit(elsewhere, 'other.txt', 'mine\n', 'moved here');
    w.git(w.repo, 'update-ref', `refs/heads/${BRANCH}`, mine);
    expect(() => pullUp(target('fix'))).toThrow(/moved here/);
    expect(w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(mine);
    expect(prop(getItem('Cloud 1'), 'status')).toBe('blocked');
  });

  it("brings a restack's rewritten (non-fast-forward) branch back", () => {
    w.git(w.repo, 'branch', BRANCH, 'master');
    w.git(shadow, 'checkout', '-q', BRANCH);
    const old = w.commit(shadow, 'greeting.txt', 'before the restack\n', 'the old build');
    pushDown(target('restack'));
    w.git(clone, 'reset', '-q', '--hard', 'master');
    const rewritten = w.commit(clone, 'greeting.txt', 'after the restack\n', 'the build, restacked');
    pullUp(target('restack'));
    expect(w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(rewritten);
    // Not a descendant of the old tip: its parent is master, which the old build was on top of.
    expect(w.git(w.repo, 'rev-parse', `${rewritten}~1`)).toBe(w.git(w.repo, 'rev-parse', 'master'));
    expect(w.git(w.repo, 'rev-parse', `${old}~1`)).toBe(w.git(w.repo, 'rev-parse', 'master'));
    expect(w.git(shadow, 'rev-parse', 'HEAD')).toBe(rewritten);
  });

  it("refuses to overwrite a branch the host has at a commit this machine hasn't got", () => {
    w.git(w.repo, 'branch', BRANCH, 'master');
    w.git(shadow, 'checkout', '-q', BRANCH);
    pushDown(target('fix'));
    w.commit(clone, 'greeting.txt', 'never came back\n', 'lost work');
    // A second stage's dispatch, before anything came back.
    expect(() => pushDown(target('fix'))).toThrow(/hasn't got/);
  });

  it("sends the notes of the items it waits for as they are now, over what their own stages left on the host (12/24)", () => {
    const old = path.join(w.vault, 'Active', 'The fix.md');
    fs.mkdirSync(path.dirname(there(old)), { recursive: true });
    fs.writeFileSync(there(old), 'stage: review\n');
    const fix = writeItemNote(w, 'The fix', { status: 'completed', completed_on: '2026-12-24', pushed_commit: '00fbd27' }, 'Completed/2026/12/24');
    // Another one's session is writing its note on this host now: its copy there is newer than the one here.
    const busyRun = path.join(w.state, 'runs', '2026-12-21', 'busy-build-1');
    fs.mkdirSync(busyRun, { recursive: true });
    fs.writeFileSync(path.join(busyRun, 'session.json'), JSON.stringify({ item: 'Busy', stage: 'build', host: cloud.host().name }));
    const busy = writeItemNote(w, 'Busy', { status: 'active', stage: 'build', stage_state: 'running', run: busyRun }, 'Active');
    fs.writeFileSync(there(busy), 'written there\n');
    note = writeItemNote(w, 'Cloud 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'f', holds: ['slot:f'], branch: BRANCH, depends_on: ['[[The fix]]', '[[Busy]]'], run }, 'Active');
    pushDown(target('review'));
    expect(fs.existsSync(there(old))).toBe(true);
    expect(fs.existsSync(there(fix))).toBe(false);
    pushDown(target());
    expect(fs.readFileSync(there(fix), 'utf8')).toBe(fs.readFileSync(fix, 'utf8'));
    expect(fs.existsSync(there(old))).toBe(false);
    expect(fs.readFileSync(there(busy), 'utf8')).toBe('written there\n');
    // Once that session has ended, its note goes down like any other.
    fs.writeFileSync(path.join(busyRun, 'end.json'), '{}');
    pushDown(target());
    expect(fs.readFileSync(there(busy), 'utf8')).toBe(fs.readFileSync(busy, 'utf8'));
  });

  it("sends a stacked item's base commit, and a finding item's finding and replay script, to the host (12/22)", () => {
    // The base: another item's branch, ahead of master, that this machine has but the host has never seen.
    const BASE = 'claude/ky/the-base';
    const elsewhere = path.join(w.root, 'base-wt');
    w.git(w.repo, 'worktree', 'add', '-q', '-b', BASE, elsewhere, 'master');
    const baseCommit = w.commit(elsewhere, 'base.txt', 'the base\n', 'the base item');
    const script = 'media/The base/breakit/replay.mjs';
    fs.mkdirSync(path.dirname(path.join(w.vault, script)), { recursive: true });
    fs.writeFileSync(path.join(w.vault, script), 'console.log("FAIL");\n');
    fs.mkdirSync(path.join(w.vault, 'Findings'), { recursive: true });
    const finding = path.join(w.vault, 'Findings', 'A finding.md');
    fs.writeFileSync(finding, `---\nfileClass: Finding\nkind: security\nreplay_script: ${script}\n---\n# A finding\n`);
    note = writeItemNote(w, 'Cloud 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'f', holds: ['slot:f'], branch: BRANCH, base: BASE, base_commit: baseCommit, finding: '[[A finding]]', run }, 'Active');
    pushDown(target());
    expect(w.git(clone, 'cat-file', '-t', baseCommit)).toBe('commit');
    expect(w.git(clone, 'rev-parse', `refs/heads/${BASE}`)).toBe(baseCommit);
    expect(fs.readFileSync(there(finding), 'utf8')).toBe(fs.readFileSync(finding, 'utf8'));
    expect(fs.existsSync(there(path.join(w.vault, script)))).toBe(true);
    // The host's clone is still where the slot is: the build makes its branch from the base itself.
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(w.git(shadow, 'rev-parse', 'HEAD'));
  });

  it("takes back only the session's new or bigger files, never the kernel's own", () => {
    pushDown(target());
    const runThere = `${cloud.root}/wst-state/${path.relative(w.state, run).replace(/\\/g, '/')}`;
    fs.writeFileSync(path.join(run, 'wst.jsonl'), '{"here":1}\n');
    fs.writeFileSync(`${runThere}/wst.jsonl`, '{"the host should never write this":1}\n'.repeat(3));
    fs.writeFileSync(`${runThere}/breakit.md`, '# Break it\n');
    const back = pullUp(target());
    expect(back.files).toBe(1);
    expect(fs.readFileSync(path.join(run, 'wst.jsonl'), 'utf8')).toBe('{"here":1}\n');
    expect(fs.readFileSync(path.join(run, 'breakit.md'), 'utf8')).toBe('# Break it\n');
    expect(pullUp(target()).files).toBe(0);
  });
});

describe('co-dev: the library beside the app on the host', () => {
  const HALF = 'claude/hw/cloud-1-hw';
  const OWN = 'claude/hw/cloud-1-breakit-fix';
  let library: string;
  let libClone: string;
  let half: string;

  beforeEach(() => {
    library = addLibrary(w).folder;
    libClone = `${cloud.root}/wt/hw/f`;
    w.git(library, 'checkout', '-q', '-b', HALF);
    half = w.commit(library, 'csv.txt', 'csv\n', 'the library half');
    w.git(library, 'checkout', '-q', 'master');
    note = writeItemNote(w, 'Cloud 1', { status: 'active', stage: 'build', stage_state: 'running', slot: 'f', holds: ['slot:f'], branch: BRANCH, honuware_branch: HALF, run }, 'Active');
    placeLibrary(getRepo('server_components'), 'f', HALF);
  });

  it("puts the host's library clone on the honuware branch, and its stream.json builds with that clone", () => {
    writeStreamJson(getItem('Cloud 1'), getRepo('app'), 'f');
    pushDown(target());
    expect(w.git(libClone, 'rev-parse', 'HEAD')).toBe(half);
    expect(fs.existsSync(`${libClone}/csv.txt`)).toBe(true);
    expect(w.git(clone, 'rev-parse', 'HEAD')).toBe(w.git(shadow, 'rev-parse', 'HEAD'));
    const stream = JSON.parse(fs.readFileSync(`${clone}/stream.json`, 'utf8'));
    expect(stream).toMatchObject({ honuwareCoDev: true, repos: { app: clone, server_components: libClone } });
    // The app's own work still comes back, and an untouched library brings nothing.
    const head = sessionBuilds();
    expect(pullUp(target())).toMatchObject({ moved: true, library: [] });
    expect(w.git(w.repo, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(head);
    // The half moves here (a restack): the next stage has it there.
    w.git(library, 'checkout', '-q', HALF);
    const moved = w.commit(library, 'csv.txt', 'csv, restacked\n', 'restacked');
    w.git(library, 'checkout', '-q', 'master');
    placeLibrary(getRepo('server_components'), 'f', HALF);
    pushDown(target('fix'));
    expect(w.git(libClone, 'rev-parse', 'HEAD')).toBe(moved);
  });

  it("brings back a honuware branch the session made, and a later stage on another host starts with it", () => {
    pushDown(target('breakit-fix'));
    w.git(libClone, 'checkout', '-q', '-b', OWN);
    const first = w.commit(libClone, 'fix.txt', 'one\n', 'a honuware fix');
    expect(pullUp(target('breakit-fix')).library).toEqual([OWN]);
    expect(w.git(library, 'rev-parse', `refs/heads/${OWN}`)).toBe(first);
    const second = w.commit(libClone, 'fix.txt', 'two\n', 'and another');
    expect(pullUp(target('breakit-fix')).library).toEqual([OWN]);
    expect(pullUp(target('breakit-fix')).library).toEqual([]);
    expect(w.git(library, 'rev-parse', `refs/heads/${OWN}`)).toBe(second);
    // The half itself never moved.
    expect(w.git(library, 'rev-parse', `refs/heads/${HALF}`)).toBe(half);
    fs.rmSync(libClone, { recursive: true, force: true });
    pushDown(target('design-fix'));
    expect(w.git(libClone, 'rev-parse', `refs/heads/${OWN}`)).toBe(second);
    expect(w.git(libClone, 'rev-parse', 'HEAD')).toBe(half);
  });

  it('brings back with the next stage a honuware branch whose own session was lost before it came back', () => {
    pushDown(target('breakit-fix'));
    w.git(libClone, 'checkout', '-q', '-b', OWN);
    const lost = w.commit(libClone, 'fix.txt', 'one\n', 'a honuware fix');
    pushDown(target('breakit-fix'));
    expect(pullUp(target('breakit-fix')).library).toEqual([OWN]);
    expect(w.git(library, 'rev-parse', `refs/heads/${OWN}`)).toBe(lost);
  });

  it('blocks the item, and overwrites nothing, when its honuware branch moved here meanwhile', () => {
    w.git(library, 'branch', OWN, HALF);
    pushDown(target('breakit-fix'));
    w.git(libClone, 'checkout', '-q', OWN);
    w.commit(libClone, 'fix.txt', 'there\n', 'on the host');
    w.git(library, 'checkout', '-q', OWN);
    const mine = w.commit(library, 'fix.txt', 'here\n', 'here');
    expect(() => pullUp(target('breakit-fix'))).toThrow(/honuware branch claude\/hw\/cloud-1-breakit-fix moved here/);
    expect(w.git(library, 'rev-parse', `refs/heads/${OWN}`)).toBe(mine);
    expect(prop(getItem('Cloud 1'), 'status')).toBe('blocked');
  });

  it("refuses to go down over uncommitted changes in the host's library clone", () => {
    pushDown(target());
    fs.writeFileSync(`${libClone}/csv.txt`, 'half an edit\n');
    expect(() => pushDown(target('fix'))).toThrow(/wt\/hw\/f has uncommitted changes/);
  });

  it("runs the library's own item in the host's slot of the same letter", () => {
    const lib = getRepo('server_components');
    const libShadow = slotPlace(lib, 'f').folder;
    writeItemNote(w, 'Cloud 1', { repo: '[[server_components]]', project: '[[Honuware]]', status: 'active', stage: 'build', stage_state: 'running', slot: 'f', holds: ['slot:f'], branch: 'claude/hw/cloud-1', run }, 'Active');
    w.git(libShadow, 'checkout', '-q', '--detach', 'master');
    writeStreamJson(getItem('Cloud 1'), lib, 'f');
    const t = { ...target(), shadow: libShadow };
    pushDown(t);
    w.git(libClone, 'checkout', '-q', '-b', 'claude/hw/cloud-1');
    const head = w.commit(libClone, 'new.txt', 'new\n', 'built there');
    expect(pullUp(t).moved).toBe(true);
    expect(w.git(library, 'rev-parse', 'refs/heads/claude/hw/cloud-1')).toBe(head);
    expect(JSON.parse(fs.readFileSync(`${libClone}/stream.json`, 'utf8')).repos.server_components).toBe(libClone);
  });
});

describe('the three-way merge', () => {
  it('is clean for edits in different places, and counts a clash in the same one', () => {
    const base = 'a\n\nb\n\nc\n';
    expect(mergeThree('A\n\nb\n\nc\n', base, 'a\n\nb\n\nC\n')).toEqual({ text: 'A\n\nb\n\nC\n', clashes: 0 });
    expect(mergeThree('a\n\nB1\n\nc\n', base, 'a\n\nB2\n\nc\n').clashes).toBe(1);
  });
});

describe('the vault files each stage gets', () => {
  it("covers every vault file a slot stage's prompt names, unless its settings deny reading it", () => {
    const workflow = loadWorkflow();
    const common = fs.readFileSync(path.join(workflowDir(), 'prompts', 'common.md'), 'utf8');
    const checked: string[] = [];
    for (const def of workflow.stages.values()) {
      if (!def.needsSlot || def.name === 'merge' || def.settings.startsWith('(none')) continue;
      const text = fs.readFileSync(path.join(workflowDir(), 'prompts', `${def.prompt}.md`), 'utf8') + '\n' + common;
      const settings = JSON.stringify(JSON.parse(fs.readFileSync(path.join(workflowDir(), 'settings', `${def.settings}.json`), 'utf8')).permissions?.deny ?? []);
      const deniesWorkVault = settings.includes('Read(//c/Users/mason/Documents/Obsidian/Agent Work/**)');
      const f = stageFiles(def.name);
      if (/\{note\}/.test(text) && !deniesWorkVault) expect(f.note, `${def.name} names {note}`).toBe(true);
      if (/\{doc\}/.test(text)) expect(f.doc, `${def.name} names {doc}`).toBe(true);
      if (/\{vault\}[\\/]media/.test(text) && !deniesWorkVault) expect(f.media, `${def.name} names {vault}\\media`).toBe(true);
      if (/\{option_of\}/.test(text) && !deniesWorkVault) expect(f.parent, `${def.name} names {option_of}'s note`).toBe(true);
      if (deniesWorkVault) expect(f.note, `${def.name} may not read the work vault, so its note isn't sent`).toBe(false);
      checked.push(def.name);
    }
    expect(checked).toEqual(expect.arrayContaining(['build', 'review', 'fix', 'walkthrough', 'breakit']));
  });
});
