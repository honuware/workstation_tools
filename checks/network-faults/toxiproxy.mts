// Toxiproxy (plan D19.2.6, 6d.2): a Docker container the slot's server talks to instead of
// Postgres, so a check can make the database slow, drop it, or cut it mid-request, then look at
// what the data says. Image: ghcr.io/shopify/toxiproxy (pinned below). The API is HTTP on 8474.
import { execFileSync } from 'node:child_process';
import { testDatabase } from '../../core/src/owner.ts';

export const TOXIPROXY_IMAGE = 'ghcr.io/shopify/toxiproxy:2.12.0';
export const CONTAINER = 'toxiproxy-b';
export const API_PORT = 8574; // slot b: 8474 + 100
export const DATABASE_PORT = 25532; // the port the server connects to, standing in for Postgres' 5432
export const SQUARE_PORT = 25543;

/** On the test database's Docker network, so the slot's server reaches the proxy by its container name; only the API is published, on 127.0.0.1. */
export function runArguments(): string[] {
  return ['run', '-d', '--name', CONTAINER, '--network', testDatabase().network, '-p', `127.0.0.1:${API_PORT}:8474`, TOXIPROXY_IMAGE];
}

export type ToxicType = 'latency' | 'timeout' | 'reset_peer' | 'slow_close' | 'bandwidth' | 'limit_data';

export interface Toxic { name: string; type: ToxicType; stream: 'upstream' | 'downstream'; toxicity?: number; attributes: Record<string, number> }

/** The Toxiproxy HTTP API, small. `fetchImpl` is replaceable so the tests need no container. */
export class Toxiproxy {
  readonly api: string;
  private readonly fetchImpl: typeof fetch;

  constructor(api = `http://127.0.0.1:${API_PORT}`, fetchImpl: typeof fetch = fetch) {
    this.api = api;
    this.fetchImpl = fetchImpl;
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.fetchImpl(this.api + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    const text = await response.text();
    if (!response.ok) throw new Error(`Toxiproxy ${method} ${path} answered ${response.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  }

  createProxy(name: string, listenPort: number, upstream: string): Promise<unknown> {
    return this.call('POST', '/proxies', { name, listen: `0.0.0.0:${listenPort}`, upstream, enabled: true });
  }

  /** Drops every connection and refuses new ones until enabled again. */
  setEnabled(name: string, enabled: boolean): Promise<unknown> {
    return this.call('POST', `/proxies/${encodeURIComponent(name)}`, { enabled });
  }

  addToxic(proxy: string, toxic: Toxic): Promise<unknown> {
    return this.call('POST', `/proxies/${encodeURIComponent(proxy)}/toxics`, { name: toxic.name, type: toxic.type, stream: toxic.stream, toxicity: toxic.toxicity ?? 1, attributes: toxic.attributes });
  }

  async clearToxics(proxy: string): Promise<void> {
    const toxics = (await this.call('GET', `/proxies/${encodeURIComponent(proxy)}/toxics`)) as { name: string }[];
    for (const toxic of toxics) await this.call('DELETE', `/proxies/${encodeURIComponent(proxy)}/toxics/${encodeURIComponent(toxic.name)}`);
  }

  deleteProxy(name: string): Promise<unknown> {
    return this.call('DELETE', `/proxies/${encodeURIComponent(name)}`);
  }
}

export interface Scenario { name: string; describe: string; apply: (toxiproxy: Toxiproxy, proxy: string) => Promise<void>; clear: (toxiproxy: Toxiproxy, proxy: string) => Promise<void> }

const clearAll = async (toxiproxy: Toxiproxy, proxy: string) => { await toxiproxy.clearToxics(proxy); await toxiproxy.setEnabled(proxy, true); };

/** The faults tried against each action. Each is applied just before the action, cleared after. */
export const SCENARIOS: Scenario[] = [
  { name: 'slow database', describe: '1.5 seconds added each way',
    apply: async (t, p) => { await t.addToxic(p, { name: 'slow-down', type: 'latency', stream: 'downstream', attributes: { latency: 1500, jitter: 300 } }); await t.addToxic(p, { name: 'slow-up', type: 'latency', stream: 'upstream', attributes: { latency: 1500, jitter: 300 } }); }, clear: clearAll },
  { name: 'connection reset', describe: 'every connection reset by the database side as soon as it carries data',
    apply: async (t, p) => { await t.addToxic(p, { name: 'reset', type: 'reset_peer', stream: 'downstream', attributes: { timeout: 20 } }); }, clear: clearAll },
  { name: 'database gone', describe: 'the proxy refuses connections and drops the open ones',
    apply: async (t, p) => { await t.setEnabled(p, false); }, clear: clearAll },
  { name: 'cut mid-answer', describe: 'the answer from the database stops after 300 bytes',
    apply: async (t, p) => { await t.addToxic(p, { name: 'cut', type: 'limit_data', stream: 'downstream', attributes: { bytes: 300 } }); }, clear: clearAll },
  { name: 'silent database', describe: 'connections open and then nothing is ever answered',
    apply: async (t, p) => { await t.addToxic(p, { name: 'silent', type: 'timeout', stream: 'downstream', attributes: { timeout: 0 } }); }, clear: clearAll },
];

export function startContainer(): void {
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* none */ }
  execFileSync('docker', runArguments(), { stdio: 'pipe' });
}

export function stopContainer(): void {
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* none */ }
}
