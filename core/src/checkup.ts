// The hourly checkup (the owner, 12/16/2026: "I seem to have to query you to look at the queue, see an issue,
// and fix it"). In code, at no token cost, the tick looks once an hour for trouble nobody is on: an item
// blocked, a stage gone quiet, a queue that stopped. Only new trouble starts a session (prompts\checkup.md).
// That session may put an item back (`wst putBack`) and may fix the workflow's own code, but only in its
// own worktree: `wst mergeCheckup` makes the fix live once the tests pass on it, and never if it touches
// what keeps sessions safe (PROTECTED). It can't sign off, push, or change an item's own code.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { allRecords, batchesDir, dueRequests } from './batch.ts';
import { gatesPassedOn, groupGates, readGateRows } from './gates.ts';
import { git, isAncestor, revParse } from './git.ts';
import { getItem, getRepo, list, listItems, prop, readStatus } from './items.ts';
import type { Item, Repo } from './items.ts';
import { appendJsonl, flag, itemName, newRunFolder, Refusal, STAGE_BUDGETS, writeItem } from './kernel.ts';
import type { Args } from './kernel.ts';
import { escapeTags } from './markdown.ts';
import { queueNotice } from './notify.ts';
import { displayTime, localStamp, now, stateDir, toolsDir, workVault, worktreeRoot } from './paths.ts';
import { excludeStreamJson, sessionState, startSession } from './sessions.ts';
import { asBool, getSection, linkTarget, readText, withLock, writeText } from './vault.ts';

/** The repo the checkup may fix, the gates a fix must pass (Linux only, as every change; Windows is nightly), and the name its gate results go by. */
const TOOLS = 'workstation_tools';
const FIX_GATES = 'tools-item';
const FIX_ITEM = 'Hourly checkup';
const EVERY_MS = 60 * 60_000;
/** An item that has just blocked is looked at this soon after the last look, not at the next hour (the owner, 12/16: VAMP 1 sat for two). */
const SOON_MS = 10 * 60_000;
/** A stage's record silent this long: longer than any one gate may take with a wait in the queue. */
const QUIET_MS = 2 * 60 * 60_000;
/** A stage still running this long after it started is slow, even if its record isn't quiet: one retrying a check that can't pass (12/18, break-it fixes whose replays ended with no result). */
const SLOW_MS = 3 * 60 * 60_000;
/** A signed-off item whose waiting line hasn't changed this long isn't merging: the line moves with each merge (12/18, ten items behind one rule). */
const MERGE_WAIT_MS = 90 * 60_000;
/** With nothing found, a checkup still looks this often while there's work (the owner, 12/19: "every one to two hours … make sure stuff is making progress"). */
export const REVIEW_MS = 2 * 60 * 60_000;
/** How often the checkup may put one item back before it's left for the owner. */
export const MAX_PUT_BACKS = 3;
/** How many checkups look at work that still isn't moving before it's the owner's. */
export const MAX_LOOKS = 3;
/** A request that fails for less than this may only have met a blip. */
const BLIP_MS = 10 * 60_000;

/** What the checkup may never change: what keeps sessions safe, what spends money, and its own limits. */
const PROTECTED = [
  /^workflow\/(guard|state)\.md$/, /^workflow\/(rules|settings|hooks|evals|agent-evals)\//, /^workflow\/prompts\/(checkup|judge|merge|merge-batch)\.md$/,
  /^core\/src\/(guard|protect|owner|hooks|safetygate|credit|push|merge-batch|checkup)(\.test)?\.ts$/, /^core\/src\/eval\//, /^core\/src\/testing\/guard-cases\.ts$/, /(^|\/)\.git/, /(^|\/)package(-lock)?\.json$/,
];
export const protectedFiles = (files: string[]): string[] => files.filter((f) => PROTECTED.some((p) => p.test(f)));
/** Workflow.md's sections that are the owner's too: the models and their spending caps, the budgets, the credit and the push. */
const PROTECTED_SECTIONS = ['Stages', 'Pushing (OQ-27)', 'Budgets', 'The credit'];
export const protectedSections = (before: string, after: string): string[] =>
  PROTECTED_SECTIONS.filter((s) => (getSection(before, s) ?? []).join('\n') !== (getSection(after, s) ?? []).join('\n')).map((s) => `Workflow.md's "${s}"`);

// ---------------------------------------------------------------- what's wrong

/** `again`: work that isn't moving. Looked at again each hour it still isn't (MAX_LOOKS), as a checkup that found one cause may have left another. */
export interface Trouble { item: string; key: string; what: string; again?: boolean; heading?: string }

/** The report's section for a trouble: its heading, else its item, else the queue. */
export const sectionOf = (t: Trouble): string => t.heading || t.item || 'The queue';

const short = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 10);

const ago = (stamp: string, at: Date): number => at.getTime() - new Date(stamp).getTime();

/** An item waiting on a batch that isn't coming: its request or answer fails, or nothing has been on its way for two hours. */
function stuckOnBatch(i: Item, at: Date): Trouble | null {
  const records = allRecords().filter((r) => list(i, 'batches').includes(r.id));
  const due = dueRequests().map((d) => d.due).filter((d) => d.item === i.name);
  const bad = [...due.map((d) => ({ what: `its ${d.purpose} request can't be sent`, ...d })), ...records.filter((r) => r.state === 'open').map((r) => ({ what: `its ${r.purpose} batch ${r.id} can't be collected`, ...r }))]
    .find((x) => x.problem && x.problem_since && ago(x.problem_since, at) >= BLIP_MS);
  if (bad) return { item: i.name, key: `stuck:${i.name}:${short(bad.problem!)}`, what: `${bad.what}, since ${displayTime(new Date(bad.problem_since!))}: ${bad.problem}`, again: true };
  if (records.some((r) => r.state === 'open')) return null;
  const written = records.map((r) => path.join(batchesDir(), r.id, 'written')).filter((f) => fs.existsSync(f)).map((f) => readText(f).trim());
  const last = [prop(i, 'waiting_since'), ...written, ...due.map((d) => d.at)].filter(Boolean).sort().pop();
  if (!last || ago(last, at) < QUIET_MS) return null;
  return { item: i.name, key: `stuck:${i.name}:${last}`, what: `waiting on a batch at ${prop(i, 'stage')}, but none is out, and nothing has come or gone since ${displayTime(new Date(last))}`, again: true };
}

/** A blocked item's key. Put back and blocked by the same thing again is new trouble: the put-back didn't work. */
function blockedKey(i: Item, putBacks: Record<string, string[]>): string {
  const times = putBacks[i.name]?.length ?? 0;
  return `blocked:${i.name}:${short(prop(i, 'blocked_reason') || 'no reason given')}${times ? `:${times}` : ''}`;
}

/**
 * Whether a blocked item is still the checkup's to look at, so not the owner's yet: its note stays out of `For you` and he
 * isn't told (12/16: "Or put things in a folder so I know they need to be acted on"). Red CI is his at once, and so is
 * everything while no checkup is running: paused, the usage limit, or none for two hours.
 */
export function checkupsTurn(item: Item, at: Date = now()): boolean {
  if (prop(item, 'status') !== 'blocked' || prop(item, 'stage') === 'ci' || process.env.WST_CHECKUP === 'off') return false;
  const state = readState();
  if (!state.last || ago(state.last, at) >= 2 * EVERY_MS) return false;
  const status = readStatus();
  if (String(status.paused ?? '') === 'true' || new Date(String(status.usage_limit_until ?? '')).getTime() > at.getTime()) return false;
  const key = blockedKey(item, state.putBacks ?? {});
  if (!state.seen?.[key]) return true;
  return !!state.run && !!state.keys?.includes(key) && sessionState(state.run, at).state === 'alive';
}

/** How long a blocked item is the checkup's and the main session's to clear before it's the owner's. */
const OURS_MS = 6 * 3600_000;

/**
 * A blocked item isn't the owner's, whatever its reason says: the checkup or the main session (the Claude session he talks
 * to) clears it, and what needs his answer asks with `waiting-decision`. He found blocked items in `For you` with nothing
 * to do four times on 12/23. First only a reason with the words "main session" was kept from him, and Helpdesk 12 put it
 * another way. After six hours it's his, as nobody could. Red CI is his at once: it holds up every merge in its repo.
 */
export function oursToClear(item: Item, at: Date = now()): boolean {
  if (prop(item, 'status') !== 'blocked' || prop(item, 'stage') === 'ci') return false;
  let since = prop(item, 'session_started');
  try {
    since = String(JSON.parse(readText(path.join(prop(item, 'run'), 'end.json'))).at ?? since);
  } catch {
    /* its session is still ending, or it never had one */
  }
  return !!since && at.getTime() - new Date(since).getTime() < OURS_MS;
}

/** The trouble nobody is on, now. Each has a key, so the same trouble isn't looked at as if it were new. */
export function troubles(at: Date = now()): Trouble[] {
  const items = listItems();
  const putBacks = readState().putBacks ?? {};
  const out: Trouble[] = [];
  for (const i of items) {
    if (prop(i, 'status') === 'blocked') {
      const why = prop(i, 'blocked_reason') || 'no reason given';
      out.push({ item: i.name, key: blockedKey(i, putBacks), what: `blocked at ${prop(i, 'stage') || 'the start'}: ${why}` });
    }
    const stuck = prop(i, 'status') === 'waiting-batch' ? stuckOnBatch(i, at) : null;
    if (stuck) out.push(stuck);
    const run = prop(i, 'run');
    if (prop(i, 'stage_state') !== 'running' || !run || sessionState(run, at).state !== 'alive') continue;
    let last = 0;
    try {
      last = fs.statSync(path.join(run, 'session.jsonl')).mtimeMs;
    } catch {
      last = new Date(prop(i, 'session_started')).getTime() || at.getTime();
    }
    if (at.getTime() - last >= QUIET_MS) {
      out.push({ item: i.name, key: `quiet:${run}`, what: `its ${prop(i, 'stage')} session is running but has written nothing since ${displayTime(new Date(last))}` });
      continue;
    }
    const began = stageStart(run) || new Date(prop(i, 'session_started')).getTime();
    if (began && at.getTime() - began >= SLOW_MS) out.push({ item: i.name, key: `slow:${run}`, what: `its ${prop(i, 'stage')} stage has been running since ${displayTime(new Date(began))}, over ${SLOW_MS / 3600_000} hours, without finishing: find what it keeps waiting on or retrying`, again: true });
  }
  // Signed off but not merging: the oldest such item in each repo, once its waiting line has stood still.
  const merging = new Set(items.filter((i) => ['merge'].includes(prop(i, 'stage')) && prop(i, 'status') === 'active').map((i) => linkTarget(i.props.repo)));
  const waiting = items.filter((i) => prop(i, 'status') === 'for-you' && asBool(i.props.signed_off) && !merging.has(linkTarget(i.props.repo)) && prop(i, 'waiting_since') && ago(prop(i, 'waiting_since'), at) >= MERGE_WAIT_MS)
    .sort((a, b) => prop(a, 'waiting_since').localeCompare(prop(b, 'waiting_since')));
  for (const repo of new Set(waiting.map((i) => linkTarget(i.props.repo)))) {
    const first = waiting.filter((i) => linkTarget(i.props.repo) === repo);
    out.push({ item: first[0].name, key: `merge-wait:${repo}:${short(prop(first[0], 'waiting') || 'none')}`, what: `signed off, with ${first.length} item(s) in ${repo} waiting to merge, and nothing has merged past "${prop(first[0], 'waiting') || 'no reason given'}" since ${displayTime(new Date(prop(first[0], 'waiting_since')))}`, again: true });
  }
  // The queue stopped: work that's due, nothing running, and nothing started in an hour.
  const due = items.filter((i) => ['active', 'queued'].includes(prop(i, 'status')) && prop(i, 'stage_state') !== 'running' && !(new Date(prop(i, 'not_before')).getTime() > at.getTime()));
  const started = items.map((i) => prop(i, 'session_started')).filter(Boolean).sort().pop() ?? '';
  if (due.length && started && !items.some((i) => prop(i, 'stage_state') === 'running') && at.getTime() - new Date(started).getTime() >= EVERY_MS)
    out.push({ item: '', key: `stopped:${started}`, what: `the queue stopped: ${due.length} item(s) could go on, nothing is running, and nothing has started since ${displayTime(new Date(started))}`, again: true });
  return out;
}

/** When a stage's run started (its start.json), or 0. */
function stageStart(run: string): number {
  try { return new Date(JSON.parse(readText(path.join(run, 'start.json'))).at).getTime() || 0; } catch { return 0; }
}

/** With nothing else found: a regular look while there's work, at most every REVIEW_MS since the last session. */
export function regularLook(state: { sessionAt?: string }, at: Date): Trouble | null {
  if (process.env.WST_CHECKUP_REVIEW === 'off') return null;
  if (state.sessionAt && ago(state.sessionAt, at) < REVIEW_MS) return null;
  const work = listItems().filter((i) => ['active', 'queued', 'waiting-batch'].includes(prop(i, 'status')) || (prop(i, 'status') === 'for-you' && asBool(i.props.signed_off)));
  if (!work.length) return null;
  return {
    item: '', heading: 'The regular look', key: `review:${localStamp(at)}`,
    what: `nothing above was found, but ${work.length} item(s) are under way: a regular look (every ${REVIEW_MS / 3600_000} hours). Check that work is moving, not just that nothing is marked blocked: items reaching For you, signed-off items merging, each running stage's last steps (a check it keeps retrying, a gate that ends without a result), and the build queue's recent results`,
  };
}

// ---------------------------------------------------------------- its own record

interface CheckupState { last?: string; sessionAt?: string; run?: string; keys?: string[]; seen?: Record<string, string>; looks?: Record<string, number>; putBacks?: Record<string, string[]> }
const stateFile = (): string => path.join(stateDir(), 'checkup.json');

function readState(): CheckupState {
  try {
    return JSON.parse(readText(stateFile()));
  } catch {
    return {};
  }
}

function writeState(s: CheckupState): void {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2));
}

// ---------------------------------------------------------------- its worktree

function toolsRepo(): Repo | null {
  try {
    return getRepo(TOOLS);
  } catch {
    return null;
  }
}

export const checkupFolder = (): string => path.join(worktreeRoot(), 'tools', 'checkup');

/** The checkup's worktree, on a new branch from the main one. What an earlier checkup left uncommitted is committed to its own branch first. */
function prepareFolder(repo: Repo, at: Date): { folder: string; branch: string } {
  const folder = checkupFolder();
  const branch = `claude/tools/checkup-${localStamp(at).replace(/\D/g, '').slice(0, 12)}`;
  const must = (r: { code: number; stderr: string }): void => {
    if (r.code !== 0) throw new Refusal(`The checkup's worktree can't be made: ${r.stderr.trim()}`);
  };
  if (fs.existsSync(path.join(folder, '.git'))) {
    if (git(folder, 'status', '--porcelain').stdout.trim()) {
      must(git(folder, 'add', '-A'));
      must(git(folder, 'commit', '--quiet', '-m', 'Left unfinished by an hourly checkup'));
    }
    must(git(folder, 'checkout', '--quiet', '-B', branch, repo.main));
  } else {
    fs.mkdirSync(path.dirname(folder), { recursive: true });
    must(git(repo.folder, 'worktree', 'add', '--quiet', '-b', branch, folder, repo.main));
  }
  excludeStreamJson(folder);
  // So `wst gate` there tests this folder, and records its results under the checkup's own name.
  fs.writeFileSync(path.join(folder, 'stream.json'), JSON.stringify({
    name: 'checkup', repo: repo.name, item: FIX_ITEM, branch, priority: 2, repos: { [repo.name]: folder },
  }, null, 4) + '\n');
  return { folder, branch };
}

// ---------------------------------------------------------------- the tick's part

/** Once an hour, or soon after an item blocks: starts a checkup if there's trouble no checkup has looked at, or work one looked at that still isn't moving. `wait` runs it in this process (tests). */
export function maybeCheckup(at: Date, o: { dry?: boolean; noStart?: boolean; wait?: boolean; held?: () => boolean } = {}): string[] {
  const state = readState();
  if (state.last && ago(state.last, at) < EVERY_MS) {
    // (The regular look waits for the hourly one: it's never sooner than this.)
    const justBlocked = ago(state.last, at) >= SOON_MS && troubles(at).some((t) => t.key.startsWith('blocked:') && !state.seen?.[t.key]);
    if (!justBlocked) return [];
  }
  const earlier = state.run ? sessionState(state.run, at).state : 'none';
  if (earlier === 'alive') return [];
  const seen = { ...(state.seen ?? {}) };
  // A checkup a restart or the usage limit stopped never finished: its trouble is looked at once more.
  if (earlier === 'interrupted') for (const k of state.keys ?? []) if (!seen[k]?.startsWith('again')) delete seen[k];
  const looks = { ...(state.looks ?? {}) };
  const looked = (t: Trouble): number => (seen[t.key] ? looks[t.key] ?? 1 : 0);
  const all = troubles(at);
  const fresh = all.filter((t) => !looked(t) || (t.again && looked(t) < MAX_LOOKS))
    .map((t) => (looked(t) ? { ...t, what: `${t.what}. A checkup looked at this at ${displayTime(new Date(seen[t.key].replace(/^again /, '')))} and it still isn't moving, so what it put right wasn't the whole cause (its report is in Checkups.md)` } : t));
  if (!fresh.length) { const look = regularLook(state, at); if (look) fresh.push(look); }
  if (o.dry) return fresh.length ? [`would start a checkup: ${fresh.length} thing(s) to look at`] : [];
  // What the last look left still not moving is the owner's: told once, never left in silence.
  for (const t of all.filter((x) => x.again && looked(x) === MAX_LOOKS)) {
    looks[t.key] = MAX_LOOKS + 1;
    queueNotice({ item: t.item, key: `still:${t.key}`, text: `Still not moving after ${MAX_LOOKS} checkups, so it needs you: ${t.item || 'the queue'}. Checkups.md has the details.` });
  }
  if (!fresh.length) {
    writeState({ ...state, last: localStamp(at), looks });
    return [];
  }
  if (o.noStart) return [`would start a checkup: ${fresh.length} thing(s) to look at (WST_NO_START)`];
  if (o.held?.()) return [];

  const run = newRunFolder('checkup', 'checkup');
  for (const t of fresh) looks[t.key] = looked(t) + 1;
  for (const t of fresh) seen[t.key] = `${earlier === 'interrupted' && (state.keys ?? []).includes(t.key) ? 'again ' : ''}${localStamp(at)}`;
  // Recorded before it starts: a tick killed between the two misses one checkup rather than starting it twice.
  writeState({ ...state, last: localStamp(at), sessionAt: localStamp(at), run, keys: fresh.map((t) => t.key), seen, looks });
  const repo = toolsRepo();
  const place = repo ? prepareFolder(repo, at) : { folder: '(none)', branch: '(none)' };
  fs.writeFileSync(path.join(run, 'troubles.json'), JSON.stringify(fresh, null, 2));
  fs.writeFileSync(path.join(run, 'placeholders.json'), JSON.stringify({
    troubles: fresh.map((t) => `- **${sectionOf(t)}:** ${t.what}`).join('\n'),
    fix_folder: place.folder, fix_branch: place.branch, put_backs: String(MAX_PUT_BACKS),
  }, null, 2));
  startSession({ item: null, stage: 'checkup', run, cwd: repo ? place.folder : toolsDir(), wait: o.wait });
  return [`a checkup started: ${fresh.length} thing(s) to look at (${run})`];
}

// ---------------------------------------------------------------- what its session may do

/** The fix in the checkup's worktree that isn't live yet: its commits past the main branch. */
function pendingFix(repo: Repo): string[] {
  const folder = checkupFolder();
  if (!fs.existsSync(path.join(folder, '.git'))) return [];
  return git(folder, 'log', '--format=%h %s', `${repo.main}..HEAD`).stdout.trim().split(/\r?\n/).filter(Boolean);
}

const checkupRun = (): string => {
  const run = process.env.WST_RUN ?? '';
  return run && fs.existsSync(path.join(run, 'troubles.json')) ? run : '';
};

/** `wst putBack "<item>" --reason "<why it can go on>"`: a blocked item goes on with the stage it stopped in; its next session is told the reason. */
export function putBack(args: Args): string[] {
  if (process.env.WST_ITEM) throw new Refusal("A stage can't put an item back: the hourly checkup does, or the owner.");
  const name = itemName(args);
  const reason = flag(args, 'reason').trim();
  if (!reason || reason === 'true') throw new Refusal('putBack needs --reason "<what was wrong, and why the stage can go on now>": the next session reads it.', 2);
  return withLock(() => {
    const item = getItem(name);
    if (prop(item, 'status') !== 'blocked') throw new Refusal(`${name} isn't blocked (${prop(item, 'status')}).`);
    const state = readState();
    const before = state.putBacks?.[name] ?? [];
    const repo = toolsRepo();
    if (checkupRun()) {
      if (before.length >= MAX_PUT_BACKS) throw new Refusal(`${name} has been put back ${before.length} times by checkups: it's the owner's now. Say what's wrong in your report.`);
      const waiting = repo ? pendingFix(repo) : [];
      if (waiting.length) throw new Refusal(`Your fix isn't live yet (${waiting.length} commit(s)), so ${name} would hit the same thing: run wst mergeCheckup first.`);
    }
    const run = prop(item, 'run');
    if (run && fs.existsSync(run)) fs.writeFileSync(path.join(run, 'put-back.json'), JSON.stringify({ at: localStamp(), note: reason }));
    // A review that ran out of rounds left findings open: they get fixed, not found again by another review. Its
    // rounds start again too: still at the limit, the next review that found anything blocked it at once (Helpdesk 6d, 12/31).
    const fixes = /^the review found problems /.test(prop(item, 'blocked_reason'));
    const after = writeItem(item, {
      ...STAGE_BUDGETS, ...(fixes ? { stage: 'fix', review_rounds: 0 } : {}), status: prop(item, 'stage') ? 'active' : 'queued', stage_state: prop(item, 'stage') ? 'pending' : '', blocked_reason: '', waiting: '', waiting_since: '',
    });
    writeState({ ...state, putBacks: { ...(state.putBacks ?? {}), [name]: [...before, localStamp()] } });
    appendJsonl(checkupRun() && path.join(checkupRun(), 'done.jsonl'), { at: localStamp(), did: 'putBack', item: name, reason });
    return [`${name} is back at ${prop(after, 'stage') || 'the start'}; it goes on when a slot is free.`];
  });
}

/** `wst mergeCheckup`: the fix in the checkup's worktree goes live (the main branch moves forward to it). Never pushed: that's the owner's. */
export function mergeCheckup(): string[] {
  const run = checkupRun();
  if (!run) throw new Refusal('mergeCheckup is the hourly checkup session\'s.');
  return withLock(() => {
    const repo = getRepo(TOOLS);
    const folder = checkupFolder();
    const commits = pendingFix(repo);
    if (git(folder, 'status', '--porcelain').stdout.trim()) throw new Refusal(`${folder} has uncommitted changes: commit them, and run the gates on that commit.`);
    if (!commits.length) throw new Refusal(`There's no commit in ${folder} past ${repo.main}.`);
    const files = git(folder, 'diff', '--name-only', `${repo.main}...HEAD`).stdout.trim().split(/\r?\n/).filter(Boolean);
    const workflow = (rev: string): string => git(folder, 'show', `${rev}:workflow/Workflow.md`).stdout.replace(/\r\n/g, '\n');
    const kept = [...protectedFiles(files), ...(files.includes('workflow/Workflow.md') ? protectedSections(workflow(repo.main), workflow('HEAD')) : [])];
    if (kept.length) throw new Refusal(`Only the owner may change ${kept.join(', ')}. Leave the branch as it is and say in your report what it changes and why.`);
    const head = revParse(folder, 'HEAD');
    if (!isAncestor(folder, repo.main, head)) throw new Refusal(`${repo.main} has moved on: rebase your branch onto it and run the gates again.`);
    const gates = gatesPassedOn(readGateRows(FIX_ITEM), head, groupGates(repo.name, FIX_GATES));
    if (!gates.ok) throw new Refusal(`The fix isn't tested: ${gates.why}. Run wst gate ${FIX_GATES} in ${folder}.`);
    const on = git(repo.folder, 'symbolic-ref', '--short', 'HEAD').stdout.trim();
    if (on !== repo.main) throw new Refusal(`${repo.folder} is on ${on || 'no branch'}, not ${repo.main}: leave the branch for the owner.`);
    const merged = git(repo.folder, 'merge', '--ff-only', '--quiet', head);
    if (merged.code !== 0) throw new Refusal(`${repo.main} can't take the fix: ${(merged.stderr || merged.stdout).trim()}. Leave the branch for the owner.`);
    appendJsonl(path.join(run, 'done.jsonl'), { at: localStamp(), did: 'mergeCheckup', commits });
    return [`The fix is live (${head.slice(0, 7)} on ${repo.main}, not pushed): ${commits.join('; ')}`];
  });
}

// ---------------------------------------------------------------- its report

/** A report's problems: a `## <item>` section for each trouble, each with its three lines filled in. */
export function reportProblems(text: string, list: Trouble[]): string[] {
  const out: string[] = [];
  const sections = text.split(/^## /m).slice(1);
  for (const name of new Set(list.map(sectionOf))) {
    const s = sections.find((x) => x.split(/\r?\n/)[0].trim() === name);
    if (!s) {
      out.push(`no "## ${name}" section`);
      continue;
    }
    for (const label of ['What was wrong', 'What I did', 'For you']) if (!new RegExp(`^- \\*\\*${label}:\\*\\* *\\S`, 'm').test(s)) out.push(`"## ${name}" has no "- **${label}:**" line`);
  }
  return out;
}

export function readTroubles(run: string): Trouble[] {
  return JSON.parse(readText(path.join(run, 'troubles.json')));
}

/** submitCheckup's effect: the report goes to the top of `Checkups.md` in the work vault, and the owner gets one message. */
export function recordCheckup(file: string): string[] {
  const run = checkupRun();
  if (!run) throw new Refusal("submitCheckup is the hourly checkup session's.");
  if (!file || !fs.existsSync(file)) throw new Refusal('submitCheckup needs --file <run>\\checkup.md.', 2);
  if (fs.existsSync(path.join(run, 'closed.json'))) throw new Refusal('This checkup is closed already.');
  const text = readText(file).replace(/\r\n/g, '\n').trim();
  const problems = reportProblems(text, readTroubles(run));
  if (problems.length) throw new Refusal(`The report isn't complete: ${problems.join('; ')}.`);
  const done = fs.existsSync(path.join(run, 'done.jsonl')) ? readText(path.join(run, 'done.jsonl')).trim().split(/\r?\n/).map((l) => JSON.parse(l)) : [];
  const back = done.filter((d) => d.did === 'putBack').map((d) => String(d.item));
  const fixes = done.filter((d) => d.did === 'mergeCheckup').flatMap((d) => d.commits as string[]);
  const repo = toolsRepo();
  const left = repo ? pendingFix(repo) : [];
  const branch = left.length ? git(checkupFolder(), 'symbolic-ref', '--short', 'HEAD').stdout.trim() : '';
  // From `For you` lines that ask for something: the only part the owner has to act on.
  const asks = [...text.matchAll(/^- \*\*For you:\*\* *(.+)$/gm)].filter((m) => !/^nothing\b/i.test(m[1])).length;
  const body = text.replace(/^# .*\n+/, '').replace(/^## /gm, '### ');
  const entry = [
    `## ${displayTime()}`, '',
    ...(fixes.length ? [`- **Workflow fixes now live, not pushed:** ${fixes.map((c) => `\`${c}\``).join(', ')}`] : []),
    ...(left.length ? [`- **A fix waiting for you** on \`${branch}\`: ${left.map((c) => `\`${c}\``).join(', ')}`] : []),
    ...(back.length ? [`- **Put back:** ${back.map((b) => `[[${b}]]`).join(', ')}`] : []),
    '', escapeTags(body), '',
  ].join('\n');
  withLock(() => {
    const note = path.join(workVault(), 'Checkups.md');
    const had = fs.existsSync(note) ? readText(note) : '';
    const intro = '# Checkups\n\nWhat the hourly checkup found wrong and did about it, newest first. An hour with nothing new wrong writes nothing.\n\n';
    const rest = had.slice(had.search(/^## /m) < 0 ? had.length : had.search(/^## /m));
    writeText(note, `${intro}${entry}\n${rest}`.trimEnd() + '\n', had || undefined);
  });
  fs.writeFileSync(path.join(run, 'closed.json'), JSON.stringify({ at: localStamp() }));
  const said = [back.length ? `${back.length} item(s) put back` : '', fixes.length ? `${fixes.length} workflow fix(es) made` : '', asks || left.length ? `${Math.max(asks, left.length ? 1 : 0)} thing(s) need you` : ''].filter(Boolean);
  queueNotice({ item: '', key: `checkup:${path.basename(run)}`, text: `Checkup: ${said.join(', ') || 'looked, and nothing needed doing'}. Checkups.md has the details.` });
  return ['The checkup is recorded in Checkups.md.'];
}
