// The six calls between the kernel's two halves (One orchestrator and many execution nodes, Phase 2; Workflow.md § The
// six calls), as the orchestrator answers them: join, claim, still here, command, upload, and finish or give up. This
// file decides and keeps the notes and the claims; worker.ts, the other half, prepares the slot and runs the session.
// A worker always calls, never the other way. Calls and answers are plain values, so what carries them can change:
// today both halves are one process on this PC, and HTTPS comes with the first worker elsewhere (Phase 3).
//
// Every call names the claims it's made under, by number, and one that's over is refused whatever it asks. What a
// worker says is a claim, not proof: a gate it reports is recorded as its word, and a merge counts only the gates
// this machine's own queue ran; a session it says has ended closes nothing that its closer didn't.
import fs from 'node:fs';
import path from 'node:path';
import { changeClaim, claimProblem, claimsDir, closeClaim, heardFrom, openClaim, openClaims, readClaim, writeWhole } from './claims.ts';
import type { Claim } from './claims.ts';
import { budget, loadWorkflow } from './definitions.ts';
import { groupGates } from './gates.ts';
import { hostForSlot } from './hosts.ts';
import { getItem, getRepo, list, num, prop } from './items.ts';
import type { Item } from './items.ts';
import { appendJsonl, Refusal, releaseSlot, writeItem } from './kernel.ts';
import type { Args } from './kernel.ts';
import { localStamp, now, resultsLog, rulesDir, workVault } from './paths.ts';
import { sessionPrompt, sessionState } from './sessions.ts';
import { blockItem, decideStart, headToBe, hostGone, recordStart, sessionEnded, slotWork, startFailed, startLines, startsSessions } from './state.ts';
import type { SlotWork } from './state.ts';
import { asBool, linkTarget, readText, withLock } from './vault.ts';
import type { PropertyValue } from './vault.ts';

// ---------------------------------------------------------------- the setting

/**
 * Which items' stages start through the calls (Workflow.md § Budgets, `six_calls`): 0 none, 1 those the owner marked
 * `six_calls: true`, 2 every one. It's read at each start and nowhere else: what is running goes on the way it began,
 * so the setting may be changed at any moment, either way. WST_SIX_CALLS stands in for it in the tests.
 */
export function byCalls(item: Item): boolean {
  const setting = Number(process.env.WST_SIX_CALLS || budget(loadWorkflow(), 'six_calls'));
  return setting >= 2 || (setting === 1 && asBool(item.props.six_calls));
}

const claimMinutes = (): number => budget(loadWorkflow(), 'claim_minutes');

// ---------------------------------------------------------------- the calls

export interface WorkerInfo {
  name: string;
  /** The slots it has, by repo. */
  slots: Record<string, string[]>;
  /** Whether it may merge, and check what was pushed: only the machine that pushes. */
  merges: boolean;
  memoryGB: number;
  docker: boolean;
}

/** What a claim's answer holds: all a worker needs for the stage. */
export interface Work {
  claim: number;
  until: string;
  item: string;
  stage: string;
  run: string;
  /** Carry on the session that was interrupted in `run`, with nothing to prepare. */
  resume: boolean;
  /** Where the session runs, and where instead when there's no such folder. */
  folder: string;
  repoFolder: string;
  slot: SlotWork;
  host: string;
  /** The prompt, as the session gets it. */
  brief: string;
  /** guard.md as it is now: with none, or another than its guard reads, a worker starts nothing. */
  rules: string;
  limits: { maxTurns: number; maxSpendUsd: number };
  lines: string[];
}

export interface GateReport { gate: string; commit: string; passed: boolean; line: string }
/** A file of the stage's: in its run folder or the item's media. Without `data` (base64) it's there already, as for a worker on this PC. */
export interface FileReport { area: 'run' | 'media'; name: string; data?: string }

export type Call =
  | { call: 'join'; worker: WorkerInfo; holding: number[] }
  | { call: 'claim'; worker: string; holding: number[] }
  | { call: 'here'; worker: string; claim: number }
  | { call: 'command'; worker: string; claim: number; argv: string[] }
  | { call: 'upload'; worker: string; claim: number; files?: FileReport[]; gates?: GateReport[] }
  | { call: 'finish'; worker: string; claim: number; reason: string }
  /** not-started: nothing was, so it's as if the claim had never been given. host-lost: the slot's host went. failed: the session couldn't start. */
  | { call: 'give-up'; worker: string; claim: number; how: GaveUp; reason: string };

export type GaveUp = 'not-started' | 'host-lost' | 'failed';

/** Something chosen that needs no worker after all: refused, or settled as it was looked at (a last resume, blocked). */
export interface Settled { item: string; lines: string[]; refused: boolean }

export type Answer =
  | { ok: true; lines: string[]; work?: Work; settled?: Settled[] }
  /** `over`: the claims named that don't hold. The worker stops their sessions. */
  | { ok: false; why: string; over: number[] };

/** A stage that may start, but not on the worker that asks. */
export class NotThisWorker extends Refusal {}

// ---------------------------------------------------------------- what waits for a worker

interface Asked { item: string; args: Args; at: string }

const askedDir = (): string => path.join(claimsDir(), 'asked');
const askedFile = (item: string): string => path.join(askedDir(), `${encodeURIComponent(item)}.json`);

/** The orchestrator's choice: this item starts next, on the first worker it suits. Decided again when one claims it. */
export function askFor(item: string, args: Args, at: Date = now()): void {
  writeWhole(askedFile(item), { item, args, at: at.toISOString() } satisfies Asked);
}

const forget = (item: string): void => fs.rmSync(askedFile(item), { force: true });

function asked(at: Date): Asked[] {
  if (!fs.existsSync(askedDir())) return [];
  const all = fs.readdirSync(askedDir()).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readText(path.join(askedDir(), f))) as Asked);
  // One nobody took in a claim's time is out of date: whoever chose it chooses again.
  const old = (a: Asked): boolean => at.getTime() - new Date(a.at).getTime() > claimMinutes() * 60_000;
  for (const a of all.filter(old)) forget(a.item);
  return all.filter((a) => !old(a)).sort((a, b) => a.at.localeCompare(b.at));
}

// ---------------------------------------------------------------- the answers

const workersFile = (): string => path.join(claimsDir(), 'workers.json');

export function workers(): Record<string, WorkerInfo & { heard: string }> {
  return fs.existsSync(workersFile()) ? JSON.parse(readText(workersFile())) : {};
}

/** Answers one call, under wst's lock. One that names a claim that's over changes nothing, whatever else is in it. */
export function answer(c: Call, at: Date = now()): Answer {
  return withLock((): Answer => {
    const worker = typeof c.worker === 'string' ? c.worker : c.worker.name;
    const named = 'claim' in c ? [c.claim] : c.holding;
    const problems = named.map((n) => ({ n, why: claimProblem(n, worker) })).filter((p) => p.why);
    if (problems.length) return { ok: false, why: problems.map((p) => p.why).join(' '), over: problems.map((p) => p.n) };
    if (c.call === 'join') return join(c.worker, at);
    if (c.call === 'claim') return claimNext(c.worker, at);
    const claim = heardFrom(readClaim(c.claim)!, claimMinutes(), at);
    switch (c.call) {
      case 'here': return { ok: true, lines: [`claim ${claim.number} holds until ${claim.until}`] };
      // Allowed here; the caller runs it, as on this PC a session's `wst` is the orchestrator's own process (wst.ts).
      case 'command': return { ok: true, lines: [] };
      case 'upload': return upload(claim, c.files ?? [], c.gates ?? [], at);
      case 'finish': return finish(claim, c.reason, at);
      case 'give-up': return giveUp(claim, c.how, c.reason, at);
    }
  });
}

function join(worker: WorkerInfo, at: Date): Answer {
  writeWhole(workersFile(), { ...workers(), [worker.name]: { ...worker, heard: localStamp(at) } });
  return { ok: true, lines: [`${worker.name} joined`] };
}

/** The first thing chosen that suits the worker. What can't start after all is dropped, with why. */
function claimNext(name: string, at: Date): Answer {
  const worker = workers()[name];
  if (!worker) return { ok: false, why: `${name} hasn't joined.`, over: [] };
  const settled: Settled[] = [];
  for (const a of asked(at)) {
    try {
      const work = take(a, worker, at);
      forget(a.item);
      if ('claim' in work) return { ok: true, lines: work.lines, work, settled };
      settled.push(work);
    } catch (e) {
      if (e instanceof NotThisWorker) continue;
      forget(a.item);
      if (!(e instanceof Refusal)) throw e;
      settled.push({ item: a.item, lines: [e.message], refused: true });
    }
  }
  return { ok: true, lines: ['nothing now'], settled };
}

/** Decides the start again, writes it down, and gives the claim its number. */
function take(a: Asked, worker: WorkerInfo, at: Date): Work | Settled {
  const item = getItem(a.item);
  const merging = prop(item, 'status') === 'for-you' ? asBool(item.props.signed_off) : ['merge', 'ci'].includes(prop(item, 'stage'));
  if (merging && !worker.merges) throw new NotThisWorker(`${a.item} merges on another machine than ${worker.name}.`);
  // A session is resumed only where it ran.
  const ranOn = a.args.resume ? openClaims().find((c) => c.run === prop(item, 'run'))?.worker : '';
  if (ranOn && ranOn !== worker.name) throw new NotThisWorker(`${a.item}'s session ran on ${ranOn}.`);

  const decided = decideStart(a.args, worker);
  if ('lines' in decided) return { item: a.item, lines: decided.lines, refused: false };
  const minutes = claimMinutes();
  const rules = readText(path.join(rulesDir(), 'guard.md'));
  const limits = (stage: string): Work['limits'] => {
    const def = loadWorkflow().stages.get(stage)!;
    return { maxTurns: def.maxTurns, maxSpendUsd: def.maxSpend };
  };
  if ('resume' in decided) {
    const r = decided.resume;
    replaceClaims(r.item, 'its session was resumed under a new claim');
    const claim = openClaim({ worker: worker.name, item: a.item, stage: r.stage, run: r.run, slot: prop(r.item, 'slot') }, minutes, at);
    const slot: SlotWork = { repo: linkTarget(r.item.props.repo), slot: claim.slot, stage: r.stage, branch: '', libraryBranch: '', libraryPin: '' };
    return { claim: claim.number, until: claim.until, item: a.item, stage: r.stage, run: r.run, resume: true, folder: r.cwd, repoFolder: r.cwd, slot, host: '', brief: '', rules, limits: limits(r.stage), lines: r.lines };
  }

  const d = decided.dispatch;
  const { work: slot, leftBehind } = slotWork(d);
  const others = d.companions.map((c) => c.name);
  // As they are before anything is written.
  const were = [a.item, ...others].map((n) => ({ item: n, values: { ...getItem(n).props } }));
  const { written, run, batch } = recordStart(d, headToBe(d, slot), leftBehind);
  const runOf = (n: string): string => (n === a.item ? run : batch.find((b) => b.item === n)?.run ?? '');
  // What the start changed, and only that: a worker that can't start it has it put back.
  const before = were.map(({ item: n, values }) => {
    const wrote = getItem(n).props;
    const changed = [...new Set([...Object.keys(values), ...Object.keys(wrote)])].filter((k) => !same(values[k], wrote[k]));
    const only = (of: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(changed.map((k) => [k, of[k] ?? '']));
    return { item: n, run: runOf(n), values: only(values), wrote: only(wrote) };
  });
  const claim = openClaim({ worker: worker.name, item: a.item, stage: d.stage, run, slot: d.slot, before }, minutes, at);
  let brief: string;
  try {
    // With --no-start there's no session to give it to.
    brief = startsSessions(a.args) ? sessionPrompt(d.stage, written, run) : '';
  } catch (e) {
    const why = (e as Error).message;
    asKernel(() => startFailed(a.item, others, why));
    closeClaim(claim, 'given-up', why, at);
    return { item: a.item, lines: [why], refused: true };
  }
  return {
    claim: claim.number, until: claim.until, item: a.item, stage: d.stage, run, resume: false, folder: d.folder, repoFolder: d.repo.folder, slot,
    host: d.host?.name ?? '', brief, rules, limits: limits(d.stage), lines: startLines(d, run),
  };
}

/**
 * Ends the claim on the item's last run when that run is done with (started again, resumed), in either way of
 * starting. One whose session is still ending after its closer is left: its worker finishes it.
 */
export function replaceClaims(item: Item, why: string): void {
  for (const c of openClaims().filter((x) => x.item === item.name && x.run === prop(item, 'run'))) {
    if (sessionState(c.run).state !== 'alive') closeClaim(c, 'replaced', why);
  }
}

/** The item is still in the stage the claim is for: nothing has closed, blocked or restarted it. */
const stillRunning = (item: Item, claim: Claim): boolean => prop(item, 'run') === claim.run && prop(item, 'stage_state') === 'running';

function itemOf(claim: Claim): Item | null {
  try {
    return getItem(claim.item);
  } catch {
    return null; // Its note was renamed or deleted meanwhile.
  }
}

/** As the kernel, whichever session's environment this process has. */
function asKernel<T>(fn: () => T): T {
  const had = ['WST_ITEM', 'WST_RUN'].map((k) => [k, process.env[k]] as const);
  for (const [k] of had) process.env[k] = '';
  try {
    return fn();
  } finally {
    for (const [k, v] of had) process.env[k] = v ?? '';
  }
}

/** The session ended. Whether its stage is closed is read here, from the note, never from the worker: if it isn't, that's an attempt. */
function finish(claim: Claim, reason: string, at: Date): Answer {
  const item = itemOf(claim);
  const lines = item && stillRunning(item, claim) ? asKernel(() => sessionEnded({ _: [claim.item], reason })) : [`${claim.item}: its ${claim.stage} had closed.`];
  closeClaim(claim, 'finished', `its session ended (${reason})`, at);
  return { ok: true, lines };
}

function giveUp(claim: Claim, how: GaveUp, reason: string, at: Date): Answer {
  const item = itemOf(claim);
  let lines = [`${claim.item} is given back: ${reason}`];
  if (item && stillRunning(item, claim)) {
    // The session's own record says whether it ran, whatever the worker calls it: then it's an ended session.
    const ran = fs.existsSync(path.join(claim.run, 'session.jsonl'));
    if (how === 'host-lost' && !ran) lines = [asKernel(() => hostGone(claim.item, claim.run, hostForSlot(linkTarget(item.props.repo), claim.slot)?.name ?? '', reason))];
    else if (how === 'not-started' && !ran && claim.before) putBackAsItWas(claim.before);
    else asKernel(() => startFailed(claim.item, list(item, 'merge_batch').filter((n) => n !== claim.item), reason));
  }
  closeClaim(claim, 'given-up', reason, at);
  return { ok: true, lines };
}

/** Whether a property says the same in both, unset and empty alike. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/**
 * Nothing was started: what the claim's start changed in each item is as before it, and the run folders made for it go.
 * A property that was changed again since keeps that change, as does one the start left alone: the owner may edit the
 * note while a slot is prepared.
 */
function putBackAsItWas(before: NonNullable<Claim['before']>): void {
  for (const b of before) {
    const item = getItem(b.item);
    const ours = Object.keys(b.wrote).filter((k) => same(item.props[k], b.wrote[k]));
    // Before the note names its last run again: writeItem records the change in the run the note names.
    asKernel(() => writeItem(item, Object.fromEntries(ours.map((k) => [k, b.values[k] as PropertyValue]))));
    // An empty run would count to now in the item's hours (hours.ts).
    if (b.run) fs.rmSync(b.run, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- what a worker sends

/** What a worker may write of its run: its session's record. What the kernel writes there (verdicts, the starting copies) it may not. */
const RUN_FILES = /^(session\.jsonl|session\.stderr\.txt|hooks\.jsonl|end\.json|logs\/[\w-][\w.-]*\.log)$/;
const MEDIA_FILES = /^run-\d+\/[\w-][\w .()-]*\.(png|jpe?g|webp|gif|mp4|webm|json|md|vtt)$/;

function upload(claim: Claim, files: FileReport[], gates: GateReport[], at: Date): Answer {
  const item = itemOf(claim);
  if (!item) return { ok: false, why: `${claim.item} isn't a work item any more.`, over: [] };
  const repo = getRepo(linkTarget(item.props.repo));
  // Everything is looked at before anything is written.
  const placed = files.map((f) => {
    const allowed = f.area === 'run' ? RUN_FILES.test(f.name) : f.area === 'media' && MEDIA_FILES.test(f.name);
    const to = path.join(f.area === 'run' ? claim.run : path.join(workVault(), 'media', claim.item), f.name);
    const why = !allowed ? `${f.area}/${f.name} isn't a file a worker sends.` : f.data === undefined && !fs.existsSync(to) ? `${f.area}/${f.name} was named without its contents, and isn't here.` : '';
    return { f, to, why };
  });
  const known = groupGates(repo.name, repo.gates);
  const bad = [
    ...placed.map((p) => p.why),
    ...gates.map((g) => (known.length && !known.includes(g.gate) ? `${g.gate} isn't one of ${claim.item}'s gates.` : /^[0-9a-f]{7,40}$/.test(g.commit) ? '' : `${g.gate}: '${g.commit}' isn't a commit.`)),
  ].filter(Boolean);
  if (bad.length) return { ok: false, why: bad.join(' '), over: [] };
  for (const { f, to } of placed) {
    if (f.data === undefined) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, Buffer.from(f.data, 'base64'));
  }
  for (const g of gates) recordReport(claim, item, g, at);
  const names = [...files.map((f) => `${f.area}/${f.name}`), ...gates.map((g) => `gate ${g.gate} on ${g.commit.slice(0, 7)}: ${g.passed ? 'passed' : 'failed'}`)];
  changeClaim(claim, { uploads: [...new Set([...claim.uploads, ...names])] });
  return { ok: true, lines: [`${files.length} file(s) and ${gates.length} gate result(s) of ${claim.item} taken`] };
}

/**
 * A gate the worker says it ran: a line of results.log like the queue's own, that says whose word it is, with the
 * worker's name in its last column. It can move a stage on, but no merge counts it (gates.ts provenRows).
 */
function recordReport(claim: Claim, item: Item, g: GateReport, at: Date): void {
  const line = `${g.line.replace(/\s+/g, ' ').trim()} (reported by ${claim.worker})`;
  fs.mkdirSync(path.dirname(resultsLog()), { recursive: true });
  fs.appendFileSync(resultsLog(), [localStamp(at).replace('T', ' ').slice(0, 16), claim.worker, g.gate, g.passed ? 0 : 1, 0, line, '', claim.item, prop(item, 'branch'), g.commit, '', claim.worker].join('\t') + '\n', 'utf8');
}

// ---------------------------------------------------------------- a worker that isn't heard

/**
 * Takes back each claim whose worker wasn't heard in its time. The stage waits again, for any worker, and carries on
 * from what was committed. That's a stop and not an attempt, as it's never the stage's fault: it counts as a resume, so
 * an item can't go round for ever. Its slot is given back, unless uncommitted work is in it: then the item keeps it.
 */
export function takeBackLate(at: Date = now()): string[] {
  return withLock(() => {
    const out: string[] = [];
    for (const claim of openClaims().filter((c) => new Date(c.until) < at)) {
      const item = itemOf(claim);
      if (!item || !stillRunning(item, claim)) {
        closeClaim(claim, 'finished', `the stage had closed, and ${claim.worker} never said its session ended`, at);
        continue;
      }
      const why = `${claim.worker} wasn't heard from after ${claim.heard}`;
      closeClaim(claim, 'taken-back', why, at);
      if (fs.existsSync(claim.run)) {
        fs.writeFileSync(path.join(claim.run, 'end.json'), JSON.stringify({ at: claim.heard, exit: 1, reason: why, interrupted: false, turns: 0, spend: 0 }, null, 2));
        // The next attempt is told what this one left (state.ts lastAttempt).
        fs.writeFileSync(path.join(claim.run, 'put-back.json'), JSON.stringify({ at: localStamp(at), note: why }));
        appendJsonl(path.join(claim.run, 'wst.jsonl'), { at: localStamp(at), command: 'tick', takenBack: claim.number, worker: claim.worker });
      }
      const resumes = num(item, 'resumes') + 1;
      const limit = budget(loadWorkflow(), 'resumes');
      if (resumes > limit) {
        blockItem(item, `the ${claim.stage} stage stopped ${limit} times (last: ${why})`);
        out.push(`${claim.item} is blocked: ${why}, and its ${claim.stage} had stopped ${limit} times`);
        continue;
      }
      const released = releaseSlot(item);
      writeItem(item, { ...(released.problem ? {} : released.values), resumes, stage_state: 'pending' });
      out.push(`${claim.item}'s ${claim.stage} waits for a worker again: ${why} (claim ${claim.number})`);
    }
    return out;
  });
}

/** `wst claims`: who has joined, and what holds now. */
export function claimsReport(): string[] {
  const open = openClaims();
  return [
    ...Object.values(workers()).map((w) => `${w.name}: last joined ${w.heard}`),
    ...(open.length ? open.map((c) => `claim ${c.number}: ${c.item}'s ${c.stage}, ${c.worker}${c.slot ? `, slot ${c.slot}` : ''}, until ${c.until}`) : ['No claim is open.']),
  ];
}
