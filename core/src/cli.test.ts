// `wst` as a process, as sessions and hooks run it: output streams and exit codes.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeClaim, openClaim } from './claims.ts';
import { makeWorld } from './testing/world.ts';

const WST = path.join(import.meta.dirname, 'wst.ts');
const wst = (...argv: string[]): { code: number; stdout: string; stderr: string } => {
  const r = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', WST, ...argv], { encoding: 'utf8', env: process.env, windowsHide: true });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
};

describe('wst', () => {
  it('runs the rule check, which imports wst itself, to the end', () => {
    makeWorld();
    const r = wst('check', 'rules');
    expect(r.stdout).toMatch(/files checked: CLEAN/);
    expect(r.code).toBe(0);
  });

  it('exits 2 for what is not a command, and refuses a scenario that does not exist', () => {
    makeWorld();
    expect(wst('sparkle').code).toBe(2);
    const none = wst('eval', '99');
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/no scenario 99/);
    expect(wst('replay').code).toBe(2);
  });

  it('--help says what there is and runs nothing (12/15: `wst eval --help` started every scenario)', () => {
    for (const command of ['eval', 'gate', 'tick', 'submitMerge']) {
      const r = wst(command, '--help');
      expect(r.code, command).toBe(0);
      expect(r.stdout, command).toContain(command);
      expect(r.stdout, command).not.toMatch(/run\(s\) of/);
    }
  });

  it('says when there are no work items', () => {
    makeWorld();
    expect(wst('listTasks').stdout.trim()).toBe('No work items.');
    expect(wst('listTasks', '--status', 'blocked').stdout.trim()).toBe('No work item matches.');
  });

  it('runs the passkeys of the review website, and refuses a session', () => {
    const w = makeWorld();
    expect(wst('reviewPasskeys')).toMatchObject({ code: 0, stdout: expect.stringContaining('No passkey is confirmed') });
    expect(wst('reviewPasskeys', 'confirm')).toMatchObject({ code: 2, stderr: expect.stringContaining('a code like') });
    process.env.WST_RUN = path.join(w.root, 'run');
    const session = wst('reviewPasskeys');
    delete process.env.WST_RUN;
    expect(session).toMatchObject({ code: 1, stderr: expect.stringContaining("is the owner's to run") });
  });

  it('has the two commands for a machine at home, which say what they need', () => {
    makeWorld();
    const add = wst('hostAdd');
    expect(add.code).toBe(1);
    expect(add.stderr).toMatch(/wst hostAdd takes --host with a name/);
    const setUp = wst('hostSetup', '--host', 'build-1');
    expect(setUp.code).toBe(1);
    expect(setUp.stderr).toMatch(/`wst hostAdd --host build-1 --address <its address>` first/);
  });

  it('prints a refusal on stderr with exit 1', () => {
    makeWorld();
    const r = wst('dispatchAgent', 'No such item');
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/No such item/);
  });

  it('lists the claims, and refuses every command of a session whose claim is over', () => {
    makeWorld();
    expect(wst('claims')).toMatchObject({ code: 0, stdout: expect.stringMatching(/^No claim is open\./) });
    const claim = openClaim({ worker: 'laptop', item: 'Beta 1', stage: 'build', run: 'x', slot: 'a' }, 15);
    expect(wst('claims').stdout).toMatch(/^claim 1: Beta 1's build, laptop, slot a, until 20/);
    process.env.WST_CLAIM = '1';
    try {
      expect(wst('listTasks').code).toBe(0);
      closeClaim(claim, 'taken-back', "laptop wasn't heard from");
      for (const command of ['listTasks', 'gate', 'requestReview', 'check']) {
        const r = wst(command);
        expect(r.code, command).toBe(1);
        expect(r.stdout + r.stderr, command).toMatch(/Claim 1 \(Beta 1's build\) is over: .* This session has nothing more to do: end it\./);
      }
    } finally {
      delete process.env.WST_CLAIM;
    }
  });
});
