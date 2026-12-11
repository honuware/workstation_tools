// The text that is the same for both studios (plan 6d.4, D19.5.3): the walkthrough runs as both,
// and every line of text identical on a page in both runs is listed per page. Most of it is
// rightly platform text ("Sign in", "Book"); the list is the input to the platform-text request
// (one batched Haiku request per walkthrough, which flags anything that sounds like one studio's
// own voice). This file only makes the list.
//
// A run's text is what the kit saved at each shot: captures/<step key>/text.txt (the page's
// innerText at the desktop size). Steps are matched by step key, the same name in both runs.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface IdenticalPage { stepKey: string; step?: string; lines: string[] }

/** A page's text as comparable lines: trimmed, spaces collapsed, no empties, nothing that is only digits and punctuation. */
export function textLines(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || !/[A-Za-z]/.test(line) || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/** Lines in both, in the first's order. */
export function identicalLines(a: string, b: string): string[] {
  const inB = new Set(textLines(b));
  return textLines(a).filter((l) => inB.has(l));
}

/** step key -> the page's text, from a run folder's captures/. */
export function readRunText(runFolder: string): Map<string, string> {
  const out = new Map<string, string>();
  const captures = join(runFolder, 'captures');
  if (!existsSync(captures)) return out;
  for (const name of readdirSync(captures)) {
    const file = join(captures, name, 'text.txt');
    if (statSync(join(captures, name)).isDirectory() && existsSync(file)) out.set(name, readFileSync(file, 'utf8'));
  }
  return out;
}

/** Each page's text identical in both runs, for the steps both ran. */
export function identicalText(runA: string, runB: string): IdenticalPage[] {
  const a = readRunText(runA);
  const b = readRunText(runB);
  const steps: Record<string, string> = {};
  for (const folder of [runA, runB]) {
    const file = join(folder, 'walkthrough.json');
    if (!existsSync(file)) continue;
    for (const s of JSON.parse(readFileSync(file, 'utf8')).steps ?? []) steps[s.id] = s.text;
  }
  const pages: IdenticalPage[] = [];
  for (const [stepKey, textA] of a) {
    const textB = b.get(stepKey);
    if (textB === undefined) continue;
    const lines = identicalLines(textA, textB);
    pages.push({ stepKey, step: steps[stepKey.split('-')[0]], lines });
  }
  return pages;
}

/** The list as the request reads it: a heading per page, a bullet per line. */
export function formatIdentical(pages: IdenticalPage[]): string {
  const out: string[] = [];
  for (const p of pages) {
    out.push(`## ${p.stepKey}${p.step ? `: ${p.step}` : ''}`);
    out.push(...(p.lines.length ? p.lines.map((l) => `- ${l}`) : ['(nothing the same)']));
    out.push('');
  }
  return out.join('\n');
}

export function writeIdentical(pages: IdenticalPage[], jsonFile: string): void {
  writeFileSync(jsonFile, JSON.stringify({ pages }, null, 2));
}
