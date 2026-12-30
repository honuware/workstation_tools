// What the owner's PC and the review site say to each other. The kernel (core\src\review-site.ts) and the site both
// read this file, so the two can't drift apart. Every call is the PC's: the site never reaches the PC.
//
// Each with `Authorization: Bearer <the PC's token>`:
//   POST   /api/sync                {people, unsent, passkeys} -> {items: [{id, version}], answers: [Answer]}, oldest answer first
//   GET    /api/passkeys                                -> {passkeys: [Passkey]}: the ones added there that wait to be confirmed
//   POST   /api/media/missing       {names}             -> {names}: the ones the site doesn't have
//   PUT    /api/media/<name>        the file            -> its name is its sha256, checked by the site
//   PUT    /api/items/<id>          {version, page}     -> replaces the page; 409 while a file it names is missing
//   DELETE /api/items/<id>                              -> the page is gone, and within the hour the files only it used
//   POST   /api/answers/<id>/result {done, reason}      -> what became of an answer, shown to who gave it
//
// `unsent` names the items whose page the site wouldn't take the last time: the front page says so. `passkeys` are the
// confirmed ones (`wst reviewPasskeys confirm`): the site asks a device for one of those at a sign-off.
//
// Checked by hand rather than by a package: the site has none, so anyone can install it with node alone.

export type Kind = 'comment' | 'file' | 'sign-off';

/** What each role may do. A role that isn't here may do nothing; later ones (one who recommends, say) are added here. */
export const ROLES: Record<string, readonly Kind[]> = {
  owner: ['comment', 'file', 'sign-off'],
};

export const mayDo = (role: string, kind: Kind): boolean => Object.hasOwn(ROLES, role) && ROLES[role].includes(kind);

/** Someone on the list, which is kept on the PC. GitHub's number for them is what counts: a login can be given up and taken by another. */
export interface Person { id: number; login: string; name: string; role: string }

/**
 * A device that signs someone's sign-offs. `id` is the device's own name for it, and `key` its public key (SPKI), both in
 * base64url; `name` is what the person called the device. It counts once it's on the PC's list, and only while it is.
 */
export interface Passkey { id: string; person: number; key: string; name: string; at: string }

/** What a device gave when it was asked to sign, in base64url: which passkey, what it signed, and the signature. */
export interface Proof { passkey: string; client: string; authenticator: string; signature: string }

/** `width` and `height` are 0 when the PC couldn't read them. `caption` says what it is when it isn't the step's own screen: an email. */
export interface Shot { file: string; width: number; height: number; caption: string }
export interface Expect { text: string; held: boolean; saw: string }
export interface Step { id: string; part: string; text: string; shots: Shot[]; expects: Expect[]; notes: string[] }
export interface Noticed { key: string; text: string; title: string; state: 'open' | 'ticked' | 'filed' }
export interface Comment { text: string; done: boolean; answers: string[] }

/**
 * `waiting`: it waits for the owner, and can be answered. `working`: Claude has it again. `signed-off`: it merges next, or is
 * being merged. `stopped`: it's blocked, and its note says why.
 */
export type PageState = 'waiting' | 'working' | 'signed-off' | 'stopped';

/** One item's page. Its texts are the note's own Markdown: the site shows bold and code, and nothing else of it. */
export interface Page {
  name: string;
  about: string;
  repo: string;
  /** Since when it has waited, as an ISO time. */
  since: string;
  /** What a sign-off is for: the branch's tip, and `+` its library half's when it has one. */
  commit: string;
  state: PageState;
  recording: string;
  run: string;
  warnings: string[];
  steps: Step[];
  changed: string[];
  choices: string[];
  gates: string[];
  open: { title: string; lines: string[] }[];
  noticed: Noticed[];
  comments: Comment[];
}

export interface Answer {
  id: string;
  item: string;
  kind: Kind;
  /** GitHub's number and login for who gave it, as the site knew them. */
  person: number;
  login: string;
  at: string;
  commit: string;
  /** A comment's step, or empty for the whole item. */
  step: string;
  /** A comment's words, or the key of what was noticed. */
  text: string;
  /** A sign-off's signature (passkeys.ts). Null when there's none, and for every other kind. */
  proof: Proof | null;
}

export interface SyncAnswer { items: { id: string; version: string }[]; answers: unknown[] }

export const LONGEST_COMMENT = 2000;
export const LARGEST_FILE = 200 * 1024 * 1024;
export const LARGEST_PAGE = 2 * 1024 * 1024;
export const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm',
};

export const ITEM_ID = /^[a-z0-9][a-z0-9.-]{0,90}$/;
export const MEDIA_NAME = /^[0-9a-f]{64}\.(png|jpe?g|webp|gif|mp4|webm)$/;
export const COMMIT = /^[0-9a-f]{40}(\+[0-9a-f]{40})?$/;
export const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,15}$/;
export const ANSWER_ID = /^[0-9a-f-]{36}$/;
const PASSKEY_ID = /^[A-Za-z0-9_-]{16,1364}$/;
const PASSKEY_KEY = /^[A-Za-z0-9_-]{40,1500}$/;
/** What a device is called: one line that can be shown. */
const PASSKEY_NAME = /^\P{C}{1,40}$/u;
const NOTICED_KEY = /^[0-9a-f]{16}$/;

// ---------------------------------------------------------------- reading what the other side sent

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const every = (v: unknown, check: (x: Raw) => boolean): v is Raw[] => Array.isArray(v) && v.every((x) => isObject(x) && check(x));

/** What a device signed, or null when a part of it is missing or can't be one. */
export function readProof(v: unknown): Proof | null {
  if (!isObject(v)) return null;
  const { passkey, client, authenticator, signature } = v;
  if (!isText(passkey) || !PASSKEY_ID.test(passkey)) return null;
  if (![client, authenticator, signature].every((x) => isText(x) && /^[A-Za-z0-9_-]{1,8000}$/.test(x))) return null;
  return { passkey, client, authenticator, signature } as Proof;
}

export function readPasskeys(v: unknown): Passkey[] | null {
  const whole = (p: Raw): boolean => isText(p.id) && PASSKEY_ID.test(p.id) && Number.isSafeInteger(p.person) && isText(p.key) && PASSKEY_KEY.test(p.key)
    && isText(p.name) && PASSKEY_NAME.test(p.name) && isText(p.at) && !Number.isNaN(Date.parse(p.at));
  if (!every(v, whole)) return null;
  return (v as unknown as Passkey[]).map(({ id, person, key, name, at }) => ({ id, person, key, name, at }));
}

/** An answer the site sent, or null when it isn't one in every part. */
export function readAnswer(v: unknown): Answer | null {
  if (!isObject(v)) return null;
  const { id, item, kind, person, login, at, commit, step, text } = v;
  if (!isText(id) || !ANSWER_ID.test(id) || !isText(item) || !ITEM_ID.test(item)) return null;
  if (kind !== 'comment' && kind !== 'file' && kind !== 'sign-off') return null;
  if (!Number.isSafeInteger(person) || !isText(login) || login.length > 100) return null;
  if (!isText(at) || Number.isNaN(Date.parse(at)) || !isText(commit) || !COMMIT.test(commit)) return null;
  if (!isText(step) || (step && !STEP_ID.test(step)) || !isText(text)) return null;
  if (kind === 'comment' && (!text.trim() || text.length > LONGEST_COMMENT)) return null;
  if (kind === 'file' && !NOTICED_KEY.test(text)) return null;
  // A sign-off with no whole signature is still an answer: it's refused, and says why.
  return { id, item, kind, person: person as number, login, at, commit, step, text, proof: kind === 'sign-off' ? readProof(v.proof) : null };
}

export function readPeople(v: unknown): Person[] | null {
  if (!every(v, (p) => Number.isSafeInteger(p.id) && (p.id as number) > 0 && isText(p.login) && isText(p.name) && isText(p.role))) return null;
  return (v as unknown as Person[]).map(({ id, login, name, role }) => ({ id, login, name, role }));
}

export function readPage(v: unknown): Page | null {
  if (!isObject(v)) return null;
  if (!['name', 'about', 'repo', 'since', 'commit', 'recording', 'run'].every((k) => isText(v[k]))) return null;
  if (!COMMIT.test(v.commit as string) || Number.isNaN(Date.parse(v.since as string)) || !['waiting', 'working', 'signed-off', 'stopped'].includes(v.state as string)) return null;
  if (v.recording && !MEDIA_NAME.test(v.recording as string)) return null;
  if (!['warnings', 'changed', 'choices', 'gates'].every((k) => isTexts(v[k]))) return null;
  const size = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
  const step = (s: Raw): boolean => isText(s.id) && STEP_ID.test(s.id) && isText(s.part) && isText(s.text) && isTexts(s.notes)
    && every(s.shots, (x) => isText(x.file) && MEDIA_NAME.test(x.file) && isText(x.caption) && size(x.width) && size(x.height))
    && every(s.expects, (x) => isText(x.text) && isText(x.saw) && typeof x.held === 'boolean');
  if (!every(v.steps, step)) return null;
  if (!every(v.open, (o) => isText(o.title) && isTexts(o.lines))) return null;
  if (!every(v.noticed, (n) => isText(n.key) && NOTICED_KEY.test(n.key) && isText(n.text) && isText(n.title) && ['open', 'ticked', 'filed'].includes(n.state as string))) return null;
  if (!every(v.comments, (c) => isText(c.text) && typeof c.done === 'boolean' && isTexts(c.answers))) return null;
  return v as unknown as Page;
}

/** Every file a page names. */
export function mediaOf(page: Page): string[] {
  return [...new Set([page.recording, ...page.steps.flatMap((s) => s.shots.map((x) => x.file))].filter(Boolean))];
}
