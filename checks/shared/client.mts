// A small HTTP client for the night checks that drive the site's API: keeps the cookies, and
// echoes the `csrft` cookie as `X-CSRF-Token` on writes, as the SPA does.

export interface Reply { status: number; body: string; json: unknown; ms: number }

export class Client {
  readonly baseUrl: string;
  private cookies = new Map<string, string>();
  readonly label: string;

  constructor(baseUrl: string, label = 'signed out') {
    this.baseUrl = baseUrl;
    this.label = label;
  }

  private harvest(response: Response): void {
    for (const raw of response.headers.getSetCookie()) {
      const [pair, ...attributes] = raw.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some((a) => /^\s*max-age=0/i.test(a)) || value === '';
      if (expired) this.cookies.delete(name); else this.cookies.set(name, value);
    }
  }

  cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  /** `raw` sends the body exactly as given (a hostile one included); otherwise an object is sent as JSON. */
  async request(method: string, path: string, body?: unknown, options: { raw?: boolean; timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<Reply> {
    // A new connection for every request: Crow closes idle ones, and a request sent down a closed one fails for a reason that is not the server's.
    const headers: Record<string, string> = { Connection: 'close', ...(options.headers ?? {}) };
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;
    const csrf = this.cookies.get('csrft');
    if (csrf && method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = decodeURIComponent(csrf);
    let payload: string | undefined;
    if (body !== undefined) {
      payload = options.raw || typeof body === 'string' ? String(body) : JSON.stringify(body);
      headers['Content-Type'] ??= 'application/json';
    }
    const started = Date.now();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 30000); // not AbortSignal.timeout: that timer does not keep the process alive
    let response: Response;
    let text: string;
    try {
      response = await fetch(this.baseUrl + path, { method, headers, body: payload, redirect: 'manual', signal: abort.signal });
      text = await response.text();
    } catch (error) {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      throw new Error(`${method} ${path} failed: ${(error as Error).message}${cause ? ` (${cause.code ?? cause.message})` : ''}`, { cause: error });
    } finally { clearTimeout(timer); }
    this.harvest(response);
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: response.status, body: text, json, ms: Date.now() - started };
  }

  get(path: string, options?: { timeoutMs?: number }): Promise<Reply> { return this.request('GET', path, undefined, options); }
  post(path: string, body?: unknown, options?: { raw?: boolean; timeoutMs?: number }): Promise<Reply> { return this.request('POST', path, body ?? {}, options); }

  async login(email: string, password: string): Promise<void> {
    const reply = await this.request('POST', '/api/login', { email, password, remember: false });
    if (reply.status !== 200) throw new Error(`Signing in as ${email} answered ${reply.status}: ${reply.body.slice(0, 200)}`);
  }
}
