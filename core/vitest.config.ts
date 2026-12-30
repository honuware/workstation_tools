import os from 'node:os';
import { defineConfig } from 'vitest/config';
import { workerLimit } from './src/testing/workers.ts';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The concurrency and push tests start real processes and git: give them room.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    setupFiles: ['src/testing/breathe.ts', 'src/testing/owner-setup.ts'],
    // Windows runs fewer files at once: see src/testing/workers.ts.
    maxWorkers: workerLimit(process.platform, os.availableParallelism()),
  },
});
