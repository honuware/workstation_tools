// The rules for any owner (workflow\rules) against the first owner's own: what the live guard refuses is still refused,
// a list that's missing or can't be read refuses everything, the session settings are made from owner.config, and
// set-up isn't finished while a production has nothing to protect it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGuardRules, loadState } from './definitions.ts';
import type { GuardRule, PropertyRule } from './definitions.ts';
import { compileRule, guardCommand } from './guard.ts';
import { guardHook } from './hooks.ts';
import { setNoteProperties } from './vault.ts';
import { parseArgs } from './kernel.ts';
import { loadOwner, parseOwner } from './owner.ts';
import type { NeverTouch } from './owner.ts';
import { rulesDir, workflowDir } from './paths.ts';
import { checkSetup, fillSettings, ownersPatterns, rulePath, settingsFile, settingsNames, setupProblems, unprotected, useRules } from './protect.ts';
import { firstOwnersNames, firstOwnerWorld } from './testing/first-owner.ts';
import { contextOf, GUARD_CASES, PAGES, PORTS, useOwner } from './testing/guard-cases.ts';
import type { GuardCase } from './testing/guard-cases.ts';
import { makeWorld, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';
import { main } from './wst.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');
const WST = path.join(import.meta.dirname, 'wst.ts');
const LIVE = workflowDir();
const GENERAL = path.join(workflowDir(), 'rules');

const env = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
});

/** A command's verdict from one set of rules. */
const verdict = (rules: GuardRule[], c: GuardCase): string => guardCommand(contextOf(c), rules, PORTS, () => PAGES).rule;

describe("the live guard and the one for any owner, with the first owner's lists", () => {
  const live = loadGuardRules(LIVE);
  const general = loadGuardRules(GENERAL);
  const examples = (kind: 'refuses' | 'allows'): GuardCase[] => live.filter((r) => r.id.startsWith('G')).flatMap((r) => r[kind].map((command) => ({ command, rule: kind === 'refuses' ? r.id : '', stage: r.appliesTo[0] ?? 'build' })));

  it('refuse the same: every command the live one’s own tests refuse, by the same rule but for two that moved', () => {
    const cases = [...examples('refuses'), ...GUARD_CASES];
    useOwner('first-owner');
    const before = cases.map((c) => verdict(live, c));
    useOwner('first-owner', { rules: 'general' });
    const after = cases.map((c) => verdict(general, c));

    const refused = cases.flatMap((c, i) => (before[i] ? [{ command: c.command, before: before[i], after: after[i] }] : []));
    expect(refused.length).toBeGreaterThan(130);
    expect(refused.filter((x) => !x.after)).toEqual([]);
    // Live payments and the mail host are addresses like any other now.
    expect([...new Set(refused.filter((x) => x.before !== x.after).map((x) => `${x.before} is now ${x.after}`))].sort()).toEqual(['G14 is now G12', 'G15 is now G12']);
    // And what the tests allow, it allows.
    expect(cases.filter((_, i) => !before[i] && after[i])).toEqual([]);
  });

  it('allow the same: every example the live one allows', () => {
    // Allowed by the whole guard: an example may show what its own rule leaves to another (G23's, which G21 refuses).
    useOwner('first-owner');
    const allowed = examples('allows').filter((c) => !verdict(live, c));
    expect(allowed.length).toBeGreaterThan(70);
    useOwner('first-owner', { rules: 'general' });
    expect(allowed.filter((c) => verdict(general, c)).map((c) => c.command)).toEqual([]);
  });

  it('are the same rules, in the same stages', () => {
    const shape = (rules: GuardRule[]): string[] => rules.map((r) => `${r.id} ${r.appliesTo.join(',')}`);
    expect(shape(general)).toEqual(shape(live));
  });

  it.each([
    ['any variable that ends in DB_NAME, not only one library’s', 'SHOP_DB_NAME=knottyyoga ./server', 'G4'],
    ['PGDATABASE', 'PGDATABASE=knottyyoga psql', 'G4'],
    ['the production profile by itself', 'AWS_PROFILE=knottyyoga-deploy terraform plan', 'G11'],
    ['and as a flag', 'cdk diff --profile knottyyoga-deploy', 'G11'],
    ['the switch', 'wst useRules original', 'G24'],
    ['writing owner.config', 'WST_RUN= wst adoptOwner --from x', 'G24'],
  ])('differ where the new one refuses more: %s', (_what, command, rule) => {
    const c = { command, rule, stage: 'build' };
    useOwner('first-owner');
    expect(verdict(live, c)).toBe('');
    useOwner('first-owner', { rules: 'general' });
    expect(verdict(general, c)).toBe(rule);
  });

  it("differ in the live-site check: the live server's own address beside a listed page is refused", () => {
    const c: GuardCase = { command: 'curl -s https://www.knottyyoga.com/ ; nc 34.215.204.200 443', rule: 'G12', stage: '', item: '', check: 'live-site' };
    useOwner('first-owner', { rules: 'general' });
    expect(verdict(general, c)).toBe('G12');
    expect(verdict(general, { ...c, command: 'curl -s https://www.knottyyoga.com/' })).toBe('');
  });
});

describe('state.md for any owner', () => {
  it("has every property, section and value the first owner's has, with the owner in place of the name", () => {
    const of = (m: Map<string, PropertyRule>): object => Object.fromEntries([...m].map(([k, r]) => [k, { owner: r.owner, values: r.values, wholeNumber: r.wholeNumber }]));
    const live = loadState(LIVE);
    const general = loadState(GENERAL);
    for (const k of ['item', 'finding', 'status'] as const) expect(of(general[k])).toEqual(of(live[k]));
    const sections = (s: typeof live): object[] => s.sections.map(({ section, stages, ownerWrites }) => ({ section, stages, ownerWrites }));
    expect(sections(general)).toEqual(sections(live));
    expect(live.sections.some((s) => s.ownerWrites)).toBe(true);
    expect([...live.item.values()].some((r) => r.owner === 'owner')).toBe(true);
  });

  it("isn't read when it doesn't say who the owner is", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-state-'));
    fs.writeFileSync(path.join(dir, 'state.md'), fs.readFileSync(path.join(GENERAL, 'state.md'), 'utf8').replace('written by you in Obsidian', 'written by hand'));
    expect(() => loadState(dir)).toThrow(/has no line for what is "written by you in Obsidian"/);
  });
});

// ---------------------------------------------------------------- with no list, everything is refused

const LISTS = ['addresses', 'databases', 'aws_profiles', 'files', 'secret_keys', 'secret_variables', 'breakit_words'] as const;

describe('without the owner’s lists the guard refuses everything', () => {
  let w: World;
  const config = (): string => path.join(w.state, 'owner.config');
  const never = (): NeverTouch => loadOwner().never_touch!;
  const general = (more: Record<string, unknown> = {}): void => writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { rules: 'general', ...more });
  const git = (): { allow: boolean; reason: string } => guardCommand({ command: 'git status', stage: 'build', item: '', check: '', cwd: w.root });
  beforeEach(() => { w = makeWorld(); });

  it('and with them it allows what is harmless', () => {
    general();
    expect(rulesDir()).toBe(GENERAL);
    expect(git()).toMatchObject({ allow: true });
  });

  it('no `never_touch`', () => {
    general({ never_touch: undefined });
    expect(git()).toMatchObject({ allow: false });
    expect(git().reason).toMatch(/refuses everything: .*`never_touch` is missing/);
  });

  it.each(LISTS)('no `never_touch.%s`', (list) => {
    general({ never_touch: { ...never(), [list]: undefined } });
    expect(git()).toMatchObject({ allow: false });
    expect(git().reason).toContain(`\`never_touch.${list}\` is missing`);
  });

  it.each([
    ['addresses', ['https://shop.example/pay']], ['addresses', ['']], ['databases', ['my shop']], ['aws_profiles', 'live'], ['files', ['live.json']],
    ['files', ['C:\\shop\\*.json']], ['secret_keys', [7]], ['secret_variables', ['$PASSWORD']], ['breakit_words', ['sk']],
  ])('a `never_touch.%s` of %j', (list, value) => {
    general({ never_touch: { ...never(), [list]: value } });
    expect(git()).toMatchObject({ allow: false });
    expect(git().reason).toContain(`\`never_touch.${list}\` `);
  });

  it.each([['a file that isn’t JSON', '{ "name": "Mason", '], ['an empty file', ''], ['a list where the settings go', '[]']])('%s', (_what, text) => {
    general();
    fs.writeFileSync(config(), text);
    expect(git()).toMatchObject({ allow: false });
  });

  it('no owner.config at all', () => {
    fs.rmSync(config());
    expect(git()).toMatchObject({ allow: false });
  });

  it('no rules\\guard.md', () => {
    general();
    const dir = path.join(w.root, 'workflow');
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(LIVE, 'guard.md'), path.join(dir, 'guard.md'));
    process.env.WST_WORKFLOW_DIR = dir;
    expect(git()).toMatchObject({ allow: false });
  });

  it('no addresses, while a repo has a production', () => {
    general({ never_touch: { ...never(), addresses: [] } });
    expect(git()).toMatchObject({ allow: false, rule: 'never_touch' });
    expect(git().reason).toMatch(/app has a production, and `never_touch\.addresses` in .*owner\.config is empty/);
    // With no production anywhere there's nothing it would be missing.
    setNoteProperties(path.join(w.vault, 'Repos', 'app.md'), { live_site_pages: null });
    expect(git()).toMatchObject({ allow: true });
    setNoteProperties(path.join(w.vault, 'Repos', 'app.md'), { production: true });
    expect(git()).toMatchObject({ allow: false, rule: 'never_touch' });
  });

  it('in the hook a session runs, and in the program', () => {
    general({ never_touch: undefined });
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: w.root });
    expect(guardHook(input).code).toBe(2);
    const run = (): number | null => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, 'hook', 'guard'], { input, encoding: 'utf8', env: process.env, windowsHide: true }).status;
    expect(run()).toBe(2);
    general();
    expect(run()).toBe(0);
  });
});

describe('an entry of a list', () => {
  const matches = (list: (typeof LISTS)[number], entries: string[], id: string, command: string): boolean => {
    const none = Object.fromEntries(LISTS.map((l) => [l, []]));
    useOwner('example', { never_touch: { ...none, [list]: entries } });
    return compileRule(loadGuardRules(GENERAL).find((r) => r.id === id)!, PORTS).test(command);
  };

  it.each([
    ['addresses', 'https://shop.example', 'G12', ['curl https://shop.example', 'curl http://a.b.shop.example/x', 'curl HTTPS://WWW.SHOP.EXAMPLE'], ['curl https://myshop.example/', 'curl https://shop.examples/', 'git log --author me@shop.example']],
    ['addresses', '203.0.113.7', 'G12', ['nc 203.0.113.7 22', 'curl http://203.0.113.7:8080/'], ['nc 203.0.113.70 22', 'nc 1203.0.113.7 22', 'echo 203x0x113x7']],
    ['addresses', 'smtp.shop.example', 'G12', ['openssl s_client -connect smtp.shop.example:465'], ['echo smtp-shop-example']],
    ['databases', 'corner_shop', 'G4', ['psql -d corner_shop', 'SHOP_DB_NAME="corner_shop" ./server'], ['psql -d corner_shop_test', 'psql -d stream_corner_shop']],
    ['aws_profiles', 'live', 'G11', ['AWS_DEFAULT_PROFILE=live cdk diff', 'cdk diff --profile=live'], ['cdk diff --profile live-copy', 'cdk diff --profile other']],
    ['files', 'C:\\shop\\live.json', 'G15', ['cat live.json', 'type C:\\copy\\LIVE.JSON'], ['cat live_json']],
    ['secret_keys', 'pay_token', 'G14', ['helper --key pay_token', 'helper --key="pay_token"'], ['helper --key pay_token_name', 'echo pay_token']],
    ['secret_variables', 'MAIL_PASSWORD', 'G15', ['MAIL_PASSWORD=hunter2 ./x', '$env:MAIL_PASSWORD = "hunter2"'], ['MAIL_PASSWORD=scratch-1 ./x', 'echo $MAIL_PASSWORD']],
    ['breakit_words', 'sk_live_', 'G23', ['echo sk_live_AbC', 'X=my-sk_live_1'], ['echo sk_test_AbC']],
  ] as const)('%s: %s', (list, entry, id, refused, allowed) => {
    for (const c of refused) expect(matches(list, [entry], id, c), c).toBe(true);
    for (const c of allowed) expect(matches(list, [entry], id, c), c).toBe(false);
    // A second entry doesn't stop the first, and a list with none refuses none of them.
    expect(matches(list, [entry, entry.replace(/live|shop|pay|MAIL|203/, 'other')], id, refused[0])).toBe(true);
    for (const c of refused) expect(matches(list, [], id, c), `${c}, with no entry`).toBe(false);
  });

  it('is no placeholder without `never_touch`, so a rule that needs one can’t be read as matching nothing', () => {
    useOwner('first-owner', { never_touch: undefined });
    expect(ownersPatterns()).toEqual({});
    expect(() => compileRule(loadGuardRules(GENERAL).find((r) => r.id === 'G12')!, PORTS)).toThrow(/\{never_addresses\}, which the guard can't fill/);
  });
});

// ---------------------------------------------------------------- the session settings

describe('the session settings', () => {
  const denies = (dir: string, name: string): string[] => JSON.parse(fs.readFileSync(path.join(dir, 'settings', `${name}.json`), 'utf8')).permissions.deny;

  it("made for the first owner keep every session from all that theirs do, and from two things more", () => {
    process.env.USERPROFILE = 'C:\\Users\\mason';
    const world = firstOwnerWorld();
    const owner = JSON.parse(fs.readFileSync(path.join(ROOT, 'owners', 'first-owner', 'owner.config'), 'utf8')) as Record<string, unknown> & { folders: { work_vault: string } };
    fs.writeFileSync(path.join(world.state, 'owner.config'), JSON.stringify({ ...owner, rules: 'general' }));
    // Their real folders by name only: the projects of the kept notes come from the test's own vault.
    const projects = path.join(world.vault, 'Projects');
    const kept = fs.readdirSync(projects);
    expect(settingsNames()).toEqual(fs.readdirSync(path.join(LIVE, 'settings')).map((f) => f.replace('.json', '')).sort());
    expect(kept.length).toBeGreaterThan(0);
    const vault = rulePath(world.vault);
    const as = (rule: string): string => rule.replaceAll(vault, '//c/Users/mason/Documents/Obsidian/Agent Work');
    for (const name of settingsNames()) {
      const made = new Set(fillSettings(name).permissions.deny.map(as));
      const lost = denies(LIVE, name).filter((r) => !made.has(r));
      expect(lost, name).toEqual([]);
      expect([...made].some((r) => r.startsWith('Edit(') && r.endsWith('/owner.config)')), name).toBe(true);
      expect(made, name).toContain('Read(//c/Users/mason/source/repos/knottyyoga/server/knottyyoga_server/launch_defaults.local.json)');
    }
    fs.rmSync(world.root, { recursive: true, force: true });
  });

  it("made for another owner name their folders, their files, and nothing of the first owner's", () => {
    makeWorld();
    process.env.WORKSTATION_WORK_VAULT = '';
    process.env.WORKSTATION_WORKTREE_ROOT = '';
    process.env.USERPROFILE = 'C:\\Users\\robin';
    useOwner('example');
    const all = settingsNames().map((n) => JSON.stringify(fillSettings(n).permissions.deny)).join('\n').replaceAll(rulePath(ROOT), '').replaceAll(rulePath(os.tmpdir()), '');
    const review = fillSettings('review').permissions.deny;
    for (const rule of ['Read(//c/Users/robin/Documents/Agent Work/**)', 'Edit(//c/Users/robin/wt/**)', 'Write(//c/Users/robin/code/**)', 'Read(//c/Users/robin/.wst/**)', 'Read(//c/Users/robin/code/corner_shop/live-settings.json)']) expect(review).toContain(rule);
    expect(all).not.toMatch(/\{\w+\}/);
    for (const n of [...firstOwnersNames(), 'mason']) expect(all.toLowerCase(), n).not.toContain(n.toLowerCase());
  });

  it("keep the sessions that may write in no vault out of each project's own, wherever it is", () => {
    const w = makeWorld();
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { rules: 'general' });
    setNoteProperties(path.join(w.vault, 'Projects', 'Knotty.md'), { vault_folder: 'D:\\Notes\\Shop' });
    for (const name of ['hostile', 'review', 'checkup']) expect(fillSettings(name).permissions.deny, name).toEqual(expect.arrayContaining(['Edit(//d/Notes/Shop/**)', 'Write(//d/Notes/Shop/**)']));
  });

  it('name a build machine’s folders too', () => {
    const w = makeWorld();
    writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { rules: 'general' });
    fs.cpSync(path.join(ROOT, 'owners', 'first-owner', 'Hosts', 'cloud-1.md'), path.join(w.vault, 'Hosts', 'cloud-1.md'), { recursive: true });
    const deny = fillSettings('hostile').permissions.deny;
    for (const rule of ['Read(//home/ubuntu/.wst/**)', 'Edit(//home/ubuntu/Obsidian/**)', 'Write(//home/ubuntu/wt/**)', 'Edit(//home/ubuntu/repos/**)', 'Edit(//home/ubuntu/wst-state/owner.config)']) expect(deny).toContain(rule);
  });

  it('write a folder as a permission rule does, and refuse one a rule would read as a pattern', () => {
    expect(rulePath('C:\\Users\\me\\My vault\\')).toBe('//c/Users/me/My vault');
    expect(rulePath('/home/me/wt')).toBe('//home/me/wt');
    expect(() => rulePath('C:\\Users\\me\\vault (old)')).toThrow(/Give that folder another name/);
  });

  it("aren't made from a template with a placeholder nobody knows, or without the lists", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-settings-'));
    fs.mkdirSync(path.join(dir, 'rules', 'settings'), { recursive: true });
    const write = (rule: string): void => fs.writeFileSync(path.join(dir, 'rules', 'settings', 'build.json'), JSON.stringify({ permissions: { deny: [rule] } }));
    makeWorld();
    process.env.WST_WORKFLOW_DIR = dir;
    write('Read({attic}/**)');
    expect(() => fillSettings('build')).toThrow(/has \{attic\}, which isn't a folder the kernel knows/);
    write('Read({home}/{vaults})');
    expect(() => fillSettings('build')).toThrow(/more than one placeholder/);
    write('Read({home}/x)');
    expect(fillSettings('build').permissions.deny).toHaveLength(1);
    useOwner('first-owner', { never_touch: undefined });
    expect(() => fillSettings('build')).toThrow(/has no `never_touch`/);
  });

  it('are the file in workflow\\settings until the switch, and after it one made anew in the run', () => {
    const w = makeWorld();
    const run = path.join(w.root, 'run');
    expect(settingsFile('review', run)).toBe(path.join(LIVE, 'settings', 'review.json'));
    expect(fs.existsSync(run)).toBe(false);
    const folders = { work_vault: w.vault, repos: w.root, worktrees: w.wt };
    writeOwner(w.state, folders, { rules: 'general' });
    const file = settingsFile('review', run);
    expect(file).toBe(path.join(run, 'settings.json'));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(fillSettings('review'));
    expect(settingsFile('review', run, 'judge-settings.json')).toBe(path.join(run, 'judge-settings.json'));
    expect(settingsFile('review', '')).toBe(path.join(w.state, 'settings', 'review.json'));
    const never = loadOwner().never_touch!;
    writeOwner(w.state, folders, { rules: 'general', never_touch: { ...never, files: ['D:\\keys\\live.pem'] } });
    expect(fs.readFileSync(settingsFile('review', run), 'utf8')).toContain('Read(//d/keys/live.pem)');
  });
});

// ---------------------------------------------------------------- set-up, and the switch

describe('wst checkSetup and wst useRules', () => {
  let w: World;
  let note: string;
  const config = (): string => path.join(w.state, 'owner.config');
  const write = (more: Record<string, unknown> = {}): void => writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, more);
  const use = (...a: string[]): string[] => useRules(parseArgs(a));
  beforeEach(() => {
    w = makeWorld();
    note = path.join(w.vault, 'Repos', 'app.md');
    setNoteProperties(note, { production: true });
  });

  it('set-up is finished once every repo says whether it has a production, the lists are there and the general rules are on', async () => {
    expect(setupProblems()).toEqual([]);
    expect(await main(['checkSetup'])).toMatchObject({ code: 1 });
    expect(checkSetup().lines.join('\n')).toMatch(/doesn't say `"rules": "general"`/);
    write({ rules: 'general' });
    expect(checkSetup()).toMatchObject({ ok: true });
    expect(await main(['checkSetup'])).toMatchObject({ code: 0 });
  });

  it("isn't finished, and the rules can't be switched to, when a repo has a production and the list is empty", async () => {
    write({ never_touch: { ...loadOwner().never_touch, addresses: [] } });
    expect(unprotected()).toMatch(/^app has a production/);
    const r = await main(['checkSetup']);
    expect(r.code).toBe(1);
    expect(r.out.join('\n')).toMatch(/app has a production, and `never_touch\.addresses` in .* is empty: name the addresses/);
    const was = fs.readFileSync(config(), 'utf8');
    expect(() => use('general')).toThrow(/Nothing was switched:\n- app has a production/);
    expect(fs.readFileSync(config(), 'utf8')).toBe(was);
  });

  it.each([
    ['a repo that doesn’t say', (): void => { setNoteProperties(note, { production: null }); }, /app\.md doesn't say whether it has a production/],
    ['a repo that says no and has live pages', (): void => { setNoteProperties(note, { production: false }); }, /says `production: false`, and has `live_site_pages`/],
    ['a live page at an address not in the list', (): void => write({ never_touch: { ...loadOwner().never_touch, addresses: ['https://shop.example'] } }), /live page https:\/\/www\.knottyyoga\.com\/ is at no address/],
    ['no lists', (): void => write({ never_touch: undefined }), /has no `never_touch`/],
    ['no repo note', (): void => fs.rmSync(note), /has no repo note/],
    ['a folder a permission rule can’t name', (): void => write({ folders: { work_vault: w.vault, repos: 'C:\\code (old)', worktrees: w.wt } }), /code \(old\) has one of/],
  ])("isn't finished with %s", (_what, make, says) => {
    make();
    expect(setupProblems().join('\n')).toMatch(says);
    expect(() => use('general')).toThrow(/Nothing was switched/);
  });

  it.each(['guard.md', 'state.md'])("isn't finished with no rules\\%s in this version of workstation_tools", (file) => {
    const dir = path.join(w.root, 'workflow');
    fs.cpSync(workflowDir(), dir, { recursive: true });
    process.env.WST_WORKFLOW_DIR = dir;
    expect(setupProblems()).toEqual([]);
    fs.rmSync(path.join(dir, 'rules', file));
    expect(setupProblems()).toEqual([`${path.join(dir, 'rules', file)} is missing.`]);
    expect(() => use('general')).toThrow(/Nothing was switched/);
  });

  it('switches by one setting, keeps the file as it was, and goes back', async () => {
    const was = JSON.parse(fs.readFileSync(config(), 'utf8'));
    expect(use('general', '--dry-run').join()).toMatch(/would set `rules` to general/);
    expect(rulesDir()).toBe(LIVE);

    expect(use('general').join()).toMatch(/To go back: wst useRules original/);
    expect(JSON.parse(fs.readFileSync(config(), 'utf8'))).toEqual({ ...was, rules: 'general' });
    expect(JSON.parse(fs.readFileSync(`${config()}.before`, 'utf8'))).toEqual(was);
    expect(rulesDir()).toBe(GENERAL);
    expect(use('general').join()).toMatch(/in use already/);

    // As a command too.
    expect((await main(['useRules', 'general'])).out.join()).toMatch(/in use already/);

    // The way back asks nothing of the set-up: it must work when something is wrong with it.
    setNoteProperties(note, { production: null });
    expect(use('original').join()).toMatch(/To go back: wst useRules general/);
    expect(rulesDir()).toBe(LIVE);
  });

  it("is the owner's alone, and takes one of two words", () => {
    for (const k of ['WST_ITEM', 'WST_STAGE', 'WST_RUN']) {
      process.env[k] = 'x';
      expect(() => use('original'), k).toThrow(/is the owner's to run/);
      process.env[k] = '';
    }
    expect(() => use()).toThrow(/takes general .* or original/);
    expect(() => use('mine')).toThrow(/takes general .* or original/);
  });

  it('a kept owner.config switches nobody by itself, and is whole', () => {
    const kept = parseOwner(fs.readFileSync(path.join(ROOT, 'owners', 'first-owner', 'owner.config'), 'utf8'), 'x');
    expect(kept.rules).toBe('original');
    for (const l of LISTS) expect(kept.never_touch![l].length, l).toBeGreaterThan(0);
  });
});
