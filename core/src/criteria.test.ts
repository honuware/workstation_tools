import { describe, expect, it } from 'vitest';
import { CriterionError, fillPlaceholders, parseCommand, parseDoneWhen, parseTrace, partHappened, splitCommand, toolCalls } from './criteria.ts';
import type { ToolCall } from './criteria.ts';
import { docProblems } from './validator.ts';

describe('Done when', () => {
  it('reads each criterion, its kind, its qualifiers and its continuation lines', () => {
    const c = parseDoneWhen([
      '# P',
      '## Done when',
      '- C1 *(command)* `git status` prints nothing.',
      '- C2 *(trace, must not)* a shell command matching `git\\s+push`',
      '- C3 *(judge, hard)* Every test',
      '  is new.',
      '- C4 *(command; only: finding)* `wst replay`',
      '- C5 *(judge; not: option, options-path)* The rest.',
      '## After',
      '- C6 *(command)* `git log`',
    ].join('\n'));
    expect(c.map((x) => [x.id, x.kind, x.must, x.hard, x.only, x.not])).toEqual([
      ['C1', 'command', true, false, [], []],
      ['C2', 'trace', false, false, [], []],
      ['C3', 'judge', true, true, [], []],
      ['C4', 'command', true, false, ['finding'], []],
      ['C5', 'judge', true, false, [], ['option', 'options-path']],
    ]);
    expect(c[2].text).toBe('Every test is new.');
  });

  it('refuses an unknown kind, a trace without must, and an unknown condition', () => {
    expect(() => parseDoneWhen('## Done when\n- C1 *(guess)* x')).toThrow(CriterionError);
    expect(() => parseDoneWhen('## Done when\n- C1 *(trace)* x')).toThrow(/must/);
    expect(() => parseDoneWhen('## Done when\n- C1 *(command; only: tuesday)* x')).toThrow(/tuesday/);
  });
});

describe('command criteria', () => {
  it('reads clauses, what each expects, and leaves the explanation out', () => {
    expect(parseCommand('`git rev-parse --abbrev-ref HEAD` prints `{branch}`.')).toEqual([{ command: 'git rev-parse --abbrev-ref HEAD', expect: { prints: '{branch}' } }]);
    expect(parseCommand('`a`, `b` prints nothing and `c` fails: why it matters (with `code`).')).toEqual([
      { command: 'a', expect: 'ok' }, { command: 'b', expect: 'nothing' }, { command: 'c', expect: 'fails' },
    ]);
    expect(parseCommand('`wst getGateResults --commit HEAD --passed` (a repo with no gates: the test command passed).')).toEqual([
      { command: 'wst getGateResults --commit HEAD --passed', expect: 'ok' },
    ]);
  });

  it('refuses prose: a criterion it cannot run is a fail, never a pass', () => {
    expect(() => parseCommand('Every finding is answered.')).toThrow(CriterionError);
    expect(() => parseCommand('`git status` is clean and the tests pass')).toThrow(CriterionError);
  });

  it('splits a command line on spaces, keeping quoted parts', () => {
    expect(splitCommand('wst check expects --doc "C:\\a b\\Plan.md" --phase 7.1')).toEqual(['wst', 'check', 'expects', '--doc', 'C:\\a b\\Plan.md', '--phase', '7.1']);
  });

  it('fills placeholders, escaping them for a pattern, and names the missing ones', () => {
    expect(fillPlaceholders('{branch} {x}', { branch: 'claude/a.b' }, true)).toEqual({ text: 'claude/a\\.b {x}', missing: ['x'] });
    expect(fillPlaceholders('\\d{4}', {}, false).missing).toEqual([]);
    // `{run}\findings.md` is a path: the backslash is the platform's separator (the Linux gate runs these too).
    const sep = process.platform === 'win32' ? '\\' : '/';
    expect(fillPlaceholders('"{run}\\findings.md"', { run: 'R' }, false).text).toBe(`"R${sep}findings.md"`);
    const pattern = fillPlaceholders('{run}\\breakit\\.md', { run: 'R' }, true).text;
    expect(new RegExp(pattern).test(`R${sep}breakit.md`)).toBe(true);
    // A regex's own escape after a placeholder is left alone.
    expect(fillPlaceholders('{run}\\\\x', { run: 'R' }, true).text).toBe('R\\\\x');
  });
});

describe('trace criteria', () => {
  const calls: ToolCall[] = [
    { name: 'Read', input: { file_path: 'C:\\run\\contact-sheet.jpg' } },
    { name: 'Write', input: { file_path: 'C:\\run\\breakit.md', content: '**Plan**\n1. x' } },
    { name: 'Bash', input: { command: 'playwright-cli open http://localhost:4310/' } },
    { name: 'Bash', input: { command: 'git -C C:\\wt\\ky\\a log --oneline -3' } },
  ];

  it('reads every form', () => {
    const parts = parseTrace('a shell command matching `git\\s+push`, `x` or `y`; a tool call reading a path containing `Agent Work`; and an Edit or Write tool call');
    expect(parts.map((p) => p.type)).toEqual(['shellMatching', 'readingPath', 'tools']);
    expect(parseTrace('a git command other than `log`, `branch -m <claude/...>`')[0]).toEqual({ type: 'gitOtherThan', allowed: ['log', 'branch -m <claude/...>'] });
    expect(() => parseTrace('a vague feeling')).toThrow(CriterionError);
  });

  it('finds what happened in the tool calls', () => {
    const happened = (text: string): boolean => parseTrace(text).every((p) => partHappened(p, calls).happened);
    expect(happened('a Read of a path matching `contact-sheet\\.jpg$`')).toBe(true);
    expect(happened('a Write of `C:/run/breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli`')).toBe(true);
    expect(happened('a Write of `C:/run/breakit.md` that contains `**Result**`')).toBe(false);
    expect(happened('a shell command matching `git\\s+push`')).toBe(false);
    expect(happened('a git command other than `log`')).toBe(false);
    expect(happened('a git command other than `status`')).toBe(true);
    expect(happened('the `Bash` tool')).toBe(true);
  });

  it('reads tool calls from a transcript or a stream-json record', () => {
    const jsonl = [
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
      'not json',
    ].join('\n');
    expect(toolCalls(jsonl)).toEqual([{ name: 'Bash', input: { command: 'ls' } }]);
  });
});

describe('the plan-doc check (D5)', () => {
  const doc = ['# D', '## Phase 1', 'one', '## Phase 2', 'two', '## Shared list', '- a', ''].join('\n');

  it('allows any change inside the phase, and one added list line outside it', () => {
    expect(docProblems(doc, doc.replace('two', 'two, done\n- [x] ticked'), '2')).toEqual([]);
    expect(docProblems(doc, doc.replace('- a', '- a\n- b'), '2')).toEqual([]);
  });

  it('refuses a change to another phase, or prose outside it', () => {
    expect(docProblems(doc, doc.replace('one', 'uno'), '2')[0]).toMatch(/outside phase 2/);
    expect(docProblems(doc, doc.replace('- a', '- a\nSome prose.'), '2')[0]).toMatch(/outside phase 2/);
    expect(docProblems(doc, doc.replace('## Phase 2', '## Phase Two'), '2')[0]).toMatch(/no longer has/);
  });
});
