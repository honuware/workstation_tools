// Another owner entirely: the example owner.config, and the vault template's made-up project and repo. The kernel's dry
// run works for them, and what it says and would do names only what's theirs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { configReport } from './config.ts';
import { loadWorkflow } from './definitions.ts';
import { fillScript, loadGates, resolveGates, streamSettings } from './gatedefs.ts';
import { gateCoverage } from './gates.ts';
import { guardCommand } from './guard.ts';
import { getItem, getRepo, slotPlace } from './items.ts';
import { reposFolder } from './owner.ts';
import { repoNoteProblems } from './reponotes.ts';
import { buildPrompt, writeStreamJson } from './sessions.ts';
import { firstOwnersNames } from './testing/first-owner.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { main } from './wst.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');
const WST = path.join(import.meta.dirname, 'wst.ts');
const EXAMPLE = path.join(ROOT, 'owners', 'example', 'owner.config');

let w: World;
let folders: { work_vault: string; repos: string; worktrees: string };
beforeEach(() => {
  w = makeWorld();
  // Robin's own folders, not those a test's world has.
  folders = { work_vault: path.join(w.root, 'robin', 'Agent Work'), repos: path.join(w.root, 'robin', 'code'), worktrees: path.join(w.root, 'robin', 'wt') };
  fs.writeFileSync(path.join(w.state, 'owner.config'), JSON.stringify({ ...JSON.parse(fs.readFileSync(EXAMPLE, 'utf8')), folders }));
  delete process.env.WORKSTATION_WORK_VAULT;
  delete process.env.WORKSTATION_WORKTREE_ROOT;
  fs.cpSync(path.join(ROOT, 'vault', 'template'), folders.work_vault, { recursive: true });
  for (const d of ['Queued', 'Active', 'For you', 'Completed']) fs.mkdirSync(path.join(folders.work_vault, d), { recursive: true });
  fs.copyFileSync(path.join(w.vault, 'Status.md'), path.join(folders.work_vault, 'Status.md'));

  fs.mkdirSync(folders.worktrees, { recursive: true });
  const repo = path.join(folders.repos, 'corner_shop');
  fs.mkdirSync(repo, { recursive: true });
  w.git(repo, 'init', '--quiet', '--initial-branch=main');
  w.commit(repo, 'shop.py', 'open = True\n', 'start');
  const note = path.join(folders.work_vault, 'Repos', 'corner_shop.md');
  const text = fs.readFileSync(note, 'utf8').replace(/\r\n/g, '\n');
  w.git(repo, 'remote', 'add', 'origin', /^remote: (.*)$/m.exec(text)![1]);
  fs.writeFileSync(note, text.replace(/^folder: .*$/m, `folder: ${JSON.stringify(repo)}`));
});

/** What of it is the first owner's: this machine's own temporary folder and this checkout are taken out first. */
function notTheirs(text: string): string[] {
  let t = text.replace(/\\+/g, '/');
  for (const folder of [w.root, ROOT, process.execPath]) t = t.replaceAll(folder.replace(/\\/g, '/'), '');
  const names = [...firstOwnersNames(), 'Knotty Yoga', 'Knotty', 'Mason'].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [...t.matchAll(new RegExp(`(?<![A-Za-z0-9])(${names.join('|')})(?![A-Za-z0-9])`, 'gi'))].map((m) => m[0]);
}

describe('a made-up owner, with the made-up repo of the vault template', () => {
  it('has notes nothing is wrong with, and settings that are all their own', () => {
    expect(repoNoteProblems()).toEqual([]);
    const report = configReport();
    expect(report).toContain(`name = Robin   (${path.join(w.state, 'owner.config')})`);
    expect(report.join('\n')).toContain('corner_shop: start = python tools/serve.py start --slot {folder}   (Repos\\corner_shop.md)');
    // The packs are listed by name, each off; that is all of the first owner's there is.
    expect(report.filter((l) => l.startsWith('pack ')).every((l) => / = off /.test(l))).toBe(true);
    expect(notTheirs(report.filter((l) => !l.startsWith('pack ')).join('\n'))).toEqual([]);
  });

  it("dry-runs: the tick's dispatcher would start their item in their slot, and nothing it says is another owner's", async () => {
    writeItemNote({ ...w, vault: folders.work_vault }, 'Till 1', { project: '[[Corner shop]]', repo: '[[corner_shop]]' });
    // A stand-in dispatcher, which starts the item as the real one would.
    const fake = path.join(w.root, 'fake-dispatcher.mjs');
    fs.writeFileSync(fake, [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake)\\n'); process.exit(0); }",
      "fs.readFileSync(0, 'utf8');",
      `spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ${JSON.stringify(WST)}, 'dispatchAgent', 'Till 1', '--stage', 'build'], { env: process.env, encoding: 'utf8' });`,
      "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.01 }) + '\\n');",
    ].join('\n'));
    process.env.WST_CLAUDE = fake;
    process.env.WST_NO_START = '';
    const r = await main(['tick', '--dry-run']);
    const out = r.out.join('\n');
    expect(r.code, out).toBe(0);
    expect(out).toMatch(/would dispatch Till 1: build in slot a/);
    expect(notTheirs(out)).toEqual([]);
    // Nothing of theirs was changed by it.
    expect(getItem('Till 1').props).toMatchObject({ status: 'queued' });
    expect(fs.existsSync(path.join(folders.worktrees, 'shop', 'a'))).toBe(false);
  });

  it("gives their slot, stream.json, gates and a stage's commands from their own settings", () => {
    writeItemNote({ ...w, vault: folders.work_vault }, 'Till 1', { project: '[[Corner shop]]', repo: '[[corner_shop]]', status: 'active', stage: 'build', slot: 'b', branch: 'claude/shop/till-1', base: 'main', base_commit: 'abc1234' }, 'Active');
    const repo = getRepo('corner_shop');
    expect(reposFolder()).toBe(folders.repos);
    const place = slotPlace(repo, 'b');
    expect(place).toMatchObject({ folder: path.join(folders.worktrees, 'shop', 'b'), serverPort: 8200, database: 'stream_shop_b' });
    fs.mkdirSync(place.folder, { recursive: true });
    const stream = fs.readFileSync(writeStreamJson(getItem('Till 1'), repo, 'b'), 'utf8');
    expect(JSON.parse(stream)).toMatchObject({ repo: 'corner_shop', cpus: 4, honuwareCoDev: false });
    expect(notTheirs(stream.replace(/"honuwareCoDev"/, ''))).toEqual([]);
    // A changed `cpus_per_build` reaches the slot's gates at its next stage, though the slot has been used before.
    const config = path.join(w.state, 'owner.config');
    const was = fs.readFileSync(config, 'utf8');
    const cpusNow = (): number => streamSettings(writeStreamJson(getItem('Till 1'), repo, 'b')).cpus;
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(was), machine: { cpus_per_build: 2 } }));
    expect(cpusNow()).toBe(2);
    fs.writeFileSync(config, was);
    expect(cpusNow()).toBe(4);

    const catalog = loadGates();
    const gates = resolveGates(catalog, ['shop-item']);
    expect(gates).toEqual(['shop-linux', 'shop-web']);
    const scripts = gates.map((g) => fillScript(catalog, catalog.gates.get(g)!, streamSettings(path.join(place.folder, 'stream.json')))).join('\n');
    expect(scripts).toContain(`-v "${place.folder.replace(/\\/g, '/')}:/src:ro" python:3.13-slim`);
    expect(notTheirs(scripts)).toEqual([]);

    expect([...gateCoverage('corner_shop')]).toEqual([['shop-linux', ['shop/', 'tests/', 'tools/']], ['shop-web', ['web/']]]);

    const build = buildPrompt(loadWorkflow().stages.get('build')!, getItem('Till 1'), path.join(w.root, 'run'), {});
    expect(build).toContain('run `npm ci` there after step 1.2');
    const walkthrough = buildPrompt(loadWorkflow().stages.get('walkthrough')!, getItem('Till 1'), path.join(w.root, 'run'), {});
    for (const command of ['make_database.py --slot ', 'serve.py start --slot ', 'serve.py stop --slot ', 'serve.py log --slot ']) expect(walkthrough).toContain(`${command}${place.folder}\``);
    expect(walkthrough).toContain("`none: the repo's note names no test_helper --command");
    expect(walkthrough).not.toContain('slot-server.mts');
  });

  it('are named in every brief, with their own folders, and the first owner in none', () => {
    writeItemNote({ ...w, vault: folders.work_vault }, 'Till 1', { project: '[[Corner shop]]', repo: '[[corner_shop]]', status: 'active', stage: 'build', slot: 'b', branch: 'claude/shop/till-1', base: 'main', base_commit: 'abc1234' }, 'Active');
    const { stages, sessions } = loadWorkflow();
    // What a session's own command fills in, for the ones that take more than an item.
    const given = Object.fromEntries(['option', 'option_of', 'question', 'option_text', 'options', 'chosen', 'fix_base', 'fix_commits', 'finding_file', 'pushed_commit', 'persona', 'persona_text', 'start_data', 'troubles', 'fix_folder', 'fix_branch', 'put_backs', 'name', 'doc', 'phase', 'priority', 'criterion', 'rule', 'evidence', 'later_check'].map((k) => [k, 'x']));
    const briefs = [...stages.values(), ...sessions.values()].filter((d) => !d.settings.startsWith('(none') && d.name !== 'judge').map((d) => [d.name, buildPrompt(d, stages.has(d.name) ? getItem('Till 1') : null, path.join(w.root, 'run'), given)] as const);
    expect(briefs.length).toBeGreaterThan(12);
    for (const [name, brief] of briefs) {
      expect(brief, name).toMatch(/\bRobin\b/);
      expect(brief, name).not.toMatch(/\{(owner|repos)\}/);
      expect(notTheirs(brief).filter((n) => /mason/i.test(n)), name).toEqual([]);
    }
    expect(briefs.find(([n]) => n === 'build')![1]).toContain(`${folders.repos}${path.sep}`);
  });

  it('finish set-up and have a guard that keeps sessions from what is theirs', async () => {
    const r = await main(['checkSetup']);
    expect(r.out.join('\n')).toMatch(/Set-up is finished/);
    expect(r.code).toBe(0);
    const run = (command: string): string => guardCommand({ command, stage: 'build', item: 'Till 1', check: '', cwd: w.root }).rule;
    expect(run('curl https://www.cornershop.example/api/health')).toBe('G12');
    expect(run('psql -d corner_shop')).toBe('G4');
    expect(run('git status')).toBe('');
  });

  it('runs wst config as a program on nothing but the state folder', () => {
    const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, 'config'], { encoding: 'utf8', env: process.env, windowsHide: true });
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain(`folders.repos = ${folders.repos}   (${path.join(w.state, 'owner.config')})`);
  });
});
