// The review website on this machine, to look at and to walk through: the real site, made-up items in a scratch vault,
// the kernel's half collecting every few seconds, and a stand-in for GitHub that asks who to be. Nothing real is
// touched: no vault, no list, no GitHub, no AWS.
//
//   node --experimental-strip-types core\scripts\review-local.ts [--port 8471]
//
// The site is at http://localhost:<port> (a browser gives no passkey to a page at 127.0.0.1), and beside it, one port
// up, `/desk` stands in for this PC: it shows each item's note as it is, changes its code, writes a comment in it as if
// in Obsidian, runs `wst reviewPasskeys`, and shows the messages the owner would get. No passkey is confirmed at the start.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { esc } from '../../site/src/pages.ts';
import { getItem, listItems, prop } from '../src/items.ts';
import { parseArgs } from '../src/kernel.ts';
import { outboxPath } from '../src/paths.ts';
import { listPasskeys, reviewPasskeys, reviewSite } from '../src/review-site.ts';
import { codeOf } from '../../site/src/passkeys.ts';
import { fakeGitHub, localSite, OWNER, useSite, writePacket } from '../src/testing/review-world.ts';
import { makeWorld, writeItemNote } from '../src/testing/world.ts';
import { readText } from '../src/vault.ts';

const COLLECT_MS = 3000;
const port = Number(parseArgs(process.argv.slice(2)).port || 8471);
const w = makeWorld();

/** A few seconds of a test picture, when ffmpeg is on the machine; else a file that won't play. */
function recording(): Buffer | undefined {
  const file = path.join(w.root, 'recording.mp4');
  const r = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x400:rate=10:duration=8', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { windowsHide: true });
  return r.status === 0 ? fs.readFileSync(file) : undefined;
}

const branchOf = (name: string): string => prop(getItem(name), 'branch');
function change(name: string, text: string): void {
  w.git(w.repo, 'checkout', '--quiet', branchOf(name));
  w.commit(w.repo, 'greeting.txt', `${text}\n`, text);
  w.git(w.repo, 'checkout', '--quiet', 'master');
}

const video = recording();
for (const [name, since, changed] of [
  ['Beta 7.9', '2026-12-26T09:10:00', ''],
  ['Video W4', '2026-12-25T16:40:00', 'A video says how long it is, on its card and under its title (`4c1d2e3`).'],
  ['MB A4', '2026-12-26T11:25:00', 'Staff can move a booking to another day without cancelling it first (`9a8b7c6`).'],
]) {
  const branch = `claude/ky/${name.toLowerCase().replace(/ /g, '-')}`;
  w.git(w.repo, 'branch', branch, 'master');
  const file = writeItemNote(w, name, { status: 'for-you', stage: 'walkthrough', stage_state: 'done', branch, base: 'master', for_you_since: since }, 'For you');
  writePacket(w.vault, file, video);
  if (changed) fs.writeFileSync(file, readText(file).replace(/^- \*\*7\.9\*\* A declined card.*$/m, `- **7.9** ${changed}`));
  change(name, `${name}, first version`);
}

/** `wst reviewPasskeys` from the desk's form, and what it answered. */
let said = '';
async function passkeys(what: string, code: string): Promise<void> {
  try {
    said = (await reviewPasskeys(parseArgs([what, code].filter(Boolean)))).join('\n');
  } catch (e) {
    said = (e as Error).message;
  }
}

/** A sign-off in the owner's name that the site itself makes, as someone who had taken it over would. */
function madeUp(name: string): void {
  const item = site.store.items().find((i) => i.page.name === name);
  if (item) site.store.addAnswers(item.id, OWNER, item.page.commit, [{ kind: 'sign-off', step: '', text: '' }]);
}

const messages = (): string[] => (fs.existsSync(outboxPath()) ? readText(outboxPath()).trim().split('\n').map((l) => (JSON.parse(l) as { text: string }).text) : []);

function desk(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const url = new URL(req.url ?? '/', 'http://desk');
  if (url.pathname !== '/desk') return false;
  const name = url.searchParams.get('item') ?? '';
  const what = url.searchParams.get('do');
  if (req.method === 'POST' && (what === 'confirm' || what === 'remove')) {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => void passkeys(what, new URLSearchParams(body).get('code') ?? '').then(() => res.writeHead(303, { Location: '/desk' }).end()));
    return true;
  }
  if (req.method === 'POST' && listItems().some((i) => i.name === name)) {
    if (what === 'made-up') madeUp(name);
    if (what === 'change') change(name, `${name}, changed ${new Date().toISOString()}`);
    if (what === 'comment') {
      const { path: file } = getItem(name);
      fs.writeFileSync(file, readText(file).replace('- [ ] \n', '- [ ] Written in Obsidian.\n- [ ] \n'));
    }
    res.writeHead(303, { Location: '/desk' }).end();
    return true;
  }
  const button = (item: string, does: string, label: string): string => `<form method="post" action="/desk?item=${encodeURIComponent(item)}&amp;do=${does}"><button>${label}</button></form>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>The PC</title><style>body{font:1rem system-ui;margin:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #999;padding:.5rem}form{display:inline}button{min-height:2.75rem;margin:.25rem}</style><h1>The PC (stand-in)</h1><h2>Passkeys</h2>${listPasskeys().map((p) => `<p>${codeOf(p)}: ${esc(p.name)}</p>`).join('') || '<p>None confirmed.</p>'}<form method="post"><label>Code <input name="code" size="10"></label> <button formaction="/desk?do=confirm">wst reviewPasskeys confirm</button><button formaction="/desk?do=remove">wst reviewPasskeys remove</button></form>${said ? `<pre>${esc(said)}</pre>` : ''}<h2>Messages to the owner</h2>${messages().map((m) => `<p>${esc(m)}</p>`).join('') || '<p>None.</p>'}${listItems().map((i) => `<h2>${esc(i.name)}</h2>${button(i.name, 'change', "Change this item's code")}${button(i.name, 'comment', 'Write a comment in Obsidian')}${button(i.name, 'made-up', 'Have the site make up a sign-off')}<pre>${esc(i.text.split('\n').filter((l) => /^(status|signed_off|signed_off_by|signed_off_as):|^\s*- \[|^\s+- Filed/.test(l)).join('\n'))}</pre>`).join('')}`);
  return true;
}

const github = await fakeGitHub({ port: port + 1, ask: true, more: desk });
const site = await localSite(path.join(w.root, 'site'), { port, host: 'localhost', github });
useSite(site.origin, [OWNER], []);
console.log(`The review site: ${site.origin}\nThe PC beside it: ${github.origin}/desk\nThe scratch world: ${w.root}\nCtrl+C stops both.`);
for (;;) {
  for (const line of await reviewSite(new Date())) console.log(line);
  await new Promise((r) => setTimeout(r, COLLECT_MS));
}
