// Run by a session under a claim, a scratch world still has none of it: that claim is of the real state folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownClaimProblem } from '../claims.ts';
import { makeEvalWorld } from '../eval/world.ts';
import { firstOwnerWorld } from './first-owner.ts';
import { makeWorld } from './world.ts';

let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ...process.env };
  process.env.WST_CLAIM = '5';
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
});

describe("a session's claim", () => {
  it.each([
    ["the tests' world", (): unknown => makeWorld()],
    ["a first owner's world", (): unknown => firstOwnerWorld()],
    ["a scenario's world", (): unknown => makeEvalWorld(fs.mkdtempSync(path.join(os.tmpdir(), 'wst-claim-')), { plan: '' })],
  ])("isn't carried into %s", (_name, make) => {
    make();
    expect(process.env.WST_CLAIM ?? '').toBe('');
    expect(ownClaimProblem()).toBe('');
  });
});
