// Watches one page for errors and slow requests (plan 6b.4: Errors, Speed).
//
// Console errors, uncaught exceptions, failed requests (a network failure, or a 4xx answer)
// and server errors (5xx), plus every request slower than a second, which is listed and
// never fails. Chrome also writes "Failed to load resource: ... 500" to the console for a
// bad answer; that line is the same fact as the response, so it isn't counted twice.
import type { Finding } from './findings.mts';

export const SLOW_REQUEST_MS = 1000;

export interface WatchedEvent extends Finding {
  /** The walkthrough step current when it happened (the live window only). */
  step?: string;
  at: number;
}

export class PageWatch {
  events: WatchedEvent[] = [];
  private started = new Map<unknown, number>();
  private resourceErrors = new Set<string>();
  private consoleErrors: WatchedEvent[] = [];
  private page: any;
  private currentStep: () => string | undefined;
  private clock: () => number;
  private slowMs: number;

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

  private onConsole(message: any) {
    if (message.type() !== 'error') return;
    const text = String(message.text());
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
    this.push({ source: 'errors', kind: 'request-failed', severity: 'error', detail: `${request.method()} ${request.url()} ${failure}` });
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
