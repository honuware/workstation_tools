// The add-on packs: off unless owner.config names them, and what belongs to one that's off refuses to run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { setUpMachine } from './cloud.ts';
import { parseArgs } from './kernel.ts';
import { listPacks, packOf, packOn, requirePack } from './packs.ts';
import { fetchPlatformRequests, savePlatformToken } from './platform.ts';
import { makeWorld, writeOwner } from './testing/world.ts';
import type { World } from './testing/world.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');
const withPacks = (packs?: string[]): World => {
  const w = makeWorld();
  writeOwner(w.state, { work_vault: w.vault, repos: w.root, worktrees: w.wt }, { packs });
  return w;
};

describe('the packs', () => {
  it('each say what they are, and name files that are there, none in two', () => {
    const packs = listPacks();
    expect(packs.map((p) => p.name)).toEqual(['honuware', 'platform-requests', 'studio-checks']);
    const all = packs.flatMap((p) => p.files);
    expect(new Set(all).size).toBe(all.length);
    for (const p of packs) {
      expect(p.about, p.name).toMatch(/\w/);
      for (const f of p.files) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    }
    expect(packOf('checks/races/run.mts')).toBe('studio-checks');
    expect(packOf('core\\src\\platform.ts')).toBe('platform-requests');
    expect(packOf('core/src/platform.ts.bak')).toBe('');
    expect(packOf('checks/untested-lines/untested.mts')).toBe('');
  });

  it('are off unless owner.config names them, and one it names that is none is refused', () => {
    const w = withPacks(undefined);
    for (const p of listPacks()) expect(packOn(p.name), p.name).toBe(false);
    expect(() => requirePack('studio-checks', 'checks\\races')).toThrow(`checks\\races is part of the pack 'studio-checks', which is off. To turn it on, add "studio-checks" to \`packs\` in ${path.join(w.state, 'owner.config')}.`);
    withPacks(['studio-checks']);
    expect(packOn('studio-checks')).toBe(true);
    expect(packOn('honuware')).toBe(false);
    withPacks(['studio-cheks']);
    expect(() => packOn('honuware')).toThrow(/`packs` names 'studio-cheks', which isn't one: honuware, platform-requests, studio-checks/);
  });

  it("keep the kernel's own commands that belong to one from running", async () => {
    const w = withPacks([]);
    await expect(fetchPlatformRequests()).rejects.toThrow(/wst fetchPlatformRequests is part of the pack 'platform-requests', which is off/);
    await expect(savePlatformToken(parseArgs(['https://www.example.com']))).rejects.toThrow(/is part of the pack 'platform-requests', which is off/);
    expect(() => setUpMachine({ name: 'x', file: path.join(w.vault, 'Hosts', 'x.md'), alias: 'x', root: '/x', command: '', out: [] })).toThrow(/Setting up a machine for slots is part of the pack 'honuware', which is off/);
  });

  it('keep every program of theirs from starting, before it does anything', () => {
    withPacks([]);
    const checks = ['api-fuzzer', 'data-health', 'monkey-crawl', 'mutation', 'network-faults', 'passive-scan', 'public-pages', 'races', 'slow-queries', 'static-checks'].map((n) => `checks/${n}/run.mts`)
      // The fuzzer has packages of its own, which a checkout may not have installed.
      .filter((p) => !p.includes('api-fuzzer') || fs.existsSync(path.join(ROOT, 'checks', 'api-fuzzer', 'node_modules')));
    const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ...args], { cwd: ROOT, encoding: 'utf8', env: process.env, windowsHide: true });
    for (const p of [...checks, 'checks/live-site/live-site.mts', 'checks/docs-drift/drift.mts', 'checks/house-rules/check.mts', 'packet/self-test/run.mts']) {
      const r = run(path.join(ROOT, p), '--slot', 'nowhere');
      expect(r.status, p).not.toBe(0);
      expect(r.stdout + r.stderr, p).toContain("is part of the pack 'studio-checks', which is off");
    }
    // Every program there is in the pack, found by the line that starts it, so that one added later isn't left out.
    const files = spawnSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', windowsHide: true }).stdout.split('\n');
    const programs = files.filter((f) => /\.m[jt]s$/.test(f) && !/\.test\./.test(f) && packOf(f) === 'honuware' && fs.existsSync(path.join(ROOT, f)) && /^if \(process\.argv\[1\]/m.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(programs).toEqual(expect.arrayContaining(['checks/replay/run.mts', 'dev/dev.mts', 'streams/slot-app.mts', 'streams/slot-mail.mts', 'streams/slot-server.mts']));
    const commands: Record<string, string[]> = { 'streams/slot-app.mts': ['build', 'nowhere'], 'streams/slot-mail.mts': ['ports', 'nowhere'], 'checks/replay/run.mts': ['--slot', 'nowhere', '--script', 's.mjs'] };
    for (const p of programs) {
      const r = run(path.join(ROOT, p), ...(commands[p] ?? ['start', 'nowhere']));
      expect(r.status, p).not.toBe(0);
      expect(r.stdout + r.stderr, p).toContain("is part of the pack 'honuware', which is off");
    }
  });
});
