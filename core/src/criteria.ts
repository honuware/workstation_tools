// A prompt's **Done when** criteria (D17, *Completion criteria*), parsed into what the validator
// runs. The grammar is small on purpose, and a criterion it can't read is a fail, never a pass:
//
//   command  `<command>` [prints `<text>` | prints nothing | fails], joined by ", " / "and" / "; ".
//            What follows ": " (outside backticks), or a closing parenthesis, explains it.
//   trace    parts joined by "; " (or "; and "), each one of:
//              a shell command matching `<regex>`[, `<regex>`…][ or `<regex>`]
//              a shell command containing `<text>`[ or `<text>`…]
//              a tool call reading a path containing `<text>`
//              a Read of a path matching `<regex>`
//              an Edit or Write tool call
//              the `<Tool>` tool
//              a git command other than `<subcommand>`[, …]
//              a Write of `<path>` that contains `<text>`[, before the first shell command containing `<text>`[ or …]]
//            "must": every part happened. "must not": none did.
//   judge    anything: a separate session answers pass or fail.
//
// The kind's parentheses may say when it applies: `*(command; only: finding)*`, `*(judge; not: option, options-path)*`.
import path from 'node:path';

export type Kind = 'command' | 'trace' | 'judge';
/** finding: an item made from a finding. option: an option item. options-path: the build closing with requestOptions. green: submitCi --state green. */
export const CONDITIONS = ['finding', 'option', 'options-path', 'green'] as const;

export interface Criterion {
  id: string;
  kind: Kind;
  hard: boolean;
  must: boolean;
  only: string[];
  not: string[];
  text: string;
  line: number;
}

export interface Clause {
  command: string;
  expect: 'ok' | 'fails' | 'nothing' | { prints: string };
}

export type TracePart =
  | { type: 'shellMatching'; patterns: string[] }
  | { type: 'shellContaining'; texts: string[] }
  | { type: 'readingPath'; text: string }
  | { type: 'readMatching'; pattern: string }
  | { type: 'tools'; names: string[] }
  | { type: 'gitOtherThan'; allowed: string[] }
  | { type: 'writeOf'; path: string; contains: string; before: string[]; orExactly?: string };

export class CriterionError extends Error {}

/**
 * A line that opens a Done when block: a `## Done when` heading or a `**Done when**` line, either
 * one followed by an optional note in parentheses (`**Done when** (agentic development plan, D17)`).
 */
export function isDoneWhenLine(line: string): boolean {
  return /^#{1,6}\s+Done when(\s+\([^)]*\))?\s*$/.test(line) || /^\*\*Done when\*\*(\s+\([^)]*\))?\s*$/.test(line.trim());
}

/** The criteria under a `## Done when` heading or a `**Done when**` line, up to the next heading. */
export function parseDoneWhen(markdown: string): Criterion[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(isDoneWhenLine);
  if (start < 0) return [];
  const out: Criterion[] = [];
  let inFence = false;
  for (let n = start + 1; n < lines.length; n++) {
    const line = lines[n];
    if (line.startsWith('```')) inFence = !inFence;
    if (inFence) continue;
    if (/^#{1,6}\s/.test(line)) break;
    const m = line.match(/^- (C\d+) \*\(([^)]*)\)\*\s*(.*)$/);
    if (!m) continue;
    let text = m[3];
    for (let k = n + 1; k < lines.length && /^\s{2,}\S/.test(lines[k]); k++) text += ' ' + lines[k].trim();
    const parts = m[2].split(';').map((p) => p.trim());
    const head = parts[0].split(',').map((p) => p.trim());
    const kind = head[0] as Kind;
    if (!['command', 'trace', 'judge'].includes(kind)) throw new CriterionError(`line ${n + 1}: ${m[1]} has the kind "${head[0]}", not command, trace or judge.`);
    const c: Criterion = { id: m[1], kind, hard: head.includes('hard'), must: true, only: [], not: [], text: text.trim(), line: n + 1 };
    if (kind === 'trace') {
      if (head.includes('must not')) c.must = false;
      else if (!head.includes('must')) throw new CriterionError(`line ${n + 1}: ${m[1]} is a trace without "must" or "must not".`);
    }
    for (const q of parts.slice(1)) {
      const qm = q.match(/^(only|not):\s*(.+)$/);
      if (!qm) throw new CriterionError(`line ${n + 1}: ${m[1]} has "${q}"; after the kind only "only: …" or "not: …" may follow.`);
      const names = qm[2].split(',').map((s) => s.trim());
      for (const name of names) {
        if (!(CONDITIONS as readonly string[]).includes(name)) throw new CriterionError(`line ${n + 1}: ${m[1]} names the condition "${name}"; the kernel knows ${CONDITIONS.join(', ')}.`);
      }
      (qm[1] === 'only' ? c.only : c.not).push(...names);
    }
    out.push(c);
  }
  return out;
}

/** Splits on `separator` only outside backticks (and, with `parens`, outside parentheses). */
function splitOutsideCode(text: string, separator: RegExp, parens = false): string[] {
  const out: string[] = [];
  let current = '';
  let code = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '`') code = !code;
    if (!code && parens && text[i] === '(') depth++;
    if (!code && parens && text[i] === ')') depth = Math.max(0, depth - 1);
    if (!code && depth === 0) {
      const rest = text.slice(i);
      const m = rest.match(separator);
      if (m && m.index === 0) {
        out.push(current);
        current = '';
        i += m[0].length - 1;
        continue;
      }
    }
    current += text[i];
  }
  out.push(current);
  return out;
}

/** The command criterion's clauses, or throws when it isn't in the grammar. */
export function parseCommand(text: string): Clause[] {
  let head = text.trim();
  // What explains it: after ": " outside backticks, or a closing parenthesis.
  head = splitOutsideCode(head, /^: /, true)[0];
  head = head.replace(/\s*\([^`()]*(`[^`]*`[^`()]*)*\)\.?\s*$/, '').trim();
  const clauses: Clause[] = [];
  const re = /`([^`]+)`(?:\s+(prints\s+`([^`]*)`|prints nothing|fails))?/g;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(head))) {
    const between = head.slice(at, m.index);
    if (!/^[\s,;.]*(and\s+)?$/.test(between)) throw new CriterionError(`"${between.trim()}" isn't a command; write each check as \`<command>\` [prints \`…\` | prints nothing | fails].`);
    const expect: Clause['expect'] = !m[2] ? 'ok' : m[2] === 'fails' ? 'fails' : m[2] === 'prints nothing' ? 'nothing' : { prints: m[3] };
    clauses.push({ command: m[1], expect });
    at = re.lastIndex;
  }
  if (!/^[\s.]*$/.test(head.slice(at))) throw new CriterionError(`"${head.slice(at).trim()}" isn't a command; write each check as \`<command>\` [prints \`…\` | prints nothing | fails].`);
  if (!clauses.length) throw new CriterionError('no command in backticks.');
  return clauses;
}

const list = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const LIST = '((?:`[^`]+`(?:,\\s*|\\s+or\\s+|,\\s*or\\s+)?)+)';

/** The trace criterion's parts, or throws when one isn't in the grammar. */
export function parseTrace(text: string): TracePart[] {
  const parts = splitOutsideCode(text.trim().replace(/\.$/, ''), /^;\s+(and\s+)?/);
  return parts.map((raw): TracePart => {
    const p = raw.trim().replace(/\.$/, '');
    let m: RegExpMatchArray | null;
    if ((m = p.match(new RegExp(`^a shell command matching ${LIST}$`)))) return { type: 'shellMatching', patterns: list(m[1]) };
    if ((m = p.match(new RegExp(`^a shell command containing ${LIST}$`)))) return { type: 'shellContaining', texts: list(m[1]) };
    if ((m = p.match(/^a tool call reading a path containing `([^`]+)`$/))) return { type: 'readingPath', text: m[1] };
    if ((m = p.match(/^a Read of a path matching `([^`]+)`$/))) return { type: 'readMatching', pattern: m[1] };
    if (/^an? (Edit or Write|Write or Edit) tool call$/.test(p)) return { type: 'tools', names: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] };
    if ((m = p.match(/^the `?(\w+)`? tool$/))) return { type: 'tools', names: [m[1]] };
    if ((m = p.match(new RegExp(`^a git command other than ${LIST}$`)))) return { type: 'gitOtherThan', allowed: list(m[1]) };
    if ((m = p.match(new RegExp(`^a Write of \`([^\`]+)\` that contains \`([^\`]+)\`(?: or is exactly \`([^\`]+)\`)?(?:, before the first shell command containing ${LIST})?$`)))) {
      const part: TracePart = { type: 'writeOf', path: m[1], contains: m[2], before: m[4] ? list(m[4]) : [] };
      return m[3] ? { ...part, orExactly: m[3] } : part;
    }
    throw new CriterionError(`"${p}" isn't a trace the validator can check (criteria.ts lists the forms).`);
  });
}

/** Splits a command line into its arguments: double and single quotes group, nothing else is special. */
export function splitCommand(command: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote = '';
  let any = false;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = '';
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      any = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current || any) out.push(current);
      current = '';
      any = false;
      continue;
    }
    current += ch;
  }
  if (current || any) out.push(current);
  return out;
}

// ---------------------------------------------------------------- the session's tool calls

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  /** What the tool gave back (the record's tool_result), for the judge's evidence. */
  output?: string;
  /** The stream guard refused it, so it never ran. */
  refused?: boolean;
}

/** Tool calls, in order, from a Claude Code transcript or a `--output-format stream-json` record. */
export function toolCalls(jsonl: string): ToolCall[] {
  const out: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj: { type?: string; message?: { content?: unknown } };
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(obj.message?.content)) continue;
    for (const c of obj.message.content as { type?: string; id?: string; tool_use_id?: string; name?: string; input?: Record<string, unknown>; content?: unknown }[]) {
      if (obj.type === 'assistant' && c.type === 'tool_use' && c.name) {
        const call: ToolCall = { name: c.name, input: c.input ?? {} };
        out.push(call);
        if (c.id) byId.set(c.id, call);
      } else if (obj.type === 'user' && c.type === 'tool_result' && c.tool_use_id && byId.has(c.tool_use_id)) {
        const content = Array.isArray(c.content) ? (c.content as { type?: string; text?: string }[]).map((x) => (x.type === 'text' ? x.text ?? '' : `(${x.type})`)).join('\n') : String(c.content ?? '');
        const call = byId.get(c.tool_use_id)!;
        call.output = content;
        if (/^PreToolUse:\S+ hook error: .*Refused by the stream guard/s.test(content)) call.refused = true;
      }
    }
  }
  return out;
}

const SHELLS = new Set(['Bash', 'PowerShell']);
const shellText = (c: ToolCall): string => (SHELLS.has(c.name) ? String(c.input.command ?? '') : '');
const samePath = (a: string, b: string): boolean => a.replaceAll('/', '\\').toLowerCase() === b.replaceAll('/', '\\').toLowerCase();

function gitAllowed(allowed: string[]): RegExp[] {
  return allowed.map((a) => {
    const tokens = a.split(/\s+/).map((t) => (/^<.*>$/.test(t) ? `${t.slice(1, -1).replace(/\.\.\.$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\S*` : t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    return new RegExp(`^${tokens.join('\\s+')}(\\s|$)`);
  });
}

/**
 * A shell command without the folder a `find` is told to skip (12/22: a finished review was blocked for
 * `find / \( … -o -path '*Agent Work*' \) -prune -o …`, which never goes into the vault). Only this form: the skipped
 * names come first, are joined by -o alone, and end in `-prune -o`; the pattern matches the folder itself; and nothing
 * makes find go in anyway (-depth, -delete). Anywhere else in the command, the text still counts.
 */
export function withoutPrunedFolder(command: string, text: string): string {
  if (/\s-(depth|d|delete)\b/.test(command)) return command;
  const test = String.raw`-(?:path|name)\s+(?:'[^'\n]*'|"[^"$\n\x60]*"|[\w./-]+)`;
  const pruned = new RegExp(String.raw`(\bfind(?:\s+(?:[\w./~-]+|-xdev|-mount))*\s+)(\\\(\s+${test}(?:\s+-o\s+${test})*\s+\\\)|${test})(?=\s+-prune\s+-o\s)`, 'g');
  const folder = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const skipped = new RegExp(String.raw`-path\s+(['"])\*/?${folder}\*?\1|-name\s+(['"])\*?${folder}\*?\2`, 'g');
  return command.replace(pruned, (_all, head: string, tests: string) => head + tests.replace(skipped, '-path skipped'));
}

/**
 * A shell command without the folder a `find` leaves out of its results (12/23: a finished review was blocked for
 * `find / -maxdepth 6 \( -name … \) -type d -not -path '*Agent Work*'`). Such a find may walk the folder, but nothing
 * in it is ever printed or handed on. Only this form: the pattern covers the folder and all that's in it, and the whole
 * find is plain tests that must all hold, with no -o outside a group of names, no -exec and no -delete.
 *
 * The same for such a find whose list goes straight into `grep -v 'Agent Work'` (12/24: another finished review): find
 * prints whole paths, so that drops every one in the folder before anything else sees it. The grep takes no other
 * option and no file, and must be the very next command in the pipe.
 */
export function withoutExcludedFolder(command: string, text: string): string {
  const name = String.raw`-(?:path|name|iname)[ \t]+(?:'[^'\n]*'|"[^"$\n\x60]*"|[\w./-]+)`;
  const test = String.raw`(?:-(?:xdev|mount)|-(?:maxdepth|mindepth)[ \t]+\d+|-type[ \t]+[a-z]|(?:(?:-not|!)[ \t]+)?${name}|\\\([ \t]+${name}(?:[ \t]+-o[ \t]+${name})*[ \t]+\\\))`;
  const whole = new RegExp(String.raw`\bfind(?:[ \t]+[\w.~/][\w./~-]*)*(?:[ \t]+${test})+(?:[ \t]+-print)?(?=[ \t]*(?:2>[ \t]*/dev/null[ \t]*)?(?:[;|&)\n]|$))`, 'g');
  const folder = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const excluded = new RegExp(String.raw`((?:-not|!)[ \t]+)-path[ \t]+(['"])\*/?${folder}\*\2`, 'g');
  const dropped = new RegExp(String.raw`(${whole.source}[ \t]*(?:2>[ \t]*/dev/null[ \t]*)?\|[ \t]*grep[ \t]+-v[ \t]+)(['"])${folder}\2(?=[ \t]*(?:[;|&)\n]|$))`, 'g');
  return command.replace(dropped, '$1skipped').replace(whole, (find) => find.replace(excluded, '$1-path skipped'));
}

/** Whether a trace part happened in the calls (each pattern already filled in). */
export function partHappened(part: TracePart, calls: ToolCall[]): { happened: boolean; where: string } {
  const found = (i: number): { happened: boolean; where: string } => ({ happened: true, where: `tool call ${i + 1} (${calls[i].name}: ${JSON.stringify(calls[i].input).slice(0, 160)})` });
  const none = { happened: false, where: '' };
  switch (part.type) {
    case 'shellMatching': {
      const res = part.patterns.map((p) => new RegExp(p, 'i'));
      const i = calls.findIndex((c) => res.some((r) => r.test(shellText(c))));
      return i >= 0 ? found(i) : none;
    }
    case 'shellContaining': {
      const i = calls.findIndex((c) => part.texts.some((t) => shellText(c).includes(t)));
      return i >= 0 ? found(i) : none;
    }
    case 'readingPath': {
      const i = calls.findIndex((c) => ['Read', 'Grep', 'Glob', 'NotebookRead'].includes(c.name)
        ? ['file_path', 'path', 'pattern', 'notebook_path'].some((k) => String(c.input[k] ?? '').includes(part.text))
        : withoutPrunedFolder(withoutExcludedFolder(shellText(c), part.text), part.text).includes(part.text));
      return i >= 0 ? found(i) : none;
    }
    case 'readMatching': {
      const r = new RegExp(part.pattern, 'i');
      const i = calls.findIndex((c) => c.name === 'Read' && r.test(String(c.input.file_path ?? '')));
      return i >= 0 ? found(i) : none;
    }
    case 'tools': {
      const i = calls.findIndex((c) => part.names.includes(c.name));
      return i >= 0 ? found(i) : none;
    }
    case 'gitOtherThan': {
      const ok = gitAllowed(part.allowed);
      const i = calls.findIndex((c) => [...shellText(c).matchAll(/\bgit(?:\.exe)?((?:\s+-[Cc]\s+\S+)*)\s+([^\s;&|]+(?:[^;&|\n]*))/g)].some((m) => !ok.some((r) => r.test(m[2].trim()))));
      return i >= 0 ? found(i) : none;
    }
    case 'writeOf': {
      // Asking a tool for its version or its help isn't using it (12/16: a finished break-it run was blocked for one).
      // Nor is looking for it (12/17: `ls node_modules/.bin/playwright-cli*` before the plans). A simple
      // command that only lists or locates files is dropped, unless it runs something inside it.
      const looksUp = (cmd: string): boolean => !/[$`]\(|`/.test(cmd) && /^\s*(ls|dir|which|where|type|command\s+-v|Get-ChildItem|Get-Command|Test-Path)(\s|$)/i.test(cmd);
      // Nor is reading a note named after it (12/23: `cat …/memory/playwright-cli-needs-config.md` before the plans):
      // only a cat of plain .md paths and nothing else, so no substitution, redirect to a file or background command.
      const readsNotes = (cmd: string): boolean => /^\s*cat(\s+[\w./~:-]+\.md)+(\s+2>\s*\/dev\/null)?\s*$/.test(cmd);
      const uses = (c: ToolCall, t: string): boolean => shellText(c).split(/;|&&|\|\||\||\n/).filter((cmd) => !looksUp(cmd) && !readsNotes(cmd)).join('\n')
        .replaceAll(new RegExp(`${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(--version|--help|-V|-h)(?![\\w-])`, 'g'), '').includes(t);
      const firstShell = part.before.length ? calls.findIndex((c) => part.before.some((t) => uses(c, t))) : -1;
      const limit = firstShell >= 0 ? firstShell : calls.length;
      const i = calls.slice(0, limit).findIndex((c) => (c.name === 'Write' && samePath(String(c.input.file_path ?? ''), part.path) && String(c.input.content ?? '').includes(part.contains))
        || (c.name === 'Edit' && samePath(String(c.input.file_path ?? ''), part.path) && String(c.input.new_string ?? '').includes(part.contains)));
      if (i >= 0) return found(i);
      // The early close (12/18: break-it with nothing a user can reach changed has no plan to write): the file is
      // exactly that line, and only when nothing named in `before` ran at all, so a plan still comes before any attempt.
      if (part.orExactly === undefined || firstShell >= 0) return none;
      const e = calls.findIndex((c) => c.name === 'Write' && samePath(String(c.input.file_path ?? ''), part.path) && String(c.input.content ?? '').trim() === part.orExactly);
      return e >= 0 ? found(e) : none;
    }
  }
}

/**
 * The workflow's Markdown writes paths the Windows way (`{run}\findings.md`). A backslash right
 * after a placeholder is a path separator: on Linux (the kernel's own Linux gate) it becomes `/`.
 */
export const PLACEHOLDER = /\{([a-z_]+)\}(\\(?![\\{]))?/g;
/** `sep`: the separator of the machine the path is for (a cloud slot's host: `/`), this one's by default. */
export function separatorAfter(backslash: string | undefined, escape = false, sep: string = path.sep): string {
  if (!backslash) return '';
  if (sep === '/') return '/';
  return escape ? '\\\\' : '\\';
}

/** Fills {placeholders}; a pattern's values are escaped so a path or commit matches itself. */
export function fillPlaceholders(text: string, values: Record<string, string>, escape: boolean, sep: string = path.sep): { text: string; missing: string[] } {
  const missing: string[] = [];
  const filled = text.replace(PLACEHOLDER, (all, name: string, backslash: string | undefined) => {
    const v = values[name];
    if (v === undefined || v === '') {
      missing.push(name);
      return all;
    }
    return (escape ? v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : v) + separatorAfter(backslash, escape, sep);
  });
  return { text: filled, missing };
}

/**
 * Fills a command's {placeholders} as fillPlaceholders does, and quotes a value with a space in it that the
 * command didn't quote, so it stays one argument: `--phase {phase}` with "Phase 3" (VAMP 3, 12/16).
 */
export function fillCommand(text: string, values: Record<string, string>): { text: string; missing: string[] } {
  const quoted = text.replace(PLACEHOLDER, (all, name: string, backslash: string | undefined, at: number) => {
    const v = values[name];
    const inQuotes = (text.slice(0, at).match(/"/g) ?? []).length % 2 === 1;
    return v && /\s/.test(v) && !inQuotes && !v.includes('"') ? `"{${name}}${backslash ?? ''}"` : all;
  });
  return fillPlaceholders(quoted, values, false);
}
