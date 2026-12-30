// node --no-warnings --experimental-strip-types --test packet/tests/platform-pages.test.mts
// Plan 6d.3 and 6d.4, Done when C3 on the page: each check against the self-test site's clean page
// (nothing) and its planted-fault page (the fault, named), in Playwright from knottyyoga's ui.
// Skipped, saying why, without Playwright.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startSelfTestSite, SECOND_STUDIO_THEME, SELF_TEST_PHRASES } from '../self-test/site.mts';
import { productUi } from '../self-test/run.mts';
import { loadLayoutChecksSource, loadSizes } from '../checks/repo-modules.mts';
import { runInlineStyleCheck } from '../checks/inline-style.mts';
import { runThemeCheck, themeFromRoles } from '../checks/theme.mts';
import { runPhraseCheck } from '../checks/phrases.mts';
import { runAriaCheck, runKeyboardCheck } from '../checks/keyboard.mts';
import { runTextZoomCheck, sidewaysFinding } from '../checks/text-size.mts';
import { compareLocaleText, scanDateText } from '../checks/locale.mts';
import { startWalkthrough } from '../walkthrough-kit.mjs';
import { captureMatrix } from '../checks/sizes.mts';
import { createChecks, inParallel } from '../checks/capture.mts';
import { runAxe } from '../checks/axe.mts';
import { unexpectedFindings } from '../checks/findings.mts';
import { createServer } from 'node:http';
import { losingRequests } from './network-change.mjs';

// A clock that starts at noon and runs on, so these tests pass at any hour (a walkthrough won't start near midnight).
const fromNoon = () => { const started = Date.now(); return () => new Date(2026, 11, 8, 12).getTime() + Date.now() - started; };

const ui = process.env.WALK_UI ?? productUi();
const playwrightFile = join(ui, 'node_modules', 'playwright', 'index.mjs');
const missing = !existsSync(playwrightFile) ? `no Playwright at ${playwrightFile}` : false;

async function withSite<T>(use: (site: Awaited<ReturnType<typeof startSelfTestSite>>, chromium: any, browser: any) => Promise<T>): Promise<T> {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  const site = await startSelfTestSite();
  const browser = await chromium.launch();
  try {
    return await use(site, chromium, browser);
  } finally {
    await browser.close();
    await site.close();
  }
}

const open = async (browser: any, url: string, context: Record<string, unknown> = {}) => {
  const page = await (await browser.newContext(context)).newPage();
  await page.goto(url);
  return page;
};

const theme = themeFromRoles(SECOND_STUDIO_THEME);

test('inline styles: the planted style="margin-top: 8px" is found; Material\'s and the CDK\'s, and the clean page, are not', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const faults = await runInlineStyleCheck(await open(browser, `${site.origin}/platform-faults`));
  assert.equal(faults.length, 1, JSON.stringify(faults));
  assert.equal(faults[0].kind, 'inline-style');
  assert.match(faults[0].detail, /div#spaced.*style="margin-top: 8px"/);
  assert.deepEqual(await runInlineStyleCheck(await open(browser, `${site.origin}/platform-clean`)), []);
  // An entry on the allow-list, with its reason, silences exactly what it names.
  assert.deepEqual(await runInlineStyleCheck(await open(browser, `${site.origin}/platform-faults`), [{ selector: '#spaced', reason: 'a computed width' }]), []);
}));

test('the theme: the literal font-weight 600, another studio\'s font and a colour outside the palette are found, each with its element and rule; the clean page reports nothing', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const found = await runThemeCheck(await open(browser, `${site.origin}/platform-faults`), theme);
  const kinds = found.map((f) => f.kind).sort();
  assert.deepEqual(kinds, ['theme-colour', 'theme-font-family', 'theme-font-weight'], JSON.stringify(found, null, 1));
  const detail = (kind: string) => found.find((f) => f.kind === kind)!.detail;
  assert.match(detail('theme-font-weight'), /font-weight 600 isn't in the theme.*p\.legacy-note.*\.legacy-note \{ font-weight: 600 \} in a <style> block/);
  assert.match(detail('theme-font-family'), /font-family roboto isn't in the theme.*h2\.old-font.*h2\.old-font \{ font-family: Roboto, Arial, sans-serif \}/);
  assert.match(detail('theme-colour'), /rgb\(237, 28, 38\).*p\.brand-red.*\.brand-red \{ color: rgb\(237, 28, 38\) \}/);
  assert.deepEqual(await runThemeCheck(await open(browser, `${site.origin}/platform-clean`), theme), []);
}));

test('studio text: "Knotty Yoga" in the title and the page is found; the second studio\'s own text is not', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const found = await runPhraseCheck(await open(browser, `${site.origin}/platform-faults`), SELF_TEST_PHRASES);
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /has "Knotty Yoga" 2 times/);
  assert.deepEqual(await runPhraseCheck(await open(browser, `${site.origin}/platform-clean`), SELF_TEST_PHRASES), []);
}));

test('keyboard: a div button Tab can\'t reach and a button with no visible focus are found; a trap is found; the clean page reports nothing', { skip: missing, timeout: 90000 }, () => withSite(async (site, _c, browser) => {
  const clean = await runKeyboardCheck(await open(browser, `${site.origin}/keyboard-clean`, { viewport: { width: 1280, height: 800 } }));
  assert.deepEqual(clean, []);

  const faults = await runKeyboardCheck(await open(browser, `${site.origin}/keyboard-faults`, { viewport: { width: 1280, height: 800 } }));
  const kinds = faults.map((f) => `${f.kind} ${f.selector}`);
  assert.ok(kinds.some((k) => /^not-focusable .*div#fake/.test(k)), kinds.join('; '));
  assert.ok(kinds.some((k) => /^focus-not-visible .*button#nofocus/.test(k)), kinds.join('; '));
  assert.equal(faults.length, 2, kinds.join('; '));

  const trap = await runKeyboardCheck(await open(browser, `${site.origin}/keyboard-trap`, { viewport: { width: 1280, height: 800 } }));
  assert.ok(trap.some((f) => f.kind === 'keyboard-trap' && /input#trap/.test(f.detail)), JSON.stringify(trap));
  assert.ok(trap.some((f) => f.kind === 'not-reached'), 'the control after the trap can\'t be reached');
}));

test('the ARIA snapshot: the same page matches its baseline; a page whose buttons and images changed is reported', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const dir = mkdtempSync(join(tmpdir(), 'aria-'));
  try {
    const first = await runAriaCheck(await open(browser, `${site.origin}/aria?v=1`), join(dir, 'one.yml'));
    assert.equal(first.baseline, 'new');
    assert.match(readFileSync(join(dir, 'one.yml'), 'utf8'), /button "Save"/);
    const same = await runAriaCheck(await open(browser, `${site.origin}/aria?v=1`), join(dir, 'again.yml'), join(dir, 'one.yml'));
    assert.deepEqual([same.baseline, same.finding], ['same', null]);
    const changed = await runAriaCheck(await open(browser, `${site.origin}/aria?v=2`), join(dir, 'two.yml'), join(dir, 'one.yml'));
    assert.equal(changed.baseline, 'changed');
    assert.match(changed.finding!.detail, /button "Buy now".*button "Save"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test('text at 200%: a clipped button, a cut-off card and a sideways scroll are found; the clean page reports nothing', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const layoutSource = loadLayoutChecksSource(ui);
  const faults = await runTextZoomCheck(await open(browser, `${site.origin}/zoom-faults`, phone), { layoutSource });
  const kinds = new Set(faults.map((f) => f.kind));
  assert.ok(kinds.has('text-cut-vertical'), JSON.stringify(faults));
  assert.ok(kinds.has('page-scrolls-sideways'), JSON.stringify(faults));
  if (layoutSource) assert.ok(kinds.has('text-clipped'), `the clipped button: ${JSON.stringify(faults)}`);
  assert.ok(faults.every((f) => f.source === 'text200' && /^at 200% text:/.test(f.detail)));
  assert.deepEqual(await runTextZoomCheck(await open(browser, `${site.origin}/zoom-clean`, phone), { layoutSource }), []);
}));

test('a page that scrolls sideways is found, naming what runs off the edge, without the repo\'s layout checks; one that fits is not', { skip: missing, timeout: 60000 }, () => withSite(async (_s, _c, browser) => {
  const page = await (await browser.newContext({ viewport: { width: 320, height: 640 } })).newPage();
  await page.setContent('<p>Fits.</p><p id="total" style="width: 900px; white-space: nowrap">The values add up to 22.</p>');
  const found = await sidewaysFinding(page);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].kind, 'page-scrolls-sideways');
  assert.match(found[0].detail, /is 9\d\dpx wide in a 320px window; p#total runs off the right edge/);
  await page.setContent('<p>Fits.</p>');
  assert.deepEqual(await sidewaysFinding(page), []);
}));

test('time zone and language: a class time that follows the viewer is found; one in the studio\'s zone, in two locales, is not', { skip: missing, timeout: 60000 }, () => withSite(async (site, _c, browser) => {
  const us = { locale: 'en-US', timezoneId: 'America/Los_Angeles' };
  const gb = { locale: 'en-GB', timezoneId: 'Pacific/Auckland' };
  const text = async (path: string, context: Record<string, unknown>) => (await open(browser, `${site.origin}${path}`, context)).evaluate(() => document.body.innerText);

  const cleanUs = await text('/dates-clean', us);
  const cleanGb = await text('/dates-clean', gb);
  assert.match(cleanUs, /December 10, 2026/);
  assert.match(cleanGb, /10 December 2026/);
  assert.deepEqual(compareLocaleText(cleanUs, cleanGb), []);
  assert.deepEqual(scanDateText(cleanGb, 'en-GB'), []);

  const faultsUs = await text('/dates-faults', us);
  const faultsGb = await text('/dates-faults', gb);
  const found = [...compareLocaleText(faultsUs, faultsGb), ...scanDateText(faultsGb, 'en-GB')];
  const kinds = found.map((f) => f.kind);
  assert.ok(kinds.includes('time-moved'), JSON.stringify(found));
  assert.ok(kinds.includes('date-moved'), JSON.stringify(found));
  assert.ok(kinds.includes('date-order'), JSON.stringify(found));
}));

test('in the kit: the site-wide checks run at each step, reach the step\'s line, and the second studio\'s run is clean', { skip: missing, timeout: 240000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  const site = await startSelfTestSite();
  const out = mkdtempSync(join(tmpdir(), 'platform-kit-'));
  let open: { finish(): Promise<number> } | null = null;
  try {
    const desktop = (await loadSizes(ui)).filter((s) => s.name === 'desktop');
    const walk = await startWalkthrough({
      chromium, out, pause: 0, slowMo: 0, title: 'Platform self-test', clock: fromNoon(),
      contextOptions: { locale: 'en-GB', timezoneId: 'Pacific/Auckland' },
      checks: {
        uiFolder: ui, sizes: desktop, axe: false, layoutlens: false,
        baselines: { root: join(out, 'baselines'), repo: 'self-test', walkthrough: 'platform' },
        platform: { inlineStyle: true, theme, phrases: SELF_TEST_PHRASES, keyboard: true, text200: true, locale: 'en-GB' },
      },
    });
    open = walk;
    const page = await walk.newWindow('you');
    walk.part(page, 'A', 'The second studio');
    await walk.step(page, 'S1', 'Open the second studio\'s page.');
    await page.goto(`${site.origin}/platform-clean`);
    await walk.shot(page, 'clean');
    await walk.step(page, 'S2', 'Open the page with the platform faults.');
    await page.goto(`${site.origin}/platform-faults`);
    await walk.shot(page, 'faults');
    open = null;
    await walk.finish();

    const record = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
    const [clean, faults] = record.steps.map((s: any) => s.checks);
    assert.match(clean.line, /Findings: none\./, clean.line);
    assert.match(faults.line, /Findings: platform 5 \(.*inline-style.*\)/, faults.line);
    assert.deepEqual(faults.platform.map((f: any) => f.kind).sort(), ['inline-style', 'studio-phrase', 'theme-colour', 'theme-font-family', 'theme-font-weight']);
    assert.equal(faults.aria[0].baseline, 'new');
    assert.ok(existsSync(join(out, faults.aria[0].file)));
    assert.ok(existsSync(join(out, faults.text)));
  } finally {
    // A step that failed leaves the kit's browser open, and an open browser keeps this process running.
    await open?.finish().catch(() => undefined);
    await site.close();
    rmSync(out, { recursive: true, force: true });
  }
});

test('inParallel: never more than its limit at once, every item once, and the first failure is thrown', async () => {
  let running = 0;
  let most = 0;
  const seen: number[] = [];
  await inParallel([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 5));
    seen.push(n);
    running--;
  });
  assert.equal(most, 3);
  assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5, 6, 7]);
  await inParallel([], 3, async () => assert.fail('nothing to do'));
  await assert.rejects(inParallel([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error('two'); }), /two/);
});

test('captures taken four at once are the ones taken one by one: the same sizes in the same order, pictures and findings', { skip: missing, timeout: 180000 }, async () => {
  const { chromium, webkit } = await import(pathToFileURL(playwrightFile).href);
  const site = await startSelfTestSite();
  const browser = await chromium.launch();
  const sizes = await loadSizes(ui);
  const shoot = async (parallel: number): Promise<{ seconds: number; captures: any[] }> => {
    const out = mkdtempSync(join(tmpdir(), 'parallel-'));
    const checks = await createChecks({ out, chromium, webkit, uiFolder: ui, sizes, layoutlens: false, parallel });
    try {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${site.origin}/platform-faults`);
      const into: any = { captures: [], emails: [], slowPhone: [], live: [], unused: [] };
      const started = Date.now();
      await checks.checkShot({ page, stepId: 'P1', stepKey: 'P1' }, into);
      return { seconds: (Date.now() - started) / 1000, captures: into.captures.map((c: any) => ({ id: c.id, hash: c.hash, findings: c.findings.filter((f: any) => f.source !== 'speed') })) };
    } finally {
      await checks.close();
      rmSync(out, { recursive: true, force: true });
    }
  };
  try {
    const [four, one] = [await shoot(4), await shoot(1)];
    assert.deepEqual(four.captures.map((c) => c.id), captureMatrix(sizes).map((c) => c.id));
    assert.deepEqual(four.captures, one.captures);
    console.log(`${four.captures.length} captures: ${four.seconds.toFixed(1)} s four at once, ${one.seconds.toFixed(1)} s one by one`);
  } finally {
    await browser.close();
    await site.close();
  }
});

test('a bare picture the step opens gets one info finding and none of the page checks; a web page showing the same picture still gets them', { skip: missing, timeout: 120000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  // A 1x1 PNG, and a page that shows it with no language and no alt text.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const server = createServer((req, res) => {
    if (req.url === '/icon.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(png); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title>Icon</title></head><body><img src="/icon.png"></body></html>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const out = mkdtempSync(join(tmpdir(), 'bare-image-'));
  const browser = await chromium.launch();
  const sizes = (await loadSizes(ui)).filter((s) => s.name === 'desktop' || s.isPhone).slice(0, 2).map((s) => ({ ...s, webkit: false }));
  const checks = await createChecks({ out, chromium, uiFolder: ui, sizes, layoutlens: false });
  try {
    const shoot = async (path: string, stepKey: string) => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${origin}${path}`);
      const into: any = { captures: [], emails: [], slowPhone: [], live: [], unused: [] };
      await checks.checkShot({ page, stepId: stepKey, stepKey }, into);
      return into.captures.flatMap((c: any) => c.findings);
    };
    const bare = await shoot('/icon.png', 'E1');
    assert.ok(bare.length > 0);
    for (const f of bare) {
      assert.equal(f.kind, 'not-a-web-page', JSON.stringify(f));
      assert.equal(f.severity, 'info');
      assert.equal(f.detail, 'not a web page (image/png): checks skipped');
    }
    const page = await shoot('/', 'E2');
    assert.ok(page.some((f: any) => f.source === 'axe' && f.kind === 'image-alt'), JSON.stringify(page));
    assert.ok(!page.some((f: any) => f.kind === 'not-a-web-page'));
  } finally {
    await checks.close();
    await browser.close();
    server.close();
    rmSync(out, { recursive: true, force: true });
  }
});

test("the checks load a page again when the machine's network changed under it: each capture, the keyboard and text-size copies, the slow phone and an email's page; a network that keeps changing still shows", { skip: missing, timeout: 300000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightFile).href);
  // A page that is only right once its script has run: the heading says so, a spinner goes, and a block too wide for a phone goes.
  const pageHtml = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page</title><link rel="icon" href="data:,">'
    + '<style>.busy { width: 40px; height: 40px; border: 4px solid #0b3d91; } .wide { width: 1500px; height: 20px; background: #0b3d91; }</style></head>'
    + '<body><main><h1>Blank</h1><p>Words to read.</p><div id="busy" class="busy" role="progressbar" aria-label="Loading"></div><div id="wide" class="wide"></div><div id="soon" role="button">Soon</div></main><script src="/app.js"></script></body></html>';
  const mail = { ID: 'm1', Subject: 'Welcome', HTML: '<!doctype html><html lang="en"><head><title>Welcome</title></head><body><p>Welcome to the studio.</p></body></html>', Text: 'Welcome to the studio.' };
  const server = createServer((req, res) => {
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    const path = (req.url ?? '').split('?')[0];
    if (path === '/app.js') return send('text/javascript', 'document.querySelector("h1").textContent = "Loaded"; document.getElementById("busy").remove(); document.getElementById("wide").remove(); document.getElementById("soon").remove();');
    if (path === '/mail/api/v1/messages') return send('application/json', req.method === 'DELETE' ? '{}' : JSON.stringify({ total: 1, messages: [{ ID: mail.ID, Subject: mail.Subject }] }));
    if (path === '/mail/api/v1/message/m1') return send('application/json', JSON.stringify(mail));
    if (path === '/mail/view/m1.html') return send('text/html; charset=utf-8', mail.HTML);
    return send('text/html; charset=utf-8', pageHtml);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const sizes = (await loadSizes(ui)).filter((s) => s.name === 'desktop' || s.isPhone).slice(0, 2).map((s) => ({ ...s, webkit: false }));
  // What a screen reader is told of the page with its script: the step's ARIA baseline.
  const baselineRoot = mkdtempSync(join(tmpdir(), 'checks-network-baselines-'));
  const plain = await chromium.launch();
  try {
    const loaded = await plain.newPage();
    await loaded.goto(`${origin}/`);
    mkdirSync(join(baselineRoot, 'tools', 'network', 'N1'), { recursive: true });
    writeFileSync(join(baselineRoot, 'tools', 'network', 'N1', 'aria.yml'), await loaded.locator('body').ariaSnapshot());
  } finally {
    await plain.close();
  }
  const walkthrough = async (lose: (url: string) => boolean, withMail: boolean) => {
    const out = mkdtempSync(join(tmpdir(), 'checks-network-'));
    const lossy = losingRequests(chromium, lose);
    let open: { finish(): Promise<number> } | null = null;
    try {
      const walk = await startWalkthrough({
        chromium: lossy, out, pause: 0, slowMo: 0, clock: fromNoon(), networkWait: async () => undefined,
        checks: {
          // A short wait, not none: a page whose own load failed is still on its way to the browser's error page.
          uiFolder: ui, sizes, layoutlens: false, networkWait: () => new Promise((done) => setTimeout(done, 300)), platform: { keyboard: true, text200: true },
          baselines: { root: baselineRoot, repo: 'tools', walkthrough: 'network' },
          ...(withMail ? { mailpit: { web: `${origin}/mail` } } : {}),
        },
      });
      open = walk;
      const page = await walk.newWindow('you');
      walk.part(page, 'A');
      await walk.step(page, 'N1', 'Open the page.', { slowPhone: true });
      await page.goto(`${origin}/`);
      walk.expect('The heading reads "Loaded"', (await page.locator('h1').innerText()) === 'Loaded');
      await walk.shot(page, 'page');
      open = null;
      const code = await walk.finish();
      const record = JSON.parse(readFileSync(join(out, 'walkthrough.json'), 'utf8'));
      const checks = record.steps[0].checks;
      return {
        code, record, checks, lost: lossy.lost.map((url: string) => url.slice(origin.length)),
        aria: readFileSync(join(out, checks.aria[0].file), 'utf8'),
        text200: (checks.platform ?? []).filter((f: any) => f.source === 'text200'),
        keyboard: (checks.platform ?? []).filter((f: any) => f.source === 'keyboard').map((f: any) => f.kind),
        slowPhone: checks.slowPhone.map((f: any) => f.kind),
        emailShot: checks.emails[0]?.screenshot ? existsSync(join(out, checks.emails[0].screenshot)) : null,
        failedRequests: checks.captures.map((c: any) => c.findings.filter((f: any) => f.kind === 'request-failed').map((f: any) => f.detail)),
        everything: JSON.stringify([checks.live, checks.slowPhone, checks.platform, checks.captures.map((c: any) => c.findings)]),
      };
    } finally {
      await open?.finish().catch(() => undefined);
      rmSync(out, { recursive: true, force: true });
    }
  };
  try {
    // Every load of the page loses its script the first time: the window's own, each capture's, the keyboard and text-size copies' and
    // the slow phone's (they come one after another here, so every odd load is a first). The email's own page is lost once too.
    let loads = 0;
    let mailViews = 0;
    const again = await walkthrough((url) => {
      if (url === `${origin}/`) loads++;
      if (url.endsWith('/mail/view/m1.html')) return ++mailViews === 1;
      return url.endsWith('/app.js') && loads % 2 === 1;
    }, true);
    // The window, two captures, two copies and the slow phone: six pages, each loaded twice; and the email's.
    assert.deepEqual(again.lost, ['/app.js', '/app.js', '/app.js', '/app.js', '/app.js', '/mail/view/m1.html', '/app.js']);
    assert.deepEqual([again.code, again.record.networkChanged], [0, []]);
    assert.doesNotMatch(again.everything, /ERR_NETWORK_CHANGED/);
    assert.deepEqual(again.failedRequests, sizes.map(() => []));
    // Each was judged on the page with its script: what a screen reader is told, the text at 200%, the spinner, the email's picture.
    assert.match(again.aria, /Loaded/);
    assert.doesNotMatch(again.aria, /Blank|progressbar/);
    assert.deepEqual(again.text200, []);
    // The keyboard copy's first load, without its script, differed from the baseline and had a button no key reaches: none of it is kept.
    assert.deepEqual(again.checks.aria, [{ file: 'captures/N1/aria.yml', baseline: 'same' }]);
    assert.deepEqual(again.keyboard, []);
    assert.deepEqual(again.slowPhone, ['settled-after']);
    assert.equal(again.emailShot, true);

    // The script is lost every time after the window's own page has it: each gives up after three loads and is judged on what it got,
    // which is how every one of them was judged before (a blank heading, a spinner that never ends, a block off the phone's edge).
    let scripts = 0;
    const always = await walkthrough((url) => url.endsWith('/app.js') && ++scripts > 1, false);
    // Three loads each: the captures, the keyboard copy, the text-size copy (which has nothing to say of this page either way) and the slow phone.
    assert.equal(always.lost.length, 3 * (sizes.length + 3));
    assert.equal(always.failedRequests.length, sizes.length);
    for (const failed of always.failedRequests) {
      assert.equal(failed.length, 1, always.everything);
      assert.match(failed[0], /app\.js net::ERR_NETWORK_CHANGED \(the machine's network changed under the browser: not the page's doing\)/);
    }
    assert.match(always.aria, /Blank/);
    assert.deepEqual(always.checks.aria, [{ file: 'captures/N1/aria.yml', baseline: 'changed' }]);
    assert.deepEqual(always.keyboard, ['aria-changed', 'not-focusable']);
    assert.ok(always.slowPhone.includes('spinner-never-ends'), always.slowPhone.join());
    assert.deepEqual(always.record.networkChanged, []);   // the window's own page lost nothing
  } finally {
    server.close();
    rmSync(baselineRoot, { recursive: true, force: true });
  }
});

const html = (body: string) => `<!doctype html><html lang="en"><head><title>Page</title></head><body><main><h1>Page</h1>${body}</main></body></html>`;

/** A site on its own port: another port is another origin, as YouTube's is. */
async function servePages(pages: Record<string, () => string>) {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html(pages[req.url ?? '']?.() ?? ''));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${(server.address() as any).port}` };
}

const noAxe = missing || (existsSync(join(ui, 'node_modules', '@axe-core', 'playwright')) ? false : 'no @axe-core/playwright in the ui');

test('axe: a fault in another site\'s frame is information, at any depth; the same fault in the site\'s own frames, and a frame with no title, count', { skip: noAxe, timeout: 120000 }, async () => {
  const { chromium, webkit } = await import(pathToFileURL(playwrightFile).href);
  const player = await servePages({ '/embed': () => '<button id="play"></button><iframe id="ad" title="Ad" srcdoc="<button id=skip></button>"></iframe>' });
  const site = await servePages({
    '/own-form': () => '<button id="send"></button>',
    '/': () => `<button id="save"></button>
      <iframe id="player" title="Video" src="${player.origin}/embed"></iframe>
      <iframe id="untitled" src="${player.origin}/plain"></iframe>
      <iframe id="form" title="Form" src="/own-form"></iframe>
      <iframe id="note" title="Note" srcdoc="<button id=close></button>"></iframe>
      <div id="host"></div>
      <script>
        document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<iframe id="shadowed" title="Second video" src="${player.origin}/embed"></iframe>';
      </script>`,
  });
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await open(browser, `${site.origin}/`);
        const findings = await runAxe(page, ui);
        const names = findings.filter((f) => f.kind === 'button-name');
        const at = (info: boolean) => names.filter((f) => (f.severity === 'info') === info).map((f) => f.selector!.split(/[ ,]/).at(-1)).sort();
        assert.deepEqual(at(true), ['#play', '#play', '#skip', '#skip'], JSON.stringify(findings, null, 1));
        assert.deepEqual(at(false), ['#close', '#save', '#send'], JSON.stringify(findings, null, 1));
        assert.ok(names.filter((f) => f.severity === 'info').every((f) => f.detail.includes(player.origin)));
        assert.deepEqual(unexpectedFindings(findings).filter((f) => f.kind === 'frame-title').map((f) => f.selector), ['#untitled']);
      } finally {
        await browser.close();
      }
    }
  } finally {
    site.server.close();
    player.server.close();
  }
});

test('axe: tabindex="-1" on the site\'s own frame element counts, whatever site the frame shows; one inside another site\'s page is information', { skip: noAxe, timeout: 120000 }, async () => {
  const { chromium, webkit } = await import(pathToFileURL(playwrightFile).href);
  const frame = (id: string, src: string, more = '') => `<iframe id="${id}" title="${id}" width="400" height="300" src="${src}" ${more}></iframe>`;
  const player = await servePages({
    '/embed': () => '<button>Play</button>',
    '/around': () => frame('inner', '/embed'),
    '/theirs': () => frame('ad', '/embed', 'tabindex="-1"'),
  });
  const site = await servePages({
    '/own-form': () => '<button>Send</button>',
    '/': () => frame('player', `${player.origin}/embed`, 'tabindex="-1"')
      + frame('outer', `${player.origin}/around`, 'tabindex="-1"')
      + frame('form', '/own-form', 'tabindex="-1"')
      + frame('reachable', `${player.origin}/embed`)
      + frame('hasTheirs', `${player.origin}/theirs`),
  });
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await open(browser, `${site.origin}/`);
        const findings = (await runAxe(page, ui)).filter((f) => f.kind === 'frame-focusable-content');
        const at = (severity: string) => findings.filter((f) => f.severity === severity).map((f) => f.selector).sort();
        assert.deepEqual(at('error'), ['#form html', '#outer #inner html', '#player html'], JSON.stringify(findings, null, 1));
        assert.deepEqual(at('info'), ['#hasTheirs #ad html'], JSON.stringify(findings, null, 1));
      } finally {
        await browser.close();
      }
    }
  } finally {
    site.server.close();
    player.server.close();
  }
});
