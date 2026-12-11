// The API fuzzer (plan D19.2.3, 6d.2): each route, as each role, with hostile JSON bodies, hostile
// path values and hostile query strings. A 5xx, a connection that drops or a request that hangs is a
// finding; a 4xx is the server doing its job. fast-check generates the bodies and shrinks a failing
// one to the smallest that still fails, so a finding names a body a person can read.
import * as fc from 'fast-check';
import type { Client } from '../shared/client.mts';
import { concreteUrl, hasTag } from './routes.mts';
import type { Route } from './routes.mts';

export interface Role { name: string; client: Client }

export interface Finding {
  route: string; // "POST /api/x/<int>"
  role: string;
  kind: '5xx' | 'hang' | 'dropped' | 'server down';
  status?: number;
  url: string;
  body: string; // the (shrunk) body that did it, quoted
  reply: string; // the start of the answer
}

/** Routes that would sign the role out or lock the account for the rest of the run, or only wait. */
export const SKIPPED = [/\/api\/logout\b/, /\/api\/update_user_password\b/, /\/api\/forgot_password\b/, /\/api\/reset_password\b/, /\/api\/me\/delete/];

const FIELD_NAMES = ['id', 'person_id', 'email', 'name', 'first_name', 'last_name', 'password', 'session_id', 'product_id', 'purchase_id', 'class_id',
  'items', 'quantity', 'amount_cents', 'capacity', 'status', 'source_id', 'idempotency_key', 'date_us', 'start_time_us', 'end_time_us', 'for_person_id',
  'coupon_code', 'page', 'page_size', 'q', 'value', 'key', 'table', 'column', 'description', 'title', 'text', 'ids'];

const HOSTILE_STRINGS = ['', ' ', 'null', '0', '-1', '00', '0002', 'a'.repeat(70000), '\u0000', '\ud800', '"', '\\', '</script>', '\' OR 1=1 --', '${7*7}', '{placeholder}',
  '../../etc/passwd', '%00', '%', '𝒳'.repeat(500), '9'.repeat(40), '1e999', 'NaN', 'Infinity', '\r\nX-Injected: 1', '🔥', '٣'];

const HOSTILE_NUMBERS = [0, -0, -1, 1, 2147483647, 2147483648, -2147483649, 9007199254740991, 1e300, -1e300, 0.1, 1e-300];

const scalar: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(...HOSTILE_STRINGS), fc.constantFrom(...HOSTILE_NUMBERS), fc.string(), fc.integer(), fc.double(), fc.boolean(), fc.constant(null),
  fc.constant([]), fc.constant({}), fc.constant([[[[[[[[[[]]]]]]]]]]), fc.constant([null, null]));

const field = fc.oneof(fc.constantFrom(...FIELD_NAMES), fc.string({ maxLength: 12 }), fc.constantFrom('__proto__', 'constructor', ''));

const value: fc.Arbitrary<unknown> = fc.oneof(scalar, fc.array(scalar, { maxLength: 4 }), fc.dictionary(field, scalar, { maxKeys: 4 }));

/** A request body, as text: empty, broken JSON, JSON of the wrong shape, and objects with the wrong values in the usual fields. */
export const hostileBody: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom('', '{}', '[]', 'null', '""', '0', 'true', '{', '{"a":', '[1,2', '{"a":1}}', '\u0000', '﻿{}', '{"a":1e999}', '{"a":9223372036854775808}') },
  { weight: 4, arbitrary: fc.dictionary(field, value, { maxKeys: 6 }).map((object) => JSON.stringify(object)) },
  { weight: 2, arbitrary: value.map((v) => JSON.stringify(v) ?? 'null') },
  { weight: 1, arbitrary: fc.string() },
  { weight: 1, arbitrary: fc.constant('[' .repeat(2000) + ']'.repeat(2000)) },
);

export const hostilePathValue: fc.Arbitrary<{ int: string; string: string }> = fc.record({
  int: fc.constantFrom('0', '-1', '1', '2147483648', '9223372036854775807', '9223372036854775808', '99999999999999999999', '00', '1e3'),
  string: fc.constantFrom('x', '', '%00', '%', '..', '../x', 'a'.repeat(5000), '🔥', "' OR 1=1 --", '0002', '%E0%A4%A'),
});

export const hostileQuery: fc.Arbitrary<string> = fc.oneof(
  fc.constant(''),
  fc.dictionary(fc.constantFrom('q', 'page', 'page_size', 'from', 'to', 'id', 'email', 'date_us', 'class_id', 'person_id', 'limit', 'offset'), fc.constantFrom(...HOSTILE_STRINGS.filter((s) => s.length < 200), '-1', '99999999999999999999'), { maxKeys: 4 })
    .map((query) => Object.entries(query).map(([k, v]) => `${encodeWellFormed(k)}=${encodeWellFormed(v)}`).join('&')).map((q) => (q ? `?${q}` : '')),
);

/** encodeURIComponent throws on a lone surrogate; the fuzzer's strings can hold one. */
function encodeWellFormed(text: string): string { return encodeURIComponent(text.toWellFormed()); }

const carriesBody = (method: string) => method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';

export interface FuzzOptions {
  runsPerRoute: number;
  seed?: number;
  timeoutMs: number;
  healthUrl: string;
  /** Called after each (route, role): lets the caller log progress. */
  onGroup?: (route: string, role: string, finding?: Finding) => void;
}

async function alive(url: string): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  try { return (await fetch(url, { signal: abort.signal })).ok; } catch { return false; } finally { clearTimeout(timer); }
}

export const FIXED_BODIES = ['', '{}', '[]', 'null', '{"a":', '{"id":-1}'];

/** One request; a 5xx, a hang or a dropped connection comes back as a finding. */
export async function send(route: Route, role: Role, label: string, path: string, body: string, timeoutMs: number): Promise<Finding | undefined> {
  try {
    const reply = await role.client.request(route.method, path, body === '' ? undefined : body, { raw: true, timeoutMs });
    if (reply.status >= 500) return { route: label, role: role.name, kind: '5xx', status: reply.status, url: path, body: JSON.stringify(body), reply: reply.body.slice(0, 160) };
  } catch (error) {
    const timedOut = (error as Error).name === 'TimeoutError' || /timed out|abort/i.test((error as Error).message);
    return { route: label, role: role.name, kind: timedOut ? 'hang' : 'dropped', url: path, body: JSON.stringify(body), reply: (error as Error).message.slice(0, 160) };
  }
  return undefined;
}

/** Fuzzes one route as one role; returns the shrunk finding, if any. */
export async function fuzzRoute(route: Route, role: Role, options: FuzzOptions): Promise<Finding | undefined> {
  const label = `${route.method} ${route.rule}`;
  let last: Finding | undefined;
  // First the bodies every handler should survive, so an empty body is never missed by chance.
  if (carriesBody(route.method)) {
    for (const body of FIXED_BODIES) {
      const finding = await send(route, role, label, concreteUrl(route.rule), body, options.timeoutMs);
      if (finding) { options.onGroup?.(label, role.name, finding); return finding; }
    }
  }
  const attempts = fc.record({ values: hostilePathValue, body: hostileBody, query: hostileQuery });
  const property = fc.asyncProperty(attempts, async ({ values, body, query }) => {
    const path = concreteUrl(route.rule, hasTag(route.rule) ? values : {}) + (route.method === 'GET' ? query : '');
    const finding = await send(route, role, label, path, carriesBody(route.method) ? body : '', options.timeoutMs);
    // Shrinking keeps the smallest input that still fails, and the last failing run is that one.
    if (finding) last = finding;
    return finding === undefined;
  });
  const details = await fc.check(property, { numRuns: options.runsPerRoute, seed: options.seed, endOnFailure: false, maxSkipsPerRun: 1 });
  let finding: Finding | undefined = details.failed ? last : undefined;
  if (!finding && !(await alive(options.healthUrl))) {
    finding = { route: label, role: role.name, kind: 'server down', url: route.rule, body: '', reply: 'the server stopped answering /api/health after this route' };
  }
  options.onGroup?.(label, role.name, finding);
  return finding;
}

export async function fuzzAll(routes: Route[], roles: Role[], options: FuzzOptions): Promise<{ requestsGroups: number; findings: Finding[]; skipped: string[] }> {
  const findings: Finding[] = [];
  const skipped: string[] = [];
  let groups = 0;
  for (const route of routes) {
    if (SKIPPED.some((pattern) => pattern.test(route.rule))) { skipped.push(`${route.method} ${route.rule}`); continue; }
    for (const role of roles) {
      groups++;
      const finding = await fuzzRoute(route, role, options);
      if (finding) findings.push(finding);
    }
  }
  return { requestsGroups: groups, findings, skipped };
}

/** One finding per route and kind: a route that fails as every role is one finding, not four. */
export function uniqueFindings(findings: Finding[]): Finding[] {
  const seen = new Map<string, Finding>();
  for (const finding of findings) {
    const key = `${finding.route}|${finding.kind}|${finding.status ?? ''}`;
    if (!seen.has(key)) seen.set(key, finding);
  }
  return [...seen.values()];
}
