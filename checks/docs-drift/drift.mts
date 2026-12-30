// Docs that drifted (plan D19.3.5, 6d.1): compares what the instruction files say with what the code does.
//   env     CLAUDE.md's environment-variable list with the variables the C++ reads
//   routes  ui/CLAUDE.md's route table with the routes app.routes.ts (and its child route files) declare
//   notes   the file and function names the memory notes mention with the code
// Run:
//   node --experimental-strip-types --no-warnings checks/docs-drift/drift.mts [env] [routes] [notes] [--root <repos folder>] [--config <file>]
// With no check named, all three run. Output: one line per finding, `file:line rule-id message`.
// Exit 1 if any finding, 0 if none, 2 on a usage error. Weekly, report only (the caller decides what a finding costs).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requirePack } from '../../core/src/packs.ts';

export type DriftFinding = { file: string; line: number; rule: string; message: string };

// ---------------------------------------------------------------------------------------------
// Repo files
// ---------------------------------------------------------------------------------------------

export function trackedFiles(repoRoot: string): string[] {
  return execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

const CODE_FILE = /\.(cpp|cc|h|hpp)$/;

// ---------------------------------------------------------------------------------------------
// Environment variables
// ---------------------------------------------------------------------------------------------

const ENV_NAME = /^[A-Z][A-Z0-9_]{2,}$/;

// The names a CLAUDE.md documents. Handles a table (`| Env Var | Legacy fallback | ...`, where a cell may
// read "`HONUWARE_DB_HOST` / `_PORT` / `_USER`" and the legacy cell "`KNOTTYYOGA_DB_*` (same suffixes)")
// and a bullet list ("- `PORT` - ..."), within the section whose heading mentions "Environment".
export function documentedEnvVars(markdown: string): { name: string; line: number }[] {
  const lines = markdown.split(/\r?\n/);
  const result: { name: string; line: number }[] = [];
  let inSection = false;
  let headerSeen = false;
  lines.forEach((text, index) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(text);
    if (heading) {
      inSection = /environment/i.test(heading[2]);
      headerSeen = false;
      return;
    }
    if (!inSection) return;
    let cells: string[] | undefined;
    if (text.startsWith('|')) {
      if (/^\|[\s:|-]+\|?$/.test(text)) return;
      if (!headerSeen) { headerSeen = true; return; }
      cells = text.split('|').slice(1, -1);
    } else if (/^\s*[-*]\s+`/.test(text)) {
      cells = [text.replace(/^\s*[-*]\s+/, '').split(/\s[—-]\s|—/)[0]];
    }
    if (!cells) return;
    const primary = [...cells[0].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    const suffixes = primary.filter((token) => token.startsWith('_'));
    const full = primary.filter((token) => ENV_NAME.test(token));
    const names = [...full];
    if (full.length > 0) {
      const prefix = full[0].slice(0, full[0].lastIndexOf('_'));
      for (const suffix of suffixes) names.push(prefix + suffix);
    }
    const legacy = cells.length > 1 ? [...cells[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]) : [];
    for (const token of legacy) {
      if (ENV_NAME.test(token)) names.push(token);
      else if (/^[A-Z][A-Z0-9_]*_\*$/.test(token) && full.length > 0) {
        const legacyPrefix = token.slice(0, -1);
        const allSuffixes = [full[0].slice(full[0].lastIndexOf('_')), ...suffixes];
        for (const suffix of allSuffixes) names.push(legacyPrefix.replace(/_$/, '') + suffix);
      }
    }
    for (const name of names) result.push({ name, line: index + 1 });
  });
  return result;
}

// Variable names the production C++ reads: string literals handed to getenv / GetEnv / GetEnvWithFallback
// (either argument), plus any HONUWARE_*/KNOTTYYOGA_* style literal assigned to a constant that is later passed.
export function envVarsReadByCode(files: { path: string; text: string }[]): Map<string, string> {
  const found = new Map<string, string>();
  const call = /\b(?:std::)?(?:getenv|GetEnvWithFallback|GetEnv|ReadEnv\w*)\s*\(([^;]*?)\)\s*[;,)?:&|]/g;
  for (const file of files) {
    if (/_test(_util)?\.(cpp|cc|h)$/.test(file.path) || /(^|\/)(test|testing)\//.test(file.path)) continue;
    let match: RegExpExecArray | null;
    call.lastIndex = 0;
    while ((match = call.exec(file.text)) !== null) {
      for (const literal of match[1].matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)) {
        if (!found.has(literal[1])) found.set(literal[1], file.path);
      }
    }
    // A name kept in a constant first: constexpr const char* kXEnv = "HONUWARE_FOO";
    for (const constant of file.text.matchAll(/\bk\w*(?:Env|Environment)\w*\s*=\s*"([A-Z][A-Z0-9_]{2,})"/g)) {
      if (!found.has(constant[1])) found.set(constant[1], file.path);
    }
  }
  return found;
}

// Set by the operating system or a third-party library, not by this project: never documented here.
const SYSTEM_ENV_VARS = new Set(['HOME', 'USERPROFILE', 'CURL_CA_BUNDLE', 'PATH', 'TZ', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA']);

export function compareEnvVars(
  docPath: string,
  documented: { name: string; line: number }[],
  read: Map<string, string>,
  existsElsewhere: (name: string) => boolean,
): DriftFinding[] {
  const findings: DriftFinding[] = [];
  const documentedNames = new Set(documented.map((entry) => entry.name));
  for (const entry of documented) {
    if (!read.has(entry.name) && !existsElsewhere(entry.name)) {
      findings.push({ file: docPath, line: entry.line, rule: 'env-var-documented-not-read', message: `${entry.name} is documented but no code reads it` });
    }
  }
  for (const [name, where] of [...read.entries()].sort()) {
    if (SYSTEM_ENV_VARS.has(name)) continue;
    // A legacy KNOTTYYOGA_X fallback is covered by its HONUWARE_X row (the Legacy fallback column).
    if (name.startsWith('KNOTTYYOGA_') && documentedNames.has('HONUWARE_' + name.slice('KNOTTYYOGA_'.length))) continue;
    if (!documentedNames.has(name)) {
      findings.push({ file: docPath, line: 1, rule: 'env-var-read-not-documented', message: `${name} is read by ${where} but not documented here` });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

function stripComments(source: string): string {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    if (character === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index++;
    } else if (character === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      index = close === -1 ? source.length : close + 2;
    } else if (character === "'" || character === '"' || character === '`') {
      let end = index + 1;
      while (end < source.length && source[end] !== character) end += source[end] === '\\' ? 2 : 1;
      out += source.slice(index, end + 1);
      index = end + 1;
    } else {
      out += character;
      index++;
    }
  }
  return out;
}

const OPENERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

// The text between the bracket at `openIndex` and its partner.
function balancedBody(source: string, openIndex: number): { body: string; end: number } {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const character = source[index];
    if (character === "'" || character === '"' || character === '`') {
      index++;
      while (index < source.length && source[index] !== character) index += source[index] === '\\' ? 2 : 1;
    } else if (OPENERS[character]) {
      depth++;
    } else if (character === ')' || character === ']' || character === '}') {
      depth--;
      if (depth === 0) return { body: source.slice(openIndex + 1, index), end: index };
    }
    index++;
  }
  return { body: source.slice(openIndex + 1), end: source.length };
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === "'" || character === '"' || character === '`') {
      index++;
      while (index < text.length && text[index] !== character) index += text[index] === '\\' ? 2 : 1;
    } else if (OPENERS[character]) depth++;
    else if (character === ')' || character === ']' || character === '}') depth--;
    else if (character === ',' && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  if (text.slice(start).trim() !== '') parts.push(text.slice(start));
  return parts;
}

type RouteNode = { path?: string; leaf: boolean; children?: string; childrenIdentifier?: string; loadChildren?: { spec: string; exportName?: string } };

function parseRouteObject(objectText: string): RouteNode {
  const node: RouteNode = { leaf: false };
  for (const part of splitTopLevel(objectText)) {
    const property = /^\s*(\w+)\s*:\s*([\s\S]*)$/.exec(part);
    if (!property) continue;
    const [, key, value] = property;
    if (key === 'path') node.path = /^\s*['"`]([^'"`]*)['"`]/.exec(value)?.[1];
    else if (key === 'component' || key === 'loadComponent') node.leaf = true;
    else if (key === 'children') {
      const trimmed = value.trim();
      if (trimmed.startsWith('[')) node.children = balancedBody(trimmed, 0).body;
      else node.childrenIdentifier = /^(\w+)/.exec(trimmed)?.[1];
    } else if (key === 'loadChildren') {
      const spec = /import\(\s*['"]([^'"]+)['"]\s*\)/.exec(value)?.[1];
      if (spec) node.loadChildren = { spec, exportName: /\.then\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.(\w+)/.exec(value)?.[1] };
    }
  }
  return node;
}

export type RouteResolver = {
  // Source text of a module given the import specifier as written in `fromFile`, with the file it resolved to.
  resolveImport: (spec: string, fromFile: string) => { file: string; text: string } | undefined;
  readFile: (file: string) => string | undefined;
};

function routeArrayBody(source: string, exportName: string | undefined): string | undefined {
  const text = stripComments(source);
  const find = (name: string): string | undefined => {
    const declaration = new RegExp(`\\b${name}\\b\\s*(?::\\s*[\\w<>\\[\\]]+\\s*)?=\\s*\\[`).exec(text);
    return declaration ? balancedBody(text, declaration.index + declaration[0].length - 1).body : undefined;
  };
  if (exportName) return find(exportName);
  const defaultIdentifier = /export\s+default\s+(\w+)\s*;/.exec(text)?.[1];
  if (defaultIdentifier) return find(defaultIdentifier);
  const inline = /export\s+default\s*\[/.exec(text);
  return inline ? balancedBody(text, inline.index + inline[0].length - 1).body : undefined;
}

// Every leaf route path (a route with a component) reachable from `entryFile`, and the specifiers it could not follow.
export function collectRoutes(entryFile: string, entryText: string, resolver: RouteResolver): { paths: Set<string>; unresolved: string[] } {
  const paths = new Set<string>();
  const unresolved: string[] = [];
  const visited = new Set<string>();
  const walk = (arrayBody: string, prefix: string, file: string, fileText: string): void => {
    for (const element of splitTopLevel(arrayBody)) {
      const trimmed = element.trim();
      if (trimmed.startsWith('...')) {
        const identifier = /^\.\.\.(\w+)/.exec(trimmed)?.[1];
        const body = identifier ? routeArrayBody(fileText, identifier) : undefined;
        if (body) walk(body, prefix, file, fileText);
        else unresolved.push(`${file}: ${trimmed.slice(0, 40)}`);
        continue;
      }
      if (!trimmed.startsWith('{')) continue;
      const node = parseRouteObject(balancedBody(trimmed, 0).body);
      if (node.path === undefined || node.path === '**') continue;
      const full = [prefix, node.path].filter((segment) => segment !== '').join('/');
      if (node.leaf) paths.add('/' + full);
      if (node.children !== undefined) walk(node.children, full, file, fileText);
      if (node.childrenIdentifier) {
        const body = routeArrayBody(fileText, node.childrenIdentifier);
        if (body) walk(body, full, file, fileText);
        else unresolved.push(`${file}: children ${node.childrenIdentifier}`);
      }
      if (node.loadChildren) {
        const target = resolver.resolveImport(node.loadChildren.spec, file);
        const key = target ? `${target.file}#${node.loadChildren.exportName ?? ''}#${full}` : '';
        if (!target) unresolved.push(`${file}: ${node.loadChildren.spec}`);
        else if (!visited.has(key)) {
          visited.add(key);
          const body = routeArrayBody(target.text, node.loadChildren.exportName);
          if (body) walk(body, full, target.file, target.text);
          else unresolved.push(`${target.file}: no routes array`);
        }
      }
    }
  };
  const body = routeArrayBody(entryText, undefined);
  if (body) walk(body, '', entryFile, entryText);
  return { paths, unresolved };
}

// The route table in a CLAUDE.md: rows whose first cell lists routes in backticks.
export function documentedRoutes(markdown: string): { route: string; module: string; line: number }[] {
  const rows: { route: string; module: string; line: number }[] = [];
  let inTable = false;
  markdown.split(/\r?\n/).forEach((text, index) => {
    if (!text.startsWith('|')) { inTable = false; return; }
    const cells = text.split('|').slice(1, -1).map((cell) => cell.trim());
    if (/^route$/i.test(cells[0] ?? '')) { inTable = true; return; }
    if (!inTable || /^[\s:-]+$/.test(cells[0] ?? '')) return;
    for (const token of cells[0].matchAll(/`(\/[^`]*)`/g)) rows.push({ route: token[1], module: (cells[1] ?? '').replace(/`/g, ''), line: index + 1 });
  });
  return rows;
}

export function compareRoutes(docPath: string, documented: { route: string; module: string; line: number }[], code: Set<string>, moduleExists: (module: string) => boolean): DriftFinding[] {
  const findings: DriftFinding[] = [];
  const all = [...code];
  for (const entry of documented) {
    const route = entry.route.replace(/\/$/, '') || '/';
    const present = code.has(route) || all.some((path) => path.startsWith(route === '/' ? '/' : route + '/'));
    if (!present) {
      findings.push({ file: docPath, line: entry.line, rule: 'route-documented-missing', message: `route ${entry.route} is in the table but app.routes.ts declares no such route` });
    }
    if (entry.module && /^pages\//.test(entry.module) && !moduleExists(entry.module)) {
      findings.push({ file: docPath, line: entry.line, rule: 'route-module-missing', message: `module ${entry.module} (for ${entry.route}) does not exist under src/app` });
    }
  }
  return findings;
}

function undocumentedTopLevel(documented: { route: string }[], code: Set<string>): string[] {
  const documentedTop = new Set(documented.map((entry) => entry.route.split('/')[1] ?? ''));
  const top = new Map<string, number>();
  for (const path of code) {
    const first = path.split('/')[1] ?? '';
    if (!documentedTop.has(first)) top.set(first, (top.get(first) ?? 0) + 1);
  }
  return [...top.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => `/${name} (${count} routes)`);
}

// ---------------------------------------------------------------------------------------------
// Names in the notes
// ---------------------------------------------------------------------------------------------

const NOTE_FILE_EXTENSIONS = 'cpp|cc|h|hpp|ts|scss|html|cmd|sh|mjs|cjs|mts|json|sql|yml|yaml|txt';

// Backticked tokens that look like a repository file, or a qualified / called function name.
export function namesInNote(markdown: string): { kind: 'file' | 'symbol'; name: string; line: number }[] {
  const result: { kind: 'file' | 'symbol'; name: string; line: number }[] = [];
  markdown.split(/\r?\n/).forEach((text, index) => {
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1].trim();
      if (/[*<>{}$\s=|]|^[A-Za-z]:\\|^~|^https?:|^\.\.?\/|\\/.test(token)) continue;
      const file = new RegExp(`^([\\w./-]+\\.(?:${NOTE_FILE_EXTENSIONS}))(?::\\d+)?$`).exec(token);
      if (file) {
        result.push({ kind: 'file', name: file[1], line: index + 1 });
        continue;
      }
      const symbol = /^((?:[A-Za-z_]\w*::)+[A-Za-z_]\w*|[A-Za-z_]\w*)(?:\(.*\))?$/.exec(token);
      if (symbol && (token.includes('::') || /\)$/.test(token))) {
        const last = symbol[1].split('::').pop() as string;
        if (last.length > 3 && /[A-Z]/.test(last) && !/^(?:std|crow|Json|boost)::/.test(token)) result.push({ kind: 'symbol', name: last, line: index + 1 });
      }
    }
  });
  return result;
}

export function compareNames(
  notePath: string,
  names: { kind: 'file' | 'symbol'; name: string; line: number }[],
  fileExists: (name: string) => boolean,
  symbolExists: (name: string) => boolean,
): DriftFinding[] {
  const findings: DriftFinding[] = [];
  const reported = new Set<string>();
  for (const entry of names) {
    const key = `${entry.kind} ${entry.name}`;
    if (reported.has(key)) continue;
    if (entry.kind === 'file' ? !fileExists(entry.name) : !symbolExists(entry.name)) {
      reported.add(key);
      findings.push({
        file: notePath,
        line: entry.line,
        rule: entry.kind === 'file' ? 'note-file-missing' : 'note-symbol-missing',
        message: `${entry.name} is named in the note but ${entry.kind === 'file' ? 'no tracked file has that name' : 'no source file mentions it'}`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

type Config = {
  envDocs: { doc: string; code: string[] }[];
  routeDocs: { doc: string; uiDir: string; routes: string }[];
  notesDir: string;
  noteRepos: string[];
  // Names the notes mention that are not tracked files on purpose: third-party headers, generated or
  // git-ignored files, one-off scratch scripts. Regular expressions, matched against the name as written.
  noteIgnoreNames?: string[];
};

function readJsonWithComments(text: string): { compilerOptions?: { paths?: Record<string, string[]>; baseUrl?: string } } {
  return JSON.parse(stripComments(text).replace(/,\s*([}\]])/g, '$1'));
}

function envChecks(root: string, config: Config): DriftFinding[] {
  const findings: DriftFinding[] = [];
  for (const entry of config.envDocs) {
    const docFile = join(root, entry.doc);
    if (!existsSync(docFile)) continue;
    const documented = documentedEnvVars(readFileSync(docFile, 'utf8'));
    const files: { path: string; text: string }[] = [];
    const everything: { path: string; text: string }[] = [];
    for (const repo of entry.code) {
      for (const path of trackedFiles(join(root, repo))) {
        if (/\.md$/.test(path)) continue;
        const full = join(root, repo, path);
        if (!/\.(cpp|cc|h|hpp|sh|cmd|ps1|ts|mjs|cjs|yml|yaml|txt|json|py)$/.test(path)) continue;
        let text: string;
        try { text = readFileSync(full, 'utf8'); } catch { continue; }
        everything.push({ path: `${repo}/${path}`, text });
        if (CODE_FILE.test(path)) files.push({ path: `${repo}/${path}`, text });
      }
    }
    const read = envVarsReadByCode(files);
    findings.push(...compareEnvVars(entry.doc, documented, read, (name) => everything.some((file) => file.text.includes(name))));
  }
  return findings;
}

function routeChecks(root: string, config: Config): DriftFinding[] {
  const findings: DriftFinding[] = [];
  for (const entry of config.routeDocs) {
    const docFile = join(root, entry.doc);
    const uiDir = join(root, entry.uiDir);
    if (!existsSync(docFile)) continue;
    const tsconfig = readJsonWithComments(readFileSync(join(uiDir, 'tsconfig.json'), 'utf8'));
    const aliases = Object.entries(tsconfig.compilerOptions?.paths ?? {});
    const baseUrl = join(uiDir, tsconfig.compilerOptions?.baseUrl ?? '.');
    const resolver: RouteResolver = {
      readFile: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined),
      resolveImport: (spec, fromFile) => {
        const candidates: string[] = [];
        if (spec.startsWith('.')) candidates.push(resolve(dirname(fromFile), spec));
        for (const [alias, targets] of aliases) {
          const star = alias.endsWith('/*');
          const prefix = star ? alias.slice(0, -1) : alias;
          if (star ? spec.startsWith(prefix) : spec === alias) {
            for (const target of targets) candidates.push(resolve(baseUrl, star ? target.slice(0, -1) + spec.slice(prefix.length) : target));
          }
        }
        for (const candidate of candidates) {
          for (const file of [candidate + '.ts', join(candidate, 'index.ts'), candidate]) {
            if (/\.ts$/.test(file) && existsSync(file)) return { file, text: readFileSync(file, 'utf8') };
          }
        }
        return undefined;
      },
    };
    const entryFile = join(uiDir, entry.routes);
    const code = collectRoutes(entryFile, readFileSync(entryFile, 'utf8'), resolver);
    const documented = documentedRoutes(readFileSync(docFile, 'utf8'));
    findings.push(...compareRoutes(entry.doc, documented, code.paths, (module) => existsSync(join(uiDir, 'src', 'app', module))));
    const missing = undocumentedTopLevel(documented, code.paths);
    if (missing.length > 0) {
      findings.push({ file: entry.doc, line: documented[0]?.line ?? 1, rule: 'route-code-not-documented', message: `routes in the code with no row in the table: ${missing.join(', ')}` });
    }
  }
  return findings;
}

function noteChecks(root: string, config: Config): DriftFinding[] {
  const findings: DriftFinding[] = [];
  if (!existsSync(config.notesDir)) return findings;
  const files = new Set<string>();
  const baseNames = new Set<string>();
  const sourceText: string[] = [];
  for (const repo of config.noteRepos) {
    for (const path of trackedFiles(join(root, repo))) {
      files.add(path);
      files.add(repo + '/' + path);
      baseNames.add(basename(path));
      if (/\.(cpp|cc|h|hpp|ts|mts|html|scss|cmd|sh|json)$/.test(path)) {
        try { sourceText.push(readFileSync(join(root, repo, path), 'utf8')); } catch { /* unreadable */ }
      }
    }
  }
  const allSource = sourceText.join('\n');
  const ignored = (config.noteIgnoreNames ?? []).map((pattern) => new RegExp(pattern));
  const fileExists = (name: string): boolean => ignored.some((pattern) => pattern.test(name)) || (name.includes('/') ? [...files].some((path) => path === name || path.endsWith('/' + name)) : baseNames.has(name));
  const symbolExists = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(allSource);
  for (const note of readdirSync(config.notesDir).filter((name) => name.endsWith('.md') && name !== 'MEMORY.md').sort()) {
    const text = readFileSync(join(config.notesDir, note), 'utf8');
    findings.push(...compareNames(`memory/${note}`, namesInNote(text), fileExists, symbolExists));
  }
  return findings;
}

function main(): number {
  const here = dirname(fileURLToPath(import.meta.url));
  const argv = process.argv.slice(2);
  let root = resolve(here, '..', '..', '..');
  let configFile = join(here, 'drift.config.json');
  const wanted = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--root') root = resolve(argv[++index]);
    else if (argument === '--config') configFile = resolve(argv[++index]);
    else if (['env', 'routes', 'notes'].includes(argument)) wanted.add(argument);
    else throw new Error(`unknown argument ${argument}`);
  }
  if (wanted.size === 0) for (const name of ['env', 'routes', 'notes']) wanted.add(name);
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Config;
  const findings: DriftFinding[] = [];
  if (wanted.has('env')) findings.push(...envChecks(root, config));
  if (wanted.has('routes')) findings.push(...routeChecks(root, config));
  if (wanted.has('notes')) findings.push(...noteChecks(root, config));
  for (const finding of findings) process.stdout.write(`${finding.file}:${finding.line} ${finding.rule} ${finding.message}\n`);
  return findings.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    requirePack('studio-checks', 'checks\\docs-drift');
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`docs-drift: ${(error as Error).message}\n`);
    process.exitCode = 2;
  }
}
