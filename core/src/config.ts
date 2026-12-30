// `wst config`: every setting, its value and where it came from. `wst adoptOwner --from <folder>`: puts an owner's
// configuration kept in a folder (owner.config, and Repos\ with their repo notes) into use on this machine. It only
// adds: the version of the kernel before this one ignores what it writes, so going back needs nothing undone.
import fs from 'node:fs';
import path from 'node:path';
import { flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { loadOwner, ownerFile, OVERRIDES, OwnerError, parseOwner, settingsReport } from './owner.ts';
import { listPacks, packOn, packsProblem } from './packs.ts';
import { workVault } from './paths.ts';
import { asString, readNote, setNoteProperties, withLock } from './vault.ts';
import type { PropertyValue } from './vault.ts';
import { listRepos } from './items.ts';

/** The repo-note properties that say what the code used to say itself, with what each is. */
export const REPO_SETTINGS: Record<string, string> = {
  production: 'whether it runs for real somewhere',
  setup: 'makes a new slot ready to work in',
  make_database: "makes the slot's blank walkthrough database",
  start: "starts the slot's server",
  stop: 'stops what `start` started',
  server_log: "prints the slot's server's output",
  test_helper: "runs a test helper command on the slot's database",
  build_app: 'builds a desktop app for its walkthrough',
  library: 'its work is seen through the apps that use it',
  used_by: 'those apps',
  library_label: "its name in a gate's log and result",
  unmerged_define: 'the CMake option that points a build at a checkout of it',
  unmerged_mount: "that checkout's place in a build's container",
  unmerged_variable: 'the environment variable that names that place',
  pin_pattern: "the lines of an app's code that pin a commit of it",
  pin_files: 'the files those lines are in',
  volume_names: 'the Docker volume of each `linux_volumes` key',
  database_host_variable: 'the environment variable that names the database server',
  gates_read_beside: "what a gate's tests read beside the folder they run in",
};

const shown = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(', ') : String(v ?? ''));

const isFolder = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * What only this machine can say of owner.config, asked before every command: whether its folders are there, and
 * whether each pack and repo it names is one. A folder with a wrong letter in it would otherwise look like a vault with
 * no items and no repos, and all well; a wrong name would come out in the middle of a stage, or with a host running.
 */
export function checkOwner(): void {
  const owner = loadOwner();
  const problems: string[] = [];
  for (const k of ['work_vault', 'repos', 'worktrees', 'vaults'] as const) {
    // Left out, `vaults` is the work vault, looked at already. A wrong one would leave the others open to every session.
    if (k === 'vaults' && owner.folders.vaults === owner.folders.work_vault) continue;
    const variable = OVERRIDES[`folders.${k}`];
    const given = variable ? process.env[variable] : '';
    const folder = given || owner.folders[k];
    const what = `\`folders.${k}\` is ${folder}${given ? ` (from ${variable})` : ''}`;
    if (!isFolder(folder)) problems.push(`${what}, and there is no such folder`);
    else if (k === 'work_vault' && !isFolder(path.join(folder, 'Repos'))) problems.push(`${what}, which has no Repos folder`);
  }
  const packs = packsProblem();
  if (packs) problems.push(packs);
  // With no vault there's nothing to look the repos up in, and that's what is wrong.
  const cloud = owner.cloud_repos.length && !problems.some((p) => p.startsWith('`folders.work_vault`')) ? cloudReposProblem() : '';
  if (cloud) problems.push(cloud);
  if (problems.length) throw new OwnerError(`${owner.file}: ${problems.join('; ')}.`);
}

/** What's wrong with owner.config's `cloud_repos`, or ''. */
export function cloudReposProblem(): string {
  const repos = listRepos().map((r) => r.name);
  const unknown = loadOwner().cloud_repos.filter((r) => !repos.includes(r));
  return unknown.length ? `\`cloud_repos\` names ${unknown.map((r) => `'${r}'`).join(' and ')}, with no repo note in ${path.join(workVault(), 'Repos')}` : '';
}

export function configReport(): string[] {
  const rows = settingsReport().map((s) => [s.key, s.value, s.from]);
  for (const p of listPacks()) rows.push([`pack ${p.name}`, packOn(p.name) ? 'on' : 'off', p.about]);
  for (const r of listRepos()) {
    const props = readNote(path.join(workVault(), 'Repos', `${r.name}.md`)).props;
    for (const k of ['folder', ...Object.keys(REPO_SETTINGS)]) if (shown(props[k])) rows.push([`${r.name}: ${k}`, shown(props[k]), `Repos\\${r.name}.md`]);
  }
  return rows.map(([key, value, from]) => `${key} = ${value}   (${from})`);
}

export function adoptOwner(args: Args): string[] {
  if (process.env.WST_ITEM || process.env.WST_STAGE || process.env.WST_RUN) throw new Refusal("wst adoptOwner is the owner's to run: it writes their settings and repo notes.");
  const from = path.resolve(flag(args, 'from') || '');
  const kept = path.join(from, 'owner.config');
  if (!flag(args, 'from') || !fs.existsSync(kept)) throw new Refusal('wst adoptOwner takes --from <folder>, a folder with an owner.config and a Repos folder (owners\\first-owner, say).');
  const text = fs.readFileSync(kept, 'utf8');
  const owner = parseOwner(text, kept);
  const dry = !!args['dry-run'];
  const to = ownerFile();
  const vault = process.env.WORKSTATION_WORK_VAULT || owner.folders.work_vault;
  if (!fs.existsSync(path.join(vault, 'Repos'))) throw new Refusal(`${kept}: \`folders.work_vault\` is ${vault}, which has no Repos folder.`);
  const out: string[] = [];
  // Writing a note asks where the vault is, which owner.config says, and on a machine new to it that isn't there yet.
  const vaultWas = process.env.WORKSTATION_WORK_VAULT;
  process.env.WORKSTATION_WORK_VAULT = vault;
  try { return withLock(() => {
    // The notes first: the kernel runs once owner.config is there, and then everything it needs is.
    const keptNotes = path.join(from, 'Repos');
    for (const f of fs.existsSync(keptNotes) ? fs.readdirSync(keptNotes).filter((x) => x.endsWith('.md')).sort() : []) {
      const file = path.join(vault, 'Repos', f);
      if (!fs.existsSync(file) || asString(readNote(file).props.fileClass) !== 'Repo') continue;
      const has = readNote(file).props;
      const gives = readNote(path.join(keptNotes, f)).props;
      // One that's there with nothing after it says nothing, as everywhere else.
      const add = Object.keys(REPO_SETTINGS).filter((k) => shown(gives[k]) && !shown(has[k]));
      if (add.length && !dry) setNoteProperties(file, Object.fromEntries(add.map((k) => [k, gives[k] as PropertyValue])));
      out.push(add.length ? `${dry ? 'would add' : 'added'} to Repos\\${f}: ${add.join(', ')}` : `Repos\\${f} has them all already`);
    }
    if (fs.existsSync(to)) {
      const has = parseOwner(fs.readFileSync(to, 'utf8'), to);
      // What the guard is to keep every session from, for an owner.config from before there was such a list. Nothing it has is changed.
      const raw = JSON.parse(fs.readFileSync(to, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown> & { folders: Record<string, unknown> };
      const add: string[] = [];
      if (!has.never_touch && owner.never_touch) { raw.never_touch = owner.never_touch; add.push('never_touch'); }
      if (raw.folders.vaults === undefined && owner.folders.vaults !== owner.folders.work_vault) { raw.folders.vaults = owner.folders.vaults; add.push('folders.vaults'); }
      if (add.length && !dry) {
        const now = JSON.stringify(raw, null, 2) + '\n';
        parseOwner(now, to);
        fs.writeFileSync(`${to}.new`, now);
        fs.renameSync(`${to}.new`, to);
      }
      out.push(add.length ? `${dry ? 'would add' : 'added'} to ${to}: ${add.join(', ')}` : `${to} is there already, and was left as it is`);
    } else {
      if (!dry) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, text);
      }
      out.push(`${dry ? 'would write' : 'wrote'} ${to}`);
    }
    return out;
  }); } finally {
    if (vaultWas === undefined) delete process.env.WORKSTATION_WORK_VAULT;
    else process.env.WORKSTATION_WORK_VAULT = vaultWas;
  }
}
