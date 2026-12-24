// The Angular gate's longer Karma timeouts (queue/linux/karma_patience.sh).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useGitBash } from './testing/cloud-host.ts';

const LINUX = path.join(import.meta.dirname, '..', '..', 'queue', 'linux').replace(/\\/g, '/');
let root: string;
beforeAll(() => useGitBash());
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'karma-')).replace(/\\/g, '/'); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (): { code: number | null; out: string } => {
  const r = spawnSync('bash', [`${LINUX}/karma_patience.sh`, root], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const file = (): string => `${root}/node_modules/karma/lib/config.js`;
function karma(text: string): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), text);
}

describe("the Angular gate's Karma timeouts", () => {
  it('waits longer for a slow Chrome, and as long as before for one that does nothing', () => {
    karma('this.pingTimeout = 5000\nthis.browserDisconnectTimeout = 2000\nthis.browserDisconnectTolerance = 0\nthis.browserNoActivityTimeout = 30000\n');
    expect(run()).toEqual({ code: 0, out: '' });
    expect(fs.readFileSync(file(), 'utf8')).toBe('this.pingTimeout = 60000\nthis.browserDisconnectTimeout = 20000\nthis.browserDisconnectTolerance = 0\nthis.browserNoActivityTimeout = 30000\n');
  });

  it("goes on in a project without Karma, and says so when Karma's defaults have changed", () => {
    expect(run()).toEqual({ code: 0, out: '' });
    karma('this.pingTimeout = 7000\n');
    expect(run()).toEqual({ code: 0, out: "karma_patience.sh: Karma's defaults have changed; its timeouts are its own\n" });
  });

  it('is run by the gate once the packages are there', () => {
    const gate = fs.readFileSync(`${LINUX}/angular_gate.sh`, 'utf8');
    expect(gate.indexOf('karma_patience.sh')).toBeGreaterThan(gate.indexOf('STEP npm-ci'));
    expect(gate.indexOf('karma_patience.sh')).toBeLessThan(gate.indexOf('GATE_STEP_$i'));
  });
});
