import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { badInput, chaosFor, crawl, isExpectedUnauthorized, describeReport, isBlank, isChaosNoise, isDeadEnd, lookOnceDrawn, sameSiteLinks, seededRandom } from '../crawl.mts';
import { listenLocal } from '../../shared/listen.mts';

const PLAYWRIGHT_FROM = 'C:\\Users\\mason\\wt\\ky\\b\\ui\\package.json';

test('bad input suits the field type and never sends a value for a button', () => {
  assert.equal(badInput('number', 2), '99999999999999999999');
  assert.match(badInput('email', 3), /@b\.com$/);
  assert.equal(badInput('checkbox', 1), '');
  assert.ok(badInput('text', 8).length > 0);
});

test('the same seed gives the same chaos, and only /api answers are touched', () => {
  const a = seededRandom(42), b = seededRandom(42);
  const first = Array.from({ length: 50 }, () => chaosFor('http://x/api/y', a));
  const second = Array.from({ length: 50 }, () => chaosFor('http://x/api/y', b));
  assert.deepEqual(first, second);
  assert.ok(first.includes('fail') || first.includes('slow'));
  assert.equal(chaosFor('http://x/main.js', seededRandom(1)), undefined);
  assert.equal(chaosFor('http://x/api/y', seededRandom(1), false), undefined);
});

test('a console error about a response the crawl broke is noise; any other is not', () => {
  const chaos = new Set(['http://x/api/classes']);
  assert.equal(isChaosNoise({ text: 'Failed to load resource: the server responded with a status of 503', url: '/' }, chaos), true);
  assert.equal(isChaosNoise({ text: "Cannot read properties of undefined (reading 'name')", url: '/' }, chaos), false);
});

test('blank and dead-end pages are told apart from a page with something to do', () => {
  assert.equal(isBlank('', 0), true);
  assert.equal(isBlank('', 3), false);
  assert.equal(isBlank('A page with enough words on it to read.', 0), false);
  assert.equal(isDeadEnd(0, 0), true);
  assert.equal(isDeadEnd(0, 1), false);
});

test('a page still being drawn is looked at again; one that stays blank is reported', async () => {
  const blank = { text: '', links: [], buttons: 0 };
  const drawn = { text: 'About the studio, its rooms and its people.', links: ['http://x.test/classes'], buttons: 1 };
  let waited = 0;
  const wait = async (ms: number) => { waited += ms; };
  assert.deepEqual(await lookOnceDrawn(async () => (waited < 1500 ? blank : drawn), 'http://x.test', wait), drawn);
  assert.equal(waited, 1500);
  waited = 0;
  assert.deepEqual(await lookOnceDrawn(async () => blank, 'http://x.test', wait), blank);
  assert.equal(waited, 10_000);
  waited = 0;
  await lookOnceDrawn(async () => drawn, 'http://x.test', wait);
  assert.equal(waited, 0);
});

test('links stay on the site and skip files and the server', () => {
  const links = sameSiteLinks(['/a?x=1', 'http://x.test/b', 'https://other.test/c', '/api/me', '/img.png', '/a?x=1', 'mailto:a@b.c'], 'http://x.test');
  assert.deepEqual(links.sort(), ['/a?x=1', '/b']);
});

// The planted site: a front page that links to a good page, a blank page, a page with a console
// error, an uncaught exception, a dead end and a page whose data call answers 500.
const PAGES: Record<string, string> = {
  '/': '<h1>Home of the planted site</h1><a href="/good">good</a><a href="/blank">blank</a><a href="/console">console</a><a href="/throws">throws</a><a href="/dead">dead</a><a href="/boom">boom</a>',
  '/good': '<h1>A good page with plenty of text</h1><a href="/">home</a><button>Press me</button><input type="text"><button>Sign out</button>',
  '/blank': '',
  '/console': '<h1>This page logs an error</h1><a href="/">home</a><script>console.error("planted console error")</script>',
  '/throws': '<h1>This page throws on load</h1><a href="/">home</a><script>setTimeout(() => { throw new Error("planted uncaught") }, 10)</script>',
  '/dead': '<h1>Nothing to click on this page at all, sorry.</h1>',
  '/boom': '<h1>This page asks for data and fails</h1><a href="/">home</a><script>fetch("/api/data")</script>',
};

test('a crawl finds each planted fault once, and nothing on the good page', async (t) => {
  if (!existsSync(PLAYWRIGHT_FROM)) { t.skip('slot b has no ui folder'); return; }
  const playwright = createRequire(PLAYWRIGHT_FROM)('playwright');
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    if (path === '/api/data') { response.statusCode = 500; response.end('{}'); return; }
    if (path in PAGES) { response.setHeader('Content-Type', 'text/html'); response.end(PAGES[path]); return; }
    response.statusCode = 404; response.end('');
  });
  const url = `http://127.0.0.1:${await listenLocal(server)}`;
  try {
    const report = await crawl(playwright, { persona: 'signed out', baseUrl: url, seed: 1, maxPages: 20, maxClicksPerPage: 5, budgetMs: 60000, chaos: false, start: ['/'] });
    const kinds = (kind: string) => report.findings.filter((finding) => finding.kind === kind);
    assert.equal(report.pages.length, 7);
    assert.equal(kinds('blank page').map((f) => f.page).join(), '/blank');
    assert.equal(kinds('dead end').map((f) => f.page).join(), '/dead');
    assert.equal(kinds('console error').filter((f) => f.detail === 'planted console error').length, 1);
    assert.equal(kinds('uncaught exception').filter((f) => f.page === '/throws').length, 1);
    assert.ok(kinds('server error').some((f) => f.page === '/boom' && /GET \/api\/data answered 500/.test(f.detail)));
    assert.equal(report.findings.filter((f) => f.page === '/good').length, 0);
    assert.match(describeReport([report]), /^7 pages crawled as signed out, /);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the signed-out 401 from who-am-I is expected; a 401 from anywhere else is not', () => {
  const text = 'Failed to load resource: the server responded with a status of 401 (Unauthorized)';
  assert.equal(isExpectedUnauthorized(text, '/api/me'), true);
  assert.equal(isExpectedUnauthorized(text, '/api/remember'), true);
  assert.equal(isExpectedUnauthorized(text, '/api/purchases'), false);
  assert.equal(isExpectedUnauthorized('Failed to load resource: 404', '/api/me'), false);
});
