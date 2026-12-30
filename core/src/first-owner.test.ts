// The first owner's details moved out of the code and into owners/first-owner (owner.config and the repo notes). For
// them nothing may have changed: every gate's command, slot, folder, stream.json, result line and brief is what the
// kernel made before the move, which `testing/asItWas.json` holds. That kernel read these same notes, so going back to
// it needs no note changed.
//
// When a kept note or a gate's script is changed on purpose, change its line in asItWas.json in the same commit. When a
// prompt's own words are, its stages' briefs are meant to change: the test names the prompt, and
//   WST_RECORD_BRIEFS=1 npx vitest run src/first-owner.test.ts
// records the briefs made from it again, and no others. The commands in a walkthrough's brief are held in the test itself.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { toolsDir } from './paths.ts';
import { describeSystem, firstOwnerWorld } from './testing/first-owner.ts';
import type { Described } from './testing/first-owner.ts';

type Then = Described & { prompts: Record<string, string> };
const RECORD = path.join(import.meta.dirname, 'testing', 'asItWas.json');
const recorded = fs.readFileSync(RECORD, 'utf8');
const eol = recorded.includes('\r\n') ? '\r\n' : '\n';
const then = JSON.parse(recorded) as Then;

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
/** Each brief's text, and the prompt it's made from. */
const briefs = new Map<string, { text: string; prompt: string }>();
beforeAll(() => {
  const checkout = path.join(import.meta.dirname, '..', '..');
  for (const d of ['workflow', 'queue', 'packs', path.join('tests', 'fixtures')]) fs.cpSync(path.join(checkout, d), path.join(TOOLS, d), { recursive: true });
  world = firstOwnerWorld();
  now = describeSystem(world, (name, text, prompt) => briefs.set(name, { text, prompt: `${prompt}.md` }));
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
  // The prompts had the owner's name and folder in them then, and have a placeholder for each now.
  const filled = (text: string): string => text.replaceAll('{owner}', 'Mason').replaceAll('{repos}', 'C:\\Users\\mason\\source\\repos\\');
  return Object.fromEntries(fs.readdirSync(folder).filter((f) => f.endsWith('.md')).sort().map((f) => [f, sha(filled(fs.readFileSync(path.join(folder, f), 'utf8')))]));
};

describe("the first owner's own configuration gives what the code gave before", () => {
  it.each(['folders', 'slots', 'gates', 'streams', 'hosts', 'results', 'byRule', 'covers'] as const)('the same %s', (part) => {
    expect(Object.keys(now[part]).length).toBeGreaterThan(0);
    expect(now[part]).toEqual(then[part]);
  });

  it('the same brief for every stage', () => {
    const prompts = promptsOf();
    const changed = [...new Set(['common.md', ...[...briefs.values()].map((b) => b.prompt)])].filter((f) => prompts[f] !== then.prompts[f]).sort();
    if (process.env.WST_RECORD_BRIEFS) {
      for (const [name, b] of briefs) if (changed.includes('common.md') || changed.includes(b.prompt)) then.briefs[name] = now.briefs[name];
      for (const f of changed) then.prompts[f] = prompts[f];
      fs.writeFileSync(RECORD, JSON.stringify(then, null, 1).replace(/\n/g, eol) + eol);
      return;
    }
    // A brief whose prompt has changed can't be compared, and none is ever left out without a word.
    expect(changed, 'changed since their briefs were recorded: the top of this file says how to record them again').toEqual([]);
    expect(now.briefs).toEqual(then.briefs);
    for (const [name, brief] of Object.entries(now.briefs)) expect(brief, name).not.toMatch(/\{(owner|repos)\}/);
  });

  // What the walkthrough's prompt said itself before the commands moved into the repo notes, whatever its other words are now.
  it.each([['knottyyoga', 'ky'], ['communityfinder', 'cf']])("%s's walkthrough is told the commands it always was", (repo, short) => {
    for (const [where, tools, folder] of [['', '{tools}', `C:/Users/mason/wt/${short}/b`], [', on a host', '/home/ubuntu/workstation_tools', `/home/ubuntu/wt/${short}/b`]]) {
      const { text, prompt } = briefs.get(`walkthrough, ${repo}${where}`)!;
      expect(prompt).toBe('walkthrough.md');
      const quiet = `node --no-warnings --experimental-strip-types ${tools}/streams/slot-server.mts`;
      const plain = `node --experimental-strip-types ${tools}/streams/slot-server.mts`;
      for (const said of [`in the build queue): \`${quiet} database ${folder}\``, `**Start the slot's server**: \`${quiet} start ${folder}\``, `Its output: \`${plain} logs ${folder}\``,
        `\`${plain} helper ${folder} --command=<name> <its flags>\``, `only those: \`${quiet} stop ${folder}\``]) expect(text, `${repo}${where}`).toContain(said);
    }
  });
});
