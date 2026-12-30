// node --experimental-strip-types --no-warnings --test checks/live-site/tests/live-site.test.mts
// The live-site check (plan 6d.3): the guard, the sitemap, the certificate's days, the Night report line,
// and the whole script against a local server (Playwright from knottyyoga's ui; skipped without it).
// Nothing here touches the real site.
import '../../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CONFIG, productUi, certificateProblem, daysUntil, isBrowserRequestAllowed, isExpectedResponse, isOwnRequestAllowed, readConfig, runLiveSite, summarize, validateSitemap,
} from '../live-site.mts';
import type { LiveSiteConfig } from '../live-site.mts';
import { listenLocal } from '../../shared/listen.mts';

const config = (over: Partial<LiveSiteConfig> = {}): LiveSiteConfig => ({
  origin: 'https://example.test', pages: ['/', '/about'], sitemap: '/sitemap.xml', robots: '/robots.txt', certificateWarnDays: 21, timeoutMs: 5000, ...over,
});

const URLSET = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const sitemap = (...locs: string[]) => `<?xml version="1.0"?><urlset ${URLSET}>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`;

test("Playwright is borrowed from the product's site in the owner's repos folder", () => {
  // The first owner's (use-first-owner.mts), with / as an import takes it.
  assert.equal(productUi(), 'C:/Users/mason/source/repos/knottyyoga/ui');
});

test('the real config lists about twenty public pages, GET-able, none under /api/ or private', () => {
  const real = readConfig(DEFAULT_CONFIG);
  assert.ok(real.pages.length >= 15 && real.pages.length <= 20, String(real.pages.length));
  assert.ok(real.pages.every((p) => p.startsWith('/') && !p.startsWith('/api/') && !/^\/(my|admin|manage|staff|blog-admin)(\/|$)/.test(p) && !p.startsWith('/shop/cart') && !p.startsWith('/shop/checkout')));
  assert.equal(new Set(real.pages).size, real.pages.length);
  assert.match(real.origin, /^https:\/\/[^/]+$/);
  assert.ok(real.pages.length + 2 <= 20, 'the pages, the sitemap and robots.txt: about 20 requests');
});

test('the guard allows the script\'s own GETs of the listed pages and refuses everything else', () => {
  const c = config();
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/'), true);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/about'), true);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/sitemap.xml'), true);
  assert.equal(isOwnRequestAllowed(c, 'POST', 'https://example.test/about'), false);
  assert.equal(isOwnRequestAllowed(c, 'DELETE', 'https://example.test/about'), false);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/api/health'), false);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/my/account'), false);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://example.test/about?x=1'), false);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'https://other.test/about'), false);
  assert.equal(isOwnRequestAllowed(c, 'GET', 'not a url'), false);
  assert.equal(isBrowserRequestAllowed('get'), true);
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(isBrowserRequestAllowed(m), false);
});

test('a sitemap is valid when it is XML in the right namespace, absolute, on the site, without repeats, and lists every page', () => {
  const c = config();
  const good = validateSitemap(sitemap('https://example.test/', 'https://example.test/about'), c);
  assert.deepEqual([good.valid, good.entries, good.problems], [true, 2, []]);
  assert.equal(validateSitemap(sitemap('https://example.test/', 'https://example.test/about').replace('<url>', '<url><lastmod>2026-12-10</lastmod>'), c).valid, true);

  const problems = (xml: string, type?: string) => validateSitemap(xml, c, type).problems.join(' | ');
  assert.match(problems(sitemap('https://example.test/', 'https://example.test/about'), 'text/html'), /not XML/);
  assert.match(problems('<urlset><url><loc>https://example.test/</loc></url></urlset>'), /namespace/);
  assert.match(problems(`<urlset ${URLSET}></urlset>`), /no <loc>/);
  assert.match(problems(sitemap('/', 'https://example.test/about')), /aren't absolute/);
  assert.match(problems(sitemap('https://example.test/', 'https://example.test/', 'https://example.test/about')), /listed twice/);
  assert.match(problems(sitemap('https://www.other.test/', 'https://example.test/about')), /other\.test, not example\.test/);
  assert.match(problems(sitemap('https://example.test/')), /1 listed page not in the sitemap \(\/about\)/);
  assert.match(problems(sitemap('https://example.test/', 'https://example.test/about').replace('<url>', '<url><lastmod>yesterday</lastmod>')), /lastmod "yesterday"/);
});

test('a signed-out visitor\'s 401 from /api/me is expected; any other bad answer is not; login and register may be absent from the sitemap', () => {
  const c = config({ expectedResponses: ['GET /api/me 401', 'GET /api/public/* 404'], notInSitemap: ['/about'] });
  assert.equal(isExpectedResponse(c, 'GET', 'https://example.test/api/me', 401), true);
  assert.equal(isExpectedResponse(c, 'GET', 'https://example.test/api/me', 500), false);
  assert.equal(isExpectedResponse(c, 'GET', 'https://example.test/api/other', 401), false);
  assert.equal(isExpectedResponse(c, 'GET', 'https://example.test/api/public/x', 404), true);
  assert.equal(isExpectedResponse(config(), 'GET', 'https://example.test/api/me', 401), false);
  assert.equal(validateSitemap(sitemap('https://example.test/'), c).valid, true);
});

test('the certificate: days left, and a warning under 21', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  assert.equal(daysUntil('2027-02-19T12:00:00Z', now), 71);
  assert.equal(certificateProblem({ daysLeft: 71, validTo: '', trusted: true }, 21), null);
  assert.equal(certificateProblem({ daysLeft: 21, validTo: '', trusted: true }, 21), null);
  assert.match(certificateProblem({ daysLeft: 20, validTo: '', trusted: true }, 21)!, /expires in 20 days \(under 21\)/);
  assert.match(certificateProblem({ daysLeft: -2, validTo: '', trusted: true }, 21)!, /expired 2 days ago/);
  assert.match(certificateProblem({ daysLeft: 90, validTo: '', trusted: false, problem: 'CERT_HAS_EXPIRED' }, 21)!, /not trusted \(CERT_HAS_EXPIRED\)/);
  assert.equal(certificateProblem({ daysLeft: null, validTo: '', trusted: true, skipped: true }, 21), null);
});

test('the one line is the Night report\'s result: passed with the numbers, or failed with what failed', () => {
  const c = config();
  const base = {
    pages: [{ path: '/', status: 200, ms: 10 }, { path: '/about', status: 200, ms: 10 }],
    browserProblems: [], certificate: { daysLeft: 71, validTo: '', trusted: true }, sitemap: { valid: true, entries: 2, problems: [] }, robots: { status: 200 },
  };
  assert.deepEqual(summarize(c, base), { ok: true, line: 'passed: 2 pages, 0 console errors, 0 failed requests, certificate expires in 71 days, sitemap valid.' });

  const down = summarize(c, { ...base, pages: [{ path: '/', status: 200, ms: 1 }, { path: '/about', status: 503, ms: 1, problem: '503' }] });
  assert.equal(down.ok, false);
  assert.match(down.line, /^failed: 1 of 2 pages down \(\/about 503\), 0 console errors/);
  const consoleError = summarize(c, { ...base, browserProblems: [{ page: '/', kind: 'console-error', text: 'TypeError: x is undefined' }] });
  assert.match(consoleError.line, /^failed: 2 pages, 1 console error \(\/: TypeError: x is undefined\), 0 failed requests/);
  const expiring = summarize(c, { ...base, certificate: { daysLeft: 12, validTo: '', trusted: true } });
  assert.match(expiring.line, /^failed: .*certificate expires in 12 days \(under 21\)/);
  const badMap = summarize(c, { ...base, sitemap: { valid: false, entries: 0, problems: ['no <loc> entries'] } });
  assert.match(badMap.line, /sitemap invalid \(no <loc> entries\)\.$/);
  assert.match(summarize(c, { ...base, robots: { status: 404 } }).line, /robots\.txt answered 404/);
});

const playwrightFile = join(process.env.WALK_UI ?? productUi(), 'node_modules', 'playwright', 'index.mjs');

test('against a local site: pages up, a console error found, a down page found, a POST never leaves, only GETs reach the server', { skip: !existsSync(playwrightFile) && `no Playwright at ${playwrightFile}`, timeout: 120000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  const methods: string[] = [];
  const paths: string[] = [];
  let origin = '';
  const server = createServer((request, response) => {
    methods.push(request.method ?? '');
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    paths.push(path);
    const send = (status: number, type: string, body: string) => { response.writeHead(status, { 'content-type': type }); response.end(body); };
    if (path === '/') return send(200, 'text/html', '<!doctype html><title>Home</title><p>Home</p><script>fetch("/data", { method: "POST", body: "x" }).catch(function () {});</script>');
    if (path === '/about') return send(200, 'text/html', '<!doctype html><title>About</title><p>About</p><script>console.error("planted console error");</script>');
    if (path === '/blog') return send(503, 'text/html', '<!doctype html><title>Down</title>');
    if (path === '/sitemap.xml') return send(200, 'application/xml', sitemap(`${origin}/`, `${origin}/about`, `${origin}/blog`));
    if (path === '/robots.txt') return send(200, 'text/plain', `Sitemap: ${origin}/sitemap.xml\n`);
    send(404, 'text/plain', 'no');
  });
  origin = `http://127.0.0.1:${await listenLocal(server)}`;
  try {
    const clean = await runLiveSite(config({ origin, pages: ['/'] }), { chromium });
    assert.equal(clean.ok, true, clean.line);
    assert.equal(clean.line, 'passed: 1 pages, 0 console errors, 0 failed requests, certificate not checked (not https), sitemap valid.');

    const result = await runLiveSite(config({ origin, pages: ['/', '/about', '/blog'] }), { chromium });
    assert.equal(result.ok, false);
    assert.deepEqual(result.pages.map((p) => [p.path, p.status]), [['/', 200], ['/about', 200], ['/blog', 503]]);
    assert.ok(result.browserProblems.some((b) => b.kind === 'console-error' && b.page === '/about' && /planted console error/.test(b.text)));
    assert.match(result.line, /^failed: 1 of 3 pages down \(\/blog 503\), 1 console error \(\/about: .*planted console error\)/);
    assert.equal(result.sitemap.valid, true);
    assert.equal(result.robots.status, 200);
    assert.deepEqual(result.blockedRequests, [`POST ${origin}/data`]);
    assert.ok(methods.every((m) => m === 'GET'), `every request was a GET: ${methods.join(',')}`);
    assert.ok(!paths.includes('/data'), 'the POST never reached the server');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
