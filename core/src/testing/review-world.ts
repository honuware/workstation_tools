// The review website run on this machine for tests, scenarios and a look by hand: the real site with a folder for the
// bucket, a stand-in for GitHub, a browser that only keeps cookies, and an item whose note is as a walkthrough leaves it.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { FolderStore } from '../../../site/src/media.ts';
import type { MediaStore } from '../../../site/src/media.ts';
import { challengeFor } from '../../../site/src/passkeys.ts';
import type { Answer, Passkey, Person } from '../../../site/src/protocol.ts';
import { createSite } from '../../../site/src/server.ts';
import { Store } from '../../../site/src/store.ts';
import { StandInDevice } from './stand-in-device.ts';
import type { Wrong } from './stand-in-device.ts';

export const OWNER: Person = { id: 101, login: 'mason-test', name: 'Mason', role: 'owner' };
export const STRANGER: Person = { id: 999, login: 'stranger', name: 'Someone Else', role: 'owner' };
export const PC_TOKEN = 'ab'.repeat(32);
/** Mason's phone: its passkey is confirmed wherever `useSite` is used. */
export const PHONE = new StandInDevice(OWNER.id);

const listen = async (server: http.Server, port = 0): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: http.Server): Promise<void> => new Promise((resolve) => {
  server.close(() => resolve());
  server.closeAllConnections();
});

export interface FakeGitHub {
  origin: string;
  /** Who signs in next, when the sign-in page isn't shown. */
  who: Person;
  close: () => Promise<void>;
}

/** GitHub's three addresses. `ask` shows a page to choose who to be, for a sign-in by hand; else it's `who` at once. */
export async function fakeGitHub(options: { port?: number; ask?: boolean; more?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean } = {}): Promise<FakeGitHub> {
  const people = [OWNER, STRANGER];
  const github: FakeGitHub = { origin: '', who: OWNER, close: () => close(server) };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://github');
    const json = (status: number, body: unknown): void => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/login/oauth/authorize') {
      const back = (p: Person): string => `${url.searchParams.get('redirect_uri')}?code=code-${p.id}&state=${url.searchParams.get('state')}`;
      if (!options.ask) return void res.writeHead(302, { Location: back(github.who) }).end();
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return void res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Stand-in for GitHub</title><h1>Stand-in for GitHub</h1>${people.map((p) => `<p><a href="${back(p).replace(/&/g, '&amp;')}">${p.login}</a></p>`).join('')}`);
    }
    if (url.pathname === '/login/oauth/access_token') {
      let body = '';
      req.on('data', (d) => (body += d)).on('end', () => {
        const form = new URLSearchParams(body);
        const id = form.get('client_secret') === 'test-secret' ? form.get('code')?.match(/^code-(\d+)$/)?.[1] : undefined;
        json(200, id ? { access_token: `token-${id}` } : { error: 'bad_verification_code' });
      });
      return;
    }
    if (url.pathname === '/user') {
      const p = people.find((x) => req.headers.authorization === `Bearer token-${x.id}`);
      return p ? json(200, { id: p.id, login: p.login }) : json(401, {});
    }
    if (!options.more?.(req, res)) json(404, {});
  });
  github.origin = await listen(server, options.port);
  return github;
}

export interface LocalSite {
  origin: string;
  store: Store;
  github: FakeGitHub;
  folder: string;
  close: () => Promise<void>;
}

/** The site itself, its data in `folder`. */
export async function localSite(folder: string, options: { port?: number; host?: 'localhost'; github?: FakeGitHub; media?: MediaStore } = {}): Promise<LocalSite> {
  fs.mkdirSync(folder, { recursive: true });
  const github = options.github ?? await fakeGitHub();
  const store = new Store(path.join(folder, 'review.db'));
  // The site has to know its own address, which with port 0 is known only once it listens.
  const holder = http.createServer();
  // A browser gives no passkey to a page at a number: by hand it has to be `localhost`.
  const origin = (await listen(holder, options.port)).replace('127.0.0.1', options.host ?? '127.0.0.1');
  await close(holder);
  const server = createSite({
    origin, store, media: options.media ?? new FolderStore(path.join(folder, 'media')), timeZone: 'America/Los_Angeles', temp: path.join(folder, 'temp'),
    github: { web: github.origin, api: github.origin, client: 'test-client', secret: 'test-secret' },
    pcTokenHash: createHash('sha256').update(PC_TOKEN).digest('hex'),
  });
  await listen(server, Number(new URL(origin).port));
  return {
    origin, store, github, folder,
    close: async () => {
      await close(server);
      store.close();
      if (!options.github) await github.close();
    },
  };
}

/** Points the kernel at the site, with these people on its list. */
export function useSite(origin: string, people: Person[] = [OWNER], passkeys: Passkey[] = [PHONE.passkey]): void {
  const file = process.env.WST_REVIEW_SITE_FILE!;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ site: origin, token: PC_TOKEN }));
  setPeople(people);
  setPasskeys(passkeys);
}

export function setPeople(people: Person[]): void {
  fs.writeFileSync(path.join(path.dirname(process.env.WST_REVIEW_SITE_FILE!), 'review_people.json'), JSON.stringify(people));
}

export function setPasskeys(passkeys: Passkey[]): void {
  fs.writeFileSync(path.join(path.dirname(process.env.WST_REVIEW_SITE_FILE!), 'review_passkeys.json'), JSON.stringify(passkeys));
}

/** A sign-off as the site hands it over. `signs` is what the device was asked to sign, when that isn't this sign-off. */
export function signOffBy(device: StandInDevice, origin: string, a: { item: string; commit: string } & Partial<Answer>, signs: Partial<Answer> = {}, wrong: Wrong = {}): Answer {
  const answer: Answer = { id: randomUUID(), kind: 'sign-off', person: OWNER.id, login: OWNER.login, at: '2026-12-26T18:00:00Z', step: '', text: '', proof: null, ...a };
  return { ...answer, proof: device.sign(challengeFor({ ...answer, ...signs }), origin, wrong) };
}

/** A browser as far as the site can tell: it keeps cookies, follows redirects when asked, and fills in forms. Its device signs a sign-off. */
export class Browser {
  private origin: string;
  private cookies = new Map<string, string>();
  device: StandInDevice;
  constructor(origin: string, device: StandInDevice = PHONE) {
    this.origin = origin;
    this.device = device;
  }

  async open(place: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(place, this.origin);
    const own = url.origin === this.origin;
    const r = await fetch(url, { ...init, redirect: 'manual', headers: { ...init.headers, ...(own ? { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) } });
    if (own) {
      for (const c of r.headers.getSetCookie()) {
        const [, name, value] = c.match(/^([^=]+)=([^;]*)/)!;
        if (value) this.cookies.set(name, value);
        else this.cookies.delete(name);
      }
    }
    return r;
  }

  async follow(place: string): Promise<Response> {
    let r = await this.open(place);
    for (let hop = 0; hop < 5 && r.status >= 300 && r.status < 400; hop++) r = await this.open(r.headers.get('location')!);
    return r;
  }

  signIn(next = '/'): Promise<Response> {
    return this.follow(`/sign-in/github?next=${encodeURIComponent(next)}`);
  }

  async text(place: string): Promise<string> {
    return (await this.open(place)).text();
  }

  /** Opens an item's page and returns its form's hidden fields, as they are now: what a page left open still has. */
  async page(id: string): Promise<{ html: string; hidden: Record<string, string> }> {
    const html = await this.text(`/items/${id}`);
    const hidden = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].filter(([, k]) => ['form', 'commit', 'answer'].includes(k)).map(([, k, v]) => [k, v]));
    return { html, hidden };
  }

  post(place: string, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
    return this.open(place, { method: 'POST', body: new URLSearchParams(fields), headers: { Origin: this.origin, ...headers } });
  }

  /** What the page's script puts in the form at a sign-off: the device's answer to the page's challenge. */
  signed(html: string): Record<string, string> {
    const challenge = html.match(/data-challenge="([^"]+)"/)?.[1];
    return challenge ? { ...this.device.sign(challenge, this.origin) } : {};
  }

  /** Opens the item's page and sends its form, a sign-off with the device's signature. */
  async answer(id: string, fields: Record<string, string>): Promise<Response> {
    const { html, hidden } = await this.page(id);
    return this.post(`/items/${id}/answers`, { ...hidden, ...(fields.do === 'sign-off' ? this.signed(html) : {}), ...fields });
  }
}

/** A small PNG of one colour with a band across it, so that two are told apart. */
export function picture(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(y < height / 6 ? [r >> 1, g >> 1, b >> 1] : [r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** Writes a finished item's packet into its note and its media folder, as the walkthrough stage does. */
export function writePacket(vault: string, file: string, recording: Buffer = Buffer.from('not really a recording, but a file with bytes in it')): void {
  const name = path.basename(file, '.md');
  const run = path.join(vault, 'media', name, 'run-2');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'walkthrough.mp4'), recording);
  fs.writeFileSync(path.join(run, '01-a1-memberships.png'), picture(640, 400, [120, 170, 200]));
  fs.writeFileSync(path.join(run, '02-a2-declined.png'), picture(640, 400, [210, 150, 120]));
  const at = (f: string): string => `![[media/${name}/run-2/${f}]]`;
  const sections: Record<string, string[]> = {
    'What I did and why': [
      '**What changed** (phase 7.9 in *A plan*):',
      '- **7.9** A declined card now says why, under the card, and **Pay** works again (`1d6e8b0`, `3f9c2ab`). The old message was the same for every refusal.',
      '- **7.9** The three checkout pages read the refusal from one place (`3f9c2ab`).',
      '',
      '**Choices I made without asking:**',
      "- **The studio isn't told of a decline.** A member fixes most in a minute. Setting: none, an engineering choice. Easy to change.",
      '',
      '**Noticed, not changed:**',
      '- The checkout title is cut off below 340 pixels (`checkout.component.scss`).',
      '  - [ ] File work item: Checkout title is cut off on narrow phones',
      '- The receipt email says "class" for a workshop.',
      '  - [ ] File work item: Receipt email calls a workshop a class',
      '- Already known: the footer link, [[Fix The footer link]].',
    ],
    "Anything you'd like different?": ['- [ ] '],
    Walkthrough: [
      '*Run 2, 12/26/2026 2:14 PM: 2 steps, 3 Expects, recording about 48 s.*', '', at('walkthrough.mp4'), '',
      '### Part A: A declined card at checkout', '',
      '**A1.** Sign in as Kit, and open **Memberships**.', at('01-a1-memberships.png'), '- Expect: The **Unlimited Monthly** card shows **Buy**.', '- Checks: 15 captures. Findings: none.', '',
      '**A2.** Click **Pay**.', at('02-a2-declined.png'), '- Expect: Under the card: "Your card was declined. Try another card."', "- **Didn't hold:** **Pay** is enabled again. (saw: it's still grey)",
    ],
    Gates: ['- app Linux: 10 passed (on `3f9c2ab`)'],
    'Try it yourself': ['Nothing: the recording shows it all.'],
  };
  let text = fs.readFileSync(file, 'utf8');
  for (const [heading, lines] of Object.entries(sections)) {
    const all = text.split('\n');
    const start = all.indexOf(`## ${heading}`);
    if (start < 0) throw new Error(`The template has no section ${heading}.`);
    const end = all.findIndex((l, n) => n > start && l.startsWith('## '));
    all.splice(start + 1, end - start - 1, ...lines, '');
    text = all.join('\n');
  }
  fs.writeFileSync(file, text);
}
