// The review website itself (site\src): who gets in, what a form may do, where the files are, and its settings.
// Its tests are here because `wst gate tools-item` runs core's; the site has no packages, so none to test with.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GITHUB, signInAddress } from '../../site/src/github.ts';
import { readSettings } from '../../site/src/main.ts';
import { BucketStore, FolderStore, instanceRole, signedAddress, typeOf } from '../../site/src/media.ts';
import { rich } from '../../site/src/pages.ts';
import { mayDo, mediaOf, readAnswer, readPage, readPeople } from '../../site/src/protocol.ts';
import type { Page } from '../../site/src/protocol.ts';
import { placeAfter } from '../../site/src/server.ts';
import { Browser, localSite, MASON, PC_TOKEN, STRANGER } from './testing/review-world.ts';
import type { LocalSite } from './testing/review-world.ts';

const COMMIT = 'a'.repeat(40);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const VIDEO = Buffer.from('0123456789 a recording');
const SHOT = Buffer.from('a screenshot');
const RECORDING = `${sha(VIDEO)}.mp4`;
const PICTURE = `${sha(SHOT)}.png`;
const KEY = '1'.repeat(16);

const page = (more: Partial<Page> = {}): Page => ({
  name: 'Beta 7.9', about: 'A declined card says why.', repo: 'app', since: '2026-12-26T17:00:00.000Z', commit: COMMIT, state: 'waiting', recording: RECORDING, run: 'Run 2', warnings: [],
  steps: [{ id: 'A1', part: 'Part A', text: 'Click **Pay**.', shots: [{ file: PICTURE, width: 640, height: 400, caption: '' }], expects: [{ text: 'It says why.', held: false, saw: 'nothing' }], notes: ['Checks: none'] }],
  changed: ['It says why'], choices: [], gates: ['app: 10 passed'], open: [], noticed: [{ key: KEY, text: 'A title is cut off.', title: 'Title cut off', state: 'open' }], comments: [], ...more,
});

let root: string;
let site: LocalSite;
let phone: Browser;

const pc = (method: string, route: string, body?: unknown, token = PC_TOKEN): Promise<Response> => fetch(site.origin + route, {
  method, headers: { Authorization: `Bearer ${token}` }, body: Buffer.isBuffer(body) ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body),
});
const put = (id: string, p: Page, version = 'v1'): Promise<Response> => pc('PUT', `/api/items/${id}`, { version, page: p });

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-site-'));
  site = await localSite(root);
  phone = new Browser(site.origin);
  await pc('POST', '/api/sync', { people: [MASON] });
  await pc('PUT', `/api/media/${RECORDING}`, VIDEO);
  await pc('PUT', `/api/media/${PICTURE}`, SHOT);
  expect((await put('beta', page())).status).toBe(200);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await site.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('someone who is not signed in', () => {
  it("sees nothing: every page, every recording's address and every link to a file refuses them", async () => {
    await phone.signIn();
    const link = (await phone.open(`/media/beta/${RECORDING}`)).headers.get('location')!;
    expect((await phone.open(link)).status).toBe(200);
    const nobody = new Browser(site.origin);
    for (const place of ['/', '/items/beta', '/items/no-such-item', `/media/beta/${RECORDING}`, `/media/beta/${PICTURE}`, link, '/no-such-page']) {
      const r = await nobody.open(place);
      const body = await r.text();
      expect([place, r.status]).toEqual([place, 401]);
      expect(body).toContain('Sign in with GitHub');
      expect(body).not.toMatch(/Beta 7\.9|declined|recording/);
    }
    for (const place of ['/items/beta/answers', '/sign-out']) expect((await nobody.post(place, { do: 'sign-off', commit: COMMIT })).status).toBe(401);
    expect(site.store.waitingAnswers()).toEqual([]);
  });

  it("isn't let in by GitHub alone: the list decides, at each page", async () => {
    site.github.who = STRANGER;
    const r = await phone.signIn();
    expect(r.status).toBe(403);
    expect(await r.text()).toContain('stranger isn&#39;t on this site');
    expect((await phone.open('/')).status).toBe(401);
    site.github.who = MASON;
    expect((await phone.signIn()).status).toBe(200);
    await pc('POST', '/api/sync', { people: [] });
    expect((await phone.open('/')).status).toBe(401);
  });

  it('gets in only through a sign-in this browser began, once', async () => {
    const begun = await phone.open('/sign-in/github?next=/items/beta');
    const back = (await fetch(begun.headers.get('location')!, { redirect: 'manual' })).headers.get('location')!;
    const other = new Browser(site.origin);
    expect((await other.open(back)).status).toBe(400);
    expect((await phone.open(back.replace(/state=./, 'state=z'))).status).toBe(400);
    // The refusal ended that one: it's begun again.
    const again = await phone.open('/sign-in/github?next=/items/beta');
    const good = (await fetch(again.headers.get('location')!, { redirect: 'manual' })).headers.get('location')!;
    const bad = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inside = await phone.open(good);
    expect([inside.status, inside.headers.get('location')]).toEqual([303, '/items/beta']);
    expect(inside.headers.getSetCookie().join()).toMatch(/session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/);
    expect((await phone.open(good)).status).toBe(400);
    const third = await phone.open('/sign-in/github');
    const state = new URL(third.headers.get('location')!).searchParams.get('state');
    expect((await phone.open(`/sign-in/back?code=made-up&state=${state}`)).status).toBe(502);
    expect(bad).toHaveBeenCalledOnce();
  });

  it('is sent only to a page of this site afterwards', () => {
    expect(placeAfter('/items/beta-7.9')).toBe('/items/beta-7.9');
    for (const next of ['https://elsewhere.example', '//elsewhere.example', '/items/../api', '/sign-out', '']) expect(placeAfter(next)).toBe('/');
    expect(signInAddress({ ...GITHUB, client: 'c', secret: 's' }, 'st', 'https://x/back')).not.toContain('scope');
  });

  it('signs out', async () => {
    await phone.signIn();
    const { hidden } = await phone.page('beta');
    expect((await phone.post('/sign-out', { form: 'wrong' })).status).toBe(403);
    expect((await phone.post('/sign-out', { form: hidden.form })).status).toBe(303);
    expect((await phone.open('/')).status).toBe(401);
  });
});

it("the site's own scripts each run a file that exists", () => {
  const folder = path.resolve(import.meta.dirname, '../../site');
  const { scripts } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  expect(Object.keys(scripts)).toContain('start');
  for (const [name, script] of Object.entries(scripts)) expect([name, fs.existsSync(path.join(folder, script.split(' ').at(-1)!))]).toEqual([name, true]);
});

describe('the front page', () => {
  it('lists what waits, oldest first, and apart what was answered', async () => {
    await put('older', page({ name: 'Older one', since: '2026-12-25T17:00:00.000Z' }));
    await put('busy', page({ name: 'Busy one', state: 'working' }));
    await phone.signIn();
    await phone.open('/items/beta');
    const html = await phone.text('/');
    const at = ['Older one', 'Beta 7.9', 'Answered, not merged yet', 'Busy one'].map((t) => html.indexOf(t));
    expect(at.every((n) => n > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain('opened by Mason');
    expect(html).toContain('A declined card says why.');
  });
});

it("an item's page shows a picture's caption above it, outside the folded checks", async () => {
  await put('beta', page({ steps: [{ ...page().steps[0], shots: [{ file: PICTURE, width: 600, height: 900, caption: 'Email "You\'re <in>"' }] }] }));
  await phone.signIn();
  const { html } = await phone.page('beta');
  expect(html).toMatch(/<p>Email &#34;You&#39;re &#60;in&#62;&#34;<\/p><a href="\/media\/beta\/[0-9a-f]{64}\.png"><img /);
});

describe('an answer', () => {
  beforeEach(async () => void (await phone.signIn()));

  it('is kept with a name, a time and the commit', async () => {
    const before = Date.now();
    await phone.answer('beta', { do: 'send', 'comment-A1': 'Red, please.', [`file-${KEY}`]: '1' });
    const [comment, file] = site.store.waitingAnswers();
    expect(comment).toMatchObject({ item: 'beta', itemName: 'Beta 7.9', kind: 'comment', step: 'A1', text: 'Red, please.', person: 101, login: 'mason-test', name: 'Mason', commit: COMMIT });
    expect(Date.parse(comment.at)).toBeGreaterThanOrEqual(before);
    expect(file).toMatchObject({ kind: 'file', text: KEY, commit: COMMIT });
    // Collected with what the PC needs, and nothing that only this site knows.
    const sync = await (await pc('POST', '/api/sync', { people: [MASON] })).json() as { answers: unknown[] };
    expect(sync.answers.map(readAnswer)).toEqual(sync.answers);
    expect(sync.answers).toHaveLength(2);
    // Sent twice by an impatient thumb, it's one answer.
    await phone.answer('beta', { do: 'send', 'comment-A1': 'Red, please.' });
    expect(site.store.waitingAnswers()).toHaveLength(2);
  });

  it('on a page that is out of date is refused, with the new version and the words still there', async () => {
    const open = await phone.page('beta');
    await put('beta', page({ commit: 'b'.repeat(40), steps: [] }), 'v2');
    const signOff = await phone.post('/items/beta/answers', { ...open.hidden, do: 'sign-off' });
    expect(signOff.status).toBe(409);
    expect(await signOff.text()).toContain('so nothing was signed off. This is the new version, bbbbbbb.');
    const sent = await phone.post('/items/beta/answers', { ...open.hidden, do: 'send', 'comment-A1': 'Red, <please>.', comment: 'All of it.' });
    expect(sent.status).toBe(409);
    // The new version has no step A1: its words are in the whole item's box.
    expect(await sent.text()).toContain('All of it.\nA1: Red, &#60;please&#62;.</textarea>');
    expect(site.store.waitingAnswers()).toEqual([]);
  });

  it('is taken only from a form this session was shown, on this site', async () => {
    const { hidden } = await phone.page('beta');
    expect((await phone.post('/items/beta/answers', { commit: COMMIT, do: 'sign-off' })).status).toBe(403);
    expect((await phone.post('/items/beta/answers', { ...hidden, do: 'sign-off' }, { Origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await phone.post('/items/no-such/answers', { ...hidden, do: 'sign-off' })).status).toBe(404);
    expect((await phone.post('/items/beta/answers', { ...hidden, do: 'send', comment: 'x'.repeat(600_000) })).status).toBe(413);
    expect(site.store.waitingAnswers()).toEqual([]);
  });

  it("isn't sent when it can't mean what it says", async () => {
    const send = async (fields: Record<string, string>): Promise<[number, string]> => {
      const r = await phone.answer('beta', fields);
      return [r.status, await r.text()];
    };
    const both = await send({ do: 'sign-off', comment: 'And this.' });
    expect(both[0]).toBe(409);
    expect(both[1]).toContain('You wrote comments too');
    expect(both[1]).toContain('And this.</textarea>');
    expect((await send({ do: 'send', comment: '  ' }))[0]).toBe(400);
    expect((await send({ do: 'send', comment: 'x'.repeat(2001) }))[0]).toBe(400);
    expect((await send({ do: 'send', 'comment-Z9': 'No such step.' }))[0]).toBe(400);
    expect((await send({ do: 'send', [`file-${'2'.repeat(16)}`]: '1' }))[0]).toBe(400);
    expect(site.store.waitingAnswers()).toEqual([]);
  });

  it('waits for no other once signed off, and a sign-off waits for the comments', async () => {
    await phone.answer('beta', { do: 'send', comment: 'Red.' });
    expect((await phone.page('beta')).html).not.toContain('value="sign-off"');
    expect((await phone.answer('beta', { do: 'sign-off' })).status).toBe(409);
    const [comment] = site.store.waitingAnswers();
    await pc('POST', `/api/answers/${comment.id}/result`, { done: false, reason: 'Not <now>.' });
    const refused = await phone.page('beta');
    expect(refused.html).toContain('Refused: Not &#60;now&#62;.');
    expect(refused.html).toContain('Send it again, for this version');
    await phone.answer('beta', { do: 'sign-off', [`file-${KEY}`]: '1' });
    expect(site.store.waitingAnswers().map((a) => a.kind)).toEqual(['file', 'sign-off']);
    expect((await phone.page('beta')).html).not.toContain('<textarea');
    const late = await phone.answer('beta', { do: 'send', comment: 'Wait!' });
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('<q>Wait!</q>');
    expect(await phone.text('/')).toContain('Nothing waits for you.');
  });

  it("is only a role's that may", async () => {
    await pc('POST', '/api/sync', { people: [{ ...MASON, role: 'reader' }] });
    const { html } = await phone.page('beta');
    expect(html).toContain('It says why');
    expect(html).not.toMatch(/<textarea|type="checkbox"|value="sign-off"/);
    expect((await phone.answer('beta', { do: 'sign-off' })).status).toBe(403);
    expect(mayDo('owner', 'sign-off')).toBe(true);
    expect(mayDo('toString', 'sign-off')).toBe(false);
  });
});

describe("the PC's calls", () => {
  it('need its token, and the site keeps only the hash of it', async () => {
    for (const token of ['', 'wrong', sha(Buffer.from(PC_TOKEN))]) {
      expect((await pc('POST', '/api/sync', { people: [STRANGER] }, token)).status).toBe(401);
      expect((await put('beta', page())).status).toBe(200);
    }
    await phone.signIn();
    expect((await phone.post('/api/sync', {})).status).toBe(401);
    expect(site.store.person(STRANGER.id)).toBeNull();
  });

  it('take only a file that is what its name says, and a page whose files are there', async () => {
    const more = Buffer.from('another');
    const name = `${sha(more)}.png`;
    expect(await (await pc('POST', '/api/media/missing', { names: [RECORDING, name] })).json()).toEqual({ names: [name] });
    expect(await (await put('beta', page({ recording: '', steps: [{ ...page().steps[0], shots: [{ file: name, width: 1, height: 1, caption: '' }] }] }))).json()).toEqual({ missing: [name] });
    expect((await pc('PUT', `/api/media/${name}`, SHOT)).status).toBe(400);
    expect((await pc('PUT', '/api/media/..%2f..%2fx.png', SHOT)).status).toBe(404);
    expect((await pc('PUT', `/api/media/${name.replace('.png', '.html')}`, more)).status).toBe(404);
    expect(fs.readdirSync(path.join(root, 'temp'))).toEqual([]);
    expect((await pc('PUT', `/api/media/${name}`, more)).status).toBe(200);
    for (const bad of [{ ...page(), commit: 'master' }, { ...page(), steps: [{ id: '"><script>' }] }, { ...page(), state: 'x' }, null]) expect((await pc('PUT', '/api/items/beta', { version: 'v', page: bad })).status).toBe(400);
    expect((await pc('POST', '/api/sync', { people: [{ login: 'x' }] })).status).toBe(400);
    expect((await pc('GET', '/api/items')).status).toBe(404);
  });

  it('take a page down, and the files only it used within the hour', async () => {
    const files = (): string[] => fs.readdirSync(path.join(root, 'media')).sort();
    expect(files()).toEqual([RECORDING, PICTURE].sort());
    await put('other', page({ recording: '' }));
    await pc('DELETE', '/api/items/beta');
    // Sent a moment ago, they may be for a page still on its way.
    expect(files()).toHaveLength(2);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61 * 60_000);
    await pc('POST', '/api/sync', { people: [MASON] });
    expect(files()).toEqual([PICTURE]);
    vi.restoreAllMocks();
    await phone.signIn();
    expect((await phone.open('/items/beta')).status).toBe(404);
  });
});

describe('recordings and screenshots', () => {
  it('are reached by a link that stops working, and play in parts', async () => {
    await phone.signIn();
    const r = await phone.open(`/media/beta/${RECORDING}`);
    expect(r.status).toBe(303);
    const link = r.headers.get('location')!;
    const all = await phone.open(link);
    expect([all.status, all.headers.get('content-type'), Buffer.from(await all.arrayBuffer()).equals(VIDEO)]).toEqual([200, 'video/mp4', true]);
    const range = async (value: string): Promise<[number, string | null, string]> => {
      const part = await phone.open(link, { headers: { Range: value } });
      return [part.status, part.headers.get('content-range'), await part.text()];
    };
    expect(await range('bytes=0-1')).toEqual([206, `bytes 0-1/${VIDEO.length}`, '01']);
    expect(await range('bytes=-9')).toEqual([206, `bytes ${VIDEO.length - 9}-${VIDEO.length - 1}/${VIDEO.length}`, 'recording']);
    expect((await range('bytes=900-'))[0]).toBe(416);
    expect((await phone.open(link.replace(/signature=./, 'signature=0').replace(/until=\d/, 'until=9'))).status).toBe(403);
    expect((await phone.open(link.replace(RECORDING, PICTURE))).status).toBe(403);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    expect((await phone.open(link)).status).toBe(403);
    vi.restoreAllMocks();
    expect((await phone.open(`/media/beta/${'0'.repeat(64)}.png`)).status).toBe(404);
  });

  it("are signed for the bucket as Amazon's own example is", () => {
    const url = signedAddress({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', region: 'us-east-1', key: 'test.txt', seconds: 86400, at: new Date('2013-05-24T00:00:00Z'),
      credentials: { id: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', session: '' },
    });
    expect(url).toContain('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  });

  it("go to the bucket with the instance's own role, asked for again only near its end", async () => {
    const asked: string[] = [];
    let until = Date.now() + 6 * 60 * 60_000;
    const role = instanceRole((async (url: string, init: RequestInit) => {
      asked.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`);
      return new Response(url.endsWith('/token') ? 'tok' : url.endsWith('/') ? 'review-role\n' : JSON.stringify({ AccessKeyId: 'ID', SecretAccessKey: 'SECRET', Token: 'SESSION', Expiration: new Date(until).toISOString() }));
    }) as typeof fetch);
    const sent: { method: string; url: string; body: string }[] = [];
    let status = 200;
    const bucket = new BucketStore('my-bucket', 'us-west-2', role, (async (url: string, init: RequestInit) => {
      sent.push({ method: init.method!, url, body: init.body ? await (init.body as Blob).text() : '' });
      return new Response('', { status });
    }) as typeof fetch);
    const file = path.join(root, 'x.png');
    fs.writeFileSync(file, SHOT);
    await bucket.put(PICTURE, file);
    await bucket.remove(PICTURE);
    const link = new URL(await bucket.link(PICTURE, 900));
    expect(asked).toEqual(['PUT /latest/api/token', 'GET /latest/meta-data/iam/security-credentials/', 'GET /latest/meta-data/iam/security-credentials/review-role']);
    expect(sent.map((s) => [s.method, s.body])).toEqual([['PUT', 'a screenshot'], ['DELETE', '']]);
    expect(link.origin).toBe(bucket.origin);
    expect(link.pathname).toBe(`/media/${PICTURE}`);
    expect([link.searchParams.get('X-Amz-Expires'), link.searchParams.get('X-Amz-Security-Token')]).toEqual(['900', 'SESSION']);
    expect(link.href).not.toContain('SECRET');
    status = 403;
    await expect(bucket.put(PICTURE, file)).rejects.toThrow('answered 403');
    await expect(bucket.link('../x', 9)).rejects.toThrow();
    until = 0;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60 * 60_000);
    await bucket.link(PICTURE, 900);
    expect(asked).toHaveLength(6);
  });

  it('keep to names of their own in the folder', async () => {
    const folder = new FolderStore(path.join(root, 'f'));
    await expect(folder.put('../x.png', 'x')).rejects.toThrow();
    expect(folder.open('../x.png', new URLSearchParams())).toBe('');
    expect([typeOf(RECORDING), typeOf('x.exe')]).toEqual(['video/mp4', 'application/octet-stream']);
    expect(mediaOf(page())).toEqual([RECORDING, PICTURE]);
  });
});

describe('the pages', () => {
  it("show the note's words as words, whatever is in them", async () => {
    const nasty = '<img src=x onerror=alert(1)> "quoted" &amp; [x](javascript:alert(1))';
    await put('beta', page({ name: nasty, about: nasty, run: nasty, warnings: [nasty], changed: [nasty], open: [{ title: nasty, lines: [nasty] }], comments: [{ text: nasty, done: true, answers: [nasty] }], noticed: [{ key: KEY, text: nasty, title: nasty, state: 'open' }], steps: [{ ...page().steps[0], part: nasty, text: nasty, expects: [{ text: nasty, held: true, saw: nasty }], notes: [nasty] }] }));
    await phone.signIn();
    for (const place of ['/', '/items/beta']) {
      const r = await phone.open(place);
      const html = await r.text();
      expect(html).toContain('&#60;img src=x');
      expect(html).not.toMatch(/<img src=x|href="javascript|<script/);
      expect(r.headers.get('content-security-policy')).toMatch(/^default-src 'none'.*form-action 'self'.*frame-ancestors 'none'/);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('have one style sheet, which anyone may read, and which fits a phone', async () => {
    const r = await new Browser(site.origin).open('/style.css');
    expect([r.status, r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual([200, 'text/css; charset=utf-8', 'public, max-age=300']);
    const css = await r.text();
    expect(css).toMatch(/button, \.button \{[^}]*min-height: 2\.75rem/);
    expect(css).toMatch(/video, img \{[^}]*width: 100%/);
    expect(await phone.text('/')).toContain('<link rel="stylesheet" href="/style.css">');
    const head = await phone.open('/style.css', { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length'), await head.text()]).toEqual([200, String(Buffer.byteLength(css)), '']);
  });

  it('read bold, code and links', () => {
    expect(rich('**Pay** shows `<b>**x**</b>` and [[Fix A|a fix]], [[Fix B]], [here](https://x.example)')).toBe('<strong>Pay</strong> shows <code>&#60;b&#62;**x**&#60;/b&#62;</code> and a fix, Fix B, here');
    expect(rich('a \\<b> \\[\\[c]] *so* 2*3*4')).toBe('a &#60;b&#62; [[c]] <em>so</em> 2*3*4');
  });

  it('say nothing of what went wrong inside', async () => {
    await phone.signIn();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(site.store, 'items').mockImplementation(() => { throw new Error('a secret path'); });
    const r = await phone.open('/');
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain('secret');
    expect(said).toHaveBeenCalledOnce();
    expect((await phone.open('/', { method: 'PATCH' })).status).toBe(405);
  });
});

describe('the site as installed', () => {
  const good = { REVIEW_ORIGIN: 'https://review.example.com', REVIEW_PC_TOKEN_SHA256: '0'.repeat(64), GITHUB_CLIENT_ID: 'c', GITHUB_CLIENT_SECRET: 'hush', REVIEW_DATA: '/var/lib/review-site', REVIEW_BUCKET: 'my-bucket', REVIEW_REGION: 'us-west-2' };

  it('starts only with every setting right, and names the wrong ones without their values', () => {
    expect(readSettings(good)).toMatchObject({ port: 8460, bucket: 'my-bucket', site: { timeZone: 'America/Los_Angeles', github: { web: 'https://github.com' } } });
    expect(() => readSettings({ ...good, REVIEW_ORIGIN: 'http://review.example.com', GITHUB_CLIENT_SECRET: 'two words', REVIEW_REGION: '', REVIEW_TIME_ZONE: 'Nowhere' })).toThrow(/^These settings are missing or can't be used: REVIEW_ORIGIN, GITHUB_CLIENT_SECRET, REVIEW_REGION, REVIEW_TIME_ZONE\.$/);
    expect(() => readSettings({})).toThrow('REVIEW_DATA');
  });

  it('has no packages, and starts no program', () => {
    const src = path.join(import.meta.dirname, '..', '..', 'site', 'src');
    for (const f of fs.readdirSync(src)) {
      const from = [...fs.readFileSync(path.join(src, f), 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect(from.filter((m) => !m.startsWith('./') && !m.startsWith('node:'))).toEqual([]);
      expect(from).not.toContain('node:child_process');
    }
  });

  it("reads only what is whole of the other side's words", () => {
    const a = { id: '00000000-0000-4000-8000-000000000001', item: 'beta', kind: 'comment', person: 1, login: 'x', at: '2026-12-26T18:00:00Z', commit: COMMIT, step: '', text: 'hi' };
    expect(readAnswer(a)).toEqual(a);
    for (const bad of [{ kind: 'run' }, { person: '1' }, { commit: 'HEAD' }, { step: 'A 1\n' }, { text: ' ' }, { at: 'now' }, { item: '../x' }, { kind: 'file' }]) expect(readAnswer({ ...a, ...bad })).toBeNull();
    expect(readPage(page())).toEqual(page());
    expect(readPeople([{ ...MASON, extra: 1 }])).toEqual([MASON]);
    expect(readPeople('x')).toBeNull();
  });
});
