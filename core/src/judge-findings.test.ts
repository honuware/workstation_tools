// The judge reads the item's findings, with their replays (Server errors shown as raw codes, 12/19: a judge
// sent a break-it fix back three times for fixing inputs the findings' own steps named).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDoneWhen } from './criteria.ts';
import type { Item } from './items.ts';
import { workflowDir } from './paths.ts';
import { runJudge } from './validator.ts';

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
