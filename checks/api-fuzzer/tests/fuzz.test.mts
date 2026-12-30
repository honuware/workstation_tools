import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { reposFolder } from '../../../core/src/owner.ts';
import { Client } from '../../shared/client.mts';
import { fuzzAll, fuzzRoute, uniqueFindings } from '../fuzz.mts';
import { concreteUrl, matrixFiles, parseRoutes } from '../routes.mts';
import { listenLocal } from '../../shared/listen.mts';

// A test double of a server: /api/good answers anything with 4xx, /api/empty_body_500 is the
// plant for Phase 6d's C3 (a route that returns 500 on an empty body), /api/hang never answers
// the body '{}', /api/crash drops the connection on a body that starts with '[', and everything
// else is a 404.
function plantedServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const url = request.url ?? '';
        if (url === '/api/health') { response.end('ok'); return; }
        if (url.startsWith('/api/good')) { response.statusCode = body.startsWith('{') ? 400 : 422; response.end('{"error":"no"}'); return; }
        if (url.startsWith('/api/empty_body_500')) { response.statusCode = body === '' ? 500 : 400; response.end('boom'); return; }
        if (url.startsWith('/api/hang')) { if (body === '{}') return; response.statusCode = 400; response.end(); return; }
        if (url.startsWith('/api/crash')) { if (body.startsWith('[')) { request.socket.destroy(); return; } response.statusCode = 400; response.end(); return; }
        response.statusCode = 404; response.end();
      });
    });
    listenLocal(server).then((port) => resolve({ server, baseUrl: `http://127.0.0.1:${port}` }), reject);
  });
}

const options = (baseUrl: string) => ({ runsPerRoute: 25, seed: 7, timeoutMs: 700, healthUrl: `${baseUrl}/api/health` });

test('a route that answers 500 to an empty body is found, as the body that did it', async () => {
  const { server, baseUrl } = await plantedServer();
  try {
    const finding = await fuzzRoute({ method: 'POST', rule: '/api/empty_body_500' }, { name: 'member', client: new Client(baseUrl) }, options(baseUrl));
    assert.ok(finding, 'the fuzzer found nothing');
    assert.equal(finding.kind, '5xx');
    assert.equal(finding.status, 500);
    assert.equal(finding.body, '""');
    assert.equal(finding.role, 'member');
  } finally { server.close(); }
});

test('a route that hangs, and one that drops the connection, are found; a good route is not', async () => {
  const { server, baseUrl } = await plantedServer();
  try {
    const client = new Client(baseUrl);
    const hang = await fuzzRoute({ method: 'POST', rule: '/api/hang' }, { name: 'admin', client }, options(baseUrl));
    assert.equal(hang?.kind, 'hang');
    const crash = await fuzzRoute({ method: 'POST', rule: '/api/crash' }, { name: 'admin', client }, options(baseUrl));
    assert.equal(crash?.kind, 'dropped');
    const good = await fuzzRoute({ method: 'POST', rule: '/api/good/<int>' }, { name: 'admin', client }, options(baseUrl));
    assert.equal(good, undefined);
    const get = await fuzzRoute({ method: 'GET', rule: '/api/good/<string>' }, { name: 'admin', client }, options(baseUrl));
    assert.equal(get, undefined);
  } finally { server.close(); }
});

test('fuzzAll runs every route as every role, skips the sign-out routes, and unique-ifies repeats', async () => {
  const { server, baseUrl } = await plantedServer();
  try {
    const roles = ['signed out', 'member', 'admin'].map((name) => ({ name, client: new Client(baseUrl, name) }));
    const result = await fuzzAll(
      [{ method: 'POST', rule: '/api/empty_body_500' }, { method: 'POST', rule: '/api/logout' }, { method: 'GET', rule: '/api/good' }],
      roles, options(baseUrl));
    assert.equal(result.requestsGroups, 6);
    assert.deepEqual(result.skipped, ['POST /api/logout']);
    assert.equal(result.findings.length, 3);
    assert.equal(uniqueFindings(result.findings).length, 1);
  } finally { server.close(); }
});

test('the route list comes from the matrix rows, each route once, whichever row kind', () => {
  const source = `Row("GET", "/api/a", kPublicAccess),\n ProbedRow("GET", "/api/b/<int>", kAdminAccess, "/api/b/1", ""),\n OwnedRow("DELETE", "/api/c/<string>", kSignedInAccess, x),\n Row("GET", "/api/a", kPublicAccess),`;
  assert.deepEqual(parseRoutes(source), [
    { method: 'GET', rule: '/api/a', access: 'kPublicAccess' }, { method: 'GET', rule: '/api/b/<int>', access: 'kAdminAccess' },
    { method: 'DELETE', rule: '/api/c/<string>', access: 'kSignedInAccess' },
  ]);
  assert.equal(concreteUrl('/api/b/<int>/x/<string>'), '/api/b/1/x/x');
});

test("the route lists are read from the checkouts in the owner's repos folder", () => {
  const files = matrixFiles();
  assert.deepEqual(files.map((f) => f.replace(/\\/g, '/').split('/').pop()), ['route_census_test.cpp', 'app_permission_matrix_test.cpp']);
  assert.ok(files[0].startsWith(join(reposFolder(), 'server_components')) && files[1].startsWith(join(reposFolder(), 'knottyyoga')));
});
