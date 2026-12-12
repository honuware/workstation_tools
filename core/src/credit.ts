// The month's API credit (8.2, Workflow.md § The credit, rules P1 to P7). Every cost goes in a
// ledger (credit.jsonl in the state folder: when, which share, how much, what for), and everything
// else is worked out from it and the settings tables, so Status.md's numbers are only a display.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStatus, writeStatus } from './items.ts';
import { localDate, localStamp, now, stateDir, workflowDir } from './paths.ts';
import { readTable, readText, VaultError, withLock } from './vault.ts';

export type Share = 'items' | 'explore' | 'daily' | 'kept';

export interface CreditSettings {
  amount: number;
  renewalDay: number | null;
  keyFile: string;
  lastDays: number;
  shares: Record<Share, number>;
  /** Expected cost of an item's checks at each step, 0 to 3. */
  steps: number[];
}

const SHARE_NAMES: Record<string, Share> = { 'per-item checks': 'items', explore: 'explore', daily: 'daily', 'kept back': 'kept' };

export function creditSettings(dir = workflowDir()): CreditSettings {
  const label = 'Workflow.md';
  const text = readText(path.join(dir, 'Workflow.md'));
  const settings = new Map(readTable(text, label, 'The credit', ['Setting', 'Value']).map((r) => [r.cells.Setting, r.cells.Value]));
  const shares = { items: 0, explore: 0, daily: 0, kept: 0 } as Record<Share, number>;
  for (const r of readTable(text, label, 'The credit', ['Share', 'USD', 'Pays for'])) {
    const key = SHARE_NAMES[r.cells.Share];
    if (!key) throw new VaultError(`${label}:${r.line}: the share "${r.cells.Share}" isn't one the kernel knows (${Object.keys(SHARE_NAMES).join(', ')}).`);
    shares[key] = Number(r.cells.USD);
  }
  const steps = readTable(text, label, 'The credit', ['Step', 'What changes', "Expected cost of an item's checks"])
    .map((r) => Number(r.cells["Expected cost of an item's checks"].match(/(\d+(?:\.\d+)?) USD/)?.[1] ?? NaN));
  if (steps.some((s) => !Number.isFinite(s))) throw new VaultError(`${label} § The credit: a step's expected cost isn't "about <n> USD".`);
  const day = Number((settings.get('Renewal day') ?? '').match(/^\d{1,2}$/)?.[0] ?? NaN);
  const keyFile = process.env.WST_CREDIT_KEY_FILE || path.join(process.env.USERPROFILE || os.homedir(), '.wst', 'credit_key');
  return {
    amount: Number(settings.get('Monthly amount (USD)') ?? 0),
    renewalDay: day >= 1 && day <= 31 ? day : null,
    keyFile,
    lastDays: Number(settings.get('Last days') ?? 7),
    shares,
    steps,
  };
}

// ---------------------------------------------------------------- the ledger

export interface Spend { at: string; share: Share; usd: number; what: string; item: string }

export const ledgerPath = (): string => path.join(stateDir(), 'credit.jsonl');

export function readLedger(): Spend[] {
  const file = ledgerPath();
  if (!fs.existsSync(file)) return [];
  const out: Spend[] = [];
  for (const l of readText(file).split(/\r?\n/)) {
    try {
      if (l.trim()) out.push(JSON.parse(l));
    } catch {
      /* a line cut short by a crash */
    }
  }
  return out;
}

// ---------------------------------------------------------------- the month

const midnight = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayOf = (year: number, month: number, day: number): Date => new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));

/** The credit month `at` is in: from the last renewal day to the next. */
export function monthBounds(at: Date, renewalDay: number): { start: Date; renews: Date } {
  let start = dayOf(at.getFullYear(), at.getMonth(), renewalDay);
  if (start > midnight(at)) start = dayOf(at.getFullYear(), at.getMonth() - 1, renewalDay);
  return { start, renews: dayOf(start.getFullYear(), start.getMonth() + 1, renewalDay) };
}

/** Days left in the month, counting today. */
export function daysLeft(at: Date, renews: Date): number {
  return Math.max(1, Math.round((renews.getTime() - midnight(at).getTime()) / 86_400_000));
}

export interface CreditView {
  state: 'none' | 'ok' | 'stepped-down' | 'spent';
  why: string;
  month: string;
  renews: string;
  daysLeft: number;
  lastDays: boolean;
  spent: Record<Share, number> & { total: number };
  spentToday: Record<Share, number>;
  allowance: { items: number; explore: number; daily: number };
  /** The per-item checks' projected need for the days left (P4). */
  reserve: number;
  step: number;
  expectedItems: number;
}

const round = (n: number): number => Math.round(n * 10000) / 10000;

/** Everything P1 to P7 work out, at a moment. */
export function creditView(at: Date = now(), s: CreditSettings = creditSettings(), ledger: Spend[] = readLedger()): CreditView {
  const zero = (): Record<Share, number> => ({ items: 0, explore: 0, daily: 0, kept: 0 });
  const empty: CreditView = {
    state: 'none', why: '', month: '', renews: '', daysLeft: 0, lastDays: false, spent: { ...zero(), total: 0 }, spentToday: zero(),
    allowance: { items: 0, explore: 0, daily: 0 }, reserve: 0, step: 0, expectedItems: 0,
  };
  if (s.renewalDay === null) return { ...empty, why: "Workflow.md's renewal day is empty: the credit isn't set up (Phase 10.3), so every session uses the plan" };
  if (!fs.existsSync(s.keyFile)) return { ...empty, why: `there's no credit key file (${s.keyFile})` };
  const { start, renews } = monthBounds(at, s.renewalDay);
  const today = localDate(at);
  const inMonth = ledger.filter((x) => new Date(x.at) >= start && new Date(x.at) < renews);
  const spent = { ...zero(), total: 0 };
  const spentToday = zero();
  const before = zero();
  for (const x of inMonth) {
    spent[x.share] += x.usd;
    spent.total += x.usd;
    if (x.at.slice(0, 10) === today) spentToday[x.share] += x.usd;
    else before[x.share] += x.usd;
  }
  const left = daysLeft(at, renews);
  const lastDays = left <= s.lastDays;

  // P3's expected items: today's items or the last seven days' mean, whichever is more; 2 before there's data.
  const itemDays = new Map<string, Set<string>>();
  const weekAgo = new Date(midnight(at).getTime() - 7 * 86_400_000);
  let itemsWeek = 0;
  for (const x of ledger) {
    if (x.share !== 'items' && x.share !== 'kept') continue;
    const d = x.at.slice(0, 10);
    if (x.item) (itemDays.get(d) ?? itemDays.set(d, new Set()).get(d)!).add(x.item);
    if (new Date(x.at) >= weekAgo && d !== today) itemsWeek += x.usd;
  }
  // A date alone parses as UTC midnight: read it as the local day it names.
  const pastDays = [...itemDays.keys()].filter((d) => d !== today && new Date(`${d}T00:00:00`) >= weekAgo);
  const meanItems = pastDays.length ? pastDays.reduce((n, d) => n + itemDays.get(d)!.size, 0) / 7 : 2;
  const expectedItems = Math.max(itemDays.get(today)?.size ?? 0, meanItems);
  const reserve = round((itemsWeek / 7) * left);

  const allowance = {
    items: round((s.shares.items - before.items) / left),
    explore: round((s.shares.explore - before.explore) / left),
    daily: round((s.shares.daily - before.daily) / left),
  };
  let step = 0;
  if (lastDays) {
    // P4: pacing stops; the kept-back money joins the per-item and explore shares; explore may spend all but the reserve.
    const pool = s.shares.items + s.shares.explore + s.shares.kept - spent.items - spent.explore - spent.kept;
    allowance.items = round(Math.max(0, pool));
    allowance.explore = round(spentToday.explore + Math.max(0, pool - reserve));
  } else {
    step = s.steps.findIndex((cost) => cost * expectedItems <= allowance.items);
    if (step < 0) step = s.steps.length - 1;
  }
  const state = spent.total >= s.amount ? 'spent' : step > 0 ? 'stepped-down' : 'ok';
  return {
    state, why: state === 'spent' ? `the month's ${s.amount} USD is spent; it renews ${localDate(renews)}` : '',
    month: localDate(start), renews: localDate(renews), daysLeft: left, lastDays,
    spent: Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, round(v)])) as CreditView['spent'],
    spentToday, allowance, reserve, step, expectedItems: round(expectedItems),
  };
}

/** Which share pays for a stage, session or batch request. */
export function shareFor(what: string): Share {
  if (what === 'explore') return 'explore';
  if (['summary', 'judge', 'judge, hard', 'night report'].includes(what)) return 'daily';
  return 'items';
}

/** P7: may a credit session or batch start now? Its share has money, the month isn't spent, and its cap fits. */
export function mayStart(share: Share, cap: number, at: Date = now(), s: CreditSettings = creditSettings(), ledger: Spend[] = readLedger()): { ok: boolean; why: string } {
  const v = creditView(at, s, ledger);
  if (v.state === 'none') return { ok: false, why: v.why };
  if (v.state === 'spent') return { ok: false, why: v.why };
  if (s.amount - v.spent.total < cap) return { ok: false, why: `its cap (${cap} USD) is more than the month has left (${round(s.amount - v.spent.total)} USD)` };
  if (share === 'explore') {
    // P5: below today's explore allowance, and the per-item reserve untouched.
    if (v.spentToday.explore >= v.allowance.explore) return { ok: false, why: `today's explore allowance (${v.allowance.explore} USD) is used (${round(v.spentToday.explore)} USD spent today)` };
    if (v.lastDays && s.amount - v.spent.total - s.shares.daily + v.spent.daily <= v.reserve) return { ok: false, why: `only the per-item checks' reserve (${v.reserve} USD) is left` };
    return { ok: true, why: '' };
  }
  if (share === 'items' || share === 'kept') {
    const left = s.shares.items + s.shares.kept - v.spent.items - v.spent.kept;
    return left > 0 ? { ok: true, why: '' } : { ok: false, why: 'the per-item share and the kept-back money are used' };
  }
  const left = s.shares[share] - v.spent[share];
  return left > 0 ? { ok: true, why: '' } : { ok: false, why: `the ${share} share is used` };
}

/**
 * P1: a cost, added to its share (the per-item share overflows into the kept-back money). With `once`,
 * a cost whose `what` is in the ledger already isn't added again (a tick killed after counting a batch
 * collects it again).
 */
export function addSpend(share: Share, usd: number, what: string, item = '', at: Date = now(), once = false): void {
  if (!(usd > 0)) return;
  if (once && readLedger().some((x) => x.what === what)) return;
  const s = creditSettings();
  let into: Share = share;
  if (share === 'items') {
    const v = creditView(at, s);
    if (v.state !== 'none' && v.spent.items + usd > s.shares.items && !v.lastDays) into = 'kept';
  }
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.appendFileSync(ledgerPath(), JSON.stringify({ at: localStamp(at), share: into, usd: round(usd), what, item }) + '\n');
  withLock(() => writeCreditStatus(at));
}

/** Status.md's credit lines, from the ledger (the tick calls it each day; addSpend after each cost). Under the caller's lock. */
export function writeCreditStatus(at: Date = now()): CreditView {
  const v = creditView(at);
  const before = readStatus();
  const values: Record<string, string | number> = {
    credit_state: v.state, credit_step: v.step, credit_month: v.month.slice(0, 7), credit_renews: v.renews,
    credit_spent: v.spent.total, credit_spent_items: v.spent.items, credit_spent_explore: v.spent.explore, credit_spent_daily: v.spent.daily, credit_spent_kept: v.spent.kept,
    credit_allowance_items: v.allowance.items, credit_allowance_explore: v.allowance.explore, credit_allowance_daily: v.allowance.daily,
    explore_spent_today: round(v.spentToday.explore),
  };
  if (String(before.credit_step ?? '') !== String(v.step) && before.credit_step !== undefined && before.credit_step !== '' && before.credit_step !== null) {
    // Each change of step is named in the 9 AM summary.
    fs.appendFileSync(path.join(stateDir(), 'credit-steps.jsonl'), JSON.stringify({ at: localStamp(at), from: before.credit_step, to: v.step }) + '\n');
  }
  writeStatus(values);
  return v;
}
