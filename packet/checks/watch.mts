// Watches one page for errors and slow requests (plan 6b.4: Errors, Speed).
//
// Console errors, uncaught exceptions, failed requests (a network failure, or a 4xx answer)
// and server errors (5xx), plus every request slower than a second, which is listed and
// never fails. Chrome also writes "Failed to load resource: ... 500" to the console for a
// bad answer; that line is the same fact as the response, so it isn't counted twice.
//
// Taking a screenshot, Playwright puts a stylesheet of its own into every frame. A frame from
// another site with its own Content-Security-Policy (Square's card form) refuses it, and WebKit
// says so on the console: "Refused to apply a stylesheet because its hash, its nonce, or
// 'unsafe-inline' appears in neither...". That is the tool, not the page (B3, 12/20), so a
// refusal like that from another site's frame, while a screenshot is taken, is listed as info
// and doesn't count. The same refusal from the page's own site, or outside a screenshot, still does.
import type { Finding } from './findings.mts';

export const SLOW_REQUEST_MS = 1000;
/** How long after a screenshot a refusal of its stylesheet may still arrive on the console. */
export const SHOT_GRACE_MS = 1000;
const STYLE_REFUSAL = /^Refused to apply a stylesheet because its hash, its nonce, or .unsafe-inline. appears in neither/;

/**
 * Chromium drops every request in flight with this when the machine's network changes, and a container starting or
 * stopping for another slot's work changes it (12/23: several items' walkthrough runs were done again for it). The page then lacks a
 * script or an answer through no fault of its own, so whatever loaded it is loaded again.
 */
export const NETWORK_CHANGED = /ERR_NETWORK_CHANGED/;
export const NETWORK_CHANGE_TRIES = 3;
const NETWORK_CHANGE_NOTE = "the machine's network changed under the browser: not the page's doing";

/**
 * Runs `attempt` again, up to `tries` times, when the machine's network changed under it: a page it watched (through
 * the `watching` it's handed) lost a request to the change, or it threw the change itself. The last try's result or
 * error stands whatever happened, so a network that keeps changing still shows, as failed requests.
 */
export async function againOnNetworkChange<T>(
  attempt: (watching: (page: any) => PageWatch) => Promise<T>,
  options: { tries?: number; wait?: (ms: number) => Promise<unknown> } = {},
): Promise<T> {
  const tries = options.tries ?? NETWORK_CHANGE_TRIES;
  const wait = options.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let n = 1; ; n++) {
    const watches: PageWatch[] = [];
    const watching = (page: any): PageWatch => { const w = new PageWatch(page); watches.push(w); return w; };
    let value: T | undefined;
    let error: unknown;
    let threw = false;
    try { value = await attempt(watching); } catch (e) { error = e; threw = true; }
    const changed = watches.some((w) => w.networkChanges > 0) || (threw && NETWORK_CHANGED.test(String((error as Error)?.message ?? error)));
    if (!changed || n >= tries) {
      if (threw) throw error;
      return value as T;
    }
    await wait(1000 * n);
  }
}

export interface WatchedEvent extends Finding {
  /** The walkthrough step current when it happened (the live window only). */
  step?: string;
  at: number;
}

export class PageWatch {
  events: WatchedEvent[] = [];
  /** Requests the page lost because the machine's network changed (NETWORK_CHANGED). */
  networkChanges = 0;
  private started = new Map<unknown, number>();
  private resourceErrors = new Set<string>();
  private consoleErrors: WatchedEvent[] = [];
  private page: any;
  private currentStep: () => string | undefined;
  private clock: () => number;
  private slowMs: number;
  private shooting = 0;
  private shotEnded = -Infinity;

  constructor(page: any, options: { currentStep?: () => string | undefined; clock?: () => number; slowMs?: number } = {}) {
    this.page = page;
    this.currentStep = options.currentStep ?? (() => undefined);
    this.clock = options.clock ?? (() => Date.now());
    this.slowMs = options.slowMs ?? SLOW_REQUEST_MS;
    page.on('console', (message: any) => this.onConsole(message));
    page.on('pageerror', (error: any) => this.push({ source: 'errors', kind: 'uncaught-exception', severity: 'error', detail: String(error?.message ?? error) }));
    page.on('request', (request: any) => this.started.set(request, this.clock()));
    page.on('requestfinished', (request: any) => this.onDone(request));
    page.on('requestfailed', (request: any) => this.onFailed(request));
    page.on('response', (response: any) => this.onResponse(response));
  }

  private push(f: Finding) {
    this.events.push({ ...f, step: this.currentStep(), at: this.clock() });
  }

  /** Takes a screenshot (or anything that does) so the watch knows Playwright's own stylesheet is in the frames. */
  async whileShooting<T>(shoot: () => Promise<T>): Promise<T> {
    this.shooting++;
    try {
      return await shoot();
    } finally {
      this.shooting--;
      this.shotEnded = this.clock();
    }
  }

  private fromAnotherSite(url: string | undefined): boolean {
    if (!url) return false;
    try {
      return new URL(url).origin !== new URL(String(this.page.url?.() ?? '')).origin;
    } catch {
      return false;
    }
  }

  private onConsole(message: any) {
    if (message.type() !== 'error') return;
    const text = String(message.text());
    const where = message.location?.()?.url;
    if (STYLE_REFUSAL.test(text) && (this.shooting > 0 || this.clock() - this.shotEnded <= SHOT_GRACE_MS) && this.fromAnotherSite(where)) {
      this.push({ source: 'errors', kind: 'console-error', severity: 'info', detail: `${text} (${where}: the screenshot's own stylesheet, refused by another site's frame)` });
      return;
    }
    const event: WatchedEvent = { source: 'errors', kind: 'console-error', severity: 'error', detail: text, step: this.currentStep(), at: this.clock() };
    const url = message.location?.()?.url;
    if (/^Failed to load resource/.test(text) && url) { this.resourceErrors.add(url); return; }
    this.consoleErrors.push(event);
    this.events.push(event);
  }

  private onResponse(response: any) {
    const status = response.status();
    if (status < 400) return;
    const request = response.request();
    const url = String(response.url());
    const detail = `${request.method()} ${url} ${status}`;
    this.push(status >= 500
      ? { source: 'errors', kind: 'server-error', severity: 'error', detail }
      : { source: 'errors', kind: 'client-error', severity: 'warning', detail });
  }

  private onFailed(request: any) {
    const failure = request.failure?.()?.errorText ?? 'failed';
    this.started.delete(request);
    // The page closing under a request is not the page's fault.
    if (/ERR_ABORTED|NS_BINDING_ABORTED|cancelled|Load request cancelled/i.test(failure)) return;
    const changed = NETWORK_CHANGED.test(failure);
    if (changed) this.networkChanges++;
    this.push({ source: 'errors', kind: 'request-failed', severity: 'error', detail: `${request.method()} ${request.url()} ${failure}${changed ? ` (${NETWORK_CHANGE_NOTE})` : ''}` });
  }

  /** Where the watch is now, for `rewind`. */
  checkpoint(): { events: number; networkChanges: number } {
    return { events: this.events.length, networkChanges: this.networkChanges };
  }

  /** Forgets everything since `to`: the page was loaded again because the machine's network changed under that load. */
  rewind(to: { events: number; networkChanges: number }): void {
    const dropped = new Set(this.events.splice(to.events));
    this.consoleErrors = this.consoleErrors.filter((e) => !dropped.has(e));
    this.networkChanges = to.networkChanges;
  }

  private onDone(request: any) {
    const t0 = this.started.get(request);
    this.started.delete(request);
    if (t0 === undefined) return;
    const url = String(request.url());
    if (url.startsWith('data:')) return;
    const ms = this.clock() - t0;
    if (ms > this.slowMs) {
      this.push({ source: 'speed', kind: 'slow-request', severity: 'info', detail: `${request.method()} ${url} ${ms} ms` });
    }
  }

  /** The findings so far. Browser console lines that only repeat a failed request are dropped. */
  findings(): WatchedEvent[] {
    return this.events.filter((e) => e.kind !== 'console-error' || !this.repeatsRequest(e));
  }

  private repeatsRequest(e: WatchedEvent): boolean {
    return /^Failed to load resource/.test(e.detail) && this.events.some((x) => x.kind === 'server-error' || x.kind === 'client-error');
  }

  /** Requests still waiting, for the slow-phone check. */
  get pending(): number { return this.started.size; }
}
