// owner.config: read with every problem named, never made up from another owner's, and nothing of the kernel's runs
// without it (its guard refuses instead).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadOwner, ownerFile, ownerName, ownersLine, parseOwner, refusedProfiles, waitsForOwner, reposFolder, settingsReport, stateFolder, testDatabase, worktreesFolder, workVaultFolder } from './owner.ts';
import { assertCloudProfile } from './hosts.ts';
import { makeWorld } from './testing/world.ts';
import { useOwner } from './testing/guard-cases.ts';
import { main } from './wst.ts';

const EXAMPLE = path.join(import.meta.dirname, '..', '..', 'owners', 'example', 'owner.config');
const FIRST = path.join(import.meta.dirname, '..', '..', 'owners', 'first-owner', 'owner.config');
const example = (): Record<string, any> => JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
const problem = (o: unknown): string => {
  try { parseOwner(typeof o === 'string' ? o : JSON.stringify(o), 'C:\\state\\owner.config'); } catch (e) { return (e as Error).message; }
  return '';
};

const before = { ...process.env };
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-owner-')); });
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('owner.config', () => {
  it('needs only a name, three folders and the processors; everything else is off or empty', () => {
    const { rules: _rules, never_touch: _never, ...least } = example();
    expect(parseOwner(JSON.stringify(least), EXAMPLE)).toEqual({
      // With no folder for all the vaults, it's the one there is.
      rules: 'original', file: EXAMPLE, name: 'Robin', folders: { ...example().folders, vaults: example().folders.work_vault }, machine: { cpus_per_build: 4, aws_session_plugin: '' }, slot_env: {}, cloud_repos: [], packs: [],
    });
    expect(parseOwner(`\uFEFF${fs.readFileSync(FIRST, 'utf8')}`, FIRST)).toMatchObject({ machine: { cpus_per_build: 12 }, test_database: { host: 'postgresql' }, packs: ['honuware', 'studio-checks', 'platform-requests'] });
  });

  it.each([
    ['name', /`name` is missing/], ['folders.work_vault', /`folders\.work_vault` is missing/], ['folders.repos', /`folders\.repos` is missing/],
    ['folders.worktrees', /`folders\.worktrees` is missing/], ['machine.cpus_per_build', /`machine\.cpus_per_build` is missing/],
  ])('names %s when it is missing, and the file', (key, says) => {
    const o = example();
    const [group, inner] = key.split('.');
    if (inner) delete o[group][inner]; else delete o[group];
    expect(problem(o)).toMatch(says);
    expect(problem(o)).toContain('C:\\state\\owner.config');
  });

  it('names what is wrong with a value, a setting there is none of, and all of them at once', () => {
    expect(problem({ ...example(), folders: { ...example().folders, repos: 'code' } })).toMatch(/`folders\.repos` must be a whole path, not 'code'/);
    expect(problem({ ...example(), machine: { cpus_per_build: '4' } })).toMatch(/`machine\.cpus_per_build` must be a whole number, 1 or more/);
    expect(problem({ ...example(), machine: { cpus_per_build: 0 } })).toMatch(/1 or more/);
    expect(problem({ ...example(), name: ' ' })).toMatch(/`name` must be a text that isn't empty/);
    for (const rules of ['General', 'mine', '', true]) expect(problem({ ...example(), rules })).toMatch(/`rules` must be `general` or `original`/);
    expect(problem({ ...example(), packs: 'honuware' })).toMatch(/`packs` must be a list of names/);
    expect(problem({ ...example(), slot_env: { A: 1 } })).toMatch(/`slot_env` must be names, each with a text value/);
    expect(problem({ ...example(), test_database: { network: 'n' } })).toMatch(/`test_database\.container` is missing.*`test_database\.host` is missing.*`test_database\.image` is missing/);
    expect(problem({ ...example(), folder: {}, machine: { cpus: 4, cpus_per_build: 4 } })).toMatch(/`machine\.cpus` isn't a setting; `folder` isn't a setting/);
    expect(problem({ name: 'Robin' }).match(/is missing/g)).toHaveLength(4);
    expect(problem('{ "name": ')).toMatch(/owner\.config can't be read: it isn't valid JSON/);
    expect(problem('[]')).toMatch(/must be one \{ … \} of settings/);
  });

  it('is read from the state folder, or where WST_OWNER_CONFIG says, and again when it changes', () => {
    Object.assign(process.env, { WST_OWNER_CONFIG: '', WORKSTATION_TOOLS_STATE: dir, WORKSTATION_WORK_VAULT: '', WORKSTATION_WORKTREE_ROOT: '' });
    expect(stateFolder()).toBe(dir);
    expect(ownerFile()).toBe(path.join(dir, 'owner.config'));
    expect(() => loadOwner()).toThrow(`There is no ${path.join(dir, 'owner.config')}`);
    fs.copyFileSync(EXAMPLE, ownerFile());
    expect([workVaultFolder(), reposFolder(), worktreesFolder()]).toEqual([example().folders.work_vault, example().folders.repos, example().folders.worktrees]);
    expect(() => testDatabase()).toThrow(/`test_database` is missing/);
    fs.writeFileSync(ownerFile(), JSON.stringify({ ...example(), name: 'Robin the second' }));
    expect(loadOwner().name).toBe('Robin the second');
    process.env.WORKSTATION_WORK_VAULT = path.join(dir, 'vault');
    expect(workVaultFolder()).toBe(path.join(dir, 'vault'));
    const from = Object.fromEntries(settingsReport().map((s) => [s.key, s.from]));
    expect(from).toMatchObject({ 'folders.work_vault': 'WORKSTATION_WORK_VAULT', 'folders.repos': ownerFile(), packs: 'not set', 'the state folder': 'WORKSTATION_TOOLS_STATE' });
    process.env.WST_OWNER_CONFIG = FIRST;
    expect(loadOwner().name).toBe('Mason');
  });
});

describe('a kernel with a setting missing or wrong', () => {
  it('stops every command with a message naming the setting and the file', async () => {
    const w = makeWorld();
    const file = path.join(w.state, 'owner.config');
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete o.folders.repos;
    fs.writeFileSync(file, JSON.stringify(o));
    for (const argv of [['tick', '--dry-run'], ['listTasks'], ['config'], ['check', 'repos'], ['gate', 'app-item'], ['dispatchAgent', 'X']]) {
      await expect(main(argv), argv.join(' ')).rejects.toThrow(`${file}: \`folders.repos\` is missing`);
    }
    fs.rmSync(file);
    await expect(main(['tick', '--dry-run'])).rejects.toThrow(`There is no ${file}`);
    // What each command can do is still said.
    expect((await main(['help'])).code).toBe(0);
  });

  it('stops every command when a folder is not there, naming each one, its setting and the file', async () => {
    const w = makeWorld();
    const file = path.join(w.state, 'owner.config');
    const was = JSON.parse(fs.readFileSync(file, 'utf8'));
    const folders = (more: Record<string, string>) => fs.writeFileSync(file, JSON.stringify({ ...was, folders: { ...was.folders, ...more } }));
    // The folders of owner.config itself, as an owner's machine has them.
    Object.assign(process.env, { WORKSTATION_WORK_VAULT: '', WORKSTATION_WORKTREE_ROOT: '' });
    const gone = path.join(w.root, 'valt');
    folders({ work_vault: gone });
    for (const argv of [['tick', '--dry-run'], ['listTasks'], ['config'], ['check', 'repos'], ['gate', 'app-item'], ['dispatchAgent', 'X']]) {
      await expect(main(argv), argv.join(' ')).rejects.toThrow(`${file}: \`folders.work_vault\` is ${gone}, and there is no such folder.`);
    }
    folders({ repos: gone, worktrees: file });
    await expect(main(['listTasks'])).rejects.toThrow(`${file}: \`folders.repos\` is ${gone}, and there is no such folder; \`folders.worktrees\` is ${file}, and there is no such folder.`);
    // A folder that's there and isn't a vault: the one above it, say.
    folders({ work_vault: w.root });
    await expect(main(['listTasks'])).rejects.toThrow(`\`folders.work_vault\` is ${w.root}, which has no Repos folder.`);
    // The folder all the vaults are in, when it's named.
    folders({ vaults: gone });
    await expect(main(['listTasks'])).rejects.toThrow(`${file}: \`folders.vaults\` is ${gone}, and there is no such folder.`);
    folders({ vaults: w.root });
    expect((await main(['listTasks'])).code).toBe(0);
    folders({});
    expect((await main(['listTasks'])).code).toBe(0);
    // A variable in a setting's place is what's looked at, and named.
    folders({ work_vault: gone });
    process.env.WORKSTATION_WORK_VAULT = w.vault;
    expect((await main(['listTasks'])).code).toBe(0);
    process.env.WORKSTATION_WORK_VAULT = `${gone}2`;
    await expect(main(['listTasks'])).rejects.toThrow(`is ${gone}2 (from WORKSTATION_WORK_VAULT), and there is no such folder`);
  });

  it('stops every command when a pack or a cloud repo it names is none, naming both and the file', async () => {
    const w = makeWorld();
    const file = path.join(w.state, 'owner.config');
    const was = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...was, packs: ['honuwre'], cloud_repos: ['app', 'nosuch'] }));
    for (const argv of [['tick', '--dry-run'], ['listTasks'], ['config'], ['check', 'repos'], ['cloudProvision']]) {
      await expect(main(argv), argv.join(' ')).rejects.toThrow(`${file}: \`packs\` names 'honuwre', which isn't one: honuware, platform-requests, studio-checks; \`cloud_repos\` names 'nosuch', with no repo note in ${path.join(w.vault, 'Repos')}.`);
    }
    fs.writeFileSync(file, JSON.stringify({ ...was, packs: ['honuware'], cloud_repos: ['app'] }));
    expect((await main(['listTasks'])).code).toBe(0);
  });

  it("knows the owner by the name in it: their answers in a note, and an item that waits for them", () => {
    const was = process.env.WST_OWNER_CONFIG;
    try {
      useOwner('first-owner');
      // A note written before the code said "the owner" keeps working.
      expect(ownersLine('Mason- not at checkout')).toBe('Mason- not at checkout');
      expect(waitsForOwner('waits for Mason: a password')).toBe(true);
      useOwner('example', { name: 'Robin (she)' });
      expect(ownerName()).toBe('Robin (she)');
      expect(ownersLine('  - Robin (she)- blue')).toBe('Robin (she)- blue');
      for (const line of ['Mason- not at checkout', 'Robin (she) says blue', 'As Robin (she)- said', '- Claude- Robin (she)- x']) expect(ownersLine(line), line).toBe('');
      for (const why of ['waits for the owner', 'Waits for the owner: a password', 'waits for Robin (she) to answer']) expect(waitsForOwner(why), why).toBe(true);
      for (const why of ['waits for the owners', 'waits for Mason', 'waits for a gate', 'blocked: waits for the owner']) expect(waitsForOwner(why), why).toBe(false);
    } finally {
      process.env.WST_OWNER_CONFIG = was;
    }
  });

  it("refuses the profiles in the owner's list and the default one, and without a list only that", () => {
    const was = process.env.WST_OWNER_CONFIG;
    try {
      useOwner('example');
      expect(refusedProfiles()).toEqual(['corner-shop-live', 'default']);
      // Every AWS call for a host goes through this, whichever profile it was given.
      for (const p of ['corner-shop-live', 'Corner-Shop-Live', 'default', 'another']) expect(() => assertCloudProfile(p), p).toThrow(/never corner-shop-live or default/);
      expect(() => assertCloudProfile('wst-cloud')).not.toThrow();
      // And wst config shows the owner their lists.
      expect(settingsReport().find((s) => s.key === 'never_touch.databases')).toMatchObject({ value: 'corner_shop', from: ownerFile() });
      expect(settingsReport().find((s) => s.key === 'rules')).toMatchObject({ value: 'general' });
      useOwner('example', { rules: 'original', never_touch: undefined });
      expect(refusedProfiles()).toEqual(['default']);
    } finally {
      process.env.WST_OWNER_CONFIG = was;
    }
  });

  it("says so as a process, with no other owner's value in it, and its guard refuses every command", () => {
    const run = (input: string, ...argv: string[]) => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(import.meta.dirname, 'wst.ts'), ...argv], {
      input, encoding: 'utf8', windowsHide: true, env: { ...process.env, WST_OWNER_CONFIG: '', WORKSTATION_TOOLS_STATE: dir, WORKSTATION_WORK_VAULT: '', WORKSTATION_WORKTREE_ROOT: '', WST_ITEM: 'Beta 1', WST_STAGE: 'build' },
    });
    const tick = run('', 'tick', '--dry-run');
    expect(tick.status).not.toBe(0);
    expect(tick.stdout + tick.stderr).toContain(path.join(dir, 'owner.config'));
    expect(tick.stdout + tick.stderr).not.toMatch(/mason[\\/](Documents|source|wt)/i);
    const guard = run(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: dir }), 'hook', 'guard');
    expect(guard.status).toBe(2);
    expect(guard.stderr).toContain('owner.config');
  });
});
