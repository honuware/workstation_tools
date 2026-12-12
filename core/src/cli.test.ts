// `wst` as a process, as sessions and hooks run it: output streams and exit codes.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeWorld } from './testing/world.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');
const wst = (...argv: string[]): { code: number; stdout: string; stderr: string } => {
  const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { encoding: 'utf8', env: process.env, windowsHide: true });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
};

describe('wst', () => {
  it('runs the rule check, which imports wst itself, to the end', () => {
    const r = wst('check', 'rules');
    expect(r.stdout).toMatch(/files checked: CLEAN/);
    expect(r.code).toBe(0);
  });

  it('exits 2 for what is not a command, and 1 with the phase for one a later phase builds', () => {
    expect(wst('sparkle').code).toBe(2);
    const later = wst('eval');
    expect(later.code).toBe(1);
    expect(later.stderr).toMatch(/Phase 9\.1/);
    expect(wst('replay').code).toBe(2);
  });

  it('says when there are no work items', () => {
    makeWorld();
    expect(wst('listTasks').stdout.trim()).toBe('No work items.');
    expect(wst('listTasks', '--status', 'blocked').stdout.trim()).toBe('No work item matches.');
  });

  it('prints a refusal on stderr with exit 1', () => {
    makeWorld();
    const r = wst('dispatchAgent', 'No such item');
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/No such item/);
  });
});
