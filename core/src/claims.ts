// The claims (One orchestrator and many execution nodes, Phase 2): which worker has which stage of which item. Each
// claim has a number, never used twice, and a time limit that every "still here" moves on. One file each in the state
// folder: claims\open\<number>.json while it holds, claims\closed\<number>.json after, with why it's over. A worker
// that comes back with a number that's over is refused, whatever it asks. The orchestrator's half alone writes these
// (calls.ts), under wst's lock.
import fs from 'node:fs';
import path from 'node:path';
import { localStamp, now, offsetStamp, stateDir } from './paths.ts';
import { readText } from './vault.ts';

/** finished: its session ended · given-up: the worker couldn't start it · taken-back: its time ran out · replaced: the stage was started again. */
export type ClaimEnd = 'finished' | 'given-up' | 'taken-back' | 'replaced';

export interface Claim {
  number: number;
  worker: string;
  item: string;
  stage: string;
  run: string;
  slot: string;
  /** When it was given, when the worker was last heard, and when it's taken back if nothing more is. */
  at: string;
  heard: string;
  until: string;
  state: 'open' | ClaimEnd;
  why?: string;
  ended?: string;
  /** What the worker sent of it (file names, and gates it says ran). */
  uploads: string[];
  /** Each item the claim changed: the properties its start wrote, and as they were. Put back when nothing of it was started. */
  before?: { item: string; run: string; values: Record<string, unknown>; wrote: Record<string, unknown> }[];
}

export const claimsDir = (): string => path.join(stateDir(), 'claims');
const fileOf = (n: number, folder: 'open' | 'closed'): string => path.join(claimsDir(), folder, `${n}.json`);

/** Whole or not at all: a reader never finds half a file. */
export function writeWhole(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.partial`;
  fs.writeFileSync(partial, JSON.stringify(value, null, 2));
  fs.renameSync(partial, file);
}

export function readClaim(n: number): Claim | null {
  for (const folder of ['open', 'closed'] as const) {
    if (fs.existsSync(fileOf(n, folder))) return JSON.parse(readText(fileOf(n, folder))) as Claim;
  }
  return null;
}

/** The claims that hold now, oldest first. */
export function openClaims(): Claim[] {
  const dir = path.join(claimsDir(), 'open');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)).map((f) => JSON.parse(readText(path.join(dir, f))) as Claim).sort((a, b) => a.number - b.number);
}

/** The next number: kept apart from the claims, so one is never given twice, whatever is cleared away. */
function nextNumber(): number {
  const file = path.join(claimsDir(), 'last.json');
  const last = fs.existsSync(file) ? Number(JSON.parse(readText(file)).number) : 0;
  if (!Number.isInteger(last)) throw new Error(`${file} doesn't hold the last claim's number, so no new one can be given.`);
  writeWhole(file, { number: last + 1 });
  return last + 1;
}

/** With its offset, as it's read back to compare: the same local time comes twice when the clocks go back. */
const limit = (minutes: number, at: Date): string => offsetStamp(new Date(at.getTime() + minutes * 60_000));

export function openClaim(c: Pick<Claim, 'worker' | 'item' | 'stage' | 'run' | 'slot' | 'before'>, minutes: number, at: Date = now()): Claim {
  const claim: Claim = { number: nextNumber(), ...c, at: localStamp(at), heard: localStamp(at), until: limit(minutes, at), state: 'open', uploads: [] };
  writeWhole(fileOf(claim.number, 'open'), claim);
  return claim;
}

export function changeClaim(claim: Claim, values: Partial<Claim>): Claim {
  const next = { ...claim, ...values };
  writeWhole(fileOf(claim.number, 'open'), next);
  return next;
}

/** Heard from its worker: its time limit starts again. */
export const heardFrom = (claim: Claim, minutes: number, at: Date = now()): Claim => changeClaim(claim, { heard: localStamp(at), until: limit(minutes, at) });

/** Ends a claim. Its number is refused from here on. */
export function closeClaim(claim: Claim, state: ClaimEnd, why: string, at: Date = now()): void {
  const { before: _before, ...kept } = claim;
  writeWhole(fileOf(claim.number, 'closed'), { ...kept, state, why, ended: localStamp(at) });
  fs.rmSync(fileOf(claim.number, 'open'), { force: true });
}

/** Why a call with this number is refused, or '' when the claim holds (and is `worker`'s, when one is named). */
export function claimProblem(n: number, worker = ''): string {
  const claim = Number.isInteger(n) && n > 0 ? readClaim(n) : null;
  if (!claim) return `There is no claim ${n}.`;
  if (worker && claim.worker !== worker) return `Claim ${n} is ${claim.worker}'s, not ${worker}'s.`;
  if (claim.state === 'open') return '';
  return `Claim ${n} (${claim.item}'s ${claim.stage}) is over: ${claim.why}. Nothing done under it counts any more.`;
}

/** The claim this process's session works under (sessions.ts sets it), or 0: a session of the present way has none. */
export const ownClaim = (): number => Number(process.env.WST_CLAIM || 0);

/** Why this process may change nothing any more: its session's claim is over. '' without a claim, or while it holds. */
export const ownClaimProblem = (): string => (process.env.WST_CLAIM ? claimProblem(ownClaim()) : '');
