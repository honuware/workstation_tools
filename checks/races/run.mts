// Night check "races" (plan 6d.2): the last spot in a class, a purchase paid twice, and two admins
// saving one product, each followed by the data health queries.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--members 20] [--reuse] [--keep]
// Pay-twice with Square's sandbox runs only when NIGHT_SQUARE_SANDBOX_TOKEN and
// NIGHT_SQUARE_LOCATION_ID are set (the studio's sandbox credentials are in its own database only).
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { option, runTestHelper } from '../shared/slot.mts';
import { signIn } from '../shared/world.mts';
import { loadInvariants, productNote } from '../data-health/health.mts';
import { describeRaces, lastSpot, payTwice, squareDoublePay, twoAdmins } from './races.mts';
import type { RaceResult } from './races.mts';
import { requirePack } from '../../core/src/packs.ts';

requirePack('studio-checks', 'checks\\races');
const args = process.argv.slice(2);
const members = Number(option(args, 'members', '20'));
const invariants = loadInvariants(option(args, 'note', '') || productNote());
const results: RaceResult[] = [];

await withSite(args, { check: 'races', members }, async ({ slot, world }) => {
  results.push(await lastSpot(world, invariants));
  results.push(await payTwice(world, invariants));
  const token = process.env.NIGHT_SQUARE_SANDBOX_TOKEN, location = process.env.NIGHT_SQUARE_LOCATION_ID;
  if (token && location) {
    for (const [key, value] of [['square_access_token', token], ['square_location_id', location], ['square_environment', 'sandbox']]) await runTestHelper(slot, '--command=set_secret', `--key=${key}`, `--value=${value}`);
    results.push(await squareDoublePay(world, invariants));
  } else console.log('Pay twice with Square: not run, no NIGHT_SQUARE_SANDBOX_TOKEN (the sandbox credentials are in the studio database only).');
  results.push(await twoAdmins(world, await signIn(slot, 'admin2', 'second admin'), invariants));
});

for (const result of results) {
  console.log(`${result.problems.length ? 'LOST' : 'held'} ${result.name}: ${result.answers} in ${result.seconds.toFixed(1)}s`);
  for (const problem of result.problems) console.log(`    ${problem}`);
  for (const violation of result.violations) for (const row of violation.rows.slice(0, 5)) console.log(`    ${violation.invariant}: ${row.join(' | ')}`);
}
finishNight(results.some((result) => result.problems.length) ? 'failed' : 'passed', describeRaces(results));
