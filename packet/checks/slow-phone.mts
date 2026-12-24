// The slow phone (plan 6b.4, D18 section 1): a checkout or booking step loaded at 390 px on a
// slow 4G connection with a slowed CPU, through Chrome's DevTools protocol (Chromium only).
//
// It never presses anything: a second press of Pay would charge twice. What it can see
// without pressing is whether a spinner never ends, whether the main action can already be
// pressed while the page is still loading its data, and whether the content jumps.
import { againOnNetworkChange } from './watch.mts';
import type { PageWatch } from './watch.mts';
import { LAYOUT_SHIFT_SCRIPT, layoutShiftFinding } from './page-checks.mts';
import type { Finding } from './findings.mts';

/** Chrome DevTools' "Slow 4G" (1.6 Mbit/s down, 750 kbit/s up, 150 ms round trip), and a 4x slower CPU. */
export const SLOW_PHONE = Object.freeze({
  width: 390, height: 844, deviceScaleFactor: 3,
  network: { offline: false, latency: 150, downloadThroughput: Math.round(1.6 * 1000 * 1000 / 8 * 0.9), uploadThroughput: Math.round(750 * 1000 / 8 * 0.9) },
  cpuSlowdown: 4,
  /** How long a spinner may stay up after the page has loaded before it is called stuck. */
  stuckAfterMs: 12000,
  sampleMs: 250,
  maxMs: 30000,
});

export interface SlowPhoneSample { t: number; spinners: number; actionEnabled: boolean; pending: number }

const SPINNERS = 'mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], .inline-spinner, .section-loading, .loading-container, [aria-busy="true"]';
const ACTIONS = '[data-primary-action], button[type="submit"], app-sticky-action-bar button, .mat-mdc-unelevated-button, .mat-mdc-raised-button';

/** In the page: how many spinners show, and whether a main action is enabled. */
export function sampleLoading(selectors: { spinners: string; actions: string }): { spinners: number; actionEnabled: boolean } {
  const shown = (element: Element): boolean => {
    for (let c: Element | null = element; c; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const spinners = Array.from(document.querySelectorAll(selectors.spinners)).filter(shown).length;
  const actionEnabled = Array.from(document.querySelectorAll(selectors.actions)).some((b) => shown(b) && !(b as HTMLButtonElement).disabled && b.getAttribute('aria-disabled') !== 'true');
  return { spinners, actionEnabled };
}

/** Pure: what the samples say. A spinner still up at the end (after stuckAfterMs) is stuck; an action enabled while requests are pending can be pressed too early. */
export function judgeSamples(samples: SlowPhoneSample[], settledAtMs: number | null, limits = { stuckAfterMs: SLOW_PHONE.stuckAfterMs }): Finding[] {
  const findings: Finding[] = [];
  const last = samples[samples.length - 1];
  if (last && last.spinners > 0 && last.t >= limits.stuckAfterMs) {
    findings.push({ source: 'slow-phone', kind: 'spinner-never-ends', severity: 'error', detail: `${last.spinners} spinner${last.spinners === 1 ? ' is' : 's are'} still showing after ${Math.round(last.t / 1000)} s on a slow connection` });
  }
  const early = samples.find((s) => s.actionEnabled && s.pending > 0);
  if (early) {
    findings.push({ source: 'slow-phone', kind: 'action-enabled-while-loading', severity: 'warning', detail: `the main action could be pressed at ${early.t} ms, with ${early.pending} request${early.pending === 1 ? '' : 's'} still loading` });
  }
  if (settledAtMs !== null) {
    findings.push({ source: 'slow-phone', kind: 'settled-after', severity: 'info', detail: `the page took ${(settledAtMs / 1000).toFixed(1)} s to settle on slow 4G` });
  } else {
    findings.push({ source: 'slow-phone', kind: 'never-settled', severity: 'warning', detail: `the page was still loading after ${SLOW_PHONE.maxMs / 1000} s on slow 4G` });
  }
  return findings;
}

/** Loads `url` as a signed-in copy of `sourcePage` on the slow phone, and reports. */
export async function runSlowPhone(chromium: any, sourcePage: any, url: string, options: { settle?: (page: any) => Promise<void> } = {}): Promise<Finding[]> {
  const storageState = await sourcePage.context().storageState();
  const browser = await chromium.launch();
  try {
    // Loaded again when the machine's network changed under it: a request it dropped would read as a page that never settles.
    return await againOnNetworkChange((watching) => slowPhoneOnce(browser, storageState, url, options, watching));
  } finally {
    await browser.close();
  }
}

async function slowPhoneOnce(browser: any, storageState: any, url: string, options: { settle?: (page: any) => Promise<void> }, watching: (page: any) => PageWatch): Promise<Finding[]> {
  const context = await browser.newContext({
    viewport: { width: SLOW_PHONE.width, height: SLOW_PHONE.height }, deviceScaleFactor: SLOW_PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, storageState,
  });
  await context.addInitScript(LAYOUT_SHIFT_SCRIPT);
  const page = await context.newPage();
  const watch = watching(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', SLOW_PHONE.network);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOW_PHONE.cpuSlowdown });
  const started = Date.now();
  const samples: SlowPhoneSample[] = [];
  const navigation = page.goto(url, { waitUntil: 'load', timeout: SLOW_PHONE.maxMs }).catch(() => undefined);
  let settledAt: number | null = null;
  let quietSince: number | null = null;
  while (Date.now() - started < SLOW_PHONE.maxMs) {
    await page.waitForTimeout(SLOW_PHONE.sampleMs);
    const t = Date.now() - started;
    const now = await page.evaluate(sampleLoading, { spinners: SPINNERS, actions: ACTIONS }).catch(() => ({ spinners: 0, actionEnabled: false }));
    samples.push({ t, spinners: now.spinners, actionEnabled: now.actionEnabled, pending: watch.pending });
    const loaded = await page.evaluate(() => document.readyState === 'complete').catch(() => false);
    if (loaded && watch.pending === 0 && now.spinners === 0) {
      quietSince ??= t;
      if (t - quietSince >= 1000) { settledAt = quietSince; break; }
    } else {
      quietSince = null;
    }
    // A spinner that outlives the limit is judged without waiting out the full time.
    if (t >= SLOW_PHONE.stuckAfterMs + 2000 && now.spinners > 0) break;
  }
  await navigation;
  const findings = judgeSamples(samples, settledAt);
  if (options.settle) await options.settle(page);
  const shift = await layoutShiftFinding(page);
  if (shift) findings.push({ ...shift, source: 'slow-phone', detail: `${shift.detail} (slow 4G)` });
  await context.close();
  return findings;
}
