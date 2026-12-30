import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sharedTarget } from '../../shared/slot.mts';
import { API_PORT, DATABASE_PORT, SCENARIOS, Toxiproxy, runArguments } from '../toxiproxy.mts';

function recorder() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const fetchImpl = (async (url: string, init: { method: string; body?: string }) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
    const text = init.method === 'GET' ? JSON.stringify([{ name: 'a' }, { name: 'b' }]) : '{}';
    return new Response(text, { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, toxiproxy: new Toxiproxy('http://127.0.0.1:1', fetchImpl) };
}

test('the container joins the studio network and publishes only its API, on 127.0.0.1', () => {
  const args = runArguments();
  assert.ok(args.includes(`127.0.0.1:${API_PORT}:8474`));
  assert.deepEqual(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2), ['--network', 'knotty-net']);
  assert.equal(args.filter((a) => a === '-p').length, 1);
  assert.ok(args[args.length - 1].startsWith('ghcr.io/shopify/toxiproxy:'));
});

test('a proxy is created listening on the port the server will use, towards Postgres', async () => {
  const { calls, toxiproxy } = recorder();
  await toxiproxy.createProxy('db', DATABASE_PORT, 'host.docker.internal:5432');
  assert.deepEqual(calls[0], { method: 'POST', path: '/proxies', body: { name: 'db', listen: `0.0.0.0:${DATABASE_PORT}`, upstream: 'host.docker.internal:5432', enabled: true } });
});

test('every scenario applies something and clearing removes each toxic and re-enables the proxy', async () => {
  for (const scenario of SCENARIOS) {
    const { calls, toxiproxy } = recorder();
    await scenario.apply(toxiproxy, 'db');
    assert.ok(calls.length >= 1, scenario.name);
    assert.ok(calls.every((call) => call.method === 'POST'), scenario.name);
    calls.length = 0;
    await scenario.clear(toxiproxy, 'db');
    assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.path), ['/proxies/db/toxics/a', '/proxies/db/toxics/b'], scenario.name);
    assert.deepEqual(calls[calls.length - 1], { method: 'POST', path: '/proxies/db', body: { enabled: true } }, scenario.name);
  }
  assert.deepEqual(SCENARIOS.map((s) => s.name), ['slow database', 'connection reset', 'database gone', 'cut mid-answer', 'silent database']);
});

test('an error from Toxiproxy is thrown with its status', async () => {
  const toxiproxy = new Toxiproxy('http://127.0.0.1:1', (async () => new Response('nope', { status: 409 })) as unknown as typeof fetch);
  await assert.rejects(toxiproxy.createProxy('db', 1, 'x:1'), /answered 409/);
});

test("the proxy and a check's programs are on the network of owner.config, whoever's it is", () => {
  const before = process.env.WST_OWNER_CONFIG!;
  const folder = mkdtempSync(join(tmpdir(), 'other-owner-'));
  try {
    process.env.WST_OWNER_CONFIG = join(folder, 'owner.config');
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...JSON.parse(readFileSync(before, 'utf8')), test_database: { network: 'shop-net', container: 'shop-postgres', host: 'shop-db', image: 'postgres:17' } }));
    const args = runArguments();
    assert.equal(args[args.indexOf('--network') + 1], 'shop-net');
    assert.deepEqual(sharedTarget(), { host: 'shop-db', port: '5432', network: 'shop-net' });
  } finally {
    process.env.WST_OWNER_CONFIG = before;
    rmSync(folder, { recursive: true, force: true });
  }
});
