// No studio text (plan 6d.4, D19.5.3), the page half: run as the second studio, any of the studio
// phrases anywhere on a page or in an email is a finding. The list is the house rules'
// (`checks\house-rules\studio-phrases.txt`, read here and never edited): one phrase a line,
// '#' starts a comment, case ignored, and a space in a phrase also matches nothing, '_' or '-'
// ("Knotty Yoga" finds knottyyoga, knotty_yoga, Knotty-Yoga).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding } from './findings.mts';

export const DEFAULT_PHRASES_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'checks', 'house-rules', 'studio-phrases.txt');

export function parsePhrases(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export function readPhrases(file: string = DEFAULT_PHRASES_FILE): string[] {
  return existsSync(file) ? parsePhrases(readFileSync(file, 'utf8')) : [];
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pattern for one phrase: its words, with nothing, whitespace, '_' or '-' between them. */
export function phrasePattern(phrase: string): RegExp {
  const words = phrase.trim().split(/\s+/).map(escapeRegex);
  return new RegExp(words.join('[\\s_-]*'), 'gi');
}

export interface PhraseHit { phrase: string; count: number; excerpt: string }

/** Every phrase found in the text, with how many times and the words around the first. */
export function findPhrases(text: string, phrases: string[]): PhraseHit[] {
  const hits: PhraseHit[] = [];
  for (const phrase of phrases) {
    const pattern = phrasePattern(phrase);
    const matches = [...text.matchAll(pattern)];
    if (!matches.length) continue;
    const at = matches[0].index ?? 0;
    const excerpt = text.slice(Math.max(0, at - 25), at + matches[0][0].length + 25).replace(/\s+/g, ' ').trim();
    hits.push({ phrase, count: matches.length, excerpt });
  }
  return hits;
}

/** The text of an email's HTML: tags, styles and scripts gone, the common entities decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

/** In the page: what a visitor reads and what a screen reader or a search result gets: the text, the title, the description, alt text, labels, placeholders and tooltips. */
export function pageTextSources(): string {
  const parts: string[] = [document.title, document.body.innerText];
  const description = document.querySelector('meta[name="description"], meta[property="og:description"], meta[property="og:title"]');
  if (description) parts.push(description.getAttribute('content') || '');
  for (const attribute of ['alt', 'aria-label', 'placeholder', 'title']) {
    for (const element of Array.from(document.querySelectorAll(`[${attribute}]`))) parts.push(element.getAttribute(attribute) || '');
  }
  return parts.join('\n');
}

export function phraseFindings(where: string, text: string, phrases: string[]): Finding[] {
  return findPhrases(text, phrases).map((h) => ({
    source: 'platform', kind: 'studio-phrase', severity: 'error',
    selector: where,
    detail: `${where} has "${h.phrase}" ${h.count} time${h.count === 1 ? '' : 's'}: "${h.excerpt}"; studio text belongs in a site setting, not the code`,
  }));
}

export async function runPhraseCheck(page: any, phrases: string[]): Promise<Finding[]> {
  const text: string = await page.evaluate(pageTextSources);
  return phraseFindings('the page', text, phrases);
}
