// What is the owner's own in the rules for any owner (workflow\rules, once owner.config says `"rules": "general"`):
//   the guard's placeholders, filled from owner.config's `never_touch`;
//   the session settings, whose templates name folders (`Edit({worktrees}/**)`) and get this machine's and its hosts';
//   what must be right before the switch, which `wst checkSetup` says and `wst useRules general` refuses without.
// Nothing here has a value of its own: with no `never_touch`, a list missing or one that can't be read, owner.config
// isn't read at all (owner.ts), and the guard refuses every command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadHosts, pathPairs, toRemote } from './hosts.ts';
import { listRepos } from './items.ts';
import type { Repo } from './items.ts';
import { flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { loadOwner, ownerFile, parseOwner } from './owner.ts';
import type { Owner } from './owner.ts';
import { rulesDir, stateDir, toolsDir, workflowDir, workVault, worktreeRoot } from './paths.ts';
import { asString, readNote, withLock } from './vault.ts';

// ---------------------------------------------------------------- the guard's placeholders

/** Matches nothing: a list with nothing in it. */
const NOTHING = '(?!)';
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
const anyOf = (parts: string[]): string => (parts.length ? `(${parts.join('|')})` : NOTHING);
/** A text as a whole word: no letter, digit or _ runs on from either end that is one itself. */
const word = (s: string): string => `${/^\w/.test(s) ? '(?<!\\w)' : ''}${escaped(s)}${/\w$/.test(s) ? '(?!\\w)' : ''}`;

/** `https://shop.example` is that site and every name under it, as a web address; anything else is refused wherever it's written. */
function address(entry: string): string {
  const site = entry.match(/^https?:\/\/(.+)$/i)?.[1];
  return site ? `https?:\\/\\/([\\w-]+\\.)*${escaped(site)}(?!\\w)` : word(entry);
}

/** The placeholders of workflow\rules\guard.md that are the owner's. None without `never_touch`: a pattern that names one then can't be filled. */
export function ownersPatterns(owner: Owner = loadOwner()): Record<string, string> {
  const never = owner.never_touch;
  if (!never) return {};
  return {
    never_addresses: anyOf(never.addresses.map(address)),
    never_databases: anyOf(never.databases.map(escaped)),
    never_profiles: anyOf(never.aws_profiles.map(escaped)),
    // By its name alone: a command may be in the file's folder, or reach another copy of it.
    never_files: anyOf(never.files.map((f) => escaped(f.split(/[\\/]/).pop()!))),
    never_keys: anyOf(never.secret_keys.map(escaped)),
    never_variables: anyOf(never.secret_variables.map(escaped)),
    // Anywhere at all: most of them are how a live key begins, with the rest of it run on.
    never_words: anyOf(never.breakit_words.map(escaped)),
    work_vault: escaped(owner.folders.work_vault.split(/[\\/]/).filter(Boolean).pop() ?? ''),
  };
}

// ---------------------------------------------------------------- a production, and a list that protects it

/** The repo runs for real somewhere: its note says so, or it has a live site's pages. */
export const hasProduction = (r: Pick<Repo, 'production' | 'liveSitePages'>): boolean => r.production === true || r.liveSitePages.length > 0;

/** Why the guard can't be trusted yet: a repo with a production, and no address to keep a session from. '' when it can. */
export function unprotected(owner: Owner = loadOwner(), repos: () => Repo[] = listRepos): string {
  if (owner.never_touch?.addresses.length) return '';
  const live = repos().filter(hasProduction).map((r) => r.name);
  return live.length ? `${live.join(' and ')} ${live.length > 1 ? 'have' : 'has'} a production, and \`never_touch.addresses\` in ${owner.file} is empty` : '';
}

/** What is wrong with the rules for any owner on this machine, one line each; none when they can be switched to. */
export function setupProblems(owner: Owner = loadOwner()): string[] {
  const out: string[] = [];
  if (!owner.never_touch) out.push(`${owner.file} has no \`never_touch\`: the lists of what no session may touch.`);
  const repos = listRepos();
  if (!repos.length) out.push(`${path.join(workVault(), 'Repos')} has no repo note.`);
  for (const r of repos) {
    if (r.production === null) out.push(`Repos\\${r.name}.md doesn't say whether it has a production: set \`production\` to true or false.`);
    if (r.production === false && r.liveSitePages.length) out.push(`Repos\\${r.name}.md says \`production: false\`, and has \`live_site_pages\`.`);
  }
  const open = owner.never_touch ? unprotected(owner, () => repos) : '';
  if (open) out.push(`${open}: name the addresses of the live site, its server and its database.`);
  if (owner.never_touch?.addresses.length) {
    const kept = new RegExp(ownersPatterns(owner).never_addresses, 'i');
    for (const r of repos) for (const p of r.liveSitePages) if (!kept.test(p)) out.push(`${r.name}'s live page ${p} is at no address in \`never_touch.addresses\`.`);
  }
  for (const f of ['guard.md', 'state.md']) if (!fs.existsSync(path.join(workflowDir(), 'rules', f))) out.push(`${path.join(workflowDir(), 'rules', f)} is missing.`);
  for (const f of settingsNames()) {
    try {
      fillSettings(f, owner);
    } catch (e) {
      out.push((e as Error).message);
    }
  }
  return out;
}

/** `wst checkSetup`: whether set-up is finished. It isn't while anything above is wrong, or while the first owner's own rules are in use. */
export function checkSetup(): { ok: boolean; lines: string[] } {
  const owner = loadOwner();
  const lines = setupProblems(owner);
  if (owner.rules !== 'general') lines.push(`${owner.file} doesn't say \`"rules": "general"\`, so the guard and the session settings in use are the first owner's, written for their machine: \`wst useRules general\`.`);
  return lines.length ? { ok: false, lines: ['Set-up isn\'t finished:', ...lines.map((l) => `- ${l}`)] } : { ok: true, lines: ['Set-up is finished: every repo says whether it has a production, and the guard knows what is yours.'] };
}

/** `wst useRules general|original`: the owner's switch, and the way back. It writes one setting, and only over a file it can still read afterwards. */
export function useRules(args: Args): string[] {
  if (process.env.WST_ITEM || process.env.WST_STAGE || process.env.WST_RUN) throw new Refusal("wst useRules is the owner's to run: a session never changes the rules it's held to.");
  const to = args._[0] ?? '';
  if (to !== 'general' && to !== 'original') throw new Refusal('wst useRules takes general (workflow\\rules, for any owner) or original (the first owner\'s own files).');
  return withLock(() => {
    const owner = loadOwner();
    if (owner.rules === to) return [`The ${to} rules are in use already.`];
    const problems = to === 'general' ? setupProblems(owner) : [];
    if (problems.length) throw new Refusal(['Nothing was switched:', ...problems.map((p) => `- ${p}`)].join('\n'));
    const file = ownerFile();
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const text = JSON.stringify({ ...raw, rules: to }, null, 2) + '\n';
    parseOwner(text, file);
    if (flag(args, 'dry-run')) return [`would set \`rules\` to ${to} in ${file}`];
    fs.copyFileSync(file, `${file}.before`);
    // Through a rename: a guard that reads it meanwhile finds the one or the other, whole.
    fs.writeFileSync(`${file}.new`, text);
    fs.renameSync(`${file}.new`, file);
    return [`The ${to} rules are in use, from the next command and the next session on. To go back: wst useRules ${to === 'general' ? 'original' : 'general'}.`];
  });
}

// ---------------------------------------------------------------- the session settings

export const settingsNames = (): string[] => fs.readdirSync(path.join(workflowDir(), 'rules', 'settings')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

/** An absolute path as a permission rule writes it: `//c/Users/me/x`, `//home/me/x`. */
export function rulePath(p: string): string {
  if (/[()[\]{}*?!]/.test(p)) throw new Error(`${p} has one of ()[]{}*?! in it, which a permission rule reads as a pattern, so no session could be kept out of it. Give that folder another name.`);
  const plain = p.replace(/\\/g, '/').replace(/\/+$/, '').replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
  return `/${plain.startsWith('/') ? plain : `/${plain}`}`;
}

/** Each placeholder of a settings template: the folders it stands for, here and on every host. */
function places(owner: Owner): Record<string, string[]> {
  const hosts = loadHosts();
  const there = (p: string): string[] => hosts.map((h) => toRemote(h, p)).filter((r) => r !== p);
  const both = (p: string): string[] => [p, ...there(p)];
  const roots = hosts.map((h) => h.root.replace(/\/+$/, ''));
  const under = (p: string, folder: string): boolean => `${p}/`.replace(/\\/g, '/').toLowerCase().startsWith(`${folder}/`.replace(/\\/g, '/').toLowerCase());
  const repos = owner.folders.repos;
  const projects = path.join(workVault(), 'Projects');
  const vaults = fs.existsSync(projects)
    ? fs.readdirSync(projects).filter((f) => f.endsWith('.md')).map((f) => asString(readNote(path.join(projects, f)).props.vault_folder)).filter((v) => v && v !== workVault())
    : [];
  const tools = 'workstation_tools';
  return {
    home: [process.env.USERPROFILE || os.homedir(), ...roots],
    work_vault: both(workVault()),
    // A host keeps every vault in one folder (hosts.ts pathPairs).
    vaults: [owner.folders.vaults, ...hosts.map((h) => pathPairs(h).find((x) => x.remote.endsWith('/Obsidian'))!.remote)],
    project_vaults: vaults.flatMap(both),
    repos: [repos, ...(under(toolsDir(), repos) ? [] : [toolsDir()]), ...roots.map((r) => `${r}/repos`), ...there(toolsDir())],
    worktrees: both(worktreeRoot()),
    // All but workstation_tools' own, where the checkup makes its fixes.
    other_worktrees: listRepos().filter((r) => r.name !== tools && r.shortName).flatMap((r) => both(`${worktreeRoot()}${worktreeRoot().includes('\\') ? '\\' : '/'}${r.shortName}`)),
    never_files: owner.never_touch?.files ?? [],
    owner_config: both(ownerFile()),
  };
}

/** A settings file for this owner: a rule that names a placeholder is one for each folder it stands for. */
export function fillSettings(name: string, owner: Owner = loadOwner()): { permissions: { deny: string[] } } {
  const file = path.join(workflowDir(), 'rules', 'settings', `${name}.json`);
  if (!owner.never_touch) throw new Refusal(`${owner.file} has no \`never_touch\`, so there are no session settings to make from it.`);
  const settings = JSON.parse(fs.readFileSync(file, 'utf8')) as { permissions: { deny: string[] } };
  const at = places(owner);
  const deny = settings.permissions.deny.flatMap((rule) => {
    const m = rule.match(/^([^{]*)\{(\w+)\}([^{]*)$/);
    if (!m) {
      if (/\{\w+\}/.test(rule)) throw new Refusal(`${file}: ${rule} has more than one placeholder.`);
      return [rule];
    }
    if (!at[m[2]]) throw new Refusal(`${file}: ${rule} has {${m[2]}}, which isn't a folder the kernel knows.`);
    return at[m[2]].map((p) => `${m[1]}${rulePath(p)}${m[3]}`);
  });
  return { ...settings, permissions: { ...settings.permissions, deny: [...new Set(deny)] } };
}

/**
 * The settings file a session starts with. With the general rules it's made anew at each start, in the run's folder as
 * `as` (the state folder for a session with no run), so it's always this owner's folders and lists as they are now.
 */
export function settingsFile(name: string, run: string, as = 'settings.json'): string {
  if (rulesDir() === workflowDir()) return path.join(workflowDir(), 'settings', `${name}.json`);
  const file = run ? path.join(run, as) : path.join(stateDir(), 'settings', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fillSettings(name), null, 2) + '\n');
  return file;
}
