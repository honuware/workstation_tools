// Night check "data health" (plan 6d.2): the invariant queries in the repo note, run against the
// slot's scratch database. Run it after any walkthrough, break-it or explore run, and it is what
// the race and network-fault checks end with.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--note <repo note>] [--database <stream_* name>]
import { finishNight } from '../shared/night.mts';
import { option, readSlot } from '../shared/slot.mts';
import { productNote, describeViolations, loadInvariants, runInvariants } from './health.mts';
import { requirePack } from '../../core/src/packs.ts';

requirePack('studio-checks', 'checks\\data-health');
const args = process.argv.slice(2);
const slot = readSlot(option(args, 'slot'));
const database = option(args, 'database', slot.database);
const result = runInvariants(database, loadInvariants(option(args, 'note', '') || productNote()));
for (const violation of result.violations) {
  console.log(`BROKEN ${violation.invariant}: ${violation.meaning}`);
  for (const row of violation.rows.slice(0, 10)) console.log(`    ${row.join(' | ')}`);
}
finishNight(result.violations.length ? 'failed' : 'passed', `${describeViolations(result)} in ${database}`);
