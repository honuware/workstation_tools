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
