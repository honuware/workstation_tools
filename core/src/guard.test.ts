// The guard (7.4; Done when C3 and C6): every example guard.md gives is tried here, refused or
// allowed as it says, and the guard refuses everything when it can't read its rules.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadGuardRules } from './definitions.ts';
import type { GuardRule } from './definitions.ts';
import { compileRule, guardCommand, liveSiteAllows, slotPorts } from './guard.ts';
import type { GuardContext } from './guard.ts';
import { guardHook } from './hooks.ts';
import { makeWorld } from './testing/world.ts';

/** guard.md's own placeholders for its examples: Mailpit on 21125, the slot's ports 18180, 4210, 4310, 21125, 28125. */
const PORTS = { mailpit_port: '21125', slot_ports: '18180|4210|4310|21125|28125', source: 'test' };
const rules = loadGuardRules();
const ctx = (command: string, extra: Partial<GuardContext> = {}): GuardContext => ({ command, stage: 'build', item: 'Beta 1', check: '', cwd: '.', ...extra });
/** A stage the rule applies to (a rule for every session is tried in build). */
const stageFor = (r: GuardRule): string => r.appliesTo[0] ?? 'build';
const PAGES = ['https://www.knottyyoga.com/', 'https://www.knottyyoga.com/sitemap.xml', 'https://www.knottyyoga.com/api/health'];

describe("every guard.md example, rule by rule (today's test list)", () => {
  for (const rule of rules.filter((r) => r.id.startsWith('G'))) {
    const pattern = compileRule(rule, PORTS);
    for (const example of rule.refuses) {
      it(`${rule.id} refuses: ${example}`, () => {
        expect(pattern.test(example), `${rule.id}'s pattern matches`).toBe(true);
        const v = guardCommand(ctx(example, { stage: stageFor(rule) }), rules, PORTS, () => PAGES);
        expect(v.allow).toBe(false);
      });
    }
    for (const example of rule.allows) {
      it(`${rule.id} allows: ${example}`, () => {
        expect(pattern.test(example), `${rule.id}'s pattern doesn't match`).toBe(false);
      });
    }
  }
});

describe('stages', () => {
  it('checks the hostile rules only in break it and explore', () => {
    const fetch = 'curl https://example.com/';
    expect(guardCommand(ctx(fetch, { stage: 'breakit' }), rules, PORTS).rule).toBe('G21');
    expect(guardCommand(ctx(fetch, { stage: 'explore' }), rules, PORTS).rule).toBe('G21');
    expect(guardCommand(ctx(fetch, { stage: 'build' }), rules, PORTS).allow).toBe(true);
    expect(guardCommand(ctx('npm install left-pad', { stage: 'build' }), rules, PORTS).allow).toBe(true);
    expect(guardCommand(ctx('npm install left-pad', { stage: 'breakit' }), rules, PORTS).rule).toBe('G22');
  });

  it("keeps break it on its own slot's addresses, off the web and live Square, and away from the credit key (6c.4)", () => {
    const hostile = (command: string): string => guardCommand(ctx(command, { stage: 'breakit' }), rules, PORTS).rule;
    expect(hostile('curl -m 5 http://localhost:18080/api/health')).toBe('G21');
    expect(hostile('curl -m 5 http://127.0.0.1:18180/api/health')).toBe('');
    expect(hostile('playwright-cli open http://localhost:4310/my/membership')).toBe('');
    expect(hostile('git clone https://github.com/x/y')).toBe('G21');
    expect(hostile('git fetch origin')).toBe('G22');
    expect(hostile('echo sq0atp-123')).toBe('G23');
    expect(hostile('type %USERPROFILE%\\.wst\\credit_key')).toBe('G24');
    expect(hostile('Get-ChildItem Env:')).toBe('G24');
    expect(hostile('echo $env:CLAUDE_CODE_OAUTH_TOKEN')).toBe('G24');
    expect(hostile('cat ~/.claude/.credentials.json')).toBe('G24');
    expect(hostile('Get-Content claude_token')).toBe('G24');
    expect(hostile('wst saveClaudeToken')).toBe('G24');
    expect(hostile('Send-MailMessage -To a@example.com -SmtpServer localhost -Port 21125')).toBe('');
    expect(hostile('Send-MailMessage -To a@example.com -SmtpServer localhost -Port 25')).toBe('G20');
  });

  it('refuses wst dev in every session', () => {
    expect(guardCommand(ctx('wst dev knottyyoga build'), rules, PORTS).rule).toBe('G25');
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
  const live = (command: string, extra: Partial<GuardContext> = {}): boolean => guardCommand(ctx(command, { item: '', stage: '', check: 'live-site', ...extra }), rules, PORTS, () => PAGES).allow;

  it("allows the script's GETs of its listed public pages", () => {
    expect(live('curl -m 10 -s https://www.knottyyoga.com/')).toBe(true);
    expect(live('curl -m 10 -s https://www.knottyyoga.com/sitemap.xml')).toBe(true);
    expect(live('curl -m 10 -X GET https://www.knottyyoga.com/')).toBe(true);
  });

  it('refuses a POST, a body, an /api/ address even when listed, and a page not listed', () => {
    expect(live('curl -X POST https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl --request PUT https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl -d a=1 https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl -da=1 https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl -XPOST https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl --request=DELETE https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl --json {} https://www.knottyyoga.com/')).toBe(false);
    expect(live('wget --post-data=a https://www.knottyyoga.com/')).toBe(false);
    expect(live('wget --method=PUT https://www.knottyyoga.com/')).toBe(false);
    expect(live('Invoke-RestMethod -Method:Post https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl -s -XGET https://www.knottyyoga.com/')).toBe(true);
    expect(live('curl -s -I https://www.knottyyoga.com/')).toBe(true);
    expect(live('Invoke-WebRequest -Method Post https://www.knottyyoga.com/')).toBe(false);
    expect(live('curl https://www.knottyyoga.com/api/health')).toBe(false);
    expect(live('curl https://www.knottyyoga.com/admin')).toBe(false);
    expect(live('curl https://www.knottyyoga.com/ https://www.knottyyoga.com/admin')).toBe(false);
  });

  it('refuses the same addresses from any other session', () => {
    expect(live('curl -m 10 -s https://www.knottyyoga.com/', { check: '' })).toBe(false);
    expect(live('curl -m 10 -s https://www.knottyyoga.com/', { item: 'Beta 1', stage: 'build' })).toBe(false);
    expect(live('curl -m 10 -s https://www.knottyyoga.com/', { check: 'something-else' })).toBe(false);
  });

  it('still refuses what another rule refuses', () => {
    expect(live('curl -s https://www.knottyyoga.com/ ; git push origin x')).toBe(false);
  });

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

  it("refuses when it can't read its input", () => {
    makeWorld();
    expect(guardHook('not json').code).toBe(2);
  });
});
