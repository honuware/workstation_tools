import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  bodyParts, getSection, parseProperties, phaseSection, readTable, setProperties, setSection, splitRow, VaultError, withLock, writeText,
} from './vault.ts';

const NOTE = ['---', 'fileClass: Work item', 'status: queued', 'holds:', '  - slot:a', '  - hot:app:main.cpp', 'priority: "3 Normal"', '# a comment Metadata Menu keeps', '---', '# Title', '', '## Hand-over', 'text', ''].join('\n');

describe('properties, a line at a time', () => {
  it('changes only the keys it is given, and leaves every other line as it was', () => {
    const out = setProperties(NOTE, { status: 'active' });
    const before = NOTE.split('\n');
    const after = out.split('\n');
    expect(after.length).toBe(before.length);
    expect(after.filter((l, i) => l !== before[i])).toEqual(['status: active']);
  });

  it('replaces a block list where it is, writes an empty value as `key:`, and adds a new key at the end', () => {
    const out = setProperties(NOTE, { holds: ['slot:b'], priority: '', stage: 'build' });
    expect(out).toContain('holds:\n  - slot:b\npriority:\n# a comment');
    expect(out).toContain('stage: build\n---');
    expect(parseProperties(out)).toMatchObject({ holds: ['slot:b'], priority: null, stage: 'build' });
  });

  it('keeps Windows line endings', () => {
    const crlf = NOTE.replaceAll('\n', '\r\n');
    const out = setProperties(crlf, { status: 'active' });
    expect(out).toContain('status: active\r\n');
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('reads an unquoted [[link]] as the link, and quotes values YAML would misread', () => {
    expect(parseProperties('---\nrepo: [[app]]\nlist:\n  - [[a]]\n---\n')).toEqual({ repo: '[[app]]', list: ['[[a]]'] });
    const out = setProperties('---\nx: 1\n---\n', { text: 'a: b', link: '[[app]]', yes: 'true' });
    expect(parseProperties(out)).toMatchObject({ text: 'a: b', link: '[[app]]', yes: 'true' });
  });

  it('writes a value with line breaks in it on one line, so the note stays readable', () => {
    const reason = "the judge failed: ('claude' is not recognized as an internal or external command,\r\n\r\noperable program or batch file.)";
    const out = setProperties('---\nx: 1\nblocked_reason:\ny: 2\n---\n', { blocked_reason: reason, notified: [`escalate:${reason}`] });
    expect(parseProperties(out)).toMatchObject({ x: 1, y: 2, blocked_reason: "the judge failed: ('claude' is not recognized as an internal or external command, operable program or batch file.)" });
    expect(out.split('\n').filter((l) => l.startsWith('blocked_reason:'))).toHaveLength(1);
    // Written again over itself, still one property.
    expect(parseProperties(setProperties(out, { blocked_reason: reason })).y).toBe(2);
  });

  it('refuses properties with merge conflict markers, or that are not YAML', () => {
    expect(() => parseProperties('---\n<<<<<<< ours\nstatus: a\n=======\nstatus: b\n>>>>>>> theirs\n---\n', 'x.md')).toThrow(/conflict markers/);
    expect(() => parseProperties('---\nstatus: [unclosed\n---\n', 'x.md')).toThrow(VaultError);
  });
});

describe('writing a note', () => {
  it('goes through a temporary file, leaves none behind, and refuses when the note changed since it was read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-vault-'));
    const file = path.join(dir, 'n.md');
    writeText(file, 'one');
    expect(fs.readFileSync(file, 'utf8')).toBe('one');
    expect(() => writeText(file, 'two', 'not what is there')).toThrow(/changed while the kernel was writing/);
    expect(fs.readFileSync(file, 'utf8')).toBe('one');
    writeText(file, 'two', 'one');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(dir)).toEqual(['n.md']);
  });
});

describe('the lock', () => {
  it('is held while the function runs, re-entrant, and gone afterwards', () => {
    process.env.WORKSTATION_TOOLS_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lock-'));
    const file = path.join(process.env.WORKSTATION_TOOLS_STATE, 'wst.lock');
    const seen = withLock(() => [fs.existsSync(file), withLock(() => fs.existsSync(file))]);
    expect(seen).toEqual([true, true]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('takes over a lock whose holder died', () => {
    process.env.WORKSTATION_TOOLS_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lock-'));
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    fs.writeFileSync(path.join(process.env.WORKSTATION_TOOLS_STATE, 'wst.lock'), JSON.stringify({ pid: Number(dead), at: new Date().toISOString() }));
    expect(withLock(() => 'mine')).toBe('mine');
  });

  it('takes over an empty lock, whose holder was stopped before it wrote its name, but not one just made (12/28)', () => {
    process.env.WORKSTATION_TOOLS_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lock-'));
    const file = path.join(process.env.WORKSTATION_TOOLS_STATE, 'wst.lock');
    fs.writeFileSync(file, '');
    const made = Date.now();
    fs.utimesSync(file, new Date(made - 9_000), new Date(made - 9_000));
    expect(withLock(() => 'mine')).toBe('mine');
    expect(Date.now() - made).toBeGreaterThan(500);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('is gone afterwards too when the first tries to remove it fail (12/23: a lock left behind held everything up for five minutes)', () => {
    process.env.WORKSTATION_TOOLS_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lock-'));
    const file = path.join(process.env.WORKSTATION_TOOLS_STATE, 'wst.lock');
    const busy = (): never => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const rm = vi.spyOn(fs, 'rmSync').mockImplementationOnce(busy).mockImplementationOnce(busy);
    try {
      expect(withLock(() => 'done')).toBe('done');
      expect(rm).toHaveBeenCalledTimes(3);
    } finally {
      rm.mockRestore();
    }
    expect(fs.existsSync(file)).toBe(false);
  });

  it('is gone afterwards too when another command had it aside at the release, and gives it back (12/23)', () => {
    process.env.WORKSTATION_TOOLS_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-lock-'));
    const file = path.join(process.env.WORKSTATION_TOOLS_STATE, 'wst.lock');
    const read = vi.spyOn(fs, 'readFileSync');
    try {
      withLock(() => {
        fs.renameSync(file, `${file}.1.stale`);
        read.mockImplementationOnce(() => {
          fs.renameSync(`${file}.1.stale`, file);
          throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
        });
      });
    } finally {
      read.mockRestore();
    }
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('sections', () => {
  it('reads and replaces a section, and adds a missing one before Sign-off', () => {
    const note = '# T\n\n## Walkthrough\nold\n\n## Sign-off\nTick it.\n';
    expect(getSection(note, 'Walkthrough')).toEqual(['old']);
    const replaced = setSection(note, 'Walkthrough', ['new', 'lines']);
    expect(getSection(replaced, 'Walkthrough')).toEqual(['new', 'lines']);
    expect(getSection(replaced, 'Sign-off')).toEqual(['Tick it.']);
    const added = setSection(note, 'Options', ['A or B']);
    expect(added.indexOf('## Options')).toBeLessThan(added.indexOf('## Sign-off'));
    expect(getSection(note, 'Nope')).toBeNull();
  });

  it('cuts a body into its parts, the stack notice apart', () => {
    const parts = bodyParts('---\nx: 1\n---\n# T\n<!-- stack:start -->\nbuilt on A\n<!-- stack:end -->\n## A\none\n## B\ntwo\n');
    expect([...parts.keys()]).toEqual(['(stack notice)', '(top)', 'A', 'B']);
    expect(parts.get('A')).toBe('one');
  });

  it("reads the same top with the stack notice as without, so a restack adding one hasn't changed it", () => {
    const without = '---\nx: 1\n---\n# Toy 1.7b\n\n**Plan:** phase 1.7b.\n\n## Sign-off\n';
    const withNotice = '---\nx: 1\n---\n# Toy 1.7b\n\n<!-- stack:start -->\n> [!info] Built on `claude/toy/toy-1.7a` at `0690b8e`.\n<!-- stack:end -->\n\n**Plan:** phase 1.7b.\n\n## Sign-off\n';
    expect(bodyParts(withNotice).get('(top)')).toBe(bodyParts(without).get('(top)'));
    expect(bodyParts(withNotice).get('(stack notice)')).toContain('Built on');
  });

  it("finds a plan doc's phase by its id", () => {
    const lines = ['# Doc', '## Phase 7 — Kernel', '### 7.1 The project', 'a', '### 7.2 vault', 'b', '## Phase 8', 'c'];
    expect(phaseSection(lines, '7.1')).toEqual({ start: 2, end: 4 });
    expect(phaseSection(lines, '7')).toEqual({ start: 1, end: 6 });
  });
});

describe("Workflow.md's tables", () => {
  it('reads a table by its heading and columns, keeping escaped bars and code', () => {
    const text = '# W\n\n## Budgets\n\n| Budget | Limit |\n|---|---|\n| a `x \\| y` | 3 |\n';
    const rows = readTable(text, 'W.md', 'Budgets', ['Budget', 'Limit']);
    expect(rows[0].cells).toEqual({ Budget: 'a `x | y`', Limit: '3' });
    expect(splitRow('| a | `b | c` |')).toEqual(['a', '`b | c`']);
  });

  it('names the line it could not read', () => {
    const text = '# W\n\n## Budgets\n\n| Budget | Limit |\n|---|---|\n| a | 3 |\n| only one cell |\n';
    expect(() => readTable(text, 'W.md', 'Budgets', ['Budget', 'Limit'])).toThrow(/W\.md:8/);
    expect(() => readTable(text, 'W.md', 'Budgets', ['Budget', 'Cost'])).toThrow(/W\.md:5/);
    expect(() => readTable(text, 'W.md', 'Nothing', ['Budget'])).toThrow(/W\.md/);
  });
});
