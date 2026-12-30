// node --experimental-strip-types --test packet/tests/checks.test.mts
// The walkthrough kit's checks (plan 6b.4), the parts that need no browser: sizes, the
// expected-findings rule, the step line, the error watch, email checks, spelling's string
// extraction, baselines and the seen-before record, LayoutLens's command line, and the
// repo's own layout checks loaded from knottyyoga's ui.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { AUDIT_SIZES, buildSizes, captureMatrix } from '../checks/sizes.mts';
import { applyExpected, unexpectedFindings } from '../checks/findings.mts';
import type { Finding } from '../checks/findings.mts';
import { againOnNetworkChange, PageWatch } from '../checks/watch.mts';
import { distinctFindings, stepLine } from '../checks/summary.mts';
import type { CaptureResult, StepChecks } from '../checks/summary.mts';
import {
  checkLink, extractLinks, findPlaceholders, judgeEmail, checkNewEmails,
} from '../checks/email.mts';
import { extractStrings, isStringFile, readWordList } from '../checks/spelling.mts';
import {
  appendSeen, baselinePath, compareImages, compareWithBaseline, decodePng, formatSeenLine, hashFile, listBaselines, parseSeen,
  promoteBaselines, seenDecision, sha256Hex, readSeen,
} from '../checks/baselines.mts';
import type { SeenRecord } from '../checks/baselines.mts';
import { layoutlensArgs, layoutlensFindings, parseLayoutlensOutput, scanAgainOnBadPort } from '../checks/layoutlens.mts';
import { judgeSamples } from '../checks/slow-phone.mts';
import { desktopOnlyFinding, desktopOnlyLabels } from '../checks/page-checks.mts';
import { frameTimes, markedCopy, sheetCells, wholePage } from '../checks/review.mts';
import { layoutChecksExpression, loadLayoutChecksSource, loadSizes } from '../checks/repo-modules.mts';
import { axeFindings, axeSeverity, frameFromAnotherSite } from '../checks/axe.mts';
import { run as runCli } from '../checks/cli.mts';
import { uiFolderFromPlaywright } from '../checks/env.mts';

const UI = 'C:/Users/mason/source/repos/knottyyoga/ui';
const scratch = () => mkdtempSync(join(tmpdir(), 'checks-'));

// ---------------------------------------------------------------- PNGs for the tests

function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      raw.set([r, g, b, 255], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), body])));
    return Buffer.concat([length, Buffer.from(type), body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const white = (): [number, number, number] => [255, 255, 255];

// ---------------------------------------------------------------- sizes

test('every step is captured 15 ways: the audit\'s seven, three more, and the iPhone and iPad sizes in WebKit too', () => {
  const sizes = buildSizes();
  assert.deepEqual(sizes.map((s) => s.name), ['phone-small', 'phone-se', 'phone', 'phone-large', 'tablet', 'tablet-landscape', 'desktop', 'phone-320', 'phone-landscape', 'wide']);
  const matrix = captureMatrix(sizes);
  assert.equal(matrix.length, 15);
  assert.equal(matrix.filter((c) => c.engine === 'webkit').length, 5);
  assert.deepEqual(matrix.filter((c) => c.engine === 'webkit').map((c) => c.size.name), ['phone-se', 'phone', 'phone-large', 'tablet', 'tablet-landscape']);
  assert.equal(new Set(matrix.map((c) => c.id)).size, 15);
  assert.ok(sizes.some((s) => s.width === 320) && sizes.some((s) => s.width === 844 && s.height === 390) && sizes.some((s) => s.width === 2560));
  assert.equal(AUDIT_SIZES.length, 7);
});

test('loads the sizes from the repo under test when it has viewports.ts, and falls back to its own copy', async () => {
  if (existsSync(join(UI, 'e2e/mobile-audit/viewports.ts'))) {
    const fromRepo = await loadSizes(UI);
    assert.equal(captureMatrix(fromRepo).length, 15);
    assert.equal(fromRepo.find((s) => s.name === 'phone')?.userAgent?.includes('iPhone'), true);
  }
  assert.equal(captureMatrix(await loadSizes('C:/no/such/ui')).length, 15);
});

// ---------------------------------------------------------------- findings

test('a step lists what it expects: matching findings are marked, the rest count, and an expectation nothing matched is reported', () => {
  const findings: Finding[] = [
    { source: 'errors', kind: 'server-error', severity: 'error', detail: 'POST http://x/api/pay 500' },
    { source: 'errors', kind: 'console-error', severity: 'error', detail: 'Boom at line 3' },
    { source: 'axe', kind: 'color-contrast', severity: 'error', selector: '.promo', detail: 'low contrast' },
    { source: 'speed', kind: 'slow-request', severity: 'info', detail: 'GET http://x/api/y 1400 ms' },
  ];
  const r = applyExpected(findings, { requests: ['/api/pay 500'], console: [/never happens/], axe: ['color-contrast .promo'] });
  assert.deepEqual(r.findings.map((f) => !!f.expected), [true, false, true, false]);
  assert.deepEqual(r.unused, ['console: /never happens/']);
  assert.deepEqual(unexpectedFindings(r.findings).map((f) => f.kind), ['console-error']);
});

// ---------------------------------------------------------------- the error watch

function fakePage() {
  const page: any = new EventEmitter();
  return page;
}
const message = (type: string, text: string, url?: string) => ({ type: () => type, text: () => text, location: () => ({ url }) });
const request = (method: string, url: string, failure?: string) => ({ method: () => method, url: () => url, failure: () => (failure ? { errorText: failure } : null) });

test('watches console errors, uncaught exceptions, failed requests, server errors and slow requests', () => {
  const page = fakePage();
  let now = 0;
  const watch = new PageWatch(page, { clock: () => now, currentStep: () => 'A1' });
  page.emit('console', message('log', 'fine'));
  page.emit('console', message('error', 'planted'));
  page.emit('console', message('error', 'Failed to load resource: the server responded with a status of 500 ()', 'http://x/api/boom'));
  page.emit('pageerror', new Error('Uncaught TypeError'));
  const boom = request('GET', 'http://x/api/boom');
  page.emit('request', boom);
  page.emit('response', { status: () => 500, url: () => 'http://x/api/boom', request: () => boom });
  page.emit('requestfinished', boom);
  const gone = request('GET', 'http://x/api/gone');
  page.emit('request', gone);
  page.emit('response', { status: () => 404, url: () => 'http://x/api/gone', request: () => gone });
  page.emit('requestfinished', gone);
  const dead = request('POST', 'http://x/api/dead', 'net::ERR_CONNECTION_REFUSED');
  page.emit('request', dead);
  page.emit('requestfailed', dead);
  const aborted = request('GET', 'http://x/api/aborted', 'net::ERR_ABORTED');
  page.emit('request', aborted);
  page.emit('requestfailed', aborted);
  const slow = request('GET', 'http://x/api/slow');
  page.emit('request', slow);
  assert.equal(watch.pending, 1);
  now = 1400;
  page.emit('requestfinished', slow);
  const quick = request('GET', 'http://x/api/quick');
  page.emit('request', quick);
  now = 1500;
  page.emit('requestfinished', quick);
  assert.equal(watch.pending, 0);

  const got = watch.findings().map((f) => `${f.kind}:${f.severity}`);
  assert.deepEqual(got.sort(), [
    'client-error:warning', 'console-error:error', 'request-failed:error', 'server-error:error', 'slow-request:info', 'uncaught-exception:error',
  ]);
  assert.ok(watch.findings().every((f) => f.step === 'A1'));
  assert.match(watch.findings().find((f) => f.kind === 'slow-request')!.detail, /GET http:\/\/x\/api\/slow 1400 ms/);
});

test("a request lost to a change of the machine's network is counted and says so, and a load done again is forgotten", () => {
  const page = fakePage();
  const watch = new PageWatch(page, { currentStep: () => 'A1' });
  page.emit('console', message('error', 'before'));
  const at = watch.checkpoint();
  assert.equal(watch.networkChanges, 0);
  const lost = request('GET', 'http://x/main.js', 'net::ERR_NETWORK_CHANGED');
  page.emit('request', lost);
  page.emit('requestfailed', lost);
  page.emit('console', message('error', 'app is not defined'));
  const refused = request('GET', 'http://x/api/dead', 'net::ERR_CONNECTION_REFUSED');
  page.emit('requestfailed', refused);
  assert.equal(watch.networkChanges, 1);
  assert.deepEqual(watch.findings().map((f) => f.detail), [
    'before',
    "GET http://x/main.js net::ERR_NETWORK_CHANGED (the machine's network changed under the browser: not the page's doing)",
    'app is not defined',
    'GET http://x/api/dead net::ERR_CONNECTION_REFUSED',
  ]);
  assert.ok(watch.findings().every((f) => f.severity === 'error'));
  watch.rewind(at);
  assert.equal(watch.networkChanges, 0);
  assert.deepEqual(watch.findings().map((f) => f.detail), ['before']);
  // And it goes on watching.
  page.emit('requestfailed', lost);
  assert.equal(watch.networkChanges, 1);
  assert.equal(watch.findings().length, 2);
});

test("what loads a page is done again when the machine's network changed under it, three times at most, and for nothing else", async () => {
  const lost = () => request('GET', 'http://x/main.js', 'net::ERR_NETWORK_CHANGED');
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  // A page that lost a request on the first two loads, and a good third.
  let tries = 0;
  const value = await againOnNetworkChange(async (watching) => {
    const page = fakePage();
    const watch = watching(page);
    if (++tries <= 2) page.emit('requestfailed', lost());
    return `try ${tries}, ${watch.findings().length} findings`;
  }, { wait });
  assert.equal(value, 'try 3, 0 findings');
  assert.deepEqual(waits, [1000, 2000]);

  // The load itself failing with it (page.goto throws) counts the same.
  tries = 0;
  assert.equal(await againOnNetworkChange(async () => { if (++tries === 1) throw new Error('page.goto: net::ERR_NETWORK_CHANGED at http://x/'); return tries; }, { wait }), 2);

  // A network that keeps changing: the third try's result stands, with what it saw; or its error.
  tries = 0;
  const findings = await againOnNetworkChange(async (watching) => {
    const page = fakePage();
    const watch = watching(page);
    tries++;
    page.emit('requestfailed', lost());
    return watch.findings();
  }, { wait });
  assert.equal(tries, 3);
  assert.match(findings[0].detail, /ERR_NETWORK_CHANGED \(the machine's network changed/);
  tries = 0;
  await assert.rejects(againOnNetworkChange(async () => { tries++; throw new Error('net::ERR_NETWORK_CHANGED'); }, { wait }), /ERR_NETWORK_CHANGED/);
  assert.equal(tries, 3);

  // Anything else is nobody's to do again: another error, another failed request, a page that timed out after losing nothing.
  tries = 0;
  await assert.rejects(againOnNetworkChange(async () => { tries++; throw new Error('Timeout 30000ms exceeded'); }, { wait }), /Timeout/);
  assert.equal(tries, 1);
  tries = 0;
  await againOnNetworkChange(async (watching) => { const page = fakePage(); watching(page); tries++; page.emit('requestfailed', request('GET', 'http://x/a', 'net::ERR_CONNECTION_REFUSED')); }, { wait });
  assert.equal(tries, 1);
  // A page that timed out because the change left it blank is done again.
  tries = 0;
  assert.equal(await againOnNetworkChange(async (watching) => {
    const page = fakePage();
    watching(page);
    if (++tries === 1) { page.emit('requestfailed', lost()); throw new Error('Timeout 30000ms exceeded'); }
    return 'shown';
  }, { wait }), 'shown');
});

test("a card frame from another site refusing the screenshot's own stylesheet is info; the page's own refusal still counts", async () => {
  const page: any = fakePage();
  page.url = () => 'http://localhost:4200/shop/checkout/2';
  let now = 0;
  const watch = new PageWatch(page, { clock: () => now });
  const refusal = "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' appears in neither the style-src directive nor the default-src directive.";
  const square = 'https://sandbox.web.squarecdn.com/1.0/main-iframe.html';
  // Outside a screenshot: counts.
  page.emit('console', message('error', refusal, square));
  await watch.whileShooting(async () => {
    page.emit('console', message('error', refusal, square));                       // Playwright's stylesheet: info
    page.emit('console', message('error', refusal, 'http://localhost:4200/main.js')); // the page's own site: counts
    page.emit('console', message('error', 'Boom', square));                           // anything else: counts
  });
  now = 500;
  page.emit('console', message('error', refusal, square));                         // just after: info
  now = 5000;
  page.emit('console', message('error', refusal, square));                         // long after: counts
  const got = watch.findings().map((f) => f.severity);
  assert.deepEqual(got, ['error', 'info', 'error', 'error', 'info', 'error']);
});

// ---------------------------------------------------------------- the step's line

function capture(over: Partial<CaptureResult> = {}): CaptureResult {
  return { id: 'phone-chromium', stepKey: 'A1', size: 'phone', engine: 'chromium', file: 'captures/A1/phone-chromium.png', hash: 'ab', baseline: 'same', seen: { send: true, reason: 'new', earlierFindings: [] }, findings: [], ...over };
}

test('a step\'s line counts captures, changes, what was seen before, findings by source, expected ones, slow requests and emails', () => {
  const dup: Finding = { source: 'layout', kind: 'overlap', severity: 'error', selector: 'div > button', detail: 'covers text' };
  const checks: StepChecks = {
    captures: [
      capture({ findings: [dup, { source: 'errors', kind: 'server-error', severity: 'error', detail: 'GET http://x/api/boom 500', expected: true }] }),
      capture({ id: 'desktop-chromium', baseline: 'changed', seen: { send: false, reason: 'seen', earlierFindings: [] }, findings: [dup, { source: 'speed', kind: 'slow-request', severity: 'info', detail: 'GET http://127.0.0.1:99/api/slow 1503 ms' }] }),
      capture({ id: 'x', baseline: 'new', findings: [{ source: 'axe', kind: 'button-name', severity: 'error', selector: '#a', detail: 'unlabelled' }] }),
    ],
    emails: [{ id: '1', subject: 'Hi', placeholders: ['{a}'], links: [{ url: 'http://x/dead', ok: false, status: 404 }], findings: [{ source: 'email', kind: 'placeholder-left', severity: 'error', detail: '' }] }],
    slowPhone: [], live: [], unused: [],
  };
  assert.equal(stepLine(checks),
    'Checks: 3 captures, 1 changed, 1 seen before. Findings: layout 1 (overlap); axe 1 (button-name). Expected: 1. Slow requests: GET /api/slow 1503 ms. Emails: 1 (1 placeholder, 1 dead link).');
  assert.equal(distinctFindings(checks).length, 5);
  assert.equal(stepLine({ captures: [capture()], emails: [], slowPhone: [], live: [], unused: [] }), 'Checks: 1 capture. Findings: none.');
});

// ---------------------------------------------------------------- email

test('finds the {placeholder} slots left in an email, but not CSS braces', () => {
  assert.deepEqual(findPlaceholders('<p>Hello {first_name}, order {order_id}</p>'), ['{first_name}', '{order_id}']);
  assert.deepEqual(findPlaceholders('<style>p { color: red; } a{b}</style><p>Hi Kit</p>'), []);
  assert.deepEqual(findPlaceholders('Total {amount} and {amount}'), ['{amount}']);
  assert.deepEqual(findPlaceholders('{ "json": 1 } {1} {}'), []);
});

test('a link nobody answers is dead after the time given, with the reason, and its timer is gone once it has a result', async () => {
  let signal: AbortSignal | undefined;
  const silent = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    signal = init.signal as AbortSignal;
    signal.addEventListener('abort', () => reject(signal!.reason));
  })) as any;
  const result = await checkLink('https://x.test/silent', silent, 50);
  assert.deepEqual(result, { url: 'https://x.test/silent', ok: false, status: null, error: 'no answer within 50 ms' });
  // A fast answer clears the timer: a process whose last wait was a link has nothing left holding it open for 10 seconds.
  const fast = (async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) })) as any;
  const started = Date.now();
  assert.equal((await checkLink('https://x.test/ok', fast, 60_000)).ok, true);
  assert.ok(Date.now() - started < 1000);
});

test('reads the links out of an email and judges each: a dead one and a placeholder are findings', async () => {
  const html = '<a href="https://x.test/ok?a=1&amp;b=2">One</a> <a href="mailto:a@b.c">Mail</a> <a href="https://x.test/dead">Two</a>';
  assert.deepEqual(extractLinks(html, 'Or paste https://x.test/text.'), ['https://x.test/ok?a=1&b=2', 'https://x.test/dead', 'https://x.test/text']);
  const fetchImpl = (async (url: string) => ({ status: url.endsWith('/dead') ? 404 : 200, arrayBuffer: async () => new ArrayBuffer(0) })) as any;
  assert.deepEqual(await checkLink('https://x.test/dead', fetchImpl), { url: 'https://x.test/dead', ok: false, status: 404 });
  assert.equal((await checkLink('https://x.test/ok', fetchImpl)).ok, true);
  const down = (async () => { throw new Error('connect ECONNREFUSED'); }) as any;
  assert.equal((await checkLink('https://x.test/a', down)).status, null);
  const links = [await checkLink('https://x.test/ok', fetchImpl), await checkLink('https://x.test/dead', fetchImpl)];
  const result = judgeEmail({ ID: '1', Subject: 'Booked', HTML: '<p>Hi {first_name}</p>', Text: '' }, links);
  assert.deepEqual(result.findings.map((f) => f.kind), ['placeholder-left', 'dead-link']);
  assert.equal(judgeEmail({ ID: '2', Subject: 'Fine', HTML: '<p>Hi Kit</p>', Text: '' }, [links[0]]).findings.length, 0);
});

test('reads only the emails that arrived since the last look', async () => {
  const messages = [{ ID: 'a', Subject: 'One' }];
  const fetchImpl = (async (url: string) => {
    if (url.endsWith('/api/v1/messages?limit=200')) return { ok: true, json: async () => ({ messages }) };
    const id = url.split('/').pop()!;
    return { ok: true, status: 200, json: async () => ({ ID: id, Subject: id, HTML: `<p>Hello {name}</p>`, Text: '' }), arrayBuffer: async () => new ArrayBuffer(0) };
  }) as any;
  const seen = new Set<string>();
  const shots: string[] = [];
  const options = { folder: scratch(), fetchImpl, screenshotPage: async (url: string) => { shots.push(url); } };
  const first = await checkNewEmails({ web: 'http://m' }, seen, options);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].placeholders, ['{name}']);
  assert.deepEqual(shots, ['http://m/view/a.html']);
  assert.equal((await checkNewEmails({ web: 'http://m' }, seen, options)).length, 0);
  messages.push({ ID: 'b', Subject: 'Two' });
  assert.deepEqual((await checkNewEmails({ web: 'http://m' }, seen, options)).map((e) => e.id), ['b']);
});

// ---------------------------------------------------------------- spelling

test('pulls out the words a visitor reads: text and label attributes of templates, and the literals of email templates', () => {
  const html = '<div class="px-4 text-gray-500" (click)="go()"><h1>Book a clas</h1><button aria-label="Close dialog" [disabled]="x">{{ name }} Pay now</button><input placeholder="Your emial"></div><!-- a comment -->';
  const strings = extractStrings('ui/src/app/a.component.html', html);
  assert.ok(strings.includes('Book a clas') && strings.includes('Close dialog') && strings.includes('Your emial') && strings.includes('Pay now'));
  assert.ok(!strings.some((s) => /px-4|click|disabled|comment/.test(s)));
  const cpp = 'int x = 1; constexpr auto k = R"HTML(<html><body><p>Hello {first_name}, thnks!</p></body></html>)HTML"; auto id = "not_a_template";';
  assert.deepEqual(extractStrings('server/src/business_logic/auth/person_verify_mail.cpp', cpp), ['Hello , thnks!']);
});

test('checks only the changed files that carry strings', () => {
  assert.equal(isStringFile('ui/src/app/pages/x/x.component.html'), true);
  assert.equal(isStringFile('server/knottyyoga_server/src/business_logic/auth/person_verify_mail.cpp'), true);
  assert.equal(isStringFile('server/knottyyoga_server/src/business_logic/auth/person_verify_mail_test.cpp'), false);
  assert.equal(isStringFile('ui/src/app/x.ts'), false);
  const folder = scratch();
  const list = join(folder, 'words.txt');
  writeFileSync(list, '# studio names\nKnotty\n\nAcro\n');
  assert.deepEqual(readWordList(list), ['Knotty', 'Acro']);
  assert.deepEqual(readWordList(join(folder, 'none.txt')), []);
});

// ---------------------------------------------------------------- baselines

test('compares images with a small tolerance for anti-aliasing: a few faint pixels are the same, a changed block is not, another size always differs', () => {
  const base = png(100, 100, white);
  const faint = png(100, 100, (x, y) => (x === 5 && y === 5 ? [200, 200, 200] : white()));
  const block = png(100, 100, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? [0, 0, 0] : white()));
  const slight = png(100, 100, (x, y) => (x < 50 ? [250, 250, 250] : white()));
  assert.equal(compareImages(base, base).changed, false);
  assert.equal(compareImages(base, faint).changed, false);
  assert.equal(compareImages(base, slight).changed, false);
  const changed = compareImages(base, block);
  assert.equal(changed.changed, true);
  assert.equal(changed.differing, 400);
  assert.equal(compareImages(base, png(100, 101, white)).reason, 'size');
  assert.equal(decodePng(block).pixels[(15 * 100 + 15) * 4], 0);
});

test('hashes are exact, and the seen-before record skips only what a model passed with no open finding', () => {
  const folder = scratch();
  const a = join(folder, 'a.png');
  const b = join(folder, 'b.png');
  writeFileSync(a, png(10, 10, white));
  writeFileSync(b, png(10, 10, (x, y) => (x === 0 && y === 0 ? [254, 255, 255] : white())));
  assert.notEqual(hashFile(a), hashFile(b));   // one pixel different is a different capture
  assert.equal(hashFile(a), sha256Hex(readFileSync(a)));

  const passed: SeenRecord = { hash: hashFile(a), model: 'haiku-5.5', date: '2026-12-10', status: 'passed', findings: '' };
  const noted: SeenRecord = { hash: 'c'.repeat(64), model: 'sonnet-5.5', date: '2026-12-10', status: 'noted', findings: 'cut-off label | fixed later' };
  const open: SeenRecord = { hash: 'd'.repeat(64), model: 'haiku-5.5', date: '2026-12-10', status: 'open', findings: 'button overlaps price' };
  const file = join(folder, 'Baselines', 'seen.md');
  appendSeen(file, [passed, noted, open]);
  const records = readSeen(file);
  assert.equal(records.length, 3);
  assert.equal(parseSeen(formatSeenLine(noted))[0].findings, 'cut-off label / fixed later');
  assert.match(readFileSync(file, 'utf8'), /^sha256:[0-9a-f]{64} \| haiku-5\.5 \| 2026-12-10 \| passed \| -$/m);

  assert.deepEqual(seenDecision(hashFile(a), records), { send: false, reason: 'seen', earlierFindings: [] });          // identical: skipped
  assert.deepEqual(seenDecision(hashFile(b), records), { send: true, reason: 'new', earlierFindings: [] });           // one pixel different: sent
  assert.deepEqual(seenDecision('d'.repeat(64), records), { send: true, reason: 'open-finding', earlierFindings: ['button overlaps price'] });  // an open finding: sent
  const skipped = seenDecision('c'.repeat(64), records);
  assert.equal(skipped.send, false);
  assert.deepEqual(skipped.earlierFindings, ['cut-off label / fixed later']);   // and it gets its earlier findings
});

test('a capture is new, the same, or changed against its baseline, and a merge replaces the baselines for the steps it ran', () => {
  const folder = scratch();
  const run = join(folder, 'run-1');
  mkdirSync(join(run, 'captures', 'A1'), { recursive: true });
  mkdirSync(join(run, 'captures', 'A2'), { recursive: true });
  writeFileSync(join(run, 'captures', 'A1', 'phone-chromium.png'), png(20, 20, white));
  writeFileSync(join(run, 'captures', 'A2', 'phone-chromium.png'), png(20, 20, white));
  const cap = (stepKey: string) => ({ id: 'phone-chromium', stepKey, file: `captures/${stepKey}/phone-chromium.png` });
  writeFileSync(join(run, 'walkthrough.json'), JSON.stringify({ steps: [{ id: 'A1', checks: { captures: [cap('A1')] } }, { id: 'A2', checks: { captures: [cap('A2')] } }] }));
  const target = { root: join(folder, 'Baselines'), repo: 'knottyyoga', walkthrough: 'tour' };

  const file = join(run, 'captures', 'A1', 'phone-chromium.png');
  assert.equal(compareWithBaseline(target, 'A1', 'phone-chromium', file), 'new');
  const first = promoteBaselines(run, target, ['A1']);
  assert.deepEqual(first, { copied: 1, steps: ['A1'] });
  assert.equal(compareWithBaseline(target, 'A1', 'phone-chromium', file), 'same');
  assert.equal(existsSync(baselinePath(target.root, 'knottyyoga', 'tour', 'A2', 'phone-chromium')), false);   // A2 wasn't promoted

  const moved = join(folder, 'moved.png');
  writeFileSync(moved, png(20, 20, (x, y) => (x < 10 && y < 10 ? [0, 0, 0] : white())));
  assert.equal(compareWithBaseline(target, 'A1', 'phone-chromium', moved), 'changed');
  // On merge the item's changed capture replaces the baseline, and the next run sees it as the same.
  writeFileSync(file, readFileSync(moved));
  assert.equal(promoteBaselines(run, target).copied, 2);
  assert.equal(compareWithBaseline(target, 'A1', 'phone-chromium', moved), 'same');
  assert.deepEqual(listBaselines(target.root, 'knottyyoga', 'tour'), [join('A1', 'phone-chromium.png'), join('A2', 'phone-chromium.png')]);
});

test('the merge stage\'s commands: promote the baselines, list what to send, record what a model passed', () => {
  const folder = scratch();
  const run = join(folder, 'run-1');
  mkdirSync(join(run, 'captures', 'A1'), { recursive: true });
  const image = png(8, 8, white);
  writeFileSync(join(run, 'captures', 'A1', 'phone-chromium.png'), image);
  const hash = sha256Hex(image);
  const c = { id: 'phone-chromium', stepKey: 'A1', file: 'captures/A1/phone-chromium.png', hash, baseline: 'changed' };
  writeFileSync(join(run, 'walkthrough.json'), JSON.stringify({ steps: [{ id: 'A1', checks: { captures: [c] } }] }));
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const baselines = join(folder, 'Baselines');

  assert.equal(runCli(['to-send', run, '--baselines', baselines], say), 0);
  assert.equal(JSON.parse(lines[0]).send, true);
  assert.equal(JSON.parse(lines[0]).changed, true);
  assert.equal(runCli(['record-seen', hash, '--model', 'haiku-5.5', '--status', 'passed', '--baselines', baselines], say), 0);
  lines.length = 0;
  runCli(['to-send', run, '--baselines', baselines], say);
  assert.equal(JSON.parse(lines[0]).send, false);
  assert.match(lines[1], /^# 0 to send, 1 seen before$/);
  assert.equal(runCli(['promote-baselines', run, '--repo', 'knottyyoga', '--walkthrough', 'tour', '--baselines', baselines], say), 0);
  assert.equal(existsSync(join(baselines, 'knottyyoga', 'tour', 'A1', 'phone-chromium.png')), true);
  assert.equal(runCli(['promote-baselines', run], say), 2);
  assert.equal(runCli(['record-seen', hash, '--model', 'x', '--status', 'maybe'], say), 2);
});

// ---------------------------------------------------------------- LayoutLens, the slow phone, the review, the repo's checks

test('LayoutLens is only ever asked for its deterministic scan: no model mode, JSON out', () => {
  const args = layoutlensArgs('page.html', 'mobile');
  assert.deepEqual(args, ['page.html', '--layout', 'deterministic', '--viewport', 'mobile', '--output', 'json', '--fail-on', 'nothing']);
  assert.ok(!args.some((a) => /hybrid|llm|--a11y|--api-key|--query/.test(a)));
  const stdout = '2026-12-10 - INFO - Initialized\n{\n  "metadata": {"layout": {"findings": [{"defect_class": "overlap", "selector": "body > button", "description": "overlaps p"}]}}\n}\n';
  const findings = layoutlensFindings(parseLayoutlensOutput(stdout), 'mobile');
  assert.deepEqual(findings.map((f) => [f.source, f.kind, f.selector]), [['layoutlens', 'overlap', 'body > button']]);
  assert.match(findings[0].detail, /^LayoutLens \(mobile\): overlaps p$/);
  assert.throws(() => parseLayoutlensOutput('nothing'), /no JSON/);
});

test('the slow phone: a spinner still up late is stuck, an action pressable while data loads is early, and the settle time is told', () => {
  const stuck = judgeSamples([{ t: 250, spinners: 1, actionEnabled: true, pending: 2 }, { t: 14000, spinners: 1, actionEnabled: true, pending: 1 }], null);
  assert.deepEqual(stuck.map((f) => f.kind), ['spinner-never-ends', 'action-enabled-while-loading', 'never-settled']);
  const fine = judgeSamples([{ t: 250, spinners: 1, actionEnabled: false, pending: 2 }, { t: 3000, spinners: 0, actionEnabled: true, pending: 0 }], 3000);
  assert.deepEqual(fine.map((f) => f.kind), ['settled-after']);
  assert.match(fine[0].detail, /3\.0 s/);
});

test('phone captures are compared with the desktop: what only the desktop shows is listed, as information', () => {
  const missing = desktopOnlyLabels(['Classes', 'Book now', 'Sign in'], ['book now', 'Menu']);
  assert.deepEqual(missing, ['Classes', 'Sign in']);
  assert.equal(desktopOnlyFinding(missing)?.severity, 'info');
  assert.equal(desktopOnlyFinding([]), null);
});

test('frames are taken just after each click, once for clicks within half a second, a step at a time', () => {
  const frames = frameTimes([
    { window: 'you', step: 'A1', seconds: 2 }, { window: 'you', step: 'A1', seconds: 2.2 }, { window: 'you', step: 'A1', seconds: 5 }, { window: 'you', step: 'A2', seconds: 8 },
  ]);
  assert.deepEqual(frames.map((f) => [f.step, f.seconds]), [['A1', 2.3], ['A1', 3], ['A1', 5.3], ['A1', 6], ['A2', 8.3], ['A2', 9]]);
  const cells = sheetCells([{ label: 'p', file: 'p.png', size: AUDIT_SIZES[2] }, { label: 'd', file: 'd.png', size: AUDIT_AT('desktop') }]);
  assert.deepEqual(cells.map((c) => [c.row, c.height]), [['phones', 520], ['wider', 340]]);
});
function AUDIT_AT(name: string) { return AUDIT_SIZES.find((s) => s.name === name)!; }

test('axe\'s violations become findings, serious ones as errors', () => {
  assert.equal(axeSeverity('critical'), 'error');
  assert.equal(axeSeverity('moderate'), 'warning');
  const findings = axeFindings([{ id: 'button-name', impact: 'critical', help: 'Buttons must have discernible text', nodes: [{ target: ['#a'] }, { target: ['main', 'button'] }] }]);
  assert.deepEqual(findings.map((f) => [f.source, f.kind, f.selector, f.severity]), [['axe', 'button-name', '#a', 'error'], ['axe', 'button-name', 'main button', 'error']]);
});

test('an axe finding inside another site\'s frame is information that names the site, and never pushes the site\'s own off the list', () => {
  const inPlayer = Array.from({ length: 7 }, (_, i) => ({ target: ['#player', `#b${i}`] }));
  const findings = axeFindings(
    [{ id: 'button-name', impact: 'critical', help: 'Buttons must have discernible text', nodes: [...inPlayer, { target: ['#save'] }] }],
    (target) => (target[0] === '#player' ? 'https://www.youtube.com' : null));
  assert.equal(findings.length, 6);
  assert.deepEqual(findings.slice(0, 5).map((f) => f.severity), Array(5).fill('info'));
  assert.equal(findings[0].detail, 'Buttons must have discernible text (critical), inside a frame from another site (https://www.youtube.com)');
  assert.deepEqual(unexpectedFindings(findings).map((f) => [f.selector, f.severity, f.detail]), [['#save', 'error', 'Buttons must have discernible text (critical)']]);
});

test('a frame is from another site by its address; one with no address of its own belongs to the page around it', () => {
  const frame = (url: string, parent: any = null) => ({ url: () => url, parentFrame: () => parent });
  const main = frame('https://studio.test/videos');
  const page = { url: () => main.url() };
  const player = frame('https://www.youtube.com/embed/x', main);
  assert.equal(frameFromAnotherSite(main, page), null);
  assert.equal(frameFromAnotherSite(player, page), 'https://www.youtube.com');
  assert.equal(frameFromAnotherSite(frame('https://studio.test/form', main), page), null);
  for (const url of ['about:blank', 'about:srcdoc', 'data:text/html,x', '']) {
    assert.equal(frameFromAnotherSite(frame(url, main), page), null, url);
    assert.equal(frameFromAnotherSite(frame(url, player), page), 'https://www.youtube.com', url);
  }
});

test('loads the mobile audit\'s layout checks from the repo under test, as plain JavaScript that defines layoutChecks', { skip: !existsSync(join(UI, 'e2e/mobile-audit/layout-checks.ts')) }, () => {
  const source = loadLayoutChecksSource(UI)!;
  assert.match(source, /function layoutChecks\(/);
  assert.ok(!/: LayoutCheckOptions|export /.test(source));
  assert.doesNotThrow(() => new Function(`${source}\nreturn layoutChecks;`));
  assert.equal(loadLayoutChecksSource('C:/no/such/ui'), null);
  assert.match(layoutChecksExpression('function layoutChecks(o) { return o; }', { minTapTarget: 44, minInputFontPx: 16, checkInputFont: true, ignore: [] }), /\(\{"minTapTarget":44/);
});

test('finds the repo\'s ui folder from the Playwright module the walkthrough stage hands over', () => {
  assert.equal(uiFolderFromPlaywright('file:///C:/Users/mason/wt/ky/a/ui/node_modules/playwright/index.mjs').replace(/\\/g, '/'), 'C:/Users/mason/wt/ky/a/ui');
});

test('cspell, from the repo under test, flags a misspelling in a changed template and accepts the repo\'s own names', { skip: !existsSync(join(UI, 'node_modules/cspell/bin.mjs')), timeout: 120000 }, async () => {
  const { checkSpelling } = await import('../checks/spelling.mts');
  const files: Record<string, string> = {
    'ui/src/app/pages/x/x.component.html': '<h1>Welcome to Knotty Yoga</h1><p class="px-4">Book a clas today</p><button aria-label="Close dialog">Close</button>',
    'ui/src/app/pages/x/x.ts': 'const a = "mispeled";',
  };
  const result = await checkSpelling({
    repoFolder: 'unused', uiFolder: UI, repo: 'knottyyoga', files: Object.keys(files), scratch: scratch(), wordList: ['Knotty'], read: (f) => files[f],
  });
  assert.equal(result.files, 1);                       // the .ts file isn't a string file
  assert.deepEqual(result.words.map((w) => w.word), ['clas']);
  assert.equal(result.findings[0].source, 'spelling');
  assert.match(result.findings[0].detail, /isn't in the dictionary or knottyyoga's word list/);
});

test('knottyyoga\'s word list accepts waitlist and Waitlisted, words its visitors read on the booking and family pages', { skip: !existsSync(join(UI, 'node_modules/cspell/bin.mjs')), timeout: 120000 }, async () => {
  const { checkSpelling } = await import('../checks/spelling.mts');
  const files: Record<string, string> = { 'ui/src/app/pages/x/x.component.html': "<h2>You're on the Waitlist!</h2><p>We'll email you if a waitlist spot opens.</p><span>Waitlisted</span>" };
  const result = await checkSpelling({ repoFolder: 'unused', uiFolder: UI, repo: 'knottyyoga', files: Object.keys(files), scratch: scratch(), read: (f) => files[f] });
  assert.deepEqual(result.words.map((w) => w.word), []);
});

test('knottyyoga\'s word list accepts helpdesk and untick, words its staff read on the Manage Helpdesk and product pages', { skip: !existsSync(join(UI, 'node_modules/cspell/bin.mjs')), timeout: 120000 }, async () => {
  const { checkSpelling } = await import('../checks/spelling.mts');
  const files: Record<string, string> = {
    'ui/src/app/pages/x/helpdesk.component.html': '<h1>Helpdesk</h1><p>Turn the helpdesk on for your members.</p>',
    'ui/src/app/pages/x/product.component.html': '<p>To change it, untick this.</p>',
  };
  const result = await checkSpelling({ repoFolder: 'unused', uiFolder: UI, repo: 'knottyyoga', files: Object.keys(files), scratch: scratch(), read: (f) => files[f] });
  assert.equal(result.files, 2);
  assert.deepEqual(result.words, []);
});

test('LayoutLens is asked again when its own port is one browsers refuse, and only then', async () => {
  let calls = 0;
  const badThen = (bad: number) => async (): Promise<string> => { if (++calls <= bad) throw new Error('layoutlens failed\nPage.goto: net::ERR_UNSAFE_PORT at http://127.0.0.1:6669/'); return '{}'; };
  assert.equal(await scanAgainOnBadPort(badThen(2)), '{}');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(scanAgainOnBadPort(badThen(9)), /ERR_UNSAFE_PORT/);
  assert.equal(calls, 5);
  calls = 0;
  await assert.rejects(scanAgainOnBadPort(async () => { calls++; throw new Error('layoutlens failed: no such file'); }), /no such file/);
  assert.equal(calls, 1);
});

test('a page too tall for a screenshot is taken at one pixel to a point, and any other error is still one', async () => {
  const shots: any[] = [];
  const pageThat = (message: string) => ({
    evaluate: async () => [],
    screenshot: async (o: any) => { shots.push(o); if (o.scale !== 'css') throw new Error(message); },
  });
  const tooTall = pageThat('page.screenshot: Cannot take screenshot larger than 32767 pixels on any dimension');
  await wholePage(tooTall, 'a.png');
  assert.deepEqual(shots, [{ path: 'a.png', fullPage: true }, { path: 'a.png', fullPage: true, scale: 'css' }]);
  shots.length = 0;
  assert.deepEqual(await markedCopy(tooTall, 'b.png'), []);
  assert.equal(shots.at(-1).scale, 'css');
  shots.length = 0;
  await assert.rejects(wholePage(pageThat('Target page has been closed'), 'c.png'), /has been closed/);
  assert.equal(shots.length, 1);
});

test("a page's studio checks run only with their pack on, and the others whatever is on", async () => {
  const { checksThatAreOn } = await import('../checks/capture.mts');
  const asked = { inlineStyle: true, theme: { fonts: ['Inter'] }, phrases: ['one'], locale: { lang: 'es' } } as unknown as Parameters<typeof checksThatAreOn>[0];
  assert.deepEqual(checksThatAreOn(asked), asked);
  const before = process.env.WST_OWNER_CONFIG!;
  const folder = mkdtempSync(join(tmpdir(), 'packs-'));
  try {
    process.env.WST_OWNER_CONFIG = join(folder, 'owner.config');
    writeFileSync(process.env.WST_OWNER_CONFIG, JSON.stringify({ ...JSON.parse(readFileSync(before, 'utf8')), packs: [] }));
    const left = checksThatAreOn(asked);
    assert.deepEqual([left.inlineStyle, left.theme, left.phrases, left.locale], [undefined, undefined, undefined, asked.locale]);
  } finally {
    process.env.WST_OWNER_CONFIG = before;
    rmSync(folder, { recursive: true, force: true });
  }
});
