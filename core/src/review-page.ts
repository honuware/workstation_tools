// A finished item's note as the review website shows it (site\src\protocol.ts, Page): the note's own words, cut into
// the parts a phone's page needs. Only what's read here leaves this PC: the break-it plans, the reviews, the hand-over
// and the run records don't.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LARGEST_FILE, MEDIA_TYPES, STEP_ID } from '../../site/src/protocol.ts';
import type { Comment, Noticed, Page, PageState, Shot, Step } from '../../site/src/protocol.ts';
import { noticedBullets } from './filed.ts';
import { revParse } from './git.ts';
import { getRepo, itemSlug, prop } from './items.ts';
import type { Item } from './items.ts';
import { needLibraryOf } from './libraries.ts';
import { workVault } from './paths.ts';
import { openFindings } from './tick.ts';
import { asBool, fileWorkItemLine, getSection, linkTarget } from './vault.ts';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

/** An item's name in the site's addresses: readable, and never the same for two items. */
export const siteId = (name: string): string => `${itemSlug(name).slice(0, 60).replace(/[-.]+$/, '') || 'item'}-${digest(name).slice(0, 8)}`;

/** What a sign-off is for: the branch's tip now, with its honuware half's when it has one. '' when the branch is gone. */
export function commitOf(item: Item): string {
  const tip = prop(item, 'branch') ? revParse(getRepo(linkTarget(item.props.repo)).folder, `refs/heads/${prop(item, 'branch')}`) : '';
  const half = prop(item, 'honuware_branch');
  if (!tip || !half) return tip;
  const other = revParse(needLibraryOf(linkTarget(item.props.repo)).folder, `refs/heads/${half}`);
  return other ? `${tip}+${other}` : tip;
}

// ---------------------------------------------------------------- the files a note shows

const EMBED = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const embeds = (line: string): string[] => [...line.matchAll(EMBED)].map((m) => m[1].trim());
const isRecording = (file: string): boolean => /\.(mp4|webm)$/i.test(file);

/** A note's embed as a file of this item's own media folder, or '' for anything else: nothing else is ever sent. */
function ownFile(item: Item, embed: string): string {
  const folder = path.join(workVault(), 'media', item.name);
  const file = path.resolve(workVault(), embed);
  const inside = path.relative(folder, file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !Object.hasOwn(MEDIA_TYPES, path.extname(file).slice(1).toLowerCase())) return '';
  return fs.existsSync(file) ? file : '';
}

/** What a file is called on the site (its sha256), remembered by its size and time: the pages are made every minute. */
export type Known = Record<string, { size: number; at: number; name: string }>;

function nameOf(file: string, known: Known): string {
  const { size, mtimeMs: at } = fs.statSync(file);
  if (known[file]?.size !== size || known[file].at !== at) {
    known[file] = { size, at, name: `${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}${path.extname(file).toLowerCase()}` };
  }
  return known[file].name;
}

/** A PNG says its size in its first bytes; any other picture is 0 by 0, which the page takes as not known. */
function sizeOf(file: string): { width: number; height: number } {
  const head = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, 24, 0);
  } finally {
    fs.closeSync(fd);
  }
  return head.toString('latin1', 1, 4) === 'PNG' ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : { width: 0, height: 0 };
}

// ---------------------------------------------------------------- the note's sections

const plain = (line: string): string => line.replace(EMBED, '').replace(/\s+/g, ' ').trim();
/** A section still as the template left it: one line in italics. */
const untouched = (lines: string[]): boolean => lines.filter((l) => l.trim()).every((l) => /^\*[^*].*\*$/.test(l.trim()));

/** Each top-level bullet with what's nested under it, on one line. */
function bullets(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (/^- \S/.test(l)) out.push(plain(l.slice(2)));
    else if (/^\s+\S/.test(l) && out.length) out[out.length - 1] += ` ${plain(l.trim().replace(/^- /, ''))}`;
  }
  return out.filter(Boolean);
}

/** The bullets under a bold lead-in of `## What I did and why`. */
function under(lines: string[], lead: RegExp): string[] {
  const start = lines.findIndex((l) => lead.test(l));
  if (start < 0) return [];
  const end = lines.findIndex((l, n) => n > start && /^\*\*/.test(l));
  return bullets(lines.slice(start + 1, end < 0 ? lines.length : end));
}

/** The item in one sentence: the first thing that changed, without its plan item and its commits. */
export function aboutOf(changed: string[], name: string): string {
  const text = (changed[0] ?? '').replace(/^\*\*[^*]+\*\*[.:]?\s+/, '').replace(/\s*\((?:`[0-9a-f]{7,40}`(?:, )?)+\)/g, '');
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  if (!sentence) return name;
  const short = sentence.length <= 240 ? sentence : `${sentence.slice(0, 240).replace(/\s+\S*$/, '')}…`;
  return short[0].toUpperCase() + short.slice(1);
}

export const noticedKey = (text: string): string => digest(text).slice(0, 16);

/** What was noticed and left alone, each with its box as it stands. One already known has no box, and isn't listed. */
export function noticedOf(text: string): (Noticed & { box: number })[] {
  const lines = text.split(/\r?\n/);
  return noticedBullets(lines).filter((b) => b.box >= 0).map((b) => {
    const box = fileWorkItemLine(lines[b.box]);
    return { key: noticedKey(b.text), text: b.text, title: box?.title ?? '', state: !box ? 'filed' : box.ticked ? 'ticked' : 'open', box: b.box };
  });
}

function commentsOf(text: string): Comment[] {
  const out: Comment[] = [];
  for (const l of getSection(text, "Anything you'd like different?") ?? []) {
    const own = l.match(/^\s*- \[([ xX])\]\s+(\S.*)$/);
    if (own) out.push({ text: plain(own[2]), done: own[1] !== ' ', answers: [] });
    else if (/^\s+\S/.test(l) && out.length && !/(before|after) \(run \d+\)/.test(l) && plain(l)) out[out.length - 1].answers.push(plain(l.trim().replace(/^- /, '')));
  }
  return out;
}

interface Walkthrough { run: string; warnings: string[]; recording: string; steps: Step[]; named: number; found: number }

function walkthroughOf(item: Item, known: Known, files: Map<string, string>): Walkthrough {
  const w: Walkthrough = { run: '', warnings: [], recording: '', steps: [], named: 0, found: 0 };
  let part = '';
  const lines = getSection(item.text, 'Walkthrough') ?? [];
  if (untouched(lines)) return w;
  for (const line of lines) {
    const step = w.steps.at(-1);
    const own = embeds(line).map((e) => ownFile(item, e));
    const there = own.filter(Boolean);
    w.named += own.length;
    w.found += there.length;
    const send = (file: string): string => {
      const name = nameOf(file, known);
      files.set(name, file);
      return name;
    };
    const shots = (caption: string): Shot[] => there.filter((f) => !isRecording(f)).map((f) => ({ file: send(f), ...sizeOf(f), caption }));
    const head = line.match(/^\*\*([^*]+?)\.\*\*\s*(.*)$/);
    if (/^### /.test(line)) part = plain(line.slice(4));
    else if (head && STEP_ID.test(head[1])) w.steps.push({ id: head[1], part, text: plain(head[2]), shots: [], expects: [], notes: [] });
    else if (/^>/.test(line)) w.warnings.push(plain(line.replace(/^>\s*(\[![a-z]+\])?\s*/, '')));
    else if (!step) {
      const recording = there.find(isRecording);
      // One the site would refuse is left out, or it would be sent again every minute and the page never arrive.
      if (recording && !w.recording && fs.statSync(recording).size > LARGEST_FILE) w.warnings.push(`The recording is too large for this site (${LARGEST_FILE / 1024 / 1024} MB at most): watch it in the note, in Obsidian.`);
      else if (recording && !w.recording) w.recording = send(recording);
      else if (/^\*Run /.test(line)) w.run = plain(line).replace(/^\*|\*$/g, '');
    } else if (/^- Expect: /.test(line)) step.expects.push({ text: plain(line.slice(10)), held: true, saw: '' });
    else if (/^- \*\*Didn't hold:\*\* /.test(line)) {
      const m = line.match(/^- \*\*Didn't hold:\*\* (.*?)(?: \(saw: (.*)\))?$/)!;
      step.expects.push({ text: plain(m[1]), held: false, saw: plain(m[2] ?? '') });
    } else if (/^- /.test(line)) {
      // An email's line has its picture on it: that's shown with the step's own, under the email's subject.
      const own = shots(plain(line.slice(2)).replace(/:$/, ''));
      if (own.length) step.shots.push(...own);
      else step.notes.push(plain(line.slice(2)));
    } else step.shots.push(...shots(''));
  }
  if (w.found < w.named) w.warnings.push(`${w.named - w.found} of the ${w.named} files this walkthrough shows aren't on the computer any more.`);
  return w;
}

function openOf(text: string): Page['open'] {
  const out: Page['open'] = [];
  const add = (title: string, lines: string[]): void => {
    const said = lines.map(plain).filter(Boolean);
    if (said.length) out.push({ title, lines: said });
  };
  const section = (heading: string): string[] => {
    const lines = getSection(text, heading) ?? [];
    return untouched(lines) ? [] : lines;
  };
  add('Decision needed: answer it in the note', section('Decision needed'));
  add('Try it yourself', section('Try it yourself').filter((l) => !/^Nothing\b/.test(l)));
  const found = openFindings(text);
  if (found) add('Break it', [`${found} finding${found === 1 ? '' : 's'} not settled yet: the note has them.`]);
  add('Design suggestions: tick them in the note', section('Design').filter((l) => /^- \[ \] /.test(l)).map((l) => l.slice(6)));
  return out;
}

/** Where the item stands, for its page. One signed off stays so through its merge; one that is blocked is nobody's work now. */
export function stateOf(item: Item): PageState {
  const status = prop(item, 'status');
  if (status === 'blocked') return 'stopped';
  if (status !== 'for-you' && prop(item, 'stage') !== 'merge') return 'working';
  return asBool(item.props.signed_off) ? 'signed-off' : status === 'for-you' ? 'waiting' : 'working';
}

/** The item's page, and where each file it names is; null when its media has been deleted. Throws without a commit. */
export function pageOf(item: Item, known: Known): { page: Page; files: Map<string, string> } | null {
  const commit = commitOf(item);
  if (!commit) throw new Error(`${item.name} has no branch to look at.`);
  const files = new Map<string, string>();
  const walk = walkthroughOf(item, known, files);
  if (walk.named && !walk.found) return null;
  const did = getSection(item.text, 'What I did and why') ?? [];
  const changed = under(did, /^\*\*What changed\*\*/);
  const gates = getSection(item.text, 'Gates') ?? [];
  const state = stateOf(item);
  const since = new Date(prop(item, 'for_you_since') || prop(item, 'queued') || 0);
  return {
    files,
    page: {
      name: item.name,
      about: aboutOf(changed, item.name),
      repo: linkTarget(item.props.repo),
      since: (Number.isNaN(since.getTime()) ? new Date(0) : since).toISOString(),
      commit, state,
      recording: walk.recording, run: walk.run, warnings: walk.warnings, steps: walk.steps,
      changed,
      choices: under(did, /^\*\*Choices I made without asking:\*\*/),
      gates: untouched(gates) ? [] : bullets(gates),
      open: openOf(item.text),
      noticed: noticedOf(item.text).map(({ key, text, title, state: s }) => ({ key, text: plain(text), title, state: s })),
      comments: commentsOf(item.text),
    },
  };
}
