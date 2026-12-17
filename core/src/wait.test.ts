// wst wait: it answers when the session's long commands have ended, with what they said.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseArgs } from './kernel.ts';
import { isLong, startLong, waitCommand } from './wait.ts';

let run = '';
const saved = { ...process.env };
beforeEach(() => {
  run = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-wait-'));
  process.env.WST_RUN = run;
  delete process.env.WST_LONG;
});
afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(run, { recursive: true, force: true });
});

const wait = (...argv: string[]) => waitCommand(parseArgs(argv), 50, 20);
const record = (name: string, values: object): void => {
  fs.mkdirSync(path.join(run, 'long'), { recursive: true });
  fs.writeFileSync(path.join(run, 'long', `${name}.json`), JSON.stringify(values));
};

describe('what is waited for', () => {
  it('is a gate run, a replay, a check that replays and a closer, not a question about them', () => {
    const closers = ['requestReview'];
    for (const argv of [['gate', 'ky-item'], ['replay', 'A finding'], ['check', 'fix-replays'], ['check', 'finding-fixed'], ['requestReview']]) expect(isLong(argv, closers), argv.join(' ')).toBe(true);
    for (const argv of [['gate', '--status'], ['gate', '--list'], ['gate', '--help'], ['check', 'markdown'], ['getGateResults'], ['wait'], []]) expect(isLong(argv, closers), argv.join(' ')).toBe(false);
  });
});

describe('wst wait', () => {
  it('answers as soon as a command that is running ends, with its result', () => {
    // A process of its own runs the command, as a background shell does: waitCommand blocks this one.
    const module = JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'wait.ts')).href);
    const script = `import(${module}).then(({ startLong }) => { const ended = startLong(['gate', 'ky-item'], []); setTimeout(() => ended(0, ['knottyyoga Linux: 6502 passed']), 1000); })`;
    spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', '-e', script]);
    const began = Date.now();
    const r = waitCommand(parseArgs([]), 20_000, 5);
    expect(r).toEqual({ code: 0, out: ['wst gate ky-item: exit 0', '  knottyyoga Linux: 6502 passed'] });
    expect(Date.now() - began).toBeLessThan(15_000);
  }, 30_000);

  it('tells each result once, and fails when one failed', () => {
    const ended = startLong(['gate', 'ky-item'], []);
    ended(1, ['knottyyoga Linux: FAILED: 1 of 6502 failed']);
    const r = wait();
    expect(r.code).toBe(1);
    expect(r.out[1]).toContain('FAILED');
    expect(wait().out[0]).toMatch(/^Nothing to wait for/);
  });

  it('says so when a command was stopped before it finished', () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    record('1-1', { command: 'wst gate ky-item', pid: gone, started: 1 });
    const r = wait();
    expect(r.code).toBe(1);
    expect(r.out).toEqual([expect.stringMatching(/^wst gate ky-item: stopped before it finished, with no result\. .*`timeout: 7200000`$/)]);
  });

  it('gives up before the shell call does, and keeps the command for the next wait', () => {
    record('1-1', { command: 'wst gate ky-item', pid: process.pid, started: 0 });
    for (let i = 0; i < 2; i++) expect(wait('--minutes', '0.002')).toEqual({ code: 0, out: ['Still running: wst gate ky-item', 'Run `wst wait` again.'] });
    expect(() => wait('--minutes', '30')).toThrow(/at most 9/);
  });

  it("leaves out what a recorded command starts itself, and is refused outside a session", () => {
    startLong(['requestReview'], ['requestReview'])(0, []);
    startLong(['check', 'finding-fixed'], [])(0, []);
    expect(wait().out).toEqual(['wst requestReview: exit 0']);
    delete process.env.WST_RUN;
    expect(() => wait()).toThrow(/stage session/);
  });
});
