// Races on the things that matter (plan D19.2.2, 6d.2): many requests at once for the last spot in
// a class, a purchase paid twice, and two admins saving one product. Each race ends by running the
// data health queries, because a request can answer "fine" while the data is wrong.
import { Client } from '../shared/client.mts';
import { one, sql } from '../shared/world.mts';
import type { World } from '../shared/world.mts';
import { makeWorkshop } from '../shared/world.mts';
import { describeViolations, runInvariants } from '../data-health/health.mts';
import type { Invariant, Violation } from '../data-health/health.mts';

export interface RaceResult {
  name: string;
  /** What the requests answered, counted: `200 x1, 400 x19`. */
  answers: string;
  /** What is wrong afterwards, in words; empty when nothing. */
  problems: string[];
  violations: Violation[];
  seconds: number;
}

export function tally(statuses: number[]): string {
  const counts = new Map<number, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].sort((a, b) => a[0] - b[0]).map(([status, count]) => `${status} x${count}`).join(', ');
}

/** Starts every request together: all are created, then released at once. */
export async function atOnce<T>(jobs: (() => Promise<T>)[]): Promise<T[]> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const running = jobs.map(async (job) => { await gate; return job(); });
  release();
  return Promise.all(running);
}

function finish(name: string, started: number, statuses: number[], problems: string[], invariants: Invariant[], world: World): RaceResult {
  const health = runInvariants(world.slot.database, invariants, (database, text) => sql({ slot: { ...world.slot, database }, container: world.container }, text));
  return { name, answers: tally(statuses), problems: [...problems, ...(health.violations.length ? [`data health: ${describeViolations(health)}`] : [])], violations: health.violations, seconds: (Date.now() - started) / 1000 };
}

/** The last spot: capacity 1, `members.length` members book at once. At most one may hold the seat. */
export async function lastSpot(world: World, invariants: Invariant[]): Promise<RaceResult> {
  const started = Date.now();
  const { sessionId } = await makeWorkshop(world, `Last spot ${Date.now()}`, 1, 4500);
  const replies = await atOnce(world.members.map((member) => () => member.post(`/api/book_event/${sessionId}`, {}, { timeoutMs: 60000 })));
  const confirmed = Number(one(world, `SELECT count(*) FROM bookings WHERE event_session_id = ${sessionId} AND status IN ('confirmed','attended','no_show')`));
  const bookedCount = Number(one(world, `SELECT booked_count FROM event_sessions WHERE id = ${sessionId}`));
  const problems: string[] = [];
  if (confirmed > 1) problems.push(`${confirmed} members hold the one seat (session ${sessionId})`);
  if (bookedCount !== confirmed) problems.push(`booked_count says ${bookedCount} but ${confirmed} bookings are confirmed`);
  const errors = replies.filter((reply) => reply.status >= 500).length;
  if (errors) problems.push(`${errors} requests answered 5xx`);
  return finish('last spot', started, replies.map((reply) => reply.status), problems, invariants, world);
}

/** A purchase paid twice at once with vouchers (Square's sandbox needs the studio's own credentials; see squareDoublePay). */
export async function payTwice(world: World, invariants: Invariant[]): Promise<RaceResult> {
  const started = Date.now();
  const { sessionId } = await makeWorkshop(world, `Pay twice ${Date.now()}`, 10, 4500);
  const book = await world.member.post(`/api/book_event/${sessionId}`, {});
  const purchaseId = ((book.json as { purchase?: { id?: number }; purchase_id?: number } | undefined)?.purchase?.id) ?? (book.json as { purchase_id?: number } | undefined)?.purchase_id;
  if (book.status !== 200 || !purchaseId) throw new Error(`Booking for the pay-twice race answered ${book.status}: ${book.body.slice(0, 300)}`);
  const memberId = Number(one(world, `SELECT id FROM people WHERE email = 'member1@night.test'`));
  const codes = [`NIGHT-${Date.now()}-A`, `NIGHT-${Date.now()}-B`];
  for (const code of codes) sql(world, `INSERT INTO vouchers (code, currency, initial_value_cents, remaining_value_cents, issued_to_person_id, is_active) VALUES ('${code}', 'USD', 10000, 10000, ${memberId}, true)`);
  const replies = await atOnce(codes.map((code) => () => world.member.post(`/api/purchase_pay_voucher/${purchaseId}`, { voucher_code: code }, { timeoutMs: 60000 })));
  const problems: string[] = [];
  const total = Number(one(world, `SELECT total_cents FROM purchases WHERE id = ${purchaseId}`));
  const applied = Number(one(world, `SELECT COALESCE(SUM(applied_cents), 0) FROM purchase_payments WHERE purchase_id = ${purchaseId}`));
  const spent = Number(one(world, `SELECT COALESCE(SUM(redeemed_cents), 0) FROM voucher_redemptions WHERE purchase_id = ${purchaseId}`));
  if (applied > total) problems.push(`the purchase cost ${total} cents and ${applied} were applied to it`);
  if (spent > total) problems.push(`vouchers gave up ${spent} cents for a ${total} cent purchase`);
  const errors = replies.filter((reply) => reply.status >= 500).length;
  if (errors) problems.push(`${errors} requests answered 5xx`);
  return finish('pay twice', started, replies.map((reply) => reply.status), problems, invariants, world);
}

/** Pay twice with Square's sandbox: only when the studio's sandbox credentials are in the scratch database. */
export async function squareDoublePay(world: World, invariants: Invariant[]): Promise<RaceResult> {
  const started = Date.now();
  const { sessionId } = await makeWorkshop(world, `Square twice ${Date.now()}`, 10, 4500);
  const book = await world.member.post(`/api/book_event/${sessionId}`, {});
  const purchaseId = ((book.json as { purchase?: { id?: number } } | undefined)?.purchase?.id);
  if (book.status !== 200 || !purchaseId) throw new Error(`Booking answered ${book.status}: ${book.body.slice(0, 300)}`);
  const replies = await atOnce([1, 2].map((n) => () => world.member.post(`/api/purchase_pay_card/${purchaseId}`, { source_id: 'cnon:card-nonce-ok', idempotency_key: `night-${Date.now()}-${n}` }, { timeoutMs: 90000 })));
  const total = Number(one(world, `SELECT total_cents FROM purchases WHERE id = ${purchaseId}`));
  const completed = sql(world, `SELECT count(*), COALESCE(SUM(amount_cents), 0) FROM payments p JOIN purchase_payments pp ON pp.payment_id = p.id WHERE pp.purchase_id = ${purchaseId} AND p.status = 'COMPLETED' AND p.refund_for_payment_id IS NULL`)[0];
  const problems: string[] = [];
  if (Number(completed[1]) > total) problems.push(`the member was charged ${completed[1]} cents for a ${total} cent purchase (${completed[0]} payments)`);
  return finish('pay twice (Square sandbox)', started, replies.map((reply) => reply.status), problems, invariants, world);
}

/** Two admins save the same product: different fields at once, and the same new product code at once. */
export async function twoAdmins(world: World, second: Client, invariants: Invariant[]): Promise<RaceResult> {
  const started = Date.now();
  const { productId } = await makeWorkshop(world, `Two admins ${Date.now()}`, 10, 4500);
  const statuses: number[] = [];
  const problems: string[] = [];
  for (let round = 1; round <= 10; round++) {
    const name = `Name ${round}`, code = `code-${round}-${Date.now()}`;
    const replies = await atOnce([
      () => world.admin.post('/api/update_item', { table_name: 'products', value: { name }, column_name: 'id', column_value: String(productId) }),
      () => second.post('/api/update_item', { table_name: 'products', value: { code }, column_name: 'id', column_value: String(productId) }),
    ]);
    statuses.push(...replies.map((reply) => reply.status));
    const row = sql(world, `SELECT name, code FROM products WHERE id = ${productId}`)[0];
    if (row[0] !== name || row[1] !== code) problems.push(`round ${round}: saved ${JSON.stringify(row)}, wanted [${name}, ${code}]`);
  }
  const sameCode = `same-code-${Date.now()}`;
  const creates = await atOnce([world.admin, second].map((admin) => () => admin.post('/api/admin/create_product', { name: 'Same code', kind: 'event', code: sameCode }, { timeoutMs: 60000 })));
  statuses.push(...creates.map((reply) => reply.status));
  const made = Number(one(world, `SELECT count(*) FROM products WHERE code = '${sameCode}'`));
  if (made > 1) problems.push(`two admins creating code ${sameCode} at once made ${made} products`);
  if (creates.some((reply) => reply.status >= 500)) problems.push(`creating the same product code twice at once answered ${creates.map((r) => r.status).join(' and ')}`);
  return finish('two admins', started, statuses, problems, invariants, world);
}

export function describeRaces(results: RaceResult[]): string {
  const broken = results.filter((result) => result.problems.length);
  return `${results.length} races (${results.map((result) => result.name).join(', ')}), ${broken.length} lost` + (broken.length ? `: ${broken.map((result) => result.name).join(', ')}` : '');
}
