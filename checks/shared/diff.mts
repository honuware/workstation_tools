// Git diff helpers shared by the checks. Erasable TypeScript, runs with
// `node --experimental-strip-types`.

import { execFileSync } from 'node:child_process';

export function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// Parse `git diff -U0` text into added or changed line numbers (new-file numbering) per file.
export function parseChangedLines(diff: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  let current: Set<number> | undefined;
  for (const line of diff.split('\n')) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line);
    if (file) {
      current = new Set<number>();
      result.set(file[1], current);
      continue;
    }
    if (line.startsWith('+++ ')) {
      current = undefined; // +++ /dev/null: a deleted file
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let offset = 0; offset < count; offset++) current.add(start + offset);
    }
  }
  return result;
}

// Lines added or changed from `base` to `head`, merge-base style (`git diff base...head`).
export function changedLines(repo: string, base: string, head: string): Map<string, Set<number>> {
  return parseChangedLines(git(repo, ['diff', '-U0', '--no-color', '--diff-filter=ACMR', `${base}...${head}`]));
}
