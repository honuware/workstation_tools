// Night check "api fuzzer" (plan D19.2.3, 6d.2): fast-check over the route census's list, each
// route as signed out, member, staff and admin, with hostile JSON, path values and queries. A 5xx,
// a hang, a dropped connection or a server that stops answering is a finding.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--runs 12] [--seed N] [--only <text>] [--reuse] [--keep]
import { Client } from '../shared/client.mts';
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { option } from '../shared/slot.mts';
import { fuzzAll, uniqueFindings } from './fuzz.mts';
import type { Finding } from './fuzz.mts';
import { loadRoutes } from './routes.mts';
import { requirePack } from '../../core/src/packs.ts';

requirePack('studio-checks', 'checks\\api-fuzzer');
const args = process.argv.slice(2);
const runs = Number(option(args, 'runs', '12'));
const seed = Number(option(args, 'seed', String(Date.now() % 100000)));
const only = option(args, 'only', '');
const routes = loadRoutes().filter((route) => !only || `${route.method} ${route.rule}`.includes(only));

let all: Finding[] = [];
let groups = 0;
let skipped: string[] = [];
await withSite(args, { check: 'api-fuzzer', members: 2 }, async ({ slot, world }) => {
  const roles = [
    { name: 'signed out', client: new Client(slot.baseUrl, 'signed out') },
    { name: 'member', client: world.member },
    { name: 'staff', client: world.staff },
    { name: 'admin', client: world.admin },
  ];
  console.log(`Fuzzing ${routes.length} routes as ${roles.length} roles, ${runs} random bodies each, seed ${seed}.`);
  const result = await fuzzAll(routes, roles, {
    runsPerRoute: runs, seed, timeoutMs: 15000, healthUrl: `${slot.baseUrl}/api/health`,
    onGroup: (route, role, finding) => { if (finding) console.log(`FOUND ${finding.kind} ${route} as ${role}: ${finding.status ?? ''} body ${finding.body.slice(0, 80)} -> ${finding.reply.slice(0, 80)}`); },
  });
  all = result.findings; groups = result.requestsGroups; skipped = result.skipped;
});

const unique = uniqueFindings(all);
const kinds = (kind: string) => unique.filter((finding) => finding.kind === kind).length;
for (const finding of unique) console.log(`FINDING ${finding.kind}${finding.status ? ` ${finding.status}` : ''}: ${finding.route} as ${finding.role}, ${finding.url}, body ${finding.body.slice(0, 200)}, answer ${JSON.stringify(finding.reply.slice(0, 120))}`);
const summary = `${routes.length - skipped.length} routes as 4 roles (${groups} route and role pairs), ${unique.length} findings (${kinds('5xx')} 5xx, ${kinds('hang')} hangs, ${kinds('dropped')} dropped, ${kinds('server down')} server down), seed ${seed}`;
finishNight(unique.length ? 'failed' : 'passed', summary);
