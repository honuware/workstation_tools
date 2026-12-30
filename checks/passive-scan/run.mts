// Night check "passive security scan" (plan N6, 6b.5): OWASP ZAP reads every answer to a list of
// GET requests (the permission matrix's routes with no id in them) sent signed out, as a member
// and as an admin, plus a sign-in, for missing headers, cookie flags and information leaks.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--accepted <file>] [--reuse] [--keep]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasTag, loadRoutes } from '../api-fuzzer/routes.mts';
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { option } from '../shared/slot.mts';
import { PASSWORD, DOMAIN } from '../shared/world.mts';
import { parseReport, planYaml, summarize, ZAP_IMAGE } from './zap.mts';
import type { Accepted, ZapRequest } from './zap.mts';
import { requirePack } from '../../core/src/packs.ts';

const here = dirname(fileURLToPath(import.meta.url));
requirePack('studio-checks', 'checks\\passive-scan');
const args = process.argv.slice(2);
const acceptedFile = option(args, 'accepted', join(here, 'accepted.json'));
const accepted: Accepted[] = existsSync(acceptedFile) ? JSON.parse(readFileSync(acceptedFile, 'utf8')) : [];
const work = mkdtempSync(join(tmpdir(), 'zap-'));
let text = '';
let failing: { name: string; risk: string; instances: number; sample: string }[] = [];

await withSite(args, { check: 'passive-scan', members: 1 }, async ({ slot, world }) => {
  // The container reaches the host's 127.0.0.1 listener as host.docker.internal.
  const base = `http://host.docker.internal:${slot.port}`;
  const gets = loadRoutes().filter((route) => route.method === 'GET' && !hasTag(route.rule));
  const requests: ZapRequest[] = [];
  const as = (cookie: string | undefined) => (cookie ? [`Cookie: ${cookie}`] : undefined);
  for (const [who, cookie] of [['signed out', undefined], ['member', world.member.cookieHeader()], ['admin', world.admin.cookieHeader()]] as const) {
    for (const route of gets) {
      const open = route.access === 'kPublicAccess';
      if (who === 'signed out' && !open) continue;
      if (who !== 'signed out' && route.access === 'kAdminAccess' && who === 'member') continue;
      requests.push({ method: 'GET', url: `${base}${route.rule}`, headers: as(cookie) });
    }
  }
  requests.push({ method: 'POST', url: `${base}/api/login`, headers: ['Content-Type: application/json'], data: JSON.stringify({ email: `member1@${DOMAIN}`, password: PASSWORD, remember: true }) });
  requests.push({ method: 'POST', url: `${base}/api/login`, headers: ['Content-Type: application/json'], data: JSON.stringify({ email: `member1@${DOMAIN}`, password: 'wrong' }) });
  console.log(`ZAP: ${requests.length} requests through the passive scanner ...`);
  writeFileSync(join(work, 'plan.yaml'), planYaml(base, requests));
  const run = spawnSync('docker', ['run', '--rm', '-v', `${work}:/zap/wrk:rw`, ZAP_IMAGE, 'zap.sh', '-cmd', '-silent', '-autorun', '/zap/wrk/plan.yaml'], { encoding: 'utf8', timeout: 20 * 60 * 1000, maxBuffer: 256 * 1024 * 1024 });
  console.log((run.stdout ?? '').split('\n').slice(-12).join('\n'));
  if (!existsSync(join(work, 'report.json'))) throw new Error(`ZAP wrote no report (exit ${run.status}): ${((run.stderr ?? '') + (run.stdout ?? '')).split('\n').filter(Boolean).slice(-4).join(' | ')}`);
  const alerts = parseReport(readFileSync(join(work, 'report.json'), 'utf8'));
  for (const alert of alerts) console.log(`ALERT ${alert.risk}: ${alert.name} (${alert.instances} instances, e.g. ${alert.sample.replace(base, '')})`);
  const summary = summarize(alerts, accepted);
  text = `${requests.length} requests, ${summary.text}`;
  failing = summary.failing;
});
rmSync(work, { recursive: true, force: true });
finishNight(failing.length ? 'failed' : 'passed', text);
