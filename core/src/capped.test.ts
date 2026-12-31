// A session at its turn cap that waits for its own background server is ended by the tick (12/31).
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cappedAt, endCapped, startedBy } from './capped.ts';
import { makeWorld, writeItemNote } from './testing/world.ts';
import type { World } from './testing/world.ts';

const CAPPED = [{ type: 'user' }, { type: 'result', subtype: 'error_max_turns' }];
let w: World;
let run: string;
let runner: ChildProcess | undefined;

const record = (lines: object[], minutesAgo = 6): void => {
  const file = path.join(run, 'session.jsonl');
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''));
  const at = new Date(Date.now() - minutesAgo * 60_000);
  fs.utimesSync(file, at, at);
};
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
  expect(done()).toBe(true);
};

/** A runner as runSession is one: it waits for its claude (here a program that stays), then writes end.json. */
async function startRunner(...claudeArgs: string[]): Promise<void> {
  const claude = path.join(run, 'claude.mjs');
  fs.writeFileSync(claude, "import fs from 'node:fs'; fs.writeFileSync(new URL('./up', import.meta.url), ''); setInterval(() => {}, 1000);\n");
  const file = path.join(run, 'runner.mjs');
  fs.writeFileSync(file, `import { spawnSync } from 'node:child_process'; import fs from 'node:fs';\nspawnSync(process.execPath, ${JSON.stringify([claude, ...claudeArgs])});\nfs.writeFileSync(new URL('./end.json', import.meta.url), '{}');\n`);
  runner = spawn(process.execPath, [file], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(run, 'runner.json'), JSON.stringify({ pid: runner.pid }));
  await until(() => fs.existsSync(path.join(run, 'up')));
}

beforeEach(() => {
  w = makeWorld();
  run = path.join(w.root, 'capped-run');
  fs.mkdirSync(run);
  fs.writeFileSync(path.join(run, 'session.json'), JSON.stringify({ started: '2026-12-31T12:41:00' }));
  writeItemNote(w, 'B', { status: 'active', stage: 'tweaks', stage_state: 'running', run }, 'Active');
});
afterEach(() => {
  runner?.kill('SIGKILL');
  runner = undefined;
});

describe('a session that stopped at its cap', () => {
  it('is told by its last result, unless it went on afterwards', () => {
    record(CAPPED);
    expect(cappedAt(run)).toBe('its turn cap');
    record([...CAPPED, { type: 'system', subtype: 'task_updated' }]);
    expect(cappedAt(run)).toBe('its turn cap');
    record([{ type: 'result', subtype: 'error_max_budget_usd' }]);
    expect(cappedAt(run)).toBe('its spend cap');
    record([...CAPPED, { type: 'system', subtype: 'init' }]);
    expect(cappedAt(run)).toBe('');
    // One that ended its turn to wait for a gate is woken when it's done.
    record([{ type: 'result', subtype: 'success' }]);
    expect(cappedAt(run)).toBe('');
  });

  it('is ended after five minutes, and its runner is left to say so', async () => {
    await startRunner();
    record(CAPPED, 2);
    expect(endCapped(false)).toEqual([]);
    record(CAPPED);
    expect(endCapped(true)).toEqual([expect.stringMatching(/^would end B: its tweaks session stopped at its turn cap/)]);
    expect(fs.existsSync(path.join(run, 'end.json'))).toBe(false);
    expect(endCapped(false)).toEqual(['B: its tweaks session stopped at its turn cap and waited for what it left running; ended']);
    await until(() => fs.existsSync(path.join(run, 'end.json')));
    expect(fs.readFileSync(path.join(run, 'wst.jsonl'), 'utf8')).toContain('"endedAtCap":"its turn cap"');
  }, 60_000);

  it('is left alone while a gate it started runs', async () => {
    await startRunner('C:/tools/core/src/wst.ts', 'gate', 'ky-item');
    record(CAPPED);
    expect(endCapped(false)).toEqual([]);
  }, 60_000);

  it("never takes an older program for a child of a number that was given out again", () => {
    const p = (pid: number, parent: number, born: number) => ({ pid, parent, born, command: '' });
    expect(startedBy(10, [p(10, 1, 100), p(11, 10, 101), p(12, 11, 102), p(13, 10, 50), p(14, 1, 103)]).map((x) => x.pid)).toEqual([11, 12]);
  });
});
