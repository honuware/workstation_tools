// Filed issues: what a stage noticed and left alone, made into work by the owner's one tick.
//   1. In a note's "Noticed, not changed" list he ticks **File work item** and signs off: the kernel makes a plan
//      note in Filed\, which waits there for his `ready` (the owner, 12/24; for a day they were ready already).
//      An item the sign-off rule covers he doesn't read, so all of its list is filed, ticked or not (the owner, 12/24:
//      some 490 things noticed in such items had been left in notes nobody opened).
//      A comment he ticked under "Anything you'd like different?" goes to the tweaks stage, or once he has signed the
//      item off, into a note here too (12/24).
//   2. A note with `ready` ticked: the kernel makes a queued work item whose plan is that note, and moves the note to
//      Started\, so Filed\ holds only what still waits for his `ready` (the owner, 12/22).
// He also makes one himself, with QuickAdd from the vault's Templates\Bug.md or Feature.md: step 2 is the same.
//   3. Once its work is done, the note moves on to its work item's folder in Completed\ (the owner, 12/19).
import fs from 'node:fs';
import path from 'node:path';
import { FINISHED, getRepo, listFindings, listItems, prop } from './items.ts';
import type { Item } from './items.ts';
import { writeNoteBody } from './kernel.ts';
import type { Args } from './kernel.ts';
import { ownerName } from './owner.ts';
import { displayTime } from './paths.ts';
import { workVault } from './paths.ts';
import { coveredByRule } from './signoff.ts';
import { createTask, obsidianLink } from './tasks.ts';
import { asBool, asString, fileWorkItemLine, linkTarget, readNote, readTemplate, safeMarkdown, setProperties, VaultError, writeText } from './vault.ts';

const SECTION = 'What I did and why';
const ENDED = new Set(['completed', 'dropped', 'rejected']);
const filedDir = (): string => path.join(workVault(), 'Filed');
const startedDir = (): string => path.join(workVault(), 'Started');

/** Every filed note, waiting for `ready` or started. */
const filedNotes = (): string[] => [filedDir(), startedDir()].filter((d) => fs.existsSync(d))
  .flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.md')).map((f) => path.join(d, f)));

interface Noticed {
  /** The bullet's line, and its last nested line. */
  line: number;
  end: number;
  text: string;
  /** Its checkbox's line, or -1. */
  box: number;
}

/** The bullets under `**Noticed, not changed:**` in `## What I did and why`. */
export function noticedBullets(lines: string[]): Noticed[] {
  const section = lines.findIndex((l) => l.trim() === `## ${SECTION}`);
  if (section < 0) return [];
  const sectionEnd = lines.findIndex((l, n) => n > section && l.startsWith('## '));
  const found: Noticed[] = [];
  let n = lines.findIndex((l, k) => k > section && (sectionEnd < 0 || k < sectionEnd) && /^\*\*Noticed, not changed:\*\*\s*$/.test(l));
  if (n < 0) return [];
  for (n += 1; n < lines.length && !/^(#|\*\*)/.test(lines[n]); n++) {
    if (!/^- \S/.test(lines[n])) continue;
    let end = n;
    while (/^\s+\S/.test(lines[end + 1] ?? '')) end += 1;
    const box = lines.findIndex((l, k) => k > n && k <= end && (!!fileWorkItemLine(l) || /^\s+- Filed: \[\[/.test(l)));
    found.push({ line: n, end, text: lines[n].slice(2).trim(), box });
  }
  return found;
}

/** A title from a bullet's own words, when the stage gave none: its first sentence, cut at a word. */
export function titleFrom(text: string): string {
  const plain = text.replace(/\\(.)/g, '$1').replace(/[*_`]/g, '').replace(/\s*\([^)]*\)/g, '');
  const sentence = (plain.match(/^.*?[.:;](?=\s|$)/)?.[0] ?? plain).replace(/[.:;]$/, '');
  return cleanTitle(sentence.length <= 60 ? sentence : sentence.slice(0, 60).replace(/\s+\S*$/, '').replace(/([,;]?\s+(a|an|the|and|or|of|on|in|at|to|for|by|with|which|that|has|is|no))+$/i, '').replace(/[,;]$/, ''));
}

/** Fit for a file name and a link to it. */
const cleanTitle = (title: string): string => title.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70).trim().replace(/\.+$/, '');

/**
 * What's already known, for a stage's run folder (`known-issues.md`): the unfinished work items, the filed notes not
 * yet queued, and the open findings. The owner, 12/18: item after item listed the same problems under **Noticed, not
 * changed**, each with a box to file it again. A stage names a known one on its `Already known` line instead.
 */
export function knownIssues(except = ''): string {
  const all = listItems();
  const byName = new Map(all.map((i) => [i.name, i]));
  // The unfinished item a filed problem ended up in: a dropped item whose decision names another (a duplicate, or
  // one folded into a group, 12/18) is followed to it. The group's title doesn't say what it covers; this does.
  const liveItem = (name: string): Item | undefined => {
    let at = byName.get(name);
    for (let hop = 0; hop < 5 && at && prop(at, 'status') === 'dropped'; hop++) {
      const next = prop(at, 'decision').match(/\[\[([^\]|]+)/)?.[1];
      at = next ? byName.get(linkTarget(next)) : undefined;
    }
    return at && !FINISHED.has(prop(at, 'status')) ? at : undefined;
  };
  const covers = new Map<string, string[]>();
  const filed: string[] = [];
  for (const file of filedNotes()) {
    const note = readNote(file);
    if (asString(note.props.fileClass) !== 'Filed issue') continue;
    const seen = note.text.match(/^\*\*Noticed\*\* while working on .*?: (.*)$/m)?.[1] ?? '';
    // The notes combined into this one (12/27), by name: the note's own title and first words don't say them all.
    const also = [...note.text.matchAll(/^- \*\*(.+?):\*\* noticed /gm)].map((m) => m[1]);
    const line = `[[${path.basename(file, '.md')}]]${seen ? `: ${seen.slice(0, 200)}` : ''}${also.length ? ` Also covers: ${also.join('; ')}.` : ''}`;
    const workItem = asString(note.props.work_item);
    if (!workItem) { filed.push(`- ${line}`); continue; }
    const target = liveItem(linkTarget(workItem));
    if (target && seen) covers.set(target.name, [...(covers.get(target.name) ?? []), line]);
  }
  const items = all.filter((i) => i.name !== except && !FINISHED.has(prop(i, 'status')))
    .map((i) => [`- [[${i.name}]]`, ...(covers.get(i.name) ?? []).map((c) => `  - ${c}`)].join('\n'));
  const findings = listFindings().filter((f) => ['open', 'queued', 'waiting-night-cap'].includes(prop(f, 'status'))).map((f) => `- [[${f.name}]]`);
  const part = (title: string, lines: string[]): string => `## ${title}\n\n${lines.length ? lines.join('\n') : 'none'}\n`;
  return [
    '# Already known',
    '',
    'Under **Noticed, not changed**, a problem one of these already names is not a new bullet: it goes on the one `Already known` line (`templates\\sections\\what-i-did-and-why.md`).',
    '',
    part('Work items not finished', items),
    part('Filed, not queued yet', filed),
    part('Open findings', findings),
  ].join('\n');
}

/** Every bullet of a note that waits for the owner has its checkbox, also one the stage left out. */
export function addFileBoxes(text: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // The Already known line names problems that are already items, filed notes or findings: nothing to file again.
  for (const b of noticedBullets(lines).reverse()) if (b.box < 0 && !/^\**Already known\b/i.test(b.text)) lines.splice(b.end + 1, 0, `  - [ ] File work item: ${titleFrom(b.text)}`);
  return lines.join(nl);
}

/**
 * What a review saw outside the change, one `Outside this change:` line each in `## Review findings`. A library item has
 * no walkthrough to list them under **Noticed, not changed**, so they're filed from here. A line filed has its link.
 */
export function outsideLines(lines: string[]): { line: number; text: string }[] {
  const start = lines.findIndex((l) => l.trim() === '## Review findings');
  if (start < 0) return [];
  const end = lines.findIndex((l, n) => n > start && l.startsWith('## '));
  return lines.flatMap((l, line) => {
    const text = l.match(/^(?:- )?\**Outside this change:\**\s*(\S.*)$/)?.[1];
    return text && line > start && (end < 0 || line < end) && !/ Filed: \[\[[^\]]+\]\]$/.test(l) ? [{ line, text }] : [];
  });
}

/**
 * The owner's own comments under `## Anything you'd like different?` that he ticked and nobody answered: no `Done in`, `Not
 * done:` or `Filed:` line under them.
 */
export function tickedComments(lines: string[]): { line: number; end: number; text: string }[] {
  const start = lines.findIndex((l) => l.trim() === "## Anything you'd like different?");
  if (start < 0) return [];
  const found: { line: number; end: number; text: string }[] = [];
  for (let n = start + 1; n < lines.length && !lines[n].startsWith('## '); n++) {
    const text = lines[n].match(/^- \[[xX]\]\s+(\S.*)$/)?.[1];
    if (!text) continue;
    let end = n;
    while (/^\s+\S/.test(lines[end + 1] ?? '')) end += 1;
    if (!lines.slice(n + 1, end + 1).some((l) => /^\s+- (Done in `|Not done:|Filed: \[\[)/.test(l))) found.push({ line: n, end, text: text.trim() });
  }
  return found;
}

/** How long a note is left alone after the owner's last change, before a box he ticked is read as an ask: he may be about to sign it off. */
const SETTLED_MS = 5 * 60_000;

/**
 * The owner ticks a comment to say "I mean this", where the tweaks stage read a tick as answered. 12/24: six follow-ups he had
 * asked for that way were never filed, and MB A3's rework would have been skipped. On an item he hasn't signed off, his
 * ticked comment is unticked, so the tweaks stage takes it. On one he has, it's filed as a follow-up and the merge goes on.
 */
function readTickedComments(dry: boolean): string[] {
  const out: string[] = [];
  for (const item of listItems()) {
    const signedOff = asBool(item.props.signed_off);
    const waits = prop(item, 'status') === 'for-you' && prop(item, 'stage_state') === 'done';
    if (ENDED.has(prop(item, 'status')) || !(signedOff || waits)) continue;
    const from = { said: out.length, made: madeNow.length };
    const nl = item.text.includes('\r\n') ? '\r\n' : '\n';
    const lines = item.text.split(/\r?\n/);
    const comments = tickedComments(lines);
    if (!comments.length || (!signedOff && Date.now() - fs.statSync(item.path).mtimeMs < SETTLED_MS)) continue;
    for (const c of comments.reverse()) {
      const title = titleFrom(c.text.replace(/^(please\s+)/i, ''));
      if (dry) { out.push(`${signedOff ? 'would file' : 'would make'} his comment on ${item.name}: ${title}`); continue; }
      if (!signedOff) {
        lines[c.line] = lines[c.line].replace(/^- \[[xX]\]\s+/, '- [ ] ');
        out.push(`his comment on ${item.name} goes to the tweaks stage: ${title}`);
        continue;
      }
      // One the main session or he has filed already quotes his words.
      const quoted = (text: string): string => text.replace(/\\(.)/g, '$1').replace(/\s+/g, ' ');
      const known = filedNotes().find((f) => { const note = readNote(f); return linkTarget(note.props.filed_from) === item.name && quoted(note.text).includes(quoted(c.text)); });
      const name = known ? path.basename(known, '.md') : fileIssue(item, `${ownerName()} asked, under "Anything you'd like different?": "${c.text}"`, title, '');
      lines.splice(c.end + 1, 0, `  - Filed: [[${name}]]`);
      out.push(`filed his comment on ${item.name}: ${name}`);
    }
    const text = lines.join(nl);
    if (!dry && text !== item.text) saveFiled(item, text, out, from);
  }
  return out;
}

/** The plan note for one thing noticed, from templates\Filed issue.md. Returns its name. */
function fileIssue(item: Item, noticed: string, title: string, repo: string): string {
  const base = cleanTitle(title) || titleFrom(noticed);
  let name = base;
  const taken = (n: string): boolean => [filedDir(), startedDir()].some((d) => fs.existsSync(path.join(d, `${n}.md`))) || listItems().some((i) => i.name === `Fix ${n}` || i.name === `Build ${n}`);
  for (let k = 2; taken(name); k++) name = `${base} ${k}`;
  const date = displayTime().split(' ')[0];
  const values: Record<string, string> = { title: name, item: item.name, date, noticed: safeMarkdown(noticed) };
  const text = readTemplate('Filed issue.md').replace(/\{\{([a-z_]+)\}\}/g, (_, k: string) => values[k] ?? '');
  fs.mkdirSync(filedDir(), { recursive: true });
  const file = path.join(filedDir(), `${name}.md`);
  writeText(file, setProperties(text, {
    fileClass: 'Filed issue', ready: false, priority: '', size: 'small', repo: `[[${repo || linkTarget(item.props.repo)}]]`, filed_from: `[[${item.name}]]`, filed_on: date, problem: '', work_item: '',
  }));
  madeNow.push(file);
  return name;
}

/** The plan notes this process has made, in order. */
const madeNow: string[] = [];

/**
 * Writes the item's note with its links to what was just filed. When something holds the note, those plan notes go
 * again and the item is left for the next tick: on 12/27 VAMP 21's note couldn't be replaced for three ticks, so each
 * filed its two bugs once more, under a new name, and stopped there, before the merge the owner had signed off.
 */
function saveFiled(item: Item, text: string, out: string[], from: { said: number; made: number }): void {
  try {
    writeNoteBody(item, () => text);
  } catch (e) {
    for (const made of madeNow.splice(from.made)) fs.rmSync(made, { force: true });
    if (!(e instanceof VaultError) && !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    out.splice(from.said);
    out.push(`${item.name}'s note couldn't be written, so nothing was filed from it; tried again at the next tick: ${(e as Error).message}`);
  }
}

/** The filed note of that title, not done yet, or ''. */
const sameFiled = (title: string): string => (filedNotes().some((f) => path.basename(f, '.md') === cleanTitle(title)) ? cleanTitle(title) : '');

/** The tick's step: checkboxes for what's waiting, plan notes for what's ticked, work items for what's ready. Under the caller's lock. */
export function fileIssues(dry = false): string[] {
  const out: string[] = readTickedComments(dry);
  for (const item of listItems()) {
    const signedOff = asBool(item.props.signed_off);
    if (!signedOff && prop(item, 'status') !== 'for-you') continue;
    const from = { said: out.length, made: madeNow.length };
    const boxed = addFileBoxes(item.text);
    const nl = boxed.includes('\r\n') ? '\r\n' : '\n';
    const lines = boxed.split(/\r?\n/);
    // Nobody reads this item's list for a tick, and its merge is still to come: one finished before 12/24 stays as it is.
    const all = signedOff && !ENDED.has(prop(item, 'status')) && coveredByRule(item);
    if (signedOff) {
      const bullets = noticedBullets(lines);
      for (const b of bullets) {
        const box = fileWorkItemLine(lines[b.box] ?? '');
        if (!box || !(box.ticked || all)) continue;
        if (dry) { out.push(`would file: ${box.title}`); continue; }
        const repo = box.repo && repoExists(box.repo) ? box.repo : '';
        // The same title twice in a day is the same problem, seen by two items before either was filed.
        const name = (!box.ticked && sameFiled(box.title)) || fileIssue(item, b.text, box.title, repo);
        lines[b.box] = `  - Filed: [[${name}]]`;
        out.push(`filed from ${item.name}: ${name}`);
      }
      for (const o of all && !bullets.length ? outsideLines(lines) : []) {
        // The place comes first in such a line, and makes no title: `path:line`: what goes wrong.
        const title = titleFrom(o.text.replace(/^`[^`]+`:?\s*/, ''));
        if (dry) { out.push(`would file: ${title}`); continue; }
        const name = sameFiled(title) || fileIssue(item, o.text, title, '');
        lines[o.line] += ` Filed: [[${name}]]`;
        out.push(`filed from ${item.name}: ${name}`);
      }
    }
    const text = lines.join(nl);
    if (!dry && text !== item.text) saveFiled(item, text, out, from);
  }
  return [...out, ...queueReady(dry), ...moveStarted(dry), ...retireFiled(dry)];
}

/**
 * Moves each note whose work item is made from Filed\ to Started\ (the owner, 12/22: 54 of Filed's 60 notes were already
 * work items, and the ones waiting for his `ready` were lost among them). An item whose plan is the note gets the new
 * path, so a note a session is working from waits until its stage ends.
 */
function moveStarted(dry: boolean): string[] {
  if (!fs.existsSync(filedDir())) return [];
  const same = (a: string, b: string): boolean => !!a && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const items = listItems();
  const out: string[] = [];
  for (const f of fs.readdirSync(filedDir()).filter((x) => x.endsWith('.md'))) {
    const file = path.join(filedDir(), f);
    const target = path.join(startedDir(), f);
    const note = readNote(file);
    if (asString(note.props.fileClass) !== 'Filed issue' || !asString(note.props.work_item) || fs.existsSync(target)) continue;
    const planned = items.filter((i) => same(prop(i, 'doc'), file));
    if (planned.some((i) => prop(i, 'stage_state') === 'running')) continue;
    out.push(`${dry ? 'would move' : 'moved'} ${path.basename(f, '.md')}: Filed → Started`);
    if (dry) continue;
    const link = obsidianLink(file);
    fs.mkdirSync(startedDir(), { recursive: true });
    fs.renameSync(file, target);
    for (const i of planned) writeText(i.path, setProperties(i.text.replaceAll(link, obsidianLink(target)), { doc: target }), i.text);
  }
  return out;
}

/**
 * Moves each filed note whose work is done next to the item that finished it in Completed\. The owner,
 * 12/19: 73 of Filed's notes were for finished items, and the new ones were hard to find among them. A dropped item
 * is followed to the one its decision names (a duplicate, or one folded into a group): while that one is unfinished,
 * the note stays, as `knownIssues` reads it there. A note named like its item (VAMP 8's note and work item
 * share a name, 12/20) goes in that folder's `Filed issues` instead, never over the item.
 */
function retireFiled(dry: boolean): string[] {
  const byName = new Map(listItems().map((i) => [i.name, i]));
  const completed = path.join(workVault(), 'Completed');
  const out: string[] = [];
  for (const file of filedNotes()) {
    const f = path.basename(file);
    const note = readNote(file);
    if (asString(note.props.fileClass) !== 'Filed issue' || !asString(note.props.work_item)) continue;
    let at = byName.get(linkTarget(note.props.work_item));
    for (let hop = 0; hop < 5 && at && prop(at, 'status') === 'dropped'; hop++) {
      const next = byName.get(linkTarget(prop(at, 'decision').match(/\[\[([^\]|]+)/)?.[1] ?? ''));
      if (!next) break;
      at = next;
    }
    if (!at || !FINISHED.has(prop(at, 'status'))) continue;
    const folder = path.dirname(at.path);
    // Only where tick has put the finished item; it isn't there yet on the tick that finishes it.
    if (path.relative(completed, folder).startsWith('..')) continue;
    const into = fs.existsSync(path.join(folder, f)) ? path.join(folder, 'Filed issues') : folder;
    const target = path.join(into, f);
    if (fs.existsSync(target)) continue;
    out.push(`${dry ? 'would move' : 'moved'} ${path.basename(f, '.md')}: ${path.basename(path.dirname(file))} → ${path.relative(workVault(), into)}`);
    if (dry) continue;
    fs.mkdirSync(into, { recursive: true });
    fs.renameSync(file, target);
  }
  return out;
}

function repoExists(name: string): boolean {
  try {
    return !!getRepo(name);
  } catch {
    return false;
  }
}

/** Each filed issue the owner marked ready becomes a queued work item; one that can't says why in its `problem`. */
function queueReady(dry: boolean): string[] {
  if (!fs.existsSync(filedDir())) return [];
  const out: string[] = [];
  for (const f of fs.readdirSync(filedDir()).filter((x) => x.endsWith('.md'))) {
    const file = path.join(filedDir(), f);
    const title = path.basename(f, '.md');
    let before = '';
    try {
      const note = readNote(file);
      if (asString(note.props.fileClass) !== 'Filed issue' || !asBool(note.props.ready) || asString(note.props.work_item)) continue;
      if (dry) { out.push(`would queue: ${title}`); continue; }
      before = note.text;
      const from = listItems().find((i) => i.name === linkTarget(note.props.filed_from));
      // A note may point at a phase of a plan doc instead of carrying its own plan, with the item's name and what the
      // phase's Touches line gives (12/19: VAMP's priority 2 phases, made ready to queue but not queued).
      const own = (k: string): string => asString(note.props[k]);
      const many = (k: string): string[] => (Array.isArray(note.props[k]) ? (note.props[k] as unknown[]).map((x) => linkTarget(String(x))).filter(Boolean) : own(k) ? [linkTarget(own(k))] : []);
      const args: Args = { _: [], name: own('name') || `${own('kind') === 'Feature' ? 'Build' : 'Fix'} ${title}`, repo: linkTarget(note.props.repo), doc: own('doc') || file, phase: own('phase') || '1' };
      if (own('project')) args.project = linkTarget(own('project'));
      for (const [prop, flag] of [['depends_on', 'depends-on'], ['hot_files', 'hot-files'], ['append_only', 'append-only']] as const) if (many(prop).length) args[flag] = many(prop);
      if (asBool(note.props.needs_migration)) args['needs-migration'] = true;
      if (asString(note.props.priority)) args.priority = asString(note.props.priority);
      if (own('walkthrough')) args.walkthrough = own('walkthrough');
      // Workflow.md § Small items: a bug is small unless the note says `size: full`; a feature is full unless it says small.
      args.size = asString(note.props.size) || (asString(note.props.kind) === 'Feature' ? 'full' : 'small');
      // What was noticed may be in code that isn't merged yet.
      if (from && !ENDED.has(prop(from, 'status'))) args['depends-on'] = [...many('depends_on'), from.name];
      const name = createTask(args);
      writeText(file, setProperties(before, { work_item: `[[${name}]]`, problem: '' }), before);
      out.push(`queued: ${name}`);
    } catch (e) {
      const why = (e as Error).message;
      out.push(`${title} can't be queued: ${why}`);
      if (before) {
        const text = setProperties(before, { problem: why });
        if (text !== before) writeText(file, text, before);
      }
    }
  }
  return out;
}
