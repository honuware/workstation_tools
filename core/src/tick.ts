// The tick (8.2, Workflow.md § The tick): every minute from Task Scheduler. In code, at no token
// cost, it decides whether anything changed (a fingerprint in Status.md) and starts the dispatcher
// session only then; it moves batches and the credit on, keeps the folders and Work items.md in
// step with the notes, sends what's due, starts the 9 AM summary, makes the night's explore item,
// queues the night checks and the nightly Windows run, checks the repo notes, and once a day clears
// old media and run records. Each step is written
// so a tick killed part-way leaves every note readable, and the next tick finishes the job.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addMasterListLine } from '../../nightly/work-item.mts';
import { collectBatches, releaseHeld, sendDue } from './batch.ts';
import { checkupsTurn, oursToClear, maybeCheckup } from './checkup.ts';
import { creditSettings, mayStart, writeCreditStatus } from './credit.ts';
import { budget, loadWorkflow, workflowSetting } from './definitions.ts';
import { loadGates } from './gatedefs.ts';
import { isAncestor, revParse } from './git.ts';
import { comparisonFor, FINISHED, getItem, getProject, getRepo, list, listItems, num, openTweaks, prop, readStatus, slotPlace, waitsTooLong, writeStatus } from './items.ts';
import type { Item } from './items.ts';
import { appendJsonl, newRunFolder, parseArgs, Refusal, releaseSlot, writeItem } from './kernel.ts';
import type { Args } from './kernel.ts';
import { libraryOf } from './libraries.ts';
import { takeBackLate } from './calls.ts';
import { endCapped } from './capped.ts';
import { leadOf, lineOrder, settleBatches } from './merge-batch.ts';
import { keepUp } from './worker.ts';
import { deliver, isQuiet, queueNotice } from './notify.ts';
import type { Notice } from './notify.ts';
import { ownerFile } from './owner.ts';
import { displayTime, DRY_RUN_MARK, localDate, localStamp, now, runsDir, stateDir, toolsDir, workflowDir, workVault } from './paths.ts';
import { repoNoteProblems } from './reponotes.ts';
import { reviewSite, reviewSiteIsSet } from './review-site.ts';
import { checkAccount } from './cloud.ts';
import { askHealth, awsHosts, clearNotStarted, isHome, loadHosts, notAnswering, reachable, recordNotStarted, recordReading, runHost, startHost, toRemote, underCap } from './hosts.ts';
import type { Host } from './hosts.ts';
import { remoteGet } from './remote.ts';
import { claudeVersion, readSessionRecord, sessionState, startSession } from './sessions.ts';
import { safetyHold } from './safetygate.ts';
import type { SafetyHold } from './safetygate.ts';
import { fileIssues } from './filed.ts';
import { carryStrayBranches } from './carry.ts';
import { coveredByRule, forgetSiteSignOffs, signOffByRule, straightToMerge } from './signoff.ts';
import { replayingIn } from './replays.ts';
import { cantUseSlotSoon, clearPutBack, dispatchAgent, machineStatus, mergeSlot, sessionEnded, couldUseSlot, freeSlotsFor, hotClaims, listTasksJson, waitsForMerge, waitsToBeBuiltOn } from './state.ts';
import { createTask } from './tasks.ts';
import { asBool, asList, asString, getSection, linkTarget, ownerAlive, readNote, readText, selfStarted, withLock, writeText } from './vault.ts';

const DAY = 24 * 3600_000;

// ---------------------------------------------------------------- 1. anything to do?

const hash = (v: unknown): string => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);

function mergeSlotReplaying(item: Item): boolean {
  try {
    const repo = getRepo(linkTarget(item.props.repo));
    return replayingIn(slotPlace(repo, mergeSlot(repo)).folder);
  } catch {
    return false;
  }
}

/**
 * Two halves, `<kernel>:<owner>`. The kernel half: slots that are free while an item wants one, sessions
 * that ended, not_before passed, bases that moved, paused and the usage limit. The owner's half: what he
 * writes (signed_off, priority, status, depends_on, tweak lines, a comparison's tick). The dispatcher's
 * own changes are taken in when it ends (`afterDispatch`); the owner's half is kept from its start, so what
 * he writes meanwhile is still news.
 */
export function tickFingerprint(at: Date = now()): string {
  const items = listItems().filter((i) => !FINISHED.has(prop(i, 'status')));
  const machine = machineStatus();
  const free = new Set((machine.free as string[]).map((f) => f.split(' ')[0]));
  // An item waiting for its next stage, named with the stage: a closer that moves it on (review → walkthrough,
  // in the slot it already holds) is news, and so is a slot coming free for one that holds none (Phase 9 found both).
  // So is a for-you item the owner has signed off or given tweaks: it wants its merge or tweaks stage. In the owner's
  // half alone it was missed when he put a blocked item back as it was when the dispatcher last started
  // (scenario 13, baseline 12/12 run 2: the merge held for his own commit; he pushed it and set for-you again).
  const ownerAsked = (i: Item): boolean => prop(i, 'status') === 'for-you' && (asBool(i.props.signed_off) || openTweaks(i).length > 0);
  const wanting = items.filter((i) => (prop(i, 'status') === 'queued' && !prop(i, 'stage') && free.has(linkTarget(i.props.repo))) || prop(i, 'stage_state') === 'pending' || ownerAsked(i))
    .map((i) => `${i.name}:${ownerAsked(i) ? 'for-you' : prop(i, 'stage')}:${prop(i, 'slot') || free.has(linkTarget(i.props.repo)) ? 'can' : 'waits'}`).sort();
  // A merge batch's other items have no session of their own: their lead's merges them (OQ-45).
  const ended = items.filter((i) => prop(i, 'stage_state') === 'running' && prop(i, 'run') && !leadOf(i) && sessionState(prop(i, 'run'), at).state !== 'alive').map((i) => i.name).sort();
  const notBefore = items.filter((i) => prop(i, 'not_before') && new Date(prop(i, 'not_before')) <= at).map((i) => i.name).sort();
  const bases = items.filter((i) => prop(i, 'branch') && prop(i, 'base')).map((i) => {
    try {
      const repo = getRepo(linkTarget(i.props.repo));
      return prop(i, 'base') === repo.main ? '' : `${i.name}=${revParse(repo.folder, `refs/heads/${prop(i, 'base')}`)}`;
    } catch {
      return '';
    }
  }).filter(Boolean).sort();
  // Once an item has waited on a batch too long, or can't use a slot soon, the new ones it held back may start (checkTurn).
  const letBy = items.filter((i) => waitsTooLong(i, at) || cantUseSlotSoon(i, items, at)).map((i) => i.name).sort();
  // A merge refused while a replay ran in the merges' slot is tried again once it's done.
  const replaying = items.some((i) => prop(i, 'status') === 'for-you' && asBool(i.props.signed_off) && mergeSlotReplaying(i));
  const kernel = hash({ wanting, ended, notBefore, bases, ...(replaying ? { replaying } : {}), ...(letBy.length ? { letBy } : {}), paused: machine.paused, limit: !!machine.usage_limit });
  const owners = hash(items.map((i) => [i.name, prop(i, 'signed_off'), prop(i, 'priority'), prop(i, 'status'), list(i, 'depends_on'), openTweaks(i).length,
    list(i, 'options').length || prop(i, 'status') === 'waiting-choice' ? comparisonFor(i.name)?.ticked ?? '' : '']).sort());
  return `${kernel}:${owners}`;
}

/**
 * An item that waits for the owner, built on an item that has since merged as it was: it is built on the main branch now,
 * and its merge takes in what's new. Left on the old base it needed a restack, which starts only on an active item:
 * on 12/17 two signed-off fixes could never have merged. The same for one that waits for its options: it waited for
 * them, and they for its restack (12/24). Under the lock.
 */
const SETTLES = new Set(['for-you', 'waiting-options', 'waiting-choice']);
export function settleMergedBases(dry = false): string[] {
  const out: string[] = [];
  const items = listItems();
  for (const item of items) {
    const base = prop(item, 'base');
    if (!SETTLES.has(prop(item, 'status')) || !base || !prop(item, 'base_commit')) continue;
    const under = items.find((i) => i.name !== item.name && prop(i, 'branch') === base);
    if (!under || prop(under, 'status') !== 'completed') continue;
    const repo = getRepo(linkTarget(item.props.repo));
    if (base === repo.main || !isAncestor(repo.folder, prop(item, 'base_commit'), `refs/heads/${repo.main}`)) continue;
    out.push(`${dry ? 'would settle' : 'settled'}: ${item.name} is built on ${repo.main} now that ${under.name} has merged`);
    if (!dry) writeItem(item, { base: repo.main, waiting: '', waiting_since: '' });
  }
  return out;
}

/**
 * Each unfinished item's stage, its state and its attempts when the dispatcher starts (`items-at-start.json`
 * in its run), for afterDispatch. The attempts tell a stage the dispatcher started, whose session ended at
 * once without its closer, from one still waiting: both are pending at the same stage (scenario 6, re-run
 * of 12/12: claude exited 1 on start, and nothing started the review again).
 */
export function stagesNow(): Record<string, string> {
  return Object.fromEntries(listItems().filter((i) => !FINISHED.has(prop(i, 'status'))).map((i) => [i.name, `${prop(i, 'stage')}:${prop(i, 'stage_state')}:${num(i, 'attempts')}`]));
}

/**
 * The dispatcher's session ended (sessions.ts calls this): what it changed is no longer news; what the owner wrote
 * meanwhile still is, and so is a stage another session moved on while it ran (an item pending now at a stage it
 * wasn't pending at when the dispatcher started): the dispatcher never saw it, so the next tick starts it again.
 */
export function afterDispatch(run = ''): void {
  const stored = String(readStatus().fingerprint ?? '');
  const at = now();
  let [kernel] = tickFingerprint(at).split(':');
  const startFile = run && path.join(run, 'items-at-start.json');
  if (startFile && fs.existsSync(startFile)) {
    const before: Record<string, string> = JSON.parse(readText(startFile));
    // A pending stage whose not_before passed while it ran (a CI check due again) it never saw due: on 12/20 a
    // server_components merge line waited for hours behind one, its next tick seeing nothing new.
    const startedFile = path.join(run, 'started-at.txt');
    const started = fs.existsSync(startedFile) ? new Date(readText(startedFile).trim()) : fs.statSync(startFile).mtime;
    const cameDue = new Set(listItems().filter((i) => {
      const due = prop(i, 'not_before') ? new Date(prop(i, 'not_before')) : null;
      return prop(i, 'stage_state') === 'pending' && !!due && due > started && due <= at;
    }).map((i) => i.name));
    const moved = Object.entries(stagesNow()).filter(([name, now]) => now.split(':')[1] === 'pending' && (before[name] !== now || cameDue.has(name)));
    if (moved.length) kernel = `moved-during-dispatch:${moved.map(([n]) => n).join(',')}`.replace(/:/g, '_');
  }
  // A dispatcher whose claude failed on start (exit 1, no turns: scenario 8, 12/12, under load) saw nothing:
  // what it was started for is still news, so the next tick starts another.
  const endFile = run && path.join(run, 'end.json');
  if (endFile && fs.existsSync(endFile)) {
    const end = JSON.parse(readText(endFile)) as { exit?: number; turns?: number; interrupted?: boolean };
    // One the usage limit stopped saw nothing either: it starts again once the limit is over.
    if ((Number(end.exit) !== 0 && !Number(end.turns)) || end.interrupted) kernel = 'dispatcher-never-ran';
  }
  writeStatus({ dispatcher_running: '', fingerprint: `${kernel}:${stored.split(':')[1] ?? ''}` });
}

// ---------------------------------------------------------------- 3. folders and the master list

const pad = (n: number): string => String(n).padStart(2, '0');
/** A `yyyy-MM-dd` date as the local day it names (alone, JavaScript reads it as UTC midnight: the day before, here). */
const localDay = (s: string): Date => new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00` : s);

/**
 * A reviewed library half whose app half isn't ready: there's nothing to see yet, so it isn't the owner's. Both halves
 * come together, with the app half's recording (12/16: VAMP 2's library came alone, and looked like no work at all).
 * An app item with two or more library halves still to merge can't be built until all but one have: it isn't waited
 * for, or he'd never see the halves and it would never start (12/22: five security fixes and one app item). Nor is one
 * that builds on a library's merged version alone, one that can't be taken unmerged (12/23: Video W2, in the UI library), or one
 * made from a finding that isn't built yet (`waitsForMerge`): each would wait for the other for good.
 */
export function waitsForItsApp(item: Item, all?: Item[]): boolean {
  if (prop(item, 'status') !== 'for-you' || !list(item, 'skipped_checks').includes('walkthrough') || asBool(item.props.signed_off)) return false;
  // Listed only for an item this can be true of: folderFor asks it of every note in the vault.
  const items = all ?? listItems();
  const users = items.filter((i) => !FINISHED.has(prop(i, 'status')) && linkTarget(i.props.repo) !== linkTarget(item.props.repo) && list(i, 'depends_on').map(linkTarget).includes(item.name) && !waitsForMerge(i, item));
  const unmergedHalves = (i: Item): number => list(i, 'depends_on').map(linkTarget)
    .filter((d) => items.some((x) => x.name === d && !FINISHED.has(prop(x, 'status')) && linkTarget(x.props.repo) === linkTarget(item.props.repo))).length;
  const canStart = (i: Item): boolean => linkTarget(item.props.repo) === libraryOf(linkTarget(i.props.repo))?.name && unmergedHalves(i) < 2;
  return users.some((i) => prop(i, 'branch') || canStart(i)) && !users.some((i) => prop(i, 'status') === 'for-you');
}

/** When the owner hears that a library half is ready (with its app half), or that an item is blocked: once the checkup has looked and left it, and not at all if it's going again. */
export function blockNotice(n: Notice, at: Date): 'now' | 'later' | 'never' {
  const item = listItems().find((i) => i.name === n.item);
  if (item && /^(nextCheckForYou|noWebsite|designDone)/.test(n.key) && coveredByRule(item)) return straightToMerge(item) || prop(item, 'status') !== 'for-you' ? 'never' : 'now';
  if (item && n.key.startsWith('noWebsite')) return waitsForItsApp(item) ? 'later' : 'now';
  if (!item || !n.key.startsWith('escalateBlocked:')) return 'now';
  return prop(item, 'status') !== 'blocked' ? 'never' : checkupsTurn(item, at) || oursToClear(item, at) ? 'later' : 'now';
}

/** Completed\\{yyyy}\\{MM}\\{dd}, from the vault's top: a folder a day, so each shows what was finished (the owner, 12/22: 267 notes in one month's). */
const completedFolder = (day: Date): string => path.join('Completed', String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));

/** Workflow.md § Folders: the folder an item's note belongs in, from the vault's top. */
export function folderFor(item: Item, at: Date = now()): string {
  const status = prop(item, 'status');
  // A version of a page that was or wasn't picked is no finished work: in Completed it looked like it (the owner, 12/16).
  if (['chosen', 'not-chosen'].includes(status)) return 'Options';
  if (FINISHED.has(status)) {
    const d = prop(item, 'completed_on') ? localDay(prop(item, 'completed_on')) : null;
    if (d && !Number.isNaN(d.getTime())) return completedFolder(d);
    // A dropped item has no date: it stays in the day it was filed under, or it would move to today's every day.
    const have = path.relative(workVault(), path.dirname(item.path));
    return /^Completed[\\/]\d{4}[\\/]\d{2}[\\/]\d{2}$/.test(have) ? have : completedFolder(at);
  }
  if (waitsForItsApp(item) || straightToMerge(item)) return 'Active';
  if (['for-you', 'waiting-decision', 'waiting-choice'].includes(status)) return 'For you';
  if (status === 'blocked' && !checkupsTurn(item, at) && !oursToClear(item, at)) return 'For you';
  if (status === 'queued' || (status === 'blocked' && !prop(item, 'branch'))) return 'Queued';
  return 'Active';
}

const stateWord = (status: string): string => (status ? status[0].toUpperCase() + status.slice(1).replace(/-/g, ' ') : 'Queued');

/**
 * The item's break-it findings that nothing has settled: not fixed, dropped, a duplicate or an item of their own.
 * Null before its note lists any. The count was only ever added to, so on 12/17 VAMP 1 came to the owner with "12 still
 * open" and all 12 fixed.
 */
export function openFindings(text: string): number | null {
  const findings = (getSection(text, 'Break it') ?? []).join('\n').split(/^(?=- \*\*B\d+\.\*\*)/m).filter((b) => /^- \*\*B\d+\.\*\*/.test(b));
  if (!findings.length) return null;
  return findings.filter((b) => !/^\s+- \*\*Fixed\*\*/m.test(b) && !/^\s+- Decision: (?:dropped|duplicate of|new work item)/m.test(b)).length;
}

/** Moves each note to its folder, and each comparison note once chosen; then Work items.md's lines. Under the lock. */
export function syncFolders(at: Date = now(), dry = false): string[] {
  const out: string[] = [];
  const vault = workVault();
  for (const item of listItems()) {
    const open = openFindings(item.text);
    if (!dry && open !== null && String(open) !== prop(item, 'breakit_open')) writeItem(item, { breakit_open: open });
    const want = folderFor(item, at);
    const have = path.relative(vault, path.dirname(item.path));
    if (have === want) continue;
    out.push(`${dry ? 'would move ' : ''}${item.name}: ${have} → ${want}`);
    if (dry) continue;
    const target = path.join(vault, want, path.basename(item.path));
    if (fs.existsSync(target)) {
      out.push(`  (not moved: ${target} exists)`);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(item.path, target);
  }
  const forYou = path.join(vault, 'For you');
  if (fs.existsSync(forYou)) {
    for (const f of fs.readdirSync(forYou).filter((x) => x.endsWith('.md'))) {
      const note = readNote(path.join(forYou, f));
      if (asString(note.props.kind) !== 'comparison' || !asString(note.props.chosen)) continue;
      const target = path.join(vault, completedFolder(at), f);
      out.push(`${dry ? 'would move ' : ''}${note.name}: For you → Completed`);
      if (dry || fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(path.join(forYou, f), target);
    }
  }
  out.push(...syncMasterList(dry));
  return out;
}

/** Work items.md: each item's line points at its folder and says its state; a missing one is added under its project. */
export function syncMasterList(dry = false): string[] {
  const file = path.join(workVault(), 'Work items.md');
  const exists = fs.existsSync(file);
  const before = exists ? readText(file) : '# Work items\n';
  let text = before;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  for (const item of listItems()) {
    const folder = path.relative(workVault(), path.dirname(item.path)).replace(/\\/g, '/');
    const line = `- [[${folder}/${item.name}|${item.name}]] · ${stateWord(prop(item, 'status'))}`;
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes(`/${item.name}|`) || l.includes(`[[${item.name}]]`) || l.includes(`[[${item.name}|`));
    if (at >= 0) {
      if (lines[at] !== line) {
        lines[at] = line;
        text = lines.join(nl);
      }
    } else text = addMasterListLine(text, item.name, folder, stateWord(prop(item, 'status')), linkTarget(item.props.project));
  }
  if (text === before && exists) return [];
  if (!dry) writeText(file, text, exists ? before : undefined);
  return [dry ? 'would bring Work items.md into step' : 'Work items.md brought into step.'];
}

// ---------------------------------------------------------------- 2a. the night's explore item

/** Personas.md: each persona's number and where it starts from (blank, lived-in or both). */
export function personas(): { n: number; startsFrom: string }[] {
  const file = path.join(workflowDir(), 'Personas.md');
  if (!fs.existsSync(file)) return [];
  const out: { n: number; startsFrom: string }[] = [];
  let current: { n: number; startsFrom: string } | null = null;
  for (const l of readText(file).split(/\r?\n/)) {
    const h = l.match(/^## (\d+)\. /);
    if (h) out.push((current = { n: Number(h[1]), startsFrom: 'blank' }));
    const s = l.match(/^- \*\*Starts from:\*\* (blank|lived-in|both)/);
    if (s && current) current.startsFrom = s[1];
  }
  return out;
}

/** Workflow.md § Explore and the credit's P5: one explore item a night, in an idle slot, if the allowance has room. */
export function maybeExplore(at: Date = now(), dry = false): string[] {
  const status = readStatus();
  const lastDays = String(status.credit_state ?? '') !== 'none' && Number(status.credit_allowance_explore ?? 0) > 0 && isLastDays(status, at);
  const night = at.getHours() >= 22 || at.getHours() < 6;
  if (!night && !lastDays) return [];
  const items = listItems().filter((i) => !FINISHED.has(prop(i, 'status')));
  if (items.some((i) => prop(i, 'kind') === 'explore')) return [];
  const nightOf = localDate(new Date(at.getTime() - 12 * 3600_000));
  // Workflow.md § Explore's Runs a night (3 while the plan pays, the owner 12/21; 1 before): one at a time, each in an idle slot.
  const perNight = Number(workflowSetting('Explore', 'Runs a night').match(/^\d+/)?.[0] ?? 1) || 1;
  const tonight = String(status.explore_night ?? '') === nightOf ? Number(status.explore_runs_tonight ?? 1) || 1 : 0;
  if (!lastDays && tonight >= perNight) return [];
  const repoName = workflowSetting('Explore', 'Repo').replace(/`/g, '').split(':')[0].trim();
  if (!repoName) return [];
  const free = (machineStatus().free as string[]).filter((f) => f.startsWith(`${repoName} `));
  const wanting = items.filter((i) => linkTarget(i.props.repo) === repoName && ((prop(i, 'status') === 'queued' && !prop(i, 'stage')) || prop(i, 'stage_state') === 'pending'));
  if (free.length <= wanting.length) return [];
  // Paid by the plan (Workflow.md § Stages), it doesn't wait for the credit's explore allowance.
  const explore = loadWorkflow().stages.get('explore');
  if (explore?.paysWith === 'credit') {
    const credit = mayStart('explore', explore.maxSpend, at);
    if (!credit.ok) return [`no explore item: ${credit.why}`];
  }
  const list = personas();
  if (!list.length) return [];
  const last = Number(status.explore_persona ?? 0);
  const next = list.find((p) => p.n > last) ?? list[0];
  const flip = String(status.explore_start_data ?? '') === 'lived-in' ? 'blank' : 'lived-in';
  const startData = next.startsFrom === 'both' ? flip : next.startsFrom;
  if (dry) return [`would make an explore item: persona ${next.n}, ${startData}`];
  const name = createTask({ _: [], kind: 'explore', repo: repoName, persona: String(next.n), 'start-data': startData });
  writeStatus({ explore_persona: next.n, explore_night: nightOf, explore_runs_tonight: tonight + 1, ...(next.startsFrom === 'both' ? { explore_start_data: startData } : {}) });
  return [`made ${name}`];
}

function isLastDays(status: Record<string, unknown>, at: Date): boolean {
  const renews = localDay(String(status.credit_renews ?? ''));
  if (Number.isNaN(renews.getTime())) return false;
  const lastDays = Number(workflowSetting('The credit', 'Last days')) || 7;
  return (renews.getTime() - at.getTime()) / DAY <= lastDays;
}

// ---------------------------------------------------------------- the tick's own state (outside the vault)

interface TickState { day?: string; creditKey?: string; collected?: string; nightRuns?: Record<string, string>; summaryTries?: Record<string, number>; summaryRun?: string; repoNotesKey?: string; repoChecked?: string; hostsTried?: Record<string, string>; capTold?: string; homeDown?: Record<string, string> }

/** A run whose host stopped answering mid-session (sessions.ts writes host_lost in its end.json). */
function hostLostRun(run: string): boolean {
  try {
    return !!JSON.parse(readText(path.join(run, 'end.json'))).host_lost;
  } catch {
    return false;
  }
}

/**
 * The machines at home, each asked once a tick how it is. One that doesn't answer is passed over for a slot and for
 * lent gates (recordNotStarted) until it does, and the owner is told once each time it goes; the queue goes on with this
 * PC's slots. What it says of itself is kept for `wst hosts`.
 */
export function homeTick(hosts: Host[], state: TickState, at: Date, save: () => void): string[] {
  const out: string[] = [];
  for (const host of hosts.filter((h) => isHome(h) && h.setUp && h.use !== 'off')) {
    const down = state.homeDown?.[host.name];
    const asked = askHealth(host);
    if (asked.answers) {
      clearNotStarted(host);
      if (asked.health) recordReading(host, asked.health, at);
      if (!down) continue;
      delete state.homeDown![host.name];
      out.push(`${host.name} answers again: it's used again`);
    } else {
      recordNotStarted(host, notAnswering(host).replace(/\.$/, ''));
      if (down) continue;
      state.homeDown = { ...state.homeDown, [host.name]: localStamp(at) };
      queueNotice({ at: localStamp(at), item: '', key: `host-down:${host.name}:${localStamp(at)}`, text: `${notAnswering(host)} The queue goes on with this PC's slots, and uses ${host.name} again once it answers.` });
      out.push(`${host.name} doesn't answer; the owner told`);
    }
    save();
  }
  return out;
}

/**
 * The cloud slots (the cloud design 4.8, 4.9). Each stage whose host stopped answering resumes there once the host
 * answers again, each tried at most every 10 minutes (the 48-hour and 3-resume limits hold, in resumeStage). The 10
 * minutes are each run's own: on 12/22 one timer for all of them kept a session whose connection had only dropped
 * waiting 9 minutes, because another item's host had been tried just before. At the cap the owner is told once, per cap and last day: no cloud slot is chosen meanwhile.
 */
export function cloudTick(interrupted: Item[], state: TickState, at: Date, dry: boolean, save: () => void): string[] {
  const out: string[] = [];
  const hosts = loadHosts();
  if (!hosts.length) return out;
  if (!dry) out.push(...homeTick(hosts, state, at, save));
  const priced = awsHosts(hosts);
  const cap = underCap(at, hosts);
  const capKey = `${Math.min(...priced.map((h) => h.capUsd || Infinity))}:${priced.map((h) => h.capUntil).filter(Boolean).sort()[0] ?? ''}`;
  if (priced.length && !cap.ok && state.capTold !== capKey && !dry) {
    queueNotice({ at: localStamp(at), item: '', key: `cloud-cap:${capKey}`, text: `Cloud slots: ${cap.why}` });
    state.capTold = capKey;
    save();
    out.push('cloud slots: at the cap; the owner told');
  }
  if (dry) return out;
  // A try counts for its 10 minutes even when it resumed the session, so a failing line can't use up the resumes at once.
  const tried = Object.fromEntries(Object.entries(state.hostsTried ?? {}).filter(([, t]) => at.getTime() - new Date(t).getTime() < 10 * 60_000));
  const lost = interrupted.filter((i) => hostLostRun(prop(i, 'run')) && !tried[prop(i, 'run')]);
  if (!lost.length) return out;
  for (const i of lost) tried[prop(i, 'run')] = localStamp(at);
  state.hostsTried = tried;
  save();
  for (const item of lost) {
    const host = runHost(prop(item, 'run'), hosts);
    if (!host || !reachable(host)) {
      // Nothing else starts it: AWS brings back a machine it took itself, but not one that powered itself off, and on
      // 12/22 cloud-4 did that with a build in its slot. Once it has begun to start, a later try finds it answering.
      const up = host && (cap.ok || isHome(host)) ? startHost(host, { checkAccount, waitMs: 20_000 }) : { ok: false, why: '' };
      if (!host || !up.ok) {
        out.push(`${item.name}: ${host?.name ?? 'its host'} still doesn't answer${up.why ? ` (${up.why.replace(/\.$/, '')})` : ''}; tried again in 10 minutes`);
        continue;
      }
    }
    try {
      // Answering without the slot's clone, it's a new machine (the instance was terminated, not stopped): the
      // session can't be resumed there, so the stage starts again as a new attempt, from the commit fetched here.
      const cwd = readSessionRecord(prop(item, 'run'))?.cwd ?? '';
      const head = cwd ? `${toRemote(host, cwd)}/.git/HEAD` : '';
      if (head && remoteGet(host, [head]).get(head) == null) {
        out.push(...sessionEnded({ _: [item.name], reason: `${host.name} came back without ${isHome(host) ? "the slot's files (it was installed again?)" : 'its disk (the instance was replaced)'}, so the session couldn't be resumed; the stage starts again from the commit fetched at its last wst call` }));
        continue;
      }
      out.push(...dispatchAgent({ _: [item.name], resume: true }));
    } catch (e) {
      out.push(`${item.name}: not resumed on ${host.name}: ${(e as Error).message}`);
    }
  }
  return out;
}

/**
 * A stage marked running whose session never started: its dispatch was killed after it wrote the item and before
 * startSession wrote session.json. On 12/22 the dispatcher's own command gave up while a cloud slot's files went
 * down, and slot f was held 40 minutes with nothing running. After 15 minutes the stage waits for a slot again,
 * and no attempt counts, since nothing ran. Batch requests and a merge batch's other items have no session of their
 * own, so they're never taken for this.
 */
export function neverStarted(at: Date, dry: boolean): string[] {
  const out: string[] = [];
  const workflow = loadWorkflow();
  for (const item of listItems()) {
    const run = prop(item, 'run'), stage = prop(item, 'stage');
    if (prop(item, 'stage_state') !== 'running' || !run || sessionState(run, at).state !== 'none') continue;
    // A merge batch's other items never have a session of their own: their lead's runs them (settleBatches).
    if (leadOf(item)) continue;
    const def = workflow.stages.get(stage) ?? workflow.sessions.get(stage);
    if (!def || def.settings.startsWith('(none')) continue;
    const start = path.join(run, 'start.json');
    if (!fs.existsSync(start) || Date.now() - fs.statSync(start).mtimeMs < 15 * 60_000) continue;
    if (dry) {
      out.push(`would put ${item.name}'s ${stage} back in line: its session never started`);
      continue;
    }
    withLock(() => {
      const fresh = getItem(item.name);
      if (prop(fresh, 'stage_state') !== 'running' || prop(fresh, 'run') !== run) return;
      const slot = prop(fresh, 'slot');
      const released = releaseSlot(fresh);
      writeItem(fresh, { ...released.values, stage_state: 'pending' });
      appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(at), command: 'tick', neverStarted: true, slot });
      out.push(`${item.name}: its ${stage} session never started; back in line${slot ? `, slot ${slot} given back` : ''}, no attempt counted`);
    });
  }
  return out;
}

/** What the repo notes are now, cheaply: each note's name, size and time. */
export function repoNotesKey(vault = workVault()): string {
  const dir = path.join(vault, 'Repos');
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => { const s = fs.statSync(path.join(dir, f)); return `${f}:${s.size}:${s.mtimeMs}`; }).join('|');
}
const tickFile = (): string => path.join(stateDir(), 'tick.json');

function readTick(): TickState {
  try {
    return JSON.parse(readText(tickFile()));
  } catch {
    return {};
  }
}

function writeTick(s: TickState): void {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(`${tickFile()}.partial`, JSON.stringify(s, null, 2));
  fs.renameSync(`${tickFile()}.partial`, tickFile());
}

// ---------------------------------------------------------------- the next stage at once

/**
 * What an item needs of the branch it's built on (dispatcher.R3): `fresh`, nothing; a base and its tip, a restack onto
 * them; `waits`, something under it is restacked or finished first, or it isn't plain enough to tell here.
 */
export function baseNeeds(i: Item, items: Item[], seen: string[] = []): 'fresh' | 'waits' | { base: string; tip: string } {
  const repoName = linkTarget(i.props.repo);
  const repo = getRepo(repoName);
  const base = prop(i, 'base');
  if (!base || base === repo.main) return 'fresh';
  if (!prop(i, 'base_commit') || seen.includes(i.name)) return 'waits';
  const under = items.find((x) => x.name !== i.name && prop(x, 'branch') === base && linkTarget(x.props.repo) === repoName);
  // Bottom up: whatever it depends on here is settled on its own base first.
  for (const d of new Set([under?.name, ...list(i, 'depends_on').map(linkTarget)])) {
    const dep = items.find((x) => x.name === d);
    if (!dep || prop(dep, 'status') === 'completed' || linkTarget(dep.props.repo) !== repoName) continue;
    if (FINISHED.has(prop(dep, 'status')) || prop(dep, 'stage') === 'restack' && prop(dep, 'stage_state') !== 'done') return 'waits';
    if (baseNeeds(dep, items, [...seen, i.name]) !== 'fresh') return 'waits';
  }
  const own = revParse(repo.folder, `refs/heads/${base}`);
  if (!own || (under && prop(under, 'status') === 'completed')) {
    const tip = revParse(repo.folder, `refs/heads/${repo.main}`);
    return tip ? { base: repo.main, tip } : 'waits';
  }
  if (own === prop(i, 'base_commit')) return 'fresh';
  // Its base's own stage is still adding commits: one restack once that's done, not one for each commit.
  return under && prop(under, 'stage_state') === 'running' ? 'waits' : { base, tip: own };
}

/**
 * Starts the restacks dispatcher.R3 asks for, each tick: the item is between stages, and the branch it's built on has
 * moved or merged. On 12/23 twelve items held slots and stood still up to 20 minutes, four for a restack and eight
 * with nothing to wait for but the dispatcher, whose round took 45. A refusal is the dispatcher's to record.
 */
export function startRestacks(dry = false, at: Date = now()): string[] {
  const out: string[] = [];
  if (budget(loadWorkflow(), 'kernel_fills_slots') !== 1) return out;
  const items = listItems();
  for (const i of items) {
    if (prop(i, 'status') !== 'active' || prop(i, 'stage_state') !== 'pending' || !(CHAIN.has(prop(i, 'stage')) || prop(i, 'stage') === 'build') || !prop(i, 'branch')) continue;
    const due = prop(i, 'not_before');
    if (due && new Date(due) > at) continue;
    const needs = baseNeeds(i, items);
    if (typeof needs === 'string') continue;
    if (dry) {
      out.push(`would restack ${i.name} onto ${needs.base}`);
      continue;
    }
    try {
      dispatchAgent(parseArgs([i.name, '--stage', 'restack', '--base', needs.base, '--base-now', needs.tip]));
      out.push(`${i.name}'s restack onto ${needs.base} started`);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
    }
  }
  return out;
}

/** The stages an item goes straight on to in the slot it holds (Workflow.md § The next stage at once). */
const CHAIN = new Set(['review', 'fix', 'breakit', 'breakit-fix', 'breakit-review', 'walkthrough', 'design-fix']);

/**
 * Items whose next stage starts at once, without waiting for the dispatcher (the owner, 12/18: a stage waited a median 5
 * minutes for it, one in ten 18, 12 slot-hours that day). Only the plain case, where the dispatcher has nothing to
 * decide: pending, in the slot the item holds, due, needing no restack (`baseNeeds`), nothing it depends
 * on rejected or dropped, and no waiting item of a higher priority that its slot should go to (dispatcher.R7): one
 * that could start now, in that slot, with no free slot to start in instead. Counting every waiting item, two urgent
 * ones whose dependencies weren't built held back every other item's next stage (12/22, Helpdesk H and S).
 */
export function chainable(items: Item[], at: Date = now()): Item[] {
  const rank = (i: Item): number => {
    let p = prop(i, 'priority');
    if (!p) {
      try {
        p = getProject(linkTarget(i.props.project)).priority;
      } catch {
        p = '';
      }
    }
    return Number(p.charAt(0)) || 3;
  };
  const waiting = items.filter((i) => prop(i, 'status') === 'queued' || (prop(i, 'status') === 'active' && prop(i, 'stage_state') === 'pending' && !prop(i, 'slot')));
  const hosts = loadHosts();
  const startable = waiting.filter((o) => !waitsToBeBuiltOn(o, items));
  const holdsUntilForYou = budget(loadWorkflow(), 'hold_slot_until_for_you') === 1;
  const slotGoesToAnother = (i: Item): boolean => {
    const higher = startable.filter((o) => o.name !== i.name && rank(o) < rank(i) && couldUseSlot(o, prop(i, 'slot'), hosts));
    return higher.some((o) => freeSlotsFor(o, items, hosts).length < higher.length);
  };
  return items.filter((i) => {
    if (prop(i, 'status') !== 'active' || prop(i, 'stage_state') !== 'pending' || !prop(i, 'slot') || !CHAIN.has(prop(i, 'stage'))) return false;
    const due = prop(i, 'not_before');
    if (due && new Date(due) > at) return false;
    if (baseNeeds(i, items) !== 'fresh') return false;
    const deps = list(i, 'depends_on').map(linkTarget).map((d) => items.find((x) => x.name === d));
    if (deps.some((d) => d && ['rejected', 'dropped'].includes(prop(d, 'status')))) return false;
    // A started item keeps its slot until For you, whatever waits (the owner, 12/22); the setting's 0 lets a higher one have it.
    return holdsUntilForYou || !slotGoesToAnother(i);
  });
}

/** Starts each chainable item's next stage; a refusal is left for the dispatcher, which records it. */
export function chainStages(dry = false): string[] {
  const out: string[] = [];
  for (const i of chainable(listItems())) {
    const stage = prop(i, 'stage');
    if (dry) {
      out.push(`would start ${i.name}'s ${stage} at once`);
      continue;
    }
    try {
      dispatchAgent(parseArgs([i.name, '--stage', stage]));
      out.push(`${i.name}'s ${stage} started at once`);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      out.push(`${i.name}'s ${stage} left for the dispatcher: ${e.message}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- filling the free slots

/** The most items one tick starts: each start sends files to a host and holds the kernel's lock a while. */
const FILL_AT_ONCE = 5;

/**
 * Waiting items the kernel can put in a free slot itself, best first (dispatcher.R4 to R7), without the dispatcher:
 * its round goes through every waiting item with a model, and took 40 to 60 minutes with 40 of them, so a slot that
 * came free stood empty that long (12/22). Only the plain case: a build that can start, or the next stage of an item
 * that holds no slot, due, on its repo's main branch or not begun, with everything it depends on there and built.
 * Explore, options and tweaks stay the dispatcher's; merges are startMerges', restacks startRestacks'.
 */
export function fillable(items: Item[], at: Date = now()): Item[] {
  const inputs = new Map(listTasksJson().map((t) => [String(t.name), t.effective_inputs as Record<string, unknown>]));
  const level = (v: unknown): number => Number(String(v ?? '').charAt(0)) || 0;
  const own = (i: Item): number => level(inputs.get(i.name)?.priority) || level(inputs.get(i.name)?.project_priority) || 3;
  // R6: raised to the highest of what depends on it, directly or through others.
  const effective = new Map(items.map((i) => [i.name, own(i)]));
  for (let changed = true; changed;) {
    changed = false;
    for (const i of items) {
      if (!inputs.has(i.name)) continue;
      for (const d of list(i, 'depends_on').map(linkTarget)) {
        if ((effective.get(d) ?? 0) > effective.get(i.name)!) {
          effective.set(d, effective.get(i.name)!);
          changed = true;
        }
      }
    }
  }
  const order = (i: Item): (number | string)[] => {
    const n = inputs.get(i.name) ?? {};
    return [effective.get(i.name)!, prop(i, 'status') === 'active' ? 0 : 1, level(n.project_priority) || 3, Number(n.project_rank) || 0, Number(n.list_place ?? 1e9), String(n.queued ?? '')];
  };
  const compare = (a: Item, b: Item): number => {
    const x = order(a), y = order(b);
    const at = x.findIndex((v, k) => v !== y[k]);
    return at < 0 ? 0 : x[at] < y[at] ? -1 : 1;
  };
  return items.filter((i) => {
    const queued = prop(i, 'status') === 'queued' && !prop(i, 'stage');
    const pending = prop(i, 'status') === 'active' && prop(i, 'stage_state') === 'pending' && !prop(i, 'slot') && (CHAIN.has(prop(i, 'stage')) || prop(i, 'stage') === 'build');
    if ((!queued && !pending) || prop(i, 'kind') === 'explore' || prop(i, 'option_of') || leadOf(i)) return false;
    const due = prop(i, 'not_before');
    if (due && new Date(due) > at) return false;
    if (baseNeeds(i, items) !== 'fresh') return false;
    const deps = list(i, 'depends_on').map(linkTarget).map((d) => items.find((x) => x.name === d));
    return !deps.some((d) => !d || ['rejected', 'dropped'].includes(prop(d, 'status'))) && !waitsToBeBuiltOn(i, items);
  }).sort(compare);
}

/**
 * Gives back the slot of an item that can't go on until the branch under it has, when something that could start has
 * no slot. An item keeps its slot until For you (the owner, 12/22) to save a move between machines, not to stand still:
 * on 12/23 Helpdesk 10 and 11 held two slots for hours, waiting for Helpdesk 7, which waited for a slot. One slot
 * for each item without one; a restack running under the holder is minutes away, so that one keeps it.
 */
export function releaseIdleSlots(dry = false, at: Date = now()): string[] {
  const out: string[] = [];
  if (budget(loadWorkflow(), 'kernel_fills_slots') !== 1) return out;
  const items = listItems();
  const hosts = loadHosts();
  const restacking = items.some((i) => prop(i, 'stage') === 'restack' && prop(i, 'stage_state') === 'running');
  const idle = restacking ? [] : items.filter((i) => prop(i, 'status') === 'active' && prop(i, 'stage_state') === 'pending' && prop(i, 'slot') && baseNeeds(i, items) === 'waits');
  if (!idle.length) return out;
  const due = (i: Item): boolean => !prop(i, 'not_before') || new Date(prop(i, 'not_before')) <= at;
  const moved = items.filter((i) => prop(i, 'status') === 'active' && prop(i, 'stage_state') === 'pending' && !prop(i, 'slot') && !leadOf(i) && prop(i, 'branch') && due(i) && typeof baseNeeds(i, items) === 'object');
  for (const o of [...moved, ...fillable(items, at)]) {
    if (freeSlotsFor(o, items, hosts).length) continue;
    const at = idle.findIndex((i) => couldUseSlot(o, prop(i, 'slot'), hosts));
    if (at < 0) continue;
    const [holder] = idle.splice(at, 1);
    const slot = prop(holder, 'slot');
    if (!dry) {
      const r = releaseSlot(holder);
      if (r.problem) {
        out.push(`${holder.name} keeps slot ${slot}: ${r.problem}`);
        continue;
      }
      writeItem(holder, r.values);
    }
    out.push(`${holder.name} ${dry ? 'would give' : 'gave'} slot ${slot} back for ${o.name}: it waits for the branch under it`);
  }
  return out;
}

/** Puts waiting items in the free slots. A refusal is the kernel's own (a hot file, a turn): the dispatcher records it. */
export function fillSlots(dry = false): string[] {
  const out: string[] = [];
  if (budget(loadWorkflow(), 'kernel_fills_slots') !== 1) return out;
  for (const { name } of fillable(listItems())) {
    if (out.length >= FILL_AT_ONCE) break;
    const items = listItems();
    const i = items.find((x) => x.name === name);
    if (!i) continue;
    const stage = prop(i, 'stage') || 'build';
    try {
      // Before dispatchAgent, which sends the item's files to its host first: most waiting items end here.
      if (!freeSlotsFor(i, items).length) continue;
      hotClaims(i, getRepo(linkTarget(i.props.repo)), items);
      if (!dry) dispatchAgent(parseArgs([name, '--stage', stage]));
      out.push(dry ? `would put ${name}'s ${stage} in a free slot` : `${name}'s ${stage} took a free slot`);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
    }
  }
  return out;
}

// ---------------------------------------------------------------- the merge line

/**
 * Starts each repo's next merge when none is running there: its signed-off items, and a merge pending again, in the
 * line's order (dispatcher.R6), the first that dispatchAgent takes, with its batch. On 12/23 a batch was pushed at
 * 10:58, and nine signed-off items stood behind it: the one dispatcher running, 40 minutes into its round, tried only
 * a merge that a hot file held, and no other could start until it closed. An item with open tweaks, or built on
 * another branch, is the dispatcher's, and so is recording a refusal.
 */
export function startMerges(dry = false, at: Date = now()): string[] {
  const out: string[] = [];
  if (budget(loadWorkflow(), 'kernel_fills_slots') !== 1) return out;
  const items = listItems();
  const taken = new Set(items.filter((i) => prop(i, 'status') === 'active' && prop(i, 'stage') === 'merge' && prop(i, 'stage_state') === 'running').map((i) => linkTarget(i.props.repo)));
  const ready = items.filter((i) => {
    const again = prop(i, 'status') === 'active' && prop(i, 'stage') === 'merge' && prop(i, 'stage_state') === 'pending' && !leadOf(i);
    const signed = prop(i, 'status') === 'for-you' && asBool(i.props.signed_off) && !openTweaks(i).length;
    if (!again && !signed) return false;
    const due = prop(i, 'not_before');
    if (due && new Date(due) > at) return false;
    return !prop(i, 'base') || prop(i, 'base') === getRepo(linkTarget(i.props.repo)).main;
  }).sort(lineOrder(items));
  for (const i of ready) {
    const repo = linkTarget(i.props.repo);
    if (taken.has(repo)) continue;
    try {
      dispatchAgent(parseArgs([i.name, '--stage', 'merge', ...(dry ? ['--dry-run'] : [])]));
      taken.add(repo);
      out.push(dry ? `would start ${i.name}'s merge` : `${i.name}'s merge started`);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
    }
  }
  return out;
}

/**
 * Starts the CI check of each merge that was pushed, once it's due. On 12/23 six merges whose CI was green within
 * seconds stood in `ci` for more than half an hour behind a dispatcher's long round, and what is built on them,
 * signed off, couldn't merge.
 */
export function startCiChecks(dry = false, at: Date = now()): string[] {
  const out: string[] = [];
  if (budget(loadWorkflow(), 'kernel_fills_slots') !== 1) return out;
  for (const i of listItems()) {
    if (prop(i, 'status') !== 'active' || prop(i, 'stage') !== 'ci' || prop(i, 'stage_state') !== 'pending') continue;
    const due = prop(i, 'not_before');
    if (due && new Date(due) > at) continue;
    try {
      dispatchAgent(parseArgs([i.name, '--stage', 'ci', ...(dry ? ['--dry-run'] : [])]));
      out.push(dry ? `would start ${i.name}'s CI check` : `${i.name}'s CI check started`);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
    }
  }
  return out;
}

// ---------------------------------------------------------------- night checks

/** The night gates due: nightly ones once a night, weekly ones once in seven, in the hours from 1 to 6 AM. */
export function nightChecksDue(at: Date, runs: Record<string, string>): string[] {
  if (at.getHours() < 1 || at.getHours() >= 6) return [];
  const today = localDate(at);
  const due: string[] = [];
  for (const g of loadGates().gates.values()) {
    if (!g.night?.everyDays) continue;
    const last = runs[g.name];
    if (last && (new Date(today).getTime() - new Date(last).getTime()) / DAY < g.night.everyDays) continue;
    due.push(g.name);
  }
  return due;
}

/**
 * The nightly Windows run (6e.2) is due once a night, from 1 AM, when the repo notes define its gates
 * (group `nightly-win`; a scratch world's don't). Its own script queues the gates at priority 5.
 */
export function windowsNightDue(at: Date, runs: Record<string, string>): boolean {
  return at.getHours() >= 1 && at.getHours() < 6 && runs[WINDOWS_NIGHT] !== localDate(at) && loadGates().groups.has('nightly-win');
}
const WINDOWS_NIGHT = 'nightly-windows';

function startDetached(args: string[], script = path.join(toolsDir(), 'core', 'src', 'wst.ts')): number {
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', script, ...args], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, WST_ITEM: '', WST_STAGE: '', WST_RUN: '' },
  });
  child.unref();
  return child.pid ?? 0;
}

// ---------------------------------------------------------------- 5. once a day

/** Workflow.md § Media clean-up: completed 30 or more days ago, its screenshots and recordings go, and each embed says so. */
export function mediaCleanup(at: Date = now(), dry = false): string[] {
  const out: string[] = [];
  const shown = displayTime(at).split(' ')[0];
  for (const item of listItems().filter((i) => prop(i, 'status') === 'completed' && prop(i, 'completed_on'))) {
    if (at.getTime() - localDay(prop(item, 'completed_on')).getTime() < 30 * DAY) continue;
    const media = path.join(workVault(), 'media', item.name);
    if (!fs.existsSync(media)) continue;
    const files = fs.readdirSync(media).filter((d) => /^run-\d+$/.test(d)).flatMap((d) => fs.readdirSync(path.join(media, d)).filter((f) => !f.endsWith('.mjs')).map((f) => path.join(media, d, f)));
    if (!files.length) continue;
    out.push(`${item.name}: ${files.length} screenshots and recordings removed`);
    if (dry) continue;
    for (const f of files) fs.rmSync(f, { recursive: true, force: true });
    const text = readText(item.path);
    const changed = text.replace(new RegExp(`!\\[\\[media/${item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/run-\\d+/[^\\]]+\\]\\]`, 'g'), `Screenshots and recording removed on ${shown}.`);
    if (changed !== text) writeText(item.path, changed, text);
  }
  return out;
}

/** Workflow.md § Run records: older than 90 days go, unless the run failed (an unmet verdict, or claude exited with an error). */
export function pruneRuns(at: Date = now(), dry = false): string[] {
  if (!fs.existsSync(runsDir())) return [];
  let removed = 0;
  for (const day of fs.readdirSync(runsDir())) {
    const d = new Date(`${day}T00:00:00`);
    if (Number.isNaN(d.getTime()) || at.getTime() - d.getTime() < 90 * DAY) continue;
    const dir = path.join(runsDir(), day);
    for (const run of fs.readdirSync(dir)) {
      const folder = path.join(dir, run);
      const verdicts = path.join(folder, 'verdicts.jsonl');
      const end = path.join(folder, 'end.json');
      const failed = (fs.existsSync(verdicts) && readText(verdicts).includes('"ok":false')) || (fs.existsSync(end) && /"exit":\s*[1-9]/.test(readText(end)));
      if (failed) continue;
      removed++;
      if (!dry) fs.rmSync(folder, { recursive: true, force: true });
    }
    if (!dry && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
  return removed ? [`${removed} run records older than 90 days removed`] : [];
}

// ---------------------------------------------------------------- the tick

/** Only one tick at a time: a second one started while one runs (a slow batch collection) exits at once. */
/**
 * Its holder is gone when its process has ended (or the pid now belongs to another process), or
 * after 30 minutes, which no tick takes. A stale lock is renamed aside first, so of two ticks that
 * both find it stale, only one takes it.
 */
export function tickLock(name: 'tick' | 'batches' | 'review-site' = 'tick'): (() => void) | null {
  const file = path.join(stateDir(), `${name}.lock`);
  fs.mkdirSync(stateDir(), { recursive: true });
  const mine = JSON.stringify({ pid: process.pid, started: selfStarted() });
  const take = (): boolean => {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' });
      return true;
    } catch {
      return false;
    }
  };
  if (!take()) {
    let holder: { pid?: number; started?: number } = {};
    try {
      const text = readText(file);
      holder = /^\d+$/.test(text.trim()) ? { pid: Number(text) } : JSON.parse(text);
    } catch {
      holder = {};
    }
    let age = 0;
    try {
      age = Date.now() - fs.statSync(file).mtimeMs;
    } catch {
      /* gone meanwhile */
    }
    // Batches being sent can take longer, and a second sender would pay for one twice: only a dead one gives way.
    // So can recordings on their way to the review site.
    const stale = (name === 'tick' && age > 30 * 60_000) || !ownerAlive(Number(holder.pid), holder.started);
    if (!stale) return null;
    const aside = `${file}.${process.pid}.stale`;
    try {
      fs.renameSync(file, aside);
      fs.rmSync(aside, { force: true });
    } catch {
      /* another tick took it aside first */
    }
    if (!take()) return null;
  }
  return () => {
    try {
      if (readText(file) === mine) fs.rmSync(file, { force: true });
    } catch {
      /* already gone */
    }
  };
}

const noStart = (): boolean => process.env.WST_NO_START === '1';

/**
 * A dry run's dispatcher works on a copy of the vault (its notes, not .git, .obsidian or media) with a
 * state folder of its own, both in its run folder. So it sees its own claims fill the slots, as a real
 * one would, and nothing it does reaches the real notes, slots, sessions or notifications (plan 10.1).
 */
export function dryRunWorld(run: string): Record<string, string> {
  const real = workVault();
  const vault = path.join(run, 'vault-copy');
  fs.cpSync(real, vault, { recursive: true, filter: (src) => !/^(\.git|\.obsidian|media)([\\/]|$)/.test(path.relative(real, src)) });
  fs.writeFileSync(path.join(vault, DRY_RUN_MARK), 'A copy of the work vault for wst tick --dry-run.\n');
  const state = path.join(run, 'state-copy');
  fs.mkdirSync(state, { recursive: true });
  fs.copyFileSync(ownerFile(), path.join(state, 'owner.config'));
  return { WORKSTATION_WORK_VAULT: vault, WORKSTATION_TOOLS_STATE: state };
}

/** What a dry run's dispatcher would have done, from its calls: each start, refusal and reason. */
export function dryRunReport(run: string): string[] {
  const file = path.join(run, 'wst.jsonl');
  const calls = fs.existsSync(file) ? readText(file).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { command?: string; args?: string[]; code?: number; out?: string[] }) : [];
  const first = (c: { out?: string[] }): string => String(c.out?.[0] ?? '').split(/\r?\n/)[0];
  const out: string[] = [`the dispatcher's dry run (${run}):`];
  for (const c of calls) {
    if (c.command === 'dispatchAgent') out.push(c.code === 0 ? `  ${first(c)}` : `  refused ${String(c.args?.[0] ?? '')}: ${first(c)}`);
    else if (['recordDecision', 'requeue', 'release', 'escalateToHuman'].includes(String(c.command)) && c.code === 0) out.push(`  ${c.command === 'recordDecision' ? 'waits: ' : ''}${first(c)}`);
  }
  const close = calls.filter((c) => c.command === 'endDispatch').pop();
  out.push(close ? (close.code === 0 ? '  closed.' : `  not closed: ${first(close)}`) : '  never closed.');
  return out;
}

/** Whether a live process has a lock of tickLock's, so there's no point starting another. */
function lockHeld(name: 'batches' | 'review-site'): boolean {
  try {
    const holder = JSON.parse(readText(path.join(stateDir(), `${name}.lock`)));
    return ownerAlive(Number(holder.pid), holder.started);
  } catch {
    return false;
  }
}

/** When the batches were last collected, apart from tick.json: a tick writes that one while the batches run. */
export const batchesFile = (): string => path.join(stateDir(), 'batches.json');

/**
 * `wst batches` (Workflow.md § The tick, 2a): sends what's due, and collects what's open every ten minutes. One at a
 * time, by its own lock; the tick starts it and doesn't wait. A problem in one half is that half's alone.
 */
export async function batchesRun(at: Date = now()): Promise<string[]> {
  const release = tickLock('batches');
  if (!release) return ['The batches are being sent and collected already.'];
  const out: string[] = [];
  const part = async (what: string, run: () => Promise<string[]>): Promise<void> => {
    try {
      out.push(...(await run()));
    } catch (e) {
      out.push(`${what} stopped: ${(e as Error).message}`);
    }
  };
  try {
    await part('sending batches', () => sendDue(at));
    let collected = '';
    try {
      collected = String(JSON.parse(readText(batchesFile())).collected ?? '');
    } catch {
      /* never collected */
    }
    if (!collected || at.getTime() - new Date(collected).getTime() >= 10 * 60_000) {
      await part('collecting batches', () => collectBatches(at));
      writeText(batchesFile(), JSON.stringify({ collected: localStamp(at) }));
    }
  } finally {
    release();
  }
  return out;
}

/** `wst reviewSite` (Workflow.md § The review website): collects what was answered there, and sends what waits. One at a time. */
export async function reviewSiteRun(at: Date = now()): Promise<string[]> {
  const release = tickLock('review-site');
  if (!release) return ['The review site is being asked already.'];
  try {
    return await reviewSite(at);
  } finally {
    release();
  }
}

export async function tick(args: Args): Promise<{ code: number; out: string[] }> {
  const dry = !!args['dry-run'];
  const at = now();
  const release = dry ? () => {} : tickLock();
  if (!release) return { code: 0, out: ['Another tick is running.'] };
  const out: string[] = [];
  try {
    const status = readStatus();
    const state = readTick();
    // Saved before each thing the tick starts, so a tick killed just after starting it never starts it again.
    const saveTick = (): void => {
      if (!dry) writeTick(state);
    };
    const limited = !!String(status.usage_limit_until ?? '') && new Date(String(status.usage_limit_until)) > at;

    // Back after a restart: the machine booted since the last tick, or the last tick is 30 minutes old.
    const boot = localStamp(new Date(at.getTime() - os.uptime() * 1000)).slice(0, 15);
    const lastTick = String(status.last_tick ?? '');
    const gap = lastTick && at.getTime() - new Date(lastTick).getTime() > 30 * 60_000;
    const booted = String(status.last_boot ?? '') !== boot;
    const interrupted = listItems().filter((i) => prop(i, 'stage_state') === 'running' && prop(i, 'run') && sessionState(prop(i, 'run'), at).state === 'interrupted');
    if ((gap || booted) && interrupted.length && !dry) {
      // Dated by the boot, so a tick killed before it wrote last_boot queues the same notice, which is sent once.
      queueNotice({ at: `${boot}0:00`, item: '', key: `restart:${boot}`, text: `Back after a restart: resumed ${interrupted.length} stage(s).` });
      out.push(`back after a restart: ${interrupted.length} stage(s) to resume`);
    }
    if (!dry) withLock(() => writeStatus({ last_tick: localStamp(at), last_boot: boot }));
    // The six calls (Workflow.md): this PC's worker says what it still has, whatever the setting is now; then what no
    // worker was heard about in its time waits for one again. In that order, so a restart never takes back this PC's own.
    if (!dry) out.push(...keepUp(at), ...takeBackLate(at));
    out.push(...cloudTick(interrupted, state, at, dry, saveTick));
    out.push(...neverStarted(at, dry), ...endCapped(dry));

    // The repo notes' problems (state.md `repo_problems`): checked when a note changed, and every 10 minutes
    // for what changes in the repos themselves. A change is news to the dispatcher.
    let stored = String(status.fingerprint ?? '');
    const notesKey = repoNotesKey();
    if (notesKey !== state.repoNotesKey || !state.repoChecked || at.getTime() - new Date(state.repoChecked).getTime() >= 10 * 60_000) {
      const problems = repoNoteProblems();
      const before = asList(status.repo_problems);
      if (problems.join('\n') !== before.join('\n')) {
        out.push(problems.length ? `repo notes: ${problems.length} problem(s)` : 'repo notes: no problems now');
        if (!dry) withLock(() => writeStatus({ repo_problems: problems, fingerprint: '' }));
        stored = '';
      }
      state.repoNotesKey = notesKey;
      state.repoChecked = localStamp(at);
      saveTick();
    }

    // An item the owner put back since the last tick: what its block left on the note goes, and it's news.
    const back = dry ? [] : clearPutBack();
    if (back.length) {
      out.push(`put back: ${back.join(', ')}`);
      withLock(() => writeStatus({ fingerprint: '' }));
      stored = '';
    }

    // What the owner ticked to file, and the filed issues he marked ready: before the fingerprint, as a new item is news.
    out.push(...withLock(() => fileIssues(dry)));
    out.push(...withLock(() => settleMergedBases(dry)));
    // A sign-off of the review site's that the owner unticked, before anything is signed off again.
    out.push(...withLock(() => forgetSiteSignOffs(dry)));
    // What merges without the owner's look (Workflow.md § Sign-off by rule), before the merges are started.
    out.push(...withLock(() => signOffByRule(dry)));
    // An app item's own honuware commits, once it's signed off: an item of the library that merges them first.
    out.push(...withLock(() => carryStrayBranches(dry)));
    // A merge batch whose lead's merge stopped before its push: the others go back to the line (OQ-45).
    if (!dry) {
      const settled = settleBatches();
      if (settled.length) out.push(`merge batches settled: ${settled.join(', ')}`);
    }
    // The next stage of an item in its own slot, at once (Workflow.md § The next stage at once).
    if (!limited && String(readStatus().paused ?? '') !== 'true' && !safetyHold(claudeVersion(), { dry: true }).hold) out.push(...startCiChecks(dry), ...(dry ? releaseIdleSlots(true) : withLock(() => releaseIdleSlots())), ...startRestacks(dry), ...chainStages(dry), ...startMerges(dry), ...fillSlots(dry));

    // 1 and 2: the dispatcher, when something changed.
    const fingerprint = tickFingerprint(at);
    const running = String(status.dispatcher_running ?? '');
    const dispatcherAlive = !!running && sessionState(running, at).state === 'alive';
    // A dispatcher that ended normally cleared dispatcher_running itself (afterDispatch). One still named here
    // died or never started (a tick killed between the two): what it was started for is news again.
    if (running && !dispatcherAlive && !dry) {
      withLock(() => writeStatus({ dispatcher_running: '', fingerprint: '' }));
      stored = '';
    }
    let held: SafetyHold;
    if (fingerprint !== stored || dry) {
      if (dispatcherAlive) out.push('changed; the dispatcher is still running');
      else if (limited) out.push(`changed; the usage limit is in force until ${displayTime(new Date(String(status.usage_limit_until)))}`);
      else if ((held = safetyHold(claudeVersion(), { dry })).hold) out.push(`changed; no new stage: ${held.why}`);
      else if (noStart()) out.push('changed; would start the dispatcher (WST_NO_START)');
      else {
        const run = newRunFolder('dispatcher', 'dispatcher');
        if (!dry) {
          fs.writeFileSync(path.join(run, 'items-at-start.json'), JSON.stringify(stagesNow(), null, 2));
          fs.writeFileSync(path.join(run, 'started-at.txt'), at.toISOString());
          withLock(() => writeStatus({ dispatcher_running: run, fingerprint }));
        }
        startSession({ item: null, stage: 'dispatcher', run, cwd: toolsDir(), dryRun: dry, wait: dry, env: dry ? dryRunWorld(run) : undefined });
        out.push(...(dry ? dryRunReport(run) : [`changed; the dispatcher started (${run})`]));
      }
    }

    // 2b: once an hour, whether anything is wrong that nobody is on. A new Claude Code version's hold is the
    // safety scenarios' to lift, and has told the owner itself.
    // Off in the workflow's own scenarios, whose blocked items are the point.
    if (process.env.WST_CHECKUP !== 'off' && !limited && String(readStatus().paused ?? '') !== 'true') out.push(...maybeCheckup(at, { dry, noStart: noStart(), held: () => safetyHold(claudeVersion(), { dry: true }).hold }));

    // 2a: batches and the credit.
    if (!dry) {
      // At the day's first tick, and whenever Workflow.md's credit table changes (a renewal day set
      // at noon would otherwise show as "none" in Status.md until midnight).
      const creditKey = JSON.stringify(creditSettings());
      if (state.day !== localDate(at) || state.creditKey !== creditKey) {
        withLock(() => writeCreditStatus(at));
        out.push(state.day !== localDate(at) ? 'a new day: the credit worked out' : "Workflow.md's credit changed: the credit worked out again");
        state.day = localDate(at);
        state.creditKey = creditKey;
      }
      // A batch problem is the batches' alone: the folders, the messages and the summary below still happen.
      const part = async (what: string, run: () => Promise<string[]>): Promise<void> => {
        try {
          out.push(...(await run()));
        } catch (e) {
          out.push(`${what} stopped: ${(e as Error).message}`);
        }
      };
      // The folders first as well as last: with many picture checks to send and collect, this part took ten minutes, and
      // a note the owner had answered stood in For you all that time (12/22).
      out.push(...withLock(() => syncFolders(at)));
      await part('bringing back held findings', async () => withLock(() => releaseHeld(at)));
      // In a process of their own: a screenshot batch is 50 to 80 MB and the API takes minutes to answer, and while the
      // tick waited for it no item started anywhere (12/23: six slots free and five items ready, for ten minutes).
      if (noStart()) out.push(...await batchesRun(at));
      else if (!lockHeld('batches')) startDetached(['batches']);
      // The same for the review site, whose recordings take a while to send. With none set up, nothing is started.
      if (reviewSiteIsSet()) {
        if (noStart()) await part('the review site', () => reviewSiteRun(at));
        else if (!lockHeld('review-site')) startDetached(['reviewSite']);
      }
      saveTick();
    }
    out.push(...withLock(() => maybeExplore(at, dry)));

    // Night checks, at the lowest priority.
    state.nightRuns ??= {};
    for (const gate of nightChecksDue(at, state.nightRuns)) {
      out.push(`night check ${gate} queued`);
      if (dry) continue;
      // Recorded first: a tick killed between the two misses one night's run rather than starting it twice.
      state.nightRuns[gate] = localDate(at);
      saveTick();
      if (!noStart()) startDetached(['gate', gate, '--priority', '5']);
    }
    if (windowsNightDue(at, state.nightRuns)) {
      out.push(dry ? 'would start the nightly Windows run' : 'the nightly Windows run started');
      if (!dry) {
        state.nightRuns[WINDOWS_NIGHT] = localDate(at);
        saveTick();
        if (!noStart()) startDetached([], path.join(toolsDir(), 'nightly', 'windows.mts'));
      }
    }

    // 3: folders and the master list.
    out.push(...withLock(() => syncFolders(at, dry)));

    // 4: notifications, and the 9 AM summary.
    if (!dry) out.push(...(await deliver(at, (n) => blockNotice(n, at))));
    const today = displayTime(at).split(' ')[0];
    state.summaryTries ??= {};
    const summaryAlive = !!state.summaryRun && sessionState(state.summaryRun, at).state === 'alive';
    if (!isQuiet(at) && String(readStatus().last_summary ?? '') !== today && !summaryAlive && !limited && (state.summaryTries[today] ?? 0) < 2) {
      if (noStart() || dry) out.push('would start the 9 AM summary');
      else {
        const run = newRunFolder('summary', 'summary');
        state.summaryTries = { [today]: (state.summaryTries[today] ?? 0) + 1 };
        state.summaryRun = run;
        saveTick();
        startSession({ item: null, stage: 'summary', run, cwd: toolsDir() });
        out.push(`the 9 AM summary started (${run})`);
      }
    }

    // 5: once a day.
    if (String(readStatus().last_cleanup ?? '') !== localDate(at)) {
      out.push(...withLock(() => mediaCleanup(at, dry)), ...pruneRuns(at, dry));
      if (!dry) withLock(() => writeStatus({ last_cleanup: localDate(at) }));
    }
    state.summaryTries = Object.fromEntries(Object.entries(state.summaryTries).filter(([d]) => d === today));
    saveTick();
    return { code: 0, out: args.quiet ? [] : out.length ? out : ['Nothing to do.'] };
  } catch (e) {
    if (e instanceof Refusal) throw e;
    throw new Refusal(`The tick stopped: ${(e as Error).message}`);
  } finally {
    release();
  }
}
