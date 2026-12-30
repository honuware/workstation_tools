// The first owner's details moved out of the code and into owners/first-owner (owner.config and the repo notes). For
// them nothing may have changed: every gate's command, slot, folder, stream.json, result line and brief is what the
// kernel made before the move, which `testing/asItWas.json` holds. That kernel read these same notes, so going back to
// it needs no note changed.
//
// When a kept note or a gate's script is changed on purpose, change its line in asItWas.json in the same commit.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadWorkflow } from './definitions.ts';
import { toolsDir } from './paths.ts';
import { describeSystem, firstOwnerWorld } from './testing/first-owner.ts';
import type { Described } from './testing/first-owner.ts';

type Then = Described & { prompts: Record<string, string> };
const then = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'testing', 'asItWas.json'), 'utf8')) as Then;

// The kernel reads its own folder's files from a copy in the temporary folder: this checkout can be one the notes name
// (a slot of this repo, or the repo itself), and then its paths couldn't be told from theirs.
const TOOLS = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-tools-'));
vi.mock('./paths.ts', async (original) => {
  const real = await original<typeof import('./paths.ts')>();
  return { ...real, toolsDir: () => TOOLS, workflowDir: () => path.join(TOOLS, 'workflow') };
});

const before = { ...process.env };
let world: ReturnType<typeof firstOwnerWorld>;
let now: Described;
beforeAll(() => {
  const checkout = path.join(import.meta.dirname, '..', '..');
  for (const d of ['workflow', 'queue', 'packs', path.join('tests', 'fixtures')]) fs.cpSync(path.join(checkout, d), path.join(TOOLS, d), { recursive: true });
  world = firstOwnerWorld();
  now = describeSystem(world);
}, 60_000);
afterAll(() => {
  for (const d of [world.root, TOOLS]) fs.rmSync(d, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
});

/** The words of the prompts a stage's brief is made from, as one hash: a later change to them is meant to change the brief. */
const promptsOf = (): Record<string, string> => {
  const folder = path.join(toolsDir(), 'workflow', 'prompts');
  const sha = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
  return Object.fromEntries(fs.readdirSync(folder).filter((f) => f.endsWith('.md')).sort().map((f) => [f, sha(fs.readFileSync(path.join(folder, f), 'utf8'))]));
};

describe("the first owner's own configuration gives what the code gave before", () => {
  it.each(['folders', 'slots', 'gates', 'streams', 'hosts', 'results', 'byRule', 'covers'] as const)('the same %s', (part) => {
    expect(Object.keys(now[part]).length).toBeGreaterThan(0);
    expect(now[part]).toEqual(then[part]);
  });

  it("the same brief for every stage whose prompt hasn't been rewritten since", () => {
    const prompts = promptsOf();
    const same = (file: string): boolean => prompts[file] === then.prompts[file];
    const files = new Map([...loadWorkflow().stages.values()].map((s) => [s.name, `${s.prompt}.md`]));
    expect(Object.keys(now.briefs)).toEqual(Object.keys(then.briefs));
    const compared = Object.keys(now.briefs).filter((name) => same('common.md') && same(files.get(name.split(', ')[0]) ?? '') && same('walkthrough-app.md'));
    for (const name of compared) expect(now.briefs[name], name).toBe(then.briefs[name]);
  });
});
