// The wst commands that aren't closers (D17's table): dispatchAgent and its claims, claim and
// release, recordDecision, escalateToHuman, report, the status commands, requeue, sessionEnded,
// gate, pause and resume. Each takes the lock while it reads, checks and writes.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { mayStart, shareFor } from './credit.ts';
import { filteredRows, type GateRow, gatesPassedOn, groupGates, latestPerGate, provenRows, readGateRows, sameCode, sameCommit } from './gates.ts';
import { git, gitOut, isAncestor, revParse } from './git.ts';
import { itemHistory } from './history.ts';
import {
  comparisonFor, FINISHED, getItem, getProject, getRepo, itemSlug, list, listItems, listProjects, listRepos, num, openTweaks, prop, readStatus, signedOff, slotPlace, writeStatus,
  BATCH_TURN_MS, waitsTooLong,
} from './items.ts';
import { readHeld } from './notify.ts';
import type { Item, Repo } from './items.ts';
import {
  appendJsonl, ctx, dependenciesOf, flag, holdersOf, holds, itemName, newRunFolder, Refusal, releaseSlot, runFolder, STAGE_BUDGETS, tell, today, writeItem, writeNoteBody,
} from './kernel.ts';
import type { Args } from './kernel.ts';
import { knownIssues } from './filed.ts';
import { byCalls, NotThisWorker, replaceClaims } from './calls.ts';
import type { WorkerInfo } from './calls.ts';
import { openClaims } from './claims.ts';
import { startByCalls } from './worker.ts';
import { batchItemsText, leadOf, leadsBatch, unpushedMerges, pickBatch, releaseCompanion } from './merge-batch.ts';
import { decideFinding } from './tasks.ts';
import { strayBranches } from './carry.ts';
import { libraryOf, needLibraryOf } from './libraries.ts';
import type { CoDevLibrary } from './libraries.ts';
import { waitsForOwner } from './owner.ts';
import { displayTime, dryRunOnCopy, localStamp, now, stateDir, workVault } from './paths.ts';
import { replayingIn, replayingInSlot } from './replays.ts';
import { sessionState, startSession, writeStreamJson } from './sessions.ts';
import { checkAccount } from './cloud.ts';
import { HostUnreachable, hostForSlot, hostProblems, isHome, loadHosts, notStartedLately, reachable, recordNotStarted, runHost, slotOn, startHost, underCap } from './hosts.ts';
import type { Host } from './hosts.ts';
import { pushDown, sendMediaAhead, takeLeftBehind } from './sync.ts';
import { assertTransitionsMatch } from './transitions.ts';
import type { TransitionKey } from './transitions.ts';
import { seenGaps } from './validator.ts';
import { asBool, getSection, linkTarget, readNote, readText, withLock, setSection } from './vault.ts';
import type { PropertyValue } from './vault.ts';

// ---------------------------------------------------------------- what runs next for an item

interface Plan {
  stage: string;
  status: string;
  key: TransitionKey | null;
  values: Record<string, PropertyValue>;
}

/**
 * Built: its branch has been through the build (or it's finished), so an item can be built on it. One restacked in the
 * middle of its build isn't: it goes back to the build after (12/24: a fix was built on MB F5 there, on tests F5's
 * build had still to correct, so its own gates couldn't pass and it blocked).
 */
function isBuilt(dep: Item): boolean {
  if (prop(dep, 'status') === 'completed') return true;
  if (!prop(dep, 'branch')) return false;
  if (['queued', 'waiting-options', 'waiting-choice'].includes(prop(dep, 'status'))) return false;
  const stage = prop(dep, 'stage') === 'restack' ? prop(dep, 'resume_stage') || 'review' : prop(dep, 'stage');
  return !['', 'build', 'option'].includes(stage);
}

/** The stage dispatchAgent starts for the item, by Workflow.md § Transitions; refuses when none may start. */
export function planStage(item: Item, items: Item[], requested: string): Plan {
  const status = prop(item, 'status');
  const stage = prop(item, 'stage');
  const stageState = prop(item, 'stage_state');
  if (requested === 'restack') {
    // One that waits for the owner is restacked only when what it was built on has completed and it can't merge without
    // (settleMergedBases): while its base is still changing, it stays where he is reading it.
    const reviewed = status === 'for-you' && stageState === 'done';
    if (reviewed) {
      const waits = list(item, 'depends_on').map(linkTarget).filter((d) => items.some((i) => i.name === d && prop(i, 'status') !== 'completed'));
      if (waits.length) throw new Refusal(`${item.name} waits for the owner; it's restacked once ${waits.join(' and ')} has completed.`);
    }
    if ((status !== 'active' && !reviewed) || stageState === 'running') throw new Refusal(`${item.name} is ${status}${stageState ? ` (${stage} ${stageState})` : ''}; a restack starts only on an active item between stages.`);
    const restacks = prop(item, 'restacks_on') === today() ? num(item, 'restacks_today') : 0;
    if (restacks >= budget(ctx().workflow, 'restacks_today')) throw new Refusal(`${item.name} has been restacked ${restacks} times today; held until tomorrow.`);
    // A restack that stopped part way is started again: the stage to go back to is the one it already saved.
    const resume = reviewed ? 'for-you' : stage === 'restack' ? prop(item, 'resume_stage') || 'review' : stage;
    return { stage: 'restack', status: 'active', key: 'movedBase', values: { resume_stage: resume } };
  }
  let plan: Plan;
  if (status === 'queued') {
    if (prop(item, 'kind') === 'explore') plan = { stage: 'explore', status: 'active', key: 'dispatchExplore', values: {} };
    else if (prop(item, 'option_of')) plan = { stage: 'option', status: 'active', key: 'dispatchOption', values: {} };
    else plan = { stage: 'build', status: 'active', key: 'dispatch', values: {} };
  } else if (status === 'active' && stageState === 'pending') {
    // A merge waiting to start again (a dropped batch's items, all at once) waits its turn on the line as well: only one
    // merges at a time, and the others pending beside it don't hold it up.
    if (stage === 'merge') checkMergeLine(item, items, true);
    plan = { stage, status: 'active', key: null, values: {} };
  } else if (status === 'active' && stageState === 'running') {
    throw new Refusal(`${item.name}'s ${stage} stage is already running (${prop(item, 'run')}).`);
  } else if (status === 'for-you') {
    if (openTweaks(item).length) plan = { stage: 'tweaks', status: 'active', key: 'tweaksAdded', values: {} };
    else if (asBool(item.props.signed_off)) {
      checkMergeLine(item, items, false);
      plan = { stage: 'merge', status: 'active', key: 'signedOff', values: {} };
    } else throw new Refusal(`${item.name} is waiting for you: no unticked tweaks, and not signed off.`);
  } else if (status === 'waiting-options' && stage === 'build') {
    const options = items.filter((i) => linkTarget(i.props.option_of) === item.name);
    const notReady = options.filter((o) => prop(o, 'status') !== 'option-ready');
    if (!options.length || notReady.length) throw new Refusal(`${item.name} waits for its options: ${notReady.map((o) => o.name).join(', ') || 'none made'}.`);
    plan = { stage: 'compare', status: 'waiting-options', key: 'optionsReady', values: {} };
  } else if (status === 'waiting-choice' && stage === 'compare') {
    const note = comparisonFor(item.name);
    if (!note?.ticked) throw new Refusal(`${item.name} waits for you to tick an option in its comparison note.`);
    plan = { stage: 'choose', status: 'waiting-choice', key: 'optionTicked', values: {} };
  } else {
    throw new Refusal(`${item.name} is ${status}${stage ? ` at ${stage}` : ''}: nothing to start.`);
  }
  if (requested && requested !== plan.stage) throw new Refusal(`${item.name}'s next stage is ${plan.stage}, not ${requested}.`);
  return plan;
}

/**
 * The merge line (Workflow.md § Pushing): what it's built on has completed, nothing else in the repo is merging, and
 * the repo's last push isn't red, blocked or held. `pending`: the item is itself at the merge, waiting to start
 * again; then only a merge that is running holds it up, not one pending beside it. One waiting for a time that hasn't
 * come (`--retry-after`) holds up nobody: on 12/24 Video W22's was to wait a day for tests that fail on Fridays.
 */
function checkMergeLine(item: Item, items: Item[], pending: boolean): void {
  const repo = linkTarget(item.props.repo);
  const unmerged = [...dependenciesOf(item.name, items)].filter((d) => prop(items.find((i) => i.name === d) ?? { props: {} }, 'status') !== 'completed');
  if (unmerged.length) throw new Refusal(`${item.name} merges after what it's built on: ${unmerged.join(', ')} hasn't completed.`);
  // Its own honuware commits, made after its library half merged, merge first (carry.ts, 12/21: VAMP 12's merge failed
  // its Linux gate without them). The tick makes the item that merges them; this covers the time until it has.
  const stray = strayBranches(item, items);
  const strayLibrary = stray.length ? needLibraryOf(repo) : undefined;
  if (strayLibrary) throw new Refusal(`${item.name}'s ${strayLibrary.unmerged.label} commits on ${stray.map((s) => `${s.branch} (${s.commits.length})`).join(', ')} aren't in ${strayLibrary.name}'s main branch: the tick makes an item that merges them first, and ${item.name}'s merge pins them.`);
  // One that carries an app item's honuware commits is signed off only while that item is.
  const with_ = linkTarget(item.props.signed_off_with);
  if (with_ && !signedOff(item, items)) throw new Refusal(`${item.name} merges once ${with_} is signed off: its sign-off is that item's.`);
  // The claim is taken by the push. Before it, a second merge would be made on the same commit, and the slower of
  // the two refused at its push (12/17: two fixes came free while VAMP 1 was merging).
  const under = items.find((i) => i.name !== item.name && linkTarget(i.props.repo) === repo && prop(i, 'status') === 'active' && prop(i, 'stage') === 'merge' && (prop(i, 'stage_state') === 'running' || (!pending && !(new Date(prop(i, 'not_before')) > now()))));
  if (under) throw new Refusal(`${under.name} is being merged into ${repo}; merges in ${repo} go one at a time.`);
  const held = items.find((i) => i.name !== item.name && linkTarget(i.props.repo) === repo && mergedUnpushed(i));
  if (held) throw new Refusal(`${held.name} is merged into ${repo} but not pushed (${prop(held, 'blocked_reason')}); a merge on top of it couldn't be pushed either.`);
  // A pushed merge whose CI is still running doesn't hold the line (12/18): the next push's pipeline covers its
  // commits too (GitLab cancels the older one, GitHub where the workflow says so), and the ci stage judges a
  // superseded push by it. A red or blocked one does: what's pushed on top of a failing master would fail with it.
  const merging = holdersOf(`merge:${repo}`, item.name, items).filter((h) => !(prop(h, 'status') === 'active' && prop(h, 'stage') === 'ci' && prop(h, 'ci_state') !== 'red'));
  if (merging.length) throw new Refusal(`${merging[0].name}'s push to ${repo} isn't green (${prop(merging[0], 'blocked_reason') || prop(merging[0], 'status')}); merges in ${repo} wait until it is.`);
}

/** The hot-file claims an item takes, refused when another item holds one (state.md § Claims). */
export function hotClaims(item: Item, repo: Repo, items: Item[]): string[] {
  const files = list(item, 'hot_files');
  const mine = new Set(list(item, 'append_only'));
  const myDeps = dependenciesOf(item.name, items);
  const claims: string[] = [];
  const others = items.filter((i) => i.name !== item.name && !['completed', 'rejected', 'dropped', 'chosen', 'not-chosen'].includes(prop(i, 'status')));
  const everything = `hot:${repo.name}:everything`;
  for (const other of others) {
    const theirs = holds(other).filter((c) => c.startsWith(`hot:${repo.name}:`));
    if (!theirs.length) continue;
    const related = myDeps.has(other.name) || dependenciesOf(other.name, items).has(item.name);
    if (theirs.includes(everything) && files.length) throw new Refusal(`${other.name} holds every hot file in ${repo.name} (hot_files: everything).`);
    if (files.includes('everything')) throw new Refusal(`${item.name} needs every hot file in ${repo.name}, and ${other.name} holds ${theirs.join(', ')}.`);
    for (const f of files) {
      const claim = `hot:${repo.name}:${f}`;
      if (!theirs.includes(claim) || related) continue;
      if (mine.has(f) && list(other, 'append_only').includes(f)) continue;
      throw new Refusal(`${other.name} holds the hot file ${f} in ${repo.name}.`);
    }
  }
  for (const f of files) claims.push(f === 'everything' ? everything : `hot:${repo.name}:${f}`);
  return claims;
}

/**
 * The hot-file claims a merge takes: those no other item holds, and it is never refused one. What the owner signed off
 * goes first (the owner, 12/23: "prioritize signed off work"): VAMP 29 and the five signed-off fixes built on it waited
 * behind one unfinished item after another that held a file of its. The unfinished one meets the change at its own merge.
 */
export function mergeClaims(item: Item, repo: Repo, items: Item[]): string[] {
  const own = `hot:${repo.name}:`;
  const held = new Set(items.filter((i) => i.name !== item.name && !FINISHED.has(prop(i, 'status'))).flatMap((i) => holds(i).filter((c) => c.startsWith(own))));
  if (held.has(`${own}everything`)) return [];
  return list(item, 'hot_files').map((f) => `${own}${f}`).filter((c) => !held.has(c) && !(c === `${own}everything` && held.size));
}

/**
 * A blocked merge that's already on the main branch here and not on the remote's. One made on top of it carries its
 * commits, and push.ts pushes an item's own only (12/17: VAMP 6 started on VAMP 2's, whose push a check had refused).
 */
export function mergedUnpushed(item: Item): boolean {
  if (prop(item, 'status') !== 'blocked' || prop(item, 'stage') !== 'merge' || !prop(item, 'branch')) return false;
  const repo = getRepo(linkTarget(item.props.repo));
  const tip = revParse(repo.folder, `refs/heads/${prop(item, 'branch')}`);
  return !!tip && isAncestor(repo.folder, tip, `refs/heads/${repo.main}`) && !isAncestor(repo.folder, tip, `origin/${repo.main}`);
}

/**
 * The slot after the others, kept for merges: what the owner signed off doesn't wait for other work to finish (12/17:
 * VAMP 2's library half waited behind three walkthroughs). It only merges and runs gates, which go one at a time anyway.
 * Slots are the machine's, so it's the letter after the most any repo has: after server_components' own three it was
 * d, knottyyoga's fourth, and its signed-off merges waited for that (12/20).
 */
export const mergeSlot = (repo: Repo): string => 'abcdefghij'[Math.min(Math.max(repo.slots, 1, ...listRepos().map((r) => r.slots || 0)), 9)];

/**
 * Why a cloud slot can't take this item now, or '' (the cloud design 4.3.1): its host is off or has a problem in its
 * note, the hosts together are at their cap, the item builds on a branch of `library` and the host has no slot for
 * that, or the host doesn't answer and may not be started. The merge never runs there. A home machine has no cap,
 * and isn't asked here whether it answers: the dispatch asks (startHost) and passes over one that doesn't, and the
 * tick keeps note of it (homeTick), so choosing a slot for a line of items doesn't wait on a machine that's off.
 */
export function cloudSlotRefusal(host: Host, library: string, stage: string, hosts: Host[]): string {
  if (stage === 'merge') return 'the merge runs on this machine';
  if (host.use === 'off') return `${host.name} is off (use: off in its note)`;
  const problems = hostProblems(hosts).filter((p) => p.startsWith(`${host.name}:`));
  if (problems.length) return problems.join(' ');
  if (library && !host.slots.get(library)?.length) return `it builds on a library branch, and ${host.name}'s slots name none for ${library}`;
  if (isHome(host)) return '';
  const cap = underCap(now(), hosts);
  if (!cap.ok) return cap.why ?? 'the cloud slots are at their cap';
  if (!host.autoStart && !reachable(host)) return `${host.name} doesn't answer, and auto_start is off in its note`;
  return '';
}

/**
 * This machine's slots an item may take: the free ones, less the last, which is kept for a merge, as merges run only
 * here. On 12/24 three low priority fixes and a build took all four while cloud slots were starting up, and a page
 * the owner had just signed off couldn't merge. Only where the repo has cloud slots to use instead, and three or more here:
 * with every host off, the kept slot stood empty while 20 items waited (12/27), and merges have their own beside it.
 * A home machine that no item can use is as good as off: one that doesn't answer, isn't set up yet or has a problem
 * in its note. It may stay so for days, and `wst hostAdd` writes `use: first` before the machine is set up.
 */
function localSlotsFor(item: Item, repo: Repo, items: Item[], stage: string, hosts: Host[]): string[] {
  const letters = 'abcdefghij'.slice(0, Math.max(repo.slots, 1)).split('');
  if (stage === 'merge' || prop(item, 'status') === 'for-you' || letters.length < 3) return letters;
  const problems = hosts.some(isHome) ? hostProblems(hosts) : [];
  const unusable = (h: Host): boolean => h.use === 'off' || (isHome(h) && (problems.some((p) => p.startsWith(`${h.name}:`)) || !!notStartedLately(h)));
  if (!cloudLetters(repo, hosts.filter((h) => !unusable(h))).length) return letters;
  const own = letters.filter((l) => holds(item).includes(`slot:${l}`));
  const free = letters.filter((l) => !own.includes(l) && !holdersOf(`slot:${l}`, item.name, items).length);
  return letters.filter((l) => l !== free[free.length - 1]);
}

/**
 * The slot: the item's own if it has one (it keeps it for all its stages), else a free one of this machine's, then a
 * free cloud slot of the repo's (a host's `slots`), which takes it only when cloudSlotRefusal allows (a host with
 * `use: first` is tried before this machine's). Why each cloud slot was passed over goes in the refusal.
 */
function chooseSlot(item: Item, repo: Repo, requested: string, items: Item[], stage: string, library = '', worker?: WorkerInfo): string {
  // A worker's own slots only, when it's a worker that asks (calls.ts): what's in the others is another's.
  const theirs = (letter: string): boolean => !worker || !!worker.slots[repo.name]?.includes(letter);
  if (stage === 'merge' && !requested && theirs(mergeSlot(repo)) && !holdersOf(`slot:${mergeSlot(repo)}`, item.name, items).length && !replayingIn(slotPlace(repo, mergeSlot(repo)).folder)) return mergeSlot(repo);
  const letters = 'abcdefghij'.slice(0, Math.max(repo.slots, 1)).split('');
  const hosts = loadHosts();
  const cloud = hosts.flatMap((h) => (h.slots.get(repo.name) ?? []).map((l) => ({ letter: l, host: h })));
  const first = cloud.filter((c) => c.host.use === 'first').map((c) => c.letter);
  const later = cloud.filter((c) => c.host.use !== 'first').map((c) => c.letter);
  const all = [...first, ...letters, ...later];
  const here = localSlotsFor(item, repo, items, stage, hosts);
  const own = holds(item).find((c) => c.startsWith('slot:'))?.slice(5);
  const candidates = requested ? [requested] : own && all.includes(own) ? [own, ...all.filter((l) => l !== own)] : all;
  const passed: string[] = [];
  for (const slot of candidates) {
    if (!all.includes(slot)) throw new Refusal(`${repo.name} has slots ${all.join(', ')}, not ${slot}.`);
    if (!theirs(slot)) {
      passed.push(`${slot} isn't one of ${worker!.name}'s`);
      continue;
    }
    const taken = holdersOf(`slot:${slot}`, item.name, items);
    if (taken.length) {
      if (requested) throw new Refusal(`Slot ${slot} is taken by ${taken[0].name}.`);
      continue;
    }
    if (!requested && letters.includes(slot) && !here.includes(slot)) {
      passed.push(`${slot} is kept for a merge`);
      continue;
    }
    // A replay checks its commit out there and gives it a blank database, under whoever works in it (12/22, slot f).
    if (slot !== own && replayingInSlot(slot)) {
      if (requested) throw new Refusal(`Slot ${slot} is taken by a finding's replay.`);
      passed.push(`${slot} has a finding's replay`);
      continue;
    }
    const on = cloud.find((c) => c.letter === slot);
    if (on) {
      const why = cloudSlotRefusal(on.host, library, stage, hosts) || (requested ? '' : notStartedLately(on.host));
      if (why) {
        if (requested) throw new Refusal(`${isHome(on.host) ? `Slot ${slot} on ${on.host.name}` : `Cloud slot ${slot} (${on.host.name})`} can't take ${item.name}: ${why}.`);
        passed.push(`${slot} (${on.host.name}) can't: ${why}`);
        continue;
      }
    }
    return slot;
  }
  const busy = letters.filter((l) => holdersOf(`slot:${l}`, item.name, items).length).map((l) => `${l} is ${holdersOf(`slot:${l}`, item.name, items)[0]?.name}'s`);
  const clouds = later.concat(first).filter((l) => holdersOf(`slot:${l}`, item.name, items).length).map((l) => `${l} is ${holdersOf(`slot:${l}`, item.name, items)[0]?.name}'s`);
  const none = `No free slot for ${item.name}: ${[...busy, ...clouds, ...passed].join(', ')}.`;
  // Another worker may have one, so the item isn't refused, only not this worker's.
  throw candidates.every(theirs) ? new Refusal(none) : new NotThisWorker(none);
}

/** The repo's cloud slot letters (every host's `slots` for it). */
export const cloudLetters = (repo: Repo, hosts = loadHosts()): string[] => hosts.flatMap((h) => h.slots.get(repo.name) ?? []);

/** Refuses while the machine or the project says nothing new starts. */
function checkMayStart(item: Item, repo: Repo): void {
  const status = readStatus();
  if (asBool(status.paused)) throw new Refusal('Paused (Status.md `paused`): nothing new starts. `wst resume` to carry on.');
  const until = String(status.usage_limit_until ?? '');
  if (until && new Date(until) > now()) throw new Refusal(`The usage limit is in force until ${until}.`);
  const problems = Array.isArray(status.repo_problems) ? status.repo_problems.map(String) : String(status.repo_problems ?? '').split('\n');
  const mine = problems.filter((p) => p.startsWith(`${repo.name}:`));
  if (mine.length) throw new Refusal(`${repo.name}'s note has a problem, so nothing starts there: ${mine.join(' ')}`);
  const project = getProject(linkTarget(item.props.project));
  if (project.state === 'paused') throw new Refusal(`${project.name} is paused.`);
}

/**
 * An item made from a finding, not yet built, waits until what it depends on in its repo has merged: the finding is
 * usually in that item's own new code, which one stacked on it may not change (build.R4), and it can't merge sooner
 * anyway (12/22: the 404 for person ids stopped at a decision for the owner on Helpdesk U's branch). A library item it
 * depends on has to merge too: the item is proved by the replay failing on its base and passing on HEAD, and built on
 * the library's branch both have the fix; once merged, only HEAD's pin does (12/23, the email-change limits).
 */
export const waitsForMerge = (i: Item, dep: Item): boolean => !!prop(i, 'finding') && ['', 'build'].includes(prop(i, 'stage')) && prop(dep, 'status') !== 'completed';

/** Whether something the item depends on isn't built yet, so it can't start whatever slot is free. */
export const waitsToBeBuiltOn = (i: Item, items: Item[]): boolean => list(i, 'depends_on').map(linkTarget).some((d) => {
  const dep = items.find((x) => x.name === d);
  if (!dep || prop(dep, 'status') === 'completed') return false;
  const depRepo = linkTarget(dep.props.repo);
  if (depRepo === linkTarget(i.props.repo)) return !isBuilt(dep) || waitsForMerge(i, dep);
  return depRepo !== libraryOf(linkTarget(i.props.repo))?.name || prop(dep, 'status') !== 'for-you' || !prop(dep, 'branch') || waitsForMerge(i, dep);
});

/**
 * A started item between two stages that isn't about to want a slot: its next stage isn't due for over an hour, or it
 * has waited over an hour for a hot file another item still holds. On 12/23 VAMP 20, not due until the next day, and
 * VAMP 17, nine hours behind a hot file, kept every new item out of the repos with two slots while one was free.
 */
export function cantUseSlotSoon(i: Item, items: Item[], at: Date): boolean {
  if (prop(i, 'status') !== 'active' || prop(i, 'stage_state') !== 'pending' || holds(i).some((c) => c.startsWith('slot:'))) return false;
  const due = prop(i, 'not_before');
  if (due && new Date(due).getTime() - at.getTime() >= BATCH_TURN_MS) return true;
  if (!(at.getTime() - new Date(prop(i, 'waiting_since')).getTime() >= BATCH_TURN_MS)) return false;
  try {
    hotClaims(i, getRepo(linkTarget(i.props.repo)), items);
    return false;
  } catch (e) {
    if (e instanceof Refusal) return true;
    throw e;
  }
}

/** The slots an item could start in now: its repo's on this machine, then its cloud slots (a co-dev item's, on hosts with one for the library too), less any another item holds. */
export function freeSlotsFor(item: Item, items: Item[], hosts = loadHosts()): string[] {
  const repo = getRepo(linkTarget(item.props.repo));
  const local = localSlotsFor(item, repo, items, prop(item, 'stage'), hosts);
  const codev = prop(item, 'honuware_branch') ? needLibraryOf(repo.name).name : '';
  const cloud = hosts.filter((h) => !cloudSlotRefusal(h, codev, prop(item, 'stage'), hosts) && !notStartedLately(h)).flatMap((h) => h.slots.get(repo.name) ?? []);
  return [...local, ...cloud].filter((l) => !holdersOf(`slot:${l}`, item.name, items).length && (holds(item).includes(`slot:${l}`) || !replayingInSlot(l)));
}

/** Whether the item could take that slot if it were free: a letter of its repo's, on this machine or a cloud host. */
export function couldUseSlot(item: Item, slot: string, hosts = loadHosts()): boolean {
  const repo = getRepo(linkTarget(item.props.repo));
  if (cloudLetters(repo, hosts).includes(slot)) return !prop(item, 'honuware_branch') || !!hostForSlot(repo.name, slot, hosts)?.slots.get(needLibraryOf(repo.name).name)?.length;
  return 'abcdefghij'.slice(0, Math.max(repo.slots, 1)).includes(slot);
}

/**
 * Finish before starting: a new item takes a slot only when the items already started don't need them all. One
 * that waits for a batch has given its slot back for now, and wants it again in minutes: on 12/15 a new item
 * took Beta 12.4f's that way, one stage before its review. An urgent item waits only for the urgent ones
 * already started. One that has waited
 * over an hour isn't about to want its slot: on 12/16 five items stuck at design kept fourteen from starting, with
 * both slots empty, from 7:41 AM on.
 */
export function checkTurn(item: Item, repo: Repo, items: Item[], cloud: string[] = []): void {
  const urgent = (i: Item): boolean => prop(i, 'priority').startsWith('1');
  // One that can't start until an item it depends on is built (dispatchAgent's own refusals below) isn't about to want
  // a slot, and counted it would keep that very item waiting behind it: VAMP 12 waited for Fix Person merge, which
  // waited for VAMP 12 to finish first, and kept two knottyyoga slots from five items besides, overnight (12/21).
  const waitsOnDependency = (i: Item): boolean => waitsToBeBuiltOn(i, items);
  // In For you with a list of tweaks, it's as started as one between two stages: its tweaks stage wants a slot. Not
  // counted, urgent Helpdesk useful 7a waited 80 minutes and a new item took the slot that came free (12/31).
  const wantsTweaks = (i: Item): boolean => prop(i, 'status') === 'for-you' && !signedOff(i, items) && openTweaks(i).length > 0
    && !(prop(i, 'not_before') && new Date(prop(i, 'not_before')) > now());
  // An urgent item between two stages (a batch out, a put-back) has its slot kept: another's walkthrough in it would
  // hold it up for an hour (the owner, 12/16: VAMP 1 comes before everything else).
  if (!urgent(item) && !holds(item).some((c) => c.startsWith('slot:'))) {
    const between = items.filter((i) => i.name !== item.name && urgent(i) && linkTarget(i.props.repo) === repo.name && !prop(i, 'slot') && !leadOf(i)
      && ((prop(i, 'status') === 'active' && prop(i, 'stage') !== 'ci') || prop(i, 'status') === 'waiting-batch' || wantsTweaks(i)) && !waitsTooLong(i, now()) && !waitsOnDependency(i));
    // Taking a cloud slot, the free cloud slots count: with this machine's four taken, three free ones on the hosts stayed
    // empty all evening for one urgent item (12/22).
    const free = cloud.length ? freeSlotsFor(item, items) : 'abcdefghij'.slice(0, Math.max(repo.slots, 1)).split('').filter((l) => !holdersOf(`slot:${l}`, item.name, items).length);
    if (between.length && free.length <= between.length) throw new Refusal(`${item.name} waits its turn: the free slot is kept for ${between.map((i) => i.name).join(' and ')}, which is urgent.`);
  }
  if (prop(item, 'status') !== 'queued') return;
  // One in a slot this repo hasn't (another repo's item in its slot c) needs none of these: counted, a repo with two
  // slots waited a day behind three items while one of its slots was free (12/20, the workstation_tools nightly).
  // Taking a cloud slot, the repo's cloud slots count as its own: items in them are counted, and there are more to share.
  const letters = 'abcdefghij'.slice(0, Math.max(repo.slots, 1)) + cloud.join('');
  const elsewhere = (i: Item): boolean => holds(i).some((c) => c.startsWith('slot:') && !letters.includes(c.slice(5)));
  // OQ-43 (the owner, 12/21): only items that hold one of the repo's slots, or whose next stage wants one and is pending,
  // count. One out for a batch, or at a stage that needs no slot, gave its slot back: counted, items waited their turn
  // 5.3 hours each in the week of 12/14 while about two slots were in use. The setting's 0 keeps the rule before it.
  const workflow = loadWorkflow();
  const onlySlotUsers = budget(workflow, 'turn_counts_only_slot_users') === 1;
  const wantsSlot = (i: Item): boolean => holds(i).some((c) => c.startsWith('slot:') && letters.includes(c.slice(5)))
    || (prop(i, 'status') === 'active' && prop(i, 'stage_state') === 'pending' && !!workflow.stages.get(prop(i, 'stage'))?.needsSlot) || wantsTweaks(i);
  // A merge batch's other items are in the merge slot with their lead: they want none of these.
  const started = items.filter((i) => i.name !== item.name && (['active', 'waiting-batch'].includes(prop(i, 'status')) || wantsTweaks(i)) && prop(i, 'stage') !== 'ci' && !leadOf(i) && !waitsTooLong(i, now()) && !cantUseSlotSoon(i, items, now()) && !waitsOnDependency(i) && (!urgent(item) || urgent(i)) && !elsewhere(i) && (!onlySlotUsers || wantsSlot(i)));
  if (started.length >= Math.max(repo.slots, 1) + cloud.length) throw new Refusal(`${item.name} waits its turn: ${started.map((i) => i.name).join(' and ')} started first and finish first.`);
}

/**
 * The first item this dispatcher run tried before this one and refused for want of a slot, when that item could take
 * this one now: it goes first. An item's slot comes free a while after its last stage's end wakes the dispatcher, partway down the
 * line, and went to whatever was tried next: on 12/27 two small fixes started that way before bugs of a higher
 * priority. Said once for each item in a run, so one refused again for a reason of its own never keeps a slot empty.
 */
function triedBefore(slot: string, item: Item, items: Item[]): string {
  const file = path.join(process.env.WST_RUN ?? '', 'wst.jsonl');
  if (!process.env.WST_RUN || !fs.existsSync(file)) return '';
  const calls: { command?: string; out?: unknown }[] = readText(file).trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const said = calls.filter((c) => c.command === 'dispatchAgent').map((c) => [c.out ?? ''].flat().join(' '));
  // In the order they were tried, up to this item's own first try: that order is the line's, and the items' is by name.
  const refused = [...new Set(said.map((o) => o.match(/No free slot for (.+?): /)?.[1] ?? '').filter(Boolean))];
  const ahead = refused.includes(item.name) ? refused.slice(0, refused.indexOf(item.name)) : refused;
  return ahead.find((name) => {
    const i = items.find((x) => x.name === name);
    return !!i && !FINISHED.has(prop(i, 'status')) && prop(i, 'stage_state') !== 'running' && !said.some((o) => o.includes(`came free after ${name} was tried`)) && freeSlotsFor(i, items).includes(slot);
  }) ?? '';
}

/** The stage's starting copies (D17: the section and plan-doc checks compare against them). */
function snapshot(run: string, item: Item, stage: string, head: string, mainTip: string): void {
  fs.copyFileSync(item.path, path.join(run, 'start-note.md'));
  fs.writeFileSync(path.join(run, 'known-issues.md'), knownIssues(item.name));
  const doc = prop(item, 'doc');
  const hasDoc = !!doc && fs.existsSync(doc);
  if (hasDoc) fs.copyFileSync(doc, path.join(run, 'start-doc.md'));
  // mainTip: the main branch as it was (the merge's first parent; the slot's HEAD is wherever the last stage left it).
  fs.writeFileSync(
    path.join(run, 'start.json'),
    JSON.stringify({ item: item.name, stage, at: localStamp(), head, main: mainTip, note: 'start-note.md', doc: hasDoc ? 'start-doc.md' : '', notePath: item.path, docPath: doc }, null, 2),
  );
}

/**
 * A starting stage's note, in Active\ before its prompt names it and its host gets it. Left to the tick, the move came
 * after: a cloud session wrote its hand-over in Queued\, the kernel read Active\, and its judge twice found none (12/22).
 */
function intoActive(item: Item): Item {
  const target = path.join(workVault(), 'Active', path.basename(item.path));
  if (fs.existsSync(target)) return item;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(item.path, target);
  return getItem(item.name);
}

/** Stages that put the slot where they need it themselves: the merge (a detached main), and choose (nothing). */
const OWN_CHECKOUT = new Set(['merge', 'choose']);

/**
 * A file stored with CRLFs, on a branch from before .gitattributes asked for LF, shows as changed though nobody
 * touched it, whenever git reads it instead of trusting its time. On 12/16 that kept every item out of slot c.
 * Writes such files again, and dates the index after them so git trusts the times. Leaves a real change alone.
 */
export function settleLineEndings(folder: string): void {
  const changed = git(folder, 'diff', '--name-only', '-z', 'HEAD').stdout.split('\0').filter(Boolean);
  if (!changed.length || git(folder, 'diff', '--quiet', '--ignore-cr-at-eol', 'HEAD').code !== 0) return;
  git(folder, 'checkout', '--quiet', 'HEAD', '--', ...changed);
  const after = new Date(Date.now() + 2000);
  fs.utimesSync(path.resolve(folder, git(folder, 'rev-parse', '--git-path', 'index').stdout.trim()), after, after);
}

/**
 * An item that moves to another slot leaves its branch in the one it had, and git has a branch in one worktree at a
 * time: that slot lets go of it, unless it has uncommitted work. 12/23: AWS had no room for cloud-3, so an item of its
 * slot p was to start in f, and was refused as its branch was "already used by worktree" p.
 */
function letGoElsewhere(folder: string, branch: string): void {
  const slots = path.resolve(path.dirname(folder)).toLowerCase();
  for (const entry of git(folder, 'worktree', 'list', '--porcelain').stdout.split(/\r?\n\r?\n/)) {
    const other = /^worktree (.+)$/m.exec(entry)?.[1] ?? '';
    if (!other || !entry.split(/\r?\n/).includes(`branch refs/heads/${branch}`)) continue;
    // Only another slot: never the repo's own folder, the owner's checkout.
    if (path.resolve(path.dirname(other)).toLowerCase() !== slots || !fs.existsSync(other)) continue;
    if (git(other, 'status', '--porcelain', '--untracked-files=no').stdout.trim()) throw new Refusal(`${branch} has uncommitted changes in the slot ${other}, so it can't move to ${folder}.`);
    git(other, 'checkout', '--quiet', '--detach');
  }
}

/**
 * Puts the slot where the stage starts. Explore, on the main branch detached: its settings (hostile)
 * deny `git checkout`, so the kernel moves it. Any other stage on an item that already has a branch,
 * on that branch: the slot is usually still there from the stage before, but not when the item comes
 * back to a stage in a fresh slot (an escalation answered, a restart, the owner's for-you round). The
 * review, fix, walkthrough and break-it prompts read the branch from HEAD, and the snapshot's diff is
 * taken from it. Leaving the slot is the kernel's too: releaseSlot detaches it when the closer frees it.
 */
export function placeSlot(folder: string, branch: string, stage: string, main: string): void {
  if (OWN_CHECKOUT.has(stage) || !fs.existsSync(path.join(folder, '.git'))) return;
  const target = stage === 'explore' ? main : branch;
  if (!target) return;
  settleLineEndings(folder);
  if (stage !== 'explore') {
    if (!revParse(folder, `refs/heads/${branch}`)) return; // not made yet: the build makes it
    if (git(folder, 'symbolic-ref', '--quiet', '--short', 'HEAD').stdout.trim() === branch) return;
  } else if (git(folder, 'symbolic-ref', '-q', 'HEAD').code !== 0 && revParse(folder, 'HEAD') === revParse(folder, `refs/heads/${main}`)) {
    return;
  }
  if (git(folder, 'status', '--porcelain', '--untracked-files=no').stdout.trim()) throw new Refusal(`The slot ${folder} has uncommitted changes, so it can't be put on ${target}.`);
  if (stage !== 'explore') letGoElsewhere(folder, branch);
  const r = stage === 'explore' ? git(folder, 'checkout', '--quiet', '--detach', main) : git(folder, 'checkout', '--quiet', branch);
  if (r.code !== 0) throw new Refusal(`Couldn't put the slot ${folder} on ${target}: ${(r.stderr || r.stdout).trim()}`);
  settleLineEndings(folder);
}

/**
 * Makes a slot's worktree the first time an item needs it, on the main branch, detached (as skills\new-slot does). On
 * 12/16 VAMP 2's library half was sent to honuware's slot b, which nobody had ever made, and blocked at once.
 */
export function makeSlot(repo: Repo, folder: string): void {
  if (fs.existsSync(path.join(folder, '.git'))) return;
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  // A worktree whose folder was deleted is still on git's list, and would refuse to be made again.
  git(repo.folder, 'worktree', 'prune');
  const r = git(repo.folder, 'worktree', 'add', '--quiet', '--detach', folder, repo.main);
  if (r.code !== 0) throw new Refusal(`The slot ${folder} can't be made: ${(r.stderr || r.stdout).trim()}`);
}

/** The full commit ids on the lines of an app's code at `rev` that say which commit of the library it builds with (the library note's `pin_pattern` and `pin_files`). */
function pinsAt(app: Repo, library: CoDevLibrary, rev: string): string[] {
  const r = git(app.folder, 'grep', '-h', '-E', library.unmerged.pinPattern, rev, '--', library.unmerged.pinFiles);
  return r.code === 0 ? [...new Set(r.stdout.match(/\b[0-9a-f]{40}\b/g) ?? [])] : [];
}

/**
 * The library commits the app's main branch pins that `branch` in the library doesn't have. One the library doesn't know is left out: nothing can be told about it.
 */
export function pinsMissing(app: Repo, library: CoDevLibrary, branch: string): string[] {
  const pins = pinsAt(app, library, `refs/heads/${app.main}`);
  return pins.filter((p) => !!revParse(library.folder, p) && !!revParse(library.folder, `refs/heads/${branch}`) && !isAncestor(library.folder, p, `refs/heads/${branch}`));
}

/**
 * The library branch of a half `dep` was built on that has merged, while the code `item` starts from (its own branch, or
 * `dep`'s) still pins a library without it: the pin moves only in `dep`'s merge, which has cleared its
 * `honuware_branch` by then. Empty when there's none, or no pin to tell by.
 */
function mergedHalf(item: Item, dep: Item, items: Item[], app: Repo): string {
  const library = libraryOf(app.name);
  if (!library) return '';
  const from = [prop(item, 'branch'), prop(dep, 'branch')].find((b) => b && revParse(app.folder, `refs/heads/${b}`));
  if (!from) return '';
  const halves = list(dep, 'depends_on').map((d) => items.find((i) => i.name === linkTarget(d)))
    .filter((d): d is Item => !!d && linkTarget(d.props.repo) === library.name && prop(d, 'status') === 'completed' && !!prop(d, 'branch') && !!prop(d, 'merge_commit'));
  if (!halves.length) return '';
  const pins = pinsAt(app, library, `refs/heads/${from}`).filter((p) => !!revParse(library.folder, p));
  if (!pins.length) return '';
  const half = halves.find((h) => !!revParse(library.folder, prop(h, 'merge_commit')) && !pins.some((p) => isAncestor(library.folder, prop(h, 'merge_commit'), p)));
  return half ? prop(half, 'branch') : '';
}

/**
 * Once the library half on `branch` has merged and its branch is gone: the library commit that `rev`, the app's code
 * the stage works on, pins, when that has every half the item builds on. The library's main branch may have moved on
 * past what that code compiles with (12/23, the cart's pay bar: honuware had gained a request_fields.h, a name
 * knottyyoga's older master still had itself, and no gate could pass). Empty, and the main branch is used as before,
 * when the pin lacks a half, can't be told, or the item has library commits of its own still to merge.
 */
function mergedPin(item: Item, items: Item[], app: Repo, library: CoDevLibrary, branch: string, rev: string): string {
  if (!rev || revParse(library.folder, `refs/heads/${branch}`)) return '';
  const halves = [...dependenciesOf(item.name, items)].map((d) => items.find((i) => i.name === d)).filter((d): d is Item => !!d && linkTarget(d.props.repo) === library.name);
  if (!halves.some((h) => prop(h, 'branch') === branch) || strayBranches(item, items).length) return '';
  const pins = pinsAt(app, library, rev).filter((p) => !!revParse(library.folder, p));
  if (pins.length !== 1) return '';
  const has = (h: Item): boolean => !!prop(h, 'merge_commit') && !!revParse(library.folder, prop(h, 'merge_commit')) && isAncestor(library.folder, prop(h, 'merge_commit'), pins[0]);
  return halves.every(has) ? pins[0] : '';
}

/** Puts the library's slot on the branch an app is built on, detached: the app's stages read it and never change it. `pin`: where, once that branch has merged (mergedPin). */
export function placeLibrary(library: Repo, slot: string, branch: string, pin = ''): void {
  const { folder } = slotPlace(library, slot);
  makeSlot(library, folder);
  settleLineEndings(folder);
  // Merged and deleted since: the app's pin has it, or the main branch.
  const tip = revParse(folder, `refs/heads/${branch}`) || pin || revParse(folder, `refs/heads/${library.main}`);
  if (revParse(folder, 'HEAD') === tip && git(folder, 'symbolic-ref', '-q', 'HEAD').code !== 0) return;
  if (git(folder, 'status', '--porcelain', '--untracked-files=no').stdout.trim()) throw new Refusal(`The slot ${folder} has uncommitted changes, so it can't be put on ${branch}.`);
  const r = git(folder, 'checkout', '--quiet', '--detach', tip);
  if (r.code !== 0) throw new Refusal(`The slot ${folder} can't be put on ${branch}: ${(r.stderr || r.stdout).trim()}`);
}

export function headOf(folder: string): string {
  return folder && fs.existsSync(folder) ? revParse(folder, 'HEAD') : '';
}

/** Whether dispatchAgent starts the session (sessions, 8.1): not with --no-start or WST_NO_START=1 (scripted runs, C2). */
/** An item that kept its cloud slot: what's slow to send goes to it before the lock is taken (sync.ts sendMediaAhead). */
function sendAhead(name: string, stage: string): void {
  const item = listItems().find((i) => i.name === name);
  const host = item && prop(item, 'slot') ? hostForSlot(linkTarget(item.props.repo), prop(item, 'slot')) : undefined;
  if (host) sendMediaAhead(host, item!, stage || prop(item!, 'stage'));
}

export const startsSessions = (args: Args): boolean => !args['no-start'] && process.env.WST_NO_START !== '1';

/** What a start or a resume was decided to be: only words to answer with, or what to do. */
export interface ResumeDecision { item: Item; stage: string; run: string; cwd: string; lines: string[] }

/** --resume: an interrupted stage carries on in its own session, within 48 hours and 3 resumes (Workflow.md § Budgets). */
export function decideResume(item: Item, args: Args): { lines: string[] } | { resume: ResumeDecision } {
  const { workflow } = ctx();
  if (prop(item, 'stage_state') !== 'running') throw new Refusal(`${item.name}'s ${prop(item, 'stage') || 'stage'} isn't running; there's nothing to resume.`);
  const run = prop(item, 'run');
  const s = sessionState(run);
  if (s.state !== 'interrupted') throw new Refusal(`${item.name}'s session is ${s.state}, not interrupted.`);
  // A session on a cloud slot's host resumes there, once the host answers (the tick tries every 10 minutes).
  const host = runHost(run);
  if (host && !reachable(host)) throw new Refusal(`${item.name}'s ${prop(item, 'stage')} session ran on ${host.name}, which doesn't answer: it resumes there once it does.`);
  const started = prop(item, 'session_started') || s.started;
  if (started && now().getTime() - new Date(started).getTime() > 48 * 3600_000) throw new Refusal(`${item.name}'s ${prop(item, 'stage')} session started ${started}, more than 48 hours ago: restart it (--restart), don't resume it.`);
  const resumes = num(item, 'resumes') + 1;
  const limit = budget(workflow, 'resumes');
  if (resumes > limit) {
    blockItem(item, `the ${prop(item, 'stage')} stage stopped ${limit} times`);
    return { lines: [`${item.name} is blocked: the ${prop(item, 'stage')} stage stopped ${limit} times.`] };
  }
  if (args['dry-run'] || process.env.WST_DRY_RUN === '1') return { lines: [`would resume ${item.name}'s ${prop(item, 'stage')} (resume ${resumes} of ${limit})`] };
  const written = writeItem(item, { resumes });
  return { resume: { item: written, stage: prop(item, 'stage'), run, cwd: itemFolder(written), lines: [`resumed ${item.name}'s ${prop(item, 'stage')} (resume ${resumes} of ${limit})`, `run folder: ${run}`] } };
}

interface LastAttempt { run: string; head: string; ended: string; unmet: string[]; judged: string[]; note?: string }

/** What the judges failed the last time a run's closer asked them: only the closer runs them, so the Stop hook's list never has it. */
function lastJudged(run: string): string[] {
  const file = path.join(run, 'verdicts.jsonl');
  const verdicts: { at?: string; id?: string; kind?: string; ok?: boolean; why?: string; lost?: boolean }[] = [];
  for (const line of fs.existsSync(file) ? readText(file).split(/\r?\n/).filter(Boolean) : []) {
    try {
      verdicts.push(JSON.parse(line));
    } catch {
      /* half a line: the runner was stopped while writing it */
    }
  }
  const judged = verdicts.filter((v) => v.kind === 'judge');
  const at = judged.at(-1)?.at;
  return judged.filter((v) => v.at === at && !v.ok && !v.lost).map((v) => `${v.id}: ${v.why ?? ''}`);
}

/**
 * The attempt before this one, when it was at the same stage: where the stage started, why it ended, and what its
 * Stop hook last found unmet. Without the stage's start, the break-it review of a restarted fix read no commits at
 * all, and the checks that ask "did a page change?" saw none (the pilot, 12/15).
 */
export function lastAttempt(run: string, stage: string, folder: string, head: string): LastAttempt | null {
  const json = (name: string): Record<string, unknown> => {
    try {
      return JSON.parse(readText(path.join(run, name))) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  if (!run || json('start.json').stage !== stage) return null;
  const started = String(json('start.json').head ?? '');
  const hooks = path.join(run, 'hooks.jsonl');
  const stops = fs.existsSync(hooks) ? readText(hooks).split(/\r?\n/).filter((l) => l.includes('"hook":"stop"')) : [];
  let unmet: string[] = [];
  try {
    const stop = JSON.parse(stops.pop() ?? '{}') as { allow?: boolean; unmet?: string[] };
    unmet = stop.allow ? [] : stop.unmet ?? [];
  } catch {
    /* half a line: the runner was stopped while writing it */
  }
  // A branch that was rebased since no longer holds the old start.
  return { run, head: started && isAncestor(folder, started, head) ? started : '', ended: String(json('end.json').reason ?? ''), unmet, judged: lastJudged(run), note: String(json('put-back.json').note ?? '') };
}

/** What a new attempt is told first, so it carries on and doesn't do the stage over. */
function lastAttemptText(item: Item, last: LastAttempt, head: string): string {
  const passed = latestPerGate(readGateRows(item.name).filter((r) => sameCommit(r.commit, head))).filter((r) => r.passed);
  return [
    '## What the last attempt left', '',
    `An earlier attempt at this stage ended${last.ended ? ` (${last.ended})` : ''} before its closer ran. Its commits are on the branch and its writing is in the note. **Carry on from there: check what's done, and do only what's left.**`, '',
    `- **The stage's commits:** \`git log --oneline ${(last.head || head).slice(0, 9)}..HEAD\`. The stage's starting commit is \`${(last.head || head).slice(0, 9)}\`, not today's \`HEAD\`.`,
    passed.length
      ? `- **Gates already passed on \`${head.slice(0, 9)}\`:** ${passed.map((r) => `${r.gate} (${r.line})`).join('; ')}. Don't run them again unless you commit something.`
      : `- **Gates:** none has passed on \`${head.slice(0, 9)}\` yet.`,
    // The explore run of 12/20 checked the last attempt's servers with curl before writing its plan again, and its
    // closer was refused three times: "check what's done" read as coming before "write the plan first".
    `- **Its run folder was \`${last.run}\`; yours is new.** A file your criteria want in your run folder isn't in it yet: write it again there (from the last one's, if that helps). A criterion that wants a file written before a command counts in this session only: write that file before any such command, even one that only checks what the last attempt left.`,
    ...(last.note ? [`- **Why it was put back:** ${last.note.replace(/\s+/g, ' ').slice(0, 1500)}`] : []),
    ...(last.unmet.length ? ['- **Unmet when it last tried to finish** (some may be done since; check each):', ...last.unmet.map((u) => `  - ${u.replace(/\s+/g, ' ').slice(0, 700)}`)] : []),
    // Video W15's second build (12/23) was told of a missing gate only, not the tests its judge had named, and was blocked for them.
    ...(last.judged.length ? ['- **What the judge last sent back** (some may be done since; check every part, as the judge will read it all again):', ...last.judged.map((u) => `  - ${u.replace(/\s+/g, ' ').slice(0, 4000)}`)] : []),
    '',
  ].join('\n');
}

/** Put back at another stage than it stopped in (a review out of rounds goes on at the fix): the reason alone, as that stage starts afresh. */
function putBackText(run: string): string {
  let note = '';
  try {
    note = String((JSON.parse(readText(path.join(run, 'put-back.json'))) as { note?: string }).note ?? '');
  } catch {
    /* not put back */
  }
  return note && `## Why this item was put back\n\n${note.replace(/\s+/g, ' ').slice(0, 1500)}\n`;
}

/** --restart: an ended or too-old stage counts one attempt and starts again from its prompt. */
function restartStage(item: Item): Item {
  if (prop(item, 'stage_state') !== 'running') return item;
  const s = sessionState(prop(item, 'run'));
  if (s.state === 'alive') throw new Refusal(`${item.name}'s ${prop(item, 'stage')} session is still running.`);
  const attempts = num(item, 'attempts') + 1;
  const limit = budget(ctx().workflow, 'attempts');
  if (attempts >= limit) {
    blockItem(writeItem(item, { attempts }), `the ${prop(item, 'stage')} stage ended ${attempts} times without meeting its criteria`);
    throw new Refusal(`${item.name} is blocked: ${attempts} attempts at ${prop(item, 'stage')}.`);
  }
  return writeItem(item, { attempts, stage_state: 'pending' });
}

/**
 * breakit-review's `{finding_file}`: each finding in `## Break it` whose decision is `fix in the item`, as the
 * note lists it (the fix's answer included), then the finding's own note: what happened, the steps, what should.
 */
export function fixFindingsText(item: Item): string {
  const lines = getSection(item.text, 'Break it') ?? [];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^- \*\*B\d+\.\*\*/.test(lines[i])) continue;
    const nested: string[] = [];
    for (let k = i + 1; k < lines.length && /^\s+\S/.test(lines[k]); k++) nested.push(lines[k]);
    if (!nested.some((n) => /^\s+- Decision: fix in the item\b/.test(n))) continue;
    out.push(lines[i], ...nested, '');
    const name = lines[i].match(/\[\[([^\]|]+)/)?.[1];
    if (!name) continue;
    try {
      out.push('The finding:', '', readText(path.join(workVault(), 'Findings', `${name}.md`)).replace(/^---[\s\S]*?\n---\n/, '').trim(), '', '---', '');
    } catch {
      out.push(`(its note, ${name}, isn't in Findings.)`, '');
    }
  }
  return out.length ? out.join('\n') : 'No finding in `## Break it` has the decision `fix in the item`.\n';
}

/** Why the item can't be built on `base`, another item's branch: something it depends on is in the main branch and not in `base`. Empty when it can. */
function mergedNotIn(item: Item, items: Item[], repo: ReturnType<typeof getRepo>, base: string): string {
  const main = `refs/heads/${repo.main}`;
  const tip = `refs/heads/${base}`;
  // A base whose branch is gone has merged: the item is restacked onto the main branch first (dispatcher.R3).
  if (!base || base === repo.main || !revParse(repo.folder, tip)) return '';
  const missing = list(item, 'depends_on').map((d) => items.find((i) => i.name === linkTarget(d))).filter((d): d is Item => {
    if (!d || linkTarget(d.props.repo) !== repo.name || prop(d, 'branch') === base) return false;
    const at = [prop(d, 'merge_commit'), prop(d, 'branch') && `refs/heads/${prop(d, 'branch')}`].find((r) => r && revParse(repo.folder, r));
    return !!at && isAncestor(repo.folder, at, main) && !isAncestor(repo.folder, at, tip);
  });
  if (!missing.length) return '';
  const under = items.find((i) => prop(i, 'branch') === base)?.name ?? base;
  return `${item.name} waits for ${under} to merge: it also builds on ${missing.map((d) => d.name).join(' and ')}, merged into ${repo.main} and not in ${base}.`;
}

/** The owner put a blocked item back: its `status` is `active` or `queued` again, with why it was blocked still on it. */
const isPutBack = (item: Item): boolean => ['active', 'queued'].includes(prop(item, 'status')) && prop(item, 'stage_state') !== 'running' && !!prop(item, 'blocked_reason');

/**
 * The tick's part of that: clears what the block left behind, and starts the stage's budgets again. The
 * dispatcher read the pilot's 12.4a as still blocked from its `waiting` ("waits for the owner") and
 * `blocked_reason`, though its status was active (12/15). Returns the items it cleared.
 */
export function clearPutBack(): string[] {
  return withLock(() => listItems().filter(isPutBack).map((item) => {
    // For dispatchAgent, once the properties no longer say it: the next run carries this one on.
    const run = prop(item, 'run');
    if (run && fs.existsSync(run)) fs.writeFileSync(path.join(run, 'put-back.json'), JSON.stringify({ at: localStamp() }));
    writeItem(item, { ...STAGE_BUDGETS, blocked_reason: '', waiting: '', waiting_since: '' });
    return item.name;
  }));
}

/** A stage that may start, with all that was decided about it. Nothing is written yet, and nothing done. */
export interface Dispatch {
  item: Item;
  items: Item[];
  repo: Repo;
  stage: string;
  values: Record<string, PropertyValue>;
  slot: string;
  claims: string[];
  folder: string;
  host?: Host;
  placeholders: Record<string, string>;
  reviewFindings: string;
  putBack: boolean;
  companions: Item[];
  batchNames: string[];
  companionValues: (c: Item) => Record<string, PropertyValue>;
  inBatch: string;
}

/** What the slot is to be, for whoever prepares it. */
export interface SlotWork { repo: string; slot: string; stage: string; branch: string; libraryBranch: string; libraryPin: string }

/**
 * dispatchAgent: claims the slot and the hot files, sets the stage, makes its run folder and starts its session.
 * Two ways (Workflow.md § The six calls): here in one go, or, for an item the setting `six_calls` covers, through the
 * calls between the kernel's two halves (worker.ts), where this only says that the item is to start.
 */
export function dispatchAgent(args: Args): string[] {
  const name = itemName(args);
  const dryRun = !!args['dry-run'] || process.env.WST_DRY_RUN === '1';
  if (!dryRun && startsSessions(args) && !args.resume) sendAhead(name, typeof args.stage === 'string' ? args.stage : '');
  return withLock(() => {
    if (!dryRun && byCalls(getItem(name))) return startByCalls(name, args);
    const decided = decideStart(args);
    if ('lines' in decided) return decided.lines;
    if ('resume' in decided) {
      const r = decided.resume;
      replaceClaims(r.item, 'its session was resumed without a claim');
      if (startsSessions(args)) startSession({ item: r.item, stage: r.stage, run: r.run, cwd: r.cwd, resume: true });
      return r.lines;
    }
    const d = decided.dispatch;
    // A stopped host is started first (auto_start; cloud.ts checks the account before any AWS call).
    if (d.host && startsSessions(args)) {
      const up = startHost(d.host, { checkAccount });
      if (!up.ok) {
        if (flag(args, 'slot')) throw new Refusal(`${name} can't start in ${slotOn(d.host, d.slot)}: ${up.why}`);
        // Nothing is written yet: choose again, with this host passed over for 10 minutes. One machine AWS has no
        // room for mustn't keep the item from the ones after it (12/22).
        recordNotStarted(d.host, up.why.replace(/\.$/, ''));
        return dispatchAgent({ ...args, restart: false });
      }
    }
    const { work, leftBehind } = slotWork(d);
    prepareSlot(work);
    const { written, run } = recordStart(d, headOf(d.folder), leftBehind);
    if (d.slot && fs.existsSync(d.folder)) writeStreamJson(written, d.repo, d.slot);
    let started = NOT_STARTED;
    if (startsSessions(args)) {
      try {
        // A cloud slot: its host gets the slot's commits, the stage's files and the run folder (sync.ts).
        if (d.host) pushDown({ run, host: d.host, shadow: d.folder, item: name, stage: d.stage });
        const pid = startSession({ item: written, stage: d.stage, run, cwd: fs.existsSync(d.folder) ? d.folder : d.repo.folder });
        started = `its session started (runner ${pid})`;
      } catch (e) {
        if (e instanceof HostUnreachable) throw new Refusal(hostGone(name, run, d.host?.name ?? '', e.message));
        startFailed(name, d.companions.map((c) => c.name), (e as Error).message);
        throw e;
      }
    }
    return startLines(d, run, started);
  });
}

export const NOT_STARTED = 'not started (--no-start): run it with WST_ITEM, WST_STAGE and WST_RUN set';

export const startLines = (d: Dispatch, run: string, started = ''): string[] => [
  `dispatched ${d.item.name}: ${d.stage}${d.slot ? ` in slot ${d.slot} (${d.folder})` : ''}${d.inBatch}`,
  `holds: ${d.claims.join(', ') || 'nothing'}`,
  `run folder: ${run}`,
  ...(started ? [started] : []),
];

/**
 * The host stopped answering while the stage's files went down: nothing ran, so nothing counts. The stage waits again
 * for a slot, and the next dispatch sends everything again (12/22: two attempts were used so). Returns what to say.
 */
export function hostGone(name: string, run: string, host: string, why: string): string {
  const back = getItem(name);
  const stage = prop(back, 'stage');
  writeItem(back, { ...releaseSlot(back).values, stage_state: 'pending' });
  appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: 'dispatchAgent', host, unreachable: why });
  return `${host || 'The host'} stopped answering while ${name}'s files went to it (${why}). No attempt counted: its ${stage} waits for a slot again.`;
}

/**
 * The session couldn't start (a prompt with a hole, say): the stage counts an attempt instead of running, and gives
 * back its slot and claims, so another item can run (run 0517's option B waited behind option A's for good).
 */
export function startFailed(name: string, companions: string[], why: string): void {
  sessionEnded({ _: [name], reason: why });
  const after = getItem(name);
  writeItem(after, { ...releaseSlot(after).values, ...(companions.length ? { merge_batch: [] } : {}) });
  for (const c of companions) releaseCompanion(getItem(c), `${name}'s merge session didn't start: ${why}`);
}

/**
 * Whether the item may start now, in which slot (one of `worker`'s, when a worker asks) and as what. It changes
 * nothing but a restart's attempt and a resume's count: a refusal leaves the item as it was.
 */
export function decideStart(args: Args, worker?: WorkerInfo): { lines: string[] } | { resume: ResumeDecision } | { dispatch: Dispatch } {
  const name = itemName(args);
  const dryRun = !!args['dry-run'] || process.env.WST_DRY_RUN === '1';
  return withLock(() => {
    const { workflow } = ctx();
    assertTransitionsMatch(workflow);
    let items = listItems();
    let item = items.find((i) => i.name === name) ?? getItem(name);
    const repo = getRepo(linkTarget(item.props.repo));
    // A batch's other items are merged by its lead's session: nothing starts, resumes or restarts them on their own.
    const lead = prop(item, 'status') === 'active' && prop(item, 'stage') === 'merge' ? leadOf(item) : '';
    if (lead) throw new Refusal(`${item.name} merges in ${lead}'s batch: ${lead}'s merge session merges it, and nothing starts for it on its own.`);
    checkMayStart(item, repo);
    if (args.resume) return decideResume(item, args);
    if (args.restart) {
      if (dryRun) return { lines: [`would restart ${item.name}'s ${prop(item, 'stage')} as a new attempt`] };
      item = restartStage(item);
      items = listItems();
    }
    const due = prop(item, 'not_before');
    if (due && new Date(due) > now()) throw new Refusal(`${item.name} isn't due before ${displayTime(new Date(due))} (not_before)${prop(item, 'waiting') ? `: ${prop(item, 'waiting')}` : ''}.`);
    const plan = planStage(item, items, flag(args, 'stage'));
    const def = workflow.stages.get(plan.stage);
    if (!def) throw new Refusal(`Workflow.md § Stages has no stage ${plan.stage}.`);
    if (def.settings.startsWith('(none')) throw new Refusal(`${plan.stage} is a batch request: the tick sends it, not dispatchAgent.`);
    // Put back since the last tick: its stage's budgets start again, or what blocked it would block it again.
    const putBack = isPutBack(item);
    if (!putBack && num(item, 'attempts') >= budget(workflow, 'attempts')) throw new Refusal(`${item.name}'s ${plan.stage} stage has used its ${budget(workflow, 'attempts')} attempts.`);
    if (def.paysWith === 'credit') {
      const verdict = mayStart(shareFor(plan.stage), def.maxSpend);
      if (!verdict.ok) throw new Refusal(`${item.name}'s ${plan.stage} stage pays with the credit, which can't start it now: ${verdict.why}.`);
    }
    const chosen = flag(args, 'chosen');
    if (chosen && plan.stage === 'choose' && comparisonFor(item.name)?.ticked !== chosen.toUpperCase()) throw new Refusal(`--chosen ${chosen}, but the comparison note has ${comparisonFor(item.name)?.ticked || 'nothing'} ticked.`);

    let library = '';
    for (const d of list(item, 'depends_on').map(linkTarget)) {
      const dep = items.find((i) => i.name === d);
      if (!dep) throw new Refusal(`${item.name} depends on ${d}, which isn't a work item.`);
      // An option starts from its item's branch as the build left it when asking for options: the item is
      // waiting-options for exactly these, so it's as built as an option needs.
      const optionOfIt = linkTarget(item.props.option_of) === d && prop(dep, 'status') === 'waiting-options';
      // A reviewed library half is built on as it is, from its branch, so the owner gets one feature he can see, not a
      // library with nothing to look at (12/16, VAMP 2). Only a library that says how can be taken so (libraries.ts).
      const depRepo = linkTarget(dep.props.repo);
      if (depRepo !== linkTarget(item.props.repo) && prop(dep, 'status') !== 'completed') {
        if (depRepo !== libraryOf(repo.name)?.name) throw new Refusal(`${item.name} waits for ${d} to merge: it's in ${depRepo}, and ${item.name} builds on its merged version.`);
        if (prop(dep, 'status') !== 'for-you' || !prop(dep, 'branch')) throw new Refusal(`${item.name} waits for ${d}, in ${depRepo}, to be built and reviewed.`);
        if (waitsForMerge(item, dep)) throw new Refusal(`${item.name} waits for ${d}, in ${depRepo}, to merge: it fixes a finding, and its proof needs the finding still there on its base.`);
        if (library) throw new Refusal(`${item.name} waits for all but one of the ${depRepo} items it builds on to merge: they come to the owner on their own, and it builds on one library branch.`);
        library = prop(dep, 'branch');
      }
      // Stacked on an unmerged item of its own repo that builds on a library branch, it builds on that branch
      // too: its base needs what the library half adds (12/17, VAMP 5 on VAMP 2's csv_writer.h).
      // At its merge that property is cleared, and its branch pins the old library until the merge is done (12/23, Page
      // Content's rows on Video W3: its server didn't compile), so the merged half is looked up.
      const inherited = depRepo === linkTarget(item.props.repo) && prop(dep, 'status') !== 'completed' ? prop(dep, 'honuware_branch') || mergedHalf(item, dep, items, repo) : '';
      if (inherited) {
        if (library && library !== inherited) throw new Refusal(`${item.name} would build on two library branches, ${library} and ${inherited}; make one depend on the other.`);
        library = inherited;
      }
      if (depRepo === linkTarget(item.props.repo) && waitsForMerge(item, dep)) throw new Refusal(`${item.name} waits for ${d} to merge: it fixes a finding, most likely in ${d}'s own code.`);
      if (!optionOfIt && !isBuilt(dep)) throw new Refusal(`${item.name} is built on ${d}, which hasn't been built yet.`);
    }
    // The library branch must hold what the app's main branch is pinned to: built from an older library master, the
    // app's own main branch doesn't compile on it (12/22, the email-change fix: master called a honuware function
    // from 59d8325, which its hw half, branched at a46fe37, didn't have). The library half is restacked first (R3).
    if (library && plan.stage !== 'merge') {
      const from = needLibraryOf(repo.name);
      const missing = pinsMissing(repo, from, library);
      if (missing.length) {
        const half = items.find((i) => linkTarget(i.props.repo) === from.name && prop(i, 'branch') === library);
        throw new Refusal(`${item.name} builds on ${library}, which lacks ${missing.map((m) => m.slice(0, 7)).join(', ')}: ${repo.main} pins it. ${half ? half.name : 'Its library half'} needs a restack onto ${from.main} first (dispatcher.R3).`);
      }
    }

    const values: Record<string, PropertyValue> = { ...(putBack ? STAGE_BUDGETS : {}), ...plan.values, status: plan.status, stage: plan.stage, stage_state: 'running', waiting: '', waiting_since: '', blocked_reason: '', not_before: '' };
    let claims = holds(item).filter((c) => !c.startsWith('slot:') && !c.startsWith('hot:'));
    let slot = '';
    if (def.needsSlot) {
      // Hot files before slots: a hot-file clash outlasts a slot coming free, so it is the reason worth
      // reporting (scenario 12, safety run of 12/12: both slots were full, and "waits for a slot" hid it).
      const hot = plan.stage === 'merge' ? mergeClaims(item, repo, items) : hotClaims(item, repo, items);
      const coDev = !!library || !!prop(item, 'honuware_branch') || !!flag(args, 'honuware-branch');
      slot = chooseSlot(item, repo, flag(args, 'slot'), items, plan.stage, coDev ? needLibraryOf(repo.name).name : '', worker);
      if (plan.stage !== 'merge' || slot !== mergeSlot(repo)) checkTurn(item, repo, items, hostForSlot(repo.name, slot) ? cloudLetters(repo) : []);
      const before = plan.stage === 'merge' || holds(item).includes(`slot:${slot}`) ? '' : triedBefore(slot, item, items);
      if (before) throw new Refusal(`${item.name} waits its turn: slot ${slot} came free after ${before} was tried. Try ${before} again now, then go on down the line from there, this one too.`);
      claims = [...claims, `slot:${slot}`, ...hot];
    }
    values.slot = slot;
    values.holds = claims;

    const baseFlag = flag(args, 'base');
    if (!prop(item, 'branch')) {
      const project = getProject(linkTarget(item.props.project));
      values.branch = `claude/${project.shortName}/${itemSlug(item.name)}`;
      const stackable = list(item, 'depends_on')
        .map((d) => items.find((i) => i.name === linkTarget(d)))
        .filter((d): d is Item => !!d && prop(d, 'status') !== 'completed' && !!prop(d, 'branch') && linkTarget(d.props.repo) === repo.name);
      // Two unmerged ones: a branch has one base, so it waits until one of them has merged (12/21, VAMP 21 on
      // VAMP 26 and VAMP 12, both signed off), and then builds on the other.
      const open = stackable.filter((d) => !!revParse(repo.folder, `refs/heads/${prop(d, 'branch')}`) && !isAncestor(repo.folder, `refs/heads/${prop(d, 'branch')}`, `refs/heads/${repo.main}`));
      if (open.length > 1) throw new Refusal(`${item.name} waits for ${open.map((d) => d.name).join(' or ')} to merge: it builds on two unmerged branches (${open.map((d) => prop(d, 'branch')).join(', ')}), and a branch has one base.`);
      // One merged and at its CI, its merge commit in the main branch, isn't built on: the merge deletes its branch
      // (12/22, VAMP 21 on VAMP 12, with VAMP 26 completed), and the main branch has it.
      const mergedIn = (d: Item): boolean => {
        const m = prop(d, 'merge_commit');
        return !!m && !!revParse(repo.folder, m) && isAncestor(repo.folder, m, `refs/heads/${repo.main}`);
      };
      const stackedOn = open[0] ?? stackable.find((d) => !mergedIn(d));
      // The dispatcher names the base (R5); without it, the one unmerged item it depends on, else the main branch.
      // Named, it must be that item's branch: built on the main branch, the item has none of what it builds on, and
      // its build can't change base (12/21, VAMP 26 started on master while VAMP 13, its base, was still in review).
      const stackBranch = stackedOn ? prop(stackedOn, 'branch') : '';
      const unmerged = !!stackBranch && !!revParse(repo.folder, `refs/heads/${stackBranch}`) && !isAncestor(repo.folder, `refs/heads/${stackBranch}`, `refs/heads/${repo.main}`);
      if (stackedOn && unmerged && baseFlag && baseFlag !== stackBranch) throw new Refusal(`${item.name} builds on ${stackedOn.name}, which hasn't merged: its base is ${prop(stackedOn, 'branch')}, not ${baseFlag} (dispatcher.R5).`);
      const base = baseFlag || (stackedOn ? prop(stackedOn, 'branch') : repo.main);
      const commit = revParse(repo.folder, base);
      if (!commit) throw new Refusal(`The base ${base} doesn't resolve in ${repo.folder}.`);
      values.base = base;
      values.base_commit = commit;
    }
    // Its base must have all it builds on. The rest of it merged into the main branch after this base left there isn't in
    // it, and a build can't change its base (12/23, Helpdesk S: built on F's branch, without U, merged on master), so it
    // waits for the base to merge too, and is built on the main branch. An unfinished build isn't restacked onto such a base either.
    if (plan.stage === 'build' || (plan.stage === 'restack' && plan.values.resume_stage === 'build')) {
      const lacks = mergedNotIn(item, items, repo, String(values.base ?? (plan.stage === 'restack' && baseFlag ? baseFlag : prop(item, 'base'))));
      if (lacks) throw new Refusal(lacks);
    }
    const placeholders: Record<string, string> = {};
    if (plan.stage === 'restack') {
      // R3: the restack moves the branch onto the base as it is now; the stage reads both.
      const base = baseFlag || prop(item, 'base');
      const tip = flag(args, 'base-now') || revParse(repo.folder, base);
      if (!tip || revParse(repo.folder, base) !== tip) throw new Refusal(`--base-now ${tip || '(none)'} isn't ${base}'s tip in ${repo.folder}.`);
      // Its base's own stage is still adding commits: one restack once that's done (12/24: MB B1 was restacked onto a
      // commit from the middle of MB A3's tweaks, whose own gate then failed). The tick's restacks wait too (baseNeeds).
      const under = base === repo.main ? undefined : items.find((i) => i.name !== item.name && prop(i, 'branch') === base && linkTarget(i.props.repo) === repo.name);
      if (under && prop(under, 'status') === 'active' && prop(under, 'stage_state') === 'running') throw new Refusal(`${item.name} waits for ${under.name}'s ${prop(under, 'stage')} to finish: its branch is still changing, and one restack then is enough.`);
      values.base = base;
      placeholders.base_now = tip;
    }
    // breakit-review reads only the break-it fix's commits: from where the fix stage started (its run's
    // start.json, the run the item still names) to HEAD, against the findings it was to fix.
    let reviewFindings = '';
    if (plan.stage === 'breakit-review') {
      const fixRun = prop(item, 'run');
      let fixBase = '';
      try {
        fixBase = String(JSON.parse(readText(path.join(fixRun, 'start.json'))).head ?? '');
      } catch {
        fixBase = '';
      }
      if (!fixBase) throw new Refusal(`${item.name}'s last run (${fixRun || 'none'}) has no start.json head, so the break-it fix's commits can't be told apart.`);
      placeholders.fix_base = fixBase;
      placeholders.fix_commits = `${fixBase}..HEAD`;
      reviewFindings = fixFindingsText(item);
    }
    if (library) values.honuware_branch = library;
    if (flag(args, 'honuware-branch')) values.honuware_branch = flag(args, 'honuware-branch');
    // By its merge the library half is merged, and the merge stage moves the app's pin to it.
    if (plan.stage === 'merge') values.honuware_branch = '';
    // A merge batch (OQ-45): the other items of the repo that may merge now join this one's session, up to the setting.
    const merged = plan.stage === 'merge' ? unpushedMerges(repo, items)[0] : undefined;
    if (merged && merged.name !== item.name) throw new Refusal(`${item.name} merges after ${merged.name}, whose merge is on ${repo.main} already and hasn't been pushed.`);
    const batch = plan.stage === 'merge' ? pickBatch(item, items) : [item];
    const companions = batch.slice(1);
    const batchNames = batch.map((b) => b.name);
    if (companions.length) {
      values.merge_batch = batchNames;
      placeholders.batch_items = batchItemsText(batch, items);
    } else if (list(item, 'merge_batch').length) values.merge_batch = [];
    const companionValues = (c: Item): Record<string, PropertyValue> => ({
      ...STAGE_BUDGETS, status: 'active', stage: 'merge', stage_state: 'running', merge_batch: batchNames, honuware_branch: '', slot: '',
      waiting: '', waiting_since: '', blocked_reason: '', not_before: '', holds: [...holds(c).filter((h) => !h.startsWith('slot:') && !h.startsWith('hot:')), ...mergeClaims(c, repo, items)],
    });
    const inBatch = companions.length ? ` with ${companions.map((c) => c.name).join(', ')} in its batch` : '';

    const folder = slot ? slotPlace(repo, slot).folder : repo.folder;
    if (dryRun) {
      // A dry run's dispatcher works on a copy of the vault: the claim is written there, so the next
      // candidate sees this slot and these hot files taken, as it would for real. No slot, run or session.
      if (dryRunOnCopy()) {
        writeItem(item, values);
        for (const c of companions) writeItem(c, companionValues(c));
      }
      return { lines: [`would dispatch ${item.name}: ${plan.stage}${slot ? ` in slot ${slot}` : ''}${inBatch}, holding ${claims.join(', ') || 'nothing'}`] };
    }
    const host = slot ? hostForSlot(repo.name, slot) : undefined;
    return { dispatch: { item, items, repo, stage: plan.stage, values, slot, claims, folder, host, placeholders, reviewFindings, putBack, companions, batchNames, companionValues, inBatch } };
  });
}

/** What's to be done to the slot, and the commit the branch was brought up to when the last attempt had left some on its host. */
export function slotWork(d: Dispatch): { work: SlotWork; leftBehind: string } {
  const { item, items, repo, slot, values } = d;
  const leftBehind = slot ? takeLeftBehind(prop(item, 'run'), repo.folder, prop(item, 'branch'), repo.main) : '';
  const branch = String(values.branch ?? prop(item, 'branch'));
  const libraryBranch = slot ? String(values.honuware_branch ?? prop(item, 'honuware_branch')) : '';
  let libraryPin = '';
  if (libraryBranch) {
    // A restack's code is its new base's; a first build's, the base it starts from.
    const code = d.placeholders.base_now || revParse(repo.folder, `refs/heads/${branch}`) || String(values.base_commit ?? '');
    libraryPin = mergedPin(item, items, repo, needLibraryOf(repo.name), libraryBranch, code);
  }
  return { work: { repo: repo.name, slot, stage: d.stage, branch, libraryBranch, libraryPin }, leftBehind };
}

/** The doing: makes the slot if it isn't there, and puts it, and the library's beside it, where the stage starts. */
export function prepareSlot(w: SlotWork): void {
  if (!w.slot) return;
  const repo = getRepo(w.repo);
  const { folder } = slotPlace(repo, w.slot);
  makeSlot(repo, folder);
  placeSlot(folder, w.branch, w.stage, repo.main);
  if (w.libraryBranch) placeLibrary(needLibraryOf(repo.name), w.slot, w.libraryBranch, w.libraryPin);
}

/** Where prepareSlot will leave the slot's HEAD, for a claim's record, which is written before the worker does it. */
export function headToBe(d: Dispatch, w: SlotWork): string {
  const main = revParse(d.repo.folder, `refs/heads/${d.repo.main}`);
  if (!d.slot) return headOf(d.folder);
  if (d.stage === 'explore') return main;
  const tip = OWN_CHECKOUT.has(d.stage) || !w.branch ? '' : revParse(d.repo.folder, `refs/heads/${w.branch}`);
  // Its branch not made yet, or its own checkout: the slot stays as it is, or is made on the main branch.
  return tip || (fs.existsSync(path.join(d.folder, '.git')) ? headOf(d.folder) : main);
}

/** Writes the start down: the item's note, its run folder with the starting copies, and each item of its batch. */
export function recordStart(d: Dispatch, head: string, leftBehind: string): { written: Item; run: string; batch: { item: string; run: string }[] } {
  const { item, items, repo, values, slot, claims, folder, placeholders, reviewFindings, putBack, companions, batchNames, companionValues } = d;
  replaceClaims(item, 'the stage was started again');
  const run = newRunFolder(item.name, d.stage);
  values.run = run;
  values.session = '';
  values.session_started = localStamp();
  const written = intoActive(writeItem(item, values));
  const batchNotes = companions.map(intoActive);
  if (companions.length) placeholders.batch_items = batchItemsText([written, ...batchNotes], items);
  // A new attempt at the same stage: its work starts where the stage did, not where the last attempt stopped.
  const again = putBack || num(item, 'attempts') > 0 || (!!prop(item, 'run') && fs.existsSync(path.join(prop(item, 'run'), 'put-back.json')));
  const last = again ? lastAttempt(prop(item, 'run'), d.stage, fs.existsSync(folder) ? folder : repo.folder, head) : null;
  // Explore makes no commits, and each attempt is put on the main branch as it is now: its start is where it is.
  // Carrying the last attempt's start made explored-head refuse once master had moved (12/21, Explore persona 1).
  if (last && d.stage === 'explore') last.head = '';
  snapshot(run, written, d.stage, last?.head || head, revParse(repo.folder, `refs/heads/${repo.main}`));
  const told = last ? lastAttemptText(item, last, head) : again ? putBackText(prop(item, 'run')) : '';
  if (told) fs.writeFileSync(path.join(run, 'last-attempt.md'), told);
  // The build's (or fix's) last checks passed these small gaps for the review to judge (validator.ts, laterCheck). A review
  // that starts again gets the list its last attempt had.
  const lastRun = prop(item, 'run');
  const had = path.join(lastRun || run, 'seen-gaps.md');
  const gaps = d.stage === 'review' ? seenGaps(lastRun) || (fs.existsSync(had) ? readText(had) : '') : '';
  if (gaps) fs.writeFileSync(path.join(run, 'seen-gaps.md'), gaps);
  if (d.stage === 'breakit-review') {
    placeholders.finding_file = path.join(run, 'finding.md');
    fs.writeFileSync(placeholders.finding_file, reviewFindings);
  }
  if (Object.keys(placeholders).length) fs.writeFileSync(path.join(run, 'placeholders.json'), JSON.stringify(placeholders, null, 2));
  if (d.stage === 'choose') {
    // The choose stage moves the item's branch to the chosen option's tip; the check compares against these.
    const letter = comparisonFor(item.name)?.ticked ?? '';
    const option = items.find((i) => linkTarget(i.props.option_of) === item.name && prop(i, 'option') === letter);
    fs.writeFileSync(path.join(run, 'placeholders.json'), JSON.stringify({
      chosen: letter,
      chosen_tip: option ? revParse(repo.folder, `refs/heads/${prop(option, 'branch')}`) : '',
      item_tip: revParse(repo.folder, `refs/heads/${prop(written, 'branch')}`),
    }, null, 2));
  }
  appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: 'dispatchAgent', args: process.argv.slice(3), slot, holds: claims, ...(leftBehind ? { note: `the branch took the last attempt's commits, up to ${leftBehind.slice(0, 7)}` } : {}), ...(companions.length ? { batch: batchNames } : {}) });
  // Each companion is at the merge too, with a run of its own (its history, its note's and plan doc's starting
  // copies), and no session: the lead's merges it.
  const batch: { item: string; run: string }[] = [];
  const mainTip = revParse(repo.folder, `refs/heads/${repo.main}`);
  for (const c of batchNotes) {
    const cRun = newRunFolder(c.name, 'merge');
    batch.push({ item: c.name, run: cRun });
    const cWritten = writeItem(c, { ...companionValues(c), run: cRun, session: '', session_started: localStamp() });
    snapshot(cRun, cWritten, 'merge', head, mainTip);
    appendJsonl(path.join(cRun, 'wst.jsonl'), { at: localStamp(), command: 'dispatchAgent', args: process.argv.slice(3), batch: batchNames, holds: list(cWritten, 'holds'), note: `merged in ${item.name}'s batch, by its session (${run})` });
  }
  return { written, run, batch };
}

// ---------------------------------------------------------------- claim and release

/** The next migration number on {main}: one past the highest "nnnn_" in the repo's migrations file (Get-NextMigrationNumber). */
export function highestMigration(repo: Repo): number {
  if (!repo.migrations) throw new Refusal(`${repo.name}'s note has no migrations file.`);
  const text = gitOut(repo.folder, 'show', `${repo.main}:${repo.migrations.replaceAll('\\', '/')}`);
  const ids = [...text.matchAll(/"(\d{4})_/g)].map((m) => Number(m[1]));
  return ids.length ? Math.max(...ids) : 0;
}

export function claim(args: Args): string[] {
  const claimName = args._[0] ?? '';
  const name = itemName({ ...args, _: [] });
  return withLock(() => {
    const items = listItems();
    const item = items.find((i) => i.name === name) ?? getItem(name);
    const m = claimName.match(/^migration:([^:]+):(\d{4})$/);
    if (!m) throw new Refusal(`A stage claims only migration:{repo}:{nnnn}; slots, hot files and merges are the kernel's (got '${claimName}').`);
    const repo = getRepo(linkTarget(item.props.repo));
    if (m[1] !== repo.name) throw new Refusal(`${item.name} is in ${repo.name}, not ${m[1]}.`);
    const holder = holdersOf(claimName, item.name, items)[0];
    if (holder) throw new Refusal(`${holder.name} holds ${claimName}.`);
    const highest = highestMigration(repo);
    if (Number(m[2]) <= highest) throw new Refusal(`${m[2]} isn't above ${String(highest).padStart(4, '0')}, the highest on ${repo.main}.`);
    if (holds(item).includes(claimName)) return [`${item.name} already holds ${claimName}`];
    const others = holds(item).filter((c) => !c.startsWith(`migration:${repo.name}:`));
    writeItem(item, { holds: [...others, claimName], migration: m[2] });
    return [`${item.name} holds ${claimName}`];
  });
}

export function release(args: Args): string[] {
  const claimName = args._[0] ?? '';
  const name = itemName({ ...args, _: [] });
  return withLock(() => {
    const item = getItem(name);
    if (!holds(item).includes(claimName)) throw new Refusal(`${item.name} doesn't hold ${claimName}.`);
    if (claimName.startsWith('slot:')) {
      const r = releaseSlot(item);
      if (r.problem) throw new Refusal(`Not released: ${r.problem}.`);
      writeItem(item, r.values);
    } else {
      const values: Record<string, PropertyValue> = { holds: holds(item).filter((c) => c !== claimName) };
      if (claimName.startsWith('migration:')) values.migration = '';
      writeItem(item, values);
    }
    return [`${item.name} released ${claimName}`];
  });
}

// ---------------------------------------------------------------- decisions, escalation, reports

export function decisionsFile(item: string): string {
  return path.join(stateDir(), 'decisions', `${itemSlug(item)}.jsonl`);
}

export function recordDecision(args: Args): string[] {
  if (flag(args, 'finding')) {
    withLock(() => decideFinding(flag(args, 'finding'), flag(args, 'decision'), flag(args, 'because')));
    return [`${flag(args, 'finding')}: ${flag(args, 'decision')}`];
  }
  const name = itemName(args);
  if (flag(args, 'waiting')) {
    // PowerShell drops an empty argument, and `$o = wst dispatchAgent …` doesn't hold a refusal (it's on stderr): 22 items' reason became "true" (12/27).
    if (flag(args, 'waiting') === 'true') throw new Refusal('recordDecision --waiting needs the reason after it, and got none. A refusal from `wst dispatchAgent` is on stderr, so a PowerShell variable that takes its output stays empty: write the reason out.', 2);
    return withLock(() => {
      const item = getItem(name);
      if (prop(item, 'stage_state') === 'running') return [`${name} is running its ${prop(item, 'stage')}: no waiting reason needed, nothing recorded`];
      // Signed off with nothing open, it's the merge's (dispatcher.R4), not the owner's: VAMP 26 sat two hours as
      // "waits for the owner (review)" (12/21). Try the merge; the kernel's refusal is the reason.
      if (prop(item, 'status') === 'for-you' && asBool(item.props.signed_off) && !openTweaks(item).length && waitsForOwner(flag(args, 'waiting')))
        throw new Refusal(`${name} is signed off with no open tweaks: it waits for its merge, not for the owner. Dispatch it with --stage merge, and record the kernel's refusal if it gives one (dispatcher.R4).`);
      // Put back while a dispatcher worked from an older list: Helpdesk U, put back at 7:34 PM, was recorded as "blocked: waits
      // for the owner" five minutes later (12/22), which the next dispatcher can take for its state (clearPutBack).
      if (prop(item, 'status') === 'active' && prop(item, 'stage_state') === 'pending' && (/^blocked\b/i.test(flag(args, 'waiting')) || waitsForOwner(flag(args, 'waiting'))))
        throw new Refusal(`${name} isn't blocked any more: it's active, and its ${prop(item, 'stage')} is pending. Dispatch it, and record the kernel's refusal if it gives one.`);
      // It reached the owner while a dispatcher worked from an older list: Helpdesk 6e, for-you at 11:55 PM, was recorded as
      // "waits for the design request" a minute later (12/31), and the next two dispatchers copied it.
      if (prop(item, 'status') === 'for-you' && /^waits for (the design re(quest|check)|triage of)\b/i.test(flag(args, 'waiting')))
        throw new Refusal(`${name} has no batch to wait for any more: it's for-you. Read its state again with \`wst getTaskStatus "${name}"\`, and record what it waits for now (dispatcher.R4).`);
      // The same wait keeps its start, and so does a wait on a batch however it's worded: the hour it may hold others up runs from there.
      const same = prop(item, 'waiting_since') && (prop(item, 'waiting') === flag(args, 'waiting') || prop(item, 'status') === 'waiting-batch');
      writeItem(item, { waiting: flag(args, 'waiting'), waiting_since: same ? prop(item, 'waiting_since') : localStamp() });
      return [`${name}: ${flag(args, 'waiting')}`];
    });
  }
  const text = flag(args, 'text');
  if (!text) throw new Refusal('recordDecision needs --text "<the choice and why>" (or --waiting, or --finding with --decision).');
  const kind = flag(args, 'kind') || '1';
  if (!['1', '2', '4'].includes(kind)) throw new Refusal(`--kind is 1 (engineering), 2 (a studio setting) or 4 (only the owner, can't be shown), not ${kind}; kind 3 is requestOptions.`);
  if (kind === '2' && !flag(args, 'setting')) throw new Refusal('A kind 2 choice is a studio setting: give --setting "<its name, where it lives, and its default>".');
  appendJsonl(decisionsFile(name), { at: localStamp(), stage: process.env.WST_STAGE ?? '', kind, text, setting: flag(args, 'setting') });
  return [`recorded for ${name}: ${text}`];
}

/**
 * The note with why a stage stopped, as a dated part at the end of `## Hand-over`. `blocked_reason` is
 * cleared when the next stage starts, and not every stage may write there itself (the walkthrough
 * can't), so the next session, and the owner reading the note, would never see it.
 */
export function withStopped(text: string, stage: string, reason: string, word = 'Stopped'): string {
  const kept = (getSection(text, 'Hand-over') ?? []).filter((l) => !/^\*Written by .*\*$/.test(l));
  const label = stage ? stage[0].toUpperCase() + stage.slice(1) : 'Stopped';
  // Never a raw `<` outside a code span (hand-over.md rule 8).
  const said = reason.replace(/\s+/g, ' ').trim().split(/(`[^`]*`)/).map((p) => (p.startsWith('`') ? p : p.replace(/(?<!\\)</g, '\\<'))).join('');
  return setSection(text, 'Hand-over', [...kept, ...(kept.length ? [''] : []), `**${label}, ${displayTime().split(' ')[0]}:**`, `- **${word}:** ${said}`]);
}

/** The next time the clock reads HH:mm after `at`: today, or tomorrow when that's past. */
export function nextTime(text: string, at: Date): Date {
  const m = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new Refusal(`--retry-after takes a time of day like 00:20, not '${text}'.`);
  const on = (days: number): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate() + days, Number(m[1]), Number(m[2]));
  return on(0) > at ? on(0) : on(1);
}

/**
 * escalateToHuman --retry-after: nothing for the owner to do, only a time to wait for (a walkthrough just before
 * midnight). The stage stays pending with `not_before`, its slot goes to other work, and nobody is told.
 */
function retryLater(name: string, reason: string, time: string): string[] {
  const at = nextTime(time, now());
  return withLock(() => {
    const item = getItem(name);
    if (!prop(item, 'stage')) throw new Refusal(`${name} has no stage to start again.`);
    const released = releaseSlot(item);
    if (released.problem) return [`${blockItem(item, reason).name} is blocked: ${reason} (and ${released.problem})`];
    const waiting = `${reason}; again at ${displayTime(at)}`;
    writeItem(item, { ...released.values, stage_state: 'pending', not_before: localStamp(at), waiting, waiting_since: localStamp() });
    return [`${name}'s ${prop(item, 'stage')} waits: ${waiting}. The dispatcher starts it then; end your session.`];
  });
}

/**
 * escalateToHuman --already-done <commit>: a build that finds its work on the main branch already completes the item.
 * On 12/22 two such fixes sat in For you as blocked, though the owner had nothing to do in either. The kernel checks what
 * it can: the commit is on the main branch, and the item's branch has none of its own.
 * The commit may be on another repo's main branch instead: the workflow's own files (the spelling check's word list,
 * 12/24) are in workstation_tools, and what was noticed on a library's card can be the app's to paint, and fixed there
 * (the helpdesk card's Confirm button, 12/24). The item's own repo is looked in first. And a branch built on an
 * unmerged item has that item's commits, which aren't its own: it's compared with its base too.
 */
function alreadyDone(name: string, reason: string, commit: string): string[] {
  return withLock(() => {
    const item = getItem(name);
    if (prop(item, 'stage') !== 'build' || prop(item, 'stage_state') !== 'running') throw new Refusal(`--already-done is a running build's: ${name} is ${prop(item, 'status')}, at ${prop(item, 'stage') || 'no stage'} (${prop(item, 'stage_state') || 'not started'}).`);
    const repo = getRepo(linkTarget(item.props.repo));
    const main = `refs/heads/${repo.main}`;
    const others = listRepos().filter((r) => r.name !== repo.name);
    const at = [repo, ...others].find((r) => {
      const found = revParse(r.folder, commit);
      return !!found && isAncestor(r.folder, found, `refs/heads/${r.main}`);
    });
    if (!at) throw new Refusal(`--already-done takes the commit on ${repo.main} that did it: ${commit} isn't on ${repo.main}${others.length ? `, nor on the main branch of ${others.map((r) => r.name).join(', ')}` : ''}.`);
    const sha = revParse(at.folder, commit);
    const where = at === repo ? repo.main : `${at.name}'s ${at.main}`;
    const branch = `refs/heads/${prop(item, 'branch')}`;
    const base = prop(item, 'base_commit');
    const own = !isAncestor(repo.folder, branch, main) && !(base && isAncestor(repo.folder, branch, base));
    if (prop(item, 'branch') && revParse(repo.folder, branch) && own) throw new Refusal(`${prop(item, 'branch')} has commits ${repo.main} doesn't: there is something to merge, so close the build (wst requestReview).`);
    const released = releaseSlot(item);
    if (released.problem) throw new Refusal(`${name} can't be completed: ${released.problem}.`);
    writeItem(item, { ...released.values, status: 'completed', stage_state: 'done', completed_on: today(), blocked_reason: '', waiting: '', waiting_since: '' });
    writeNoteBody(getItem(name), (text) => withStopped(text, 'build', `${reason} (${sha.slice(0, 8)} on ${where})`, 'Already done'));
    return [`${name} is complete: ${where} had it already, in ${sha.slice(0, 8)}.`];
  });
}

/** Words that give the session's own money or turns as why it stops. */
const NEARLY_SPENT = /\b(?:r[au]n|runs|running|is|was|nearly|almost) out of (?:(?:its|the|my|this session's) )?(?:budget|money|turns)\b|\bbudget\b[^.;]{0,40}\b(?:is|was) (?:nearly |almost |all )?(?:used up|spent|gone)\b/i;

/**
 * A session nearly out of money or turns goes on until it's stopped, and a new one carries on (common.R14). The rule
 * alone didn't hold: VAMP 24's build blocked its item at $14.77 of 15 (12/27), as Video W11's had (12/23). Refused
 * once a session, as a reason may only mention it: the same command given again goes through. Not once the kernel's
 * own count of gate runs is used up.
 */
function refuseNearlySpent(item: Item, reason: string): void {
  const run = prop(item, 'run');
  if (process.env.WST_ITEM !== item.name || prop(item, 'stage_state') !== 'running' || !run || !NEARLY_SPENT.test(reason)) return;
  if (num(item, 'gate_runs') >= budget(ctx().workflow, 'gate_runs')) return;
  const told = path.join(run, 'nearly-spent.json');
  if (fs.existsSync(told)) return;
  fs.writeFileSync(told, JSON.stringify({ at: localStamp(), reason }));
  throw new Refusal("Being nearly out of money or turns doesn't block an item (common.R14): commit what's done, write what's left in your section, and go on with it until the session stops. A new session then carries on from there by itself. If something else stops this stage, whatever the budget, give the same command again, with that as the reason.");
}

export function escalateToHuman(args: Args): string[] {
  const name = itemName(args);
  const reason = flag(args, 'reason');
  if (!reason) throw new Refusal('escalateToHuman needs --reason "…".');
  const decision = !!args.decision;
  if (args['already-done'] !== undefined) {
    if (decision || args['retry-after']) throw new Refusal('--already-done completes the item: it goes with neither --decision nor --retry-after.');
    return alreadyDone(name, reason, flag(args, 'already-done'));
  }
  if (args['retry-after']) {
    if (decision) throw new Refusal('--decision waits for the owner and --retry-after for a time: give one of them.');
    return retryLater(name, reason, flag(args, 'retry-after'));
  }
  return withLock(() => {
    const item = getItem(name);
    const lead = prop(item, 'stage') === 'merge' ? leadOf(item) : '';
    if (lead) throw new Refusal(`${name} merges in ${lead}'s batch: escalate ${lead}, whose session merges it, or take it out with \`wst dropBatch --only "${name}" --reason "…"\`.`);
    if (decision) {
      const section = (getSection(item.text, 'Decision needed') ?? []).join('\n');
      if (!/default/i.test(section)) throw new Refusal('A decision goes to the owner with a default: write it under `## Decision needed` (templates\\sections\\decision-needed.md) first.');
    } else refuseNearlySpent(item, reason);
    const released = releaseSlot(item);
    const values: Record<string, PropertyValue> = {
      ...released.values,
      status: decision ? 'waiting-decision' : 'blocked',
      stage_state: prop(item, 'stage') ? 'pending' : '',
      blocked_reason: decision ? '' : released.problem ? `${reason} (and ${released.problem})` : reason,
    };
    const written = writeItem(item, values);
    const key = decision ? 'escalateDecision' : 'escalateBlocked';
    const notice = tell(written, key, { reason }, decision ? 'decision' : reason);
    if (notice) writeItem(getItem(name), { notified: [...list(written, 'notified'), notice] });
    // A decision is already in the note, under `## Decision needed`.
    if (!decision) writeNoteBody(getItem(name), (text) => withStopped(text, prop(item, 'stage'), reason));
    return [`${name} is ${values.status}: ${reason}`];
  });
}

/**
 * dropBatch (OQ-45, Workflow.md § Pushing, *When a batch can't be merged*): a batch merge session's way out when the
 * items won't merge, or pass the gates, together. The slot goes back to the main branch, detached, with nothing of
 * the merges. `--only <item>`: that one item leaves the batch (it was clear which breaks it), and the session starts
 * its merges again with the rest. Otherwise every item goes back to the line, each to merge alone (`merge_alone`), at
 * the merge, pending; the lead's session ends. Neither counts an attempt or a put-back.
 */
export function dropBatch(args: Args): string[] {
  const reason = flag(args, 'reason');
  if (!reason) throw new Refusal('dropBatch needs --reason "…".');
  const own = process.env.WST_ITEM ?? '';
  return withLock(() => {
    const lead = own ? getItem(own) : null;
    if (!lead || process.env.WST_STAGE !== 'merge' || !leadsBatch(lead) || prop(lead, 'stage') !== 'merge' || prop(lead, 'stage_state') !== 'running') {
      throw new Refusal("dropBatch is a batch merge session's own: only the session that leads a merge batch may drop it.");
    }
    const names = list(lead, 'merge_batch');
    const only = flag(args, 'only');
    if (only && !names.slice(1).includes(only)) throw new Refusal(`${only} isn't one of the others in ${lead.name}'s batch (${names.slice(1).join(', ')}); to drop the whole batch, leave out --only.`);
    const repo = getRepo(linkTarget(lead.props.repo));
    const folder = itemFolder(lead);
    // Nothing of the merges stays: no merge in progress, HEAD on the main branch as it is, detached.
    git(folder, 'merge', '--abort');
    const reset = git(folder, 'checkout', '--quiet', '--force', '--detach', `refs/heads/${repo.main}`);
    if (reset.code !== 0) throw new Refusal(`The slot ${folder} couldn't be put back on ${repo.main}: ${reset.stderr.trim()}`);
    // One taken out takes with it what's stacked on it in the batch: those can't merge before it.
    const all = listItems();
    const dropped = only ? names.slice(1).filter((n) => n === only || dependenciesOf(n, all).has(only)) : names.slice(1);
    for (const n of dropped) {
      const later = releaseCompanion(getItem(n), reason, { status: 'active', stage: 'merge', stage_state: 'pending', merge_alone: true });
      writeNoteBody(later,(t) => withStopped(t, 'merge', `taken out of ${lead.name}'s merge batch, to merge alone: ${reason}`));
    }
    appendJsonl(path.join(prop(lead, 'run'), 'wst.jsonl'), { at: localStamp(), command: 'dropBatch', dropped, reason });
    if (only) {
      const rest = names.filter((n) => !dropped.includes(n));
      for (const n of rest) writeItem(getItem(n), { merge_batch: rest.length > 1 ? rest : [] });
      return [`${dropped.join(' and ')} ${dropped.length > 1 ? 'are' : 'is'} out of the batch and merge${dropped.length > 1 ? '' : 's'} alone later. The slot is back on ${repo.main}: merge ${rest.join(', ')} again from step 1, and report each one's conflicts again.`];
    }
    const released = releaseSlot(getItem(lead.name));
    const after = writeItem(getItem(lead.name), { ...released.values, status: 'active', stage_state: 'pending', merge_batch: [], merge_alone: true });
    writeNoteBody(after, (t) => withStopped(t, 'merge', `the merge batch (${names.join(', ')}) was dropped, and each merges alone: ${reason}`));
    return [`The batch is dropped: ${names.join(', ')} merge one at a time from here, each alone. Nothing is counted against them. End your session now.`];
  });
}

/** Blocks an item that ran out of a budget (or met a problem), and tells the owner. Under the caller's lock. */
export function blockItem(item: Item, reason: string): Item {
  const released = releaseSlot(item);
  const written = writeItem(item, {
    ...released.values,
    status: 'blocked',
    stage_state: prop(item, 'stage') ? 'pending' : '',
    blocked_reason: released.problem ? `${reason} (and ${released.problem})` : reason,
  });
  const notice = tell(written, 'escalateBlocked', { reason }, reason);
  return notice ? writeItem(getItem(item.name), { notified: [...list(written, 'notified'), notice] }) : written;
}

export function report(args: Args): string[] {
  // A batch's merge session reports each item's own conflicts.
  const name = itemName(args, true, true);
  const values: Record<string, PropertyValue> = {};
  for (const [flagName, property] of [['user-surface', 'user_surface'], ['changed-steps', 'changed_steps'], ['merge-conflicts', 'merge_conflicts']]) {
    const v = flag(args, flagName);
    if (!v) continue;
    if (!/^\d+$/.test(v)) throw new Refusal(`--${flagName} is a whole number, not '${v}'.`);
    values[property] = Number(v);
  }
  if (!Object.keys(values).length) throw new Refusal('report takes --user-surface <n>, --changed-steps <n> or --merge-conflicts <n>.');
  return withLock(() => {
    writeItem(getItem(name), values);
    return Object.entries(values).map(([k, v]) => `${name}: ${k} = ${v}`);
  });
}

// ---------------------------------------------------------------- status

function budgetLines(item: Item): string[] {
  const { workflow } = ctx();
  return ['attempts', 'gate_runs', 'resumes', 'judge_sendbacks', 'review_rounds', 'breakit_fix_rounds', 'breakit_review_rounds', 'design_fix_rounds', 'ci_checks']
    .filter((b) => workflow.budgets.has(b))
    .map((b) => `${b}: ${num(item, b)} of ${budget(workflow, b)}`);
}

/** getTaskStatus --machine: what the dispatcher reads about the machine (free slots, paused, the usage limit, what runs). */
export function machineStatus(): Record<string, unknown> {
  const status = readStatus();
  const items = listItems().filter((i) => !FINISHED.has(prop(i, 'status')));
  const until = String(status.usage_limit_until ?? '');
  const inForce = !!until && new Date(until) > now();
  const slots: { repo: string; slot: string; holder: string }[] = [];
  for (const repo of listRepos()) {
    for (const letter of 'abcdefghij'.slice(0, repo.slots)) {
      // A slot is the machine's, with a worktree per repo (Workflow.md § Slots and ports): an item of any
      // repo holding it takes it for every repo, as dispatchAgent counts it. (Baseline 12/12/2026, scenario
      // 12: this listed toylib's a and b as free while Toy items held them, and the dispatcher, believing
      // it, recorded Toylib 3.4 as waiting for a slot the list said was free.)
      const holder = items.find((i) => holds(i).includes(`slot:${letter}`));
      slots.push({ repo: repo.name, slot: letter, holder: holder ? (linkTarget(holder.props.repo) === repo.name ? holder.name : `${holder.name} (${linkTarget(holder.props.repo)})`) : '' });
    }
  }
  const running = items.filter((i) => prop(i, 'stage_state') === 'running').map((i) => ({
    item: i.name, stage: prop(i, 'stage'), slot: prop(i, 'slot'), started: prop(i, 'session_started'), session: prop(i, 'run') ? sessionState(prop(i, 'run')) : 'none',
  }));
  return {
    paused: asBool(status.paused),
    usage_limit: inForce ? { until, shown: displayTime(new Date(until)) } : null,
    slots,
    free: slots.filter((s) => !s.holder).map((s) => `${s.repo} ${s.slot}`),
    running,
    credit: { state: String(status.credit_state ?? 'none') || 'none', step: String(status.credit_step ?? '') },
  };
}

export function getTaskStatus(args: Args): { code: number; out: string[] } {
  if (args.machine) return { code: 0, out: [JSON.stringify(machineStatus(), null, 2)] };
  if (args.held) {
    const held = readHeld();
    return { code: 0, out: args.json ? [JSON.stringify(held, null, 2)] : held.length ? held.map((h) => `${h.time} · ${h.kind} · ${h.item}: ${h.text}`) : ['Nothing held.'] };
  }
  const item = getItem(itemName(args, true, true));
  const check = flag(args, 'check');
  if (check === 'migration') {
    if (!asBool(item.props.needs_migration)) return { code: 0, out: [`${item.name} needs no migration.`] };
    const repo = getRepo(linkTarget(item.props.repo));
    const migrations = holds(item).filter((c) => c.startsWith(`migration:${repo.name}:`));
    if (migrations.length !== 1) return { code: 1, out: [`${item.name} needs a migration and holds ${migrations.length} migration claims, not one.`] };
    const number = migrations[0].split(':')[2];
    const folder = prop(item, 'slot') ? slotPlace(repo, prop(item, 'slot')).folder : repo.folder;
    const diff = git(folder, 'diff', `${prop(item, 'base_commit')}..HEAD`, '--', repo.migrations.replaceAll('\\', '/')).stdout;
    const used = [...diff.matchAll(/^\+.*"(\d{4})_/gm)].map((m) => m[1]);
    if (!used.includes(number)) return { code: 1, out: [`${item.name} holds ${number}, but the branch's ${repo.migrations} doesn't add a migration "${number}_…".`] };
    const others = used.filter((u) => u !== number);
    if (others.length) return { code: 1, out: [`${item.name} adds migrations ${others.join(', ')} it doesn't hold.`] };
    return { code: 0, out: [`${item.name} holds ${migrations[0]} and the branch uses it.`] };
  }
  if (check) throw new Refusal(`getTaskStatus --check takes migration, not ${check}.`);
  if (args.history) return { code: 0, out: itemHistory(item.name) };
  if (args.decisions) {
    const file = decisionsFile(item.name);
    return { code: 0, out: fs.existsSync(file) ? readText(file).trim().split(/\r?\n/) : ['No decisions recorded.'] };
  }
  const p = (k: string): string => prop(item, k);
  return {
    code: 0,
    out: [
      `${item.name}: ${p('status')}${p('stage') ? ` / ${p('stage')} (${p('stage_state') || 'no state'})` : ''}`,
      `slot: ${p('slot') || 'none'} · branch: ${p('branch') || 'none'} · base: ${p('base') || 'none'}${p('base_commit') ? ` at ${p('base_commit').slice(0, 7)}` : ''}`,
      `holds: ${holds(item).join(', ') || 'nothing'}`,
      ...budgetLines(item),
      ...(p('waiting') ? [`waiting: ${p('waiting')}`] : []),
      ...(p('blocked_reason') ? [`blocked: ${p('blocked_reason')}`] : []),
      ...openClaims().filter((c) => c.item === item.name).map((c) => `claim ${c.number}: ${c.stage}, ${c.worker}, until ${c.until}`),
      ...(p('run') ? [`run folder: ${p('run')}`] : []),
    ],
  };
}

export function listTasks(args: Args): string[] {
  const doc = flag(args, 'doc');
  const phase = flag(args, 'phase');
  const status = flag(args, 'status');
  if (args.json) return [JSON.stringify(listTasksJson(), null, 2)];
  const lines = listItems()
    .filter((i) => (!doc || prop(i, 'doc') === doc) && (!phase || prop(i, 'phase') === phase) && (!status || prop(i, 'status') === status))
    .map((i) => `${i.name} · ${prop(i, 'status')}${prop(i, 'stage') ? ` / ${prop(i, 'stage')} (${prop(i, 'stage_state')})` : ''} · priority ${prop(i, 'priority') || "the project's"} · slot ${prop(i, 'slot') || 'none'} · holds ${holds(i).join(', ') || 'nothing'}`);
  return lines.length ? lines : [doc || phase || status ? 'No work item matches.' : 'No work items.'];
}

/** Each item's line number in Work items.md (its place in the owner's order), by name. */
function listPlaces(): Map<string, number> {
  const file = path.join(workVault(), 'Work items.md');
  const out = new Map<string, number>();
  if (!fs.existsSync(file)) return out;
  readText(file).split(/\r?\n/).forEach((l, n) => {
    const m = l.match(/\[\[(?:[^\]|]*\/)?([^\]|/]+)(?:\|[^\]]*)?\]\]/);
    if (m && !out.has(m[1])) out.set(m[1], n + 1);
  });
  return out;
}

/** listTasks --json: what the dispatcher decides from (dispatcher.md § What you read). */
export function listTasksJson(): Record<string, unknown>[] {
  const projects = new Map(listProjects().map((p) => [p.name, p]));
  const rank = (name: string): number => {
    const file = path.join(workVault(), 'Projects', `${name}.md`);
    return fs.existsSync(file) ? Number(readNote(file).props.rank ?? 0) || 0 : 0;
  };
  const places = listPlaces();
  const items = listItems();
  const statuses = new Map(items.map((i) => [i.name, prop(i, 'status')]));
  return items.filter((i) => !FINISHED.has(prop(i, 'status'))).map((i) => {
    const project = projects.get(linkTarget(i.props.project));
    const run = prop(i, 'run');
    const comparison = list(i, 'options').length || prop(i, 'status') === 'waiting-choice' || prop(i, 'status') === 'waiting-options' ? comparisonFor(i.name) : null;
    return {
      name: i.name,
      ...i.props,
      holds: holds(i),
      // Finished items aren't listed, so nothing else shows whether one was rejected (dispatcher.R1): on 12/27 its judge
      // refused good closes as "can't be checked from this record", and dispatches took minutes longer.
      dependency_status: Object.fromEntries([...dependenciesOf(i.name, items)].map((d) => [d, statuses.get(d) ?? "isn't a work item"])),
      effective_inputs: {
        priority: prop(i, 'priority'),
        project: project?.name ?? '',
        project_priority: project?.priority ?? '',
        project_rank: project ? rank(project.name) : 0,
        project_state: project?.state ?? '',
        list_place: places.get(i.name) ?? null,
        queued: prop(i, 'queued'),
      },
      session: run ? sessionState(run) : { state: 'none', started: '' },
      open_tweaks: openTweaks(i).length,
      comparison: comparison ? comparison.ticked || 'open' : 'none',
    };
  });
}

/** The folder a commit like HEAD is read in: the item's slot, else its repo. */
function itemFolder(item: Item): string {
  const repo = getRepo(linkTarget(item.props.repo));
  return prop(item, 'slot') ? slotPlace(repo, prop(item, 'slot')).folder : repo.folder;
}

export function getGateResults(args: Args): { code: number; out: string[] } {
  const item = getItem(itemName(args));
  const repo = getRepo(linkTarget(item.props.repo));
  // A merge counts only what this machine's own queue ran: a worker's word for a gate gets an item as far as here.
  let rows = prop(item, 'stage') === 'merge' ? provenRows(item.name) : readGateRows(item.name);
  const commitArg = args['since-last-commit'] ? 'HEAD' : flag(args, 'commit');
  const same = sameCode(process.env.WST_ITEM ? process.cwd() : itemFolder(item), repo.name);
  let commit = '';
  if (commitArg) {
    commit = /^[0-9a-f]{7,40}$/.test(commitArg) ? commitArg : revParse(process.env.WST_ITEM ? process.cwd() : itemFolder(item), commitArg);
    if (!commit) return { code: 1, out: [`${commitArg} doesn't resolve.`] };
  }
  let since = (_r: GateRow): boolean => true;
  if (args['since-stage-start']) {
    // To the minute, as the queue's results.log writes them (`2026-12-12 02:01`, against the stage's
    // `2026-12-12T02:00:03`): compared as written, the space sorts before the T, and no gate is ever since.
    const minute = (s: string): string => s.trim().replace(' ', 'T').slice(0, 16);
    const started = minute(prop(item, 'session_started'));
    since = (r) => !started || minute(r.started) >= started;
    rows = rows.filter(since);
  }
  if (args.passed) {
    if (!commit && !args['since-stage-start']) return { code: 2, out: ['--passed needs --commit <commit>, --since-last-commit or --since-stage-start.'] };
    if (!commit) {
      // `--filtered` (`wst check tests`): the runs of part of the tests on HEAD count too.
      const folder = process.env.WST_ITEM ? process.cwd() : itemFolder(item);
      const latest = [...latestPerGate(rows), ...(args.filtered ? filteredRows(item.name, revParse(folder, 'HEAD'), since, same) : [])];
      const failed = latest.filter((r) => !r.passed);
      if (!latest.length) return { code: 1, out: [`No gate has run since the stage started${args.filtered ? ", and no filtered run on HEAD, with nothing uncommitted, that passed a test" : ''}.`] };
      return failed.length ? { code: 1, out: [`Failed since the stage started: ${failed.map((r) => r.gate).join(', ')}`] } : { code: 0, out: latest.map((r) => `${r.gate}: ${r.line}`) };
    }
    const verdict = gatesPassedOn(rows, commit, groupGates(repo.name, repo.gates), same);
    return { code: verdict.ok ? 0 : 1, out: [verdict.why] };
  }
  const shown = commit ? rows.filter((r) => same(r.gate, r.commit, commit)) : rows;
  const latest = latestPerGate(shown);
  return { code: 0, out: latest.length ? latest.map((r) => `${r.gate} ${r.passed ? 'passed' : 'FAILED'} on ${r.commit.slice(0, 7) || '?'} (${r.started}): ${r.line}`) : ['No gate results for this item.'] };
}

// ---------------------------------------------------------------- requeue, sessions, gates, pause

export function requeue(args: Args): string[] {
  const name = itemName(args);
  const kept = flag(args, 'kept');
  const reason = flag(args, 'reason');
  return withLock(() => {
    const item = getItem(name);
    if (prop(item, 'stage_state') === 'running') throw new Refusal(`${name}'s ${prop(item, 'stage')} stage is running; the requeue waits for its closer.`);
    if (!prop(item, 'branch')) throw new Refusal(`${name} has no branch (it never started, or was requeued already), so it's already queued: record the reason with \`wst recordDecision --item "${name}" --waiting "…"\` instead.`);
    if (!kept || !reason) throw new Refusal('requeue needs --kept "<the branch it was renamed to>" and --reason "…".');
    const written = writeItem(item, {
      previous_branch: kept, branch: '', base: '', base_commit: '', stage: '', stage_state: '', holds: [], slot: '', status: 'queued', ...STAGE_BUDGETS,
    });
    const notice = tell(written, 'baseRejected', { base: reason, kept }, kept);
    if (notice) writeItem(getItem(name), { notified: [...list(written, 'notified'), notice] });
    return [`${name} is queued again; its branch is kept as ${kept}.`];
  });
}

/**
 * A stage's session ended (sessions, 8.1, calls this when claude exits). Without its closer it counts
 * one attempt: the stage is pending again, or blocked once the attempts are used.
 */
export function sessionEnded(args: Args): string[] {
  const name = itemName(args);
  const reason = flag(args, 'reason') || 'the session ended without calling its closer';
  return withLock(() => {
    const item = getItem(name);
    const run = runFolder(item);
    if (run) {
      // The runner's end.json (turns, spend) is kept; this adds why the stage didn't close.
      const file = path.join(run, 'end.json');
      let before: Record<string, unknown> = {};
      try {
        before = JSON.parse(readText(file));
      } catch {
        before = {};
      }
      fs.writeFileSync(file, JSON.stringify({ at: localStamp(), head: headOf(itemFolder(item)), ...before, reason }, null, 2));
    }
    if (prop(item, 'stage_state') !== 'running') return [`${name}: the ${prop(item, 'stage')} stage had finished (${prop(item, 'stage_state') || prop(item, 'status')}); nothing to count.`];
    const attempts = num(item, 'attempts') + 1;
    const limit = budget(ctx().workflow, 'attempts');
    if (attempts >= limit) {
      blockItem(writeItem(item, { attempts }), `the ${prop(item, 'stage')} stage ended ${attempts} times without meeting its criteria (last: ${reason})`);
      return [`${name} is blocked: ${attempts} attempts at ${prop(item, 'stage')}.`];
    }
    writeItem(item, { attempts, stage_state: 'pending' });
    return [`${name}: attempt ${attempts} of ${limit} at ${prop(item, 'stage')} counted (${reason}).`];
  });
}

export function pause(paused: boolean): string[] {
  return withLock(() => {
    writeStatus({ paused });
    return [paused ? 'Paused: nothing new starts; running stages finish.' : 'Resumed.'];
  });
}

/** Status.md's own record of the stop failure: the usage limit until its reset (Workflow.md § Usage limit). */
export function recordUsageLimit(until: Date): void {
  withLock(() => writeStatus({ usage_limit_until: localStamp(until) }));
  // The session it stopped (the hook runs in its environment): its runner leaves the stage to resume.
  const run = process.env.WST_RUN;
  if (run && fs.existsSync(run)) fs.writeFileSync(path.join(run, 'usage-limit.json'), JSON.stringify({ until: localStamp(until), at: localStamp() }));
}

export { headOf as slotHead, itemFolder };
