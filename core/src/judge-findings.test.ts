// The judge reads the item's findings, with their replays (Server errors shown as raw codes, 12/19: a judge
// sent a break-it fix back three times for fixing inputs the findings' own steps named).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDoneWhen } from './criteria.ts';
import type { Item } from './items.ts';
import { workflowDir } from './paths.ts';
import { useOwner } from './testing/guard-cases.ts';
import { laterItemsText, laterPhaseItems, runJudge } from './validator.ts';

let root = '';
const saved: Record<string, string | undefined> = {};
const ENV = ['WORKSTATION_TOOLS_STATE', 'WORKSTATION_WORK_VAULT', 'WST_CLAUDE'];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wst-judge-findings-'));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.WORKSTATION_TOOLS_STATE = path.join(root, 'state');
  process.env.WORKSTATION_WORK_VAULT = path.join(root, 'vault');
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function finding(name: string, item: string, script: string): void {
  const dir = path.join(root, 'vault', 'Findings');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.md`), `---\nfileClass: Finding\nkind: bug\nrelated_item: "[[${item}]]"\nreplay_script: ${script}\n---\n# ${name}\n\n2. PUT with the body \`hello\`.\n3. PUT with text dates.\n`);
}

describe("a judge's evidence", () => {
  it("holds each of the item's findings whole, with its replay script, and no other item's", () => {
    finding('Editing a run with a bad body answers 500', 'Toy 2.1', 'media/Toy 2.1/breakit/run-edit.mjs');
    finding('Another item\'s bug', 'Toy 9', '');
    const media = path.join(root, 'vault', 'media', 'Toy 2.1', 'breakit');
    fs.mkdirSync(media, { recursive: true });
    fs.writeFileSync(path.join(media, 'run-edit.mjs'), "await put('/api/run/1', 'hello');\n");
    const run = path.join(root, 'run');
    fs.mkdirSync(run, { recursive: true });
    const seen = path.join(root, 'stdin.txt');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, 'utf8'));\nprocess.stdout.write('VERDICT: pass\\n');\n`);
    const note = path.join(root, 'Toy 2.1.md');
    fs.writeFileSync(note, '# Toy 2.1\n');
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Break-it fix\n');
    process.env.WST_CLAUDE = fake;
    const c = parseDoneWhen('## Done when\n- C5 *(judge)* The diff changes only what the findings need.')[0];
    const item = { name: 'Toy 2.1', path: note, props: {} } as unknown as Item;
    expect(runJudge(c, { item, stage: 'breakit-fix', closer: 'submitBreakitFixes', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []).ok).toBe(true);
    const evidence = path.join(run, 'evidence');
    const note1 = path.join(evidence, 'finding-1.md');
    const replay1 = path.join(evidence, 'finding-1-replay.mjs.txt');
    expect(fs.readFileSync(seen, 'utf8')).toContain(note1);
    expect(fs.readFileSync(seen, 'utf8')).toContain(replay1);
    expect(fs.readFileSync(note1, 'utf8')).toContain('PUT with text dates');
    expect(fs.readFileSync(replay1, 'utf8')).toContain("'hello'");
    expect(fs.readdirSync(evidence).filter((f) => f.startsWith('finding-'))).toEqual(['finding-1-replay.mjs.txt', 'finding-1.md']);
  });

  // 6h's tweaks (1/1) and 6e's (12/31): the judge looked for the screenshots beside the plan doc, and said they didn't exist.
  it('lists the files the note embeds by their full paths, and says which are missing', () => {
    const shots = path.join(root, 'vault', 'media', 'Toy 2.1', 'run-2');
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, '01-a1.png'), 'x');
    const seen = path.join(root, 'stdin.txt');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, 'utf8'));\nprocess.stdout.write('VERDICT: pass\\n');\n`);
    process.env.WST_CLAUDE = fake;
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Tweaks\n');
    const note = path.join(root, 'Toy 2.1.md');
    const c = parseDoneWhen('## Done when\n- C4 *(judge)* Each tweak has its screenshots.')[0];
    const item = { name: 'Toy 2.1', path: note, props: {} } as unknown as Item;
    const judged = (run: string, text: string): string => {
      fs.writeFileSync(note, text);
      fs.mkdirSync(run, { recursive: true });
      runJudge(c, { item, stage: 'tweaks', closer: 'submitTweaks', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []);
      return path.join(run, 'evidence', 'note-media.txt');
    };
    const list = judged(path.join(root, 'run'), '# Toy 2.1\n![[media/Toy 2.1/run-2/01-a1.png|360]] ![[media/Toy 2.1/run-2/02-a2.png]]\n![[media/Toy 2.1/run-2/01-a1.png]]\n');
    expect(fs.readFileSync(seen, 'utf8')).toContain(list);
    expect(fs.readFileSync(list, 'utf8').split('\n').filter((l) => /^(there|MISSING): /.test(l)))
      .toEqual([`there: ${path.join(shots, '01-a1.png')}`, `MISSING: ${path.join(shots, '02-a2.png')}`]);
    expect(fs.existsSync(judged(path.join(root, 'run-none'), '# Toy 2.1\n'))).toBe(false);
  });

  it("is asked with the owner's name filled in, and with settings of its own once the general rules are on", () => {
    const run = path.join(root, 'run');
    fs.mkdirSync(run, { recursive: true });
    const seen = path.join(root, 'judge.json');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), asked: fs.readFileSync(0, 'utf8') }));\nprocess.stdout.write('VERDICT: pass\\n');\n`);
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Build\n');
    process.env.WST_CLAUDE = fake;
    const was = process.env.WST_OWNER_CONFIG;
    process.env.WORKSTATION_WORK_VAULT ??= path.join(root, 'vault');
    try {
      useOwner('example');
      const c = parseDoneWhen('## Done when\n- C1 *(judge)* It is done.')[0];
      expect(runJudge(c, { item: null, stage: 'build', closer: 'requestReview', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []).ok).toBe(true);
      const { args, asked } = JSON.parse(fs.readFileSync(seen, 'utf8')) as { args: string[]; asked: string };
      expect(asked).toContain('Robin');
      expect(asked).not.toContain('{owner}');
      expect(args[args.indexOf('--settings') + 1]).toBe(path.join(run, 'judge-settings.json'));
      expect(fs.readFileSync(path.join(run, 'judge-settings.json'), 'utf8')).toContain('live-settings.json');
    } finally {
      process.env.WST_OWNER_CONFIG = was;
    }
  });

  it("holds the current Personas.md when the criterion judges by it, and no reference file it doesn't name (12/22)", () => {
    const run = path.join(root, 'run');
    fs.mkdirSync(run, { recursive: true });
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, "process.stdout.write('VERDICT: pass\\n');\n");
    const prompt = path.join(root, 'prompt.md');
    fs.writeFileSync(prompt, '# Break it\n');
    process.env.WST_CLAUDE = fake;
    const c = parseDoneWhen('## Done when\n- C6 *(judge)* Each finding has the kind `Personas.md` § What counts as a finding gives it.')[0];
    const ctx = { item: null, stage: 'breakit', closer: 'submitBreakit', promptFile: prompt, run, folder: '', values: {}, conditions: new Set<string>() };
    expect(runJudge(c, ctx, []).ok).toBe(true);
    const copy = path.join(run, 'evidence', 'workflow-Personas.md');
    expect(fs.readFileSync(copy, 'utf8')).toBe(fs.readFileSync(path.join(workflowDir(), 'Personas.md'), 'utf8'));
    expect(fs.existsSync(path.join(run, 'evidence', 'workflow-Design-rules.md'))).toBe(false);
  });
});

describe('a phase split between repos (Helpdesk 3, 12/23)', () => {
  const work = (name: string, repo: string, more: Record<string, unknown> = {}): Item =>
    ({ name, path: '', text: '', props: { fileClass: 'Work item', doc: 'C:\\docs\\Plan.md', phase: 'Phase 3', repo: `[[${repo}]]`, status: 'queued', ...more } }) as unknown as Item;
  const hw = work('Engine hw', 'server_components', { status: 'active' });
  const app = work('App takes it', 'knottyyoga', { depends_on: ['[[Engine hw]]'] });
  const names = (items: Item[]): string[] => items.map((i) => i.name);

  it('leaves the rest to an unfinished item of the phase, in another repo, that is built after this one', () => {
    expect(names(laterPhaseItems(hw, [hw, app]))).toEqual(['App takes it']);
    expect(laterItemsText([app])).toBe('- **App takes it**, in knottyyoga');
    const between = work('Between', 'other', { phase: 'Phase 2', depends_on: ['[[Engine hw]]'] });
    expect(names(laterPhaseItems(hw, [hw, work('App takes it', 'knottyyoga', { depends_on: ['[[Between]]'] }), between]))).toEqual(['App takes it']);
  });

  it('leaves nothing to anyone else, so the last item of a phase meets all of it', () => {
    expect(laterPhaseItems(app, [hw, app])).toEqual([]);
    for (const more of [{ depends_on: [] }, { status: 'completed' }, { status: 'dropped' }, { phase: 'Phase 4' }, { doc: 'C:\\docs\\Other.md' }, { repo: '[[server_components]]' }]) {
      expect(laterPhaseItems(hw, [hw, work('App takes it', 'knottyyoga', { depends_on: ['[[Engine hw]]'], ...more })]), JSON.stringify(more)).toEqual([]);
    }
  });

  it('leaves it to an item split off with a plan of its own, and shows the judge that plan (12/23, the video watch routes)', () => {
    const doc = path.join(root, 'vault', 'Started', 'App half plan.md');
    fs.mkdirSync(path.dirname(doc), { recursive: true });
    const plan = (more = '', link = '[[Engine hw]]'): void =>
      fs.writeFileSync(doc, `---\nfileClass: Filed issue\n${more}work_item: "[[App half]]"\n---\n# App half\n\n## Phase 1 — App half\n\nThe library half is ${link}.\n\n**Done when**\n- C1 *(judge)* The app uses it.\n\n## Phase 2 — Later\n\n[[Engine hw]]\n`);
    const half = (more: Record<string, unknown> = {}): Item => work('App half', 'knottyyoga', { doc, phase: '1', depends_on: ['[[Engine hw]]'], ...more });
    plan();
    expect(names(laterPhaseItems(hw, [hw, half()]))).toEqual(['App half']);
    expect(laterItemsText([half()], hw)).toBe(`- **App half**, in knottyyoga, with a plan of its own, whose Done when asks:\n  > - C1 *(judge)* The app uses it.`);
    // Filled into the build's prompt, it leaves the stage's own criteria as they are: the closer reads them from there.
    const build = fs.readFileSync(path.join(workflowDir(), 'prompts', 'build.md'), 'utf8');
    const ids = (text: string): string[] => parseDoneWhen(text).map((x) => x.id);
    expect(ids(build)).toContain('C11');
    // A new feature is in the AI helpdesk too (Mason, 12/23): asked of a finished feature build, never of a fix or an unfinished one, and the hand-over has a place for it.
    expect(parseDoneWhen(build).find((x) => x.id === 'C13')!.text).toContain('**Helpdesk:**');
    expect(build).toMatch(/- C13 \*\(judge; not: options-path, finding\)\*/);
    // 1/2/2027, Six small things: C13 had the bullet marker dropped and C9 wanted it back, which was the fourth send-back and blocked finished work.
    expect(parseDoneWhen(build).find((x) => x.id === 'C13')!.text).toContain("`- **Helpdesk:** …`; its layout is C9's, never a reason to fail this one");
    expect(build).toMatch(/build\.R7 .*has a bullet `- \*\*Helpdesk:\*\*`/);
    // Mason, 12/24: "Manage data should NOT be required for any feature." The rule was only in Design rules.md, which no build reads.
    expect(build).toContain('**build.R8 Every task has a real page.**');
    expect(parseDoneWhen(build).find((x) => x.id === 'C8')!.text).toMatch(/sends anyone to Manage Data \(build\.R8\)/);
    // Helpdesk 13's build was sent back four times on 12/24, the last for suspensions, merging accounts and signing for others: 4.14 of the approved plan leaves them out.
    expect(parseDoneWhen(build).find((x) => x.id === 'C13')!.text).toMatch(/\*Deliberately not tools\* \(4\.14\) is such a reason.*never ask for what it leaves out/s);
    expect(build).toMatch(/3a\. \*\*The AI helpdesk\*\*.*\*Deliberately not tools\*, section 4\.14/);
    expect(fs.readFileSync(path.join(workflowDir(), 'templates', 'sections', 'hand-over.md'), 'utf8')).toContain('`**Helpdesk:**`');
    expect(ids(build.replace('{later_items}', () => laterItemsText([half()], hw)))).toEqual(ids(build));
    for (const more of [{ depends_on: [] }, { status: 'completed' }, { repo: '[[server_components]]' }]) expect(laterPhaseItems(hw, [hw, half(more)]), JSON.stringify(more)).toEqual([]);
    // Not through another item, as an ordinary later item would be.
    const between = work('Between', 'other', { phase: 'Phase 2', depends_on: ['[[Engine hw]]'] });
    expect(laterPhaseItems(hw, [hw, between, half({ depends_on: ['[[Between]]'] })])).toEqual([]);

    fs.mkdirSync(path.join(root, 'vault', 'Active'), { recursive: true });
    fs.mkdirSync(path.join(root, 'vault', 'Queued'), { recursive: true });
    const file = path.join(root, 'vault', 'Active', 'Engine hw.md');
    fs.writeFileSync(file, '---\nfileClass: Work item\n---\n# Engine hw\n');
    fs.writeFileSync(path.join(root, 'vault', 'Queued', 'App half.md'), `---\nfileClass: Work item\nrepo: "[[knottyyoga]]"\ndoc: ${JSON.stringify(doc)}\nphase: "1"\nstatus: queued\ndepends_on:\n  - "[[Engine hw]]"\n---\n# App half\n`);
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, "process.stdout.write('VERDICT: pass\\n');\n");
    process.env.WST_CLAUDE = fake;
    const prompt = path.join(workflowDir(), 'prompts', 'build.md');
    const c = parseDoneWhen(fs.readFileSync(prompt, 'utf8')).find((x) => x.id === 'C11')!;
    const run = path.join(root, 'run-split');
    fs.mkdirSync(run);
    expect(runJudge(c, { item: { ...hw, path: file }, stage: 'build', closer: 'requestReview', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []).ok).toBe(true);
    const seen = fs.readFileSync(path.join(run, 'evidence', 'phase-items.md'), 'utf8');
    expect(seen).toContain('- C1 *(judge)* The app uses it.');
    expect(seen).not.toContain('Phase 2');

    // A note a stage filed while building the item, and a plan that doesn't name the item.
    plan('filed_from: "[[Engine hw]]"\n');
    expect(laterPhaseItems(hw, [hw, half()])).toEqual([]);
    plan('', 'elsewhere');
    expect(laterPhaseItems(hw, [hw, half()])).toEqual([]);
  });

  it("is in the judge's evidence, and C11 and the build's step 5a go by it", () => {
    const vault = path.join(root, 'vault');
    const note = (folder: string, name: string, repo: string, depends: string): string => {
      const file = path.join(vault, folder, `${name}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `---\nfileClass: Work item\nrepo: "[[${repo}]]"\ndoc: C:\\docs\\Plan.md\nphase: Phase 3\nstatus: queued\ndepends_on:${depends}\n---\n# ${name}\n`);
      return file;
    };
    const file = note('Active', 'Engine hw', 'server_components', '');
    note('Queued', 'App takes it', 'knottyyoga', '\n  - "[[Engine hw]]"');
    const fake = path.join(root, 'fake-claude.mjs');
    fs.writeFileSync(fake, "process.stdout.write('VERDICT: pass\\n');\n");
    process.env.WST_CLAUDE = fake;
    const prompt = path.join(workflowDir(), 'prompts', 'build.md');
    const text = fs.readFileSync(prompt, 'utf8');
    const c = parseDoneWhen(text).find((x) => x.id === 'C11')!;
    const judged = (item: Item, run: string): string => {
      fs.mkdirSync(run, { recursive: true });
      expect(runJudge(c, { item, stage: 'build', closer: 'requestReview', promptFile: prompt, run, folder: '', values: {}, conditions: new Set() }, []).ok).toBe(true);
      return path.join(run, 'evidence', 'phase-items.md');
    };
    expect(fs.readFileSync(judged({ ...hw, path: file }, path.join(root, 'run-hw')), 'utf8')).toContain('- **App takes it**, in knottyyoga');
    expect(fs.existsSync(judged({ ...app, path: path.join(vault, 'Queued', 'App takes it.md') }, path.join(root, 'run-app')))).toBe(false);
    expect(c.text).toContain('phase-items.md');
    expect(text).toContain('{later_items}');
  });
});
