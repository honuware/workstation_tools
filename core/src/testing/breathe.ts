// Lets the worker read its messages after each test (pause.ts). Most tests here start processes and wait for them, so on a
// busy machine (CI, a Docker build) a file's tests ran on for over a minute without a pause, Vitest's own progress
// message went unanswered (`Timeout calling "onTaskUpdate"`), and a run whose tests had all passed failed.
import { afterEach } from 'vitest';
import { letWorkerRead } from './pause.ts';

afterEach(letWorkerRead);
