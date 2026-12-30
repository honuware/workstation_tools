// The first owner's details stay out of the code. This searches every program and settings file for them: the folders
// of anybody's machine, and the repos, library, images, volumes and database of the first owner's own configuration
// (their names are read from owners/first-owner, so a repo added there is searched for too). What may name them: that
// configuration, the add-on packs, and tests. Comments may, as they tell what happened and when.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listPacks, packOf } from './packs.ts';
import { firstOwnersNames } from './testing/first-owner.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

/** Code, and the settings a program reads. The words of prompts and guides aren't: they're each owner's to read. */
const CODE = /\.(ts|mts|mjs|js|cjs|py|ps1|cmd|bat|sh|json|Dockerfile)$|(^|\/)wst$/;
const NOT_SEARCHED: [RegExp, string][] = [
  [/^owners\//, "an owner's own configuration"],
  [/(^|\/)tests?\/|\.test\.|^core\/src\/(testing|eval)\//, 'tests, and what they are made with'],
  [/^workflow\/settings\//, 'made from owner.config in a phase of its own (1b)'],
  [/package-lock\.json$/, 'the packages, by npm'],
  [/^stream\.json$/, "a slot's own, never committed"],
];

/** What is written with one of the names and isn't the owner's detail. */
const ALLOWED: [RegExp, string][] = [
  [/\b(requirePack|packOn)\('honuware'/g, "a pack's name"],
  [/\bhonuware([_-]branch|CoDev|_folder)\b/g, 'the fields every note, slot and earlier version of the kernel has for "the library branch it builds on", whichever library (libraries.ts)'],
  [/'knottyyoga-deploy'/g, 'the production profile the kernel refuses, made a setting with the guard in a phase of its own (1b)'],
];

/** A line without its comment. A `//` in an address stays. */
function withoutComments(file: string, text: string): string[] {
  let inBlock = false;
  const hash = /\.(sh|py|ps1|Dockerfile)$|(^|\/)wst$/.test(file);
  return text.split(/\r?\n/).map((line) => {
    if (hash) return line.replace(/(^|\s)#.*$/, '');
    if (/\.(cmd|bat)$/.test(file)) return /^\s*(rem\b|::)/i.test(line) ? '' : line;
    if (/\.json$/.test(file)) return line;
    let out = line;
    if (inBlock) {
      if (!out.includes('*/')) return '';
      out = out.slice(out.indexOf('*/') + 2);
      inBlock = false;
    }
    out = out.replace(/\/\*.*?\*\//g, '');
    if (/^\s*\/\*/.test(out)) { inBlock = true; return ''; }
    return out.replace(/(^|\s)\/\/.*$/, '');
  });
}

/** Every place a file names one of them, as `file:line name`. */
export function leaksIn(file: string, text: string, names: string[]): string[] {
  // A whole word, in any case: `HONUWARE pinned`, `knottyyoga_build`, `knottyyoga-linux-build`.
  const named = new RegExp(`(?<![A-Za-z0-9])(${names.map((n) => n.replace(/^\/+/, '').replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')).join('|')})(?![A-Za-z0-9])`, 'gi');
  const folder = /[A-Za-z]:[\\/]+Users[\\/]+\w+|\/home\/(?!ubuntu\b)\w+\/|SessionManagerPlugin\\+bin/g;
  return withoutComments(file, text).flatMap((line, i) => {
    let left = line;
    for (const [allowed] of ALLOWED) left = left.replace(allowed, '');
    return [...left.matchAll(named), ...left.matchAll(folder)].map((m) => `${file}:${i + 1} ${m[0]}`);
  });
}

function searched(): string[] {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  expect(r.status, r.stderr).toBe(0);
  const packs = listPacks();
  return [...new Set(r.stdout.split('\n').filter(Boolean))].filter((f) => CODE.test(f) && !NOT_SEARCHED.some(([re]) => re.test(f)) && !packOf(f, packs) && fs.existsSync(path.join(ROOT, f)));
}

describe("the first owner's details", () => {
  it('are nowhere in the code outside the packs, the tests and their own configuration', () => {
    const files = searched();
    for (const f of ['core/src/paths.ts', 'core/src/signoff.ts', 'core/src/hosts.ts', 'core/src/cloud.ts', 'core/src/state.ts', 'core/src/gatedefs.ts', 'core/src/tasks.ts', 'nightly/windows.mts', 'packet/checks/capture.mts', 'queue/linux/angular_gate.sh']) expect(files).toContain(f);
    const names = firstOwnersNames();
    for (const n of ['knottyyoga', 'server_components', 'knotty-net', 'FETCHCONTENT_SOURCE_DIR_HONUWARE', 'HONUWARE_DB_HOST', 'knottyyoga-linux-build-pinned']) expect(names).toContain(n);
    expect(files.flatMap((f) => leaksIn(f, fs.readFileSync(path.join(ROOT, f), 'utf8'), names))).toEqual([]);
  });

  it('are nowhere in what another owner starts from: the vault template and the example settings', () => {
    const files = spawnSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '--', 'vault/template', 'owners/example'], { encoding: 'utf8', windowsHide: true }).stdout.split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f)));
    expect(files).toEqual(expect.arrayContaining(['owners/example/owner.config', 'vault/template/Projects/Corner shop.md', 'vault/template/Repos/corner_shop.md']));
    // Their folders are the made-up owner's.
    expect(files.flatMap((f) => leaksIn(f, fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/C:\\+Users\\+robin/g, ''), [...firstOwnersNames(), 'Knotty Yoga']))).toEqual([]);
  });

  it('are found when one comes back, whatever the case or the slashes, and not in a comment', () => {
    const names = firstOwnersNames();
    const found = (line: string, file = 'x.ts'): number => leaksIn(file, line, names).length;
    for (const line of ["const VAULT = 'C:\\\\Users\\\\someone\\\\Documents';", "join('c:/Users/someone', 'wt')", "if (repo === 'server_components') wait();", "/^HONUWARE (pinned|local)/", "args.push('--network', 'knotty-net');",
      '`-DFETCHCONTENT_SOURCE_DIR_HONUWARE=${folder}`', "image: 'knottyyoga_build:latest'", "const v = 'communityfinder-linux-build';"]) expect(found(line), line).toBeGreaterThan(0);
    for (const line of ['// 12/24: knottyyoga waited', '  /** As server_components does. */', "prop(item, 'honuware_branch')", 'stream.honuwareCoDev', "const a = 1; // honuware's"]) expect(found(line), line).toBe(0);
    expect(found('docker network create knotty-net', 'x.sh')).toBe(1);
    expect(found('# knotty-net', 'x.sh')).toBe(0);
    expect(leaksIn('x.ts', '/* server_components\n   knottyyoga */\nconst a = "knottyyoga";', names)).toEqual(['x.ts:3 knottyyoga']);
  });
});
