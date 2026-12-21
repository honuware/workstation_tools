import os from 'node:os';
import { describe, expect, it } from 'vitest';
import config from '../../vitest.config.ts';
import { WINDOWS_WORKERS, workerLimit } from './workers.ts';

describe("the test run's workers (the nightly Windows run, 12/19 and 12/20: Timeout calling onTaskUpdate)", () => {
  it('are capped on Windows, however many cores there are, and never below one', () => {
    expect(workerLimit('win32', 32)).toBe(WINDOWS_WORKERS);
    expect(workerLimit('win32', 6)).toBe(5);
    expect(workerLimit('win32', 1)).toBe(1);
  });

  it("are left to vitest's own limit elsewhere", () => {
    expect(workerLimit('linux', 32)).toBeUndefined();
    expect(workerLimit('darwin', 8)).toBeUndefined();
  });

  it("are what the config asks for on this machine", () => {
    expect(config.test?.maxWorkers).toBe(workerLimit(process.platform, os.availableParallelism()));
  });
});
