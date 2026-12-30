// node --test packet/tests   (the tools-core-win gate's node-tests step runs it with the rest)
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { captionText, checkClock, limitQuietWaits, networkChangedWords, sameDay, slug, shotName, throughNetworkChanges, WalkthroughRecord, startWalkthrough } from '../walkthrough-kit.mjs';
import { losingRequests, NETWORK_CHANGED_TEXT } from './network-change.mjs';
import { clipsFor, cutArgs, concatList, contactSheetArgs, findFfmpeg, makeRecording, spansToShow, RECORDING, CONTACT_SHEET } from '../record.mjs';

// A time at the studio, whatever zone this machine keeps.
const at = (h, m, day = 8) => new Date(Date.UTC(2026, 11, day, h + 8, m, 0));
// A clock that starts at noon and runs on, so these tests pass at any hour (a walkthrough won't start near midnight).
const fromNoon = () => { const started = Date.now(); return () => at(12, 0).getTime() + Date.now() - started; };

test('refuses to start within 15 minutes of midnight, and starts at any other time', () => {
  assert.throws(() => checkClock(at(23, 45)), /within 15 minutes of midnight/);
  assert.throws(() => checkClock(at(23, 59)), /within 15 minutes of midnight/);
  assert.doesNotThrow(() => checkClock(at(23, 44)));
  assert.doesNotThrow(() => checkClock(at(0, 0)));
  assert.doesNotThrow(() => checkClock(at(12, 30)));
  // Midnight in UTC, which a cloud slot's clock keeps, is 4 PM at the studio.
  assert.doesNotThrow(() => checkClock(new Date('2026-12-24T23:50:00Z')));
  assert.throws(() => checkClock(new Date('2026-12-25T07:50:00Z')), /It's 23:50 at the studio/);
});

test('a run that ends on another day crossed midnight', () => {
  assert.equal(sameDay(at(23, 50), at(23, 59)), true);
  assert.equal(sameDay(at(23, 50), at(0, 1, 9)), false);
  assert.equal(sameDay(new Date('2026-12-24T23:50:00Z'), new Date('2026-12-25T00:10:00Z')), true);
  let now = at(23, 40).getTime();
  const r = new WalkthroughRecord({ clock: () => now });
  r.addWindow('you');
  r.part('you', 'A');
  now = at(0, 5, 9).getTime();
  r.close();
  assert.equal(r.crossedMidnight, true);
});

test("a page that lost a request to a change of the machine's network while it opened is opened again, three times at most", async () => {
  const lostRequest = () => ({ failure: () => ({ errorText: NETWORK_CHANGED_TEXT }) });
  // A page whose nth goto does what `loads[n]` says: 'lost' (a script of it is dropped), 'thrown' (the page itself is), 'refused' or 'ok'.
  const fakePage = (loads) => {
    const page = new EventEmitter();
    page.gotos = [];
    page.goto = async (url, options) => {
      page.gotos.push([url, options]);
      const what = loads[page.gotos.length - 1] ?? 'ok';
      if (what === 'lost') page.emit('requestfailed', lostRequest());
      if (what === 'thrown') { page.emit('requestfailed', lostRequest()); throw new Error(`page.goto: ${NETWORK_CHANGED_TEXT} at ${url}`); }
      if (what === 'refused') { page.emit('requestfailed', { failure: () => ({ errorText: 'net::ERR_CONNECTION_REFUSED' }) }); throw new Error('page.goto: net::ERR_CONNECTION_REFUSED'); }
      return `answer ${page.gotos.length}`;
    };
    return page;
  };
  const watched = (loads) => {
    const page = fakePage(loads);
    const log = { seen: 0, forgotten: [], waits: [] };
    throughNetworkChanges(page, { seen: () => { log.seen += 1; }, mark: () => log.seen, forget: (at) => { log.forgotten.push(at); log.seen = at; }, wait: async (ms) => { log.waits.push(ms); } });
    return { page, log };
  };

  let { page, log } = watched(['lost', 'thrown', 'ok']);
  assert.equal(await page.goto('http://x/', { waitUntil: 'load' }), 'answer 3');
  assert.deepEqual(page.gotos, [['http://x/', { waitUntil: 'load' }], ['http://x/', { waitUntil: 'load' }], ['http://x/', { waitUntil: 'load' }]]);
  assert.deepEqual(log, { seen: 0, forgotten: [0, 0], waits: [1000, 2000] });   // what the first two loads saw is taken back

  // The network changes once more while the kit waits to open the page again, and the page still open loses a request of its own:
  // that page is thrown away whole, so this is taken back with the rest.
  page = fakePage(['lost', 'ok']);
  log = { seen: 0, forgotten: [], waits: [] };
  throughNetworkChanges(page, {
    seen: () => { log.seen += 1; }, mark: () => log.seen, forget: (at) => { log.forgotten.push(at); log.seen = at; },
    wait: async (ms) => { log.waits.push(ms); page.emit('requestfailed', lostRequest()); },
  });
  assert.equal(await page.goto('http://x/'), 'answer 2');
  assert.deepEqual(log, { seen: 0, forgotten: [0], waits: [1000] });

  // A network that keeps changing: the third load stands, and what it lost is still told.
  ({ page, log } = watched(['lost', 'lost', 'lost', 'ok']));
  assert.equal(await page.goto('http://x/'), 'answer 3');
  assert.equal(log.seen, 1);
  ({ page, log } = watched(['thrown', 'thrown', 'thrown']));
  await assert.rejects(page.goto('http://x/'), /ERR_NETWORK_CHANGED/);
  assert.equal(page.gotos.length, 3);

  // Any other failure is the page's own, and a request lost after the page opened (a click's) is told and nothing is opened again.
  ({ page, log } = watched(['refused']));
  await assert.rejects(page.goto('http://x/'), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual([page.gotos.length, log.seen], [1, 0]);
  ({ page, log } = watched(['ok']));
  await page.goto('http://x/');
  page.emit('requestfailed', lostRequest());
  page.emit('requestfailed', { failure: () => null });
  assert.deepEqual([page.gotos.length, log.seen, log.forgotten.length], [1, 1, 0]);
});

test('a wait for a quiet network with no timeout of its own is short and lets the script go on; every other wait is as the script wrote it', async () => {
  const timedOut = Object.assign(new Error('Timeout exceeded.'), { name: 'TimeoutError' });
  const closed = new Error('Target page has been closed');
  const waits = [];
  let fails = null;
  const page = { waitForLoadState: async (...args) => { waits.push(args); if (fails) throw fails; } };
  limitQuietWaits(page, 5000);
  await page.waitForLoadState('networkidle');
  fails = timedOut;
  await page.waitForLoadState('networkidle');
  await assert.rejects(page.waitForLoadState('networkidle', { timeout: 8000 }), timedOut);
  await assert.rejects(page.waitForLoadState('load'), timedOut);
  fails = closed;
  await assert.rejects(page.waitForLoadState('networkidle'), closed);
  assert.deepEqual(waits, [
    ['networkidle', { timeout: 5000 }], ['networkidle', { timeout: 5000 }], ['networkidle', { timeout: 8000 }],
    ['load', undefined], ['networkidle', { timeout: 5000 }],
  ]);
});

test("the record names the steps in which a page lost a request to a change of the machine's network, once each", () => {
  const r = new WalkthroughRecord({ clock: () => 0 });
  r.addWindow('you');
  r.addWindow('kit');
  assert.deepEqual(r.networkChanged, []);
  r.networkChange('you');
  r.step('A1', 'Open the site.');
  r.networkChange('you');
  r.networkChange('kit');
  r.networkChange('you');
  assert.deepEqual([r.networkChangesOf('you'), r.networkChangesOf('kit')], [3, 1]);
  assert.deepEqual(r.networkChanged, ['', 'A1']);
  // Your page was opened again: what it lost since is taken back, and Kit's stays.
  r.forgetNetworkChanges('you', 1);
  assert.deepEqual(r.networkChanges, [{ window: 'you', step: '' }, { window: 'kit', step: 'A1' }]);
  r.forgetNetworkChanges('you', 0);
  r.step('A2', 'Click Get Started.');
  r.networkChange('you');
  r.close();
  assert.deepEqual(r.toJSON().networkChanged, ['A1', 'A2']);
  assert.equal(networkChangedWords(['A3']), "The machine's network changed under the browser at A3, so the page lost requests");
  assert.match(networkChangedWords(['A1', 'A2']), /browser at A1 and A2, so/);
  assert.match(networkChangedWords(['A1', 'A2', 'B1']), /browser at A1, A2 and B1, so/);
  assert.match(networkChangedWords(['']), /browser before the first step, so/);
  assert.match(networkChangedWords(['', 'A1']), /browser before the first step and A1, so/);
});

test('names screenshots by order, step and what they show', () => {
  assert.equal(slug('Get Started!'), 'get-started');
  assert.equal(shotName(3, 'A2', 'Get Started'), '03-a2-get-started.png');
  assert.equal(shotName(12, 'B1', ''), '12-b1.png');
  assert.equal(shotName(1, 'A1', 'a1'), '01-a1.png');
});

test("shows a step's words in the caption without the plan's Markdown marks", () => {
  assert.equal(captionText('Part A, step 2\nType 7 in the **Value** box and click **Add**.'), 'Part A, step 2\nType 7 in the Value box and click Add.');
  assert.equal(captionText('Open *the* page at `/about.html`; 2 * 3 stays'), 'Open the page at /about.html; 2 * 3 stays');
});

test('marks each Part in its own window\'s video, ending the one before', () => {
  let now = 1000;
  const r = new WalkthroughRecord({ clock: () => now });
  r.addWindow('you');
  now = 3000;
  r.part('you', 'A', 'Signed out');
  now = 9000;
  r.addWindow('kit');
  now = 10000;
  r.part('kit', 'B', 'Kit books');
  now = 15500;
  r.part('you', 'C');
  now = 20000;
  r.close();
  assert.deepEqual(r.parts.map((p) => [p.label, p.window, p.start, p.end]),
    [['A', 'you', 2, 9], ['B', 'kit', 1, 6.5], ['C', 'you', 14.5, 19]]);
});

test('ties Expects and screenshots to the step they belong to, and counts what failed', () => {
  const r = new WalkthroughRecord({ clock: () => 0 });
  r.addWindow('you');
  r.part('you', 'A');
  assert.throws(() => r.expect('x', true), /Name a step/);
  r.step('A1', 'Open the site.');
  r.expect('The tab reads "Knotty Yoga"', true, 'Knotty Yoga');
  assert.equal(r.nextShot('home'), '01-a1-home.png');
  r.step('A2', 'Click Get Started.');
  r.expect('The tab reads "Get Started | Knotty Yoga"', false, 'Knotty Yoga');
  assert.throws(() => r.step('A2', 'again'), /already/);
  r.close();
  const json = r.toJSON();
  assert.equal(json.steps[0].part, 'A');
  assert.deepEqual(json.steps[0].shots, ['01-a1-home.png']);
  assert.equal(json.expectCount, 2);
  assert.equal(json.failed, 1);
  assert.equal(json.failures[0].step, 'A2');
});

test('cuts a padded clip per Part, in the walkthrough\'s order, from each Part\'s window', () => {
  const clips = clipsFor({
    windows: { you: 'raw/you.webm', kit: 'raw/kit.webm' },
    parts: [{ label: 'A', window: 'you', start: 0.1, end: 10 }, { label: 'B', window: 'kit', start: 2, end: 5 }],
  });
  assert.deepEqual(clips.map((c) => [c.label, c.video, c.start, Number(c.length.toFixed(2)), c.file]),
    [['A', 'raw/you.webm', 0, 10.3, 'part-01-A-001.mp4'], ['B', 'raw/kit.webm', 1.7, 3.6, 'part-02-B-001.mp4']]);
  assert.throws(() => clipsFor({ windows: {}, parts: [] }), /no Parts/);
  assert.throws(() => clipsFor({ windows: { you: 'v' }, parts: [{ label: 'A', window: 'you', start: 0 }] }), /never ended/);
  const args = cutArgs(clips[1], 'in.webm', 'out.mp4');
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 6), ['-ss', '1.70', '-i', 'in.webm', '-t', '3.60']);
  assert.equal(concatList(['C:\\a\\p1.mp4', "C:/it's.mp4"]), "file 'C:/a/p1.mp4'\nfile 'C:/it'\\''s.mp4'\n");
  assert.ok(contactSheetArgs('in.mp4', 'out.jpg', 250).includes('fps=0.1000,scale=480:-1,tile=4x6,format=yuvj420p'));
  assert.ok(contactSheetArgs('in.mp4', 'out.jpg', 5).includes('fps=5.0000,scale=480:-1,tile=4x6,format=yuvj420p'));
});

const rounded = (spans) => spans.map((s) => s.map((n) => Math.round(n * 100) / 100));
test('the checks\' time is left out, and only a long wait is shortened', () => {
  // A run from before this was marked: whole.
  assert.deepEqual(spansToShow(0, 60), [[0, 60]]);
  // 12.4a's step 2 (12/15): the screenshot at 3 s, 50 s of checks over a still page, then 1.6 s to read it.
  assert.deepEqual(rounded(spansToShow(0, 56, [{ start: 3, end: 53 }], [0.5, 1, 2, 54.6, 55])), [[0, 3], [53, 56]]);
  // Nothing marked as checks, but 20 s with nothing happening: its first seconds and the moment before the next thing.
  assert.deepEqual(rounded(spansToShow(0, 30, [], [5, 25, 27])), [[0, 3.5], [4.5, 8.5], [24.5, 30]]);
  // Something small every few seconds is never cut.
  assert.deepEqual(spansToShow(0, 12, [], [3, 6, 9]), [[0, 12]]);
  // A skip across the Part's start, and one that isn't in it.
  assert.deepEqual(spansToShow(10, 13, [{ start: 5, end: 11 }, { start: 40, end: 50 }], []), [[11, 13]]);
});

test('finds ffmpeg from FFMPEG, the PATH, or WinGet\'s package', () => {
  const has = (paths) => (p) => paths.includes(p);
  assert.equal(findFfmpeg({ env: { FFMPEG: 'X:/ff.exe' }, exists: has(['X:/ff.exe']) }), 'X:/ff.exe');
  assert.equal(findFfmpeg({ env: { FFMPEG: 'X:/gone.exe' }, exists: has([]) }), null);
  assert.equal(findFfmpeg({ env: { PATH: 'C:\\a;C:\\b' }, exists: has([join('C:\\b', 'ffmpeg.exe')]) }), join('C:\\b', 'ffmpeg.exe'));
  const pkg = join('L:', 'Microsoft', 'WinGet', 'Packages');
  const want = join(pkg, 'yt-dlp.FFmpeg_x', 'ffmpeg-N-1', 'bin', 'ffmpeg.exe');
  const list = (dir) => (dir === pkg ? ['Other.Thing', 'yt-dlp.FFmpeg_x'] : dir === join(pkg, 'yt-dlp.FFmpeg_x') ? ['ffmpeg-N-1'] : []);
  assert.equal(findFfmpeg({ env: { PATH: '', LOCALAPPDATA: 'L:' }, exists: has([want]), list }), want);
  assert.equal(findFfmpeg({ env: { PATH: '' }, exists: has([]) }), null);
});

// A real run: two windows, two Parts, Playwright's video, ffmpeg's cut and join. Skipped,
// saying why, on a machine without Playwright or ffmpeg.
const playwrightModule = process.env.WALK_PLAYWRIGHT
  || pathToFileURL('C:/Users/mason/source/repos/knottyyoga/ui/node_modules/playwright/index.mjs').href;
const ffmpeg = findFfmpeg();
const havePlaywright = existsSync(new URL(playwrightModule));
test('records two windows into one recording, with a screenshot per step and its Expects',
  { skip: !havePlaywright ? `no Playwright at ${playwrightModule}` : !ffmpeg ? 'no ffmpeg' : false, timeout: 120000 }, async () => {
    const { chromium } = await import(playwrightModule);
    const out = mkdtempSync(join(tmpdir(), 'walk-'));
    try {
      const walk = await startWalkthrough({ chromium, out, pause: 300, slowMo: 0, title: 'Kit test', clock: fromNoon() });
      const you = await walk.newWindow('you');
      walk.part(you, 'A', 'Your window');
      // data: pages have no sessionStorage, so the caption comes after the navigation here.
      await you.goto('data:text/html,<title>One</title><h1>One</h1>');
      await walk.step(you, 'A1', 'Open the page.');
      walk.expect('The heading reads "One"', (await you.locator('h1').innerText()) === 'One', await you.locator('h1').innerText());
      const caption = await you.locator('#__walk').innerText();
      await walk.shot(you, 'one');
      const kit = await walk.newWindow('kit');
      walk.part(kit, 'B', 'Kit\'s window');
      await walk.step(kit, 'B1', 'Kit opens hers.');
      await kit.goto('data:text/html,<title>Two</title><h1>Two</h1>');
      await kit.mouse.move(200, 200);
      walk.expect('The heading reads "Two"', (await kit.locator('h1').innerText()) === 'Two');
      await walk.shot(kit, 'two');
      const code = await walk.finish();

      assert.equal(code, 0);
      assert.equal(caption, 'Part A, step 1\nOpen the page.');
      const json = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
      assert.deepEqual(json.steps.map((s) => [s.id, s.shots]), [['A1', ['01-a1-one.png']], ['B1', ['02-b1-two.png']]]);
      assert.deepEqual(json.networkChanged, []);
      assert.ok(existsSync(join(out, '01-a1-one.png')) && existsSync(join(out, '02-b1-two.png')));
      assert.ok(json.windows.you.startsWith('raw/') && json.windows.kit.startsWith('raw/'));

      const r = makeRecording(out, { ffmpeg });
      assert.equal(r.parts, 2);
      assert.ok(statSync(join(out, RECORDING)).size > 1000);
      assert.ok(existsSync(join(out, CONTACT_SHEET)));
      assert.equal(existsSync(join(out, 'raw')), false);
      assert.equal(JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8')).recording, RECORDING);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

test('a rehearsal does every step with no checks and no pauses, and its walkthrough.json says it is one',
  { skip: !havePlaywright ? `no Playwright at ${playwrightModule}` : false, timeout: 60000 }, async () => {
    const { chromium } = await import(playwrightModule);
    const out = mkdtempSync(join(tmpdir(), 'walk-rehearsal-'));
    try {
      const started = Date.now();
      // The pause and the checks a real script asks for are left out; checks: {} would fail for its missing ui folder.
      const walk = await startWalkthrough({ chromium, out, pause: 20000, checks: {}, rehearsal: true, clock: fromNoon() });
      const you = await walk.newWindow('you');
      walk.part(you, 'A', 'Your window');
      await you.goto('data:text/html,<title>One</title><h1>One</h1>');
      await walk.step(you, 'A1', 'Open the page.');
      walk.expect('The heading reads "Two"', (await you.locator('h1').innerText()) === 'Two');
      await walk.shot(you, 'one');
      assert.equal(await walk.finish(), 1);   // an Expect that doesn't hold still fails it
      assert.ok(Date.now() - started < 20000);
      const json = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
      assert.equal(json.rehearsal, true);
      assert.equal(json.steps[0].checks, undefined);
      assert.ok(existsSync(join(out, '01-a1-one.png')));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

test('the recording leaves out the checks\' time and a long wait, and keeps every change',
  { skip: !havePlaywright ? `no Playwright at ${playwrightModule}` : !ffmpeg ? 'no ffmpeg' : false, timeout: 120000 }, async () => {
    const { chromium } = await import(playwrightModule);
    const out = mkdtempSync(join(tmpdir(), 'walk-'));
    try {
      const walk = await startWalkthrough({ chromium, out, pause: 300, slowMo: 0, clock: fromNoon() });
      const you = await walk.newWindow('you');
      walk.part(you, 'A', 'Waiting');
      await you.goto('data:text/html,<p id="t">Saved 1</p>');
      await walk.step(you, 'A1', 'Open the page.');
      await walk.record.skipping(() => you.waitForTimeout(8000));          // what checkShot does, 50 seconds of it
      await you.evaluate(() => { document.querySelector('#t').textContent = 'Saved 2'; });
      await you.waitForTimeout(9000);                                       // a step waiting on a job
      await you.evaluate(() => { document.querySelector('#t').textContent = 'Saved 3'; });
      await walk.shot(you, 'end');
      await walk.finish();
      const { activity, skips } = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
      assert.equal(skips.length, 1);
      // Both one-character changes were noticed.
      for (const when of [skips[0].end, skips[0].end + 9]) assert.ok(activity.you.some((t) => Math.abs(t - when) < 0.6), `${when} in ${activity.you}`);
      const { seconds } = makeRecording(out, { ffmpeg });
      assert.ok(seconds >= 5 && seconds <= 8, `about 20 seconds of run make 6 of recording, not ${seconds}`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

test("in a real browser: a page that lost its script while it opened is opened again and the run is good; a request lost after a click fails the run, naming the step",
  { skip: !havePlaywright ? `no Playwright at ${playwrightModule}` : false, timeout: 60000 }, async () => {
    const { chromium } = await import(playwrightModule);
    const server = createServer((req, res) => {
      if (req.url === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end('document.querySelector("h1").textContent = "Loaded";'); return; }
      if (req.url === '/api') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html lang="en"><head><title>Page</title><link rel="icon" href="data:,"></head><body><h1>Blank</h1><script src="/app.js"></script></body></html>');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const walkthrough = async (lose, script, whileWaiting = async () => {}) => {
      const out = mkdtempSync(join(tmpdir(), 'walk-network-'));
      const lossy = losingRequests(chromium, lose);
      const said = [];
      const log = console.log;
      try {
        let you = null;
        const walk = await startWalkthrough({ chromium: lossy, out, pause: 0, slowMo: 0, clock: fromNoon(), networkWait: () => whileWaiting(you) });
        you = await walk.newWindow('you');
        walk.part(you, 'A');
        await walk.step(you, 'A1', 'Open the page.');
        await you.goto(`${origin}/`);
        walk.expect('The heading reads "Loaded"', (await you.locator('h1').innerText()) === 'Loaded', await you.locator('h1').innerText());
        await script(walk, you);
        console.log = (line) => said.push(String(line));
        const code = await walk.finish();
        return { code, lost: lossy.lost.map((url) => url.slice(origin.length)), said: said.join('\n'), json: JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8')) };
      } finally {
        console.log = log;
        rmSync(out, { recursive: true, force: true });
      }
    };
    try {
      // The script is lost on the page's first two loads: without the kit opening it again, the heading stays "Blank".
      let scriptLoads = 0;
      const opened = await walkthrough((url) => url.endsWith('/app.js') && ++scriptLoads <= 2, async () => {});
      assert.deepEqual(opened.lost, ['/app.js', '/app.js']);
      assert.deepEqual([opened.code, opened.json.failed, opened.json.networkChanged], [0, 0, []]);
      assert.doesNotMatch(opened.said, /network/);

      // The script is lost on the first load, and while the kit waits to open the page again the network changes once more:
      // the half-loaded page, still open, loses a request of its own. That page is thrown away, and so is what it lost.
      scriptLoads = 0;
      const between = await walkthrough((url) => (url.endsWith('/app.js') && ++scriptLoads === 1) || url.endsWith('/api'), async () => {},
        async (you) => { await you.evaluate(() => fetch('/api').catch(() => undefined)); await you.waitForTimeout(100); });
      assert.deepEqual(between.lost, ['/app.js', '/api']);
      assert.deepEqual([between.code, between.json.failed, between.json.networkChanged], [0, 0, []]);
      assert.doesNotMatch(between.said, /network/);

      const clicked = await walkthrough((url) => url.endsWith('/api'), async (walk, you) => {
        await walk.step(you, 'A2', 'Click Save.');
        await you.evaluate(() => fetch('/api').catch(() => undefined));
      });
      assert.deepEqual(clicked.lost, ['/api']);
      assert.deepEqual([clicked.code, clicked.json.failed, clicked.json.networkChanged], [1, 0, ['A2']]);
      assert.match(clicked.said, /The machine's network changed under the browser at A2, so the page lost requests: run it again\./);
    } finally {
      server.close();
    }
  });

test('in a real browser: a page that never goes quiet holds a walkthrough\'s window for seconds, not its whole timeout', { skip: !havePlaywright ? 'no Playwright' : false, timeout: 60000 }, async () => {
  const { chromium } = await import(playwrightModule);
  const server = createServer((request, response) => {
    if (request.url === '/never') return;   // held open, as a card form's own requests are
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Busy</title><script>fetch("/never").catch(() => {})</script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const out = mkdtempSync(join(tmpdir(), 'walk-quiet-'));
  try {
    const walk = await startWalkthrough({ chromium, out, clock: fromNoon(), rehearsal: true });
    const page = await walk.newWindow('you');
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await walk.step(page, 'A1', 'Open the page.');
    const from = Date.now();
    // Caught, so without the limit this fails below with its browser closed, and doesn't hang.
    const error = await page.waitForLoadState('networkidle').then(() => null, (e) => e);
    const took = Date.now() - from;
    walk.expect('The tab reads "Busy"', (await page.title()) === 'Busy');
    assert.equal(await walk.finish(), 0);
    assert.equal(error, null);
    assert.ok(took < 15000, `the wait took ${took} ms`);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(out, { recursive: true, force: true });
  }
});

test('fails the run when an Expect didn\'t hold', { skip: !havePlaywright ? 'no Playwright' : false, timeout: 60000 }, async () => {
  const { chromium } = await import(playwrightModule);
  const out = mkdtempSync(join(tmpdir(), 'walk-'));
  try {
    const walk = await startWalkthrough({ chromium, out, pause: 0, slowMo: 0, clock: fromNoon() });
    const you = await walk.newWindow('you');
    walk.part(you, 'A');
    await walk.step(you, 'A1', 'Open the page.');
    walk.expect('The heading reads "Three"', false, 'One');
    assert.equal(await walk.finish(), 1);
    assert.equal(JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8')).failed, 1);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
