// node --experimental-strip-types --test packet/tests/slot-mail.test.mts
// Mailpit for each slot (plan 6b.3): D1's ports, the docker arguments, the secrets, and, when
// Docker is there, a real Mailpit that takes AUTH LOGIN over TLS (the way the server's mail helper
// logs in) and whose API the kit's email check reads.
import '../../core/src/testing/use-first-owner.mts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { connect } from 'node:tls';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MAILPIT_IMAGE, containerName, findTestHelper, mailPorts, mailSecrets, readStreamFile, runArguments, setSecretArguments,
  startMailpit, stopMailpit, waitForLive,
} from '../../streams/slot-mail.mts';
import { checkNewEmails, clearMessages } from '../checks/email.mts';
import { checksFromEnvironment } from '../checks/env.mts';

test('each slot gets its own mail ports, as D1 lists them: a is 21125 and 28125, b is 21225 and 28225', () => {
  assert.deepEqual(mailPorts('a'), { smtp: 21125, web: 28125 });
  assert.deepEqual(mailPorts('b'), { smtp: 21225, web: 28225 });
  assert.throws(() => mailPorts(''), /a letter a to z/);
  assert.throws(() => mailPorts('ab'), /a letter a to z/);
  const all = 'abcdefghijklmnopqrstuvwxyz'.split('').flatMap((s) => [mailPorts(s).smtp, mailPorts(s).web]);
  assert.equal(new Set(all).size, 52);
  // Nothing collides with a server (18080 + 100 a slot), ng serve (4200 + 10) or your own checkout.
  for (const port of all) assert.ok(![18080, 18180, 18280, 18081, 4200, 4300, 4210, 4310, 5400].includes(port));
});

test('no mail port is in a range Windows can reserve: this machine\'s dynamic range (1024 to 15000) or Windows\' default (49152 up)', () => {
  // Hyper-V reserves blocks of 100 from the dynamic range at boot; on 12/11 that took 1031-1530 and 7904-8503,
  // which held the old ports (1125, 8125, ...).
  for (const s of 'abcdefghijklmnopqrstuvwxyz') {
    for (const port of [mailPorts(s).smtp, mailPorts(s).web]) assert.ok(port > 15000 && port < 49152, `${s}: ${port}`);
  }
});

test('Mailpit starts on 127.0.0.1 only, accepts any login, over TLS, and the secrets point the server at it', () => {
  const args = runArguments('a');
  assert.equal(args[args.indexOf('--name') + 1], 'mailpit-a');
  assert.ok(args.includes('127.0.0.1:21125:1025') && args.includes('127.0.0.1:28125:8025'));
  assert.ok(args.includes('MP_SMTP_AUTH_ACCEPT_ANY=1') && args.includes('MP_SMTP_REQUIRE_TLS=1') && args.includes('MP_SMTP_TLS_CERT=sans:mailpit-a') && args.includes('MP_SMTP_TLS_KEY=sans:mailpit-a'));
  assert.equal(args[args.length - 1], MAILPIT_IMAGE);
  const published = args.filter((_, i) => args[i - 1] === '-p');
  assert.equal(published.length, 2);
  assert.ok(published.every((p) => p.startsWith('127.0.0.1:')), 'every port is bound to 127.0.0.1');
  assert.deepEqual(mailSecrets('b'), {
    mail_server_name: '127.0.0.1', mail_server_port: '21225', mail_server_method: 'login', mail_smtp_username: '', mail_app_password: 'scratch-not-a-real-password',
  });
  assert.equal(containerName('b'), 'mailpit-b');
  assert.deepEqual(setSecretArguments('mail_server_port', '21125'), ['--command=set_secret', '--key=mail_server_port', '--value=21125']);
});

test('finds a slot\'s stream.json and the app\'s test helper beside its server', () => {
  const folder = mkdtempSync(join(tmpdir(), 'slot-'));
  assert.throws(() => readStreamFile(folder), /No stream.json/);
  writeFileSync(join(folder, 'stream.json'), '\uFEFF' + JSON.stringify({ slot: 'a', repo: 'knottyyoga', env: { HONUWARE_DB_NAME: 'stream_ky_a' } }));
  assert.equal(readStreamFile(folder).slot, 'a');
  const build = join(folder, 'build');
  assert.throws(() => findTestHelper(join(build, 'server.exe')), /No \*_test_helper/);
  mkdirSync(join(build, 'src', 'test_helper'), { recursive: true });
  writeFileSync(join(build, 'src', 'test_helper', 'knottyyoga_test_helper.exe'), '');
  assert.equal(findTestHelper(join(build, 'server.exe')), join(build, 'src', 'test_helper', 'knottyyoga_test_helper.exe'));
});

test('a walkthrough script gets its checks from the environment the walkthrough stage sets: the ui folder, the baselines, Mailpit\'s page and API, spelling', async () => {
  const slot = mkdtempSync(join(tmpdir(), 'slot-'));
  writeFileSync(join(slot, 'stream.json'), JSON.stringify({ slot: 'b', server: { port: 18280 } }));
  const env = { WALK_PLAYWRIGHT: 'file:///C:/wt/ky/b/ui/node_modules/playwright/index.mjs', WALK_SLOT: slot, WALK_REPO: 'knottyyoga', WALK_ITEM: 'Beta 13.2' };
  const checks: any = await checksFromEnvironment({ env, walkthrough: 'site-tour' });
  assert.equal(checks.uiFolder.replace(/\\/g, '/'), 'C:/wt/ky/b/ui');
  assert.deepEqual(checks.baselines, { repo: 'knottyyoga', walkthrough: 'site-tour' });
  assert.deepEqual(checks.mailpit, { web: 'http://127.0.0.1:28225' });
  assert.deepEqual(checks.spelling, { repoFolder: slot, base: 'master', repo: 'knottyyoga' });
  assert.equal(((await checksFromEnvironment({ env, spellingBase: false })) as any).spelling, undefined);
  assert.equal(((await checksFromEnvironment({ env: { ...env, WALK_ITEM: 'Beta 13.2' } })) as any).baselines.walkthrough, 'Beta 13.2');
  await assert.rejects(() => checksFromEnvironment({ env: {} }), /WALK_PLAYWRIGHT/);
  // A repo with no server (no `server` in stream.json) has no Mailpit, so no mail check.
  writeFileSync(join(slot, 'stream.json'), JSON.stringify({ slot: 'b' }));
  assert.equal(((await checksFromEnvironment({ env })) as any).mailpit, undefined);
});

// ---- a real Mailpit, when Docker is there. Uses slot j's ports (22025, 29025) so a running slot is left alone.
function dockerUp(): boolean {
  try { execFileSync('docker', ['image', 'inspect', MAILPIT_IMAGE], { stdio: 'ignore' }); return true; } catch { return false; }
}

/** What mailio does for `login`: connect with TLS (`smtps`, certificate unchecked), EHLO, AUTH LOGIN with the user and password, then submit. */
function sendLikeMailio(port: number, user: string, password: string, subject: string, html: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false });
    const lines: string[] = [];
    const script = [
      ['EHLO localhost', /^250 /m], ['AUTH LOGIN', /^334 /m], [Buffer.from(user).toString('base64'), /^334 /m], [Buffer.from(password).toString('base64'), /^235 /m],
      [`MAIL FROM:<studio@example.test>`, /^250 /m], [`RCPT TO:<kit@example.test>`, /^250 /m], ['DATA', /^354 /m],
      [`From: Studio <studio@example.test>\r\nTo: Kit <kit@example.test>\r\nSubject: ${subject}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}\r\n.`, /^250 /m], ['QUIT', /^221 /m],
    ] as [string, RegExp][];
    let step = -1;
    let buffer = '';
    const next = () => { step++; if (step < script.length) socket.write(script[step][0] + '\r\n'); };
    socket.setTimeout(15000, () => { socket.destroy(); reject(new Error(`SMTP timed out at step ${step}: ${lines.join(' | ')}`)); });
    socket.on('error', reject);
    socket.on('data', (d) => {
      buffer += d.toString();
      const parts = buffer.split('\r\n');
      if (parts.length < 2 || !/^\d{3} /.test(parts[parts.length - 2])) return;   // a reply ends on a line like "250 OK"
      lines.push(buffer.trim());
      const ok = step < 0 ? /^220 /m.test(buffer) : script[step][1].test(buffer);
      buffer = '';
      if (!ok) { socket.destroy(); reject(new Error(`SMTP step ${step} (${step >= 0 ? script[step][0].slice(0, 20) : 'greeting'}) got: ${lines[lines.length - 1]}`)); return; }
      if (step === script.length - 1) { socket.end(); resolve(lines.join('\n')); return; }
      next();
    });
  });
}

test('a real Mailpit takes the AUTH LOGIN over TLS the mail helper uses, and the kit\'s email check reads, checks and screenshots what arrived',
  { skip: dockerUp() ? false : `Docker or ${MAILPIT_IMAGE} isn't there`, timeout: 120000 }, async () => {
    const slot = 'j';
    const { smtp, web } = await startMailpit(slot, () => undefined);
    try {
      const m = { web: `http://127.0.0.1:${web}` };
      await clearMessages(m);
      const transcript = await sendLikeMailio(smtp, 'studio@example.test', 'scratch-not-a-real-password', 'Your booking', '<html><body><p>Hello {first_name}</p><a href="http://127.0.0.1:1/dead">Receipt</a></body></html>');
      assert.match(transcript, /235 /);
      const shots: string[] = [];
      const results = await checkNewEmails(m, new Set(), { folder: mkdtempSync(join(tmpdir(), 'mail-')), screenshotPage: async (url) => { shots.push(url); } });
      assert.equal(results.length, 1);
      assert.equal(results[0].subject, 'Your booking');
      assert.deepEqual(results[0].placeholders, ['{first_name}']);
      assert.equal(results[0].links.filter((l) => !l.ok).length, 1);
      assert.match(shots[0], new RegExp(`^http://127\\.0\\.0\\.1:${web}/view/.+\\.html$`));
      const page = await fetch(shots[0]);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Hello \{first_name\}/);
    } finally {
      stopMailpit(slot, () => undefined);
    }
  });

// ---- waiting for Mailpit, with no Docker (the nightly Windows run, 12/19 and 12/20: the real-Mailpit test ended with "Promise resolution is still pending but the event loop has already resolved")
function serverThatHangsOnce(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    let requests = 0;
    const server = createServer((request, response) => {
      if (++requests === 1) return;   // a port Docker has opened, nothing behind it serving yet: never answered
      response.end('ok');
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/livez`, close: () => { server.closeAllConnections(); server.close(); } }));
  });
}

test('waitForLive gives up on a request nobody answers, asks again, and says false when nothing ever answers', async () => {
  const live = await serverThatHangsOnce();
  try {
    assert.equal(await waitForLive(live.url, 5, 10, 200), true);
    assert.equal(await waitForLive('http://127.0.0.1:1/livez', 3, 10, 200), false);
  } finally { live.close(); }
});

// The scenario that fails without the fix: a fetch with nothing behind it but its abort signal, which is how a port Docker has
// opened and nothing serves yet looked to Node on the nightly Windows run. A real server that never answers does not show it
// (undici keeps the socket, and with it the process, alive while the request is in flight), so the child's fetch is a stand-in
// that settles only when it is aborted. With AbortSignal.timeout's unreferenced timer, Node ends the child at its first await
// with exit 13 and no output.
test('waitForLive keeps its own process alive while a request waits on nothing but its timeout, so a caller with nothing else pending still gets its result', async () => {
  const module = pathToFileURL(join(import.meta.dirname, '..', '..', 'streams', 'slot-mail.mts')).href;
  const script = join(mkdtempSync(join(tmpdir(), 'wait-live-')), 'wait.mts');
  writeFileSync(script, [
    `import { waitForLive } from '${module}';`,
    'globalThis.fetch = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {',
    '  init.signal!.addEventListener("abort", () => reject(new Error("aborted")));',
    '})) as typeof fetch;',
    'console.log(await waitForLive("http://127.0.0.1:1/livez", 3, 10, 100));',
    '',
  ].join('\n'));
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.deepEqual({ code, out: out.trim() }, { code: 0, out: 'false' });
});
