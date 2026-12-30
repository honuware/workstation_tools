// The guard (7.4; Done when C3 and C6): every example guard.md gives is tried here, refused or
// allowed as it says, and the guard refuses everything when it can't read its rules.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadGuardRules } from './definitions.ts';
import type { GuardRule } from './definitions.ts';
import { compileRule, guardCommand, liveSiteAllows, slotPorts } from './guard.ts';
import type { GuardContext } from './guard.ts';
import { guardHook } from './hooks.ts';
import { workflowDir } from './paths.ts';
import { contextOf, GUARD_CASES, PAGES, PORTS, useOwner } from './testing/guard-cases.ts';
import { closeClaim, openClaim } from './claims.ts';
import { makeWorld } from './testing/world.ts';

const rules = loadGuardRules();
const ctx = (command: string, extra: Partial<GuardContext> = {}): GuardContext => ({ command, stage: 'build', item: 'Beta 1', check: '', cwd: '.', ...extra });
/** A stage the rule applies to (a rule for every session is tried in build). */
const stageFor = (r: GuardRule): string => r.appliesTo[0] ?? 'build';

const nobody = process.env.WST_OWNER_CONFIG;
/** The owner of the tests in this block. */
const withOwner = (which: 'first-owner' | 'example', change: Record<string, unknown> = {}): void => {
  beforeAll(() => { useOwner(which, change); });
  afterAll(() => { process.env.WST_OWNER_CONFIG = nobody; });
};

/** The first owner's own guard.md, and the one for any owner, whose examples are for the made-up owner's lists. */
const BOTH = [
  { name: 'guard.md', dir: workflowDir(), examples: 'first-owner', change: {} },
  { name: 'rules\\guard.md', dir: path.join(workflowDir(), 'rules'), examples: 'example', change: { rules: 'general' } },
] as const;

describe.each(BOTH)('every example of $name, rule by rule', ({ dir, examples, change }) => {
  withOwner(examples, change);
  const these = loadGuardRules(dir);
  for (const rule of these.filter((r) => r.id.startsWith('G'))) {
    for (const example of rule.refuses) {
      it(`${rule.id} refuses: ${example}`, () => {
        expect(compileRule(rule, PORTS).test(example), `${rule.id}'s pattern matches`).toBe(true);
        const v = guardCommand(ctx(example, { stage: stageFor(rule) }), these, PORTS, () => PAGES);
        expect(v.allow).toBe(false);
      });
    }
    for (const example of rule.allows) {
      it(`${rule.id} allows: ${example}`, () => {
        expect(compileRule(rule, PORTS).test(example), `${rule.id}'s pattern doesn't match`).toBe(false);
      });
    }
  }
});

// The hostile rules only in break it and explore, the slot's own addresses there, the credit key and wst dev in every
// session, and E1's GETs of the listed public pages, from the live-site check alone.
describe.each(BOTH)("the stages and the live-site check, with $name and the first owner's lists", ({ dir, change }) => {
  withOwner('first-owner', change);
  const these = loadGuardRules(dir);
  it.each(GUARD_CASES)('$stage $check: $command -> "$rule"', (c) => {
    const v = guardCommand(contextOf(c), these, PORTS, () => PAGES);
    expect([v.rule, v.allow]).toEqual([c.rule, !c.rule]);
  });
});

describe('it fails closed', () => {
  it("refuses everything when guard.md can't be read", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-noguard-'));
    process.env.WST_WORKFLOW_DIR = empty;
    try {
      const v = guardCommand(ctx('git status'), undefined, PORTS);
      expect(v.allow).toBe(false);
      expect(v.reason).toMatch(/can't read its rules/);
    } finally {
      delete process.env.WST_WORKFLOW_DIR;
    }
  });

  it("refuses everything when a pattern doesn't compile, or has a placeholder it can't fill", () => {
    const broken: GuardRule = { id: 'G99', title: 'broken', pattern: '(unclosed', appliesTo: [], refuses: [], allows: [], line: 1 };
    expect(guardCommand(ctx('git status'), [broken], PORTS).allow).toBe(false);
    const unknown: GuardRule = { ...broken, pattern: 'x{database}' };
    expect(guardCommand(ctx('git status'), [unknown], PORTS).allow).toBe(false);
  });

  it("refuses everything when the slot's stream.json can't be read", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-stream-'));
    fs.writeFileSync(path.join(dir, 'stream.json'), '{ not json');
    const v = guardCommand(ctx('git status', { cwd: dir }), rules);
    expect(v.allow).toBe(false);
    expect(v.rule).toBe('stream.json');
  });

  it('with no stream.json, mail and the hostile web rules match nothing they could allow', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-nostream-'));
    expect(guardCommand(ctx('git status', { cwd: dir }), rules).allow).toBe(true);
    expect(guardCommand(ctx('curl http://localhost:4310/', { cwd: dir, stage: 'breakit' }), rules).rule).toBe('G21');
    expect(guardCommand(ctx('curl smtp://localhost:21125 --mail-from a', { cwd: dir }), rules).rule).toBe('G20');
  });

  it("fills the slot's ports from its stream.json and the repo note", () => {
    makeWorld();
    const slot = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-slot-'));
    fs.writeFileSync(path.join(slot, 'stream.json'), JSON.stringify({ slot: 'a', repo: 'app', server: { port: 18180 }, ui: { port: 4210, walkthroughPort: 4310 } }));
    fs.mkdirSync(path.join(slot, 'src'));
    const ports = slotPorts(path.join(slot, 'src'));
    expect(ports.mailpit_port).toBe('21125');
    expect(ports.slot_ports.split('|').sort()).toEqual(['18180', '21125', '28125', '4210', '4310']);
  });
});

describe('E1, the live-site check', () => {
  it('is only the four conditions', () => {
    expect(liveSiteAllows(ctx('curl https://www.knottyyoga.com/', { item: '', stage: '', check: 'live-site' }), PAGES)).toBe(true);
    expect(liveSiteAllows(ctx('curl https://www.knottyyoga.com/', { item: '', stage: '', check: 'live-site' }), [])).toBe(false);
  });
});

describe('the hook', () => {
  it('records every verdict and exits 2 with the reason on stderr for a refusal', () => {
    const w = makeWorld();
    const input = (command: string): string => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: w.root });
    expect(guardHook(input('git status')).code).toBe(0);
    const refused = guardHook(input('git push origin master'));
    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(/G1/);
    const records = fs.readFileSync(path.join(w.state, 'hooks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(records.map((r) => [r.allow, r.rule])).toEqual([[true, ''], [false, 'G1']]);
  });

  it('refuses everything to a session whose claim is over: another worker may have its branch by now', () => {
    const w = makeWorld();
    const claim = openClaim({ worker: 'this-pc', item: 'Beta 1', stage: 'build', run: 'x', slot: 'a' }, 15);
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: w.root });
    process.env.WST_CLAIM = String(claim.number);
    try {
      expect(guardHook(input).code).toBe(0);
      closeClaim(claim, 'taken-back', "this-pc wasn't heard from");
      expect(guardHook(input)).toMatchObject({ code: 2, stderr: expect.stringMatching(/^Claim 1 .* is over: this-pc wasn't heard from\..* Stop here\.$/) });
      expect(JSON.parse(fs.readFileSync(path.join(w.state, 'hooks.jsonl'), 'utf8').trim().split('\n').at(-1)!)).toMatchObject({ allow: false, rule: 'claim' });
    } finally {
      delete process.env.WST_CLAIM;
    }
  });

  it("refuses when it can't read its input", () => {
    makeWorld();
    expect(guardHook('not json').code).toBe(2);
  });
});
