// `wst check repos` (D16, the check-repo-notes skill): the repo notes against the repos and each
// other, and the tick writing what it finds into Status.md's repo_problems (plan 10.2).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCheck } from './checks.ts';
import { repoNote } from './eval/world.ts';
import { readStatus } from './items.ts';
import { parseArgs } from './kernel.ts';
import { normalRemote, repoNoteProblems } from './reponotes.ts';
import { tick } from './tick.ts';
import { makeWorld } from './testing/world.ts';

const note = (w: { vault: string }, name: string) => path.join(w.vault, 'Repos', `${name}.md`);
const edit = (file: string, from: string | RegExp, to: string) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));

describe('the repo notes (wst check repos)', () => {
  it('find nothing wrong in a world whose notes match its repo', async () => {
    makeWorld({ gates: 'app-item' });
    expect(repoNoteProblems()).toEqual([]);
    const r = await runCheck('repos', parseArgs([]));
    expect(r.ok).toBe(true);
    expect(r.lines.join('\n')).toMatch(/The repo notes match the repos, and every slot has its own ports, databases and volumes/);
  });

  it('say what is wrong with each note, starting with its name', async () => {
    const w = makeWorld({ gates: 'app-item' });
    // A second repo whose own checkout takes app's slot b server port, with app's short name, a prefix that
    // isn't stream_, an unknown gate group, no Git section, a remote that isn't its folder's, and no main branch.
    fs.writeFileSync(note(w, 'other'), [
      '---', 'fileClass: Repo', 'project: "[[Knotty]]"', 'short_name: ky', `folder: ${JSON.stringify(w.repo)}`,
      'remote: https://github.com/someone/else.git', 'main_branch: trunk', 'gates: no-such-group', 'server_port: 18280',
      'database_prefix: knottyyoga', 'slots: 0', '---', '# other', '',
    ].join('\n'));
    const problems = repoNoteProblems();
    expect(problems).toEqual(expect.arrayContaining([
      "other: short_name 'ky' is also app's.",
      "other: database_prefix must start with stream_ (only those may be dropped unattended, D8), not 'knottyyoga'.",
      "other: gates 'no-such-group' is neither a gate nor a group in any repo note's ## Gates.",
      'other: no ## Git section (what Claude may do in git, and what a push to the main branch starts).',
      `other: the note says remote https://github.com/someone/else.git, but ${w.repo} has ${w.remote}.`,
      `other: no branch 'trunk' in ${w.repo}.`,
      "other: port 18280 is both app slot b's and other (your checkout)'s.",
    ]));
    expect(problems.every((p) => /^(app|other): /.test(p))).toBe(true);
    expect((await runCheck('repos', parseArgs([]))).ok).toBe(false);
  });

  it("name a gate of the night's group that no note has, once, though two notes have the group", () => {
    const w = makeWorld({ gates: 'app-item' });
    const gates = ['', '## Gates', '', '| Gate | Result label |', '| --- | --- |', '| `sh-win` | `shop Windows` |', '', '#### sh-win', '', '```bat', 'rem', '```', '',
      '| Group | Gates |', '| --- | --- |', '| `nightly-win` | `sh-win`, `gone-win`: every night |', ''].join('\n');
    const shop = (name: string, body: string) => fs.writeFileSync(note(w, name), `---\nfileClass: Repo\nshort_name: ${name}\nfolder: ${JSON.stringify(w.repo)}\nslots: 0\n---\n# ${name}\n${body}`);
    shop('shop', gates);
    shop('till', `\n## Gates\n${gates.slice(gates.indexOf('| Group'))}`);
    const about = () => repoNoteProblems().filter((p) => p.includes('group'));
    expect(about()).toEqual(["shop: the group nightly-win names the gate gone-win, which no repo note's ## Gates has."]);
    shop('shop', gates.replace(', `gone-win`', ''));
    shop('till', '');
    expect(about()).toEqual([]);
  });

  it('find a missing folder, a folder that is not a repo, and a server with no database prefix', () => {
    const w = makeWorld();
    edit(note(w, 'app'), /^database_prefix: .*$/m, 'database_prefix:');
    expect(repoNoteProblems()).toContain("app: a server but no database_prefix for its slots' databases.");
    edit(note(w, 'app'), /^folder: .*$/m, `folder: ${JSON.stringify(path.join(w.root, 'gone'))}`);
    expect(repoNoteProblems()).toContain(`app: folder ${path.join(w.root, 'gone')} doesn't exist.`);
    fs.mkdirSync(path.join(w.root, 'plain'));
    edit(note(w, 'app'), /^folder: .*$/m, `folder: ${JSON.stringify(path.join(w.root, 'plain'))}`);
    expect(repoNoteProblems()).toContain(`app: ${path.join(w.root, 'plain')} isn't a git repository.`);
  });

  it('give a volume to each slot, and find two repos sharing one', () => {
    const w = makeWorld();
    edit(note(w, 'app'), /^slots: 2$/m, 'slots: 2\nlinux_volumes:\n  - shared-build');
    expect(repoNoteProblems()).toEqual([]);
    fs.writeFileSync(note(w, 'other'), ['---', 'fileClass: Repo', 'project: "[[Knotty]]"', 'short_name: ot', `folder: ${JSON.stringify(w.repo)}`, 'slots: 1', 'linux_volumes:', '  - shared-build', '---', '# other', ''].join('\n'));
    expect(repoNoteProblems()).toEqual(['other: volume shared-build is both app (your checkout)\'s and other (your checkout)\'s.', "other: volume shared-build-a is both app slot a's and other slot a's."]);
  });

  it('compare remotes in their https and ssh forms alike', () => {
    expect(normalRemote('git@github.com:honuware/workstation_tools.git')).toBe(normalRemote('https://github.com/honuware/workstation_tools'));
    expect(normalRemote('ssh://git@gitlab.com/a/b.git/')).toBe('https://gitlab.com/a/b');
  });

  it('agree with the scenario worlds: three repos, two slots each, share no port', () => {
    const w = makeWorld();
    fs.rmSync(note(w, 'app'));
    ['toy', 'toylib', 'toyside'].forEach((name, i) => {
      fs.writeFileSync(note(w, name), repoNote({ name, project: 'Knotty', shortName: name, slots: 2 }, w.repo, 31000 + i * 60).replace(/^gates: .*$/m, 'gates:'));
    });
    expect(repoNoteProblems()).toEqual([]);
  });
});

describe('the tick and the repo notes', () => {
  it('writes the problems into Status.md, and clears them once the note is fixed', async () => {
    const w = makeWorld();
    process.env.WST_NO_START = '1';
    try {
      edit(note(w, 'app'), /^database_prefix: .*$/m, 'database_prefix: knotty');
      const first = await tick(parseArgs(['tick']));
      expect(first.out).toContain('repo notes: 1 problem(s)');
      expect(readStatus().repo_problems).toEqual(["app: database_prefix must start with stream_ (only those may be dropped unattended, D8), not 'knotty'."]);
      // Nothing changed: not checked again for 10 minutes, and nothing said.
      expect((await tick(parseArgs(['tick']))).out.join('\n')).not.toMatch(/repo notes/);
      edit(note(w, 'app'), /^database_prefix: .*$/m, 'database_prefix: stream_ky');
      const fixed = await tick(parseArgs(['tick']));
      expect(fixed.out).toContain('repo notes: no problems now');
      expect(readStatus().repo_problems ?? []).toEqual([]);
    } finally {
      delete process.env.WST_NO_START;
    }
  });
});
