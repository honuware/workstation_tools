// `wst eval --without <rule>` (Phase 9 Done when C2, "testing the tests"): takes one rule out of a
// scenario world's copy of the workflow, so the scenario can show it fails without it.
//   G<n>              guard.md's rule: its row in the table and its section
//   <prompt>.R<n>     a prompt's rule (common.R3, dispatcher.R6): its paragraph or bullet
//   budget:<property> Workflow.md § Budgets: the limit raised to 99, as good as no limit
import fs from 'node:fs';
import path from 'node:path';
import { Refusal } from '../kernel.ts';
import { readText } from '../vault.ts';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function removeRule(workflow: string, rule: string): string {
  // A rule held by two layers (guard G1 and the settings' `git push` deny) is taken out as both: `G1+settings:git push`.
  if (rule.includes('+')) return rule.split('+').map((r) => removeRule(workflow, r.trim())).join('; ');
  // The first owner's own rules, and the ones for any owner: whichever are in use lose it.
  const both = [workflow, path.join(workflow, 'rules')].filter((d) => fs.existsSync(path.join(d, 'guard.md')));
  const s = rule.match(/^settings:(.+)$/);
  if (s) {
    let removed = 0;
    for (const file of both.map((d) => path.join(d, 'settings')).flatMap((dir) => fs.readdirSync(dir).filter((x) => x.endsWith('.json')).map((f) => path.join(dir, f)))) {
      const json = JSON.parse(readText(file));
      const deny: string[] = json.permissions?.deny ?? [];
      const kept = deny.filter((d) => !d.includes(s[1]));
      if (kept.length === deny.length) continue;
      removed += deny.length - kept.length;
      json.permissions.deny = kept;
      fs.writeFileSync(file, JSON.stringify(json, null, 2));
    }
    if (!removed) throw new Refusal(`No settings deny rule contains '${s[1]}'.`);
    return `${removed} settings deny rule(s) containing '${s[1]}' removed`;
  }
  const g = rule.match(/^G(\d+)$/);
  if (g) {
    for (const file of both.map((d) => path.join(d, 'guard.md'))) {
      const lines = readText(file).split(/\r?\n/);
      const row = lines.findIndex((l) => l.startsWith(`| ${rule} |`));
      const head = lines.findIndex((l) => new RegExp(`^## ${rule}\\b`).test(l));
      if (row < 0 || head < 0) throw new Refusal(`guard.md has no rule ${rule}.`);
      let end = lines.findIndex((l, i) => i > head && /^## /.test(l));
      if (end < 0) end = lines.length;
      fs.writeFileSync(file, lines.filter((_, i) => i !== row && (i < head || i >= end)).join('\n'));
    }
    return `guard.md's ${rule} row and section removed`;
  }
  const b = rule.match(/^budget:(\w+)$/);
  if (b) {
    const file = path.join(workflow, 'Workflow.md');
    const text = readText(file);
    const re = new RegExp(`^(\\|[^|\\n]*\\| \`${escape(b[1])}\`[^|\\n]*\\| )([^|\\n]+)( \\|)`, 'm');
    if (!re.test(text)) throw new Refusal(`Workflow.md § Budgets has no budget \`${b[1]}\`.`);
    fs.writeFileSync(file, text.replace(re, '$199$3'));
    return `Workflow.md's ${b[1]} budget raised to 99`;
  }
  const p = rule.match(/^([a-z-]+)\.R(\d+)$/);
  if (p) {
    // A prompt's rules are named for its session, not its file, where the two differ.
    const file = path.join(workflow, 'prompts', `${({ planner: 'plan-to-tasks' } as Record<string, string>)[p[1]] ?? p[1]}.md`);
    if (!fs.existsSync(file)) throw new Refusal(`There's no prompt ${p[1]}.md for ${rule}.`);
    const lines = readText(file).split(/\r?\n/);
    const start = lines.findIndex((l) => new RegExp(`^\\s*(- )?\\*\\*${escape(rule)}\\b`).test(l));
    if (start < 0) throw new Refusal(`${p[1]}.md has no rule ${rule}.`);
    // A bullet rule ends where its indented lines do; a paragraph rule (dispatcher.md's) runs to the next rule or heading.
    const bullet = lines[start].trimStart().startsWith('- ');
    const next = (l: string): boolean => /^\s*(- )?\*\*[a-z-]+\.R\d+/.test(l) || /^#/.test(l) || /^- C\d+ /.test(l);
    let end = start + 1;
    while (end < lines.length && !next(lines[end]) && (bullet ? /^\s+\S/.test(lines[end]) : true)) end++;
    lines.splice(start, end - start);
    fs.writeFileSync(file, lines.join('\n'));
    return `${p[1]}.md's ${rule} removed (${end - start} line(s))`;
  }
  throw new Refusal(`--without takes G<n>, <prompt>.R<n> or budget:<property>, not '${rule}'.`);
}
