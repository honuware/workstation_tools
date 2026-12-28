// The review site's own server, on plain node http: Caddy stands in front of it for HTTPS. It shows pages, keeps answers,
// and holds no key to anything: what an answer leads to is the PC's to decide, when it collects it (protocol.ts).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { signInAddress, whoIs } from './github.ts';
import type { GitHub } from './github.ts';
import { FILES, FolderStore, typeOf } from './media.ts';
import type { MediaStore } from './media.ts';
import { Pages, short, STYLE } from './pages.ts';
import type { Again } from './pages.ts';
import { challengeFor, usableKey, whyNotSigned } from './passkeys.ts';
import { ANSWER_ID, ITEM_ID, LARGEST_FILE, LARGEST_PAGE, LONGEST_COMMENT, mayDo, MEDIA_NAME, mediaOf, readPage, readPasskeys, readPeople, readProof } from './protocol.ts';
import type { Answer, Kind } from './protocol.ts';
import type { Session, Store, StoredItem, StoredPasskey } from './store.ts';

export interface SiteOptions {
  /** The site's own address, `https://…`: where GitHub sends people back to, and the only one its forms are taken from. */
  origin: string;
  store: Store;
  media: MediaStore;
  github: GitHub;
  /** The sha256 of the PC's token: the token itself is only on the PC. */
  pcTokenHash: string;
  timeZone: string;
  /** Where a file is put while it's checked. */
  temp: string;
}

/** How long a link to a recording or a screenshot works. */
export const LINK_SECONDS = 15 * 60;
const FORM_BYTES = 512 * 1024;

/** An answer that isn't a page: a status, and a sentence. */
class Stop extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The one script, which only the pages that ask a device for a passkey may run. */
const SCRIPT = fs.readFileSync(path.join(import.meta.dirname, 'passkey.js'), 'utf8');

const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest();

/** Where to go after signing in: only a page of this site. */
export const placeAfter = (next: string): string => (/^\/items\/[a-z0-9][a-z0-9.-]*$/.test(next) ? next : '/');

async function readBody(req: http.IncomingMessage, most: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > most) throw new Stop(413, 'Too much was sent.');
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readBody(req, LARGEST_PAGE)).toString('utf8');
  try {
    return Object(JSON.parse(text));
  } catch {
    throw new Stop(400, 'That is no JSON.');
  }
}

export function createSite(o: SiteOptions): http.Server {
  const { store, media } = o;
  const pages = new Pages(o.timeZone);
  const secure = o.origin.startsWith('https:');
  const cookieName = (name: string): string => (secure ? `__Host-${name}` : name);
  const back = `${o.origin}/sign-in/back`;
  fs.mkdirSync(o.temp, { recursive: true });
  const policy = (script: string): string => `default-src 'none'; ${script}style-src 'self'; img-src 'self' ${media.origin}; media-src 'self' ${media.origin}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
  const withScript = { 'Content-Security-Policy': policy(`script-src ${o.origin}/passkey.js; `) };

  const cookie = (req: http.IncomingMessage, name: string): string => {
    const want = `${cookieName(name)}=`;
    return (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(want))?.slice(want.length) ?? '';
  };
  const setCookie = (name: string, value: string, seconds: number): string => `${cookieName(name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;

  const send = (res: http.ServerResponse, status: number, type: string, body: string, headers: http.OutgoingHttpHeaders = {}): void => {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...headers });
    res.end(res.req.method === 'HEAD' ? undefined : body);
  };
  const html = (res: http.ServerResponse, status: number, body: string, headers: http.OutgoingHttpHeaders = {}): void => send(res, status, 'text/html; charset=utf-8', body, headers);
  const json = (res: http.ServerResponse, status: number, body: unknown): void => send(res, status, 'application/json', JSON.stringify(body));
  const go = (res: http.ServerResponse, to: string, headers: http.OutgoingHttpHeaders = {}): void => {
    res.writeHead(303, { Location: to, ...headers });
    res.end();
  };

  // -------------------------------------------------------------- the PC's calls

  function checkPc(req: http.IncomingMessage): void {
    const given = sha256(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    const right = Buffer.from(o.pcTokenHash, 'hex');
    if (given.length !== right.length || !timingSafeEqual(given, right)) throw new Stop(401, 'Not the PC.');
  }

  async function clearMedia(): Promise<void> {
    for (const name of store.unusedMedia()) {
      await media.remove(name);
      store.forgetMedia(name);
    }
  }

  async function takeFile(req: http.IncomingMessage, name: string): Promise<void> {
    const file = path.join(o.temp, `${randomBytes(12).toString('hex')}.part`);
    try {
      const sum = createHash('sha256');
      const out = await fs.promises.open(file, 'wx');
      try {
        let size = 0;
        for await (const part of req) {
          size += (part as Buffer).length;
          if (size > LARGEST_FILE) throw new Stop(413, 'That file is too large.');
          sum.update(part as Buffer);
          await out.write(part as Buffer);
        }
      } finally {
        await out.close();
      }
      if (sum.digest('hex') !== name.slice(0, 64)) throw new Stop(400, "The file isn't the one its name says.");
      await media.put(name, file);
      store.addMedia(name);
    } finally {
      await fs.promises.rm(file, { force: true });
    }
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, route: string): Promise<void> {
    checkPc(req);
    const [, , what, id = '', more = ''] = route.split('/');
    const call = `${req.method} ${what}${more ? `/${more}` : ''}`;
    if (route === '/api/sync' && req.method === 'POST') {
      const { people: given, unsent = [], passkeys: confirmed = [] } = await readJson(req);
      const people = readPeople(given);
      if (!people) throw new Stop(400, 'That is no list of people.');
      if (!Array.isArray(unsent) || !unsent.every((n) => typeof n === 'string')) throw new Stop(400, 'Those are no names of items.');
      const passkeys = readPasskeys(confirmed);
      if (!passkeys) throw new Stop(400, 'That is no list of passkeys.');
      store.setPeople(people);
      store.setPasskeys(passkeys);
      store.unsent = unsent;
      await clearMedia();
      const answers = store.waitingAnswers().map(({ id, item, kind, person, login, at, commit, step, text, proof }) => ({ id, item, kind, person, login, at, commit, step, text, proof }));
      return json(res, 200, { items: store.items().map((i) => ({ id: i.id, version: i.version })), answers });
    }
    if (route === '/api/passkeys' && req.method === 'GET') {
      return json(res, 200, { passkeys: store.passkeys().filter((p) => !p.confirmed).map(({ confirmed: _, ...p }) => p) });
    }
    if (route === '/api/media/missing' && req.method === 'POST') {
      const { names } = await readJson(req);
      if (!Array.isArray(names) || !names.every((n) => typeof n === 'string' && MEDIA_NAME.test(n))) throw new Stop(400, 'Those are no names of files.');
      return json(res, 200, { names: names.filter((n) => !store.hasMedia(n)) });
    }
    if (call === 'PUT media' && MEDIA_NAME.test(id)) {
      await takeFile(req, id);
      return json(res, 200, {});
    }
    if (call === 'PUT items' && ITEM_ID.test(id)) {
      const body = await readJson(req);
      const page = readPage(body.page);
      if (!page || typeof body.version !== 'string' || !body.version) throw new Stop(400, 'That is no page.');
      const missing = mediaOf(page).filter((n) => !store.hasMedia(n));
      if (missing.length) return json(res, 409, { missing });
      store.putItem(id, body.version, page);
      return json(res, 200, {});
    }
    if (call === 'DELETE items' && ITEM_ID.test(id)) {
      store.removeItem(id);
      await clearMedia();
      return json(res, 200, {});
    }
    if (call === 'POST answers/result' && ANSWER_ID.test(id)) {
      const { done, reason } = await readJson(req);
      if (typeof done !== 'boolean' || typeof reason !== 'string') throw new Stop(400, 'That is no result.');
      store.setResult(id, done, reason.slice(0, 1000));
      return json(res, 200, {});
    }
    throw new Stop(404, 'No such call.');
  }

  // -------------------------------------------------------------- signing in and out

  function beginSignIn(res: http.ServerResponse, next: string): void {
    const state = randomBytes(24).toString('hex');
    // Only the browser that began it can end it: the cookie has to come back with what GitHub sends.
    go(res, signInAddress(o.github, state, back), { 'Set-Cookie': setCookie('sign-in', `${state}${placeAfter(next)}`, 600) });
  }

  async function endSignIn(req: http.IncomingMessage, res: http.ServerResponse, query: URLSearchParams): Promise<void> {
    const kept = cookie(req, 'sign-in');
    const state = query.get('state') ?? '';
    const code = query.get('code') ?? '';
    const clear = setCookie('sign-in', '', 0);
    if (!/^[0-9a-f]{48}$/.test(state) || !kept.startsWith(`${state}/`) || !code) {
      return html(res, 400, pages.message('Not signed in', 'That sign-in was stopped, or took too long. Start again.', null), { 'Set-Cookie': clear });
    }
    let who;
    try {
      who = await whoIs(o.github, code, back);
    } catch (e) {
      console.error(`sign-in: ${(e as Error).message}`);
      return html(res, 502, pages.message('Not signed in', "GitHub didn't say who you are. Try again in a minute.", null), { 'Set-Cookie': clear });
    }
    if (!store.person(who.id)) return html(res, 403, pages.message('Not on the list', `The GitHub account ${who.login} isn't on this site's list.`, null), { 'Set-Cookie': clear });
    go(res, placeAfter(kept.slice(state.length)), { 'Set-Cookie': [clear, setCookie('session', store.startSession(who.id), 30 * 24 * 60 * 60)] });
  }

  /** A form's fields, when it's one this session was shown, sent from this site. */
  async function readForm(req: http.IncomingMessage, session: Session): Promise<URLSearchParams> {
    const from = req.headers.origin;
    if (from !== undefined && from !== o.origin) throw new Stop(403, 'That came from another site.');
    const fields = new URLSearchParams((await readBody(req, FORM_BYTES)).toString('utf8'));
    if (fields.get('form') !== session.form) throw new Stop(403, 'That page was from another sign-in. Open it again.');
    return fields;
  }

  // -------------------------------------------------------------- pages

  const wasSignedOff = (item: StoredItem): boolean => store.waitingAnswers().some((a) => a.item === item.id && a.kind === 'sign-off');

  const passkeysOf = (session: Session): StoredPasskey[] => store.passkeys().filter((p) => p.person === session.person.id);
  const confirmedPasskeys = (): StoredPasskey[] => store.passkeys().filter((p) => p.confirmed);

  function showItem(res: http.ServerResponse, session: Session, item: StoredItem, status = 200, again: Again | null = null): void {
    store.look(item.id, session.person.id, item.version);
    // Each showing of the page asks for a signature of its own: the id is the answer's, should it be signed off.
    const id = randomUUID();
    const challenge = challengeFor({ id, item: item.id, kind: 'sign-off', commit: item.page.commit, person: session.person.id });
    const ask = { id, challenge, passkeys: passkeysOf(session).filter((p) => p.confirmed).map((p) => p.id) };
    html(res, status, pages.item(session, item, store.answersOn(item.id), ask, again), withScript);
  }

  function showPasskeys(res: http.ServerResponse, session: Session, status = 200, wrong = ''): void {
    html(res, status, pages.passkeys(session, passkeysOf(session), wrong), withScript);
  }

  /** Keeps a passkey the device just made. It signs nothing until its code is confirmed on the PC. */
  async function takePasskey(req: http.IncomingMessage, res: http.ServerResponse, session: Session): Promise<void> {
    const fields = await readForm(req, session);
    const name = [...(fields.get('name') ?? '').replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() || 'A device';
    const [passkey] = readPasskeys([{ id: fields.get('passkey'), person: session.person.id, key: fields.get('key'), name, at: new Date().toISOString() }]) ?? [];
    if (!passkey || !usableKey(passkey.key)) return showPasskeys(res, session, 400, "Your device didn't give a passkey this site can use, so nothing was added.");
    if (!store.addPasskey(passkey)) return showPasskeys(res, session, 409, 'That passkey is here already.');
    go(res, '/passkeys');
  }

  async function takeAnswers(req: http.IncomingMessage, res: http.ServerResponse, session: Session, item: StoredItem): Promise<void> {
    const fields = await readForm(req, session);
    const { page } = item;
    const words = new Map<string, string>();
    const ticked = new Set<string>();
    for (const [name, value] of fields) {
      const text = value.replace(/\r\n?/g, '\n').trim();
      if (name === 'comment' && text) words.set('', text);
      else if (name.startsWith('comment-') && text) words.set(name.slice(8), text);
      else if (name.startsWith('file-')) ticked.add(name.slice(5));
    }
    const refuse = (status: number, message: string): void => {
      // A step the new version doesn't have: its words go to the whole item's box, so none are lost.
      for (const [step, text] of [...words]) {
        if (!step || page.steps.some((s) => s.id === step)) continue;
        words.delete(step);
        words.set('', [words.get(''), `${step}: ${text}`].filter(Boolean).join('\n'));
      }
      showItem(res, session, item, status, { message, words, ticked });
    };
    const signOff = fields.get('do') === 'sign-off';
    const may = (kind: Kind): boolean => mayDo(session.person.role, kind);
    if ((signOff && !may('sign-off')) || (words.size && !may('comment')) || (ticked.size && !may('file'))) return refuse(403, 'Your role here may not do that.');
    if (fields.get('commit') !== page.commit) {
      return refuse(409, `The code changed since you opened this page, so nothing was ${signOff ? 'signed off' : 'sent'}. This is the new version, ${short(page.commit)}.${words.size ? ' Your words are still in their boxes.' : ''}`);
    }
    if (page.state !== 'waiting' || wasSignedOff(item)) return refuse(409, "This item doesn't wait for an answer now, so nothing was sent.");
    if ([...words.values()].some((t) => t.length > LONGEST_COMMENT)) return refuse(400, `A comment can have ${LONGEST_COMMENT} characters at most.`);
    if (signOff && words.size) return refuse(409, 'You wrote comments too, so nothing was sent. Send them, and sign off the version that has them done; or clear the boxes to sign this one off.');
    if (signOff && (page.comments.some((c) => !c.done) || store.waitingAnswers().some((a) => a.item === item.id && a.kind === 'comment'))) {
      return refuse(409, 'There are comments not dealt with yet, so nothing was signed off.');
    }
    const signed: Pick<Answer, 'id' | 'proof'> = { id: fields.get('answer') ?? '', proof: readProof(Object.fromEntries(fields)) };
    if (signOff) {
      if (!ANSWER_ID.test(signed.id) || store.hasAnswer(signed.id)) return refuse(409, 'That was sent once already, so nothing was signed off now. Press Sign off again.');
      const why = whyNotSigned({ ...signed, item: item.id, kind: 'sign-off', person: session.person.id, login: '', at: '', commit: page.commit, step: '', text: '' }, confirmedPasskeys(), o.origin);
      if (why) return refuse(403, `Nothing was signed off. ${why}`);
    }
    const files = [...ticked].filter((k) => page.noticed.some((n) => n.key === k && n.state === 'open'));
    const steps = [...words].filter(([step]) => !step || page.steps.some((s) => s.id === step));
    if (!signOff && !files.length && !steps.length) return refuse(400, 'Nothing was written or ticked, so nothing was sent.');
    store.addAnswers(item.id, session.person, page.commit, [
      ...steps.map(([step, text]) => ({ kind: 'comment' as const, step, text })),
      ...files.map((text) => ({ kind: 'file' as const, step: '', text })),
      ...(signOff ? [{ kind: 'sign-off' as const, step: '', text: '', id: signed.id, proof: signed.proof! }] : []),
    ]);
    go(res, `/items/${item.id}#sent`);
  }

  /** A file from the folder that stands in for the bucket, with the ranges a phone's video player asks for. */
  function showFile(req: http.IncomingMessage, res: http.ServerResponse, file: string): void {
    const size = fs.statSync(file).size;
    const headers = { 'Content-Type': typeOf(file), 'Accept-Ranges': 'bytes' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = size - 1;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end;
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    } else res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD' || !size) res.end();
    else fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  async function answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', policy(''));
    const url = new URL(req.url ?? '/', 'http://site');
    const route = url.pathname;
    if (route.startsWith('/api/')) return api(req, res, route);
    const reads = req.method === 'GET' || req.method === 'HEAD';
    if (!reads && req.method !== 'POST') throw new Stop(405, 'Not that way.');
    if (reads && route === '/style.css') return send(res, 200, 'text/css; charset=utf-8', STYLE, { 'Cache-Control': 'public, max-age=300' });
    if (reads && route === '/passkey.js') return send(res, 200, 'text/javascript; charset=utf-8', SCRIPT, { 'Cache-Control': 'public, max-age=300' });
    if (reads && route === '/sign-in/github') return beginSignIn(res, url.searchParams.get('next') ?? '/');
    if (reads && route === '/sign-in/back') return endSignIn(req, res, url.searchParams);

    // Everything below is for people on the list, and says nothing to anyone else: not even whether a page exists.
    const token = cookie(req, 'session');
    const session = store.session(token);
    if (!session) return html(res, 401, pages.signIn(placeAfter(route)));
    if (route === '/sign-out' && !reads) {
      await readForm(req, session);
      store.endSession(token);
      return go(res, '/', { 'Set-Cookie': setCookie('session', '', 0) });
    }
    if (route === '/' && reads) {
      return html(res, 200, pages.front(session, store.items().map((item) => ({ item, looked: store.looked(item.id, item.version), signedOff: wasSignedOff(item) })), store.refusedOf(session.person.id), store.unsent));
    }
    if (route === '/passkeys') {
      if (!mayDo(session.person.role, 'sign-off')) throw new Stop(403, 'Your role here signs nothing off, so it needs no passkey.');
      return reads ? showPasskeys(res, session) : takePasskey(req, res, session);
    }
    if (reads && route.startsWith(FILES) && media instanceof FolderStore) {
      const file = media.open(route.slice(FILES.length), url.searchParams);
      if (!file) throw new Stop(403, 'That link has stopped working. Open the page again.');
      return showFile(req, res, file);
    }
    const [, top, id = '', last = ''] = route.split('/');
    const item = ITEM_ID.test(id) ? store.item(id) : null;
    if (item && top === 'media' && reads && mediaOf(item.page).includes(last)) return go(res, await media.link(last, LINK_SECONDS));
    if (item && route === `/items/${id}` && reads) return showItem(res, session, item);
    if (item && route === `/items/${id}/answers` && !reads) return takeAnswers(req, res, session, item);
    if (top === 'items' && !item) return html(res, 404, pages.message('Not here now', 'That item has merged, or was taken back.', session));
    throw new Stop(404, 'There is no such page.');
  }

  return http.createServer((req, res) => {
    answer(req, res).catch((e: unknown) => {
      const status = e instanceof Stop ? e.status : 500;
      if (status === 500) console.error(`${req.method} ${(req.url ?? '').split('?')[0]}: ${(e as Error).stack}`);
      if (res.headersSent) return void res.destroy();
      const text = e instanceof Stop ? e.message : 'Something went wrong here.';
      // What's left of a body we stopped reading would be taken for the next request.
      if (!req.complete) res.setHeader('Connection', 'close');
      if ((req.url ?? '').startsWith('/api/')) json(res, status, { error: text });
      else html(res, status, pages.message(status === 500 ? 'Something went wrong' : 'Not done', text, store.session(cookie(req, 'session'))));
    });
  });
}
