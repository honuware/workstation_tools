// The live site, read-only (plan 6d.3, D19.4.1; OQ-35 A: the one thing a night script may do to
// production). Signed out, GET requests only, to the public pages in config.json (about 20), plus
// /sitemap.xml and /robots.txt. It checks that:
//   - every page is up (answers below 400, within the timeout);
//   - the console has no errors (console errors, uncaught exceptions) and no request failed or got a
//     4xx/5xx answer while a page loaded;
//   - the certificate is trusted and isn't about to expire (fails under `certificateWarnDays`, 21);
//   - the sitemap is valid: XML, the sitemaps.org namespace, absolute https addresses on the site's
//     host, no repeats, valid dates, every page in the config listed.
//
//   node --no-warnings --experimental-strip-types checks/live-site/live-site.mts [--config <file>] [--origin <url>] [--json <file>] [--playwright <file url>]
//
// Output: ONE line on stdout, the Night report's result form (workflow\templates\sections\night-report.md):
//   passed: 17 pages, 0 console errors, 0 failed requests, certificate expires in 71 days, sitemap valid.
//   failed: 2 of 17 pages down (/about 503, /blog timed out), ...
// Exit 0 passed, 1 failed, 2 usage. The detail goes to --json.
//
// What it never does: a request that isn't a GET (the browser's are aborted; the script makes no other),
// a request to this origin outside the pages, the sitemap and robots.txt for the script's own fetches,
// signing in, or any /api/ address of its own. (The pages' own scripts call /api/ GETs, like site_info,
// while they load: that is the page loading. The guard in plan 7.4 has to allow those, or the pages
// can't be looked at in a browser.) Playwright comes from knottyyoga's ui, as the walkthrough kit's does.
import { reposFolder } from '../../core/src/owner.ts';
import { requirePack } from '../../core/src/packs.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:tls';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface LiveSiteConfig {
  origin: string;
  pages: string[];
  sitemap: string;
  robots: string;
  certificateWarnDays: number;
  timeoutMs: number;
  /** Pages that are public but deliberately not in the sitemap (inSitemap false). */
  notInSitemap?: string[];
  /** Answers the pages' own scripts get on purpose when signed out: "GET /api/me 401" (a path, or a path prefix ending in *). */
  expectedResponses?: string[];
}

export const DEFAULT_CONFIG = join(dirname(fileURLToPath(import.meta.url)), 'config.json');
/** The site whose packages this borrows: Playwright, and the pages' own look. */
export const productUi = (): string => join(reposFolder(), 'knottyyoga', 'ui').replace(/\\/g, '/');

export function readConfig(file: string = DEFAULT_CONFIG): LiveSiteConfig {
  const c = JSON.parse(readFileSync(file, 'utf8'));
  for (const key of ['origin', 'pages', 'sitemap', 'robots']) if (!c[key]) throw new Error(`${file} has no '${key}'.`);
  return { certificateWarnDays: 21, timeoutMs: 30000, ...c, origin: String(c.origin).replace(/\/+$/, '') };
}

// ---------------------------------------------------------------- the guard

/** The script's own requests: a GET to the origin, for a listed page, the sitemap or robots.txt, and nothing else. */
export function isOwnRequestAllowed(config: LiveSiteConfig, method: string, url: string): boolean {
  if (method.toUpperCase() !== 'GET') return false;
  let target: URL;
  try { target = new URL(url); } catch { return false; }
  if (target.origin !== new URL(config.origin).origin) return false;
  return [...config.pages, config.sitemap, config.robots].includes(target.pathname) && !target.search;
}

/** Whether a response is one the config says to expect (a signed-out visitor's /api/me answers 401). */
export function isExpectedResponse(config: LiveSiteConfig, method: string, url: string, status: number): boolean {
  let path: string;
  try { path = new URL(url).pathname; } catch { return false; }
  return (config.expectedResponses ?? []).some((e) => {
    const m = /^(\w+) (\S+) (\d+)$/.exec(e);
    if (!m || m[1] !== method.toUpperCase() || Number(m[3]) !== status) return false;
    return m[2].endsWith("*") ? path.startsWith(m[2].slice(0, -1)) : path === m[2];
  });
}

/** What the page's own scripts and assets may ask for in the browser: a GET, and nothing else. */
export function isBrowserRequestAllowed(method: string): boolean {
  return method.toUpperCase() === 'GET';
}

// ---------------------------------------------------------------- the certificate

export interface CertificateResult { daysLeft: number | null; validTo: string; trusted: boolean; problem?: string; skipped?: boolean }

export function daysUntil(validTo: string | Date, now: Date = new Date()): number {
  return Math.floor((new Date(validTo).getTime() - now.getTime()) / 86400000);
}

export function readCertificate(origin: string, timeoutMs = 15000, now: Date = new Date()): Promise<CertificateResult> {
  const url = new URL(origin);
  if (url.protocol !== 'https:') return Promise.resolve({ daysLeft: null, validTo: '', trusted: true, skipped: true });
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname, port: Number(url.port || 443), servername: url.hostname, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = socket.getPeerCertificate();
      const result: CertificateResult = {
        daysLeft: cert?.valid_to ? daysUntil(cert.valid_to, now) : null, validTo: cert?.valid_to ?? '',
        trusted: socket.authorized, problem: socket.authorized ? undefined : String(socket.authorizationError),
      };
      socket.end();
      resolve(result);
    });
    socket.on('error', (error) => resolve({ daysLeft: null, validTo: '', trusted: false, problem: error.message }));
    socket.on('timeout', () => { socket.destroy(); resolve({ daysLeft: null, validTo: '', trusted: false, problem: 'the TLS handshake timed out' }); });
  });
}

export function certificateProblem(cert: CertificateResult, warnDays: number): string | null {
  if (cert.skipped) return null;
  if (!cert.trusted) return `certificate not trusted (${cert.problem})`;
  if (cert.daysLeft === null) return 'certificate has no expiry date';
  if (cert.daysLeft < 0) return `certificate expired ${-cert.daysLeft} days ago`;
  if (cert.daysLeft < warnDays) return `certificate expires in ${cert.daysLeft} days (under ${warnDays})`;
  return null;
}

// ---------------------------------------------------------------- the sitemap

export interface SitemapResult { valid: boolean; entries: number; problems: string[] }

const W3C_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

export function validateSitemap(xml: string, config: LiveSiteConfig, contentType = 'application/xml'): SitemapResult {
  const problems: string[] = [];
  if (!/xml/i.test(contentType)) problems.push(`served as ${contentType || 'no content type'}, not XML`);
  if (!/<urlset\b[^>]*xmlns\s*=\s*["']http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["']/.test(xml)) problems.push('no <urlset> in the sitemaps.org namespace');
  const locs = [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  if (!locs.length) problems.push('no <loc> entries');
  if (locs.length > 50000) problems.push(`${locs.length} entries (a sitemap holds 50000 at most)`);
  const host = new URL(config.origin).host;
  const seen = new Set<string>();
  const badAddress: string[] = [];
  const wrongHost = new Set<string>();
  const paths = new Set<string>();
  for (const loc of locs) {
    let url: URL | null = null;
    try { url = new URL(loc); } catch { /* reported below */ }
    if (!url || !/^https?:$/.test(url.protocol)) { badAddress.push(loc); continue; }
    if (url.host !== host) wrongHost.add(url.host);
    paths.add(url.pathname);
    if (seen.has(loc)) problems.push(`${loc} is listed twice`);
    seen.add(loc);
  }
  if (badAddress.length) problems.push(`${badAddress.length} entries aren't absolute addresses (${badAddress.slice(0, 2).join(', ')})`);
  if (wrongHost.size) problems.push(`entries on ${[...wrongHost].join(', ')}, not ${host}`);
  for (const m of xml.matchAll(/<lastmod>\s*([^<]*?)\s*<\/lastmod>/g)) {
    if (!W3C_DATE.test(m[1]) || Number.isNaN(Date.parse(m[1]))) { problems.push(`lastmod "${m[1]}" isn't a W3C date`); break; }
  }
  const missing = config.pages.filter((p) => !(config.notInSitemap ?? []).includes(p) && !paths.has(p));
  if (missing.length) problems.push(`${missing.length} listed page${missing.length === 1 ? '' : 's'} not in the sitemap (${missing.slice(0, 3).join(', ')})`);
  return { valid: problems.length === 0, entries: locs.length, problems };
}

// ---------------------------------------------------------------- the pages

export interface PageResult { path: string; status: number | null; ms: number; problem?: string }
export interface BrowserProblem { page: string; kind: 'console-error' | 'uncaught-exception' | 'failed-request' | 'bad-response'; text: string }

export interface LiveSiteResult {
  ok: boolean;
  line: string;
  origin: string;
  pages: PageResult[];
  browserProblems: BrowserProblem[];
  blockedRequests: string[];
  certificate: CertificateResult;
  sitemap: SitemapResult | { valid: false; entries: 0; problems: string[] };
  robots: { status: number | null };
}

/** The Night report's result: what ran, then what failed. Pure. */
export function summarize(config: LiveSiteConfig, parts: Pick<LiveSiteResult, 'pages' | 'browserProblems' | 'certificate' | 'sitemap' | 'robots'>): { ok: boolean; line: string } {
  const down = parts.pages.filter((p) => p.problem);
  const consoleErrors = parts.browserProblems.filter((b) => b.kind === 'console-error' || b.kind === 'uncaught-exception');
  const failedRequests = parts.browserProblems.filter((b) => b.kind === 'failed-request' || b.kind === 'bad-response');
  const certProblem = certificateProblem(parts.certificate, config.certificateWarnDays);
  const bits: string[] = [];
  bits.push(down.length ? `${down.length} of ${parts.pages.length} pages down (${down.slice(0, 3).map((p) => `${p.path} ${p.problem}`).join(', ')}${down.length > 3 ? ', ...' : ''})` : `${parts.pages.length} pages`);
  bits.push(`${consoleErrors.length} console error${consoleErrors.length === 1 ? '' : 's'}${consoleErrors.length ? ` (${consoleErrors[0].page}: ${consoleErrors[0].text.slice(0, 80)})` : ''}`);
  bits.push(`${failedRequests.length} failed request${failedRequests.length === 1 ? '' : 's'}${failedRequests.length ? ` (${failedRequests[0].text.slice(0, 80)})` : ''}`);
  bits.push(certProblem ?? (parts.certificate.skipped ? 'certificate not checked (not https)' : `certificate expires in ${parts.certificate.daysLeft} days`));
  bits.push(parts.sitemap.valid ? 'sitemap valid' : `sitemap invalid (${parts.sitemap.problems.slice(0, 2).join('; ')})`);
  if (parts.robots.status !== 200) bits.push(`robots.txt answered ${parts.robots.status ?? 'nothing'}`);
  const ok = !down.length && !consoleErrors.length && !failedRequests.length && !certProblem && parts.sitemap.valid && parts.robots.status === 200;
  return { ok, line: `${ok ? 'passed' : 'failed'}: ${bits.join(', ')}.` };
}

async function getText(config: LiveSiteConfig, path: string): Promise<{ status: number | null; body: string; contentType: string; problem?: string; ms: number }> {
  const url = config.origin + path;
  if (!isOwnRequestAllowed(config, 'GET', url)) throw new Error(`Refusing GET ${url}: not one of the listed pages.`);
  const started = Date.now();
  try {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(config.timeoutMs), headers: { 'user-agent': 'workstation-live-site-check' } });
    return { status: response.status, body: await response.text(), contentType: response.headers.get('content-type') ?? '', ms: Date.now() - started };
  } catch (error) {
    const timedOut = (error as Error)?.name === 'TimeoutError';
    return { status: null, body: '', contentType: '', ms: Date.now() - started, problem: timedOut ? 'timed out' : String((error as Error)?.message ?? error) };
  }
}

export async function runLiveSite(config: LiveSiteConfig, options: { chromium: any; now?: Date }): Promise<LiveSiteResult> {
  const certificate = await readCertificate(config.origin, 15000, options.now);

  const sitemapResponse = await getText(config, config.sitemap);
  const sitemap = sitemapResponse.status === 200
    ? validateSitemap(sitemapResponse.body, config, sitemapResponse.contentType)
    : { valid: false as const, entries: 0 as const, problems: [`${config.sitemap} ${sitemapResponse.problem ?? `answered ${sitemapResponse.status}`}`] };
  const robots = { status: (await getText(config, config.robots)).status };

  const pages: PageResult[] = [];
  const browserProblems: BrowserProblem[] = [];
  const blockedRequests: string[] = [];
  const browser = await options.chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // GET only: a request of any other kind is aborted before it leaves, and noted.
    await context.route('**/*', (route: any) => {
      const request = route.request();
      if (isBrowserRequestAllowed(request.method())) return route.continue();
      blockedRequests.push(`${request.method()} ${request.url()}`);
      return route.abort('blockedbyclient');
    });
    for (const path of config.pages) {
      const url = config.origin + path;
      if (!isOwnRequestAllowed(config, 'GET', url)) throw new Error(`Refusing GET ${url}: not one of the listed pages.`);
      const page = await context.newPage();
      page.on('console', (m: any) => { if (m.type() === 'error' && !/ERR_BLOCKED_BY_CLIENT|^Failed to load resource/.test(m.text())) browserProblems.push({ page: path, kind: 'console-error', text: m.text() }); });
      page.on('pageerror', (e: any) => browserProblems.push({ page: path, kind: 'uncaught-exception', text: String(e?.message ?? e) }));
      page.on('requestfailed', (r: any) => { if (!/ERR_BLOCKED_BY_CLIENT/.test(r.failure()?.errorText ?? '')) browserProblems.push({ page: path, kind: 'failed-request', text: `${r.method()} ${r.url()}: ${r.failure()?.errorText}` }); });
      page.on('response', (r: any) => {
        if (r.status() >= 400 && !/\/favicon\.ico$/.test(r.url()) && !isExpectedResponse(config, r.request().method(), r.url(), r.status())) browserProblems.push({ page: path, kind: 'bad-response', text: `${r.request().method()} ${r.url()} answered ${r.status()}` });
      });
      const started = Date.now();
      try {
        const response = await page.goto(url, { waitUntil: 'networkidle', timeout: config.timeoutMs });
        const status = response?.status() ?? null;
        pages.push({ path, status, ms: Date.now() - started, problem: status === null ? 'no answer' : status >= 400 ? String(status) : undefined });
      } catch (error) {
        const timedOut = /timeout/i.test(String((error as Error)?.message));
        pages.push({ path, status: null, ms: Date.now() - started, problem: timedOut ? 'timed out' : 'did not load' });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  const { ok, line } = summarize(config, { pages, browserProblems, certificate, sitemap, robots });
  return { ok, line, origin: config.origin, pages, browserProblems, blockedRequests, certificate, sitemap, robots };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  requirePack('studio-checks', 'checks\\live-site');
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  try {
    const config = readConfig(arg('--config'));
    if (arg('--origin')) config.origin = arg('--origin')!.replace(/\/+$/, '');
    const playwright = arg('--playwright') ?? pathToFileURL(join(productUi(), 'node_modules', 'playwright', 'index.mjs')).href;
    const { chromium } = await import(playwright);
    const result = await runLiveSite(config, { chromium });
    if (arg('--json')) writeFileSync(arg('--json')!, JSON.stringify(result, null, 2));
    console.log(result.line);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.log(`failed: the check crashed: ${String((error as Error)?.message ?? error).split('\n')[0]}`);
    process.exit(2);
  }
}
