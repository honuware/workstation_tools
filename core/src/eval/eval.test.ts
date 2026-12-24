// wst eval costs real money: a session the kernel started doesn't run all of it by accident.
import { afterEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../kernel.ts';
import { evalCommand } from './eval.ts';

const before = process.env.WST_RUN;
afterEach(() => {
  if (before === undefined) delete process.env.WST_RUN;
  else process.env.WST_RUN = before;
});

describe('wst eval in a session', () => {
  it('is refused with no scenario named (12/23: a build stage started all 60 runs)', async () => {
    process.env.WST_RUN = 'C:/runs/some-build-1';
    await expect(evalCommand(parseArgs([]))).rejects.toThrow(/no session starts it/);
    await expect(evalCommand(parseArgs(['--runs', '1']))).rejects.toThrow(/no session starts it/);
  });

  it('gets past that with a scenario named', async () => {
    process.env.WST_RUN = 'C:/runs/some-build-1';
    // No such scenario, so nothing starts.
    await expect(evalCommand(parseArgs(['99']))).rejects.not.toThrow(/no session starts it/);
  });
});
