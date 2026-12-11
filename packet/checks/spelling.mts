// Spelling (plan 6b.4): cspell over the UI strings and email templates an item changed,
// with a word list per repo for studio and product names (workstation_tools\checks\words\<repo>.txt).
//
// cspell comes from the repo under test (ui/node_modules/cspell, a devDependency there). Only
// the words a visitor reads are checked, not class names or code: the strings are pulled out
// of the changed files first (extractStrings), written to a scratch file, and cspell lints that.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding } from './findings.mts';

export const WORDS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'checks', 'words');

export function wordsFile(repo: string, folder: string = WORDS_FOLDER): string {
  return join(folder, `${repo}.txt`);
}

/** A repo's word list: one word a line, `#` comments and blank lines ignored. */
export function readWordList(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/** Which of the changed files carry strings a visitor reads: Angular templates, and C++ files holding email templates. */
export function isStringFile(path: string): boolean {
  const p = path.replace(/\\/g, '/');
  if (/\.component\.html$/.test(p) || /^ui\/src\/.*\.html$/.test(p)) return true;
  return /\.(cpp|h)$/.test(p) && /(mail|email|notification)/i.test(p) && !/_test\.(cpp|h)$/.test(p);
}

const ATTRIBUTES = ['aria-label', 'placeholder', 'title', 'alt', 'label', 'matTooltip', 'mattooltip', 'hint'];

/** The words a visitor reads in one file: a template's text and its label attributes, or an email template's text. */
export function extractStrings(path: string, source: string): string[] {
  const out: string[] = [];
  const isHtml = /\.html$/.test(path);
  let text = source;
  if (!isHtml) {
    // Email templates are raw string literals: R"HTML( ... )HTML" and friends.
    const literals = [...source.matchAll(/R"([A-Za-z_]*)\(([\s\S]*?)\)\1"/g)].map((m) => m[2]);
    text = literals.join('\n');
  }
  text = text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
  for (const name of ATTRIBUTES) {
    for (const m of text.matchAll(new RegExp(`(?<![\\w\\[(-])${name}\\s*=\\s*"([^"]*)"`, 'gi'))) out.push(m[1]);
  }
  const body = text.replace(/<[^>]*>/g, '\n').replace(/\{\{[\s\S]*?\}\}/g, ' ').replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, ' ');
  for (const line of body.split(/\n/)) {
    const clean = line.replace(/&nbsp;/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean) out.push(clean);
  }
  return out.filter((s) => !/\{\{|\}\}|@if|@for|@else|@switch|@case/.test(s) && /[A-Za-z]{2}/.test(s));
}

/** The files an item changed on its branch: committed since `base`, plus what's uncommitted. */
export function changedFiles(repoFolder: string, base: string): string[] {
  const run = (args: string[]) => execFileSync('git', ['-C', repoFolder, ...args], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  const committed = run(['diff', '--name-only', '--diff-filter=AMR', `${base}...HEAD`]);
  const working = run(['diff', '--name-only', '--diff-filter=AMR', 'HEAD']);
  return [...new Set([...committed, ...working])];
}

export interface SpellingResult { files: number; words: { word: string; file: string }[]; findings: Finding[] }

function cspell(uiFolder: string, args: string[], cwd: string): Promise<string> {
  const bin = join(uiFolder, 'node_modules', 'cspell', 'bin.mjs');
  if (!existsSync(bin)) throw new Error(`No cspell in ${uiFolder}\\node_modules (npm install --save-dev cspell there).`);
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [bin, ...args], { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      // Run from the scratch folder with relative names: cspell skips absolute Windows paths into the temp folder.
      // cspell exits 1 when it found unknown words; that is a result, not a failure.
      if (error && (error as any).code !== 1) reject(new Error(`cspell failed: ${error.message}\n${stderr}`));
      else resolve(String(stdout));
    });
  });
}

/** Lints the strings in `files` (paths relative to `repoFolder`) and returns the unknown words. */
export async function checkSpelling(options: {
  repoFolder: string; uiFolder: string; repo: string; files: string[]; scratch: string; wordList?: string[]; read?: (file: string) => string;
}): Promise<SpellingResult> {
  const read = options.read ?? ((f: string) => readFileSync(join(options.repoFolder, f), 'utf8'));
  const candidates = options.files.filter(isStringFile);
  mkdirSync(options.scratch, { recursive: true });
  const config = join(options.scratch, 'cspell.json');
  const words = options.wordList ?? readWordList(wordsFile(options.repo));
  writeFileSync(config, JSON.stringify({ version: '0.2', language: 'en', words, ignoreRegExpList: ['/https?:\\/\\/\\S+/', '/[\\w.+-]+@[\\w-]+\\.[\\w.]+/'] }));
  const found: { word: string; file: string }[] = [];
  for (const file of candidates) {
    const strings = extractStrings(file, read(file));
    if (!strings.length) continue;
    const scratchFile = join(options.scratch, `strings-${found.length}-${file.replace(/[^\w]+/g, '_')}.txt`);
    writeFileSync(scratchFile, strings.join('\n'));
    const out = await cspell(options.uiFolder, ['lint', '--no-progress', '--no-summary', '--no-color', '--no-cache', '--words-only', '--unique', '--config', 'cspell.json', basename(scratchFile)], options.scratch);
    for (const word of out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) found.push({ word, file });
  }
  return {
    files: candidates.length,
    words: found,
    findings: found.map((w) => ({ source: 'spelling' as const, kind: 'unknown-word', severity: 'warning' as const, selector: w.file, detail: `"${w.word}" isn't in the dictionary or ${options.repo}'s word list` })),
  };
}
