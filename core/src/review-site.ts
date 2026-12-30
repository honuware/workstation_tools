// The review website, from this PC's side (Workflow.md § The review website): sends the items that wait for the owner to
// the site, takes down the ones that don't, and collects what he answered there. The site (site\) never reaches this
// PC, and isn't trusted: each answer is checked here again, against this PC's own list of people and the item as it is
// now, and then written into the note as if it had been made in Obsidian. A sign-off also has to be signed by a passkey
// on this PC's own list, for that item and commit (site\src\passkeys.ts): the site can't make one up.
//
// With no site set up (no review_site.json) nothing here runs, and no call is made.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codeOf, usableKey, whyNotSigned } from '../../site/src/passkeys.ts';
import { ANSWER_ID, mayDo, mediaOf, readAnswer, readPasskeys, readPeople, ROLES } from '../../site/src/protocol.ts';
import type { Answer, Passkey, Person, SyncAnswer } from '../../site/src/protocol.ts';
import { isFinished, listItems, openTweaks, prop } from './items.ts';
import type { Item } from './items.ts';
import { appendJsonl, flag, Refusal, writeItem, writeNoteBody } from './kernel.ts';
import type { Args } from './kernel.ts';
import { queueNotice } from './notify.ts';
import { displayTime, localStamp, now, stateDir } from './paths.ts';
import { clean, onlyOwner, siteOrigin } from './platform.ts';
import { commitOf, noticedOf, pageOf, siteId, stateOf } from './review-page.ts';
import type { Known } from './review-page.ts';
import { BY_SITE } from './signoff.ts';
import { folderFor } from './tick.ts';
import { asBool, readText, safeMarkdown, setSection, sleep, VaultError, withLock, writeText } from './vault.ts';

const COMMENTS = "Anything you'd like different?";
const CALL_MS = 60_000;
const UPLOAD_MS = 5 * 60_000;
/** How long the site may not answer before the owner hears of it. */
const SILENT_MS = 30 * 60_000;

// ---------------------------------------------------------------- the site, its token, and who may answer

const siteFile = (): string => process.env.WST_REVIEW_SITE_FILE || path.join(process.env.USERPROFILE || os.homedir(), '.wst', 'review_site.json');
const peopleFile = (): string => path.join(path.dirname(siteFile()), 'review_people.json');
const passkeysFile = (): string => path.join(path.dirname(siteFile()), 'review_passkeys.json');
/** Every answer collected, with who gave it and what became of it: this PC's own record. */
export const answersLog = (): string => path.join(stateDir(), 'review-answers.jsonl');
const stateFile = (): string => path.join(stateDir(), 'review-site.json');
/** The sign-off being written, with its message: still there afterwards only when that was cut off part-way. */
const signingFile = (): string => path.join(stateDir(), 'review-signing.json');

export const reviewSiteIsSet = (): boolean => fs.existsSync(siteFile());

/** `wst saveReviewSite <address>`: makes the token this PC calls with, and prints its hash, which is all the site gets. */
export function saveReviewSite(args: Args): string[] {
  onlyOwner('saveReviewSite', 'the review site');
  if (args._.length !== 1) throw new Refusal("saveReviewSite takes the site's address, like https://review.example.com.", 2);
  const site = siteOrigin(args._[0], 'The review site');
  const token = randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(siteFile()), { recursive: true });
  fs.writeFileSync(siteFile(), JSON.stringify({ site, token }), { mode: 0o600 });
  return [
    `Saved. Finished items go to ${site} from the next tick on (${siteFile()}).`,
    "The site's REVIEW_PC_TOKEN_SHA256, which is no secret:",
    createHash('sha256').update(token).digest('hex'),
  ];
}

export function listPeople(): Person[] {
  if (!fs.existsSync(peopleFile())) return [];
  let people: Person[] | null = null;
  try {
    people = readPeople(JSON.parse(readText(peopleFile())));
  } catch {
    /* refused below */
  }
  if (!people) throw new Refusal(`${peopleFile()} can't be read, so no answer is taken: put it right, or delete it and run \`wst reviewPeople add\` again.`);
  return people;
}

/** `wst reviewPeople`, `… add <GitHub login> --id <GitHub's number> --name "<name>" [--role owner]`, `… remove <login>`. */
export function reviewPeople(args: Args): string[] {
  onlyOwner('reviewPeople', 'the review site');
  return withLock(() => changePeople(args));
}

/** Under the caller's lock, as every change to either list is, so that no two commands undo each other. */
function changePeople(args: Args): string[] {
  const [what = '', login = ''] = args._;
  const people = listPeople();
  const show = (list: Person[]): string[] => (list.length ? list.map((p) => `${p.name}: ${p.login} (${p.id}), ${p.role}`) : ['Nobody is on the list, so nobody can sign in.']);
  if (!what) return show(people);
  if (!['add', 'remove'].includes(what) || !/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new Refusal('reviewPeople takes add or remove, and a GitHub login.', 2);
  const others = people.filter((p) => p.login.toLowerCase() !== login.toLowerCase());
  const out: string[] = [];
  if (what === 'remove') {
    if (others.length === people.length) throw new Refusal(`${login} isn't on the list.`);
    // Theirs go too: added again one day, they start with none.
    const passkeys = listPasskeys();
    const left = passkeys.filter((k) => others.some((p) => p.id === k.person));
    if (left.length < passkeys.length) {
      savePasskeys(left);
      out.push(`Passkeys removed with them: ${passkeys.length - left.length}.`);
    }
  } else {
    const id = Number(flag(args, 'id'));
    const role = flag(args, 'role') || 'owner';
    if (!Number.isSafeInteger(id) || id < 1) throw new Refusal(`Give GitHub's number for ${login} as --id: it's the "id" on https://api.github.com/users/${login}. A login can change hands; the number can't.`, 2);
    if (!Object.hasOwn(ROLES, role)) throw new Refusal(`There's no role ${role}; there is ${Object.keys(ROLES).join(', ')}.`, 2);
    if (others.some((p) => p.id === id)) throw new Refusal(`The number ${id} is on the list already, under another login.`);
    others.push({ id, login, name: flag(args, 'name') || login, role });
  }
  fs.mkdirSync(path.dirname(peopleFile()), { recursive: true });
  fs.writeFileSync(peopleFile(), JSON.stringify(others, null, 2));
  return [...show(others), ...out, 'The site has the list from the next tick on.'];
}

/** The confirmed passkeys. Read again for each sign-off, so one that's removed stops working at once. */
export function listPasskeys(): Passkey[] {
  if (!fs.existsSync(passkeysFile())) return [];
  let passkeys: Passkey[] | null = null;
  try {
    passkeys = readPasskeys(JSON.parse(readText(passkeysFile())));
  } catch {
    /* refused below */
  }
  if (!passkeys) throw new Refusal(`${passkeysFile()} can't be read, so no answer is taken: put it right, or delete it and add the passkeys again.`);
  return passkeys;
}

const savePasskeys = (passkeys: Passkey[]): void => writeText(passkeysFile(), JSON.stringify(passkeys, null, 2));

/**
 * `wst reviewPasskeys`, `… confirm <code>`, `… remove <code>`. Confirming asks the site for the passkeys added there, and
 * works out each one's code here. It never lists the codes that wait: the one to type is the one on his device.
 */
export async function reviewPasskeys(args: Args): Promise<string[]> {
  onlyOwner('reviewPasskeys', 'the review site');
  const [what = '', typed = ''] = args._;
  const passkeys = listPasskeys();
  const line = (p: Passkey): string => `${codeOf(p)}: ${listPeople().find((x) => x.id === p.person)?.name ?? `nobody on the list (${p.person})`}, "${clean(p.name)}", added ${displayTime(new Date(p.at))}`;
  if (!what) return passkeys.length ? passkeys.map(line) : ['No passkey is confirmed, so nothing can be signed off on the site.'];
  const code = String(typed).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/^(.{4})(.{4})$/, '$1-$2');
  if (!['confirm', 'remove'].includes(what) || args._.length !== 2 || code.length !== 9) throw new Refusal('reviewPasskeys takes confirm or remove, and a code like K7QF-2M9X.', 2);
  const has = (p: Passkey): boolean => codeOf(p) === code;
  if (what === 'remove') {
    return withLock(() => {
      const latest = listPasskeys();
      const gone = latest.filter(has);
      if (!gone.length) throw new Refusal(`No confirmed passkey has the code ${code}: \`wst reviewPasskeys\` lists them.`);
      const removed = gone.map((p) => `Removed. ${line(p)}`);
      savePasskeys(latest.filter((p) => !has(p)));
      return [...removed, 'A sign-off with it is refused from now on.'];
    });
  }
  if (passkeys.some(has)) return ['That one is confirmed already.'];
  const waiting = readPasskeys((await call(readSite(), 'GET', '/api/passkeys')).passkeys);
  if (!waiting) throw new Refusal("the review site answered without a list of passkeys: is it the same version as this PC's half?");
  const found = waiting.filter(has);
  if (!found.length) throw new Refusal(`No passkey with the code ${code} waits on the site. Check it against the page on your device; one that waited a day is dropped, and can be added again.`);
  if (found.length > 1) throw new Refusal(`${found.length} passkeys have the code ${code}, which doesn't happen by chance: confirm none, and look at who can sign in.`);
  const [passkey] = found;
  if (!usableKey(passkey.key)) throw new Refusal("That passkey's key is of no kind this PC can check.");
  // Both lists are read again now: the site may take a minute to answer, and what was removed meanwhile stays removed.
  return withLock(() => {
    const latest = listPasskeys();
    if (latest.some(has)) return ['That one is confirmed already.'];
    if (!listPeople().some((p) => p.id === passkey.person)) throw new Refusal("That passkey is for someone who isn't on the list of people (`wst reviewPeople`).");
    if (latest.some((p) => p.id === passkey.id)) throw new Refusal('Another passkey with the same id is confirmed already: remove that one first.');
    savePasskeys([...latest, passkey]);
    return [`Confirmed. ${line(passkey)}`, 'Not yours? `wst reviewPasskeys remove` and the code. The site has it from the next tick on.'];
  });
}

interface Site { origin: string; token: string }

function readSite(): Site {
  let saved: Record<string, unknown> = {};
  try {
    saved = Object(JSON.parse(readText(siteFile())));
  } catch {
    /* refused below, without a word of what's in it */
  }
  if (typeof saved.site !== 'string' || typeof saved.token !== 'string' || !/^[0-9a-f]{64}$/.test(saved.token)) throw new Refusal(`${siteFile()} can't be read: run \`wst saveReviewSite <the site>\` again.`);
  return { origin: siteOrigin(saved.site, 'The review site'), token: saved.token };
}

/** One call. A redirect is refused, so the token never goes to another site. */
async function call(site: Site, method: string, route: string, body?: unknown): Promise<Record<string, unknown>> {
  const file = Buffer.isBuffer(body);
  let status: number;
  let text: string;
  try {
    const answer = await fetch(site.origin + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(file ? UPLOAD_MS : CALL_MS),
      headers: { Authorization: `Bearer ${site.token}`, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
      body: file ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body),
    });
    status = answer.status;
    text = await answer.text();
  } catch (e) {
    const cause = (e as Error & { cause?: { code?: string } }).cause;
    throw new Refusal(`${method} ${route} didn't answer (${cause?.code ?? (e as Error).message}).`);
  }
  if (status === 401) throw new Refusal(`the review site refused this PC's token: its REVIEW_PC_TOKEN_SHA256 isn't this token's.`);
  if (status < 200 || status > 299) throw new Refusal(`${method} ${route} answered ${status}.`);
  try {
    return Object(JSON.parse(text));
  } catch {
    throw new Refusal(`${method} ${route} didn't answer with JSON.`);
  }
}

// ---------------------------------------------------------------- an answer, checked and written

export interface Result { done: boolean; reason: string }
const done = (reason = ''): Result => ({ done: true, reason });
const refused = (reason: string): Result => ({ done: false, reason });
const shown = (commit: string): string => commit.split('+').map((c) => c.slice(0, 7)).join(' + ');

/** A comment as one line of the note: what could open a link, a comment or code in it is only text. */
export function commentLine(step: string, text: string): string {
  const one = clean(text.replace(/\s+/g, ' ')).trim();
  const closed = (one.match(/`/g) ?? []).length % 2 ? one.replace(/`/g, "'") : one;
  return `${step ? `${step}: ` : ''}${safeMarkdown(closed).replace(/\[\[/g, '\\[\\[').replace(/%%/g, '\\%\\%').replace(/\$\$/g, '\\$\\$')}`;
}

/** The note with the comment under its heading, after what's there and before the empty box the template leaves. */
export function addComment(text: string, line: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(`## ${COMMENTS}`);
  if (start < 0) return setSection(text, COMMENTS, [`- [ ] ${line}`]);
  let end = lines.findIndex((l, n) => n > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  while (end > start + 1 && /^\s*(- \[ \]\s*)?$/.test(lines[end - 1])) end--;
  lines.splice(end, 0, `- [ ] ${line}`);
  return lines.join(nl);
}

/** `as` is the note's `signed_off_as`: who, which commit and when. */
interface Signing { id: string; item: string; as: string; text: string }

function readSigning(): Signing | null {
  try {
    return Object(JSON.parse(readText(signingFile()))) as Signing;
  } catch {
    return null;
  }
}

function tellSignedOff(signing: Signing): Result {
  queueNotice({ item: signing.item, key: `site-sign-off:${signing.id}`, urgent: true, text: signing.text });
  fs.rmSync(signingFile(), { force: true });
  return done('Signed off: it merges next.');
}

/**
 * The rest of a sign-off that was cut off once the note had it and before its message was written: the owner is told now,
 * wherever the item is by then, as its merge may have started. Null for any other answer, and when the sign-off in the
 * note isn't this one any more.
 */
function finishSignOff(a: Answer): Result | null {
  const signing = a.kind === 'sign-off' ? readSigning() : null;
  if (signing?.id !== a.id) return null;
  const item = listItems().find((i) => i.name === signing.item);
  const stands = item && asBool(item.props.signed_off) && prop(item, 'signed_off_by') === BY_SITE && prop(item, 'signed_off_as') === signing.as;
  return stands ? tellSignedOff(signing) : null;
}

/** Writes the answer into the item's note, or says why not. Under the caller's lock, on the note as it's read here. */
function write(a: Answer, person: Person, item: Item, at: Date): Result {
  const signedOff = asBool(item.props.signed_off);
  if (a.kind === 'comment') {
    if (signedOff) return refused(`${item.name} is signed off, so it merges as it is.`);
    const line = commentLine(a.step, a.text);
    // Written before, by a run that stopped before it could say so; or the same words, in Obsidian. Only one still open
    // counts: the same words after a ticked one say that it isn't right yet.
    const there = openTweaks(item).some((l) => l.replace(/^\s*- \[ \]\s+/, '').trim() === line);
    if (!there) writeNoteBody(item, (text) => addComment(text, line));
    return done("It's in the note.");
  }
  if (a.kind === 'file') {
    const n = noticedOf(item.text).find((x) => x.key === a.text);
    if (!n) return refused("That isn't on the item's list any more.");
    if (n.state === 'filed') return done('It was filed already.');
    if (n.state === 'open') {
      writeNoteBody(item, (text) => {
        const nl = text.includes('\r\n') ? '\r\n' : '\n';
        const lines = text.split(/\r?\n/);
        lines[n.box] = lines[n.box].replace('[ ]', '[x]');
        return lines.join(nl);
      });
    }
    return done(signedOff ? "It's ticked, and filed next." : "It's ticked, and filed once the item is signed off.");
  }
  if (signedOff) return done('It was signed off already.');
  // Ticked in Obsidian, the comments would be done first and merged with no one's look. A sign-off here names what was looked at.
  if (openTweaks(item).length) return refused('There are comments in the note that are not done yet: sign off the version that has them.');
  // The device's prompt doesn't say what it signs, so the message does, and at any hour: the merge may start within a minute.
  const signing: Signing = {
    id: a.id, item: item.name, as: `${person.login}, ${shown(a.commit)}, ${displayTime(at)}`,
    text: `${person.name} signed off ${item.name} on the review website (${shown(a.commit)}): it merges next. If that isn't the one you meant, untick signed_off in its note.`,
  };
  // Kept before the note says it's signed off: a run cut off before the message is written leaves it for the next.
  writeText(signingFile(), JSON.stringify(signing));
  writeItem(item, { signed_off: true, signed_off_by: BY_SITE, signed_off_as: signing.as }, 'kernel', ['owner']);
  return tellSignedOff(signing);
}

/** Whether another answer brought this signature before. It can't pass for this one either way; this is to say why. */
const usedBefore = (a: Answer): boolean => !!a.proof && fs.existsSync(answersLog())
  && readText(answersLog()).split('\n').some((l) => l.includes(`"signature":"${a.proof!.signature}"`) && !l.includes(`"id":"${a.id}"`));

/**
 * One answer, checked as if the site could be anyone's: is who gave it on this PC's list, may they, does the item wait
 * for an answer, and was it given on its latest commit. A sign-off needs a confirmed passkey's signature for just that,
 * checked with this PC's own list and its own address for the site. If Obsidian writes the note at the same moment, the
 * note is read again and the answer goes into what's there then, so neither is lost.
 */
export function applyAnswer(a: Answer, people: Person[], at: Date = now()): Result {
  for (let attempt = 1; ; attempt++) {
    try {
      return withLock(() => {
        // Before the checks: this one passed them when the note was written.
        const finished = finishSignOff(a);
        if (finished) return finished;
        const person = people.find((p) => p.id === a.person);
        if (!person) return refused(`${a.login} isn't on the list of people who may answer.`);
        if (!mayDo(person.role, a.kind)) return refused(`${person.name}'s role (${person.role}) may not do that.`);
        if (a.kind === 'sign-off') {
          if (usedBefore(a)) return refused("The passkey's signature was used once already, and each is good for one sign-off.");
          const why = whyNotSigned(a, listPasskeys(), readSite().origin);
          if (why) return refused(why);
        }
        const item = listItems().find((i) => siteId(i.name) === a.item);
        if (!item) return refused("The item isn't here any more.");
        if (isFinished(item) || prop(item, 'pushed_commit')) return refused(`${item.name} is finished.`);
        if (prop(item, 'status') !== 'for-you' || prop(item, 'stage_state') === 'running') {
          const state = stateOf(item);
          if (state === 'signed-off') return refused(`${item.name} is signed off, so it merges as it is.`);
          if (state === 'stopped') return refused(`${item.name} has stopped: its note says why.`);
          return refused(`${item.name} is being worked on again: answer the version that comes back.`);
        }
        const latest = commitOf(item);
        if (a.commit !== latest) return refused(`The code has changed: this was for ${shown(a.commit)}, and the latest is ${shown(latest) || 'gone'}. Look at the new version first.`);
        return write(a, person, item, at);
      });
    } catch (e) {
      if (!(e instanceof VaultError) || attempt >= 5) throw e;
      sleep(200);
    }
  }
}

/** What became of an answer this PC has dealt with before: a run cut off before it told the site says the same again. */
function resultBefore(id: string): Result | null {
  if (!fs.existsSync(answersLog())) return null;
  const line = readText(answersLog()).split('\n').find((l) => l.includes(`"id":"${id}"`));
  if (!line) return null;
  const kept = JSON.parse(line) as Result;
  return { done: kept.done, reason: kept.reason };
}

// ---------------------------------------------------------------- wst reviewSite

/** An item whose page the site hasn't taken, since when and why. */
interface Unsent { name: string; since: string; reason: string; told?: boolean }
interface Kept { known: Known; silentSince?: string; unsent?: Record<string, Unsent> }

function readKept(): Kept {
  try {
    const kept = Object(JSON.parse(readText(stateFile()))) as Partial<Kept>;
    return { ...kept, known: Object(kept.known) as Known };
  } catch {
    return { known: {} };
  }
}

/** Shown on the site: what waits for the owner, and what did, until it has merged or its media is deleted. */
function belongs(item: Item, onSite: boolean): boolean {
  if (isFinished(item) || prop(item, 'pushed_commit')) return false;
  if (prop(item, 'status') === 'for-you') return folderFor(item) === 'For you' || (onSite && asBool(item.props.signed_off));
  return onSite;
}

async function sendPages(site: Site, there: SyncAnswer['items'], kept: Kept, out: string[], at: Date): Promise<void> {
  const versions = new Map(there.map((i) => [i.id, i.version]));
  const known: Known = {};
  const unsent: Record<string, Unsent> = {};
  const keep = new Set<string>();
  for (const item of withLock(() => listItems())) {
    const id = siteId(item.name);
    if (!belongs(item, versions.has(id))) continue;
    keep.add(id);
    // Not the owner's to answer now (worked on again, merging or stopped): said once, and the page stays as it was meanwhile.
    const away = prop(item, 'status') === 'for-you' ? '' : stateOf(item);
    if (away && versions.get(id) === away) continue;
    try {
      const made = pageOf(item, kept.known);
      if (!made) {
        keep.delete(id);
        continue;
      }
      const { page, files } = made;
      for (const file of files.values()) known[file] = kept.known[file];
      const version = away || createHash('sha256').update(JSON.stringify(page)).digest('hex');
      if (versions.get(id) === version) continue;
      const missing = (await call(site, 'POST', '/api/media/missing', { names: mediaOf(page) })).names;
      for (const name of Array.isArray(missing) ? missing : []) {
        // Only what this page names is ever sent, whatever the site asks for.
        const file = files.get(String(name));
        if (file) await call(site, 'PUT', `/api/media/${name}`, fs.readFileSync(file));
      }
      await call(site, 'PUT', `/api/items/${id}`, { version, page });
      out.push(`sent to the review site: ${item.name}`);
    } catch (e) {
      const reason = (e as Error).message;
      unsent[id] = { since: localStamp(at), ...kept.unsent?.[id], name: item.name, reason };
      out.push(`${item.name} wasn't sent to the review site: ${reason}`);
    }
  }
  kept.unsent = unsent;
  for (const id of versions.keys()) {
    if (keep.has(id)) continue;
    await call(site, 'DELETE', `/api/items/${encodeURIComponent(id)}`);
    out.push(`taken off the review site: ${id}`);
  }
  // A page that wasn't made this time keeps what's known of its files: reading them all again costs only time.
  kept.known = { ...Object.fromEntries(Object.entries(kept.known).filter(([f]) => fs.existsSync(f))), ...known };
}

/** Tells the owner, once, of the items the site hasn't taken for a while: the site itself answers, so nothing else would. */
function tellUnsent(kept: Kept, at: Date): void {
  const due = Object.values(kept.unsent ?? {}).filter((u) => !u.told && at.getTime() - new Date(u.since).getTime() >= SILENT_MS);
  if (!due.length) return;
  const names = due.map((u) => u.name);
  const since = due.map((u) => u.since).sort()[0];
  const said = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  // A file's name there is its hash, which says nothing to anyone.
  const reason = due[0].reason.replace(/([0-9a-f]{8})[0-9a-f]{56}/g, '$1…');
  queueNotice({ item: '', key: `review-site-unsent:${since}`, text: `The review site hasn't taken ${said} since ${displayTime(new Date(since))}: ${reason}` });
  for (const u of due) u.told = true;
}

async function collect(site: Site, answers: unknown[], people: Person[], out: string[], at: Date): Promise<void> {
  for (const raw of answers) {
    const a = readAnswer(raw);
    const id = a?.id ?? String((Object(raw) as { id?: unknown }).id ?? '');
    if (!ANSWER_ID.test(id)) {
      out.push('The review site sent an answer that has no id: left alone.');
      continue;
    }
    let result = resultBefore(id);
    if (!result) {
      try {
        result = a ? applyAnswer(a, people, at) : refused("It couldn't be read.");
      } catch (e) {
        // The note couldn't be written now: it's asked for again in a minute.
        out.push(`an answer on the review site waits: ${(e as Error).message}`);
        continue;
      }
      appendJsonl(answersLog(), { id, collected: localStamp(at), ...result, answer: a });
      out.push(`${a ? `${a.login}'s ${a.kind} on ${a.item}` : 'an answer'}: ${result.done ? 'done' : `refused, ${result.reason}`}`);
    }
    await call(site, 'POST', `/api/answers/${id}/result`, result);
  }
}

/** The tick's step, in a process of its own: collects the answers, then sends and takes down pages. */
export async function reviewSite(at: Date = now()): Promise<string[]> {
  onlyOwner('reviewSite', 'the review site');
  if (!reviewSiteIsSet()) return ['No review site is set up.'];
  const out: string[] = [];
  const kept = readKept();
  try {
    const site = readSite();
    const people = listPeople();
    const passkeys = listPasskeys().filter((k) => people.some((p) => p.id === k.person));
    const there = (await call(site, 'POST', '/api/sync', { people, passkeys, unsent: Object.values(kept.unsent ?? {}).map((u) => u.name).sort() })) as unknown as SyncAnswer;
    if (!Array.isArray(there.items) || !Array.isArray(there.answers)) throw new Refusal('the review site answered without its items and answers.');
    // The answers first, so that a page sent now has them in it.
    await collect(site, there.answers, people, out, at);
    await sendPages(site, there.items.map((i) => ({ id: String(i?.id), version: String(i?.version) })), kept, out, at);
    tellUnsent(kept, at);
    delete kept.silentSince;
  } catch (e) {
    kept.silentSince ??= localStamp(at);
    out.push(`the review site: ${(e as Error).message}`);
    if (at.getTime() - new Date(kept.silentSince).getTime() >= SILENT_MS) {
      queueNotice({ item: '', key: `review-site:${kept.silentSince}`, text: `The review site hasn't worked since ${displayTime(new Date(kept.silentSince))}: ${(e as Error).message}` });
    }
  }
  writeText(stateFile(), JSON.stringify(kept));
  return out;
}
