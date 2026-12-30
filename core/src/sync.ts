// A cloud slot's files and git, between this machine and its host (the cloud design §3.2.3, §4.3, §4.6).
//
// pushDown, at dispatch: workstation_tools to the host's copy when its commit differs; the main branch, the item's
// branch and the slot's HEAD to the host's clone, which is then put where the shadow is; the stage's vault files,
// the whole run folder, the item's media (no videos) and the repo's Linux baselines; the slot's stream.json with
// the host's paths.
//
// pullUp, before each forwarded call and when the session ends: one bundle (new run-folder and media files, and
// the clone's HEAD and status, and in co-dev the library clone's branches); a fetch when HEAD moved; the branch moved here by compare-and-swap (never when it
// moved here meanwhile: the item is blocked); the shadow reset to it; then the note and plan doc merged three ways
// with the copy last synced (`<run>\sync\`, and for the plan doc, which a host's sessions share, one per host). A clash writes nothing, keeps the host's copy beside the base and
// blocks the item. syncTexts runs the same merge after a call, for what the kernel wrote meanwhile.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, isAncestor, revParse } from './git.ts';
import { HostUnreachable, gitSshCommand, isHome, lostConnection, machineLimits, mapText, ownerSentFile, runHost, runToFiles, ssh, toLocal, toRemote, withSessionManagerPlugin } from './hosts.ts';
import type { Host } from './hosts.ts';
import { getFinding, getItem, getProject, getRepo, itemSlug, list, listItems, prop, slotPlace } from './items.ts';
import { needLibraryOf } from './libraries.ts';
import type { CoDevLibrary } from './libraries.ts';
import type { Item } from './items.ts';
import { loadOwner, ownerFile } from './owner.ts';
import { stateDir, toolsDir, workVault, worktreeRoot } from './paths.ts';
import { remoteBundle, remoteGet, remoteGetWithCpus, remoteHas, remotePut } from './remote.ts';
import { blockItem } from './state.ts';
import type { FileMark, SentFile } from './remote.ts';
import { linkTarget, readText, withLock, writeText } from './vault.ts';

const ZERO = '0'.repeat(40);

// ---------------------------------------------------------------- what each stage gets (design 4.6.1)

export interface StageFiles {
  /** The item's note: not for the stages whose settings deny reading the work vault (review, break-it, explore). */
  note: boolean;
  /** The plan doc: every stage (the Knotty Yoga vault is readable by all of them). */
  doc: boolean;
  /** `media\<item>` and `media\Baselines-linux\<repo>` with its seen.md: the stages that walk the site. The others that get the note get the folder's own `.md` reports. */
  media: boolean;
  /** The note of the item an option is of. */
  parent: boolean;
}

const NO_NOTE = new Set(['review', 'breakit', 'breakit-review', 'explore']);
const MEDIA = new Set(['walkthrough', 'tweaks', 'breakit-fix', 'design-fix']);

/** The vault files a stage's session gets on the host. The prompts' names for any other file are tested against this. */
export function stageFiles(stage: string): StageFiles {
  return { note: !NO_NOTE.has(stage), doc: true, media: MEDIA.has(stage), parent: stage === 'option' };
}

/** Never sent down with the item's media: recordings and raw frames (they come back once, at the end). */
const HEAVY = ['\\.(mp4|webm|mkv|mov)$', '(^|/)frames/'];
/**
 * Not brought back until the session has ended: the raw videos. The finished recording (walkthrough.mp4, 1 to 3 MB)
 * comes with the rest: submitWalkthrough checks it's there while the session still runs, and refused a finished
 * walkthrough for it (12/22, the suggested add-on's fix, which then came to the owner as blocked).
 */
const LATE = ['\\.(webm|mkv|mov)$', '(^|/)(frames|raw)/'];
/** The kernel's own files in a run folder: never taken back from the host, whatever their times say. */
const KERNEL_OWNED = ['^(wst|hooks|verdicts|kernel-writes)\\.jsonl$', '^(session|end|command|start|runner|forward|placeholders)\\.json$', '^session\\.(jsonl|stderr\\.txt)$', '^start-(note|doc)\\.md$', '^prompt(-resume-\\d+)?\\.md$', '^sync/', '^forward/', '^forward\\.log$', '^evidence/', '^long/'];

// ---------------------------------------------------------------- the run's sync state

export interface SyncTarget { run: string; host: Host; shadow: string; item: string; stage: string }

/** `library`: co-dev only, the library clone's branches as they were when the stage went down. */
interface SyncState { tips: Record<string, string>; head: string; library?: Record<string, string> }

const syncDir = (run: string): string => path.join(run, 'sync');
function readState(run: string): SyncState {
  try {
    return { tips: {}, head: '', ...JSON.parse(fs.readFileSync(path.join(syncDir(run), 'state.json'), 'utf8')) };
  } catch {
    return { tips: {}, head: '' };
  }
}
function writeState(run: string, s: SyncState): void {
  fs.mkdirSync(syncDir(run), { recursive: true });
  fs.writeFileSync(path.join(syncDir(run), 'state.json'), JSON.stringify(s, null, 2));
}

export class SyncRefusal extends Error {}

const cloneOf = (t: SyncTarget): string => toRemote(t.host, t.shadow);
const url = (host: Host, folder: string): string => `${host.ssh}:${folder}`;
const gitEnv = (): NodeJS.ProcessEnv => ({ ...withSessionManagerPlugin(), GIT_SSH_COMMAND: gitSshCommand(), GIT_TERMINAL_PROMPT: '0' });

/**
 * How long git here may take with a host, try by try: a push or a fetch is seconds, but a new clone's first push takes
 * minutes, so the second try has longer. On 12/23 a push of one commit hung after the host had closed its side, and
 * with the one 30-minute limit there was, every tick waited behind it for 14 minutes until its ssh was ended by hand.
 */
const GIT_TRIES_MS = [3 * 60_000, 15 * 60_000];

/** git here, across to a host. One that hangs is tried again: each names its commits and refs, so twice does no harm. */
export function gitHere(cwd: string, args: string[], tries = GIT_TRIES_MS): { code: number; out: string } {
  for (const [n, timeout] of tries.entries()) {
    const r = runToFiles('git', args, { cwd, env: gitEnv(), timeout });
    const hung = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    if (hung && n < tries.length - 1) continue;
    const said = `${r.stdout.toString('utf8')}${r.stderr.toString('utf8')}`.trim();
    return { code: r.status ?? 1, out: hung ? `${said}${said ? '\n' : ''}git ${args[0]} gave up after ${Math.round(timeout / 1000)} s, ${tries.length} times.` : said };
  }
  throw new Error('gitHere needs a time for each try.');
}

/** git in a folder on the host, over ssh. */
function gitThere(host: Host, folder: string, args: string[]): { code: number; out: string } {
  const r = ssh(host, ['git', '-C', folder, ...args], { timeoutMs: 10 * 60_000 });
  if (lostConnection(r.code)) throw new HostUnreachable(`${host.name} didn't answer (ssh exited ${r.code}).`);
  return { code: r.code, out: `${r.stdout}${r.stderr}`.trim() };
}

/** The host's refs, by name (`git ls-remote` through the same ssh). */
function remoteRefs(t: SyncTarget, folder: string): Map<string, string> {
  const r = gitHere(t.shadow, ['ls-remote', url(t.host, folder)], [60_000, 5 * 60_000]);
  if (r.code !== 0) throw new Error(`git ls-remote on ${t.host.name}:${folder} failed: ${r.out}`);
  return new Map(r.out.split(/\r?\n/).map((l) => l.split(/\s+/)).filter((p) => p.length === 2).map(([sha, ref]) => [ref, sha]));
}

// ---------------------------------------------------------------- files down

function fileEntry(local: string, host: Host): SentFile {
  const st = fs.statSync(local);
  return { path: toRemote(host, local), data: fs.readFileSync(local).toString('base64'), mtimeMs: Math.round(st.mtimeMs) };
}

/** Every file under a folder here, skipping paths (relative, with `/`) that match. */
function filesUnder(folder: string, skip: string[] = []): string[] {
  const res = skip.map((s) => new RegExp(s));
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(folder, full).replace(/\\/g, '/');
      if (res.some((r) => r.test(rel) || r.test(rel + '/'))) continue;
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(full);
    }
  };
  walk(folder);
  return out;
}

const mediaDir = (item: string): string => path.join(workVault(), 'media', item);
const baselinesDir = (repo: string): string => path.join(workVault(), 'media', 'Baselines-linux', repo);

/** The note and doc this target syncs, with their base copies in `<run>\sync\`. */
function texts(t: SyncTarget, item: Item): { kind: 'note' | 'doc'; local: string; base: string }[] {
  const f = stageFiles(t.stage);
  const out: { kind: 'note' | 'doc'; local: string; base: string }[] = [];
  if (f.note) out.push({ kind: 'note', local: item.path, base: path.join(syncDir(t.run), 'note-base.md') });
  const doc = prop(item, 'doc');
  if (f.doc && doc && fs.existsSync(doc)) out.push({ kind: 'doc', local: doc, base: path.join(syncDir(t.run), 'doc-base.md') });
  return out;
}

/**
 * The plan doc as this machine and the host last both had it. A host has one copy of a doc for all its sessions, so
 * this is the host's, not a run's: with a base per run, one session's sync took half of another's edit home, and the
 * other half then clashed with it (12/23: VAMP 31 was blocked over Phase 23, which VAMP 23 was writing beside it).
 */
const hostDocBase = (host: Host, doc: string): string =>
  path.join(stateDir(), 'cloud', 'docs', host.name, `${createHash('sha256').update(path.resolve(doc).toLowerCase()).digest('hex').slice(0, 12)}.md`);

type SyncedText = ReturnType<typeof texts>[number];

/** The copy both sides started from: the host's own for a doc, unless this run's is newer (a sync by an older kernel). */
function readBase(t: SyncTarget, x: SyncedText): string {
  const shared = hostDocBase(t.host, x.local);
  if (x.kind !== 'doc' || !fs.existsSync(shared)) return readText(x.base);
  return fs.existsSync(x.base) && fs.statSync(x.base).mtimeMs > fs.statSync(shared).mtimeMs ? readText(x.base) : readText(shared);
}

function writeBase(t: SyncTarget, x: SyncedText, text: string): void {
  fs.mkdirSync(path.dirname(x.base), { recursive: true });
  fs.writeFileSync(x.base, text);
  if (x.kind !== 'doc') return;
  const shared = hostDocBase(t.host, x.local);
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  fs.writeFileSync(shared, text);
}

/** Whether another item's session on this host, not ended yet, works from the same plan doc. */
function docInUse(t: SyncTarget, doc: string): boolean {
  const same = path.resolve(doc).toLowerCase();
  return listItems().some((i) => {
    const run = prop(i, 'run');
    return i.name !== t.item && !!run && !!prop(i, 'doc') && path.resolve(prop(i, 'doc')).toLowerCase() === same
      && !fs.existsSync(path.join(run, 'end.json')) && runHost(run)?.name === t.host.name;
  });
}

/** The folders an unfinished item's note moves through: where an older copy of it can be left on a host. */
const NOTE_FOLDERS = ['Queued', 'Active', 'For you'];

/**
 * The notes of the items this one waits for, as they are now, and the host's copies to remove. A host otherwise has
 * only what those items' own stages left there: a build read that a fix "waits for its review" there 16 minutes after
 * it had merged, and stopped for it (12/24: Video W22). One whose own session may be writing there is left alone.
 */
function neededNotes(t: SyncTarget, item: Item): { send: string[]; stale: string[] } {
  const send: string[] = [];
  const stale: string[] = [];
  if (!stageFiles(t.stage).note) return { send, stale };
  const needed = new Set(list(item, 'depends_on').map(linkTarget));
  for (const i of listItems()) {
    if (!needed.has(i.name) || i.name === t.item) continue;
    const run = prop(i, 'run');
    const running = !!run && fs.existsSync(run) && !fs.existsSync(path.join(run, 'end.json'));
    if (running && (!fs.existsSync(path.join(run, 'session.json')) || runHost(run)?.name === t.host.name)) continue;
    send.push(i.path);
    stale.push(...NOTE_FOLDERS.map((f) => path.join(workVault(), f, path.basename(i.path))).filter((p) => path.resolve(p) !== path.resolve(i.path)));
  }
  return { send, stale };
}

/** The files that go down at dispatch (design 4.6.1), by their paths here. */
export function filesDown(t: SyncTarget, item: Item): string[] {
  const f = stageFiles(t.stage);
  const out = texts(t, item).map((x) => x.local);
  if (f.parent && prop(item, 'option_of')) {
    const parent = path.join(path.dirname(item.path), `${linkTarget(item.props.option_of)}.md`);
    try {
      out.push(getItem(linkTarget(item.props.option_of)).path);
    } catch {
      if (fs.existsSync(parent)) out.push(parent);
    }
  }
  // An item made from a finding: the finding is its plan, and its replay script (often in another item's media) its test.
  if (f.note && prop(item, 'finding')) {
    try {
      const finding = getFinding(prop(item, 'finding'));
      out.push(finding.path);
      const script = prop(finding, 'replay_script');
      const local = script ? path.join(workVault(), ...script.split(/[\\/]/)) : '';
      if (local && fs.existsSync(local) && fs.statSync(local).isFile()) out.push(local);
    } catch {
      /* the finding was renamed: the stage says so */
    }
  }
  out.push(...filesUnder(t.run, ['^sync/', '^forward/']));
  if (f.media) {
    out.push(...filesUnder(mediaDir(t.item), HEAVY));
    const repo = linkTarget(item.props.repo);
    out.push(...filesUnder(baselinesDir(repo)));
    const seen = path.join(workVault(), 'media', 'Baselines-linux', 'seen.md');
    if (fs.existsSync(seen)) out.push(seen);
  } else if (f.note) {
    // The reports filed beside the item, which its note names: Helpdesk 7's build was told to read live-run-2.md,
    // didn't have it, and had to guess at the answers in it (12/23). Not the screenshots.
    out.push(...filesUnder(mediaDir(t.item)).filter((l) => path.dirname(l) === mediaDir(t.item) && l.endsWith('.md')));
  }
  return out;
}

/** Below this many bytes in all, asking the host what it has costs more than sending everything. */
const ASK_FROM_BYTES = 1024 * 1024;

/**
 * Sends files here to their places on the host, in parts of about 32 MB. Bytes the host has already, or that an
 * earlier file of the same call brought, don't go again: a design fix sent 189 MB of screenshots over the home line,
 * most of them the same pictures in run-1, run-2 and run-3, and held wst's lock for five minutes (12/22).
 */
export function sendFiles(host: Host, locals: string[], onSent?: (f: SentFile) => void): number {
  let part: SentFile[] = [];
  let size = 0;
  let sent = 0;
  const marks = new Map<string, FileMark>();
  if (locals.reduce((sum, l) => sum + fs.statSync(l).size, 0) >= ASK_FROM_BYTES) {
    for (const l of locals) {
      const bytes = fs.readFileSync(l);
      marks.set(l, { path: toRemote(host, l), size: bytes.length, sha: createHash('sha256').update(bytes).digest('hex') });
    }
  }
  const there = remoteHas(host, [...marks.values()]);
  /** By their hash, a path on the host that holds those bytes. */
  const held = new Map([...marks.values()].filter((m) => there.has(m.path)).map((m) => [m.sha, m.path]));
  for (const local of locals) {
    const mark = marks.get(local);
    const copyOf = mark && (there.has(mark.path) ? mark.path : held.get(mark.sha));
    const e: SentFile = copyOf ? { path: mark.path, data: null, copyOf, mtimeMs: Math.round(fs.statSync(local).mtimeMs) } : fileEntry(local, host);
    if (mark && !copyOf) {
      // A file written since it was hashed goes as it is now, and nothing is copied from it.
      const sha = createHash('sha256').update(Buffer.from(e.data!, 'base64')).digest('hex');
      if (sha === mark.sha) held.set(sha, mark.path);
    }
    onSent?.(e);
    part.push(e);
    size += e.data?.length ?? 0;
    if (size > 32 * 1024 * 1024) {
      remotePut(host, part);
      sent += part.length;
      part = [];
      size = 0;
    }
  }
  remotePut(host, part);
  return sent + part.length;
}

// ---------------------------------------------------------------- git down

/** workstation_tools on the host at this machine's commit: its copy's kernel and shim always match the kernel here. */
export function pushTools(host: Host): string {
  const here = revParse(toolsDir(), 'HEAD');
  const folder = toRemote(host, toolsDir());
  const there = gitThere(host, folder, ['rev-parse', 'HEAD']);
  if (there.code === 0 && there.out.trim() === here) {
    pushOwner(host, true);
    return '';
  }
  const r = gitHere(toolsDir(), ['push', '--quiet', url(host, folder), `+${here}:refs/heads/master`]);
  if (r.code !== 0) throw new Error(`workstation_tools didn't reach ${host.name}: ${r.out}`);
  // After it: a new machine takes files through the workstation_tools it was just sent.
  pushOwner(host, false);
  return here;
}

/** owner.config as a host has it: the same settings, with the folders it keeps things in there. */
export function ownerOnHost(host: Host): string {
  const owner = JSON.parse(readText(ownerFile())) as { folders: Record<string, string>; machine: Record<string, unknown> };
  // The plugin is for reaching a host from here.
  const { aws_session_plugin: _plugin, ...machine } = owner.machine;
  return JSON.stringify({ ...owner, folders: { work_vault: toRemote(host, workVault()), ...(owner.folders.vaults ? { vaults: `${host.root.replace(/\/+$/, '')}/Obsidian` } : {}), repos: `${host.root.replace(/\/+$/, '')}/repos`, worktrees: toRemote(host, worktreeRoot()) }, machine }, null, 2) + '\n';
}

/** Sends it when it isn't what the host was last sent, or its workstation_tools isn't this one (a new machine has neither). */
function pushOwner(host: Host, toolsThere: boolean): void {
  loadOwner();
  const text = ownerOnHost(host);
  const mark = ownerSentFile(host.name);
  const sha = createHash('sha256').update(text).digest('hex');
  if (toolsThere && fs.existsSync(mark) && readText(mark).trim() === sha) return;
  remotePut(host, [{ path: `${toRemote(host, stateDir())}/owner.config`, data: Buffer.from(text).toString('base64') }]);
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, sha + '\n');
}

/**
 * The main branch, the item's branch and the slot's HEAD to the host's clone, which is then put on the branch
 * (or on the HEAD, detached, before the build makes the branch). A ref the host has at a commit this machine has
 * never seen is the host's own work: nothing is overwritten, and the dispatch is refused.
 */
export function pushGit(t: SyncTarget, branch: string, main: string, base?: { branch: string; commit: string }, also: string[] = []): SyncState {
  const clone = cloneOf(t);
  const state = readState(t.run);
  const head = revParse(t.shadow, 'HEAD');
  const tip = branch ? revParse(t.shadow, `refs/heads/${branch}`) : '';
  if (gitThere(t.host, clone, ['rev-parse', '--git-dir']).code !== 0) {
    const made = ssh(t.host, ['git', 'init', '--quiet', '-b', main, clone]);
    if (made.code !== 0) throw new Error(`${t.host.name} has no clone at ${clone}, and one couldn't be made: ${made.stderr.trim()}`);
    gitThere(t.host, clone, ['config', 'receive.denyCurrentBranch', 'updateInstead']);
    gitThere(t.host, clone, ['config', 'core.autocrlf', 'false']);
  }
  const refs = remoteRefs(t, clone);
  const want: [string, string][] = [[`refs/heads/${main}`, revParse(t.shadow, `refs/heads/${main}`)], ['refs/wst/head', head]];
  if (tip) want.push([`refs/heads/${branch}`, tip]);
  // A stacked item's base (12/22: a build on the cloud found its base commit missing there, and couldn't start).
  if (base?.branch && base.branch !== main && base.branch !== branch) {
    const baseTip = revParse(t.shadow, `refs/heads/${base.branch}`);
    if (baseTip) want.push([`refs/heads/${base.branch}`, baseTip]);
  }
  if (base?.commit && git(t.shadow, 'cat-file', '-e', `${base.commit}^{commit}`).code === 0) want.push(['refs/wst/base', base.commit]);
  for (const b of also) want.push([`refs/heads/${b}`, revParse(t.shadow, `refs/heads/${b}`)]);
  const unseen = want.filter(([ref]) => refs.get(ref) && refs.get(ref) !== want.find((w) => w[0] === ref)![1] && git(t.shadow, 'cat-file', '-e', `${refs.get(ref)}^{commit}`).code !== 0 && !ref.startsWith('refs/wst/'));
  if (unseen.length) throw new SyncRefusal(`${t.host.name}'s clone has ${unseen.map(([r]) => r.replace('refs/heads/', '')).join(' and ')} at a commit this machine hasn't got: work there that never came back. Nothing was pushed.`);
  const moves = want.filter(([ref, sha]) => sha && refs.get(ref) !== sha).map(([ref, sha]) => `+${sha}:${ref}`);
  if (moves.length) {
    const r = gitHere(t.shadow, ['push', '--quiet', url(t.host, clone), ...moves]);
    if (r.code !== 0) throw new SyncRefusal(`The slot's branches didn't reach ${t.host.name}: ${r.out}`);
  }
  const at = gitThere(t.host, clone, ['symbolic-ref', '--short', '-q', 'HEAD']).out.trim();
  const atHead = gitThere(t.host, clone, ['rev-parse', 'HEAD']).out.trim();
  const onBranch = !!tip && git(t.shadow, 'symbolic-ref', '--short', '-q', 'HEAD').stdout.trim() === branch;
  if (onBranch ? at !== branch || atHead !== tip : at !== '' || atHead !== head) {
    const r = onBranch ? gitThere(t.host, clone, ['checkout', '--quiet', branch]) : gitThere(t.host, clone, ['checkout', '--quiet', '--detach', head]);
    if (r.code !== 0) throw new SyncRefusal(`${t.host.name}'s clone couldn't be put on ${onBranch ? branch : head.slice(0, 7)}: ${r.out}`);
  }
  if (tip) state.tips[branch] = tip;
  state.head = head;
  writeState(t.run, state);
  return state;
}

/** The library's slot of the same letter: its shadow here (state.ts placeLibrary put it on the item's honuware branch). */
const libraryTarget = (t: SyncTarget, library: CoDevLibrary): SyncTarget => ({ ...t, shadow: slotPlace(library, path.basename(t.shadow)).folder });

/**
 * Co-dev: the library's clone on the host where its shadow is, detached on the item's honuware branch, with the
 * item's own honuware branches (carry.ts: a break-it fix's, say), so a later stage can go on with one. The host's
 * other branches are noted as they are: takeLibrary brings back only what the session makes or moves.
 */
export function pushLibrary(t: SyncTarget, item: Item): void {
  const library = needLibraryOf(linkTarget(item.props.repo));
  const lt = libraryTarget(t, library);
  const clone = cloneOf(lt);
  const status = gitThere(t.host, clone, ['status', '--porcelain', '--untracked-files=no']);
  if (status.code === 0 && status.out) throw new SyncRefusal(`${t.host.name}'s ${clone} has uncommitted changes, so it can't be put on ${prop(item, 'honuware_branch')}.`);
  const own = `claude/${getProject(library.project).shortName}/${itemSlug(item.name)}`;
  const mine = git(lt.shadow, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').stdout.split(/\r?\n/).filter((b) => b === own || b.startsWith(`${own}-`));
  pushGit(lt, '', library.main, undefined, mine);
  const known: Record<string, string> = {};
  for (const [ref, sha] of remoteRefs(lt, clone)) {
    // One at a commit this machine hasn't got never came back: left out, it comes back with this stage's.
    if (ref.startsWith('refs/heads/') && git(lt.shadow, 'cat-file', '-e', `${sha}^{commit}`).code === 0) known[ref.slice('refs/heads/'.length)] = sha;
  }
  writeState(t.run, { ...readState(t.run), library: known });
}

/** The library branches the session made or moved on the host, here, each by compare-and-swap. The names of those that moved. */
function takeLibrary(t: SyncTarget, tips: Record<string, string>): string[] {
  const state = readState(t.run);
  const known = state.library;
  if (!known) return [];
  const changed = Object.entries(tips).filter(([b, sha]) => known[b] !== sha);
  if (!changed.length) return [];
  const library = needLibraryOf(linkTarget(getItem(t.item).props.repo));
  const lt = libraryTarget(t, library);
  const r = gitHere(lt.shadow, ['fetch', '--quiet', '--no-tags', url(t.host, cloneOf(lt)), ...changed.map(([b]) => `+refs/heads/${b}:refs/wst-cloud/${t.host.name}/${b}`)]);
  if (r.code !== 0) throw new Error(`The ${library.unmerged.label} commits on ${t.host.name} didn't come back: ${r.out}`);
  const moved: string[] = [];
  for (const [branch, sha] of changed) {
    const ref = `refs/heads/${branch}`;
    const here = revParse(lt.shadow, ref);
    const old = known[branch] ?? '';
    if (here !== sha) {
      const took = here === old && git(lt.shadow, 'update-ref', '-m', `wst: from ${t.host.name}`, ref, sha, old || ZERO).code === 0;
      if (!took) {
        const reason = `its ${library.unmerged.label} branch ${branch} moved here (to ${here.slice(0, 7) || 'nothing'}) while the session on ${t.host.name} worked on it (from ${old.slice(0, 7) || 'nothing'}): the host's ${sha.slice(0, 7)} wasn't taken, and nothing was overwritten`;
        blockFromSync(t.item, reason);
        throw new SyncRefusal(`${t.item} is blocked: ${reason}.`);
      }
      moved.push(branch);
    }
    known[branch] = sha;
  }
  writeState(t.run, state);
  return moved;
}

/** The slot's stream.json as the host sees it, in the host's clone; the shadow's names the host. */
export function pushStreamJson(t: SyncTarget): void {
  const file = path.join(t.shadow, 'stream.json');
  if (!fs.existsSync(file)) return;
  const j = JSON.parse(readText(file));
  j.host = t.host.name;
  fs.writeFileSync(file, JSON.stringify(j, null, 4) + '\n');
  const there = JSON.parse(mapText(t.host, JSON.stringify(j), 'toRemote'));
  delete there.host;
  const clone = cloneOf(t);
  const exclude = `${clone}/.git/info/exclude`;
  const got = remoteGetWithCpus(t.host, [exclude]);
  const had = got.files.get(exclude) ?? '';
  // The slot's tools there (the gates' docker, the app's own slot-server) take its cpus: no more than the host has.
  if (got.cpus) there.cpus = Math.min(Number(there.cpus) || 12, got.cpus);
  // A machine at home: what it has room for, so a slot's own build there queues and takes processors as its gates do.
  const room = machineLimits(t.host);
  if (room) there.heavyJobs = { lanes: room.jobs, cpusEach: room.cpusEach };
  const files: SentFile[] = [{ path: `${clone}/stream.json`, data: Buffer.from(JSON.stringify(there, null, 4) + '\n').toString('base64') }];
  if (!had.split(/\r?\n/).includes('/stream.json')) files.push({ path: exclude, data: Buffer.from(`${had}${had && !had.endsWith('\n') ? '\n' : ''}/stream.json\n`).toString('base64') });
  remotePut(t.host, files);
}

/**
 * The item's screenshots to the slot it holds, ahead of its dispatch and outside wst's lock: under the lock, pushDown
 * then finds them there. Only a head start, so whatever goes wrong here is left for the dispatch to deal with.
 */
export function sendMediaAhead(host: Host, item: Item, stage: string): number {
  if (!stageFiles(stage).media || prop(item, 'status') !== 'active' || prop(item, 'stage_state') !== 'pending') return 0;
  try {
    return sendFiles(host, filesUnder(mediaDir(item.name), HEAVY));
  } catch {
    return 0;
  }
}

/** Everything a stage needs on the host before its session starts (design 4.3.2, 4.6.1). */
export function pushDown(t: SyncTarget): { tools: string; files: number } {
  const item = getItem(t.item);
  const repo = getRepo(linkTarget(item.props.repo));
  const tools = pushTools(t.host);
  // The library first: each push notes the shadow's HEAD in the run's state, and the item's own is the one to keep.
  if (prop(item, 'honuware_branch')) pushLibrary(t, item);
  pushGit(t, prop(item, 'branch'), repo.main, { branch: prop(item, 'base'), commit: prop(item, 'base_commit') });
  const list = texts(t, item);
  // A doc another session there is writing in is merged, not sent over what it wrote since its last sync.
  const beside = list.find((x) => x.kind === 'doc' && fs.existsSync(hostDocBase(t.host, x.local)) && docInUse(t, x.local));
  const needed = neededNotes(t, item);
  const files = sendFiles(t.host, [...new Set([...filesDown(t, item), ...needed.send])].filter((l) => l !== beside?.local));
  remotePut(t.host, needed.stale.map((l) => ({ path: toRemote(t.host, l), data: null })));
  for (const x of list) if (x !== beside) writeBase(t, x, readText(x.local));
  if (beside) {
    const base = readBase(t, beside);
    const s = syncText(t, beside, remoteGet(t.host, [toRemote(t.host, beside.local)]).get(toRemote(t.host, beside.local)), base);
    // A real clash is left for the sessions' own syncs, which say so: this one starts with the host's copy.
    // Nothing new on either side writes no base either: the run's own copy is what makes its syncs take the doc.
    if (!fs.existsSync(beside.base)) fs.writeFileSync(beside.base, base);
    if (s.send) remotePut(t.host, [s.send]);
  }
  pushStreamJson(t);
  return { tools, files };
}

/** The run folder's session-start files again (a resume's prompt, its session.json, settings.json and mcp.json): written since dispatch. */
export function pushSessionFiles(t: SyncTarget): void {
  const names = fs.readdirSync(t.run).filter((f) => /^(prompt(-resume-\d+)?\.md|mcp\.json|settings\.json|session\.json|command\.json)$/.test(f));
  sendFiles(t.host, names.map((n) => path.join(t.run, n)));
}

// ---------------------------------------------------------------- back

/** The three-way merge (`git merge-file -p`): the merged text and how many clashes. */
export function mergeThree(here: string, base: string, there: string): { text: string; clashes: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-merge-'));
  try {
    const f = (n: string, s: string): string => {
      const p = path.join(dir, n);
      fs.writeFileSync(p, s);
      return p;
    };
    const r = spawnSync('git', ['merge-file', '-p', '-L', 'here', '-L', 'base', '-L', 'cloud', f('here', here), f('base', base), f('there', there)], { encoding: 'utf8', windowsHide: true });
    if ((r.status ?? -1) < 0) throw new Error(`git merge-file failed: ${r.stderr}`);
    return { text: r.stdout ?? '', clashes: r.status ?? 0 };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The `## ` heading above the first clash in a merged text, for the blocked reason. */
function clashSection(merged: string): string {
  let section = '(above the first heading)';
  for (const line of merged.split(/\r?\n/)) {
    if (/^<{7}( |$)/.test(line)) return section;
    const h = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    if (h) section = h[1];
  }
  return section;
}

export interface TextSync { kind: string; wroteHere: boolean; wroteThere: boolean; clash?: string }

/**
 * One text, merged three ways: a clean merge is written here, is the new base, and is `send` when the host's copy
 * differs. A clash writes nothing on either side and gives the merged text's section and the host's copy.
 */
function syncText(t: SyncTarget, x: SyncedText, cloud: string | null | undefined, base: string): { wroteHere: boolean; send?: SentFile; clash?: { section: string; cloud: string } } {
  const here = readText(x.local);
  const send = (text: string): SentFile => ({ path: toRemote(t.host, x.local), data: Buffer.from(text).toString('base64') });
  if (cloud === null || cloud === undefined) {
    writeBase(t, x, here);
    return { wroteHere: false, send: send(here) };
  }
  if (cloud === base && here === base) return { wroteHere: false };
  const merged = cloud === base || cloud === here ? { text: here, clashes: 0 } : here === base ? { text: cloud, clashes: 0 } : mergeThree(here, base, cloud);
  if (merged.clashes) return { wroteHere: false, clash: { section: clashSection(merged.text), cloud } };
  if (merged.text !== here) writeText(x.local, merged.text, here);
  // writeText may escape what Obsidian can't show: the base is what's here now.
  const now = readText(x.local);
  writeBase(t, x, now);
  return { wroteHere: now !== here, ...(now !== cloud ? { send: send(now) } : {}) };
}

/**
 * The answer of a sync with nothing to do, found without the kernel's lock; null when anything differs, or can't be
 * read just now. Asking the host takes 2 to 4 seconds, twice for every command of every cloud session, and most change
 * neither text: with 17 sessions the lock was never free, and starting an item waited minutes for it (12/23). The base
 * is read after the host's copy: another session's sync in between moves the base, and this one takes the long way.
 */
function nothingToSync(t: SyncTarget): TextSync[] | null {
  try {
    const list = texts(t, getItem(t.item)).filter((x) => fs.existsSync(x.base));
    const there = list.length ? remoteGet(t.host, list.map((x) => toRemote(t.host, x.local))) : new Map<string, string | null>();
    const same = list.every((x) => {
      const base = readBase(t, x);
      return there.get(toRemote(t.host, x.local)) === base && readText(x.local) === base;
    });
    return same ? list.map((x) => ({ kind: x.kind, wroteHere: false, wroteThere: false })) : null;
  } catch {
    return null;
  }
}

/**
 * The note and the doc, both ways, under the kernel's lock: here, the host's copy and the copy last synced,
 * merged three ways. A clean merge is written to both sides and becomes the base. A clash writes nothing on
 * either side, keeps the host's copy as `<run>\sync\<kind>-from-cloud.md` (a home machine's under its own name) and the base beside it, blocks the item
 * and throws.
 */
export function syncTexts(t: SyncTarget): TextSync[] {
  const same = nothingToSync(t);
  if (same) return same;
  const out: TextSync[] = [];
  withLock(() => {
    const item = getItem(t.item);
    const list = texts(t, item).filter((x) => fs.existsSync(x.base));
    if (!list.length) return;
    const there = remoteGet(t.host, list.map((x) => toRemote(t.host, x.local)));
    const send: SentFile[] = [];
    for (const x of list) {
      const base = readBase(t, x);
      const s = syncText(t, x, there.get(toRemote(t.host, x.local)), base);
      if (s.send) send.push(s.send);
      let clash: string | undefined;
      if (s.clash) {
        const kept = path.join(syncDir(t.run), `${x.kind}-from-${isHome(t.host) ? t.host.name : 'cloud'}.md`);
        fs.writeFileSync(kept, s.clash.cloud);
        const from = path.join(syncDir(t.run), `${x.kind}-clash-base.md`);
        fs.writeFileSync(from, base);
        clash = `the ${x.kind === 'note' ? 'note' : 'plan doc'} was changed here and on ${t.host.name} in the same place (${s.clash.section}): nothing was written; this copy is unchanged, the host's is ${kept}, and the copy both started from is ${from}`;
        blockFromSync(t.item, clash);
      }
      out.push({ kind: x.kind, wroteHere: s.wroteHere, wroteThere: !!s.send, ...(clash ? { clash } : {}) });
    }
    remotePut(t.host, send);
  });
  const clash = out.find((o) => o.clash);
  if (clash) throw new SyncRefusal(`${t.item} is blocked: ${clash.clash}.`);
  return out;
}

/** Blocks the item for a clash or a moved branch (under the lock; the lock is taken again inside it safely). */
function blockFromSync(item: string, reason: string): void {
  withLock(() => blockItem(getItem(item), reason));
}

export interface PullResult { files: number; head: string; branch: string; moved: boolean; dirty: string[]; texts: TextSync[]; library: string[] }

/** What this machine has under a folder, by the host's paths: the bundle sends only what's newer or bigger. */
function manifest(host: Host, folder: string): Record<string, { size: number; mtimeMs: number }> {
  const out: Record<string, { size: number; mtimeMs: number }> = {};
  for (const f of filesUnder(folder)) {
    const st = fs.statSync(f);
    out[toRemote(host, f)] = { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  }
  return out;
}

/** Unpacks a bundle's tar into a scratch folder and moves each file to its place here. */
function unpack(host: Host, root: string, files: { path: string; mtimeMs: number }[], tar: Buffer, runRemote: string): number {
  if (!files.length) return 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-bundle-'));
  try {
    fs.writeFileSync(path.join(dir, 'b.tar'), tar);
    const r = spawnSync('tar', ['-x', '-f', 'b.tar'], { cwd: dir, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`tar couldn't unpack ${host.name}'s files: ${r.stderr}`);
    const owned = KERNEL_OWNED.map((s) => new RegExp(s));
    let n = 0;
    for (const f of files) {
      if (f.path.startsWith(runRemote + '/') && owned.some((o) => o.test(f.path.slice(runRemote.length + 1)))) continue;
      const from = path.join(dir, ...f.path.slice(root.length + 1).split('/'));
      const to = toLocal(host, f.path);
      if (to === f.path || !fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      fs.utimesSync(to, new Date(f.mtimeMs), new Date(f.mtimeMs));
      n++;
    }
    return n;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Brings the session's work back: its new files, its commits (the branch by compare-and-swap, the shadow reset to
 * it), and the note and doc merged. `final` (the session ended) brings the videos too. Refuses, and blocks the
 * item, when the branch moved here since it went down or last came back.
 */
export function pullUp(t: SyncTarget, o: { final?: boolean } = {}): PullResult {
  const runRemote = toRemote(t.host, t.run);
  const roots = [runRemote, toRemote(t.host, mediaDir(t.item))];
  const have = { ...manifest(t.host, t.run), ...manifest(t.host, mediaDir(t.item)) };
  const clone = cloneOf(t);
  const b = remoteBundle(t.host, { roots, have, skip: o.final ? [] : LATE, slot: clone, ...(readState(t.run).library ? { library: cloneOf(libraryTarget(t, needLibraryOf(linkTarget(getItem(t.item).props.repo)))) } : {}) });
  const files = unpack(t.host, b.root, b.files, b.tar, runRemote);
  const slot = b.slot ?? { head: '', branch: '', dirty: [] };
  let moved = false;
  if (slot.head) moved = takeCommits(t, slot.head, slot.branch);
  const library = takeLibrary(t, b.library ?? {});
  const textSync = syncTexts(t);
  return { files, head: slot.head, branch: slot.branch, moved, dirty: slot.dirty, texts: textSync, library };
}

/** Stages whose detached HEAD isn't work on the item's branch: the merge and explore work on the main branch, choose moves none. */
const NOT_ON_BRANCH = new Set(['merge', 'explore', 'choose']);

/** Whether a detached HEAD holds commits made on a branch at `tip`: past it, and not just the main branch. */
const pastBranch = (folder: string, stage: string, tip: string, head: string, main: string): boolean =>
  !NOT_ON_BRANCH.has(stage) && !!tip && tip !== head && isAncestor(folder, tip, head) && !isAncestor(folder, head, `refs/heads/${main}`);

/**
 * A stage's commits its branch never got, before the stage starts again: its last session committed and left the slot
 * detached in one command, so its HEAD came here and its branch stayed (12/23, VAMP 31's three commits). Only forward,
 * from exactly where the branch last came back, and never while a worktree is on it. The commit taken, or ''.
 */
export function takeLeftBehind(run: string, folder: string, branch: string, main: string): string {
  const read = (name: string): Record<string, unknown> => {
    try {
      return JSON.parse(fs.readFileSync(path.join(run, name), 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  if (!run || !branch) return '';
  const head = String(read('end.json').head ?? '');
  const tip = revParse(folder, `refs/heads/${branch}`);
  if (!head || !tip || readState(run).tips[branch] !== tip || git(folder, 'cat-file', '-e', `${head}^{commit}`).code !== 0) return '';
  if (!pastBranch(folder, String(read('start.json').stage ?? ''), tip, head, main)) return '';
  if (git(folder, 'worktree', 'list', '--porcelain').stdout.split(/\r?\n/).includes(`branch refs/heads/${branch}`)) return '';
  return git(folder, 'update-ref', '-m', 'wst: the last attempt\'s commits', `refs/heads/${branch}`, head, tip).code === 0 ? head : '';
}

/** The host's HEAD (and its branch) here: fetched, the branch moved by compare-and-swap, the shadow reset to it. */
function takeCommits(t: SyncTarget, head: string, on: string): boolean {
  const state = readState(t.run);
  let branch = on;
  const haveIt = git(t.shadow, 'cat-file', '-e', `${head}^{commit}`).code === 0;
  const clone = cloneOf(t);
  const ns = `refs/wst-cloud/${t.host.name}`;
  if (!haveIt) {
    const refspecs = [`+HEAD:${ns}/HEAD`, ...(branch ? [`+refs/heads/${branch}:${ns}/${branch}`] : [])];
    const r = gitHere(t.shadow, ['fetch', '--quiet', '--no-tags', url(t.host, clone), ...refspecs]);
    if (r.code !== 0) throw new Error(`The commits on ${t.host.name} didn't come back: ${r.out}`);
  }
  if (!on) {
    // It committed on the item's branch and left the slot detached since the last call: those commits are the branch's.
    const item = getItem(t.item);
    const own = prop(item, 'branch');
    if (own && pastBranch(t.shadow, t.stage, state.tips[own] ?? '', head, getRepo(linkTarget(item.props.repo)).main)) branch = own;
  }
  let moved = false;
  if (branch) {
    const ref = `refs/heads/${branch}`;
    const here = revParse(t.shadow, ref);
    const old = state.tips[branch] ?? '';
    if (here !== head) {
      if (here !== old) {
        const reason = `its branch ${branch} moved here (to ${here.slice(0, 7) || 'nothing'}) while the session on ${t.host.name} worked on it (from ${old.slice(0, 7) || 'nothing'}): the host's ${head.slice(0, 7)} wasn't taken, and nothing was overwritten`;
        blockFromSync(t.item, reason);
        throw new SyncRefusal(`${t.item} is blocked: ${reason}.`);
      }
      const r = git(t.shadow, 'update-ref', '-m', `wst: from ${t.host.name}`, ref, head, old || ZERO);
      if (r.code !== 0) {
        const reason = `its branch ${branch} moved here while the host's ${head.slice(0, 7)} came back (${(r.stderr || r.stdout).trim()})`;
        blockFromSync(t.item, reason);
        throw new SyncRefusal(`${t.item} is blocked: ${reason}.`);
      }
      moved = true;
    }
    state.tips[branch] = head;
  }
  if (on) {
    const at = git(t.shadow, 'symbolic-ref', '--short', '-q', 'HEAD').stdout.trim();
    if (at === branch) {
      if (moved) git(t.shadow, 'reset', '--quiet', '--hard', head);
    } else {
      const r = git(t.shadow, 'checkout', '--quiet', '-f', branch);
      if (r.code !== 0) throw new Error(`The shadow ${t.shadow} couldn't be put on ${branch}: ${(r.stderr || r.stdout).trim()}`);
      moved = true;
    }
  } else if (revParse(t.shadow, 'HEAD') !== head || git(t.shadow, 'symbolic-ref', '-q', 'HEAD').code === 0) {
    const r = git(t.shadow, 'checkout', '--quiet', '-f', '--detach', head);
    if (r.code !== 0) throw new Error(`The shadow ${t.shadow} couldn't be put on ${head.slice(0, 7)}: ${(r.stderr || r.stdout).trim()}`);
    moved = true;
  }
  state.head = head;
  writeState(t.run, state);
  return moved;
}

/**
 * One of this machine's worktrees to a host that lends it its CPUs (lend.ts): a checkout of its own there, made once from
 * the host's own slot, put exactly on that commit. Files that didn't change keep their times, so its build stays warm.
 */
export function sendTree(host: Host, folder: string, commit: string, hostLetter: string): void {
  const there = toRemote(host, folder);
  const beside = toRemote(host, path.join(path.dirname(folder), hostLetter));
  if (there === beside) throw new Error(`${folder} is ${host.name}'s own slot there`);
  if (gitThere(host, there, ['rev-parse', '--git-dir']).code !== 0) {
    // Beside the host's own slot when that's there (honuware's is made at its first co-dev item), else empty: the push fills it.
    const own = gitThere(host, beside, ['rev-parse', '--git-dir']).code === 0;
    const made = own ? gitThere(host, beside, ['clone', '--quiet', '--no-checkout', '.', there]) : gitThere(host, host.root, ['init', '--quiet', there]);
    if (made.code !== 0) throw new Error(`no checkout for ${folder} on ${host.name}: ${made.out}`);
  }
  const r = gitHere(folder, ['push', '--quiet', url(host, there), `+${commit}:refs/wst/lent`]);
  if (r.code !== 0) throw new Error(`${commit.slice(0, 7)} didn't reach ${host.name}: ${r.out}`);
  for (const args of [['checkout', '--quiet', '--force', '--detach', commit], ['clean', '-fdq']]) {
    const done = gitThere(host, there, args);
    if (done.code !== 0) throw new Error(`git ${args[0]} on ${host.name}: ${done.out}`);
  }
}

/** A commit a replay checks out in the slot's clone on the host: sent there when the clone hasn't got it. */
export function sendCommit(host: Host, shadow: string, commit: string): void {
  const clone = toRemote(host, shadow);
  if (gitThere(host, clone, ['cat-file', '-e', `${commit}^{commit}`]).code === 0) return;
  const sha = revParse(shadow, commit);
  const r = sha ? gitHere(shadow, ['push', '--quiet', url(host, clone), `+${sha}:refs/wst/replay`]) : { code: 1, out: 'this machine has no such commit' };
  if (r.code !== 0) throw new SyncRefusal(`${commit} didn't reach ${host.name}, so nothing can be replayed on it there: ${r.out}`);
}

/**
 * Replay scripts to the host, each with the code beside it (they import helpers from their own folder), in a folder
 * of the host's state: never where the media syncs, which would bring them back over the originals. Paths of this
 * machine in them become the host's. Their paths there, in the same order.
 */
export function sendReplays(host: Host, scripts: string[]): string[] {
  const files = new Map<string, SentFile>();
  const out = scripts.map((script) => {
    const dir = path.dirname(script);
    const there = `${toRemote(host, stateDir())}/replays/${createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 12)}`;
    for (const name of fs.readdirSync(dir).filter((n) => /\.(m?js|mts|ts|json|sql|csv|txt)$/i.test(n))) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      files.set(`${there}/${name}`, { path: `${there}/${name}`, data: Buffer.from(mapText(host, text, 'toRemote')).toString('base64') });
    }
    return `${there}/${path.basename(script)}`;
  });
  remotePut(host, [...files.values()]);
  return out;
}

/** The gate logs written during a call, to their places on the host (the session reads the `log:` line it was given). */
export function pushNewLogs(host: Host, since: number): number {
  const logs = path.join(stateDir(), 'queue', 'logs');
  const fresh = filesUnder(logs).filter((f) => fs.statSync(f).mtimeMs >= since - 1000);
  return fresh.length ? sendFiles(host, fresh) : 0;
}

// ---------------------------------------------------------------- the forwarder's hooks

/** A run's target: its session.json names the item and stage. */
export function targetFor(run: string, host: Host, shadow: string): SyncTarget {
  const record = JSON.parse(fs.readFileSync(path.join(run, 'session.json'), 'utf8'));
  return { run, host, shadow, item: String(record.item ?? ''), stage: String(record.stage ?? '') };
}

/** forward.ts's beforeCall and afterCall for a cloud run: pull before each call, the kernel's writes down after. */
export function syncHooks(run: string, host: Host, shadow: string): { beforeCall: () => void; afterCall: (call: { argv: string[] }) => void } {
  let started = Date.now();
  return {
    beforeCall: () => {
      started = Date.now();
      const t = targetFor(run, host, shadow);
      if (t.item) pullUp(t);
    },
    afterCall: (call) => {
      const t = targetFor(run, host, shadow);
      if (!t.item) return;
      syncTexts(t);
      if (call.argv[0] === 'gate') pushNewLogs(host, started);
    },
  };
}
