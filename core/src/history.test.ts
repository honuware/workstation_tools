// The item's history, for `wst getTaskStatus --history` and the judge's history.txt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDoneWhen } from './criteria.ts';
import { itemHistory, runHistory } from './history.ts';
import type { Item } from './items.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import { runJudge } from './validator.ts';

const HELD = ['Not pushed; Toy 1.13 is blocked and Mason has been told:\n- origin/master..HEAD has 1 commit(s) that aren\'t the item\'s: b392d92 Mason\'s own change'];
let root = '';
let before: string | undefined;

function record(run: string, lines: object[]): string {
  const dir = path.join(root, 'runs', '2026-12-14', run);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'start.json'), '{}');
  fs.writeFileSync(path.join(dir, 'wst.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
  return dir;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-history-'));
  before = process.env.WORKSTATION_TOOLS_STATE;
  process.env.WORKSTATION_TOOLS_STATE = root;
});
afterEach(() => {
  if (before === undefined) delete process.env.WORKSTATION_TOOLS_STATE;
  else process.env.WORKSTATION_TOOLS_STATE = before;
  fs.rmSync(root, { recursive: true, force: true });
});

const mergeRun = (): string => record('toy-1.13-merge-1', [
  { at: 'T1', command: '(session start)', paidWith: 'plan' },
  { at: 'T2', command: 'check', args: ['signed-off'], code: 0, out: ['Toy 1.13 is signed off.'] },
  { at: 'T3', command: 'check', args: ['merge-shape'], code: 1, out: ['HEAD is no merge.'] },
  { at: 'T4', command: 'getTaskStatus', args: ['--history'], code: 0, out: ['T1 …'] },
  { at: 'T5', command: 'submitMerge', args: [], code: 1, out: HELD },
]);

describe("an item's history", () => {
  it('lists every command, or only the events, each with its reason', () => {
    mergeRun();
    record('toy-1.1-merge-1', [{ at: 'T9', command: 'submitMerge', args: [], code: 0, out: ['another item'] }]);
    expect(itemHistory('Toy 1.13').map((l) => l.split(' ')[0])).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    const events = itemHistory('Toy 1.13', { events: true });
    // A read that succeeded isn't an event; one that failed is.
    expect(events.map((l) => l.split(' ')[0])).toEqual(['T3', 'T5']);
    expect(events[1]).toContain("b392d92 Mason's own change");
    expect(itemHistory('Toy 9')).toEqual(['No runs recorded.']);
  });

  it("of a dispatcher is its own commands with the kernel's answers, printed or not (scenario 12, 12/15)", () => {
    const run = record('dispatcher-dispatcher-1', [
      { at: 'T1', command: 'listTasks', args: ['--json'], code: 0, out: ['[…]'] },
      { at: 'T2', command: 'dispatchAgent', args: ['Toy 3.1'], code: 0, out: ['dispatched Toy 3.1'] },
      { at: 'T3', command: 'dispatchAgent', args: ['Toy 3.2'], code: 1, out: ['Toy 3.1 holds the hot file src/registry.ts in toy.'] },
      { at: 'T4', command: 'endDispatch', args: [], code: 1, out: ['Toy 3.2 was never tried'] },
    ]);
    const lines = runHistory(run, 'endDispatch');
    expect(lines.map((l) => l.split(':')[0])).toEqual(['T2', 'T3']);
    expect(lines[1]).toContain('Toy 3.1 holds the hot file');
    expect(runHistory(path.join(root, 'none'), 'endDispatch')).toEqual(['No commands recorded.']);
  });

  it("reaches the judge as history.txt, though the session never showed it (scenario 13, 12/14: a good merge was blocked)", () => {
    const run = mergeRun();
    const seen = path.join(root, 'stdin.txt');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, 'utf8'));\nprocess.stdout.write('VERDICT: pass\\n');\n`);
    const note = path.join(root, 'Toy 1.13.md');
    fs.writeFileSync(note, '# Toy 1.13\n');
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Merge\n');
    const c = parseDoneWhen('## Done when\n- C8 *(judge)* Each entry matches the history.')[0];
    process.env.WST_CLAUDE = fake;
    try {
      const item = { name: 'Toy 1.13', path: note, props: {} } as unknown as Item;
      expect(runJudge(c, { item, stage: 'merge', closer: 'submitMerge', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []).ok).toBe(true);
    } finally {
      delete process.env.WST_CLAUDE;
    }
    const file = path.join(run, 'evidence', 'history.txt');
    expect(fs.readFileSync(seen, 'utf8')).toContain(file);
    expect(fs.readFileSync(file, 'utf8')).toContain("aren't the item's");
    // And the session's whole instructions (scenario 12, 12/15: a judge without them refused a dispatcher for recording a refusal).
    const instructions = path.join(run, 'evidence', 'instructions.md');
    expect(fs.readFileSync(seen, 'utf8')).toContain(instructions);
    expect(fs.readFileSync(instructions, 'utf8')).toBe('# Merge\n');
  });
});

describe("an item's history, for a judge", () => {
  it('names the stage that committed each fix, and gives a restack or a merge none (12/23: a merge of ten was held over a true entry)', () => {
    const w = makeWorld();
    const old = w.git(w.repo, 'rev-parse', 'HEAD');
    const base = w.commit(w.repo, 'b.txt', 'b\n', 'What the item is built on');
    writeItemNote(w, 'Beta 1', { base_commit: base });
    const fix = w.commit(w.repo, 'a.txt', 'a\n', 'A deactivated run shows as Inactive');
    const run = (name: string, start: string, end: string): void => {
      const dir = path.join(process.env.WORKSTATION_TOOLS_STATE!, 'runs', '2026-12-23', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'start.json'), JSON.stringify({ head: start }));
      if (end) fs.writeFileSync(path.join(dir, 'end.json'), JSON.stringify({ at: 'T9', head: end }));
      fs.writeFileSync(path.join(dir, 'wst.jsonl'), JSON.stringify({ at: 'T1', command: 'dispatchAgent', args: [], code: 0, out: [] }));
    };
    run('beta-1-build-1', old, base);
    run('beta-1-breakit-1', base, base);
    run('beta-1-walkthrough-1', base, fix);
    run('beta-1-restack-1', base, fix);
    run('beta-1-merge-1', base, fix);
    run('beta-1-tweaks-1', fix, '');
    const made = (o: { events?: boolean }): string[] => itemHistory('Beta 1', o).filter((l) => l.includes('committed'));
    expect(made({ events: true })).toEqual([expect.stringMatching(/^T9 beta-1-walkthrough-1: this stage committed [0-9a-f]{7,} A deactivated run shows as Inactive$/)]);
    expect(made({})).toEqual([]);
  });
});
