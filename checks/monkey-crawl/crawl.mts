// The monkey crawl (plan N2, 6b.5): a Playwright script that goes through the site clicking
// everything, fills forms with bad input, and makes some answers slow or failing. It finds console
// errors, uncaught exceptions, server errors, blank pages and pages with no way onward.
// The pure parts (what counts as a finding) are exported and tested; `crawl` drives a browser.

export const BAD_INPUTS = [
  '', ' ', '0', '-1', '99999999999999999999', '1e999', 'NaN', 'a'.repeat(5000), '\' OR 1=1 --', '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>',
  '{placeholder}', '${7*7}', '𝒳𝒴𝒵🔥🔥', 'שלום עולם', '‮evil', 'a@b', 'not an email', '../../etc/passwd', '%00', 'Robert\'); DROP TABLE students;--',
];

export function badInput(type: string, index: number): string {
  if (type === 'number' || type === 'range') return ['-1', '0', '99999999999999999999', '1e308', '0.0000001'][index % 5];
  if (type === 'email') return ['a@b', 'x@', '@y.z', 'a'.repeat(300) + '@b.com', '"><script>@x.y'][index % 5];
  if (type === 'date' || type === 'datetime-local') return ['0001-01-01', '9999-12-31', '2026-02-30'][index % 3];
  if (type === 'time') return ['00:00', '23:59', '24:61'][index % 3];
  if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'submit' || type === 'button' || type === 'hidden') return '';
  return BAD_INPUTS[index % BAD_INPUTS.length];
}

/** mulberry32: a small seeded generator, so a crawl can be replayed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Chaos = 'fail' | 'slow' | undefined;

/** Some answers slow (3 in 20), some failing (1 in 20), never the page itself or its files. */
export function chaosFor(url: string, random: () => number, enabled = true): Chaos {
  if (!enabled || !/\/api\//.test(url)) return undefined;
  const roll = random();
  if (roll < 0.05) return 'fail';
  if (roll < 0.20) return 'slow';
  return undefined;
}

export interface ConsoleEvent { text: string; url: string }

/** The app asks who is signed in on every page; for a signed-out visitor the answer is 401 and Chrome logs it. Not a finding. */
export function isExpectedUnauthorized(text: string, resource: string): boolean {
  return /status of 401/.test(text) && /^\/api\/(me|remember)(\?|$)/.test(resource);
}

/** A console error caused only by a response the crawl itself broke is the app being told off, not a finding. */
export function isChaosNoise(event: ConsoleEvent, chaosUrls: Set<string>): boolean {
  if (/Failed to load resource/.test(event.text)) return [...chaosUrls].some((url) => event.text.includes(url) || event.text.includes('503') || event.text.includes('500'));
  return false;
}

export function isBlank(visibleText: string, interactiveElements: number): boolean {
  return visibleText.trim().length < 20 && interactiveElements === 0;
}

export interface PageLook { text: string; links: string[]; buttons: number }

/**
 * Looks at the page, and while it's blank looks again until it isn't or `limitMs` has passed. The app draws nothing until
 * its start-up sign-in check ends, and asks again a second after an answer the crawl made fail: the network is quiet in
 * between, so the first look can come before the page is drawn (every night from 12/26 to 12/30, on another page each
 * time). A page that stays blank is still a finding.
 */
export async function lookOnceDrawn(look: () => Promise<PageLook>, origin: string, wait: (ms: number) => Promise<void>, limitMs = 10_000, stepMs = 500): Promise<PageLook> {
  let seen = await look();
  for (let waited = 0; waited < limitMs && isBlank(seen.text, sameSiteLinks(seen.links, origin).length + seen.buttons); waited += stepMs) {
    await wait(stepMs);
    seen = await look();
  }
  return seen;
}

/** A page with nothing to click that goes anywhere else: no links, and (apart from the browser's back) no way on. */
export function isDeadEnd(linksToOtherPages: number, buttons: number): boolean {
  return linksToOtherPages === 0 && buttons === 0;
}

export const SKIPPED_CLICKS = /sign.?out|log.?out|delete account|deactivate/i;

export function sameSiteLinks(hrefs: string[], origin: string): string[] {
  const found = new Set<string>();
  for (const href of hrefs) {
    try {
      const url = new URL(href, origin);
      if (url.origin !== origin) continue;
      if (/^\/(api\/|sitemap\.xml|robots\.txt|assets\/)/.test(url.pathname) || /\.(png|jpe?g|webp|svg|ico|css|js|pdf|ics)$/i.test(url.pathname)) continue;
      found.add(url.pathname + url.search);
    } catch { /* not a URL */ }
  }
  return [...found];
}

export interface CrawlFinding { kind: 'console error' | 'uncaught exception' | 'server error' | 'blank page' | 'dead end' | 'failed to load'; page: string; detail: string }

export interface CrawlReport { persona: string; pages: string[]; actions: number; findings: CrawlFinding[]; chaosInjected: number }

export interface CrawlOptions {
  persona: string;
  baseUrl: string;
  cookies?: { name: string; value: string; url: string }[];
  seed: number;
  maxPages: number;
  maxClicksPerPage: number;
  budgetMs: number;
  chaos: boolean;
  start: string[];
}

// The driver. `playwright` is the repo's own Playwright module (a repo under test supplies it).
export async function crawl(playwright: { chromium: { launch: (o: object) => Promise<any> } }, options: CrawlOptions): Promise<CrawlReport> {
  const random = seededRandom(options.seed);
  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  if (options.cookies?.length) await context.addCookies(options.cookies);
  const origin = new URL(options.baseUrl).origin;
  const findings: CrawlFinding[] = [];
  const seenFinding = new Set<string>();
  const chaosUrls = new Set<string>();
  let chaosInjected = 0;
  const note = (finding: CrawlFinding) => {
    const key = `${finding.kind}|${finding.page}|${finding.detail}`;
    if (!seenFinding.has(key)) { seenFinding.add(key); findings.push(finding); }
  };

  await context.route('**/api/**', async (route: any) => {
    const url = route.request().url();
    const chaos = chaosFor(url, random, options.chaos);
    if (chaos === 'fail') { chaosInjected++; chaosUrls.add(url); await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"chaos"}' }); return; }
    if (chaos === 'slow') { chaosInjected++; await new Promise((resolve) => setTimeout(resolve, 3000)); }
    await route.continue();
  });

  const queue = [...options.start];
  const visited: string[] = [];
  const done = new Set<string>();
  const deadline = Date.now() + options.budgetMs;
  let actions = 0;
  const page = await context.newPage();
  let current = '';
  page.on('console', (message: any) => {
    if (message.type() !== 'error') return;
    const event = { text: message.text(), url: current };
    if (!isChaosNoise(event, chaosUrls)) {
      const resource = /Failed to load resource/.test(event.text) ? String(message.location?.()?.url ?? '').replace(origin, '') : '';
      if (isExpectedUnauthorized(event.text, resource)) return;
      note({ kind: 'console error', page: current, detail: `${event.text.slice(0, 160)}${resource ? ` [${resource.slice(0, 120)}]` : ''}` });
    }
  });
  page.on('pageerror', (error: Error) => note({ kind: 'uncaught exception', page: current, detail: String(error.message).slice(0, 200) }));
  page.on('response', (response: any) => {
    const url: string = response.url();
    if (response.status() >= 500 && !chaosUrls.has(url)) note({ kind: 'server error', page: current, detail: `${response.request().method()} ${url.replace(origin, '')} answered ${response.status()}` });
  });
  page.on('requestfailed', (request: any) => {
    const failure = request.failure()?.errorText ?? '';
    if (/ERR_ABORTED/.test(failure)) return;
    note({ kind: 'failed to load', page: current, detail: `${request.method()} ${request.url().replace(origin, '')}: ${failure}` });
  });

  while (queue.length && visited.length < options.maxPages && Date.now() < deadline) {
    const path = queue.shift() as string;
    if (done.has(path)) continue;
    done.add(path);
    current = path;
    try {
      await page.goto(origin + path, { waitUntil: 'networkidle', timeout: 15000 });
    } catch (error) {
      note({ kind: 'failed to load', page: path, detail: String((error as Error).message).split('\n')[0] });
      continue;
    }
    visited.push(path);
    const look = (): Promise<PageLook> => page.evaluate(() => {
      const visible = (element: Element) => { const box = element.getBoundingClientRect(); const style = getComputedStyle(element); return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
      const links = [...document.querySelectorAll('a[href]')].filter(visible).map((a) => (a as HTMLAnchorElement).href);
      const buttons = [...document.querySelectorAll('button, [role=button], input[type=submit]')].filter(visible).length;
      return { text: document.body?.innerText ?? '', links, buttons };
    });
    const probe = await lookOnceDrawn(look, origin, (ms) => page.waitForTimeout(ms));
    const onward = sameSiteLinks(probe.links, origin);
    if (isBlank(probe.text, onward.length + probe.buttons)) note({ kind: 'blank page', page: path, detail: `${probe.text.trim().length} characters of text, nothing to click` });
    else if (isDeadEnd(onward.filter((link) => link !== path).length, probe.buttons)) note({ kind: 'dead end', page: path, detail: 'no links to other pages and no buttons' });
    for (const link of onward) if (!done.has(link)) queue.push(link);

    // Bad input in every field, then the form's own button.
    const fields = page.locator('input:visible, textarea:visible');
    const fieldCount = Math.min(await fields.count(), 12);
    for (let index = 0; index < fieldCount; index++) {
      const field = fields.nth(index);
      const type = (await field.getAttribute('type')) ?? 'text';
      const value = badInput(type, Math.floor(random() * 100));
      if (value === '') continue;
      try { await field.fill(value, { timeout: 1500 }); actions++; } catch { /* a field the page took away */ }
    }
    const buttons = page.locator('button:visible:not([disabled]), [role=button]:visible, input[type=submit]:visible');
    const buttonCount = Math.min(await buttons.count(), options.maxClicksPerPage);
    for (let index = 0; index < buttonCount && Date.now() < deadline; index++) {
      const button = buttons.nth(index);
      const label = ((await button.innerText({ timeout: 1000 }).catch(() => '')) || (await button.getAttribute('aria-label').catch(() => '')) || '').trim();
      if (SKIPPED_CLICKS.test(label)) continue;
      try { await button.click({ timeout: 1500, noWaitAfter: true }); actions++; } catch { continue; }
      await page.waitForTimeout(250);
      const where = new URL(page.url());
      if (where.origin === origin && where.pathname + where.search !== path) {
        const next = where.pathname + where.search;
        if (!done.has(next)) queue.push(next);
        await page.goto(origin + path, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => undefined);
      } else {
        await page.keyboard.press('Escape').catch(() => undefined);
      }
    }
  }
  await browser.close();
  return { persona: options.persona, pages: visited, actions, findings, chaosInjected };
}

export function describeReport(reports: CrawlReport[]): string {
  const pages = reports.reduce((sum, report) => sum + report.pages.length, 0);
  const count = (kind: CrawlFinding['kind']) => reports.reduce((sum, report) => sum + report.findings.filter((finding) => finding.kind === kind).length, 0);
  const total = reports.reduce((sum, report) => sum + report.findings.length, 0);
  const parts = [`${pages} pages crawled as ${reports.map((report) => report.persona).join(', ')}`];
  parts.push(`${count('console error')} console errors`, `${count('uncaught exception')} uncaught exceptions`, `${count('server error')} server errors`, `${count('blank page')} blank pages`, `${count('dead end')} dead ends`);
  const loads = count('failed to load');
  if (loads) parts.push(`${loads} failed loads`);
  return total ? parts.join(', ') : `${parts.join(', ')}`;
}
