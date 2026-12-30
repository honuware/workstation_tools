// The work vault's notes, as the kernel reads them: work items, findings, projects, repos and
// Status.md (state.md). Plain reads; every write goes through state.ts under the lock.
import fs from 'node:fs';
import path from 'node:path';
import { workVault, worktreeRoot } from './paths.ts';
import { asBool, asList, asNumber, asString, getSection, linkTarget, readNote, setProperties, VaultError, writeText } from './vault.ts';
import type { Properties, PropertyValue } from './vault.ts';

export const ITEM_FOLDERS = ['Queued', 'Active', 'For you', 'Options', 'Completed'];
export const FINISHED = new Set(['completed', 'rejected', 'dropped', 'chosen', 'not-chosen']);
/** Statuses that hold no slot (Workflow.md § Transitions). */
export const HOLDS_NO_SLOT = new Set(['for-you', 'waiting-decision', 'waiting-options', 'waiting-choice', 'waiting-batch', 'option-ready', 'blocked']);

export interface Item {
  name: string;
  path: string;
  text: string;
  props: Properties;
}

function markdownFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...markdownFiles(full));
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** The work items, or only the ones whose note is called `named`: the other notes aren't read. */
export function listItems(vault = workVault(), named = ''): Item[] {
  const items: Item[] = [];
  for (const folder of ITEM_FOLDERS) {
    for (const file of markdownFiles(path.join(vault, folder))) {
      if (named && path.basename(file, '.md') !== named) continue;
      const note = readNote(file);
      if (asString(note.props.fileClass) === 'Work item') items.push({ name: note.name, path: file, text: note.text, props: note.props });
    }
  }
  return items;
}

export function getItem(name: string, vault = workVault()): Item {
  // Every wst call of a session looks up its own item, under the lock the others wait for (12/23).
  const found = name ? listItems(vault, name) : [];
  if (!found.length) throw new VaultError(`No work item called '${name}' in ${vault}.`);
  if (found.length > 1) throw new VaultError(`Two notes are called '${name}': ${found.map((f) => f.path).join(', ')}.`);
  return found[0];
}

export const prop = (item: { props: Properties }, key: string): string => asString(item.props[key]);
/**
 * An item's plan doc, to compare with another's: a note may spell the path with `/` or with `\\`. MB D1's said `\\` and
 * MB A2's `/`, so each one's closer took the other's phase for its own stage's change (12/24).
 */
export const docKey = (item: { props: Properties }): string => prop(item, 'doc').replace(/\\/g, '/').toLowerCase();
export const num = (item: { props: Properties }, key: string): number => asNumber(item.props[key]);
export const list = (item: { props: Properties }, key: string): string[] => asList(item.props[key]);

export function isFinished(item: Item): boolean {
  return FINISHED.has(prop(item, 'status'));
}

/**
 * The owner has signed it off: he ticked its `signed_off`, or it carries an app item's honuware commits (the kernel made
 * it, `signed_off_with`, carry.ts) and he ticked the app item's, which covers them. The kernel ticks his box only by the rule he gave it (signoff.ts).
 */
export function signedOff(item: { props: Properties }, items: Item[] = listItems()): boolean {
  if (asBool(item.props.signed_off)) return true;
  const app = linkTarget(item.props.signed_off_with);
  const it = app ? items.find((i) => i.name === app) : undefined;
  return !!it && asBool(it.props.signed_off);
}

/** How long an item may wait on a batch and still keep new items from starting: a batch is usually back in ten minutes. */
export const BATCH_TURN_MS = 60 * 60_000;

/** It has waited on a batch so long that new items no longer wait for it. */
export function waitsTooLong(item: Item, at: Date): boolean {
  return prop(item, 'status') === 'waiting-batch' && at.getTime() - new Date(prop(item, 'waiting_since')).getTime() >= BATCH_TURN_MS;
}

/** Workflow.md § Branch names: `Beta 12.4f` -> `beta-12.4f`. */
export function itemSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------- projects and repos

export interface Project {
  name: string;
  shortName: string;
  state: string;
  priority: string;
}

/** What a walkthrough is of: web pages, a desktop app, or nothing (a library). */
export type WalkthroughKind = 'website' | 'app' | 'none';
const kindOf = (v: string): WalkthroughKind | '' => (v === 'website' || v === 'app' || v === 'none' ? v : '');

/** An item's own `walkthrough`, else its repo's (Workflow.md § Stages). A website needs a port to serve it on. */
export function walkthroughOf(item: Item, repo: Repo): WalkthroughKind {
  const kind = kindOf(prop(item, 'walkthrough')) || repo.walkthrough;
  return kind === 'website' && !repo.ngServePort ? 'none' : kind;
}

export interface Repo {
  name: string;
  project: string;
  shortName: string;
  folder: string;
  main: string;
  gates: string;
  serverPort: number;
  ngServePort: number;
  /** What its items' walkthroughs are of, unless an item says otherwise. */
  walkthrough: WalkthroughKind;
  walkthroughPort: number;
  mailpitPort: number;
  mailpitWebPort: number;
  databasePrefix: string;
  migrations: string;
  liveSitePages: string[];
  /** Whether it runs for real somewhere (`production`); null when its note doesn't say. */
  production: boolean | null;
  slots: number;
  /** A library: its work is seen through the apps in `used_by` (libraries.ts, which says what the rest are). */
  library: boolean;
  usedBy: string[];
  /** How an app takes an unmerged branch of it; undefined for one whose apps wait for its merge. */
  unmerged?: { label: string; define: string; mount: string; variable: string; pinPattern: string; pinFiles: string };
  /** The Docker volume of each `linux_volumes` key (`volume_names`), without a slot's letter. */
  volumeNames: Record<string, string>;
  /** The environment variable that tells its programs which database server to use. */
  databaseHostVariable: string;
}

/** A repo note's `key=value` list. */
export function pairs(value: unknown): Record<string, string> {
  return Object.fromEntries(asList(value).map((v) => v.split(/=(.*)/s)).filter((p) => p.length > 1).map(([k, v]) => [k.trim(), v.trim()]));
}

function unmergedFrom(p: Properties): Repo['unmerged'] {
  const how = {
    label: asString(p.library_label), define: asString(p.unmerged_define), mount: asString(p.unmerged_mount), variable: asString(p.unmerged_variable),
    pinPattern: asString(p.pin_pattern), pinFiles: asString(p.pin_files),
  };
  return asBool(p.library) && Object.values(how).every(Boolean) ? how : undefined;
}

function notesOfClass(dir: string, fileClass: string): { name: string; props: Properties; text: string; path: string }[] {
  return markdownFiles(dir)
    .map((f) => readNote(f))
    .filter((n) => asString(n.props.fileClass) === fileClass);
}

export function listProjects(vault = workVault()): Project[] {
  return notesOfClass(path.join(vault, 'Projects'), 'Project').map((n) => ({
    name: n.name,
    shortName: asString(n.props.short_name),
    state: asString(n.props.state) || 'active',
    priority: asString(n.props.priority),
  }));
}

export function listRepos(vault = workVault()): Repo[] {
  return notesOfClass(path.join(vault, 'Repos'), 'Repo').map((n) => ({
    name: n.name,
    project: linkTarget(n.props.project),
    shortName: asString(n.props.short_name),
    folder: asString(n.props.folder),
    main: asString(n.props.main_branch) || 'master',
    gates: asString(n.props.gates),
    serverPort: asNumber(n.props.server_port),
    ngServePort: asNumber(n.props.ng_serve_port),
    walkthrough: kindOf(asString(n.props.walkthrough)) || (asNumber(n.props.ng_serve_port) ? 'website' : 'none'),
    walkthroughPort: asNumber(n.props.walkthrough_port),
    mailpitPort: asNumber(n.props.mailpit_port),
    mailpitWebPort: asNumber(n.props.mailpit_web_port),
    databasePrefix: asString(n.props.database_prefix),
    migrations: asString(n.props.migrations),
    liveSitePages: asList(n.props.live_site_pages),
    production: /^(true|false)$/.test(asString(n.props.production)) ? asBool(n.props.production) : null,
    slots: asNumber(n.props.slots, 2),
    library: asBool(n.props.library),
    usedBy: asList(n.props.used_by).map(linkTarget),
    unmerged: unmergedFrom(n.props),
    volumeNames: pairs(n.props.volume_names),
    databaseHostVariable: asString(n.props.database_host_variable),
  }));
}

export function getRepo(name: string, vault = workVault()): Repo {
  const r = listRepos(vault).find((x) => x.name === name);
  if (!r) throw new VaultError(`No repo note called '${name}' in ${path.join(vault, 'Repos')}.`);
  return r;
}

export function getProject(name: string, vault = workVault()): Project {
  const p = listProjects(vault).find((x) => x.name === name);
  if (!p) throw new VaultError(`No project note called '${name}' in ${path.join(vault, 'Projects')}.`);
  return p;
}

export interface SlotPlace {
  slot: string;
  folder: string;
  serverPort: number;
  ngServePort: number;
  walkthroughPort: number;
  mailpitPort: number;
  mailpitWebPort: number;
  database: string;
}

/**
 * Every slot letter. This machine's slots and its merge slot come first (a to e for knottyyoga's four); the
 * cloud slots' letters follow (f to m, in Hosts\cloud-<n>.md), each with its shadow folder here.
 */
export const SLOT_LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** Workflow.md § Slots and ports: slot a is index 1, b is 2. */
export function slotPlace(repo: Repo, slot: string): SlotPlace {
  const index = SLOT_LETTERS.indexOf(slot) + 1;
  if (slot.length !== 1 || index < 1) throw new VaultError(`A slot is a letter a to z, not '${slot}'.`);
  const plus = (base: number, step: number): number => (base ? base + step * index : 0);
  return {
    slot,
    folder: path.join(worktreeRoot(), repo.shortName, slot),
    serverPort: plus(repo.serverPort, 100),
    ngServePort: plus(repo.ngServePort, 10),
    walkthroughPort: plus(repo.walkthroughPort, 10),
    mailpitPort: plus(repo.mailpitPort, 10),
    mailpitWebPort: plus(repo.mailpitWebPort, 10),
    database: repo.databasePrefix ? `${repo.databasePrefix}_${slot}` : '',
  };
}

// ---------------------------------------------------------------- Status.md

export const statusPath = (vault = workVault()): string => path.join(vault, 'Status.md');

export function readStatus(vault = workVault()): Properties {
  const file = statusPath(vault);
  return fs.existsSync(file) ? readNote(file).props : {};
}

/** Sets Status.md's properties, making the note if it isn't there yet. Under the caller's lock. */
export function writeStatus(values: Record<string, PropertyValue>, vault = workVault()): void {
  const file = statusPath(vault);
  const before = fs.existsSync(file)
    ? readNote(file).text
    : '---\nfileClass: Status\n---\n# Status\n\nThe workflow\'s own state, written by the kernel (`workflow\\state.md`). The `Queue` view shows it.\n';
  writeText(file, setProperties(before, values), fs.existsSync(file) ? before : undefined);
}

// ---------------------------------------------------------------- findings

export const findingsDir = (vault = workVault()): string => path.join(vault, 'Findings');

export function listFindings(vault = workVault()): Item[] {
  return notesOfClass(findingsDir(vault), 'Finding').map((n) => ({ name: n.name, path: n.path, text: n.text, props: n.props }));
}

export function getFinding(name: string, vault = workVault()): Item {
  const f = listFindings(vault).find((x) => x.name === linkTarget(name));
  if (!f) throw new VaultError(`No finding called '${name}' in ${findingsDir(vault)}.`);
  return f;
}

/** A finding still stands in the way of the same fingerprint: open, waiting, or dropped by the owner. */
export function blocksFingerprint(finding: Item): boolean {
  const status = prop(finding, 'status');
  if (status === 'fixed' || status === 'done') return false;
  if (status === 'dropped' && prop(finding, 'decision').startsWith('dropped: did not reproduce')) return false;
  return true;
}

/** D18: a bug or security finding counts only once its replay reproduced it. */
export function findingCounts(finding: Item): boolean {
  const kind = prop(finding, 'kind');
  if (kind === 'bug' || kind === 'security') return prop(finding, 'reproduced') === 'reproduced';
  return true;
}

/** Unticked lines the owner wrote under `## Anything you'd like different?`, however many spaces he left after the box. */
export function openTweaks(item: Item): string[] {
  return (getSection(item.text, "Anything you'd like different?") ?? []).filter((l) => /^\s*- \[ \]\s+\S/.test(l));
}

/** The comparison note in For you\ for an item's options, and the letter the owner ticked in it (or ''). */
export function comparisonFor(name: string, vault = workVault()): { path: string; ticked: string } | null {
  for (const file of markdownFiles(path.join(vault, 'For you'))) {
    const note = readNote(file);
    if (asString(note.props.kind) !== 'comparison' || linkTarget(note.props.item) !== name) continue;
    const ticked = (getSection(note.text, 'Which one?') ?? []).map((l) => l.match(/^- \[x\] Option ([A-C])\b/i)).find(Boolean);
    return { path: file, ticked: ticked ? ticked[1].toUpperCase() : '' };
  }
  return null;
}
