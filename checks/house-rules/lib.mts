// Shared types and helpers for the house-rule checker (plan D19.3.1, 6d.1, 6e.1).
// Erasable TypeScript only: runs with `node --experimental-strip-types`, no build step.

export type Hit = { line: number; message?: string };

export type Finding = {
  file: string;
  line: number;
  rule: string;
  message: string;
  source: string;
};

// What a rule sees of one file. `path` is repo-relative with forward slashes.
export type FileContext = {
  path: string;
  raw: string;
  // C++ only (empty otherwise): comments blanked, string contents kept.
  noComments: string;
  // C++ only: comments AND string/char contents blanked (same length, same newlines).
  code: string;
  // Repo-relative lookups, for rules that look at a neighbour (CMakeLists.txt).
  readRepoFile: (relativePath: string) => string | undefined;
};

export type Rule = {
  id: string;
  // The CLAUDE.md line, plan section or memory note this rule comes from. Never empty.
  source: string;
  message: string;
  applies: (path: string) => boolean;
  run: (context: FileContext) => Hit[];
};

export const isCppSource = (path: string): boolean => /\.(cpp|cc|h|hpp)$/.test(path);

// Test code: *_test.cpp, the test utilities beside them, and test/ or testing/ folders.
export const isCppTestCode = (path: string): boolean =>
  /_test(_util|_helper|_support)?\.(cpp|cc|h|hpp)$/.test(path) || /(^|\/)(test|testing)\//.test(path);

export const isCppProductionCode = (path: string): boolean => isCppSource(path) && !isCppTestCode(path);

export function lineOfOffset(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text.charCodeAt(index) === 10) line++;
  }
  return line;
}

// Replace comment text and/or string and char literal contents with spaces. Newlines and
// every column stay where they were, so a match in the blanked text is a match on the same
// line and column of the original. Handles raw strings, line continuations in // comments
// and digit separators (1'000).
export function blankCpp(text: string, blankComments: boolean, blankStrings: boolean): string {
  const output = text.split('');
  const length = text.length;
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index++) {
      const character = output[index];
      if (character !== '\n' && character !== '\r') output[index] = ' ';
    }
  };
  let index = 0;
  while (index < length) {
    const character = text[index];
    const next = text[index + 1];
    if (character === '/' && next === '/') {
      let end = index + 2;
      while (end < length) {
        if (text[end] === '\n') {
          const before = text[end - 1] === '\r' ? text[end - 2] : text[end - 1];
          if (before !== '\\') break;
        }
        end++;
      }
      if (blankComments) blank(index, end);
      index = end;
    } else if (character === '/' && next === '*') {
      const close = text.indexOf('*/', index + 2);
      const end = close === -1 ? length : close + 2;
      if (blankComments) blank(index, end);
      index = end;
    } else if (character === '"') {
      const lead = text.slice(Math.max(0, index - 4), index);
      if (/(?:^|[^A-Za-z0-9_])(?:u8|u|U|L)?R$/.test(lead)) {
        const open = text.indexOf('(', index + 1);
        const delimiter = open === -1 ? '' : text.slice(index + 1, open);
        if (open !== -1 && delimiter.length <= 16 && !/[\s\\)"]/.test(delimiter)) {
          const terminator = ')' + delimiter + '"';
          const close = text.indexOf(terminator, open + 1);
          const end = close === -1 ? length : close;
          if (blankStrings) blank(open + 1, end);
          index = close === -1 ? length : close + terminator.length;
          continue;
        }
      }
      let end = index + 1;
      while (end < length && text[end] !== '"' && text[end] !== '\n') {
        if (text[end] === '\\') end++;
        end++;
      }
      if (blankStrings) blank(index + 1, Math.min(end, length));
      index = end + 1;
    } else if (character === "'") {
      const previous = text[index - 1] ?? '';
      if (/[0-9A-Fa-f]/.test(previous) && /[0-9A-Fa-f]/.test(next ?? '')) {
        index++; // digit separator
        continue;
      }
      let end = index + 1;
      while (end < length && text[end] !== "'" && text[end] !== '\n') {
        if (text[end] === '\\') end++;
        end++;
      }
      if (blankStrings) blank(index + 1, Math.min(end, length));
      index = end + 1;
    } else {
      index++;
    }
  }
  return output.join('');
}

// All matches of a global regex, each as a 1-based line number plus the match.
export function scanLines(text: string, pattern: RegExp): { line: number; match: RegExpExecArray }[] {
  const results: { line: number; match: RegExpExecArray }[] = [];
  const lines = text.split('\n');
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g';
    const lineRegex = new RegExp(pattern.source, flags);
    let match: RegExpExecArray | null;
    while ((match = lineRegex.exec(lines[lineIndex])) !== null) {
      results.push({ line: lineIndex + 1, match });
      if (match[0].length === 0) lineRegex.lastIndex++;
    }
  }
  return results;
}

// Simple glob: ** crosses folders, * does not, ? is one character.
export function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index];
    if (character === '*') {
      if (glob[index + 1] === '*') {
        index++;
        if (glob[index + 1] === '/') {
          index++;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + source + '$');
}
