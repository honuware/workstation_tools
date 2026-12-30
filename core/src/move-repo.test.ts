// `wst moveRepo`: a repo's address in its note and the note's template copy, on scratch copies of both. knottyyoga's
// own template note is one of the texts it's tried on, with the address the repo is moving to.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listRepos } from './items.ts';
import { parseArgs } from './kernel.ts';
import { movedNote, moveRepo } from './move-repo.ts';
import { toolsDir } from './paths.ts';
import { repoNoteProblems } from './reponotes.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { readNote } from './vault.ts';
import { main } from './wst.ts';

const OLD = 'https://gitlab.com/knotty-yoga/knottyyoga.git';
const NEW = 'https://github.com/honuware/knottyyoga.git';
const CI = 'GitHub Actions: checks on GitHub, the nightly here (runner github-runner)';

let w: World;
let live: string;
let copy: string;
let starts: string;
const run = (...more: string[]): string[] => moveRepo(parseArgs(['app', '--remote', NEW, '--host', 'GitHub', '--ci', CI, '--starts-file', starts, ...more]), () => copy);
const both = (): string[] => [live, copy].map((f) => fs.readFileSync(f, 'utf8'));
const noStage = (): void => { for (const v of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) delete process.env[v]; };

beforeEach(() => {
  noStage();
  w = makeWorld();
  live = path.join(w.vault, 'Repos', 'app.md');
  fs.writeFileSync(live, fs.readFileSync(live, 'utf8').replace('main_branch: master', `remote: ${OLD}\nhost: GitLab\nci: GitLab CI\nmain_branch: master`).replace('| Nothing. |', '| CI only, on the GitLab runner. |'));
  // The copy has words of its own and Windows line ends, and keeps both.
  copy = path.join(w.root, 'template.md');
  fs.writeFileSync(copy, `${fs.readFileSync(live, 'utf8')}\n## Notes\n\nOnly in the copy.\n`.replace(/\n/g, '\r\n'));
  starts = path.join(w.root, 'starts.txt');
  fs.writeFileSync(starts, 'The `Checks` workflow on GitHub: a | b.\nNothing deploys.\n');
  w.git(w.repo, 'remote', 'set-url', 'origin', NEW);
});
afterEach(noStage);

describe('wst moveRepo', () => {
  it('changes the note and its copy at once, and the kernel then finds no problem with the repo', () => {
    expect(repoNoteProblems()).toEqual([`app: the note says remote ${OLD}, but ${w.repo} has ${NEW}.`]);
    const out = run();
    for (const f of [live, copy]) {
      const text = fs.readFileSync(f, 'utf8');
      expect(readNote(f).props).toMatchObject({ remote: NEW, host: 'GitHub', ci: CI, main_branch: 'master', short_name: 'ky' });
      expect(text).toContain('| **What a push to `master` starts** | The `Checks` workflow on GitHub: a \\| b. Nothing deploys. |');
      expect(text).toContain('| **What Claude may do in git** | Commit on `claude/...` branches;');
      expect(text).not.toMatch(/gitlab/i);
    }
    expect(fs.readFileSync(copy, 'utf8')).toContain('\r\nOnly in the copy.\r\n');
    expect(fs.readFileSync(copy, 'utf8')).not.toMatch(/[^\r]\n/);
    expect(repoNoteProblems()).toEqual([]);
    expect(out).toContain("app's note has no problems.");
    expect(out).toContain('Commit the copy in workstation_tools.');
    // Run again, it changes nothing.
    const after = both();
    expect(run().filter((l) => /already so/.test(l))).toHaveLength(2);
    expect(both()).toEqual(after);
  });

  it('says what it would change with --dry-run, and names the lines that still speak of the old host', () => {
    fs.appendFileSync(live, '\nThe GitLab runner is on this PC.\n');
    const before = both();
    const out = run('--dry-run');
    expect(both()).toEqual(before);
    expect(out.filter((l) => /would change/.test(l))).toHaveLength(2);
    const line = before[0].split('\n').findIndex((l) => l.startsWith('The GitLab runner')) + 1;
    expect(out).toContain(`${live}:${line} still names GitLab: read it, and put it right if it's no longer so.`);
  });

  it('says so when there is no copy, and names any other problem the repo has', () => {
    fs.rmSync(copy);
    fs.writeFileSync(live, fs.readFileSync(live, 'utf8').replace(/^database_prefix: .*$/m, 'database_prefix: wrong'));
    const out = run();
    expect(out).toContain(`${copy} isn't there, so there was no copy to change.`);
    expect(out.join('\n')).toMatch(/Problem: app: database_prefix must start with stream_/);
    expect(out).not.toContain("app's note has no problems.");
  });

  it('changes nothing while the checkout still has the old address, or an item there is merging or waiting for CI', () => {
    const before = both();
    w.git(w.repo, 'remote', 'set-url', 'origin', OLD);
    expect(() => run()).toThrow(`still has ${OLD} as its origin`);
    // The same address in its other form will do.
    w.git(w.repo, 'remote', 'set-url', 'origin', 'git@github.com:honuware/knottyyoga.git');
    for (const stage of ['merge', 'ci']) {
      writeItemNote(w, 'Beta 1', { status: 'active', stage, stage_state: 'pending' }, 'Active');
      expect(() => run()).toThrow(`Beta 1 (${stage}) in app is still at the old address`);
    }
    expect(both()).toEqual(before);
    writeItemNote(w, 'Beta 1', { status: 'active', stage: 'build', stage_state: 'running' }, 'Active');
    expect(run()).toContain("app's note has no problems.");
  });

  it('changes nothing while an item there is stopped in its merge or its CI, whose check would look for the push at the new address', () => {
    const before = both();
    // What `submitCi --state running` leaves after its last check: the old host's pipeline may still be going.
    const stopped = { status: 'blocked', stage: 'ci', stage_state: 'pending', ci_state: 'running', ci_checks: 12, holds: ['merge:app'], blocked_reason: "CI hasn't finished after two hours" };
    writeItemNote(w, 'Beta 1', stopped, 'Active');
    expect(() => run()).toThrow('Beta 1 (ci, blocked) in app is still at the old address');
    expect(() => run('--dry-run')).toThrow('Beta 1 (ci, blocked)');
    for (const [status, stage] of [['waiting-decision', 'ci'], ['blocked', 'merge'], ['waiting-decision', 'merge']]) {
      writeItemNote(w, 'Beta 1', { ...stopped, status, stage }, 'Active');
      expect(() => run()).toThrow(`Beta 1 (${stage}, ${status}) in app is still at the old address`);
    }
    expect(both()).toEqual(before);
    // One that's finished, or back with Mason before its merge, has nothing under way at the old address.
    for (const [status, stage] of [['completed', 'ci'], ['dropped', 'ci'], ['for-you', 'merge']]) {
      writeItemNote(w, 'Beta 1', { ...stopped, status, stage }, 'Active');
      expect(run('--dry-run').filter((l) => /would change/.test(l))).toHaveLength(2);
    }
  });

  it('changes neither note when one of them has no row for what a push starts', () => {
    fs.writeFileSync(copy, fs.readFileSync(copy, 'utf8').replace(/^\| \*\*What a push.*$/m, ''));
    const before = both();
    expect(() => run()).toThrow(/no "What a push to … starts" row/);
    expect(both()).toEqual(before);
  });

  it('refuses a stage, an unknown host, an address on another host, and a missing or empty file', async () => {
    const before = both();
    const argv = (o: Record<string, string> = {}): string[] => ['app', ...Object.entries({ remote: NEW, host: 'GitHub', ci: CI, 'starts-file': starts, ...o }).flatMap(([k, v]) => [`--${k}`, v])];
    const call = (o: Record<string, string> = {}) => () => moveRepo(parseArgs(argv(o)), () => copy);
    expect(call({ host: 'github' })).toThrow(/--host is GitHub or GitLab, not 'github'/);
    expect(call({ host: 'GitLab' })).toThrow(/isn't an address on GitLab/);
    expect(call({ 'starts-file': path.join(w.root, 'gone.txt') })).toThrow(/There's no file/);
    fs.writeFileSync(starts, '\n');
    expect(call()).toThrow(/is empty/);
    expect(() => moveRepo(parseArgs(['app', '--remote', NEW]), () => copy)).toThrow(/moveRepo takes the repo/);
    process.env.WST_RUN = w.root;
    expect(call()).toThrow(/the owner's to run/);
    // The command itself reaches it.
    await expect(main(['moveRepo', ...argv()])).rejects.toThrow(/the owner's to run/);
    expect(both()).toEqual(before);
  });

  it("finds the copy in the folder of the owner who keeps one, and says where it looked when nobody does", () => {
    const own = (name: string): string[] => moveRepo(parseArgs([name, '--remote', NEW, '--host', 'GitHub', '--ci', CI, '--starts-file', starts, '--dry-run']));
    const owners = path.join(toolsDir(), 'owners');
    expect(own('app')).toContain(`${path.join(owners, '(none)', 'Repos', 'app.md')} isn't there, so there was no copy to change.`);
    fs.renameSync(live, path.join(w.vault, 'Repos', 'knottyyoga.md'));
    const out = own('knottyyoga');
    expect(out.some((l) => l.startsWith(`${path.join(owners, 'first-owner', 'Repos', 'knottyyoga.md')}: would change`))).toBe(true);
    expect(out.join('\n')).not.toContain('no copy to change');
  });

  it("works on knottyyoga's own note: only the address and that one row change", () => {
    const text = fs.readFileSync(path.join(toolsDir(), 'owners', 'first-owner', 'Repos', 'knottyyoga.md'), 'utf8').replace(/\r\n/g, '\n');
    const moved = movedNote(text, { remote: 'https://github.com/honuware/elsewhere.git', host: 'none', ci: 'elsewhere', starts: 'Elsewhere.' }, 'knottyyoga');
    const [was, is] = [text.split('\n'), moved.split('\n')];
    expect(is).toHaveLength(was.length);
    expect(is.filter((l, i) => l !== was[i])).toEqual(['remote: https://github.com/honuware/elsewhere.git', 'host: none', 'ci: elsewhere', '| **What a push to `master` starts** | Elsewhere. |']);
    fs.writeFileSync(path.join(w.vault, 'Repos', 'knottyyoga.md'), moved);
    expect(listRepos().map((r) => r.name)).toContain('knottyyoga');
  });
});
