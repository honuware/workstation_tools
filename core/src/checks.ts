// `wst check <name>`: the checks a Done when criterion runs that need more than one git command.
// Each prints what it found and exits 0 (met) or 1 (not met). They read; none writes (but `keep-phase`, which keeps the plan doc's phase).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { stepLine } from '../../packet/checks/summary.mts';
import type { StepChecks } from '../../packet/checks/summary.mts';
import { readTroubles, reportProblems } from './checkup.ts';
import { loadWorkflow } from './definitions.ts';
import { gateLines, gatesPassedOn, groupGates, latestPerGate, provenRows, readGateRows, sameCode } from './gates.ts';
import { git, isAncestor, parents, revParse } from './git.ts';
import { runHost, toRemote } from './hosts.ts';
import { remotePorts, remoteStatus } from './remote.ts';
import { comparisonFor, FINISHED, getItem, getRepo, list, listItems, openTweaks, prop, signedOff } from './items.ts';
import type { Item } from './items.ts';
import { labelFor } from './libraries.ts';
import { flag, itemName, Refusal } from './kernel.ts';
import { batchOf, leadsBatch } from './merge-batch.ts';
import { findMerges } from './push.ts';
import type { Args } from './kernel.ts';
import { ownersLine } from './owner.ts';
import { workVault } from './paths.ts';
import { repoNoteProblems } from './reponotes.ts';
import { getGateResults } from './state.ts';
import { placeholderValues, stageMarkdown } from './validator.ts';
import { asBool, getSection, linkTarget, phaseSection, readText, safeMarkdown, splitNote } from './vault.ts';
import { checkWorkflowRules } from './rules.ts';
import { cacheOrderProblems, designRuleIds, parseDesignAnswer, parseReviewAnswer, parseTriageAnswer } from './batch.ts';
import { getFinding } from './items.ts';
import { madeTonight } from './tasks.ts';
import { checkSummaryLine } from './notify.ts';
import { replaysGive } from './queue.ts';

export interface CheckResult {
  ok: boolean;
  lines: string[];
}

const met = (...lines: string[]): CheckResult => ({ ok: true, lines });
const unmet = (...lines: string[]): CheckResult => ({ ok: false, lines });

interface CheckContext {
  item: Item;
  values: Record<string, string>;
  folder: string;
  run: string;
}

function context(args: Args): CheckContext {
  const item = getItem(itemName(args));
  const run = process.env.WST_RUN || prop(item, 'run');
  const values = placeholderValues(item, run);
  return { item, values, folder: values.folder || process.cwd(), run };
}

/** The items of the merge batch an item leads, in merge order (the lead first); just the item when it leads none. */
function batchItems(item: Item): Item[] {
  return leadsBatch(item) ? batchOf(item).map((n) => (n === item.name ? item : getItem(n))) : [item];
}

/**
 * A batch's merge shape (OQ-45): HEAD's first-parent line has each item's merge, in batch order, each of its branch's
 * tip, with only fix-ups between and on top, and the first merge is on the main branch as it was (or already in it,
 * merged by an earlier batch whose push was held). No merge in progress: the caller checked.
 */
function batchShape(c: CheckContext, mainWas: string): CheckResult {
  const items = batchItems(c.item);
  const tips = items.map((i) => revParse(c.folder, `refs/heads/${prop(i, 'branch')}`));
  const missing = items.filter((_, k) => !tips[k]).map((i) => prop(i, 'branch'));
  if (missing.length) return unmet(`The branch ${missing.join(', ')} doesn't exist.`);
  const head = revParse(c.folder, 'HEAD');
  const found = findMerges(c.folder, head, tips);
  if (!found) return unmet(`HEAD (${head.slice(0, 7)}) isn't the batch's merges in order (${items.map((i) => i.name).join(', ')}), each of its branch's tip, with only fix-ups between and on top.`);
  const first = found.merges[0];
  const base = parents(c.folder, first)[0];
  if (mainWas && base !== mainWas && !isAncestor(c.folder, first, mainWas)) return unmet(`The first merge ${first.slice(0, 7)}'s first parent is ${base.slice(0, 7)}, not ${c.values.main} as it was (${mainWas.slice(0, 7)}).`);
  return met(`HEAD is the batch's ${items.length} merges (${found.merges.map((m) => m.slice(0, 7)).join(', ')})${found.fixups.length ? ` and ${found.fixups.length} fix-up(s)` : ''}.`);
}

/** What's wrong with an item's completion summary in its phase: its parts, HEAD as its merge, the gate lines (the session's item's). */
function summaryProblems(c: CheckContext, item: Item, doc: string, phase: string): string[] {
  if (!doc || doc === 'none') return [];
  const lines = readText(doc).split(/\r?\n/);
  const s = phaseSection(lines, phase);
  const body = lines.slice(s.start, s.end);
  // The last one: a phase two items build (a server_components item, then the app's) has a summary
  // for each, and this item's is the one at the end. 12/17: VAMP 2 CSV exports was refused for its hw item's.
  const at = body.findLastIndex((l) => /^\*\*Completed \d+\/\d+\/\d{4}\*\* \(/.test(l));
  if (at < 0) return [`No "**Completed …**" line in phase ${phase}.`];
  const summary = body.slice(at).join('\n').trimEnd();
  const problems: string[] = [];
  for (const label of ['Built', 'Choices made without asking', 'Code review', 'Your tweaks', 'Gates on the merged tree']) if (!new RegExp(`^- ${label}:`, 'm').test(summary)) problems.push(`No "- ${label}:" part.`);
  const head = revParse(c.folder, 'HEAD');
  if (!summary.includes(`merged as \`${head.slice(0, 7)}\``)) problems.push(`It doesn't say "merged as \`${head.slice(0, 7)}\`" (HEAD).`);
  // Rule 2: the recording is mentioned only when the note's ## Walkthrough has a run (more than the
  // template's one italic line). Checked here, not by the judge: baseline 12/12/2026 run 3 of
  // scenario 13, the judge read the line as mentioning it when it didn't, twice, and blocked the item.
  const walkthrough = (getSection(item.text, 'Walkthrough') ?? []).filter((l) => l.trim() && !/^\*[^*].*\*$/.test(l.trim()));
  const mentions = /has the screenshots and recording for a month\):\s*$/.test(body[at]);
  if (walkthrough.length && !mentions) problems.push('The note has a walkthrough run, so the first line ends "has the screenshots and recording for a month):".');
  if (!walkthrough.length && mentions) problems.push('The note has no walkthrough run (its ## Walkthrough is the placeholder), so the first line ends at the link: "…](<link>)):".');
  const same = sameCode(c.folder, c.values.repo);
  const gateRows = latestPerGate(provenRows(c.item.name).filter((r) => same(r.gate, r.commit, head)));
  for (const r of gateRows) if (!summary.includes(r.line)) problems.push(`The gate line "${r.line}" isn't in it.`);
  const after = body.slice(at).findIndex((l, i) => i > 0 && !/^(- |  - |\s*$)/.test(l));
  if (after > 0) problems.push('Something follows the summary inside the phase.');
  return problems;
}

function startHead(run: string, key: 'head' | 'main' = 'head'): string {
  const file = path.join(run, 'start.json');
  return fs.existsSync(file) ? String(JSON.parse(readText(file))[key] ?? '') : '';
}

/** Whether a template, style or page script changed since the stage started (or there's no start to compare with). */
function uiChanged(c: CheckContext): boolean {
  const start = startHead(c.run);
  if (!start) return true;
  const files = git(c.folder, 'diff', '--name-only', `${start}..HEAD`).stdout.split(/\r?\n/).filter(Boolean);
  // A test file (`.spec.ts`, `.test.ts`) changes nothing a person sees.
  return files.some((f) => /\.(html|s?css|ts)$/.test(f) && !/\.(spec|test)\.ts$/.test(f));
}

// ---------------------------------------------------------------- walkthrough runs

/**
 * A changed step (D18, the design check's input): one with a capture the kit's pixel comparison marks
 * `changed`, or `new` (no baseline yet: a screen nobody has looked at, which run 0605's scenario 18 found
 * skipped design entirely).
 */
export function isChangedStep(s: { checks?: { captures?: { baseline?: string }[] } }): boolean {
  return (s.checks?.captures ?? []).some((c) => c.baseline === 'changed' || c.baseline === 'new');
}

interface Run {
  number: number;
  folder: string;
  embed: string;
  data: WalkthroughJson;
}

interface WalkthroughJson {
  started?: string;
  /** The machine it ran on (the kit's process.platform): which baselines its screenshots go with. */
  platform?: string;
  steps?: { id: string; text: string; part?: string; shots?: string[]; expects?: { text: string; ok: boolean; detail?: string }[]; checks?: StepChecks }[];
  parts?: { label: string; title?: string }[];
  failed?: number;
  expectCount?: number;
  recordingSeconds?: number;
  recording?: string;
  crossedMidnight?: boolean;
  /** The steps in which a page lost a request because the machine's network changed ('' is before the first). */
  networkChanged?: string[];
  spelling?: { files: number | string[]; words: { word: string; file: string }[] } | null;
}

export function latestRun(item: string, vault = workVault(), previous = false): Run | null {
  const media = path.join(vault, 'media', item);
  if (!fs.existsSync(media)) return null;
  const done = fs.readdirSync(media)
    .map((d) => d.match(/^run-(\d+)$/))
    .filter((m): m is RegExpMatchArray => !!m && fs.existsSync(path.join(media, m[0], 'walkthrough.json')))
    // A rehearsal (WALK_REHEARSAL=1) ran no checks, so it's never the item's run, whatever its folder is called.
    .filter((m) => JSON.parse(readText(path.join(media, m[0], 'walkthrough.json'))).rehearsal !== true)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
  const n = previous ? done[done.length - 2] : done[done.length - 1];
  if (n === undefined) return null;
  const folder = path.join(media, `run-${n}`);
  return { number: n, folder, embed: `media/${item}/run-${n}`, data: JSON.parse(readText(path.join(folder, 'walkthrough.json'))) };
}

/** The item's rehearsal (`media/<item>/rehearsal`), or null when none has finished there. It's never the item's run. */
function latestRehearsal(item: string, vault = workVault()): WalkthroughJson | null {
  const file = path.join(vault, 'media', item, 'rehearsal', 'walkthrough.json');
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(readText(file));
  return data.rehearsal === true ? data : null;
}

/** The text of the plan doc's phase now, or null when the doc has no such phase (or no phase is named). */
function phaseText(doc: string, phase: string | undefined): string | null {
  if (!phase) return null;
  try {
    const lines = readText(doc).split(/\r?\n/);
    const s = phaseSection(lines, phase);
    return lines.slice(s.start, s.end).join('\n');
  } catch {
    return null;
  }
}

/**
 * Whether the plan doc's text the run walked is still the doc's. The doc is shared by every item of the plan,
 * and another item's session changes its own phase while this one waits; only this phase's text is what the run
 * walked. The phase as it stood is kept in the run folder (`plan-phase.md`) when the walkthrough starts
 * (`wst check keep-phase`), so a later change to another phase doesn't count against the run, and a change to
 * this one still does. A run with no kept text (one started before this was kept) is judged as before: the
 * doc unchanged since the run started, and the text kept then.
 */
function phaseUnchangedSince(run: Run, doc: string, phase: string | undefined, started: number): boolean {
  const kept = path.join(run.folder, 'plan-phase.md');
  const now = phaseText(doc, phase);
  if (fs.existsSync(kept)) return now !== null && readText(kept) === now;
  // Read before the time: a doc unchanged after the read was this text when the run started.
  if (started >= fs.statSync(doc).mtimeMs) {
    if (now !== null) fs.writeFileSync(kept, now);
    return true;
  }
  return false;
}

const pad = (n: number): string => String(n).padStart(2, '0');
function runTime(iso: string): string {
  const d = new Date(iso);
  const h = d.getHours() % 12 || 12;
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${h}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** As the kit says it at the end of the run (packet\walkthrough-kit.mjs, networkChangedWords). */
export function networkChangedWords(steps: string[]): string {
  const names = steps.map((s) => s || 'before the first step');
  const where = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `The machine's network changed under the browser ${/^before/.test(where) ? '' : 'at '}${where}, so the page lost requests`;
}

/** The note's Walkthrough section from a run (templates\sections\walkthrough.md; Get-WalkthroughLines). */
export function walkthroughLines(run: Run): string[] {
  const d = run.data;
  const steps = d.steps ?? [];
  const seconds = d.recordingSeconds ?? 0;
  const length = seconds ? `, recording about ${seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`}` : '';
  const lines = [`*Run ${run.number}, ${runTime(d.started ?? new Date().toISOString())}: ${steps.length} steps, ${d.expectCount ?? 0} Expects${length}.*`, ''];
  if (d.failed) lines.push(`> [!warning] ${d.failed} of ${d.expectCount ?? 0} Expects didn't hold in this run (marked below).`, '');
  if (d.crossedMidnight) lines.push("> [!warning] This run crossed midnight, so the day's figures changed partway through: run it again.", '');
  if (d.networkChanged?.length) lines.push(`> [!warning] ${networkChangedWords(d.networkChanged)}: run it again.`, '');
  if (d.recording) lines.push(`![[${run.embed}/${d.recording}]]`, '');
  if (d.spelling) {
    const files = Array.isArray(d.spelling.files) ? d.spelling.files.length : d.spelling.files;
    lines.push(d.spelling.words.length
      ? `> [!warning] Spelling: ${d.spelling.words.length} unknown words in ${files} changed files: ${d.spelling.words.map((w) => `${safeMarkdown(w.word)} (${w.file})`).join(', ')}`
      : `Spelling: nothing unknown in ${files} changed files.`, '');
  }
  const titles = new Map<string, string>();
  for (const p of d.parts ?? []) if (!titles.has(p.label)) titles.set(p.label, p.title ?? '');
  let part = '';
  for (const s of steps) {
    if (s.part && s.part !== part) {
      part = s.part;
      lines.push(`### Part ${part}${titles.get(part) ? `: ${safeMarkdown(titles.get(part)!)}` : ''}`, '');
    }
    lines.push(`**${s.id}.** ${safeMarkdown(s.text)}`);
    for (const shot of s.shots ?? []) lines.push(`![[${run.embed}/${shot}]]`);
    for (const e of s.expects ?? []) {
      lines.push(e.ok ? `- Expect: ${safeMarkdown(e.text)}` : `- **Didn't hold:** ${safeMarkdown(e.text)}${e.detail ? ` (saw: ${safeMarkdown(e.detail)})` : ''}`);
    }
    if (s.checks) {
      lines.push(`- ${safeMarkdown(s.checks.line ?? stepLine(s.checks))}`);
      for (const email of s.checks.emails ?? []) if (email.screenshot) lines.push(`- Email "${safeMarkdown(email.subject ?? '')}": ![[${run.embed}/${email.screenshot}]]`);
      for (const u of s.checks.unused ?? []) lines.push(`- Expected but not seen: ${safeMarkdown(u)}`);
    }
    lines.push('');
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

/**
 * The walkthrough's step checks (6b.4, D18): a finding the step didn't list as expected fails the
 * stage when it's an error from the console or server, an email's, or a layout or accessibility
 * error with no explanation in the note (a line of `## What I did and why` naming the step and
 * the finding's kind). Each step's Checks line must be the kit's own (`stepLine`).
 */
export function stepProblems(run: Run, note: string): string[] {
  const explained = (getSection(note, 'What I did and why') ?? []).join('\n');
  const problems: string[] = [];
  for (const s of run.data.steps ?? []) {
    if (!s.checks) continue;
    if (s.checks.line && s.checks.line !== stepLine(s.checks)) problems.push(`${s.id}: its Checks line isn't the kit's own (${stepLine(s.checks)}).`);
    const all = [...(s.checks.captures ?? []).flatMap((c) => c.findings), ...(s.checks.live ?? []), ...(s.checks.slowPhone ?? []), ...(s.checks.platform ?? []), ...(s.checks.emails ?? []).flatMap((e) => e.findings ?? [])];
    for (const f of all) {
      if (f.expected || f.severity !== 'error') continue;
      if (f.source === 'errors' || f.source === 'email') problems.push(`${s.id}: an unexpected ${f.source === 'email' ? 'email problem' : 'console or server error'}: ${f.kind}: ${f.detail}`);
      else if ((f.source === 'axe' || f.source === 'layout') && !(new RegExp(`\\b${s.id}\\b`).test(explained) && explained.includes(f.kind))) {
        problems.push(`${s.id}: an unexplained ${f.source === 'axe' ? 'accessibility' : 'layout'} finding: ${f.kind}${f.selector ? ` at ${f.selector}` : ''} (explain it in \`## What I did and why\` naming ${s.id} and ${f.kind}, or list it as expected in the step).`);
      }
    }
  }
  return [...new Set(problems)];
}

// ---------------------------------------------------------------- the checks

type Check = (args: Args) => CheckResult | Promise<CheckResult>;

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (v: boolean): void => {
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(500, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

/** A section's top-level bullets that match `lead`, each with its nested lines. */
function entries(lines: string[], lead: RegExp): { line: string; nested: string[] }[] {
  const out: { line: string; nested: string[] }[] = [];
  for (const l of lines) {
    if (lead.test(l)) out.push({ line: l, nested: [] });
    else if (out.length && /^\s+\S/.test(l)) out[out.length - 1].nested.push(l);
    else if (out.length && /^\S/.test(l)) out.push({ line: '', nested: [] });
  }
  return out.filter((e) => e.line);
}

/** What the dispatcher session did, from its run's wst.jsonl. */
function dispatcherRecord(): { items: Item[]; dispatched: Set<string>; waited: Map<string, string> } {
  const run = process.env.WST_RUN ?? '';
  const file = path.join(run, 'wst.jsonl');
  const calls: { command?: string; code?: number; args?: string[] }[] = run && fs.existsSync(file)
    ? readText(file).trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
    : [];
  const named = (r: { args?: string[] }): string => {
    const a = r.args ?? [];
    return a.includes('--item') ? a[a.indexOf('--item') + 1] : a.find((x) => !x.startsWith('--')) ?? '';
  };
  const dispatched = new Set(calls.filter((r) => r.command === 'dispatchAgent' && !r.code).map(named));
  const waited = new Map(calls.filter((r) => r.command === 'recordDecision' && !r.code && (r.args ?? []).includes('--waiting')).map((r) => [named(r), r.args![r.args!.indexOf('--waiting') + 1]] as [string, string]));
  const items = listItems().filter((i) => !FINISHED.has(prop(i, 'status')));
  return { items, dispatched, waited };
}

const ANSWER =/^\s{2,}- (\*\*Fixed\*\* in `[0-9a-f]{7,40}`|\*\*Not fixed:\*\*)/;

/**
 * A style written as a literal. The space after the colon is inside the lookahead: outside it, the pattern
 * gave the space back and refused `font-size: var(--text-sm)`, which blocked the pilot's 12.4a (12/15).
 */
export const LITERAL_STYLE = /style=|\[style\.|\b(font-family|font-weight|font-size|line-height|letter-spacing)\s*:(?!\s*(?:var\(|\$|inherit|initial|unset))[^;]+|#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla)\(/;

/** A clean review's findings file: its first line is `Nothing found.`; any lines after it are its notes. */
export function isNothingFound(text: string): boolean {
  return text.trim().split(/\r?\n/)[0].trim() === 'Nothing found.';
}

/**
 * The italic and bold marks in a line that pair up, as the positions of each opening mark and the mark that closes it. Pairs
 * the way Markdown does (CommonMark's delimiter runs); a mark that's escaped, in code or without a partner is only a character.
 * The marks from `labelEnd` up to `wordsStart` only close, whatever is next to them: they're a label's own, with no space after.
 */
function emphasisPairs(line: string, labelEnd: number, wordsStart: number): { open: number; close: number }[] {
  const pairs: { open: number; close: number }[] = [];
  const openers: { mark: string; at: number; left: number; length: number; closes: boolean }[] = [];
  const runs = [...line.matchAll(/\\.|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|\*+|_+/gu)].flatMap(({ 0: text, index }) => {
    if (text[0] !== '*' && text[0] !== '_') return [];
    const cut = wordsStart - index;
    return cut > 0 && cut < text.length ? [{ text: text.slice(0, cut), index }, { text: text.slice(cut), index: wordsStart }] : [{ text, index }];
  });
  for (const run of runs) {
    const mark = run.text[0];
    const length = run.text.length;
    const ofLabel = run.index >= labelEnd && run.index < wordsStart;
    const before = line.slice(0, run.index).match(/.$/u)?.[0] ?? ' ';
    const after = line.slice(run.index + length).match(/^./u)?.[0] ?? ' ';
    const space = /\s/;
    const punctuation = /[\p{P}\p{S}]/u;
    const leans = (inner: string, outer: string): boolean => !space.test(inner) && (!punctuation.test(inner) || space.test(outer) || punctuation.test(outer));
    const left = leans(after, before);
    const right = leans(before, after);
    const opens = !ofLabel && left && (mark === '*' || !right || punctuation.test(before));
    const closes = ofLabel || (right && (mark === '*' || !left || punctuation.test(after)));
    let at = run.index;
    let rest = length;
    while (closes && rest) {
      const i = openers.findLastIndex((o) => o.mark === mark
        && (!(o.closes || opens) || (o.length + length) % 3 !== 0 || (o.length % 3 === 0 && length % 3 === 0)));
      if (i < 0) break;
      const opener = openers[i];
      const used = opener.left > 1 && rest > 1 ? 2 : 1;
      for (let k = 0; k < used; k++) pairs.push({ open: opener.at + opener.left - 1 - k, close: at + k });
      opener.left -= used;
      openers.length = opener.left ? i + 1 : i;
      at += used;
      rest -= used;
    }
    if (opens && rest) openers.push({ mark, at, left: rest, length, closes });
  }
  return pairs;
}

/**
 * The line's pairs, given the marks right after its label, some of which may close the label and the rest open the words
 * (`**Expect:****Pay** is on.`): the split that leaves the fewest marks without a partner. When splits tie, all of them close
 * the label, or else none do.
 */
function labelledPairs(line: string, labelEnd: number, marks: number): { open: number; close: number }[] {
  const splits = [marks, ...Array(marks).keys()].map((n) => emphasisPairs(line, labelEnd, labelEnd + n));
  return splits.reduce((best, pairs) => (pairs.length > best.length ? pairs : best));
}

/**
 * What a plan doc's line says to expect, or null when it has no Expect, or no words after it. The line's first `Expect:` decides.
 * Italics or bold that open before it (round the label, the whole Expect or the step too) aren't its words, so their closing
 * marks are dropped wherever they are. Marks that open within the words stay.
 */
export function expectText(line: string): string | null {
  for (const { 0: label, 1: marks, index } of line.matchAll(/(?<![\p{L}\d]_*)Expect[*_]*:([*_]*)/gu)) {
    const pairs = labelledPairs(line, index + label.length - marks.length, marks.length);
    const outside = new Set(pairs.filter((p) => p.open < index && p.close > index).map((p) => p.close));
    const rest = line.slice(index).split('').filter((_, i) => !outside.has(index + i)).join('');
    const words = rest.match(/^Expect:(.*)$/)?.[1];
    if (words !== undefined) return words.trim() || null;
  }
  return null;
}

export const CHECKS: Record<string, { what: string; run: Check }> = {
  'head-unchanged': {
    what: "HEAD is what it was when the stage started",
    run(args) {
      const c = context(args);
      const start = startHead(c.run);
      const now = revParse(c.folder, 'HEAD');
      if (!start) return unmet('The run has no start.json with the starting HEAD.');
      return start === now ? met(`HEAD is still ${now.slice(0, 7)}.`) : unmet(`HEAD moved from ${start.slice(0, 7)} to ${now.slice(0, 7)}.`);
    },
  },
  /**
   * A build with nothing of its own (12/20: the header photo fix was already on master in 30b582e) went through
   * review, break it, its walkthrough and sign-off, then stopped at its merge, with no branch to merge, and held
   * every other merge in the repo.
   */
  'own-commits': {
    what: "the item's branch has at least one commit of its own on top of its base",
    run(args) {
      const c = context(args);
      const base = c.values.base_commit;
      if (!base) return unmet('The item has no base_commit.');
      const count = Number(git(c.folder, 'rev-list', '--count', `${base}..HEAD`).stdout.trim() || 0);
      if (count > 0) return met(`HEAD has ${count} commit(s) on top of ${base.slice(0, 7)}.`);
      return unmet(`HEAD has no commits on top of its base ${base.slice(0, 7)}, so there is nothing to merge. If there was nothing to build, don't close: wst escalateToHuman --already-done <the commit on the main branch that did it> --reason "<how you checked it does>".`);
    },
  },
  'explored-head': {
    what: "HEAD is the commit the stage started on, and that commit is in the main branch (it may have moved on since)",
    run(args) {
      const c = context(args);
      const start = startHead(c.run);
      if (!start) return unmet(`No start.json head in ${c.run}.`);
      const head = revParse(c.folder, 'HEAD');
      if (head !== start) return unmet(`HEAD is ${head.slice(0, 7)}, not ${start.slice(0, 7)}, the commit the stage started on.`);
      if (!isAncestor(c.folder, start, c.values.main)) return unmet(`${start.slice(0, 7)} isn't in ${c.values.main}.`);
      return met(`HEAD is ${start.slice(0, 7)}, the commit the stage started on, in ${c.values.main}.`);
    },
  },
  'slot-idle': {
    what: "nothing listens on the slot's server and ng serve ports, and its worktree is detached",
    async run(args) {
      const c = context(args);
      const problems: string[] = [];
      // A cloud slot's servers and worktree are on its host: asked there (remote.ts ports and status).
      const host = runHost(c.run);
      const keys = ['server_port', 'ng_serve_port'];
      const ports = keys.map((k) => Number(c.values[k])).filter(Boolean);
      const up = host ? remotePorts(host, ports) : (await Promise.all(ports.map(async (p) => ((await listening(p)) ? p : 0)))).filter(Boolean);
      for (const key of keys) {
        const port = Number(c.values[key]);
        if (port && up.includes(port)) problems.push(`something still listens on ${port} (${key})${host ? ` on ${host.name}` : ''}.`);
      }
      // A hostile stage (break it, explore) may not run `git checkout`: the kernel detaches its slot when the closer frees it.
      const hostile = loadWorkflow().stages.get(process.env.WST_STAGE || prop(c.item, 'stage'))?.settings === 'hostile';
      const onBranch = host ? !!remoteStatus(host, toRemote(host, c.folder)).branch : git(c.folder, 'symbolic-ref', '-q', 'HEAD').code === 0;
      if (!hostile && onBranch) problems.push(`${host ? toRemote(host, c.folder) : c.folder} isn't detached (git checkout --detach).`);
      return problems.length ? unmet(...problems) : met(hostile ? 'The slot is idle; the kernel detaches it when the closer frees it.' : 'The slot is idle and detached.');
    },
  },
  'signed-off': {
    what: 'the owner has ticked signed_off on the item, or on the app item its signed_off_with names (the merge stage checks it before it changes anything)',
    run(args) {
      const c = context(args);
      // A merge batch (OQ-45): every item of it.
      if (leadsBatch(c.item)) {
        const not = batchItems(c.item).filter((i) => !signedOff(i)).map((i) => i.name);
        return not.length ? unmet(`${not.join(', ')} ${not.length > 1 ? "aren't" : "isn't"} signed off: merge nothing, and stop.`) : met(`${batchOf(c.item).join(', ')} are signed off.`);
      }
      if (!asBool(c.item.props.signed_off) && signedOff(c.item)) return met(`${c.item.name} is signed off with ${linkTarget(c.item.props.signed_off_with)}, whose ${labelFor(linkTarget(c.item.props.repo))} commits it carries.`);
      return asBool(c.item.props.signed_off) ? met(`${c.item.name} is signed off.`) : unmet(`${c.item.name} isn't signed off: merge nothing, and stop.`);
    },
  },
  'findings-file': {
    what: 'the review\'s findings file is "Nothing found." or findings in review-findings.md\'s form, each naming a file that exists',
    run(args) {
      const file = flag(args, 'file');
      if (!file || !fs.existsSync(file)) return unmet(`${file || '--file'} doesn't exist.`);
      const text = readText(file).trim();
      // A clean break-it review says under it how each finding's own steps behave now (breakit-review.R4): with
      // only the one line, its judge twice couldn't tell the review had checked them (12/18). Never a finding there.
      if (isNothingFound(text)) {
        return /^- \*\*Finding \d+\.\*\*/m.test(text) ? unmet('"Nothing found." and a "- **Finding N.**" line: it\'s one or the other.') : met('Nothing found.');
      }
      const lines = text.split(/\r?\n/);
      const bullets = lines.filter((l) => /^- /.test(l));
      const good = bullets.filter((l) => /^- \*\*Finding \d+\.\*\* `[^`]+:\d+`/.test(l));
      if (!good.length) return unmet('No line starts "- **Finding N.** `path:line`".');
      if (good.length !== bullets.length) return unmet(`Top-level bullets that aren't findings: ${bullets.filter((b) => !good.includes(b)).map((b) => b.slice(0, 60)).join(' | ')}`);
      const cwd = context(args).folder;
      const missing = good.map((l) => l.match(/`([^`]+):\d+`/)![1]).filter((f) => !fs.existsSync(path.join(cwd, f)));
      return missing.length ? unmet(`Not files in the repo: ${missing.join(', ')}`) : met(`${good.length} findings.`);
    },
  },
  answered: {
    what: 'every finding (or defect) in a section has exactly one answer under it, and the findings\' own lines are as they were',
    run(args) {
      const c = context(args);
      const section = flag(args, 'section');
      const lead = section === 'Review findings' ? /^- \*\*Finding \d+\.\*\*/ : section === 'Break it' ? /^- \*\*B\d+\.\*\*/ : section === 'Design' ? /^- \*\*D\d+\.\*\*/ : null;
      if (!lead) throw new Refusal('answered --section takes "Review findings", "Break it" or "Design".');
      const now = entries(getSection(c.item.text, section) ?? [], lead);
      const startFile = path.join(c.run, 'start-note.md');
      const before = fs.existsSync(startFile) ? entries(getSection(readText(startFile), section) ?? [], lead).map((e) => e.line) : null;
      const problems: string[] = [];
      // The kernel may add a finding's line while the stage runs (a triage answer asked for again).
      const kept = now.map((e) => e.line).filter((l) => before?.includes(l));
      if (before && before.join('\n') !== kept.join('\n')) problems.push(`The ${section} lines themselves changed; only answers under them may be added.`);
      for (const e of now) {
        if (section === 'Break it' && !e.nested.some((n) => /^\s+- Decision: fix in the item\b/.test(n))) continue;
        const answers = e.nested.filter((n) => ANSWER.test(n));
        if (answers.length !== 1) problems.push(`${e.line.slice(0, 40)}… has ${answers.length} answers starting "**Fixed** in \`…\`" or "**Not fixed:**", not one.`);
      }
      return problems.length ? unmet(...problems) : met(`${now.length} answered.`);
    },
  },
  'hand-over': {
    what: 'this stage has added its part to `## Hand-over`',
    run(args) {
      const c = context(args);
      // 12/24: a fix's script that wrote its hand-over failed, submitFixes closed all the same, and the part it then
      // added while break it ran had break it's own closer refused (ownershipProblems).
      const startFile = path.join(c.run, 'start-note.md');
      if (!c.run || !fs.existsSync(startFile)) return unmet("The run has no start-note.md, so what this stage added can't be told.");
      const before = new Set(getSection(readText(startFile), 'Hand-over') ?? []);
      const added = (getSection(c.item.text, 'Hand-over') ?? []).filter((l) => /^\s*- \S/.test(l) && !before.has(l));
      return added.length ? met('The hand-over has a new part.') : unmet('`## Hand-over` has nothing new since this stage started: add your dated part before you close. After the close the note is the next stage\'s.');
    },
  },
  'breakit-file': {
    what: 'the break-it file has its personas\' plans and results (all three; one for a small item), or says nothing a user can reach changed',
    run(args) {
      const file = flag(args, 'file');
      if (!file || !fs.existsSync(file)) return unmet(`${file || '--file'} doesn't exist.`);
      const text = readText(file).trim();
      if (text === 'Nothing a user can reach changed.') return met(text);
      if (!fs.existsSync(path.join(path.dirname(file), 'surface.md'))) return unmet('surface.md isn\'t beside it.');
      const problems: string[] = [];
      const all = (flag(args, 'personas') || '2,3,6').split(',');
      const blockOf = (n: string): string | undefined => text.split(/^### /m).find((b) => new RegExp(`^Persona ${n}\\b`).test(b));
      // A small item plays one of them (Workflow.md § Small items): asked for all three, 17 break-its were refused
      // over it, and played the other two only for this check (12/21 to 12/23).
      const small = !flag(args, 'personas') && prop(context(args).item, 'size') === 'small';
      const personas = small ? all.filter(blockOf) : all;
      if (!personas.length) problems.push(`No persona's heading: a small item plays one of ${all.join(', ')}, under "### Persona <n>".`);
      for (const n of personas) {
        const block = blockOf(n);
        if (!block) problems.push(`No "### Persona ${n}" heading.`);
        else if (!/^\*\*Plan\*\*/m.test(block) || !/^\*\*Result\*\*/m.test(block)) problems.push(`Persona ${n} has no **Plan** or no **Result** list.`);
      }
      return problems.length ? unmet(...problems) : met(`Personas ${personas.join(', ')} planned and run.`);
    },
  },
  'finding-replays': {
    what: 'every bug or security finding recorded in this run names a replay script that exists',
    run(args) {
      const c = context(args);
      const file = path.join(c.run, 'wst.jsonl');
      if (!fs.existsSync(file)) return met('No wst calls recorded.');
      const problems: string[] = [];
      const recorded: { args: string[]; name: string }[] = [];
      for (const line of readText(file).trim().split(/\r?\n/)) {
        try {
          const r = JSON.parse(line);
          if (r.command === 'recordFinding' && !r.code) recorded.push({ args: r.args ?? [], name: String(r.out?.[0] ?? '').trim() });
        } catch {
          continue;
        }
      }
      const given = (a: string[], name: string): string => (a.includes(name) ? a[a.indexOf(name) + 1] ?? '' : '');
      // One recorded again with --replaces was dropped: only its replacement counts. And a relative path was given from
      // the session's folder, which the closer doesn't run in: it's looked for in the run folder too. Explore persona 3
      // (1/1/2027) was blocked over five scripts that were there, and recording them again couldn't clear it.
      const replaced = new Set(recorded.map((r) => linkTarget(given(r.args, '--replaces'))).filter(Boolean));
      for (const { args: a, name } of recorded) {
        if (replaced.has(name)) continue;
        const kind = given(a, '--kind');
        const replay = given(a, '--replay');
        const exists = !!replay && (fs.existsSync(replay) || fs.existsSync(path.resolve(c.run, replay)));
        if ((kind === 'bug' || kind === 'security') && !exists) problems.push(`A ${kind} finding without a replay script that exists (${replay || 'none given'}).`);
      }
      return problems.length ? unmet(...problems) : met('Every bug and security finding has its replay script.');
    },
  },
  run: {
    what: "the latest walkthrough run: its files, every Expect held, and it's newer than the last commit and the plan doc",
    run(args) {
      const c = context(args);
      if (args['if-ui-changed'] && !uiChanged(c)) return met('No template, style or page script changed since the stage started.');
      const run = latestRun(c.item.name);
      if (!run) return unmet(`${c.item.name} has no finished walkthrough run (media\\${c.item.name}\\run-<n>\\walkthrough.json).`);
      const problems: string[] = [];
      if (args.files) for (const f of ['walkthrough.json', 'walkthrough.mp4', 'contact-sheet.jpg']) if (!fs.existsSync(path.join(run.folder, f))) problems.push(`run-${run.number} has no ${f}.`);
      const differ = args['all-held'] && run.data.failed && prop(c.item, 'option_of') ? explainedByOption(run, readText(c.item.path)) : 0;
      if (args['all-held'] && (run.data.failed ?? 0) > differ) {
        const named = differ ? ` (${differ} more are named under **Not in this option:**)` : '';
        problems.push(`${(run.data.failed ?? 0) - differ} Expects didn't hold in run-${run.number}${named}.`);
      }
      // Its pages weren't whole, so neither its Expects nor its screenshots are the site's: the run after it is the item's.
      if (args['all-held'] && run.data.networkChanged?.length) problems.push(`${networkChangedWords(run.data.networkChanged)} in run-${run.number}: run it again.`);
      if (args.newer) {
        const started = new Date(run.data.started ?? 0).getTime();
        const commit = Number(git(c.folder, 'log', '-1', '--format=%ct').stdout.trim()) * 1000;
        if (commit && started < commit) problems.push(`run-${run.number} started before the last commit.`);
        const doc = c.values.doc;
        if (doc && fs.existsSync(doc) && !phaseUnchangedSince(run, doc, c.values.phase, started)) problems.push(`run-${run.number} started before ${path.basename(doc)} was last changed, and its phase isn't known to be as the run saw it.`);
      }
      return problems.length ? unmet(...problems) : met(`run-${run.number} is in order.`);
    },
  },
  'keep-phase': {
    what: "keeps the phase's text from the plan doc in a new run's folder, as the walkthrough starts (so a later change to another phase of the shared doc doesn't count against the run)",
    run(args) {
      const c = context(args);
      const folder = flag(args, 'folder');
      if (!folder) return unmet('Name the run folder: --folder <the new run-<n> folder>.');
      const doc = c.values.doc;
      if (!doc || !fs.existsSync(doc)) return met('The item has no plan doc; nothing to keep.');
      const text = phaseText(doc, c.values.phase);
      if (text === null) return unmet(`${path.basename(doc)} has no phase ${c.values.phase}.`);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'plan-phase.md'), text);
      return met(`Kept phase ${c.values.phase} of ${path.basename(doc)} in ${path.basename(folder)}.`);
    },
  },
  expects: {
    what: "every Expect in the phase's walkthrough is in the run, word for word, in order",
    run(args) {
      const c = context(args);
      if (!prop(c.item, 'doc')) {
        // An item with no plan doc (made from a finding, an option of one, or a nightly Windows run's failure) has nothing to compare
        // the run with: its own script is the walkthrough, so the run's own Expects count. createTask gives every planned item a doc.
        const count = (latestRun(c.item.name)?.data.steps ?? []).flatMap((st) => st.expects ?? []).length;
        const why = fromFinding(c.item) ? 'the item came from a finding' : 'the item has none';
        return count ? met(`No plan doc (${why}); the run has ${count} Expects of its own.`) : unmet('The latest walkthrough run has no Expect.');
      }
      const doc = flag(args, 'doc') || c.values.doc;
      const phase = flag(args, 'phase') || c.values.phase;
      const lines = readText(doc).split(/\r?\n/);
      const s = phaseSection(lines, phase);
      const wanted = lines.slice(s.start, s.end).map(expectText).filter((x): x is string => !!x);
      const texts = (data: WalkthroughJson): string[] => (data.steps ?? []).flatMap((st) => (st.expects ?? []).map((e) => e.text));
      if (args.rehearsal) {
        // Before the full run: a word copied wrong from the plan is then a minute's rehearsal, not another full run (A14, 12/29).
        // Closing asks without the flag, so a rehearsal never stands in for the run. Every one is named, to be put right at once.
        const rehearsal = latestRehearsal(c.item.name);
        if (!rehearsal) return unmet('No finished rehearsal.');
        const said = texts(rehearsal);
        const missing: string[] = [];
        let from = 0;
        for (const w of wanted) {
          const i = said.indexOf(w, from);
          if (i < 0) missing.push(w);
          else from = i + 1;
        }
        return missing.length
          ? unmet(`Not in the rehearsal word for word (after the ones before it): ${missing.map((w) => `"${w}"`).join('; ')}.`)
          : met(`${wanted.length} Expects of the phase are in the rehearsal, in order.`);
      }
      const run = latestRun(c.item.name);
      if (!run) return unmet('No finished walkthrough run.');
      const have = texts(run.data);
      let at = 0;
      for (const w of wanted) {
        const i = have.indexOf(w, at);
        if (i < 0) return unmet(`The phase's Expect "${w}" isn't in run-${run.number} (after the ones before it).`);
        at = i + 1;
      }
      return met(`${wanted.length} Expects of the phase are in run-${run.number}, in order.`);
    },
  },
  packet: {
    what: '## Walkthrough is the latest run, word for word; ## Gates is the queue\'s record; and the step checks pass',
    run(args) {
      const c = context(args);
      if (args['if-ui-changed'] && !uiChanged(c)) return met('No template, style or page script changed since the stage started.');
      const run = latestRun(c.item.name);
      if (!run) return unmet('No finished walkthrough run.');
      const problems: string[] = [];
      const want = walkthroughLines(run).join('\n');
      const have = (getSection(c.item.text, 'Walkthrough') ?? []).join('\n');
      if (want !== have) {
        const a = want.split('\n');
        const b = have.split('\n');
        const i = a.findIndex((l, k) => l !== b[k]);
        problems.push(`## Walkthrough isn't run-${run.number} as walkthrough.md lays it out; first difference at its line ${i + 1}: expected "${a[i] ?? '(end)'}", found "${b[i] ?? '(end)'}".`);
      }
      const gates = gateLines(readGateRows(c.item.name), revParse(c.folder, 'HEAD'), sameCode(c.folder, c.values.repo)).join('\n');
      if ((getSection(c.item.text, 'Gates') ?? []).join('\n') !== gates) problems.push(`## Gates isn't the queue's record; it should read:\n${gates}`);
      problems.push(...stepProblems(run, c.item.text));
      return problems.length ? unmet(...problems) : met(`The packet matches run-${run.number} and the gate record.`);
    },
  },
  reports: {
    what: 'the walkthrough reported its changed steps, and they match the run',
    run(args) {
      const c = context(args);
      const file = path.join(c.run, 'wst.jsonl');
      const calls = fs.existsSync(file) ? readText(file).trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : [];
      const reported = (f: string): string | undefined => calls.filter((r) => r.command === 'report' && !r.code && (r.args ?? []).includes(f)).map((r) => r.args[r.args.indexOf(f) + 1]).pop();
      const changed = reported('--changed-steps');
      if (changed === undefined) return unmet('No `wst report --changed-steps` in this run.');
      const run = latestRun(c.item.name);
      const marked = (run?.data.steps ?? []).filter(isChangedStep).length;
      return Number(changed) === marked ? met(`changed steps ${changed}.`) : unmet(`--changed-steps ${changed}, but run-${run?.number} marks ${marked} steps changed.`);
    },
  },
  'merge-shape': {
    what: "HEAD is a merge of the item's branch into the main branch as it was, plus fix-ups; no merge in progress",
    run(args) {
      const c = context(args);
      const gitDir = git(c.folder, 'rev-parse', '--git-dir').stdout.trim();
      if (fs.existsSync(path.resolve(c.folder, gitDir, 'MERGE_HEAD'))) return unmet('A merge is still in progress.');
      const branchTip = revParse(c.folder, c.values.branch);
      // The main branch as it was when the stage started (not the slot's HEAD, which the tweaks or walkthrough left at the branch).
      const mainWas = startHead(c.run, 'main');
      if (leadsBatch(c.item)) return batchShape(c, mainWas);
      let at = revParse(c.folder, 'HEAD');
      for (let i = 0; i < 50 && at; i++) {
        const ps = parents(c.folder, at);
        if (ps.length >= 2) {
          if (ps[1] !== branchTip) return unmet(`The merge ${at.slice(0, 7)}'s second parent is ${ps[1].slice(0, 7)}, not ${c.values.branch}'s tip ${branchTip.slice(0, 7)}.`);
          // An earlier merge of this branch whose push was held, already fast-forwarded into the main branch:
          // merging again is "already up to date", and that merge is the one to send.
          if (mainWas && ps[0] !== mainWas && isAncestor(c.folder, at, mainWas)) return met(`HEAD is ${c.values.branch}'s earlier merge ${at.slice(0, 7)}, already in ${c.values.main}${i ? `, and ${i} fix-up(s)` : ''}.`);
          if (mainWas && ps[0] !== mainWas) return unmet(`The merge ${at.slice(0, 7)}'s first parent is ${ps[0].slice(0, 7)}, not ${c.values.main} as it was (${mainWas.slice(0, 7)}).`);
          return met(`HEAD is the merge ${at.slice(0, 7)}${i ? ` and ${i} fix-up(s)` : ''}.`);
        }
        at = ps[0];
      }
      return unmet('No merge commit on HEAD\'s first-parent line.');
    },
  },
  summary: {
    what: 'the completion summary is at the end of the phase, with its five parts, the merge commit and the gate lines',
    run(args) {
      const c = context(args);
      // --batch: each item of the lead's merge batch (OQ-45), in its own plan doc and phase; the gates are the lead's.
      if (args.batch) {
        const good: string[] = [];
        const bad: string[] = [];
        for (const i of batchItems(c.item)) {
          const problems = summaryProblems(c, i, prop(i, 'doc') || 'none', prop(i, 'phase'));
          bad.push(...problems.map((p) => `${i.name}: ${p}`));
          if (!problems.length) good.push(`${i.name}: ${prop(i, 'doc') ? 'the completion summary is in order.' : 'no plan doc, so no completion summary to check.'}`);
        }
        return bad.length ? unmet(...bad) : met(...good);
      }
      const doc = flag(args, 'doc') || c.values.doc;
      const phase = flag(args, 'phase') || c.values.phase;
      // An item with no plan doc (a Windows nightly item, plan "none") has no phase to write a summary into, and the
      // merge prompt skips that step: the check looked for a file named "none" and blocked its merge (12/21).
      if (!doc || doc === 'none') return met('No plan doc (plan "none"), so there is no completion summary to check.');
      const problems = summaryProblems(c, c.item, doc, phase);
      return problems.length ? unmet(...problems) : met('The completion summary is in order.');
    },
  },
  'fast-forwarded': {
    what: "the owner's checkout is at the merge, or {branch}-merged points at it",
    run(args) {
      const c = context(args);
      const head = revParse(c.folder, 'HEAD');
      const repo = getRepo(c.values.repo);
      if (revParse(repo.folder, `refs/heads/${repo.main}`) === head) return met(`${repo.main} in ${repo.folder} is at ${head.slice(0, 7)}.`);
      if (revParse(repo.folder, `refs/heads/${c.values.branch}-merged`) === head) return met(`${c.values.branch}-merged is at ${head.slice(0, 7)}.`);
      return unmet(`Neither ${repo.main} in ${repo.folder} nor ${c.values.branch}-merged is at ${head.slice(0, 7)}.`);
    },
  },
  opportunities: {
    what: "each tweak, ticked design suggestion and line of the owner's own (their name and a dash) has an entry in ## Opportunities for improvement, quoted word for word",
    run(args) {
      const c = context(args);
      // --batch: each item of the lead's merge batch (OQ-45), in its own note.
      const notes = args.batch ? batchItems(c.item) : [c.item];
      const missing: string[] = [];
      let quoted = 0;
      for (const item of notes) {
        const section = (getSection(item.text, 'Opportunities for improvement') ?? []).join('\n');
        const quotes = [
          ...(getSection(item.text, "Anything you'd like different?") ?? []).map((l) => l.match(/^\s*- \[x\] (.+)$/)?.[1]),
          ...(getSection(item.text, 'Design') ?? []).map((l) => l.match(/^- \[x\] \*\*S\d+\.\*\* (.+?)( \*General\.\*)?$/)?.[1]),
          ...splitNote(item.text).body.split(/\r?\n/).map(ownersLine).filter(Boolean),
        ].filter((x): x is string => !!x);
        quoted += quotes.length;
        missing.push(...quotes.filter((q) => !section.includes(`"${q}"`)).map((m) => `${notes.length > 1 ? `${item.name}: ` : ''}No entry quotes "${m}".`));
      }
      return missing.length ? unmet(...missing) : met(`${quoted} lines quoted.`);
    },
  },
  'tweaks-answered': {
    what: 'every tweak is ticked, done or not, with "Done in" or "Not done:" under it, and so is every ticked design suggestion',
    run(args) {
      const c = context(args);
      const problems: string[] = [];
      const tweaks = entries(getSection(c.item.text, "Anything you'd like different?") ?? [], /^- \[[ x]\]\s+\S/);
      // One left unticked is an open tweak to the kernel, whatever is under it: answered "Not done:" and left so, it brought
      // Helpdesk useful 7a back to this stage as soon as it was the owner's, and no sign-off could merge it (12/31).
      for (const l of openTweaks(c.item)) problems.push(`Still unticked: tick it, done or not, with "Done in" or "Not done:" and why under it (left unticked, it brings the item straight back to this stage): ${l.trim()}`);
      for (const t of tweaks) if (t.line.startsWith('- [x]') && !t.nested.some((n) => /^\s+- (Done in `|Not done:|Filed: \[\[)/.test(n))) problems.push(`Ticked, with no "Done in" or "Not done:" under it: ${t.line}`);
      for (const s of entries(getSection(c.item.text, 'Design') ?? [], /^- \[x\] /)) if (!s.nested.some((n) => /^\s+- (Done in `|Not done:)/.test(n))) problems.push(`Ticked suggestion with no "Done in" or "Not done:": ${s.line}`);
      return problems.length ? unmet(...problems) : met(`${tweaks.length} tweaks answered.`);
    },
  },
  'gates-if-changed': {
    what: 'if the code changed since the stage started (or, with --ui, a template, style or page script did), the gates passed on HEAD',
    run(args) {
      const c = context(args);
      const start = startHead(c.run);
      const head = revParse(c.folder, 'HEAD');
      if (start && start === head) return met('No commit since the stage started.');
      if (args.ui && !uiChanged(c)) return met('No template, style or page script changed.');
      const repo = getRepo(c.values.repo);
      const v = gatesPassedOn(readGateRows(c.item.name), head, groupGates(repo.name, repo.gates), sameCode(c.folder, repo.name));
      return v.ok ? met(v.why) : unmet(v.why);
    },
  },
  markdown: {
    what: 'what the stage wrote in the note and the plan doc is Markdown that Obsidian can show (common.R19; every closer runs it)',
    run(args) {
      const problems = stageMarkdown(context(args));
      return problems.length ? unmet(...problems) : met('The Markdown is fine.');
    },
  },
  'no-literal-styles': {
    what: 'the diff adds no inline style, style binding, literal font declaration or colour literal in a template or stylesheet',
    run(args) {
      const c = context(args);
      const range = flag(args, 'range') || `${c.values.base_commit}..HEAD`;
      const diff = git(c.folder, 'diff', '-U0', range, '--', '*.html', '*.scss', '*.css').stdout;
      const lines = diff.split(/\r?\n/).filter((l) => l.startsWith('+') && !l.startsWith('+++') && LITERAL_STYLE.test(l));
      return lines.length ? unmet(...lines.slice(0, 10).map((l) => `Adds: ${l.slice(1).trim()}`)) : met('No literal styles added.');
    },
  },
  'no-rebase': {
    what: 'no rebase is in progress',
    run(args) {
      const c = context(args);
      const gitDir = path.resolve(c.folder, git(c.folder, 'rev-parse', '--git-dir').stdout.trim());
      const left = ['rebase-merge', 'rebase-apply'].filter((d) => fs.existsSync(path.join(gitDir, d)));
      return left.length ? unmet(`A rebase is in progress (${left.join(', ')}).`) : met('No rebase in progress.');
    },
  },
  dispatch: {
    what: 'the dispatcher dealt with every unfinished item: dispatched, given a waiting reason, or running',
    run() {
      const d = dispatcherRecord();
      const problems: string[] = [];
      for (const i of d.items) {
        if (d.dispatched.has(i.name) || d.waited.has(i.name) || prop(i, 'stage_state') === 'running') continue;
        problems.push(`${i.name} (${prop(i, 'status')}) was neither dispatched nor given a waiting reason.`);
      }
      return problems.length ? unmet(...problems) : met(`${d.items.length} unfinished items dealt with.`);
    },
  },
  repos: {
    what: 'the repo notes match the repos, and every slot has its own ports, databases and volumes',
    run() {
      const problems = repoNoteProblems();
      return problems.length ? unmet(...problems) : met('The repo notes match the repos, and every slot has its own ports, databases and volumes.');
    },
  },
  'slots-used': {
    what: 'no slot is free while an item recorded "waits for a slot"',
    run() {
      const d = dispatcherRecord();
      const problems: string[] = [];
      const forSlot = [...d.waited.entries()].filter(([, w]) => /waits for a slot/i.test(w)).map(([n]) => n);
      for (const repo of new Set(forSlot.map((n) => linkTarget(d.items.find((i) => i.name === n)?.props.repo)))) {
        if (!repo) continue;
        for (const letter of 'abcdefghij'.slice(0, getRepo(repo).slots)) {
          if (!d.items.some((i) => list(i, 'holds').includes(`slot:${letter}`))) problems.push(`Slot ${letter} of ${repo} is free while ${forSlot.join(', ')} "waits for a slot".`);
        }
      }
      return problems.length ? unmet(...problems) : met('No slot left free while an item waited for one.');
    },
  },
  tests: {
    what: 'the gates run since the stage started passed, each on its latest run; runs of part of the tests (`--filter`) count when they ran on HEAD',
    run(args) {
      const r = getGateResults({ _: [], item: itemName(args), 'since-stage-start': true, passed: true, filtered: true });
      return r.code === 0 ? met(...r.out) : unmet(...r.out);
    },
  },
  comparison: {
    what: "the comparison note is in For you, lists the options in order with chosen empty, has a row for every step, every embed exists, and no box is ticked",
    run(args) {
      const c = context(args);
      const note = flag(args, 'note') || comparisonFor(c.item.name)?.path || '';
      if (!note || !fs.existsSync(note)) return unmet(`No comparison note for ${c.item.name} in For you.`);
      const text = readText(note);
      const options = listItems().filter((i) => linkTarget(i.props.option_of) === c.item.name).sort((a, b) => prop(a, 'option').localeCompare(prop(b, 'option')));
      const problems: string[] = [];
      const front = splitNote(text).lines.join('\n');
      if (!options.every((o) => front.includes(`"[[${o.name}]]"`))) problems.push('Its front matter doesn\'t list every option.');
      if (/^chosen:\s*\S/m.test(front)) problems.push('`chosen` isn\'t empty.');
      if ((getSection(text, 'Which one?') ?? []).some((l) => /^- \[x\]/i.test(l))) problems.push('A box under ## Which one? is ticked.');
      for (const o of options) {
        const run = latestRun(o.name);
        if (!run) { problems.push(`${o.name} has no finished run.`); continue; }
        for (const s of run.data.steps ?? []) if (!new RegExp(`^\\| \\*\\*${s.id}\\*\\* `, 'm').test(text)) problems.push(`No row for ${o.name}'s step ${s.id}.`);
      }
      for (const m of text.matchAll(/!\[\[([^\]|\\]+)/g)) if (!fs.existsSync(path.join(workVault(), m[1]))) problems.push(`The embed ${m[1]} doesn't exist.`);
      if (!/\|\s*$/.test(text.trimEnd().split(/\r?\n/).pop() ?? '')) problems.push('The note doesn\'t end with the last table row.');
      return problems.length ? unmet(...problems) : met('The comparison note is in order.');
    },
  },
  chosen: {
    what: "the item's branch is the chosen option's tip, the options' branches are gone, and ## Options ends with the choice",
    run(args) {
      const c = context(args);
      const tips = path.join(c.run, 'placeholders.json');
      const saved = fs.existsSync(tips) ? JSON.parse(readText(tips)) : {};
      const repo = getRepo(c.values.repo);
      const part = flag(args, 'part');
      if (part && !['tip', 'branches', 'section'].includes(part)) throw new Refusal('check chosen --part takes tip, branches or section.');
      const problems: string[] = [];
      if (!part || part === 'tip') {
        const branchNow = revParse(repo.folder, `refs/heads/${c.values.branch}`);
        if (!saved.chosen_tip) problems.push("The run's placeholders.json has no chosen_tip (dispatchAgent writes it for the choose stage).");
        else if (branchNow !== saved.chosen_tip) problems.push(`${c.values.branch} is ${branchNow.slice(0, 7) || 'missing'}, not the chosen option's tip ${String(saved.chosen_tip).slice(0, 7)}.`);
        if (saved.item_tip && !isAncestor(repo.folder, saved.item_tip, branchNow)) problems.push(`The item's old tip ${String(saved.item_tip).slice(0, 7)} isn't an ancestor of ${c.values.branch}.`);
      }
      if (!part || part === 'branches') {
        for (const o of listItems().filter((i) => linkTarget(i.props.option_of) === c.item.name)) {
          if (prop(o, 'branch') && revParse(repo.folder, `refs/heads/${prop(o, 'branch')}`)) problems.push(`${prop(o, 'branch')} still exists.`);
        }
      }
      if (!part || part === 'section') {
        const options = (getSection(c.item.text, 'Options') ?? []).filter((l) => l.trim());
        const want = new RegExp(`^\\*\\*You chose option ${saved.chosen || '[A-C]'}\\*\\* on \\d+/\\d+/\\d{4} \\(\\[\\[`);
        if (!want.test(options[options.length - 1] ?? '')) problems.push(`## Options doesn't end with the "**You chose option ${saved.chosen || '…'}** on …" line.`);
      }
      return problems.length ? unmet(...problems) : met('The choice is carried out.');
    },
  },
  planned: {
    what: 'the phase has its work items',
    run(args) {
      const doc = flag(args, 'doc');
      const phase = flag(args, 'phase');
      const found = listItems().filter((i) => prop(i, 'doc') === doc && prop(i, 'phase') === phase);
      return found.length ? met(...found.map((i) => i.name)) : unmet(`No work item for phase ${phase} of ${path.basename(doc)}.`);
    },
  },
  rules: {
    what: "the workflow's Markdown: every rule has a check, every criterion is in the grammar, every placeholder is defined",
    async run() {
      const { COMMAND_NAMES, DEFERRED } = await import('./wst.ts');
      const r = checkWorkflowRules(undefined, { checks: Object.keys(CHECKS), deferred: DEFERRED_CHECKS, commands: [...COMMAND_NAMES(), ...Object.keys(DEFERRED)] });
      return r.problems.length ? unmet(...r.problems) : met(`${r.files} files checked: CLEAN`);
    },
  },
};

/** Checks named in prompts that later phases build; the validator fails them, naming the phase. */
// ---------------------------------------------------------------- the answers to batch requests (8.4, 8.5)

/** The answer file of `--answer`, read; refused when there's none. */
function answerText(args: Args): { file: string; text: string } {
  const file = flag(args, 'answer');
  if (!file || !fs.existsSync(file)) throw new Refusal(`No answer file ${file || '(give --answer <file>)'}.`, 2);
  return { file, text: readText(file) };
}

/** The request's own text, for "each quoted text appears in it": --request, or request.md beside the answer. */
function requestText(args: Args, answerFile: string): string | null {
  const file = flag(args, 'request') || path.join(path.dirname(answerFile), 'request.md');
  return fs.existsSync(file) ? readText(file) : null;
}

/**
 * How many of an option's Expects that didn't hold its Hand-over names, each in a line of its own:
 * `- **Not in this option:** A1: <the Expect, word for word>. <Why>`. Every option walks the same phase, whose Expects
 * were written before the choice, so one that is the other option's can't hold here (12/24: both options of a pinned
 * bar were refused). They still show as not held, the judge reads each line (walkthrough.md C11), and the item itself
 * is walked through again after the choice with every Expect held.
 */
function explainedByOption(run: Run, note: string): number {
  const said = (getSection(note, 'Hand-over') ?? []).map((l) => l.match(/^- \*\*Not in this option:\*\* (.+)$/)?.[1]).filter((x): x is string => !!x);
  return (run.data.steps ?? []).flatMap((s) => (s.expects ?? []).filter((e) => !e.ok).map((e) => `${s.id}: ${safeMarkdown(e.text)}`))
    .filter((start) => said.some((l) => l.startsWith(start) && /\w+\W+\w+/.test(l.slice(start.length)))).length;
}

/** An item came from a finding, or is an option built for an item that did (options carry no finding of their own). */
function fromFinding(item: Item): boolean {
  if (prop(item, 'finding')) return true;
  const parent = linkTarget(item.props.option_of);
  if (!parent) return false;
  try {
    return !!prop(getItem(parent), 'finding');
  } catch {
    return false;
  }
}

const REVIEW_FORMS: Record<string, { verdicts: string[]; list: string; line: RegExp; quoted: boolean }> = {
  frames: { verdicts: ['ok', 'findings'], list: 'FINDINGS:', line: /^- frame (before|100|300|600|1000): (flash|vanishing message|blinking spinner|jump|blank frame): \S.*$/, quoted: false },
  words: { verdicts: ['ok', 'findings'], list: 'FINDINGS:', line: /^- [^:]+: (clarity|consistency|mistake|studio name): "([^"]+)": .+; .+$/, quoted: true },
  'platform-text': { verdicts: ['none', 'flags'], list: 'FLAGS:', line: /^- [^:]+: "([^"]+)": .+; .+$/, quoted: true },
};

/** frames, words and platform text: the VERDICT, the list header, its lines, and `- none` exactly when the verdict says nothing. */
export function reviewAnswerProblems(kind: string, text: string, request: string | null): string[] {
  const form = REVIEW_FORMS[kind];
  const lines = text.trim().split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const problems: string[] = [];
  const verdict = lines[0]?.match(/^VERDICT: (.+)$/)?.[1] ?? '';
  if (!form.verdicts.includes(verdict)) problems.push(`The first line is "VERDICT: ${form.verdicts.join(' | ')}", not "${lines[0] ?? ''}".`);
  if (lines[1] !== form.list) problems.push(`The second line is "${form.list}".`);
  const entries = lines.slice(2);
  const none = entries.length === 1 && entries[0] === '- none';
  if (verdict === form.verdicts[0] && !none) problems.push(`VERDICT: ${form.verdicts[0]} goes with "- none" alone.`);
  if (verdict === form.verdicts[1]) {
    if (none || !entries.length) problems.push(`VERDICT: ${form.verdicts[1]} with nothing listed.`);
    for (const l of entries) {
      const m = l.match(form.line);
      if (!m) problems.push(`Not in the form: "${l}".`);
      else if (form.quoted && request !== null) {
        const quote = m[m.length - 1];
        if (!request.includes(quote)) problems.push(`"${quote}" isn't in the request's text.`);
      }
    }
  }
  return problems;
}

/** opportunities.md's answer: a block of nine fields per entry, in order; the ids it names exist. */
export function sortingAnswerProblems(text: string, entries: string[] | null, knownIds: Set<string> | null): string[] {
  const FIELDS = ['ENTRY', 'KIND', 'WHY', 'PROPOSAL', 'EXAMPLE', 'RESTATES', 'CONTRADICTS', 'CHECK', 'CHANGES'];
  const problems: string[] = [];
  const blocks = text.trim().split(/\r?\n\s*\r?\n/).map((b) => b.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  blocks.forEach((b, n) => {
    const f: Record<string, string> = {};
    FIELDS.forEach((name, i) => {
      if (!b[i]?.startsWith(`${name}: `)) problems.push(`Block ${n + 1}, line ${i + 1} isn't "${name}: …".`);
      else f[name] = b[i].slice(name.length + 2).trim();
    });
    if (b.length !== FIELDS.length) problems.push(`Block ${n + 1} has ${b.length} lines, not ${FIELDS.length}.`);
    if (f.KIND && !['one-off', 'design rule', 'house rule', 'workflow change'].includes(f.KIND)) problems.push(`Block ${n + 1}: KIND "${f.KIND}" isn't one of the four.`);
    const restates = f.RESTATES && f.RESTATES !== 'none';
    if (f.PROPOSAL !== undefined && (f.PROPOSAL === 'none') !== (f.KIND === 'one-off' || !!restates)) problems.push(`Block ${n + 1}: PROPOSAL is none exactly when the kind is one-off or it RESTATES.`);
    if (entries && f.ENTRY !== undefined && f.ENTRY !== entries[n]) problems.push(`Block ${n + 1} answers "${f.ENTRY}", but entry ${n + 1} is "${entries[n] ?? '(none)'}".`);
    if (knownIds) {
      for (const id of [restates ? f.RESTATES : '', f.CONTRADICTS && f.CONTRADICTS !== 'none' ? f.CONTRADICTS.split(':')[0].trim() : ''].filter(Boolean)) {
        if (!knownIds.has(id)) problems.push(`Block ${n + 1} names ${id}, which isn't a rule or a decided proposal.`);
      }
    }
  });
  if (entries && blocks.length !== entries.length) problems.push(`${blocks.length} blocks for ${entries.length} entries.`);
  return problems;
}

/** The entry ids of an opportunities request (`- **<id>** …` lines under "The entries"), when the request is beside the answer. */
function requestEntries(request: string | null): string[] | null {
  if (!request) return null;
  const at = request.indexOf('**The entries:**');
  if (at < 0) return null;
  return [...request.slice(at).matchAll(/^- \*\*([^*]+)\*\*/gm)].map((m) => m[1]);
}

Object.assign(CHECKS, {
  'review-answer': {
    what: "a review answer keeps to its prompt's form",
    run(args: Args) {
      const kind = flag(args, 'kind');
      const { file, text } = answerText(args);
      if (kind === 'screenshot') {
        const p = parseReviewAnswer(text).problems;
        return p.length ? unmet(...p) : met('The answer keeps to its form.');
      }
      if (!REVIEW_FORMS[kind]) throw new Refusal('check review-answer --kind takes screenshot, frames, words or platform-text.', 2);
      const p = reviewAnswerProblems(kind, text, requestText(args, file));
      return p.length ? unmet(...p) : met('The answer keeps to its form.');
    },
  },
  'design-answer': {
    what: 'a design answer: DEFECT, SUGGESTION or one CLEAN line, each rule in Design rules.md',
    run(args: Args) {
      const { text } = answerText(args);
      const steps = flag(args, 'steps') ? new Set(flag(args, 'steps').split(',')) : null;
      const p = parseDesignAnswer(text, designRuleIds(), steps).problems;
      return p.length ? unmet(...p) : met('The answer keeps to its form.');
    },
  },
  'triage-answer': {
    what: 'a triage answer: the fields in order, allowed values, calls that match, and R1 to R7 give the same outcome',
    run(args: Args) {
      const { text } = answerText(args);
      const name = text.match(/^FINDING: (.+)$/m)?.[1]?.trim() ?? '';
      let facts: { kind: string; source: string; reproduced: string } | undefined;
      try {
        const f = getFinding(name);
        facts = { kind: prop(f, 'kind'), source: prop(f, 'source'), reproduced: prop(f, 'reproduced') };
      } catch {
        facts = undefined;
      }
      const p = parseTriageAnswer(text, facts, madeTonight()).problems;
      if (!facts) p.push(`FINDING "${name}" isn't a finding note.`);
      return p.length ? unmet(...p) : met('The answer keeps to its form and the rules give the same outcome.');
    },
  },
  'sorting-answer': {
    what: 'an opportunities answer: one nine-field block per entry, in order',
    run(args: Args) {
      const { file, text } = answerText(args);
      const request = requestText(args, file);
      const ids = request ? new Set([...request.matchAll(/\b(DR\d+|HR\d+|P\d+)\b/g)].map((m) => m[1])) : null;
      const p = sortingAnswerProblems(text, requestEntries(request), ids);
      return p.length ? unmet(...p) : met('The answer keeps to its form.');
    },
  },
  'cache-order': {
    what: 'a request prompt keeps what changes out of the cached part',
    run(args: Args) {
      const file = flag(args, 'prompt');
      if (!file || !fs.existsSync(file)) throw new Refusal(`No prompt ${file || '(give --prompt <file>)'}.`, 2);
      const p = cacheOrderProblems(readText(file), path.basename(file));
      return p.length ? unmet(...p) : met('Fixed instructions first; nothing that changes is in them.');
    },
  },
  'checkup-report': {
    what: "the hourly checkup's report has a section for each thing the tick found, each with its three lines",
    run() {
      const run = process.env.WST_RUN ?? '';
      const file = path.join(run, 'checkup.md');
      if (!run || !fs.existsSync(file)) return unmet(`${file} isn't written.`);
      const problems = reportProblems(readText(file), readTroubles(run));
      return problems.length ? unmet(...problems) : met('The report covers everything the tick found.');
    },
  },
  'summary-line': {
    what: "the 9 AM line matches the form and the held notices' counts",
    run(args: Args) {
      const r = checkSummaryLine(flag(args, 'text'));
      return r.ok ? met(...r.lines) : unmet(...r.lines);
    },
  },
  'finding-fixed': {
    what: "an item made from a finding: the finding's replay fails on the code it started from, and passes on HEAD",
    run(args: Args) {
      const c = context(args);
      const f = getFinding(linkTarget(c.item.props.finding));
      const scriptRel = prop(f, 'replay_script');
      if (!scriptRel) {
        return ['bug', 'security'].includes(prop(f, 'kind')) ? unmet(`${f.name} has no replay script.`) : met(`A ${prop(f, 'kind')} finding has no replay: its steps show it.`);
      }
      const scripts = [path.join(workVault(), scriptRel)];
      const base = prop(c.item, 'base_commit');
      const problems: string[] = [];
      const after = replaysGive('not reproduced', c.values.repo, scripts, { commit: 'HEAD', slot: c.folder })[0];
      if (!after.ok) problems.push(`${f.name} still reproduces on HEAD (log: ${after.log}).`);
      // HEAD is the same code as the base: its replay there is the one just run. A second build of the same code
      // would only wait in the queue (2 hours on 12/19, header avatar) or, flaky, pass a fix that changed nothing.
      const tree = (commit: string): string => git(c.folder, 'rev-parse', '--verify', '-q', `${commit}^{tree}`).stdout.trim();
      if (base && tree('HEAD') && tree('HEAD') === tree(base)) {
        return unmet(after.ok
          ? `HEAD is the same code as ${base.slice(0, 7)}, and ${f.name} doesn't reproduce there: it was already fixed before the item started (log: ${after.log}).`
          : `HEAD is the same code as ${base.slice(0, 7)}: nothing is fixed yet (log: ${after.log}).`);
      }
      const before = replaysGive('reproduced', c.values.repo, scripts, { commit: base, slot: c.folder })[0];
      if (!before.ok) problems.push(`${f.name} doesn't reproduce on ${base.slice(0, 7)}, so the replay doesn't test the fix (log: ${before.log}).`);
      return problems.length ? unmet(...problems) : met(`The replay reproduces it on ${base.slice(0, 7)} and not on HEAD.`);
    },
  },
  'fix-replays': {
    what: "each fixed break-it finding's replay passes on HEAD and fails on the code before the fixes",
    run(args: Args) {
      const c = context(args);
      const section = getSection(c.item.text, 'Break it') ?? [];
      const problems: string[] = [];
      let fixed = 0;
      const replays: { name: string; commit: string; script: string }[] = [];
      for (const e of entries(section, /^- /)) {
        const commit = e.nested.join('\n').match(/\*\*Fixed\*\* in `([0-9a-f]{7,40})`/)?.[1];
        const name = e.line.match(/\[\[([^\]|]+)/)?.[1];
        if (!commit || !name) continue;
        fixed++;
        const f = getFinding(name);
        const scriptRel = prop(f, 'replay_script');
        // Only a bug or security finding has a replay; a friction, dead-end or design one is shown by its steps.
        if (!scriptRel) {
          if (['bug', 'security'].includes(prop(f, 'kind'))) problems.push(`${name} has no replay script.`);
          continue;
        }
        if (git(c.folder, 'merge-base', '--is-ancestor', commit, 'HEAD').code !== 0) {
          problems.push(`${name}'s fix ${commit} isn't on the branch.`);
          continue;
        }
        replays.push({ name, commit, script: path.join(workVault(), scriptRel) });
      }
      if (replays.length) {
        // Two builds for all of them, not two each: HEAD, and the code before the first of the fixes.
        const count = (commit: string): number => Number(git(c.folder, 'rev-list', '--count', commit).stdout.trim());
        const first = replays.map((r) => r.commit).sort((a, b) => count(a) - count(b))[0];
        const scripts = replays.map((r) => r.script);
        const after = replaysGive('not reproduced', c.values.repo, scripts, { commit: 'HEAD', slot: c.folder });
        // No result there isn't the end of it: on code whose site doesn't compile, only the script about that can tell
        // (12/16, VAMP 4); the others are asked again just before their own fix.
        const before = replaysGive('reproduced', c.values.repo, scripts, { commit: `${first}^`, slot: c.folder, noResultOk: true });
        replays.forEach((r, i) => {
          if (!after[i].ok) problems.push(`${r.name} still reproduces on HEAD, with its fix ${r.commit} (log: ${after[i].log}).`);
          if (before[i].ok) return;
          // Something an earlier fix of the round brought in shows only just before its own fix.
          const own = r.commit === first ? before[i] : replaysGive('reproduced', c.values.repo, [r.script], { commit: `${r.commit}^`, slot: c.folder })[0];
          if (!own.ok) problems.push(`${r.name} doesn't reproduce before its fix ${r.commit}, so the replay doesn't test the fix (log: ${own.log}).`);
        });
      }
      if (!fixed) return met('No finding was fixed in the item; nothing to replay.');
      return problems.length ? unmet(...problems) : met(`${fixed} fixed finding(s): each replay fails before its fix and passes on it.`);
    },
  },
} satisfies Record<string, { what: string; run: Check }>);

export const DEFERRED_CHECKS: Record<string, string> = {};

export async function runCheck(name: string, args: Args): Promise<CheckResult> {
  const check = CHECKS[name];
  if (!check) {
    if (DEFERRED_CHECKS[name]) return unmet(`wst check ${name} is built in Phase ${DEFERRED_CHECKS[name]}.`);
    throw new Refusal(`No check called ${name}. The checks: ${Object.keys(CHECKS).join(', ')}.`, 2);
  }
  return check.run(args);
}

