// Night check "network faults" (plan D19.2.4, 6d.2): Toxiproxy between slot b's server and Postgres,
// five faults, each during a booking and during a payment, then whether the server came back, whether
// what a 200 promised is in the database, and the data health queries. Square's link is not tried: the
// server's Square address is fixed in code and the sandbox credentials live in the studio database only.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--keep]
import { execFileSync } from 'node:child_process';
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { option, sharedTarget, slotProgram, slotServerContainer, waitForServer } from '../shared/slot.mts';
import { makeWorkshop, one, sql } from '../shared/world.mts';
import type { World } from '../shared/world.mts';
import { productNote, describeViolations, loadInvariants, runInvariants } from '../data-health/health.mts';
import { describeFaults, judge } from './faults.mts';
import type { Outcome } from './faults.mts';
import { CONTAINER, DATABASE_PORT, SCENARIOS, Toxiproxy, startContainer, stopContainer } from './toxiproxy.mts';
import { requirePack } from '../../core/src/packs.ts';

requirePack('studio-checks', 'checks\\network-faults');
const args = process.argv.slice(2);
const HANG_SECONDS = 20;
const invariants = loadInvariants(option(args, 'note', '') || productNote());
const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8' });
const outcomes: Outcome[] = [];
const problems: string[] = [];

async function healthy(baseUrl: string, seconds: number): Promise<boolean> {
  try { await waitForServer(baseUrl, seconds); return true; } catch { return false; }
}

/** After a fault: does a database-backed request (who am I) work again, and how soon? */
async function signedInAgain(world: World): Promise<boolean> {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { if ((await world.admin.get('/api/me', { timeoutMs: 8000 })).status === 200) return true; } catch { /* still down */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function attempt(world: World, action: string, scenarioName: string, run: () => Promise<{ status: number; ok: boolean }>, saved: () => boolean, toxiproxy: Toxiproxy, apply: () => Promise<void>, clear: () => Promise<void>): Promise<Outcome> {
  await apply();
  const started = Date.now();
  let status = 0;
  try { status = (await run()).status; } catch { status = 0; }
  const seconds = (Date.now() - started) / 1000;
  await clear();
  const recovered = (await healthy(world.slot.baseUrl, 45)) && (await signedInAgain(world));
  const savedWhatItSaid = status === 200 ? saved() : undefined;
  let retryClean = true;
  if (recovered) { try { retryClean = (await run()).status < 500; } catch { retryClean = false; } }
  const health = runInvariants(world.slot.database, invariants, (database, text) => sql({ slot: { ...world.slot, database }, container: world.container }, text));
  return { scenario: scenarioName, action, status, seconds, recovered, savedWhatItSaid, retryClean, violations: health.violations.length ? [describeViolations(health)] : [] };
}

await withSite(args, { check: 'network-faults', members: 2 }, async ({ slot, world }) => {
  // Swap the slot's server for one whose database connection goes through Toxiproxy.
  const serverName = await slotServerContainer(slot);
  startContainer();
  const toxiproxy = new Toxiproxy();
  for (let tries = 0; tries < 30; tries++) { try { await toxiproxy.createProxy('db', DATABASE_PORT, 'postgresql:5432'); break; } catch (error) { if (tries === 29) throw error; await new Promise((r) => setTimeout(r, 1000)); } }
  docker('rm', '-f', serverName);
  await slotProgram(slot, 'server', { host: CONTAINER, port: String(DATABASE_PORT), network: sharedTarget().network }, { name: serverName, detached: true });
  await waitForServer(slot.baseUrl);
  console.log(`Server ${serverName} now reaches Postgres through ${CONTAINER}:${DATABASE_PORT}.`);

  const memberId = Number(one(world, `SELECT id FROM people WHERE email = 'member1@night.test'`));
  for (const scenario of SCENARIOS) {
    try {
    const apply = () => scenario.apply(toxiproxy, 'db');
    const clear = () => scenario.clear(toxiproxy, 'db');

    const booking = await makeWorkshop(world, `Fault booking ${scenario.name}`, 10, 4500);
    outcomes.push(await attempt(world, 'booking', scenario.name,
      () => world.member.post(`/api/book_event/${booking.sessionId}`, {}, { timeoutMs: HANG_SECONDS * 1000 }).then((r) => ({ status: r.status, ok: r.status === 200 })),
      () => Number(one(world, `SELECT count(*) FROM bookings WHERE event_session_id = ${booking.sessionId} AND person_id = ${memberId} AND status IN ('confirmed','waitlisted')`)) > 0,
      toxiproxy, apply, clear));

    const paid = await makeWorkshop(world, `Fault payment ${scenario.name}`, 10, 4500);
    const made = await world.members[1].post(`/api/book_event/${paid.sessionId}`, {});
    const purchaseId = (made.json as { purchase?: { id?: number } } | undefined)?.purchase?.id;
    if (made.status !== 200 || !purchaseId) throw new Error(`Booking before the payment fault answered ${made.status}: ${made.body.slice(0, 300)}`);
    const secondId = Number(one(world, `SELECT id FROM people WHERE email = 'member2@night.test'`));
    const code = `NIGHT-FAULT-${Date.now()}`;
    sql(world, `INSERT INTO vouchers (code, currency, initial_value_cents, remaining_value_cents, issued_to_person_id, is_active) VALUES ('${code}', 'USD', 10000, 10000, ${secondId}, true)`);
    outcomes.push(await attempt(world, 'payment', scenario.name,
      () => world.members[1].post(`/api/purchase_pay_voucher/${purchaseId}`, { voucher_code: code }, { timeoutMs: HANG_SECONDS * 1000 }).then((r) => ({ status: r.status, ok: r.status === 200 })),
      () => Number(one(world, `SELECT count(*) FROM purchase_payments WHERE purchase_id = ${purchaseId}`)) > 0,
      toxiproxy, apply, clear));
    const last = outcomes[outcomes.length - 2];
    console.log(`${scenario.name}: booking ${last.status || 'no answer'} in ${last.seconds.toFixed(1)}s, payment ${outcomes[outcomes.length - 1].status || 'no answer'} in ${outcomes[outcomes.length - 1].seconds.toFixed(1)}s`);
    } catch (error) {
      problems.push(`after "${scenario.name}", a request made with no fault in place failed: ${(error as Error).message}`);
      console.log(`${scenario.name}: ${(error as Error).message}`);
      await scenario.clear(toxiproxy, 'db').catch(() => undefined);
    }
  }
  for (const outcome of outcomes) problems.push(...judge(outcome, HANG_SECONDS));
});
stopContainer();
for (const problem of problems) console.log(`FINDING ${problem}`);
finishNight(problems.length ? 'failed' : 'passed', describeFaults(outcomes, problems));
