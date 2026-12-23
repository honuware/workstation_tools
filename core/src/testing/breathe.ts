// Lets the worker read its messages after each test. Most tests here start processes and wait for them, so on a
// busy machine (CI, a Docker build) a file's tests ran on for over a minute without a pause, Vitest's own progress
// message went unanswered (`Timeout calling "onTaskUpdate"`), and a run whose tests had all passed failed.
import { afterEach } from 'vitest';

// One turn of the event loop wasn't enough on 12/22, with two app gates beside it: the answer hadn't come yet when the
// next test began, and all 815 passed in a failed run. The wait is long enough for it to come, the turn after reads it.
afterEach(async () => {
  await new Promise<void>((resolve) => { setTimeout(resolve, 25); });
  await new Promise<void>((resolve) => { setImmediate(resolve); });
});
