// A library with none of the first owner's names, all the way to a gate: its folder, CMake option, mount, variable, volumes,
// pins and log lines are the ones its repo note gives. (`carry.test.ts` has its commits and its place in a merge.)
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadWorkflow } from './definitions.ts';
import { fillScript, loadGates, streamSettings } from './gatedefs.ts';
import { formatGateResult, readGateLog } from './gatelog.ts';
import { getItem, getRepo } from './items.ts';
import { reposOf } from './lend.ts';
import { needLibraryOf } from './libraries.ts';
import { workflowDir } from './paths.ts';
import { buildPrompt, writeStreamJson } from './sessions.ts';
import { pinsMissing } from './state.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { setNoteProperties } from './vault.ts';

let w: World;
let flour: string;
const slash = (p: string): string => p.replace(/\\/g, '/');
const appNote = (): string => path.join(w.vault, 'Repos', 'app.md');

beforeEach(() => {
  w = makeWorld();
  flour = path.join(w.root, 'flour');
  w.git(w.root, 'init', '--quiet', '--initial-branch=main', flour);
  w.commit(flour, 'flour.txt', 'plain\n', 'start');
  fs.writeFileSync(path.join(w.vault, 'Projects', 'Flour.md'), '---\nfileClass: Project\nshort_name: fl\ndescription: test\npriority: 3 Normal\nrank: 2\nstate: active\n---\n# Flour\n');
  fs.writeFileSync(path.join(w.vault, 'Repos', 'flour.md'), [
    '---', 'fileClass: Repo', 'project: "[[Flour]]"', 'short_name: fl', `folder: ${JSON.stringify(flour)}`, 'main_branch: main', 'slots: 2',
    'library: true', 'used_by:', '  - app', 'library_label: flour', 'unmerged_define: FLOUR_SOURCE', 'unmerged_mount: /sacks/flour', 'unmerged_variable: FLOUR_DIR',
    'pin_pattern: FLOUR_COMMIT', "pin_files: '*deps.lock'", 'linux_volumes:', '  - flour', 'volume_names:', '  - flour=flour-build', '---', '# flour', '',
  ].join('\n'));
  setNoteProperties(appNote(), { linux_volumes: ['app-pinned', 'app-codev'], volume_names: ['app-pinned=app-build-pinned'] });
  fs.appendFileSync(appNote(), [
    '', '| Gate | Result label | Notes |', '|---|---|---|', '| `app-win` | `app Windows` | |', '| `app-linux` | `app Linux` | |', '| `app-own` | `app own` | |', '',
    '| Placeholder | Filled with |', '|---|---|', '| `{build_folder}` | `{repo_folder}/out` |', '',
    '#### app-win', '', '```bat', 'if exist "{build_folder}/CMakeCache.txt" goto configured', 'cmake --preset x64{library_define}', ':configured', 'echo from {library_folder_docker}', '```', '',
    '#### app-linux', '', '```sh', 'docker run --rm --name {container}{codev_mounts} -v {volume}:/build image test', '```', '',
    // The same two by the library's own name.
    '#### app-own', '', '```sh', 'echo{flour_define} {flour_folder_docker}', '```', '',
  ].join('\n'));
});

/** The app's slot a, building on a branch of the library or on its pin, as the kernel writes it before a stage. */
function slot(branch: string): string {
  w.slot('a');
  writeItemNote(w, 'Bread 1', { status: 'active', stage: 'build', slot: 'a', branch: 'claude/ky/bread-1', honuware_branch: branch }, 'Active');
  return writeStreamJson(getItem('Bread 1'), getRepo('app'), 'a');
}
const script = (gate: string, stream: string | null): string => {
  const c = loadGates();
  return fillScript(c, c.gates.get(gate)!, streamSettings(stream));
};

describe("another owner's library, on a branch that isn't merged", () => {
  it("is in the slot's stream.json by its own name, with its own volumes", () => {
    const stream = JSON.parse(fs.readFileSync(slot('claude/fl/bread-1'), 'utf8'));
    expect(stream).toMatchObject({ honuwareCoDev: true, repos: { flour: path.join(w.wt, 'fl', 'a') } });
    // One with no name of its own in volume_names goes by its key.
    expect(stream.linuxVolumes).toEqual({ 'app-pinned': 'app-build-pinned-a', 'app-codev': 'app-codev-a', flour: 'flour-build-a' });
  });

  it("reaches the gates' scripts as its note says: the CMake option, the mount and the variable, under either name", () => {
    const stream = slot('claude/fl/bread-1');
    const there = slash(path.join(w.wt, 'fl', 'a'));
    expect(script('app-win', stream)).toContain(`cmake --preset x64 "-DFLOUR_SOURCE=${there}"`);
    expect(script('app-win', stream)).toContain(`echo from ${there}`);
    expect(script('app-linux', stream)).toContain(` -v "${there}:/sacks/flour" -e FLOUR_DIR=/sacks/flour -v app-codev-a:/build `);
    expect(script('app-own', stream)).toBe(`echo "-DFLOUR_SOURCE=${there}" ${there}`);
  });

  it("is put back to the pin in a slot that builds on none, and isn't mentioned in the owner's own checkout", () => {
    const stream = slot('');
    expect(script('app-win', stream)).toContain('cmake --preset x64 "-DFLOUR_SOURCE="');
    expect(script('app-linux', stream)).toContain('docker run --rm --name wq-app-linux-a -v app-build-pinned-a:/build ');
    expect(script('app-win', null)).toMatch(/^cmake --preset x64$/m);
    expect(script('app-linux', null)).toContain(' -v app-build-pinned:/build ');
  });

  it('has a Windows build configured again when its cache points at another checkout of it', () => {
    const stream = slot('claude/fl/bread-1');
    const cache = path.join(w.wt, 'ky', 'a', 'out', 'CMakeCache.txt');
    fs.mkdirSync(path.dirname(cache));
    const skips = (value: string): boolean => {
      fs.writeFileSync(cache, `FLOUR_SOURCE:PATH=${value}\n`);
      return script('app-win', stream).includes('goto configured');
    };
    expect(skips(slash(path.join(w.wt, 'fl', 'a')))).toBe(true);
    expect(skips('')).toBe(false);
    expect(skips('C:/elsewhere/flour')).toBe(false);
  });

  it('stops a gate of a slot that says it builds on one when no note names it, and says what is missing', () => {
    const stream = slot('claude/fl/bread-1');
    setNoteProperties(path.join(w.vault, 'Repos', 'flour.md'), { used_by: ['bakery'] });
    expect(() => script('app-linux', stream)).toThrow(/app builds on a library's branch, and no note in .*Repos has `library: true`, `used_by` with app in it/);
  });

  it("goes with a gate lent to another machine, once, and only when it's built on", () => {
    const [on, off] = [true, false].map((coDev) => ({ ...streamSettings(null), coDev }));
    expect(reposOf({ repo: 'app' }, on)).toEqual(['app', 'flour']);
    expect(reposOf({ repo: 'app' }, off)).toEqual(['app']);
    expect(reposOf({ repo: 'flour' }, on)).toEqual(['flour']);
  });

  it('has its pins read by its own pattern, from its own files', () => {
    const old = w.git(flour, 'rev-parse', 'HEAD');
    w.git(flour, 'branch', 'claude/fl/bread-1');
    const pinned = w.commit(flour, 'flour.txt', 'rye\n', 'rye');
    // The first owner's kind of line, and the right line in a file that isn't named, are no pins of this library.
    w.commit(w.repo, 'CMakeLists.txt', `GIT_TAG ${pinned}\nFLOUR_COMMIT ${pinned}\n`, 'cmake');
    expect(pinsMissing(getRepo('app'), needLibraryOf('app'), 'claude/fl/bread-1')).toEqual([]);
    w.commit(w.repo, 'deps.lock', `GIT_TAG ${old}\nFLOUR_COMMIT ${pinned}\n`, 'lock');
    expect(pinsMissing(getRepo('app'), needLibraryOf('app'), 'claude/fl/bread-1')).toEqual([pinned]);
    expect(pinsMissing(getRepo('app'), needLibraryOf('app'), 'main')).toEqual([]);
  });

  it("is what the sessions that move its pin are told: build, merge and a batch's merge, by its own name, lines and files", () => {
    slot('claude/fl/bread-1');
    const brief = (stage: string, prompt = ''): string => {
      const def = loadWorkflow().stages.get(stage)!;
      const extra: Record<string, string> = {};
      for (let tries = 0; ; tries++) {
        // What a stage's own caller adds is named by the refusal.
        try { return buildPrompt(prompt ? { ...def, prompt } : def, getItem('Bread 1'), path.join(w.root, 'run'), extra); } catch (e) {
          const holes = [...(e as Error).message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
          if (!holes.length || tries > 2) throw e;
          for (const h of holes) extra[h] = `(${h})`;
        }
      }
    };
    const step = (text: string, start: RegExp): string => text.split('\n').find((l) => start.test(l)) ?? '';
    const pin = 'the commit on the line that pins `flour` (it matches `FLOUR_COMMIT`, in one of the files `*deps.lock`;';
    const steps = (): string[] => [step(brief('build'), /^\s+3\. Only when/), step(brief('merge'), /^2a\./), step(brief('merge', 'merge-batch'), /^2a\./)];
    for (const text of steps()) expect(text).toContain(pin);
    for (const text of steps().slice(0, 2)) expect(text).toContain("`depends_on` names an item in `flour`");
    expect(steps()[2]).toContain('every `flour` item it was built on');
    // An app that builds on none is told so.
    setNoteProperties(path.join(w.vault, 'Repos', 'flour.md'), { used_by: ['bakery'] });
    setNoteProperties(getItem('Bread 1').path, { honuware_branch: '' });
    for (const text of steps().slice(0, 2)) expect(text).toContain('names an item in `none`, the library this repo builds on (`none`: it builds on none, so skip this)');
  });

  it("is in no prompt under the first owner's names", () => {
    const folder = path.join(workflowDir(), 'prompts');
    const named = fs.readdirSync(folder).filter((f) => /server_components|GIT_TAG|CMakeLists/.test(fs.readFileSync(path.join(folder, f), 'utf8')));
    expect(named).toEqual([]);
  });

  it("is named in a gate's result by its label, from its own lines or the ones the app's note gives", () => {
    const result = (log: string): string => {
      const gate = loadGates().gates.get('app-linux')!;
      return formatGateResult(gate.label, readGateLog(`3 passed in 1s\n${log}\n`, gate.patterns));
    };
    expect(result('FLOUR pinned a3fd7ef')).toBe('app Linux (pinned a3fd7ef): 3 passed');
    expect(result('FLOUR local /sacks/flour')).toBe('app Linux (local flour): 3 passed');
    expect(result('flour : pinned SHA')).toBe('app Linux (pinned): 3 passed');
    expect(result('sack=b4da168')).toBe('app Linux: 3 passed');
    fs.appendFileSync(appNote(), "\n### Count patterns\n\n```yaml\nflour: '(?m)^sack=(\\w+)$'\n```\n");
    expect(result('sack=b4da168')).toBe('app Linux (b4da168): 3 passed');
  });
});
