// The owner's own details: `owner.config`, a JSON file in the state folder. Everything about one person's machine that
// the code used to say itself is here (the folders, how much of the machine a build may use, the test database, the
// packs), and what is about one repo is in its repo note. It has no npm package and imports nothing of the kernel's, so
// the scripts outside core\ (dev, streams, checks, packet, nightly) read the same file with it.
//
// There is no built-in value for a setting that matters: one that's missing or wrong stops the command with the
// setting's name and the file's path. It never falls back on what another owner has.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TestDatabase {
  /** The Docker network the Postgres that is always running is on. */
  network: string;
  /** Its container, and its name on that network. */
  container: string;
  host: string;
  /** The image a gate's own throwaway one is started from. */
  image: string;
}

export interface Owner {
  /** The file all of this is from. */
  file: string;
  name: string;
  /** `vaults`: the folder all the owner's vaults are in, else the work vault. */
  folders: { work_vault: string; repos: string; worktrees: string; vaults: string };
  machine: {
    /** The processors one build or gate may use. */
    cpus_per_build: number;
    /** Where the AWS Session Manager plugin is installed; '' without cloud hosts. */
    aws_session_plugin: string;
  };
  /** Undefined when no repo's gates use a shared Postgres. */
  test_database?: TestDatabase;
  /** What every slot's programs get in their environment besides PORT; `{database}` is the slot's own database. */
  slot_env: Record<string, string>;
  /** The repos a new cloud host gets a slot for. */
  cloud_repos: string[];
  /** The add-on packs that are on (packs\<name>); none unless they're named. */
  packs: string[];
  /** Which guard.md, state.md and session settings are in use: `general` (workflow\rules), or the first owner's own (rules.ts). */
  rules: 'general' | 'original';
  /** What no session may touch. Undefined when the file has none, and then `rules` can't be `general`. */
  never_touch?: NeverTouch;
}

/** What is the owner's own to protect: general rules in workflow\rules\guard.md refuse a command that names any of it. */
export interface NeverTouch {
  /** `https://shop.example`: that site and every name under it, as a web address. Anything else: refused wherever it's written. */
  addresses: string[];
  databases: string[];
  aws_profiles: string[];
  /** Whole paths: never read, and a command that names the file is refused. */
  files: string[];
  /** Settings a test helper may not set (`--key payment_token`). */
  secret_keys: string[];
  /** Environment variables that may only be given a `scratch-` value. */
  secret_variables: string[];
  /** Text a break-it or explore session may not write at all: how a live key begins, the payment provider's address. */
  breakit_words: string[];
}

export class OwnerError extends Error {}

/** The state folder: WORKSTATION_TOOLS_STATE, else workstation_tools in the machine's own place for such things. */
export function stateFolder(): string {
  if (process.env.WORKSTATION_TOOLS_STATE) return process.env.WORKSTATION_TOOLS_STATE;
  return path.join(process.env.LOCALAPPDATA || os.homedir(), 'workstation_tools');
}

/** WST_OWNER_CONFIG names another file, for a test or a look at one that isn't in use yet. */
export const ownerFile = (): string => process.env.WST_OWNER_CONFIG || path.join(stateFolder(), 'owner.config');

type Kind = 'text' | 'folder' | 'count' | 'texts' | 'map' | 'rules' | 'addresses' | 'names' | 'files' | 'words';
interface Setting { key: string; kind: Kind; needed: boolean; what: string }

/** Every setting, in the order `wst config` prints them. */
export const SETTINGS: Setting[] = [
  { key: 'name', kind: 'text', needed: true, what: "the owner's name" },
  { key: 'folders.work_vault', kind: 'folder', needed: true, what: 'the Obsidian vault with the work items and the repo notes' },
  { key: 'folders.repos', kind: 'folder', needed: true, what: "the folder the owner's own checkouts are in" },
  { key: 'folders.worktrees', kind: 'folder', needed: true, what: "the folder the slots' worktrees are made in" },
  { key: 'folders.vaults', kind: 'folder', needed: false, what: "the folder all of the owner's vaults are in; without it, only the work vault is kept from the sessions that may write in none" },
  { key: 'machine.cpus_per_build', kind: 'count', needed: true, what: 'the processors one build or gate may use' },
  { key: 'machine.aws_session_plugin', kind: 'folder', needed: false, what: "where the AWS Session Manager plugin is installed (cloud hosts only)" },
  { key: 'test_database.network', kind: 'text', needed: false, what: 'the Docker network of the Postgres that is always running' },
  { key: 'test_database.container', kind: 'text', needed: false, what: "that Postgres' container" },
  { key: 'test_database.host', kind: 'text', needed: false, what: 'its name on that network' },
  { key: 'test_database.image', kind: 'text', needed: false, what: "the image a gate's own test database is started from" },
  { key: 'slot_env', kind: 'map', needed: false, what: "what every slot's programs get in their environment" },
  { key: 'cloud_repos', kind: 'texts', needed: false, what: 'the repos a new cloud host gets a slot for' },
  { key: 'packs', kind: 'texts', needed: false, what: 'the add-on packs that are on' },
  { key: 'rules', kind: 'rules', needed: false, what: 'which guard, state.md and session settings are in use' },
  { key: 'never_touch.addresses', kind: 'addresses', needed: false, what: 'addresses no session may reach: production, live payments, real mail' },
  { key: 'never_touch.databases', kind: 'names', needed: false, what: "the owner's own databases" },
  { key: 'never_touch.aws_profiles', kind: 'names', needed: false, what: 'AWS profiles nothing here may use' },
  { key: 'never_touch.files', kind: 'files', needed: false, what: 'files no session may read' },
  { key: 'never_touch.secret_keys', kind: 'names', needed: false, what: 'settings no session may set' },
  { key: 'never_touch.secret_variables', kind: 'names', needed: false, what: 'environment variables that may only hold a scratch- value' },
  { key: 'never_touch.breakit_words', kind: 'words', needed: false, what: 'text a break-it session may not write' },
];

/** An absolute path on either kind of machine: a host's copy of the file is read on Linux and written on Windows. */
const isAbsolute = (p: string): boolean => /^([A-Za-z]:[\\/]|\\\\|\/)/.test(p);
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What each entry of a list must be. A typo in one of these would protect nothing, so it stops the file from being read. */
const EACH = {
  addresses: [(x: string) => /^(https?:\/\/)?[A-Za-z0-9]([A-Za-z0-9.:-]*[A-Za-z0-9])?$/.test(x), 'an address: a name or a number, with or without https:// before it, and nothing after it'],
  names: [(x: string) => /^[\w.-]+$/.test(x), 'a name of letters, digits, _, - and .'],
  files: [(x: string) => isAbsolute(x) && !/[()[\]{}*?!]/.test(x) && !/[\\/]$/.test(x), 'the whole path of a file, without any of ()[]{}*?!'],
  words: [(x: string) => /^\S{4,}$/.test(x), 'a text of four characters or more, without a space'],
} as const satisfies Record<string, readonly [(x: string) => boolean, string]>;

/** What's wrong with a setting's value, or ''. */
function wrong(kind: Kind, v: unknown): string {
  if (kind === 'count') return Number.isInteger(v) && (v as number) >= 1 ? '' : 'must be a whole number, 1 or more';
  if (kind === 'texts') return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? '' : 'must be a list of names';
  if (kind === 'rules') return v === 'general' || v === 'original' ? '' : 'must be `general` or `original`';
  if (kind in EACH) {
    const [ok, what] = EACH[kind as keyof typeof EACH];
    if (!Array.isArray(v)) return `must be a list, [] when there are none`;
    const bad = v.find((x) => typeof x !== 'string' || !ok(x));
    return bad === undefined ? '' : `has ${JSON.stringify(bad)}, which isn't ${what}`;
  }
  if (kind === 'map') return isMap(v) && Object.values(v).every((x) => typeof x === 'string') ? '' : 'must be names, each with a text value';
  if (typeof v !== 'string' || !v.trim()) return 'must be a text that isn\'t empty';
  return kind === 'folder' && !isAbsolute(v) ? `must be a whole path, not '${v}'` : '';
}

const valueAt = (from: Record<string, unknown>, key: string): unknown => key.split('.').reduce<unknown>((at, k) => (isMap(at) ? at[k] : undefined), from);

/** The settings in a file's text. Every problem is in the one message, each naming its setting. */
export function parseOwner(text: string, file: string): Owner {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new OwnerError(`${file} can't be read: it isn't valid JSON (${(e as Error).message}).`);
  }
  if (!isMap(raw)) throw new OwnerError(`${file} can't be read: it must be one { … } of settings.`);
  const problems: string[] = [];
  const known = new Set(SETTINGS.map((s) => s.key));
  const groups = new Set(SETTINGS.filter((s) => s.key.includes('.')).map((s) => s.key.split('.')[0]));
  for (const [k, v] of Object.entries(raw)) {
    if (known.has(k)) continue;
    if (!groups.has(k)) problems.push(`\`${k}\` isn't a setting`);
    else if (!isMap(v)) problems.push(`\`${k}\` must be a { … } of settings`);
    else for (const inner of Object.keys(v)) if (!known.has(`${k}.${inner}`)) problems.push(`\`${k}.${inner}\` isn't a setting`);
  }
  for (const s of SETTINGS) {
    const v = valueAt(raw, s.key);
    if (v === undefined) {
      if (s.needed) problems.push(`\`${s.key}\` is missing (${s.what})`);
      // A test database is all of its settings or none, and so is what no session may touch: a list left out is a list nobody thought of.
      else if (GROUPS_WHOLE.some((g) => s.key.startsWith(`${g}.`) && raw[g] !== undefined)) problems.push(`\`${s.key}\` is missing (${s.what})`);
      continue;
    }
    const why = wrong(s.kind, v);
    if (why) problems.push(`\`${s.key}\` ${why}`);
  }
  if (raw.rules === 'general' && raw.never_touch === undefined) problems.push('`never_touch` is missing, and `rules` is `general`: the guard refuses everything until it knows what is yours to protect');
  if (problems.length) throw new OwnerError(`${file}: ${problems.join('; ')}.`);
  const at = <T>(key: string, none: T): T => (valueAt(raw as Record<string, unknown>, key) as T | undefined) ?? none;
  return {
    file,
    name: at('name', ''),
    folders: { work_vault: at('folders.work_vault', ''), repos: at('folders.repos', ''), worktrees: at('folders.worktrees', ''), vaults: at('folders.vaults', at('folders.work_vault', '')) },
    machine: { cpus_per_build: at('machine.cpus_per_build', 0), aws_session_plugin: at('machine.aws_session_plugin', '') },
    ...(raw.test_database !== undefined ? { test_database: raw.test_database as TestDatabase } : {}),
    slot_env: at('slot_env', {}),
    cloud_repos: at('cloud_repos', []),
    packs: at('packs', []),
    rules: at<Owner['rules']>('rules', 'original'),
    ...(raw.never_touch !== undefined ? { never_touch: raw.never_touch as NeverTouch } : {}),
  };
}

/** Settings that are given together or not at all. */
const GROUPS_WHOLE = ['test_database', 'never_touch'];

let cache: { file: string; stamp: string; owner: Owner } | null = null;

/** The owner's settings. Read once for each version of the file. */
export function loadOwner(): Owner {
  const file = ownerFile();
  let stamp: string;
  try {
    const s = fs.statSync(file);
    stamp = `${s.mtimeMs} ${s.size}`;
  } catch {
    throw new OwnerError(`There is no ${file}: it holds the owner's settings (\`name\`, \`folders\`, \`machine\` and the rest), and nothing runs without it. README.md § owner.config says how to make one.`);
  }
  if (cache?.file === file && cache.stamp === stamp) return cache.owner;
  const owner = parseOwner(fs.readFileSync(file, 'utf8'), file);
  cache = { file, stamp, owner };
  return owner;
}

/** The test database, for what can't go on without one. */
export function testDatabase(): TestDatabase {
  const owner = loadOwner();
  if (!owner.test_database) throw new OwnerError(`${owner.file}: \`test_database\` is missing, and this needs the Postgres it describes.`);
  return owner.test_database;
}

/** The environment variables that take a setting's place for one process (a test, a dry run, a cloud host's session). */
export const OVERRIDES: Record<string, string> = { 'folders.work_vault': 'WORKSTATION_WORK_VAULT', 'folders.worktrees': 'WORKSTATION_WORKTREE_ROOT' };

export const workVaultFolder = (): string => process.env.WORKSTATION_WORK_VAULT || loadOwner().folders.work_vault;
export const worktreesFolder = (): string => process.env.WORKSTATION_WORKTREE_ROOT || loadOwner().folders.worktrees;
export const reposFolder = (): string => loadOwner().folders.repos;

/** Whether the rules for any owner are the ones in use. */
export const generalRules = (): boolean => loadOwner().rules === 'general';

/** The AWS profiles nothing here may use: the owner's own list, and the CLI's default, which could be any account. */
export const refusedProfiles = (): string[] => [...(loadOwner().never_touch?.aws_profiles ?? []), 'default'];

/** What the prompts and the notes call the owner. */
export const ownerName = (): string => loadOwner().name;

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A note's line that is the owner's own answer: their name and a dash (`Robin- not at checkout`), with or without a bullet. '' for any other line. */
export const ownersLine = (line: string): string => line.match(new RegExp(`^\\s*(?:- )?(${escaped(ownerName())}-.+)$`))?.[1] ?? '';

/** A reason that says an item waits for the owner, by name or as the owner. */
export const waitsForOwner = (reason: string): boolean => new RegExp(`^waits for (the owner|${escaped(ownerName())})(?!\\w)`, 'i').test(reason);

/** Each setting with its value and where it came from, for `wst config`. */
export function settingsReport(): { key: string; value: string; from: string }[] {
  const owner = loadOwner() as unknown as Record<string, unknown>;
  const show = (v: unknown): string => (Array.isArray(v) ? v.join(', ') : isMap(v) ? Object.entries(v).map(([k, x]) => `${k}=${String(x)}`).join(', ') : String(v ?? '')) || '(none)';
  const raw = JSON.parse(fs.readFileSync(ownerFile(), 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  return [
    { key: 'the state folder', value: stateFolder(), from: process.env.WORKSTATION_TOOLS_STATE ? 'WORKSTATION_TOOLS_STATE' : process.env.LOCALAPPDATA ? 'LOCALAPPDATA' : 'the home folder' },
    ...SETTINGS.map((s) => {
      const variable = OVERRIDES[s.key];
      if (variable && process.env[variable]) return { key: s.key, value: process.env[variable]!, from: variable };
      return { key: s.key, value: show(valueAt(owner, s.key)), from: valueAt(raw, s.key) === undefined ? 'not set' : ownerFile() };
    }),
  ];
}
