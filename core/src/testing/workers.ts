// How many test files vitest runs at once. On Windows each test starts node and git processes (a node start there takes
// a second or more under load), and with one worker for each of 32 cores a file's worker went more than a minute with its
// event loop in a spawnSync, and vitest ended a run whose tests had all passed with `Timeout calling "onTaskUpdate"`
// (the nightly Windows run, 12/19 and 12/20: item.test.ts took 53 s of its own 27). Linux's containers start processes
// quickly and kept their own limit.
export const WINDOWS_WORKERS = 8;

/** The most workers to run at once on this platform, or undefined to leave vitest's own limit (one fewer than the cores). */
export function workerLimit(platform: string, cores: number): number | undefined {
  if (platform !== 'win32') return undefined;
  return Math.max(1, Math.min(WINDOWS_WORKERS, cores - 1));
}
