// `wst config` (every setting and where it came from), `wst adoptOwner` (an owner's kept configuration put in use), the
// libraries the repo notes name, and what a build machine is sent of owner.config.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { adoptOwner, configReport, REPO_SETTINGS } from './config.ts';
import { ownerSentFile } from './hosts.ts';
import { getItem, getRepo, listRepos } from './items.ts';
import { parseArgs } from './kernel.ts';
import { coDevLibraries, isCoDevLibrary, isLibrary, labelFor, libraries, libraryOf, needLibraryOf } from './libraries.ts';
import { repoNoteProblems } from './reponotes.ts';
import { rulePath, settingsFile } from './protect.ts';
import { ownerOnHost, pushSessionFiles, pushTools } from './sync.ts';
import type { SyncTarget } from './sync.ts';
import { makeHome } from './testing/cloud-host.ts';
import { FIRST_OWNER } from './testing/first-owner.ts';
import { makeWorld, writeItemNote, writeLibraryNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { REPO_COMMANDS, withRepoCommands } from './sessions.ts';
import { readNote, setNoteProperties } from './vault.ts';
import { main } from './wst.ts';

let w: World;
const note = (name: string): string => path.join(w.vault, 'Repos', `${name}.md`);
beforeEach(() => { w = makeWorld(); });

describe('wst config', () => {
  it('prints every setting, its value and where it came from, the packs, and what each repo note says', () => {
    setNoteProperties(note('app'), { start: 'serve {folder}', used_by: '' });
    const out = configReport();
    const file = path.join(w.state, 'owner.config');
    expect(out).toContain(`the state folder = ${w.state}   (WORKSTATION_TOOLS_STATE)`);
    expect(out).toContain(`folders.work_vault = ${w.vault}   (WORKSTATION_WORK_VAULT)`);
    expect(out).toContain(`folders.repos = ${w.root}   (${file})`);
    expect(out).toContain(`machine.cpus_per_build = 12   (${file})`);
    expect(out).toContain(`slot_env = HONUWARE_BIND_ADDRESS=127.0.0.1, HONUWARE_DB_NAME={database}   (${file})`);
    expect(out.find((l) => l.startsWith('pack studio-checks = on   ('))).toBeTruthy();
    expect(out).toContain(`app: folder = ${w.repo}   (Repos\\app.md)`);
    expect(out).toContain('app: start = serve {folder}   (Repos\\app.md)');
    expect(out.filter((l) => l.startsWith('app: used_by'))).toEqual([]);
  });
});

describe('wst adoptOwner', () => {
  /** A machine as it was before: the first owner's notes without the new properties, and no owner.config. */
  function before(): { vault: string; config: string } {
    const config = path.join(w.state, 'owner.config');
    fs.rmSync(config);
    const names = new RegExp(`^(?:${Object.keys(REPO_SETTINGS).join('|')}):.*\\n(?:  - .*\\n)*`, 'gm');
    for (const f of fs.readdirSync(path.join(FIRST_OWNER, 'Repos'))) {
      fs.writeFileSync(path.join(w.vault, 'Repos', f), fs.readFileSync(path.join(FIRST_OWNER, 'Repos', f), 'utf8').replace(/\r\n/g, '\n').replace(names, ''));
    }
    return { vault: w.vault, config };
  }
  const adopt = (...more: string[]): string[] => adoptOwner(parseArgs(['--from', FIRST_OWNER, ...more]));

  it('adds what each repo note lacks and writes owner.config, and a second run changes nothing', () => {
    const { config } = before();
    const was = fs.readFileSync(note('knottyyoga'), 'utf8');
    const dry = adopt('--dry-run');
    expect(dry.join('\n')).toMatch(/would add to Repos\\knottyyoga\.md: production, setup, make_database, start, stop/);
    expect(dry).toContain(`would write ${config}`);
    expect(fs.existsSync(config)).toBe(false);
    expect(fs.readFileSync(note('knottyyoga'), 'utf8')).toBe(was);

    const out = adopt();
    expect(out).toContain(`wrote ${config}`);
    expect(fs.readFileSync(config, 'utf8')).toBe(fs.readFileSync(path.join(FIRST_OWNER, 'owner.config'), 'utf8'));
    for (const f of fs.readdirSync(path.join(FIRST_OWNER, 'Repos'))) {
      const kept = readNote(path.join(FIRST_OWNER, 'Repos', f)).props;
      const now = readNote(path.join(w.vault, 'Repos', f)).props;
      for (const k of Object.keys(REPO_SETTINGS)) expect(now[k] ?? null, `${f} ${k}`).toEqual(kept[k] ?? null);
    }
    // Only added to: every line that was there still is.
    const lines = fs.readFileSync(note('knottyyoga'), 'utf8').split('\n');
    for (const l of was.split('\n')) expect(lines).toContain(l);
    expect(adopt().every((l) => /has them all already|was left as it is/.test(l))).toBe(true);
  });

  it('fills in a property that is there with no value, as the template writes one', () => {
    before();
    const blank = ['library', 'used_by', 'library_label', 'pin_pattern', 'pin_files', 'volume_names'];
    fs.writeFileSync(note('server_components'), fs.readFileSync(note('server_components'), 'utf8').replace('---\n', `---\n${blank.map((k) => `${k}:\n`).join('')}`));
    expect(adopt().find((l) => l.includes('server_components'))).toMatch(/^added to .*\blibrary, used_by, library_label, /);
    const kept = readNote(path.join(FIRST_OWNER, 'Repos', 'server_components.md')).props;
    const now = readNote(note('server_components')).props;
    for (const k of blank) expect(now[k], k).toEqual(kept[k]);
    expect(isLibrary('server_components')).toBe(true);
    // Each is there once.
    for (const k of blank) expect(fs.readFileSync(note('server_components'), 'utf8').match(new RegExp(`^${k}:`, 'gm')), k).toHaveLength(1);
    // `false` is a value.
    setNoteProperties(note('server_components'), { library: false });
    adopt();
    expect(readNote(note('server_components')).props.library).toBe(false);
  });

  it('adds to an owner.config that is there only what no session may touch and the vaults folder, and switches nothing', () => {
    const { config } = before();
    const kept = JSON.parse(fs.readFileSync(path.join(FIRST_OWNER, 'owner.config'), 'utf8'));
    const { never_touch: never, ...rest } = kept;
    const { vaults, ...folders } = kept.folders;
    fs.writeFileSync(config, JSON.stringify({ ...rest, folders, name: 'Me' }));
    expect(adopt('--dry-run')).toContain(`would add to ${config}: never_touch, folders.vaults`);
    expect(JSON.parse(fs.readFileSync(config, 'utf8'))).not.toHaveProperty('never_touch');
    expect(adopt()).toContain(`added to ${config}: never_touch, folders.vaults`);
    expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toEqual({ ...rest, name: 'Me', folders: { ...folders, vaults }, never_touch: never });
    expect(adopt()).toContain(`${config} is there already, and was left as it is`);
  });

  it("keeps a property and an owner.config that are there, and doesn't write one that's wrong", () => {
    const { config } = before();
    setNoteProperties(note('knottyyoga'), { start: 'my own' });
    adopt();
    expect(readNote(note('knottyyoga')).props.start).toBe('my own');
    fs.writeFileSync(config, '{}');
    expect(() => adopt()).toThrow(`${config}: \`name\` is missing`);
    expect(fs.readFileSync(config, 'utf8')).toBe('{}');
  });

  it("is the owner's to run, from a folder that has one, for a vault that's there", () => {
    before();
    process.env.WST_RUN = path.join(w.root, 'run');
    try { expect(() => adopt()).toThrow(/is the owner's to run/); } finally { process.env.WST_RUN = ''; }
    expect(() => adoptOwner(parseArgs([]))).toThrow(/takes --from <folder>/);
    expect(() => adoptOwner(parseArgs(['--from', w.root]))).toThrow(/takes --from <folder>/);
    process.env.WORKSTATION_WORK_VAULT = path.join(w.root, 'nowhere');
    try { expect(() => adopt()).toThrow(/`folders\.work_vault` is .*nowhere, which has no Repos folder/); } finally { process.env.WORKSTATION_WORK_VAULT = w.vault; }
  });
});

describe('wst adoptOwner, as a command', () => {
  it("runs with no owner.config there, which it makes, and the other commands run after it", async () => {
    const file = path.join(w.state, 'owner.config');
    // Kept as the first owner's is, with folders that are on this machine.
    const from = path.join(w.root, 'kept');
    fs.cpSync(FIRST_OWNER, from, { recursive: true });
    fs.copyFileSync(file, path.join(from, 'owner.config'));
    fs.rmSync(file);
    await expect(main(['config'])).rejects.toThrow(`There is no ${file}`);
    const dry = await main(['adoptOwner', '--from', from, '--dry-run']);
    expect([dry.code, dry.out.at(-1), fs.existsSync(file)]).toEqual([0, `would write ${file}`, false]);
    const done = await main(['adoptOwner', '--from', from]);
    expect([done.code, done.out.at(-1)]).toEqual([0, `wrote ${file}`]);
    expect(fs.readFileSync(file, 'utf8')).toBe(fs.readFileSync(path.join(from, 'owner.config'), 'utf8'));
    expect((await main(['config'])).code).toBe(0);
  });
});

describe('wst adoptOwner, on a machine new to owner.config', () => {
  it("adds to the notes though nothing there says yet where the vault is (12/30: `There is no owner.config`)", () => {
    const file = path.join(w.state, 'owner.config');
    const from = path.join(w.root, 'kept');
    fs.cpSync(FIRST_OWNER, from, { recursive: true });
    const mine = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    mine.folders.work_vault = w.vault;
    fs.writeFileSync(path.join(from, 'owner.config'), JSON.stringify(mine));
    fs.writeFileSync(note('knottyyoga'), '---\nfileClass: Repo\n---\n');
    fs.rmSync(file);
    delete process.env.WORKSTATION_WORK_VAULT;
    try {
      const out = adoptOwner(parseArgs(['--from', from]));
      expect(out.join('\n')).toMatch(/added to Repos\\knottyyoga\.md: .*\bstart\b/);
      expect(out.at(-1)).toBe(`wrote ${file}`);
      expect(process.env.WORKSTATION_WORK_VAULT).toBeUndefined();
    } finally { process.env.WORKSTATION_WORK_VAULT = w.vault; }
    expect(readNote(note('knottyyoga')).props.start).toBeTruthy();
  });
});

describe('the libraries the repo notes name', () => {
  it('are found by any name: which repos are one, which app takes which, and what its result line calls it', () => {
    writeLibraryNote(w, path.join(w.root, 'flour'), ['app'], 'flour');
    fs.writeFileSync(note('flour'), fs.readFileSync(note('flour'), 'utf8').replace('library_label: honuware', 'library_label: flour'));
    // A library no app can take before it merges.
    fs.writeFileSync(note('icons'), `---\nfileClass: Repo\nshort_name: ic\nfolder: ${JSON.stringify(w.repo)}\nlibrary: true\nused_by:\n  - "[[app]]"\n---\n# icons\n`);
    expect(libraries().map((r) => r.name)).toEqual(['flour', 'icons']);
    expect([isLibrary('icons'), isLibrary('app'), isCoDevLibrary('icons'), isCoDevLibrary('flour')]).toEqual([true, false, false, true]);
    expect(getRepo('icons').usedBy).toEqual(['app']);
    expect(coDevLibraries().map((r) => r.name)).toEqual(['flour']);
    expect(libraryOf('app')?.name).toBe('flour');
    expect([labelFor('app'), labelFor('flour'), labelFor('icons')]).toEqual(['flour', 'flour', '']);
    expect(needLibraryOf('app').unmerged).toEqual({ label: 'flour', define: 'FETCHCONTENT_SOURCE_DIR_HONUWARE', mount: '/honuware', variable: 'HONUWARE_SRC_DIR', pinPattern: '(GIT_TAG|_PIN)', pinFiles: '*CMakeLists.txt' });
  });

  it('say what is missing when an item builds on a branch of one and no note has it', () => {
    expect(libraryOf('app')).toBeUndefined();
    expect(() => needLibraryOf('app')).toThrow(/app builds on a library's branch, and no note in .*Repos has `library: true`, `used_by` with app in it/);
  });

  it('are checked: who uses them, all six ways in or none, one library an app, and the volumes', () => {
    const wrong = (props: Record<string, string>, name = 'flour'): string => {
      writeLibraryNote(w, w.repo, ['app'], 'flour');
      setNoteProperties(note(name), props);
      return repoNoteProblems().filter((p) => /`(used_by|library|unmerged|pin|volume)/.test(p)).join('\n');
    };
    expect(wrong({})).toBe('');
    expect(wrong({ used_by: 'bakery' })).toContain("flour: `used_by` names 'bakery', which has no repo note.");
    expect(wrong({ used_by: 'flour' })).toContain('flour: `used_by` names the repo itself.');
    expect(wrong({ unmerged_mount: '', pin_files: '' })).toMatch(/flour: it has `library_label`, .* and not `unmerged_mount`, `pin_files`/);
    expect(wrong({ pin_pattern: '(' })).toContain("flour: `pin_pattern` isn't a pattern: (");
    expect(wrong({ library: '' })).toContain("flour: `used_by` is a library's, and the note doesn't say `library: true`.");
    expect(wrong({ volume_names: 'flour' })).toContain("flour: `volume_names` should read like `<key>=<volume>`, not 'flour'.");
    writeLibraryNote(w, w.repo, ['app'], 'sugar');
    expect(wrong({})).toContain('app: flour and sugar both name it in `used_by`');
    expect(listRepos().map((r) => r.name)).toEqual(['app', 'flour', 'sugar']);
  });
});

describe("a repo's own commands in a prompt", () => {
  it("are its note's, whatever they are, and one it hasn't got says so", () => {
    setNoteProperties(note('app'), { setup: 'make deps', start: 'serve {folder} --tools {tools}' });
    writeItemNote(w, 'One', {});
    expect(withRepoCommands(REPO_COMMANDS.map((k) => `{${k}}`).join('|'), getItem('One'))).toBe(['make deps', "none: the repo's note names no make_database", 'serve {folder} --tools {tools}',
      ...['stop', 'server_log', 'test_helper', 'build_app'].map((k) => `none: the repo's note names no ${k}`)].join('|'));
    expect(withRepoCommands('{setup} {item}', null)).toBe('{setup} {item}');
  });
});

describe("a session's settings on a build machine", () => {
  it('are sent with the rest of what the session starts with, and with that machine as one they name', () => {
    const home = makeHome(w);
    const file = path.join(w.state, 'owner.config');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), rules: 'general' }));
    const run = path.join(w.state, 'runs', '2026-12-30', 'beta-1-build-1');
    fs.mkdirSync(run, { recursive: true });
    settingsFile('build', run);
    pushSessionFiles({ host: home.host(), run } as SyncTarget);
    const there = path.join(home.root, 'wst-state', 'runs', '2026-12-30', 'beta-1-build-1', 'settings.json');
    expect(fs.readFileSync(there, 'utf8')).toBe(fs.readFileSync(path.join(run, 'settings.json'), 'utf8'));
    expect(JSON.parse(fs.readFileSync(there, 'utf8')).permissions.deny).toContain(`Read(${rulePath(home.root)}/.wst/**)`);
  });
});

describe('owner.config on a build machine', () => {
  it("has that machine's folders and nothing for reaching it, and is sent when it changed or the machine is new", () => {
    const home = makeHome(w);
    const there = path.join(home.root, 'wst-state', 'owner.config');
    const kept = JSON.parse(fs.readFileSync(path.join(w.state, 'owner.config'), 'utf8'));
    const sent = JSON.parse(ownerOnHost(home.host()));
    expect(sent).toEqual({ ...kept, folders: { work_vault: `${home.root}/Obsidian/${path.basename(w.vault)}`, repos: `${home.root}/repos`, worktrees: `${home.root}/wt` }, machine: { cpus_per_build: 12 } });
    // Every vault is in one folder there, when the owner's settings name theirs.
    fs.writeFileSync(path.join(w.state, 'owner.config'), JSON.stringify({ ...kept, folders: { ...kept.folders, vaults: path.dirname(w.vault) } }));
    expect(JSON.parse(ownerOnHost(home.host())).folders.vaults).toBe(`${home.root}/Obsidian`);
    fs.writeFileSync(path.join(w.state, 'owner.config'), JSON.stringify(kept));
    pushTools(home.host());
    expect(JSON.parse(fs.readFileSync(there, 'utf8'))).toEqual(sent);
    // Not again while nothing changed.
    fs.rmSync(there);
    pushTools(home.host());
    expect(fs.existsSync(there)).toBe(false);
    fs.writeFileSync(path.join(w.state, 'owner.config'), JSON.stringify({ ...kept, name: 'Robin' }));
    pushTools(home.host());
    expect(JSON.parse(fs.readFileSync(there, 'utf8')).name).toBe('Robin');
    // A machine that's set up again starts with none.
    fs.rmSync(there);
    fs.rmSync(ownerSentFile('build-1'));
    pushTools(home.host());
    expect(JSON.parse(fs.readFileSync(there, 'utf8')).name).toBe('Robin');
  });
});
