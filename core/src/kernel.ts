// What every wst command shares: who is asking (the session's WST_ITEM and WST_STAGE limit a stage
// to its own item), writing an item's properties after state.md's checks, the run records, what
// to tell the owner, and giving a slot back.
import fs from 'node:fs';
import path from 'node:path';
import { ownClaimProblem } from './claims.ts';
import { checkWrite, loadState, loadWorkflow } from './definitions.ts';
import type { Owner, Workflow } from './definitions.ts';
import { git } from './git.ts';
import { hostForSlot, isHome, slotOn, ssh, toRemote } from './hosts.ts';
import { getItem, getRepo, itemSlug, list, listItems, prop, slotPlace } from './items.ts';
import type { Item } from './items.ts';
import { localDate, localStamp, now, outboxPath, runsDir, workVault } from './paths.ts';
import { tellsFor, fill } from './transitions.ts';
import type { TransitionKey } from './transitions.ts';
import { linkTarget, readText, setProperties, VaultError, writeText } from './vault.ts';
import type { PropertyValue } from './vault.ts';

export class Refusal extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export interface Args {
  _: string[];
  [flag: string]: string | string[] | boolean | undefined;
}

/** `--flag value`, `--flag=value`, repeated flags as lists, bare `--flag` as true. */
export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    let key = a.slice(2);
    let value: string | boolean;
    const eq = key.indexOf('=');
    if (eq >= 0) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) value = argv[++i];
    else value = true;
    const prior = out[key];
    if (prior === undefined) out[key] = value;
    else out[key] = [...(Array.isArray(prior) ? prior : [String(prior)]), String(value)];
  }
  return out;
}

export function flag(args: Args, key: string): string {
  const v = args[key];
  if (v === undefined || v === false) return '';
  if (Array.isArray(v)) return v[v.length - 1];
  return v === true ? 'true' : v;
}

export function flags(args: Args, key: string): string[] {
  const v = args[key];
  if (v === undefined || v === false) return [];
  return (Array.isArray(v) ? v : [String(v)]).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean);
}

/** The item a command is about: --item or the first argument, or the session's own. A stage may name only its own. */
export function itemName(args: Args, required = true, companions = false): string {
  const named = flag(args, 'item') || args._[0] || '';
  const own = process.env.WST_ITEM ?? '';
  // A merge batch's session (OQ-45) may report on and read the items it merges with its own: those commands say so.
  if (own && named && named !== own && !(companions && inBatchOf(own, named))) throw new Refusal(`This session is ${own}'s ${process.env.WST_STAGE ?? ''} stage; it can't act on ${named}.`);
  const name = named || own;
  if (!name && required) throw new Refusal('Which item? Give --item "<name>" (a stage session has WST_ITEM).');
  return name;
}

/** `other` merges in the batch `lead`'s merge session leads (both name it in their `merge_batch`, the lead first). */
export function inBatchOf(lead: string, other: string): boolean {
  if (process.env.WST_STAGE && process.env.WST_STAGE !== 'merge') return false;
  try {
    const [a, b] = [getItem(lead), getItem(other)];
    return list(a, 'merge_batch')[0] === lead && list(a, 'merge_batch').includes(other) && list(b, 'merge_batch')[0] === lead;
  } catch {
    return false;
  }
}

export function ctx(): { workflow: Workflow; stages: Set<string> } {
  const workflow = loadWorkflow();
  return { workflow, stages: new Set([...workflow.stages.keys()]) };
}

// ---------------------------------------------------------------- run records

export function runFolder(item: Item | null): string {
  return process.env.WST_RUN || (item ? prop(item, 'run') : '');
}

export function appendJsonl(file: string, record: unknown): void {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
}

/** A new run folder for a stage: runs\{yyyy-MM-dd}\{item_slug}-{stage}-{n} (Workflow.md § Run records). */
export function newRunFolder(name: string, stage: string): string {
  const day = path.join(runsDir(), localDate());
  fs.mkdirSync(day, { recursive: true });
  const stem = `${itemSlug(name)}-${stage}-`;
  let n = 1;
  for (const e of fs.readdirSync(day)) if (e.startsWith(stem)) n = Math.max(n, Number(e.slice(stem.length)) + 1 || n);
  const folder = path.join(day, `${stem}${n}`);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

// ---------------------------------------------------------------- writing an item

/**
 * Sets an item's properties after state.md's checks (property listed, value allowed, owner right),
 * through the vault's write (refused if the note changed since it was read). Each change goes in
 * the item's run's kernel-writes.jsonl, so the validator can tell the kernel's changes from a session's,
 * and in the calling session's when that's another: a write from the dispatcher's session once went only
 * in the dispatcher's, and the running build was refused for it (the pilot's 12.4a, 12/15).
 */
export function writeItem(item: Item, values: Record<string, PropertyValue>, writer: Owner = 'kernel', also: Owner[] = []): Item {
  // Under the lock, so a claim taken back while a closer checked its criteria still stops the write.
  const over = ownClaimProblem();
  if (over) throw new Refusal(over);
  const { stages } = ctx();
  checkWrite(loadState().item, values, writer, stages, also);
  const current = readText(item.path);
  if (current !== item.text) throw new VaultError(`${item.name}'s note changed while the kernel was working on it; nothing was written. Try again.`);
  const text = setProperties(current, values);
  writeText(item.path, text, current);
  const fresh = getItem(item.name);
  for (const run of new Set([prop(fresh, 'run'), process.env.WST_RUN ?? ''])) if (run) appendJsonl(path.join(run, 'kernel-writes.jsonl'), { at: localStamp(), item: item.name, values });
  return fresh;
}

export function writeNoteBody(item: Item, change: (text: string) => string): Item {
  const current = readText(item.path);
  if (current !== item.text) throw new VaultError(`${item.name}'s note changed while the kernel was working on it; nothing was written. Try again.`);
  writeText(item.path, change(current), current);
  return getItem(item.name);
}

// ---------------------------------------------------------------- telling the owner

/**
 * What a stage change tells the owner, once per item and reason (`notified`): written to the outbox,
 * which notify (8.4) sends outside quiet hours (a security finding at once).
 */
export function tell(item: Item | null, key: TransitionKey, values: Record<string, string>, reason: string, variant = 0): string {
  const sentences = tellsFor(loadWorkflow(), key);
  if (!sentences.length) return '';
  const text = fill(sentences[Math.min(variant, sentences.length - 1)], { item: item?.name ?? '', ...values });
  const noticeKey = `${key}:${reason}`;
  if (item && list(item, 'notified').includes(noticeKey)) return '';
  appendJsonl(outboxPath(), { at: localStamp(), item: item?.name ?? '', key: noticeKey, text, urgent: key === 'security' });
  return noticeKey;
}

// ---------------------------------------------------------------- claims and slots

export const holds = (item: Item): string[] => list(item, 'holds');

/** Every unfinished item that holds `claim`, other than `except`. */
export function holdersOf(claim: string, except: string, items: Item[] = listItems()): Item[] {
  return items.filter((i) => i.name !== except && !['completed', 'rejected', 'dropped', 'chosen', 'not-chosen'].includes(prop(i, 'status')) && holds(i).includes(claim));
}

/** Items `name` is built on, directly or through others. */
export function dependenciesOf(name: string, items: Item[]): Set<string> {
  const byName = new Map(items.map((i) => [i.name, i]));
  const seen = new Set<string>();
  const walk = (n: string): void => {
    for (const d of list(byName.get(n) ?? { props: {} }, 'depends_on').map(linkTarget)) {
      if (!seen.has(d)) {
        seen.add(d);
        walk(d);
      }
    }
  };
  walk(name);
  return seen;
}

/**
 * The values that give back the item's slot and hot files (its migration and merge claims stay).
 * The slot's worktree is detached if the stage didn't; with uncommitted changes there, it isn't,
 * and the caller blocks the item.
 */
export function releaseSlot(item: Item): { values: Record<string, PropertyValue>; problem: string } {
  const kept = holds(item).filter((c) => !c.startsWith('slot:') && !c.startsWith('hot:'));
  const slot = prop(item, 'slot');
  let problem = '';
  if (slot && prop(item, 'repo')) {
    const folder = slotPlace(getRepo(linkTarget(item.props.repo)), slot).folder;
    if (fs.existsSync(path.join(folder, '.git'))) {
      if (git(folder, 'symbolic-ref', '-q', 'HEAD').code === 0) {
        if (git(folder, 'status', '--porcelain', '--untracked-files=no').stdout.trim()) problem = `uncommitted changes left in slot ${slot}`;
        else git(folder, 'checkout', '--quiet', '--detach');
      }
    }
    // A cloud slot: the same two in the host's clone, over ssh. A host that doesn't answer is left as it is: the
    // next dispatch there puts its clone where it needs it (sync.ts pushGit), and refuses over work it never saw.
    const host = hostForSlot(linkTarget(item.props.repo), slot);
    if (host && !problem) {
      const clone = toRemote(host, folder);
      const g = (...args: string[]): { code: number; stdout: string } => ssh(host, ['git', '-C', clone, ...args], { timeoutMs: 120_000 });
      if (g('symbolic-ref', '-q', 'HEAD').code === 0) {
        const status = g('status', '--porcelain', '--untracked-files=no');
        if (status.code === 0 && status.stdout.trim()) problem = `uncommitted changes left in ${isHome(host) ? slotOn(host, slot) : `cloud slot ${slot} on ${host.name}`}`;
        else if (status.code === 0) g('checkout', '--quiet', '--detach');
      }
    }
  }
  return { values: { holds: kept, slot: '' }, problem };
}

/** The stage budgets that start again at 0 with each new stage (Workflow.md § Budgets). */
export const STAGE_BUDGETS: Record<string, PropertyValue> = { attempts: 0, gate_runs: 0, resumes: 0, judge_sendbacks: 0, batch_resends: 0 };

export function today(): string {
  return localDate(now());
}

export function vault(): string {
  return workVault();
}
