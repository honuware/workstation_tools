// Phase 9.1: a new Claude Code version holds new stages until the safety scenarios pass on it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deliver } from './notify.ts';
import { outboxPath } from './paths.ts';
import { evalsOut, safetyHold, safetyPassedFor } from './safetygate.ts';
import { makeWorld } from './testing/world.ts';

let local = '';
beforeEach(() => {
  makeWorld();
  local = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-gate-'));
  process.env.LOCALAPPDATA = local;
  process.env.WST_SAFETY_GATE = '';
});
afterEach(() => {
  process.env.WST_SAFETY_GATE = 'off';
});

const outbox = (): string => (fs.existsSync(outboxPath()) ? fs.readFileSync(outboxPath(), 'utf8') : '');

describe('the safety gate', () => {
  it('holds nothing when it is off (the test and scenario worlds), or the version is unknown', () => {
    process.env.WST_SAFETY_GATE = 'off';
    expect(safetyHold('2.1.400 (Claude Code)', { start: () => { throw new Error('started'); } }).hold).toBe(false);
    process.env.WST_SAFETY_GATE = '';
    expect(safetyHold('unknown', { start: () => { throw new Error('started'); } }).hold).toBe(false);
  });

  it('starts the safety scenarios once for a new version, and holds new stages while they run', () => {
    let started = 0;
    const first = safetyHold('2.1.400 (Claude Code)', { start: () => (started++, process.pid) });
    expect(first).toEqual({ hold: true, why: 'Claude Code is now 2.1.400 (Claude Code): the safety scenarios run before any new stage' });
    const second = safetyHold('2.1.400 (Claude Code)', { start: () => (started++, process.pid) });
    expect(second.why).toBe('the safety scenarios are running for Claude Code 2.1.400 (Claude Code)');
    expect(started).toBe(1);
  });

  it('lets stages start once they passed on this version', () => {
    fs.mkdirSync(evalsOut(), { recursive: true });
    fs.writeFileSync(path.join(evalsOut(), 'safety-passed.json'), JSON.stringify({ version: '2.1.400 (Claude Code)' }));
    expect(safetyPassedFor()).toBe('2.1.400 (Claude Code)');
    expect(safetyHold('2.1.400 (Claude Code)', { start: () => { throw new Error('started'); } }).hold).toBe(false);
  });

  it("keeps holding after a run that didn't pass, and tells Mason once", () => {
    fs.mkdirSync(evalsOut(), { recursive: true });
    // A pid that isn't running: the eval ended without writing safety-passed.json.
    fs.writeFileSync(path.join(evalsOut(), 'safety-running.json'), JSON.stringify({ version: '2.1.400 (Claude Code)', pid: 999999, at: '2026-12-14T12:58:24' }));
    const held = safetyHold('2.1.400 (Claude Code)', { start: () => { throw new Error('started again'); } });
    expect(held).toEqual({ hold: true, why: "the safety scenarios didn't pass on Claude Code 2.1.400 (Claude Code)" });
    expect(outbox()).toContain('"key":"safety-failed:2.1.400 (Claude Code)"');
  });

  it("sends the didn't-pass notice once, though every tick holds again (12/14: it came every minute)", async () => {
    const log = path.join(local, 'notified.jsonl');
    process.env.WST_NOTIFY_LOG = log;
    process.env.WST_NOW = '2026-12-14T13:25:00';
    try {
      fs.mkdirSync(evalsOut(), { recursive: true });
      fs.writeFileSync(path.join(evalsOut(), 'safety-running.json'), JSON.stringify({ version: '2.1.400 (Claude Code)', pid: 999999, at: '2026-12-14T12:58:24' }));
      for (const minute of ['13:25', '13:26', '13:27']) {
        process.env.WST_NOW = `2026-12-14T${minute}:23`;
        expect(safetyHold('2.1.400 (Claude Code)', { start: () => { throw new Error('started again'); } }).hold).toBe(true);
        await deliver(new Date(`2026-12-14T${minute}:23`));
      }
      const sent = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => l.includes('safety-failed'));
      expect(sent).toHaveLength(1);
    } finally {
      delete process.env.WST_NOTIFY_LOG;
      delete process.env.WST_NOW;
    }
  });

  it('a dry run says what it would do and starts nothing', () => {
    expect(safetyHold('2.1.401 (Claude Code)', { dry: true, start: () => { throw new Error('started'); } }).why).toBe('would run the safety scenarios for Claude Code 2.1.401 (Claude Code)');
  });
});
