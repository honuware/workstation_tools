// Markdown that Obsidian can show. A raw `<id>` is an HTML tag to it, and everything after one that never closes
// loses its formatting: the owner's first review note was unreadable from "/api/purchase_pay_card/<id>" on (12/15).

// `<br>` is a tag that never needs closing, and the plan docs' tables use it.
const TAG = /(?<!\\)<(?!(?:https?|mailto):|br\s*\/?>)(?=\/?[A-Za-z])/g;
const CODE = /(`+)(?!`)(?:.*?[^`])\1(?!`)/g;

/** The line in pieces, code spans apart: `<id>` inside backticks is fine as it is. */
function outsideCode(line: string, change: (s: string) => string): string {
  let out = '';
  let at = 0;
  for (const m of line.matchAll(CODE)) {
    out += change(line.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + change(line.slice(at));
}

interface Line { text: string; prose: boolean }

/** Each line, and whether it's prose: not the properties, not in a code fence. `open`: the fence that never closes. */
function readLines(text: string): { lines: Line[]; open: number } {
  let fence = '';
  let open = -1;
  let properties = false;
  const lines = text.split(/\r?\n/).map((line, n): Line => {
    if (n === 0 && line === '---') properties = true;
    else if (properties) {
      if (line === '---') properties = false;
      return { text: line, prose: false };
    }
    if (properties) return { text: line, prose: false };
    const mark = line.match(/^[\s>]*(`{3,}|~{3,})(.*)$/);
    if (mark && !fence && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      fence = mark[1];
      open = n;
      return { text: line, prose: false };
    }
    if (mark && fence && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) {
      fence = '';
      open = -1;
      return { text: line, prose: false };
    }
    return { text: line, prose: !fence };
  });
  return { lines, open };
}

/** The text with every raw tag in its prose escaped (`\<id>`): for what the kernel writes into the vault. */
export function escapeTags(text: string): string {
  if (!/<\/?[A-Za-z]/.test(text)) return text;
  const { lines } = readLines(text);
  const ends = text.match(/\r?\n/g) ?? [];
  return lines.map((l, n) => (l.prose ? outsideCode(l.text, (s) => s.replace(TAG, '\\<')) : l.text) + (ends[n] ?? '')).join('');
}

const cells = (row: string): number => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).length;

/** What Obsidian would show wrongly, one line each: `line 12: …`. With `before`, only what wasn't there already. */
export function markdownProblems(text: string, before = ''): string[] {
  const old = new Set(before.split(/\r?\n/));
  const { lines, open } = readLines(text);
  const out: string[] = [];
  const say = (n: number, what: string): void => {
    if (!old.has(lines[n].text)) out.push(`line ${n + 1}: ${what}: ${lines[n].text.trim().slice(0, 120)}`);
  };
  let comment = -1;
  let table = 0;
  lines.forEach((l, n) => {
    if (!l.prose) {
      table = 0;
      return;
    }
    const prose = l.text.replace(CODE, (c) => 'x'.repeat(c.length));
    for (const m of prose.matchAll(/(?<!\\)<(?!(?:https?|mailto):|br\s*\/?>)\/?[A-Za-z][^>\s]*>?/g)) say(n, `a raw ${l.text.slice(m.index, m.index + m[0].length)} is an HTML tag (write it in backticks, or as \\<)`);
    if (/^#{2,6}[^#\s]/.test(prose)) say(n, 'a heading needs a space after its #');
    if (/^\s*[-*] ?\[\](\s|$)/.test(prose) || /^\s*-\[[ x]\]/.test(prose)) say(n, 'a checkbox is "- [ ] "');
    if ((prose.match(/\[\[/g) ?? []).length !== (prose.match(/\]\]/g) ?? []).length) say(n, 'a [[link]] is not closed');
    if (/(?<![\\$])\$(?=[^\s$])[^$]*[^\s$\\]\$(?![\d$])/.test(prose)) say(n, 'two $ signs make a formula of what is between them (write \\$)');
    if ((prose.match(/%%/g) ?? []).length % 2) comment = comment < 0 ? n : -1;
    const isRow = /^\s*\|/.test(prose);
    if (isRow && !table && /^\s*\|?[\s:|-]+$/.test(lines[n + 1]?.text ?? '') && /-/.test(lines[n + 1]?.text ?? '')) table = cells(l.text);
    else if (isRow && table && cells(l.text) > table) say(n, `a table row has ${cells(l.text)} cells, its header ${table} (a | inside a cell is \\|)`);
    else if (!isRow) table = 0;
  });
  if (open >= 0) say(open, 'a code block is opened and never closed');
  if (comment >= 0) say(comment, 'a %% comment is opened and never closed, which hides the rest');
  return out;
}
