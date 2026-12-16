import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The concurrency and push tests start real processes and git: give them room.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    setupFiles: ['src/testing/breathe.ts'],
  },
});
