// The kernel reads the real workflow folder: these check it reads it as the Markdown says.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLOUD_LETTERS } from './cloud.ts';
import { budget, checkWrite, loadGuardRules, loadState, loadWorkflow } from './definitions.ts';
import { removeRule } from './eval/rules.ts';
import { SLOT_LETTERS } from './items.ts';
import { checkWorkflowRules } from './rules.ts';
import { CHECKS, DEFERRED_CHECKS } from './checks.ts';
import { COMMAND_NAMES, DEFERRED } from './wst.ts';
import { compareTransitions, T, tellsFor } from './transitions.ts';
import { workflowDir } from './paths.ts';

describe('Workflow.md', () => {
  const w = loadWorkflow();

  it('has every stage with its closer, model and slot', () => {
    // Which model is Mason's to change from one day to the next: a full ID, never an alias.
    expect(w.stages.get('build')).toMatchObject({ closer: 'requestReview', model: expect.stringMatching(/^claude-[a-z]+-\d/), needsSlot: true, maxTurns: 300 });
    expect(w.stages.get('ci')).toMatchObject({ closer: 'submitCi', needsSlot: false });
    expect(w.sessions.get('judge')).toMatchObject({ model: 'claude-haiku-5-5', prompt: 'judge' });
    expect(w.closers.get('submitMerge')?.stage).toBe('merge');
  });

  it('has the budgets as whole numbers', () => {
    expect(budget(w, 'attempts')).toBe(3);
    expect(budget(w, 'review_rounds')).toBe(4);
    expect(budget(w, 'judge_sendbacks')).toBe(3);
    expect(budget(w, 'findings_items_tonight')).toBe(10);
    expect(() => budget(w, 'no_such_budget')).toThrow(/no whole-number limit/);
  });

  it("has each finding kind's priority", () => {
    expect(w.findingPriority.get('security')).toBe('1 Urgent');
    expect(w.findingPriority.get('bug')).toBe('1 Urgent');
    expect(w.findingPriority.get('dead end')).toBe('4 Low');
    expect(w.findingPriority.get('feature request')).toBe('3 Normal');
  });

  it("and the kernel's transitions are the same table, cell for cell", () => {
    expect(compareTransitions(w)).toEqual({ onlyInCode: [], onlyInMarkdown: [] });
    expect(Object.keys(T).length).toBe(w.transitions.length);
    expect(tellsFor(w, 'ciGreen')).toEqual(['{item} merged and pushed: {short_commit}.']);
  });

  it('a table the kernel cannot read stops it, naming the line', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-workflow-'));
    const text = fs.readFileSync(path.join(workflowDir(), 'Workflow.md'), 'utf8').replace('| Stage | Model | Effort |', '| Stage | Effort | Model |');
    fs.writeFileSync(path.join(dir, 'Workflow.md'), text);
    expect(() => loadWorkflow(dir)).toThrow(/Workflow\.md:\d+: the "Stages" table's columns/);
  });
});

describe('state.md', () => {
  const s = loadState();
  const stages = new Set(loadWorkflow().stages.keys());

  it('knows each property, its owner and its values', () => {
    expect(s.item.get('status')).toMatchObject({ owner: 'kernel' });
    expect(s.item.get('status')?.values).toContain('waiting-batch');
    expect(s.item.get('signed_off')).toMatchObject({ owner: 'owner' });
    expect(s.item.get('attempts')).toMatchObject({ wholeNumber: true });
    expect(s.finding.get('fingerprint')).toMatchObject({ owner: 'recordFinding' });
    expect(s.sections.find((x) => x.section === 'Review findings')?.stages).toContain('review');
  });

  it('refuses a write of an unknown property, a value not allowed, or by the wrong owner', () => {
    expect(() => checkWrite(s.item, { status: 'active', attempts: 1 }, 'kernel', stages)).not.toThrow();
    expect(() => checkWrite(s.item, { colour: 'red' }, 'kernel', stages)).toThrow(/colour/);
    expect(() => checkWrite(s.item, { status: 'nearly-done' }, 'kernel', stages)).toThrow(/nearly-done/);
    expect(() => checkWrite(s.item, { attempts: 'three' }, 'kernel', stages)).toThrow(/attempts/);
    expect(() => checkWrite(s.item, { stage: 'lunch' }, 'kernel', stages)).toThrow(/lunch/);
    expect(() => checkWrite(s.item, { signed_off: true }, 'kernel', stages)).toThrow(/signed_off/);
    expect(() => checkWrite(s.item, { signed_off: false }, 'kernel', stages, ['owner'])).not.toThrow();
    expect(() => checkWrite(s.item, { status: 'active' }, 'stage', stages)).toThrow(/status/);
  });
});

describe('guard.md', () => {
  it('has G1 to G27 with patterns and examples, and E1', () => {
    const rules = loadGuardRules();
    expect(rules.filter((r) => r.id.startsWith('G')).map((r) => r.id)).toEqual(Array.from({ length: 27 }, (_, i) => `G${i + 1}`));
    for (const r of rules.filter((x) => x.id.startsWith('G'))) {
      expect(r.pattern, r.id).not.toBe('');
      expect(r.refuses.length, `${r.id} has refusal examples`).toBeGreaterThan(0);
      expect(r.allows.length, `${r.id} has allowed examples`).toBeGreaterThan(0);
    }
    expect(rules.find((r) => r.id === 'G21')?.appliesTo).toEqual(['breakit', 'explore']);
    expect(rules.some((r) => r.id === 'E1')).toBe(true);
  });
});

describe('the rule test', () => {
  it('passes on the workflow as it is: every rule has a check, every criterion is in the grammar and runs what exists', () => {
    const r = checkWorkflowRules(undefined, { checks: Object.keys(CHECKS), deferred: DEFERRED_CHECKS, commands: [...COMMAND_NAMES(), ...Object.keys(DEFERRED)] });
    expect(r.problems).toEqual([]);
    expect(r.files).toBeGreaterThan(50);
  });

  it("reports a rule that's in guard.md and not in the one for any owner, and one that can't be read there", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-rules-'));
    fs.cpSync(workflowDir(), dir, { recursive: true });
    const problems = (): string => checkWorkflowRules(dir, { checks: Object.keys(CHECKS), deferred: DEFERRED_CHECKS, commands: [...COMMAND_NAMES(), ...Object.keys(DEFERRED)] }).problems.join('\n');
    const file = path.join(dir, 'rules', 'guard.md');
    removeRule(dir, 'G18');
    fs.copyFileSync(path.join(workflowDir(), 'guard.md'), path.join(dir, 'guard.md'));
    expect(problems()).toMatch(/rules\/guard\.md has no G18, which guard\.md has/);
    fs.writeFileSync(file, '# Guard\n');
    expect(problems()).toMatch(/rules\/guard\.md: /);
  });

  it('reports a rule without a check, a criterion out of the grammar, and a check that does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-rules-'));
    fs.writeFileSync(path.join(dir, 'Workflow.md'), '# W\n\n## Placeholders\n\n| `{item}` | x |\n');
    fs.mkdirSync(path.join(dir, 'prompts'));
    fs.writeFileSync(path.join(dir, 'prompts', 'build.md'), [
      '# Build {item}',
      '- **build.R1 Do it.**',
      '- **build.R2 Cite.** *(check: command C9)*',
      '## Done when',
      '- C1 *(command)* Every file is tidy.',
      '- C2 *(command)* `wst check sparkle`',
      '- C3 *(trace, must)* a vague feeling',
      '- C4 *(command)* `rm -rf x`',
      '',
    ].join('\n'));
    const problems = checkWorkflowRules(dir, { checks: ['run'], deferred: {}, commands: ['check'] }).problems.join('\n');
    expect(problems).toMatch(/build\.md:2 rule without a check/);
    expect(problems).toMatch(/cites C9, which its Done when doesn't have/);
    expect(problems).toMatch(/C1 isn't in the grammar/);
    expect(problems).toMatch(/`wst check sparkle`, which doesn't exist/);
    expect(problems).toMatch(/C3 isn't in the grammar/);
    expect(problems).toMatch(/C4 runs `rm`; a criterion runs git or wst only/);
  });
});

describe('state.md', () => {
  it("allows every slot letter: this machine's, the merges' and each cloud host's", () => {
    const { item } = loadState();
    // 12/22/2026: the list stopped at j, then at m, and the hosts' slots after it were refused every item.
    for (const slot of [...SLOT_LETTERS, ...CLOUD_LETTERS]) {
      expect(() => checkWrite(item, { slot }, 'kernel', new Set())).not.toThrow();
    }
    expect(() => checkWrite(item, { slot: 'aa' }, 'kernel', new Set())).toThrow(/isn't allowed/);
  });
});
