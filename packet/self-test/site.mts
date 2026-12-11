// The kit's self-test site (plan 6b.4, Done when C3): a tiny server with a clean page, a page
// with one planted fault of each kind, and a stand-in for Mailpit's API, so the kit's checks
// can be shown to find what they should, at every width, in both engines.
//
//   /clean    nothing wrong
//   /faults   overlap, an unlabelled button, a 30 px tap target, a 14 px input, a button
//             covered by a bar that only phones get, a console error, a server error
//             (/api/boom answers 500) and a slow request (/api/slow takes 1.5 s)
//   /mail/*   Mailpit's API as the kit uses it, with messages added through send()
//             (a `{placeholder}` left in one, a dead link in another)
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const CLEAN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Clean page</title>
<style>
:root { --touch-target-min: 44px; }
body { margin: 0; font: 16px/1.4 Arial, sans-serif; color: #111; background: #fff; }
main { max-width: 640px; margin: 0 auto; padding: 16px; }
h1 { font-size: 24px; margin: 0 0 8px; }
form { display: flex; flex-direction: column; gap: 8px; }
label { display: block; }
input { font: 16px Arial, sans-serif; width: 100%; box-sizing: border-box; height: 44px; padding: 0 8px; border: 1px solid #333; }
button { min-width: 44px; min-height: 44px; font: 16px Arial, sans-serif; padding: 0 16px; background: #0b3d91; color: #fff; border: 0; }
a.policy { display: inline-block; min-height: 44px; line-height: 44px; color: #0b3d91; }
</style></head>
<body><main>
<h1>Your pass</h1>
<p>Your class pass is ready to use.</p>
<form onsubmit="return false">
  <label for="name">Your name</label>
  <input id="name" autocomplete="name">
  <button type="submit">Save</button>
</form>
<p><a class="policy" href="/ok-link">Read the policy</a></p>
</main></body></html>`;

export const FAULTS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Faults page</title>
<style>
:root { --touch-target-min: 44px; }
body { margin: 0; font: 16px/1.4 Arial, sans-serif; color: #111; background: #fff; }
main { max-width: 640px; margin: 0 auto; padding: 16px; }
h1 { font-size: 24px; margin: 0 0 8px; }
button { font: 16px Arial, sans-serif; background: #0b3d91; color: #fff; border: 0; }
label { display: block; margin-top: 12px; }
/* Only phones get this bar: narrow windows, and a phone on its side (short ones). */
#bar { display: none; position: fixed; left: 0; right: 0; bottom: 0; height: 80px; background: #222; z-index: 10; }
@media (max-width: 500px), (max-height: 500px) { #bar { display: block; } }
</style></head>
<body><main>
<h1>Faults</h1>
<!-- overlap: a button drawn over the order total -->
<div id="ov" style="position:relative;height:60px"><span>Order total $42.00</span><button style="position:absolute;left:0;top:0;width:200px;height:44px">Apply</button></div>
<!-- an unlabelled button -->
<button id="unlabelled" style="width:44px;height:44px"><svg width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button>
<!-- a 30 px tap target -->
<button id="tiny" style="width:30px;height:30px;padding:0">x</button>
<!-- a 14 px input -->
<label for="promo">Promo code</label>
<input id="promo" style="font:14px Arial,sans-serif;height:44px;width:100%;box-sizing:border-box">
<!-- a button the bar covers, on phones -->
<button id="covered" style="position:fixed;left:16px;bottom:16px;width:140px;height:48px;z-index:1">Pay now</button>
<div id="bar"></div>
</main>
<script>
console.error('planted console error');
fetch('/api/boom').catch(function () {});
fetch('/api/slow').catch(function () {});
</script>
</body></html>`;

// ---------------------------------------------------------------- 6d.3 and 6d.4 pages
//
// Each check of plan 6d.3 and 6d.4 has a clean page and a page with its faults planted:
//   /platform-clean  /platform-faults   inline style, the theme (font, weight, colour), studio text
//   /keyboard-clean  /keyboard-faults   a control Tab can't reach, a button that shows no focus
//   /keyboard-trap                      an input that takes focus back
//   /aria?v=1|2                         what a screen reader is told, changed between the two
//   /zoom-clean      /zoom-faults       text at 200%: a clipped button, a cut card, a sideways scroll
//   /dates-clean     /dates-faults      class times and dates in the studio's zone and the viewer's

/** The made-up second studio's theme, as the checks read it (theme.mts, a roles file). */
export const SECOND_STUDIO_THEME = {
  roles: {
    body: { family: 'Zebra Sans', weight: [400, 700], size: ['16px', '14px'], colour: ['#1f2a44', '#ffffff'] },
    heading: { family: 'Zebra Serif', weight: 700, size: ['24px', '32px'], colour: '#1f2a44' },
    link: { family: 'Zebra Sans', weight: 400, size: '16px', colour: '#0a5c8a' },
  },
};

/** What the second studio's run must not show; the clean pages say "Zebra Lotus Wellness" and nothing of ours. */
export const SELF_TEST_PHRASES = ['Knotty Yoga', '2545 152nd Ave'];

const PLATFORM_CSS = `
:root { --touch-target-min: 44px; }
body { margin: 0; font: 400 16px/1.4 "Zebra Sans", Arial, sans-serif; color: #1f2a44; background: #fff; }
main { max-width: 640px; margin: 0 auto; padding: 16px; }
h1, h2 { font-family: "Zebra Serif", Georgia, serif; font-weight: 700; color: #1f2a44; margin: 0 0 8px; }
h1 { font-size: 32px; }
h2 { font-size: 24px; }
a { color: #0a5c8a; }
button { min-height: 44px; min-width: 44px; font: 700 16px "Zebra Sans", Arial, sans-serif; padding: 0 16px; background: #0a5c8a; color: #fff; border: 0; }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid #0a5c8a; outline-offset: 2px; }
input { height: 44px; font: 400 16px "Zebra Sans", Arial, sans-serif; color: #1f2a44; }
`;

export const PLATFORM_CLEAN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zebra Lotus Wellness</title>
<meta name="description" content="Classes at Zebra Lotus Wellness">
<style>${PLATFORM_CSS}</style></head>
<body><main>
<h1>Zebra Lotus Wellness</h1>
<p>Welcome. Your class pass is ready to use.</p>
<p><a href="/ok-link">Read the policy</a></p>
<button type="button">Book</button>
<!-- what Material and the CDK put inline: allowed by name -->
<div class="cdk-overlay-container"><div class="cdk-overlay-pane" style="position: static;"></div></div>
<mat-progress-bar style="transform: scaleX(0.4); display: block;"></mat-progress-bar>
</main></body></html>`;

export const PLATFORM_FAULTS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Knotty Yoga</title>
<style>${PLATFORM_CSS}
.legacy-note { font-weight: 600; }
h2.old-font { font-family: Roboto, Arial, sans-serif; }
.brand-red { color: #ed1c26; }
</style></head>
<body><main>
<h1>Platform faults</h1>
<div id="spaced" style="margin-top: 8px">Spaced by an inline style</div>
<p class="legacy-note">A note in a weight the theme doesn't have</p>
<h2 class="old-font">A heading in another studio's font</h2>
<p class="brand-red">Text in a colour outside the palette</p>
<p>Welcome to Knotty Yoga, where you will feel at home.</p>
<div class="cdk-overlay-container"><div class="cdk-overlay-pane" style="position: static;"></div></div>
<mat-progress-bar style="transform: scaleX(0.4); display: block;"></mat-progress-bar>
</main></body></html>`;

const KEYBOARD_CSS = `
body { margin: 0; font: 16px/1.4 Arial, sans-serif; color: #111; background: #fff; }
main { max-width: 640px; margin: 0 auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; align-items: flex-start; }
button, a, input { min-height: 44px; min-width: 44px; font: 16px Arial, sans-serif; }
button { background: #0b3d91; color: #fff; border: 0; padding: 0 16px; }
a { display: inline-block; line-height: 44px; color: #0b3d91; }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid #e11d48; outline-offset: 2px; }
`;

export const KEYBOARD_CLEAN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Keyboard clean</title><style>${KEYBOARD_CSS}</style></head>
<body><main>
<a href="/ok-link">Read the policy</a>
<input aria-label="Your name">
<button type="button">Save</button>
<button type="button" onclick="document.title='saved'">Cancel</button>
</main></body></html>`;

export const KEYBOARD_FAULTS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Keyboard faults</title><style>${KEYBOARD_CSS}
#nofocus:focus, #nofocus:focus-visible { outline: none; }
.fake { display: inline-block; padding: 12px 16px; background: #0b3d91; color: #fff; cursor: pointer; }
</style></head>
<body><main>
<a href="/ok-link">Read the policy</a>
<button type="button" id="nofocus">Looks the same focused</button>
<div class="fake" role="button" id="fake" onclick="document.title='clicked'">Pay with a div</div>
<button type="button">Save</button>
</main></body></html>`;

export const KEYBOARD_TRAP_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Keyboard trap</title><style>${KEYBOARD_CSS}</style></head>
<body><main>
<button type="button">First</button>
<input id="trap" aria-label="Takes focus back" onblur="setTimeout(function () { document.getElementById('trap').focus(); }, 0)">
<button type="button">After the trap</button>
</main></body></html>`;

export function ariaPage(version: string): string {
  const second = version === '2';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Aria ${version}</title></head>
<body><main><h1>Your pass</h1>
<button type="button">${second ? 'Buy now' : 'Save'}</button>
${second ? '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="A decorative studio photo">' : ''}
</main></body></html>`;
}

export const ZOOM_CLEAN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Zoom clean</title>
<style>
body { margin: 0; font: 1rem/1.4 Arial, sans-serif; color: #111; }
main { padding: 1rem; }
.btn { min-height: 44px; font: 1rem Arial, sans-serif; padding: 0.5rem 1rem; background: #0b3d91; color: #fff; border: 0; }
.card { padding: 0.5rem; border: 1px solid #333; }
</style></head>
<body><main>
<h1>Your pass</h1>
<button class="btn" type="button">Reserve your place</button>
<div class="card"><p>Doors open ten minutes before class starts, and the studio is on the second floor.</p></div>
<p>A label that can wrap onto a second line when the text is large</p>
</main></body></html>`;

export const ZOOM_FAULTS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Zoom faults</title>
<style>
body { margin: 0; font: 1rem/1.4 Arial, sans-serif; color: #111; }
main { padding: 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 8px; }
.btn { width: 190px; height: 44px; overflow: hidden; white-space: nowrap; font: 1rem Arial, sans-serif; padding: 0 8px; background: #0b3d91; color: #fff; border: 0; }
.card { height: 80px; overflow: hidden; padding: 0.5rem; border: 1px solid #333; margin: 12px 0; }
.nowrap { white-space: nowrap; }
</style></head>
<body><main>
<h1>Your pass</h1>
<button class="btn" type="button">Reserve your place</button>
<div class="card"><p>Doors open ten minutes before class starts, and the studio is on the second floor.</p></div>
<p class="nowrap">A label that never wraps at all</p>
</main></body></html>`;

/** The class is at 6:00 PM on December 10, 2026 in Los Angeles: 2026-12-11T02:00:00Z. */
const CLASS_INSTANT = '2026-12-11T02:00:00Z';

export const DATES_CLEAN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Dates clean</title></head>
<body><main><h1>Flow yoga</h1><p id="when"></p>
<script>
var when = new Date('${CLASS_INSTANT}');
document.getElementById('when').textContent = 'Starts ' + when.toLocaleDateString(undefined, { timeZone: 'America/Los_Angeles', dateStyle: 'long' })
  + ' at ' + when.toLocaleTimeString(undefined, { timeZone: 'America/Los_Angeles', timeStyle: 'short' });
</script></main></body></html>`;

export const DATES_FAULTS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Dates faults</title></head>
<body><main><h1>Flow yoga</h1><p id="when"></p><p>Pass expires 12/25/2026</p>
<script>
var when = new Date('${CLASS_INSTANT}');
document.getElementById('when').textContent = 'Starts ' + when.toLocaleDateString(undefined, { dateStyle: 'long' })
  + ' at ' + when.toLocaleTimeString(undefined, { timeStyle: 'short' });
</script></main></body></html>`;

export interface SentMail { subject: string; html: string; text?: string }

export interface SelfTestSite {
  origin: string;
  /** Pass as the kit's `mailpit: { web }`. */
  mailWeb: string;
  send(mail: SentMail): void;
  close(): Promise<void>;
}

export async function startSelfTestSite(options: { slowMs?: number } = {}): Promise<SelfTestSite> {
  const slowMs = options.slowMs ?? 1500;
  const messages: { ID: string; Subject: string; HTML: string; Text: string }[] = [];
  const timers = new Set<NodeJS.Timeout>();
  const hanging = new Set<ServerResponse>();

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const send = (status: number, type: string, body: string) => { response.writeHead(status, { 'content-type': type }); response.end(body); };
    const path = url.pathname;
    if (path === '/clean') return send(200, 'text/html; charset=utf-8', CLEAN_PAGE);
    if (path === '/faults') return send(200, 'text/html; charset=utf-8', FAULTS_PAGE);
    const page = (html: string) => send(200, 'text/html; charset=utf-8', html);
    if (path === '/platform-clean') return page(PLATFORM_CLEAN_PAGE);
    if (path === '/platform-faults') return page(PLATFORM_FAULTS_PAGE);
    if (path === '/keyboard-clean') return page(KEYBOARD_CLEAN_PAGE);
    if (path === '/keyboard-faults') return page(KEYBOARD_FAULTS_PAGE);
    if (path === '/keyboard-trap') return page(KEYBOARD_TRAP_PAGE);
    if (path === '/aria') return page(ariaPage(url.searchParams.get('v') ?? '1'));
    if (path === '/zoom-clean') return page(ZOOM_CLEAN_PAGE);
    if (path === '/zoom-faults') return page(ZOOM_FAULTS_PAGE);
    if (path === '/dates-clean') return page(DATES_CLEAN_PAGE);
    if (path === '/dates-faults') return page(DATES_FAULTS_PAGE);
    if (path === '/ok-link') return send(200, 'text/html', '<!doctype html><title>Policy</title><p>The policy.</p>');
    if (path === '/api/ok') return send(200, 'application/json', '{"ok":true}');
    if (path === '/api/boom') return send(500, 'application/json', '{"error":"planted server error"}');
    if (path === '/api/slow') {
      const timer = setTimeout(() => { timers.delete(timer); send(200, 'application/json', '{"slow":true}'); }, slowMs);
      timers.add(timer);
      return;
    }
    if (path === '/api/hang') { hanging.add(response); return; }   // never answers: a request that never ends
    if (path === '/stuck') {
      return send(200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Stuck</title></head>`
        + `<body><main><h1>Loading</h1><div role="progressbar" aria-label="Loading" style="width:40px;height:40px;border:4px solid #0b3d91"></div>`
        + `<button type="submit" style="min-height:44px">Pay</button></main><script>fetch('/api/hang').catch(function () {});</script></body></html>`);
    }
    if (path === '/favicon.ico') return send(204, 'image/x-icon', '');
    if (path === '/mail/api/v1/messages') {
      if (request.method === 'DELETE') { messages.length = 0; return send(200, 'text/plain', 'ok'); }
      return send(200, 'application/json', JSON.stringify({ total: messages.length, messages: messages.map((m) => ({ ID: m.ID, Subject: m.Subject })) }));
    }
    const one = /^\/mail\/api\/v1\/message\/([^/]+)$/.exec(path);
    if (one) {
      const m = messages.find((x) => x.ID === decodeURIComponent(one[1]));
      return m ? send(200, 'application/json', JSON.stringify(m)) : send(404, 'text/plain', 'no such message');
    }
    const view = /^\/mail\/view\/([^/]+)\.html$/.exec(path);
    if (view) {
      const m = messages.find((x) => x.ID === decodeURIComponent(view[1]));
      return m ? send(200, 'text/html; charset=utf-8', m.HTML) : send(404, 'text/plain', 'no such message');
    }
    send(404, 'text/html', '<!doctype html><title>Not found</title><p>Not found.</p>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    mailWeb: `${origin}/mail`,
    send(mail) {
      messages.push({ ID: `m${messages.length + 1}`, Subject: mail.subject, HTML: mail.html, Text: mail.text ?? '' });
    },
    close() {
      for (const t of timers) clearTimeout(t);
      for (const r of hanging) r.destroy();
      server.closeAllConnections?.();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
