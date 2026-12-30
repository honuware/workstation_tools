// The worker's half of the kernel, for this PC's slots (One orchestrator and many execution nodes, Phase 2; Workflow.md
// § The six calls): it asks the orchestrator (calls.ts) for a stage, prepares the slot, starts the session, says every
// minute that it's still here, and sends back what came of it. It decides nothing about an item and writes nothing in
// a note. The slots on cloud and home hosts that this PC drives are this worker's too: their sessions' runners are
// here, so nothing changes for them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { answer, askFor } from './calls.ts';
import type { Answer, Call, GaveUp, Work, WorkerInfo } from './calls.ts';
import { writeWhole } from './claims.ts';
import { checkAccount } from './cloud.ts';
import { getHost, HostUnreachable, loadHosts, recordNotStarted, slotOn, startHost } from './hosts.ts';
import { getItem, getRepo, listRepos, prop } from './items.ts';
import { appendJsonl, flag, Refusal } from './kernel.ts';
import type { Args } from './kernel.ts';
import { localStamp, now, rulesDir, stateDir } from './paths.ts';
import { readSessionRecord, sessionState, startSession, writeStreamJson } from './sessions.ts';
import { cloudLetters, mergeSlot, NOT_STARTED, prepareSlot, startsSessions } from './state.ts';
import { pushDown } from './sync.ts';
import { ownerAlive, readText, withLock } from './vault.ts';

export const THIS_PC = 'this-pc';

/** What this PC can do: every repo's slots here, the one for merges, and those of the hosts it drives. */
export function thisWorker(): WorkerInfo {
  const hosts = loadHosts();
  const slots = Object.fromEntries(listRepos().map((r) => [r.name, [...new Set([...'abcdefghij'.slice(0, Math.max(r.slots, 1)), mergeSlot(r), ...cloudLetters(r, hosts)])]]));
  return { name: THIS_PC, slots, merges: true, memoryGB: Math.round(os.totalmem() / 1024 ** 3), docker: true };
}

// ---------------------------------------------------------------- what this worker holds, by its own account

interface Held { claim: number; item: string; run: string }

const heldFile = (): string => path.join(stateDir(), 'worker', `${THIS_PC}.json`);

export function holding(): Held[] {
  return fs.existsSync(heldFile()) ? JSON.parse(readText(heldFile())) : [];
}
const keep = (held: Held[]): void => writeWhole(heldFile(), held);
const drop = (claims: number[]): void => keep(holding().filter((h) => !claims.includes(h.claim)));

/**
 * Stops the session of a claim that's over, by its own runner's process id, with everything it started. The run may
 * have been resumed since under another claim, or with none: then its runner is that session's, and is left alone.
 */
function stopSession(h: Held): void {
  if (readSessionRecord(h.run)?.claim !== h.claim) return;
  let runner: { pid?: number; started?: number };
  try {
    runner = JSON.parse(readText(path.join(h.run, 'runner.json')));
  } catch {
    return; // It ended by itself.
  }
  const pid = Number(runner.pid);
  if (!pid || pid === process.pid || !ownerAlive(pid, Number(runner.started) || undefined)) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else process.kill(-pid, 'SIGKILL'); // Its own process group: startSession starts it detached.
  appendJsonl(path.join(h.run, 'wst.jsonl'), { at: localStamp(), command: '(session stopped)', claim: h.claim });
}

/** Calls the orchestrator. Told that a claim is over, it stops that session and lets the claim go. */
function call(c: Call): Answer {
  const a = answer(c);
  if (!a.ok && a.over.length) {
    for (const h of holding().filter((x) => a.over.includes(x.claim))) stopSession(h);
    drop(a.over);
  }
  return a;
}

/** A call that names all it holds, made again without what turned out to be over. */
function callHolding(make: (held: number[]) => Call): Answer {
  const first = call(make(holding().map((h) => h.claim)));
  return !first.ok && first.over.length ? call(make(holding().map((h) => h.claim))) : first;
}

// ---------------------------------------------------------------- starting

/** Takes one claim's work: prepares the slot and starts its session, or gives it back. Returns what to say. */
function carryOut(work: Work, args: Args): { lines: string[] } | { again: true } {
  const giveUp = (how: GaveUp, reason: string): Answer => {
    const a = call({ call: 'give-up', worker: THIS_PC, claim: work.claim, how, reason });
    drop([work.claim]);
    return a;
  };
  const said = (...more: string[]): string[] => [...work.lines, ...more, `claim ${work.claim}, until ${work.until}`];
  // The same run under an older claim: this one has taken its place.
  keep([...holding().filter((h) => h.run !== work.run), { claim: work.claim, item: work.item, run: work.run }]);
  const starts = startsSessions(args);
  if (work.resume) {
    if (starts) startSession({ item: getItem(work.item), stage: work.stage, run: work.run, cwd: work.folder, resume: true, claim: work.claim });
    return { lines: said() };
  }
  const host = work.host ? getHost(work.host) : undefined;
  try {
    // No rules, no session: its guard reads the same file.
    if (!work.rules.trim() || work.rules !== readText(path.join(rulesDir(), 'guard.md'))) throw new Refusal(`${work.item} can't start: the guard's rules didn't come with the work.`);
    // A stopped host is started first (auto_start; cloud.ts checks the account before any AWS call).
    if (host && starts) {
      const up = startHost(host, { checkAccount });
      if (!up.ok) {
        const why = `${work.item} can't start in ${slotOn(host, work.slot.slot)}: ${up.why}`;
        if (flag(args, 'slot')) throw new Refusal(why);
        // Asked again, with this host passed over for 10 minutes (state.ts dispatchAgent does the same).
        recordNotStarted(host, up.why.replace(/\.$/, ''));
        giveUp('not-started', why);
        return { again: true };
      }
    }
    prepareSlot(work.slot);
  } catch (e) {
    giveUp('not-started', (e as Error).message);
    throw e;
  }
  if (work.slot.slot && fs.existsSync(work.folder)) writeStreamJson(getItem(work.item), getRepo(work.slot.repo), work.slot.slot);
  if (!starts) return { lines: said(NOT_STARTED) };
  try {
    if (host) pushDown({ run: work.run, host, shadow: work.folder, item: work.item, stage: work.stage });
    const pid = startSession({ item: getItem(work.item), stage: work.stage, run: work.run, cwd: fs.existsSync(work.folder) ? work.folder : work.repoFolder, prompt: work.brief, claim: work.claim });
    return { lines: said(`its session started (runner ${pid})`) };
  } catch (e) {
    const lost = e instanceof HostUnreachable;
    const a = giveUp(lost ? 'host-lost' : 'failed', (e as Error).message);
    if (lost) throw new Refusal(a.ok ? a.lines.join(' ') : a.why);
    throw e;
  }
}

/** This PC's turn for an item the orchestrator chose (state.ts dispatchAgent): asks for work, and starts what it's given. */
export function startByCalls(name: string, args: Args): string[] {
  return withLock(() => {
    let asking = args;
    askFor(name, asking);
    const joined = callHolding((held) => ({ call: 'join', worker: thisWorker(), holding: held }));
    if (!joined.ok) throw new Refusal(joined.why);
    for (;;) {
      const a = callHolding((held) => ({ call: 'claim', worker: THIS_PC, holding: held }));
      if (!a.ok) throw new Refusal(a.why);
      const mine = a.work?.item === name;
      if (a.work && !mine) {
        // Chosen before it and never taken (a command that was cut off): it goes first, and its trouble is its own.
        try {
          carryOut(a.work, { _: [] });
        } catch {
          /* given back, with why, in its claim */
        }
      }
      const settled = a.settled?.find((s) => s.item === name);
      if (settled?.refused) throw new Refusal(settled.lines.join('\n'));
      if (settled) return settled.lines;
      if (!a.work) throw new Refusal(`${name} was chosen, and no work came back for it.`);
      if (!mine) continue;
      const r = carryOut(a.work, asking);
      if ('lines' in r) return r.lines;
      // A restart has counted its attempt already.
      asking = { ...args, restart: false };
      askFor(name, asking);
    }
  });
}

// ---------------------------------------------------------------- while it runs, and after

/** The session's record goes in, then the news that it ended. Refused (its claim is over), there's nothing left to do. */
export function sessionOver(claim: number, run: string, reason: string): string[] {
  const files = ['session.jsonl', 'session.stderr.txt', 'end.json'].filter((f) => fs.existsSync(path.join(run, f)));
  const sent = call({ call: 'upload', worker: THIS_PC, claim, files: files.map((name) => ({ area: 'run', name })) });
  const a = sent.ok || !sent.over.length ? call({ call: 'finish', worker: THIS_PC, claim, reason }) : sent;
  drop([claim]);
  const lines = a.ok ? a.lines : [a.why];
  if (fs.existsSync(run)) appendJsonl(path.join(run, 'wst.jsonl'), { at: localStamp(), command: '(session over)', claim, ok: a.ok, out: lines });
  return lines;
}

/** Whether the item still waits for this run's session, so an interrupted one may be resumed. */
function waitsForIt(h: Held): boolean {
  try {
    const item = getItem(h.item);
    return prop(item, 'run') === h.run && prop(item, 'stage_state') === 'running';
  } catch {
    return false;
  }
}

/**
 * Each tick: says it's still here for every claim whose session runs, or waits to be resumed (a restart, the usage
 * limit: the worker is here, so the claim holds). One whose runner died before it could say so is finished here. It
 * runs whatever the setting is, so nothing started through the calls is left behind when the setting goes back.
 */
export function keepUp(at: Date = now()): string[] {
  if (!holding().length) return [];
  return withLock(() => {
    const out: string[] = [];
    const joined = callHolding((held) => ({ call: 'join', worker: thisWorker(), holding: held }));
    if (!joined.ok) out.push(`this PC couldn't join: ${joined.why}`);
    for (const h of holding()) {
      const { state } = sessionState(h.run, at);
      // With --no-start there's never a session to look for.
      if (state === 'alive' || (state === 'interrupted' && waitsForIt(h)) || (state === 'none' && !startsSessions({ _: [] }))) call({ call: 'here', worker: THIS_PC, claim: h.claim });
      else if (state === 'none') {
        call({ call: 'give-up', worker: THIS_PC, claim: h.claim, how: 'not-started', reason: 'its session never started' });
        drop([h.claim]);
        out.push(`${h.item}: its session never started; back in line`);
      } else out.push(...sessionOver(h.claim, h.run, 'its runner stopped before it said so'));
    }
    return out;
  });
}
