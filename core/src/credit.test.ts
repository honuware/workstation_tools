// The month's credit (8.2, Workflow.md § The credit) and who pays for a session (8.1): Done when C5's
// money parts. The real Workflow.md has no renewal day until Mason links the Console organization, so
// these tests run on a copy of the workflow folder with one set.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { addSpend, creditSettings, creditView, daysLeft, mayStart, monthBounds, readLedger } from './credit.ts';
import type { Spend } from './credit.ts';
import { loadWorkflow } from './definitions.ts';
import { readStatus, writeStatus } from './items.ts';
import { newRunFolder } from './kernel.ts';
import { payment, readSessionRecord, startSession } from './sessions.ts';
import { creditWorld, makeWorld, TEST_CREDIT_KEY as KEY } from './testing/world.ts';
import type { World } from './testing/world.ts';

afterEach(() => {
  delete process.env.WST_WORKFLOW_DIR;
  delete process.env.WST_NOW;
});

const at = (s: string): Date => new Date(s);
const spend = (when: string, share: Spend['share'], usd: number, item = ''): Spend => ({ at: when, share, usd, what: 'test', item });

describe('the real Workflow.md', () => {
  it("shares out exactly the month's amount", () => {
    const s = creditSettings(path.join(import.meta.dirname, '..', '..', 'workflow'));
    expect(s.amount).toBeGreaterThan(0);
    expect(Object.values(s.shares).reduce((a, b) => a + b, 0)).toBe(s.amount);
  });
});

describe('the month', () => {
  it('runs from the renewal day to the next, and counts today among the days left', () => {
    const { start, renews } = monthBounds(at('2026-12-10T12:00:00'), 1);
    expect([start.getDate(), start.getMonth(), renews.getMonth(), renews.getFullYear()]).toEqual([1, 11, 0, 2027]);
    expect(daysLeft(at('2026-12-10T12:00:00'), renews)).toBe(22);
    expect(daysLeft(at('2026-12-31T23:00:00'), renews)).toBe(1);
    // A renewal day past the month's end falls on its last day.
    expect(monthBounds(at('2027-02-15T12:00:00'), 31).renews.getDate()).toBe(28);
  });

  it('has no credit without a renewal day or without the key file', () => {
    makeWorld();
    expect(creditView(at('2026-12-10T12:00:00')).state).toBe('none');
    expect(mayStart('items', 1, at('2026-12-10T12:00:00')).ok).toBe(false);
    creditWorld();
    fs.rmSync(creditSettings().keyFile);
    expect(creditView(at('2026-12-10T12:00:00')).why).toMatch(/no credit key file/);
  });
});

describe('catch-up pacing (P2)', () => {
  it("on the 10th, with none of explore spent, today's allowance is the whole share divided by the days left", () => {
    creditWorld();
    const s = creditSettings();
    const v = creditView(at('2026-12-10T12:00:00'), s, []);
    expect(v.daysLeft).toBe(22);
    expect(v.allowance.explore).toBeCloseTo(30 / 22, 4);
    expect(v.allowance.items).toBeCloseTo(60 / 22, 4);
    expect(v.state).toBe('ok');
  });

  it("money not spent before today raises today's allowance; today's own spend doesn't change it", () => {
    creditWorld();
    const ledger = [spend('2026-12-03T23:00:00', 'explore', 8), spend('2026-12-10T01:00:00', 'explore', 1.2)];
    const v = creditView(at('2026-12-10T12:00:00'), creditSettings(), ledger);
    expect(v.allowance.explore).toBeCloseTo((30 - 8) / 22, 4);
    expect(v.spentToday.explore).toBeCloseTo(1.2, 4);
  });

  it("with today's explore allowance used up, no explore run starts, and per-item checks still do", () => {
    creditWorld();
    const today = at('2026-12-10T23:00:00');
    const ledger = [spend('2026-12-10T22:10:00', 'explore', 1.4)];
    const s = creditSettings();
    expect(mayStart('explore', 1.5, today, s, ledger)).toMatchObject({ ok: false, why: expect.stringMatching(/explore allowance/) });
    expect(mayStart('items', 1, today, s, ledger).ok).toBe(true);
  });
});

describe('the step-down (P3)', () => {
  it('steps down only when the per-item allowance cannot cover the expected checks', () => {
    creditWorld();
    const s = creditSettings();
    // Two items a day expected before there's data; 60 / 22 ≈ 2.73 covers 2 × 1.00: step 0.
    expect(creditView(at('2026-12-10T12:00:00'), s, []).step).toBe(0);
    // 40 spent earlier on items, over 4 items a day last week: (60 − 40) / 22 ≈ 0.91 a day for 4 items → step 3 (0.30 × 4 = 1.2 > 0.91, so the last step).
    const ledger: Spend[] = [];
    for (let d = 3; d <= 9; d++) for (let i = 0; i < 4; i++) ledger.push(spend(`2026-12-0${d}T10:0${i}:00`, 'items', 40 / 28, `Item ${d}-${i}`));
    const v = creditView(at('2026-12-10T12:00:00'), s, ledger);
    expect(v.expectedItems).toBe(4);
    expect(v.step).toBe(3);
    expect(v.state).toBe('stepped-down');
    // In the last seven days pacing stops: step 0 whatever the spend.
    expect(creditView(at('2026-12-27T12:00:00'), s, ledger).step).toBe(0);
  });
});

describe('the last seven days (P4, P5)', () => {
  it('on the 26th explore runs down to the per-item reserve, and the kept-back 5 USD is spendable', () => {
    creditWorld();
    const s = creditSettings();
    const ledger: Spend[] = [spend('2026-12-05T10:00:00', 'items', 43, 'Old'), spend('2026-12-05T23:00:00', 'explore', 30), spend('2026-12-05T09:00:00', 'daily', 3)];
    // The per-item checks spent 1 USD a day over the last seven days: the reserve is 1 × the 6 days left.
    for (let d = 19; d <= 25; d++) ledger.push(spend(`2026-12-${d}T10:00:00`, 'items', 1, `Item ${d}`));
    const now = at('2026-12-26T23:00:00');
    const v = creditView(now, s, ledger);
    expect(v.daysLeft).toBe(6);
    expect(v.lastDays).toBe(true);
    expect(v.reserve).toBeCloseTo(6, 4);
    // Left of per-item, explore and kept back: 60 + 30 + 5 − 50 − 30 = 15, the kept-back 5 among it.
    expect(v.allowance.items).toBeCloseTo(15, 4);
    expect(v.allowance.explore).toBeCloseTo(15 - 6, 4);
    // Explore has spent its whole share, yet runs: it may spend down to the reserve.
    expect(mayStart('explore', 1.5, now, s, ledger).ok).toBe(true);
    ledger.push(spend('2026-12-26T22:00:00', 'explore', 9));
    expect(mayStart('explore', 1.5, now, s, ledger)).toMatchObject({ ok: false, why: expect.stringMatching(/reserve|allowance/) });
    // The per-item checks still have the reserve.
    expect(mayStart('items', 1, now, s, ledger).ok).toBe(true);
  });

  it('puts a per-item cost past its share into the kept-back money before the last days', () => {
    creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    fs.writeFileSync(path.join(process.env.WORKSTATION_TOOLS_STATE!, 'credit.jsonl'), JSON.stringify(spend('2026-12-05T10:00:00', 'items', 59.5)) + '\n');
    addSpend('items', 1, 'screenshots batch', 'Beta 1', at('2026-12-10T12:00:00'));
    expect(readLedger().pop()).toMatchObject({ share: 'kept', usd: 1, item: 'Beta 1' });
    expect(String(readStatus().credit_spent_kept)).toBe('1');
    expect(String(readStatus().credit_month)).toBe('2026-12');
  });
});

describe('spent (P6, P7)', () => {
  it('starts no credit session once the month is spent, and still starts a plan session', () => {
    creditWorld();
    process.env.WST_NOW = '2026-12-20T12:00:00';
    fs.writeFileSync(path.join(process.env.WORKSTATION_TOOLS_STATE!, 'credit.jsonl'), JSON.stringify(spend('2026-12-15T10:00:00', 'items', 100.2)) + '\n');
    const workflow = loadWorkflow();
    expect(creditView().state).toBe('spent');
    // Triage pays with the credit (explore did until 12/21, when it moved to the plan until 1/3/2027).
    expect(() => payment(workflow.stages.get('triage')!, {}, false)).toThrow(/the month's 100 USD is spent; it renews 2027-01-01/);
    // A session that isn't an item's stage falls back to the plan.
    expect(payment(workflow.sessions.get('summary')!, {}, true)).toMatchObject({ paidWith: 'plan' });
    const build = payment(workflow.stages.get('build')!, { ANTHROPIC_API_KEY: 'leaked' }, false);
    // No session updates Claude Code under the others.
    expect(build.env.DISABLE_AUTOUPDATER).toBe('1');
    expect(build.paidWith).toBe('plan');
    expect(build.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("refuses a cap bigger than what the month has left", () => {
    creditWorld();
    const ledger = [spend('2026-12-05T10:00:00', 'explore', 30), spend('2026-12-06T10:00:00', 'items', 59.9), spend('2026-12-07T10:00:00', 'kept', 5), spend('2026-12-07T10:00:00', 'daily', 4.9)];
    expect(mayStart('daily', 0.25, at('2026-12-10T12:00:00'), creditSettings(), ledger)).toMatchObject({ ok: false, why: expect.stringMatching(/more than the month has left/) });
  });
});

describe("a session's environment (8.1, Pays with)", () => {
  /**
   * A stand-in claude that writes what it was given: whether its environment has the key, what a
   * shell it starts sees, its arguments, and (as Claude Code does) the key its settings' apiKeyHelper prints.
   */
  function fakeClaude(w: World): string {
    const file = path.join(w.root, 'fake-claude.mjs');
    fs.writeFileSync(file, [
      "import fs from 'node:fs';",
      "import { execSync } from 'node:child_process';",
      "if (process.argv.includes('--version')) { process.stdout.write('9.9.9 (fake claude)\\n'); process.exit(0); }",
      "const out = process.env.FAKE_CLAUDE_OUT;",
      "const args = process.argv.slice(2);",
      "const settings = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));",
      "const helperKey = settings.apiKeyHelper ? execSync(settings.apiKeyHelper, { encoding: 'utf8' }).trim() : null;",
      "const child = execSync(`\"${process.execPath}\" -e \"process.stdout.write(process.env.ANTHROPIC_API_KEY ?? 'none')\"`, { encoding: 'utf8' });",
      "fs.appendFileSync(out, JSON.stringify({ key: process.env.ANTHROPIC_API_KEY ?? null, token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, helperKey, child, args, stage: process.env.WST_STAGE ?? '' }) + '\\n');",
      "if (process.env.FAKE_LIMIT) fs.writeFileSync(process.env.WST_RUN + '/usage-limit.json', JSON.stringify({ until: '2026-12-10T15:00:00' }));",
      "if (process.env.FAKE_REFUSED) { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, total_cost_usd: 0, api_error: 'usage_limit_reached', result: \"You've hit your weekly limit · resets Dec 19, 11am (America/Los_Angeles)\" }) + '\\n'); process.exit(1); }",
      "if (!process.env.FAKE_NO_RESULT) process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.05, result: 'done' }) + '\\n');",
    ].join('\n'));
    process.env.WST_CLAUDE = file;
    process.env.FAKE_CLAUDE_OUT = path.join(w.root, 'claude-calls.jsonl');
    return process.env.FAKE_CLAUDE_OUT;
  }

  afterEach(() => {
    delete process.env.WST_CLAUDE;
    delete process.env.FAKE_CLAUDE_OUT;
    delete process.env.FAKE_LIMIT;
    delete process.env.FAKE_NO_RESULT;
    delete process.env.FAKE_REFUSED;
  });

  it('records the usage limit when claude is refused at its first request, which no StopFailure hook reports (12/17)', () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-17T18:22:00';
    fakeClaude(w);
    process.env.FAKE_REFUSED = '1';
    const run = newRunFolder('dispatcher', 'dispatcher');
    startSession({ item: null, stage: 'summary', run, cwd: w.root, wait: true });
    expect(String(readStatus().usage_limit_until)).toBe('2026-12-17T19:22:00');
    expect(JSON.parse(fs.readFileSync(path.join(run, 'end.json'), 'utf8'))).toMatchObject({ interrupted: true, reason: 'stopped by the usage limit (until 2026-12-17T19:22:00)' });
  });

  it("gives a credit session the key through apiKeyHelper only, a plan session none, and counts the credit session's spend", () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    const out = fakeClaude(w);
    process.env.ANTHROPIC_API_KEY = 'from-masons-shell';
    try {
      const summary = newRunFolder('summary', 'summary');
      startSession({ item: null, stage: 'summary', run: summary, cwd: w.root, wait: true });
      const dispatcher = newRunFolder('dispatcher', 'dispatcher');
      startSession({ item: null, stage: 'dispatcher', run: dispatcher, cwd: w.root, wait: true, dryRun: true });
      const calls = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      // The credit session's claude gets the key from its helper; no environment has it, so nothing it starts does.
      expect(calls[0].helperKey).toBe(KEY);
      expect(calls[0].key).toBeNull();
      expect(calls[0].child).toBe('none');
      expect(calls[1].helperKey).toBeNull();
      expect(calls[1].key).toBeNull();
      expect(calls[1].child).toBe('none');
      // The session's command keeps the stage's own settings; the run's credit-settings.json names the helper, not the key.
      const creditSettingsFile = path.join(summary, 'credit-settings.json');
      expect(calls[0].args[calls[0].args.indexOf('--settings') + 1]).toBe(creditSettingsFile);
      expect(JSON.parse(fs.readFileSync(creditSettingsFile, 'utf8')).apiKeyHelper).toMatch(/wst\.ts" creditKey$/);
      expect(fs.existsSync(path.join(dispatcher, 'credit-settings.json'))).toBe(false);
      expect(calls[0].args).toEqual(expect.arrayContaining(['--setting-sources', 'local', '--strict-mcp-config', '--model', 'claude-haiku-5-5']));
      // The key is in no record the run keeps.
      for (const run of [summary, dispatcher]) {
        for (const f of fs.readdirSync(run)) expect(fs.readFileSync(path.join(run, f), 'utf8'), f).not.toContain(KEY);
        expect(readSessionRecord(run)?.args.join(' ')).not.toContain(KEY);
      }
      expect(JSON.parse(fs.readFileSync(path.join(summary, 'end.json'), 'utf8'))).toMatchObject({ paidWith: 'credit', spend: 0.05 });
      expect(JSON.parse(fs.readFileSync(path.join(dispatcher, 'end.json'), 'utf8'))).toMatchObject({ paidWith: 'plan' });
      expect(readLedger()).toEqual([expect.objectContaining({ share: 'daily', usd: 0.05, what: 'summary session' })]);
      // No token file: the plan session keeps whatever sign-in it had.
      expect(calls[1].token).toBe(process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it("starts every session with settings made from owner.config once the general rules are on", () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    const out = fakeClaude(w);
    const file = path.join(w.state, 'owner.config');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), rules: 'general' }));
    const runs = (['summary', 'dispatcher'] as const).map((stage) => {
      const run = newRunFolder(stage, stage);
      startSession({ item: null, stage, run, cwd: w.root, wait: true, dryRun: stage === 'dispatcher' });
      return run;
    });
    const used = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => { const { args } = JSON.parse(l); return args[args.indexOf('--settings') + 1] as string; });
    expect(used).toEqual([path.join(runs[0], 'credit-settings.json'), path.join(runs[1], 'settings.json')]);
    const secret = JSON.parse(fs.readFileSync(file, 'utf8')).never_touch.files[0].split('\\').pop();
    for (const f of used) expect(JSON.parse(fs.readFileSync(f, 'utf8')).permissions.deny.join(), f).toContain(`${secret})`);
    expect(JSON.parse(fs.readFileSync(path.join(runs[1], 'command.json'), 'utf8')).settings).toBe(used[1]);
  });

  it("gives a plan session the saved setup-token, and a credit session none (10.3)", () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    const out = fakeClaude(w);
    const TOKEN = 'sk-ant-oat01-test-token-0123456789';
    // As copied from a narrow terminal: wrapped, with a trailing newline.
    fs.writeFileSync(w.env.WST_CLAUDE_TOKEN_FILE, `${TOKEN.slice(0, 15)}\r\n${TOKEN.slice(15)}\r\n`);
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'from-masons-shell';
    try {
      const summary = newRunFolder('summary', 'summary');
      startSession({ item: null, stage: 'summary', run: summary, cwd: w.root, wait: true });
      const dispatcher = newRunFolder('dispatcher', 'dispatcher');
      startSession({ item: null, stage: 'dispatcher', run: dispatcher, cwd: w.root, wait: true, dryRun: true });
      const calls = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(calls[0].token).toBeNull();
      expect(calls[1].token).toBe(TOKEN);
      for (const run of [summary, dispatcher]) {
        for (const f of fs.readdirSync(run)) expect(fs.readFileSync(path.join(run, f), 'utf8'), f).not.toContain(TOKEN);
      }
      // An item's stage that pays with the plan gets it too.
      expect(payment(loadWorkflow().stages.get('build')!, {}, false).env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
      // Something else saved from the clipboard: claude would refuse it, so the saved sign-in is kept, and the record says why.
      fs.writeFileSync(w.env.WST_CLAUDE_TOKEN_FILE, 'https://github.com/login/device#ABCD-1234\r\n');
      const kept = payment(loadWorkflow().stages.get('build')!, {}, false);
      expect(kept.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(kept).toMatchObject({ paidWith: 'plan', why: expect.stringMatching(/claude_token isn't a setup-token/) });

      // wst saveClaudeToken: a wrapped paste is saved whole; anything else saves nothing; neither is echoed.
      const save = (input: string, ...args: string[]) => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', path.join(import.meta.dirname, 'wst.ts'), 'saveClaudeToken', ...args], { input, encoding: 'utf8', env: process.env });
      fs.rmSync(w.env.WST_CLAUDE_TOKEN_FILE);
      const refused = save('https://github.com/login/device#ABCD-1234\n');
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/isn't a setup-token .*nothing was saved/);
      expect(fs.existsSync(w.env.WST_CLAUDE_TOKEN_FILE)).toBe(false);
      const saved = save(`${TOKEN.slice(0, 20)}\r\n${TOKEN.slice(20)}\r\n`);
      expect(saved.status).toBe(0);
      expect(saved.stdout + saved.stderr).not.toContain(TOKEN.slice(13));
      expect(fs.readFileSync(w.env.WST_CLAUDE_TOKEN_FILE, 'utf8')).toBe(TOKEN);
      // From a file pasted into Notepad: saved, and the file deleted.
      fs.rmSync(w.env.WST_CLAUDE_TOKEN_FILE);
      const pasted = path.join(w.root, 'token.txt');
      fs.writeFileSync(pasted, `﻿${TOKEN}\r\n`);
      const fromFile = save('', pasted);
      expect(fromFile.status).toBe(0);
      expect(fs.readFileSync(w.env.WST_CLAUDE_TOKEN_FILE, 'utf8')).toBe(TOKEN);
      expect(fs.existsSync(pasted)).toBe(false);
    } finally {
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    }
  });

  it('starts a session that never began when it is resumed: there is no conversation to go back to (12/23, cloud-7)', () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    fakeClaude(w);
    const run = newRunFolder('summary', 'summary');
    const json = (name: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(run, name), 'utf8')) as Record<string, unknown>;
    const go = (resume: boolean): void => void startSession({ item: null, stage: 'summary', run, cwd: w.root, wait: true, resume });
    go(false);
    const [id, prompt] = [json('session.json').sessionId, fs.readFileSync(path.join(run, 'prompt.md'), 'utf8')];
    // It began: resumed, it goes back to its own conversation.
    go(true);
    expect(json('session.json')).toMatchObject({ sessionId: id, resume: true });
    expect(json('session.json').args).toContain('--resume');
    // The connection dropped before claude's first line, or all it said was that there's no such conversation.
    for (const said of ['', '{"type":"result","is_error":true,"startup_failure_reason":"resume_target_not_found"}\n']) {
      fs.writeFileSync(path.join(run, 'session.jsonl'), said);
      go(true);
      expect(json('session.json')).toMatchObject({ resume: false });
      expect(json('session.json').sessionId).not.toBe(id);
      expect(json('session.json').args).not.toContain('--resume');
      expect(json('command.json')).toMatchObject({ resumed: false });
      expect(fs.readFileSync(path.join(run, 'prompt.md'), 'utf8')).toBe(prompt);
    }
  });

  it("counts a resumed run's own spend only, and a usage-limit stop only when the session's own hook said so", () => {
    const w = creditWorld();
    process.env.WST_NOW = '2026-12-10T12:00:00';
    fakeClaude(w);
    const summary = newRunFolder('summary', 'summary');
    startSession({ item: null, stage: 'summary', run: summary, cwd: w.root, wait: true });
    expect(readLedger()).toHaveLength(1);
    // Resumed, and stopped again before it wrote a result: the first run's result isn't counted a second time.
    process.env.FAKE_NO_RESULT = '1';
    startSession({ item: null, stage: 'summary', run: summary, cwd: w.root, wait: true, resume: true });
    expect(readLedger()).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(summary, 'end.json'), 'utf8'))).toMatchObject({ spend: 0 });
    delete process.env.FAKE_NO_RESULT;
    // A usage limit recorded for the machine doesn't make every session that ends afterwards "interrupted"...
    writeStatus({ usage_limit_until: '2026-12-10T15:00:00' });
    const plain = newRunFolder('dispatcher', 'dispatcher');
    startSession({ item: null, stage: 'dispatcher', run: plain, cwd: w.root, wait: true, dryRun: true });
    expect(JSON.parse(fs.readFileSync(path.join(plain, 'end.json'), 'utf8'))).toMatchObject({ interrupted: false });
    // ...only one whose own StopFailure hook recorded it.
    process.env.FAKE_LIMIT = '1';
    const stopped = newRunFolder('dispatcher', 'dispatcher');
    startSession({ item: null, stage: 'dispatcher', run: stopped, cwd: w.root, wait: true, dryRun: true });
    expect(JSON.parse(fs.readFileSync(path.join(stopped, 'end.json'), 'utf8'))).toMatchObject({ interrupted: true });
  });
});
