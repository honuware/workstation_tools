// Runs the rules over files. No command line in here, so the tests can call it directly.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileContext, Finding, Rule } from './lib.mts';
import { blankCpp, globToRegExp, isCppSource } from './lib.mts';

export type AllowEntry = { rule: string; paths: string[]; reason: string };

export type Allowlist = { entries: AllowEntry[] };

const SKIPPED_FOLDERS = /(^|\/)(node_modules|out|build|dist|_deps|third_party|\.angular|\.git)\//;

export function isScannable(path: string): boolean {
  return !SKIPPED_FOLDERS.test(path);
}

export function checkText(
  rules: Rule[],
  path: string,
  rawText: string,
  readRepoFile: (relativePath: string) => string | undefined = () => undefined,
): Finding[] {
  const raw = rawText.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const cpp = isCppSource(path);
  const context: FileContext = {
    path,
    raw,
    noComments: cpp ? blankCpp(raw, true, false) : '',
    code: cpp ? blankCpp(raw, true, true) : '',
    readRepoFile,
  };
  const findings: Finding[] = [];
  for (const rule of rules) {
    if (!rule.applies(path)) continue;
    for (const hit of rule.run(context)) {
      findings.push({ file: path, line: hit.line, rule: rule.id, message: hit.message ?? rule.message, source: rule.source });
    }
  }
  return dedupe(findings);
}

export function isAllowed(finding: Finding, allowlist: Allowlist): boolean {
  return allowlist.entries.some(
    (entry) => entry.rule === finding.rule && entry.paths.some((glob) => globToRegExp(glob).test(finding.file)),
  );
}

export function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.file}:${finding.line}:${finding.rule}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function checkFiles(repoRoot: string, paths: string[], rules: Rule[], allowlist: Allowlist): Finding[] {
  const readRepoFile = (relativePath: string): string | undefined => {
    try {
      return readFileSync(join(repoRoot, relativePath), 'utf8');
    } catch {
      return undefined;
    }
  };
  const findings: Finding[] = [];
  for (const path of paths) {
    if (!isScannable(path)) continue;
    const text = readRepoFile(path);
    if (text === undefined || text.includes('\u0000')) continue;
    findings.push(...checkText(rules, path, text, readRepoFile));
  }
  return dedupe(findings).filter((finding) => !isAllowed(finding, allowlist));
}

export function formatFinding(finding: Finding, prefix = ''): string {
  return `${prefix}${finding.file}:${finding.line} ${finding.rule} ${finding.message} (${finding.source})`;
}
