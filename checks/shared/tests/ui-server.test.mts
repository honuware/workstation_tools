import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isServerAddress, resolveInside, serveUi } from '../ui-server.mts';
import { listenLocal, LOWEST_PORT } from '../listen.mts';

test('the server owns /api, the sitemap and robots; everything else is the app', () => {
  assert.equal(isServerAddress('/api/health'), true);
  assert.equal(isServerAddress('/sitemap.xml'), true);
  assert.equal(isServerAddress('/calendar'), false);
});

test('a path that climbs out of the folder is refused', () => {
  const root = join(tmpdir(), 'ui-root');
  assert.ok(resolveInside(root, '/a/b.js'));
  assert.equal(resolveInside(root, '/../secret.txt'), undefined);
  assert.equal(resolveInside(root, '/%2e%2e/secret.txt'), undefined);
});

test('files are served, unknown pages fall back to index.html, and /api passes through to the server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-dist-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<html>app</html>');
  writeFileSync(join(root, 'assets', 'a.css'), 'body{}');
  const api = createServer((request, response) => { response.setHeader('Set-Cookie', 'x=1'); response.end(`api ${request.method} ${request.url}`); });
  const ui = await serveUi(root, `http://127.0.0.1:${await listenLocal(api)}`);
  try {
    const css = await fetch(`${ui.url}/assets/a.css`);
    assert.equal(css.headers.get('content-type'), 'text/css');
    assert.equal(await (await fetch(`${ui.url}/some/page`)).text(), '<html>app</html>');
    const passed = await fetch(`${ui.url}/api/health?x=1`);
    assert.equal(await passed.text(), 'api GET /api/health?x=1');
    assert.equal(passed.headers.get('set-cookie'), 'x=1');
  } finally { await ui.close(); api.closeAllConnections(); api.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a server with no port given listens above every port a browser refuses, and one given a port keeps it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-dist-'));
  writeFileSync(join(root, 'index.html'), '<html>app</html>');
  const free = await serveUi(root, 'http://127.0.0.1:9');
  try {
    assert.ok(Number(new URL(free.url).port) >= LOWEST_PORT, `${free.url} is a port the browser may refuse`);
    const chosen = Number(new URL(free.url).port) + 1;
    const named = await serveUi(root, 'http://127.0.0.1:9', chosen);
    try { assert.equal(Number(new URL(named.url).port), chosen); } finally { await named.close(); }
  } finally { await free.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a server with no port given steps past a port that is in use, and does not reject or leave a server behind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-dist-'));
  writeFileSync(join(root, 'index.html'), '<html>app</html>');
  const taken = createServer();
  const takenPort = await listenLocal(taken);
  const picks = [takenPort, takenPort + 1];
  let ui: Awaited<ReturnType<typeof serveUi>> | undefined;
  try {
    ui = await serveUi(root, 'http://127.0.0.1:9', 0, () => picks.shift()!);
    assert.equal(Number(new URL(ui.url).port), takenPort + 1);
    assert.equal(await (await fetch(`${ui.url}/`)).text(), '<html>app</html>');
  } finally { await ui?.close(); taken.close(); rmSync(root, { recursive: true, force: true }); }
});

test('text is gzip-compressed for a client that accepts it, images and non-accepting clients get the bytes as they are, HEAD has no body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-dist-'));
  writeFileSync(join(root, 'index.html'), '<html>' + 'x'.repeat(2000) + '</html>');
  writeFileSync(join(root, 'logo.png'), 'not really a png');
  const ui = await serveUi(root, 'http://127.0.0.1:9');
  try {
    const raw = (path: string, encoding: string) => new Promise<{ encoding: string | undefined; bytes: number }>((resolve, reject) => {
      const request = httpRequest(`${ui.url}${path}`, { headers: { 'Accept-Encoding': encoding } }, (reply) => {
        let bytes = 0;
        reply.on('data', (chunk: Buffer) => { bytes += chunk.length; });
        reply.on('end', () => resolve({ encoding: reply.headers['content-encoding'] as string | undefined, bytes }));
      });
      request.on('error', reject);
      request.end();
    });
    const gzipped = await raw('/', 'gzip');
    assert.equal(gzipped.encoding, 'gzip');
    assert.ok(gzipped.bytes < 200, 'about 2000 repeated characters compress to far less');
    assert.equal((await raw('/logo.png', 'gzip')).encoding, undefined);
    assert.equal((await raw('/', 'identity')).encoding, undefined);
    const head = await fetch(`${ui.url}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  } finally { await ui.close(); rmSync(root, { recursive: true, force: true }); }
});
