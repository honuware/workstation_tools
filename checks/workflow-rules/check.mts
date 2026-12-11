// Checks the Markdown workflow (Phase 6 and 6c, Done when C2): every numbered rule carries a
// `(check: …)`, every Done when criterion has a kind, every prompt but the two shared ones ends
// with a Done when, no changing placeholder comes before a prompt's `## This request` (so the
// fixed part is cached), and every placeholder a prompt uses is in Workflow.md's table.
//
// Run: node --experimental-strip-types --no-warnings checks/workflow-rules/check.mts [workflow folder]
// Prints one line per problem and exits 1, or prints CLEAN and exits 0.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KINDS = /^(command|judge|trace)/;
const RULE = /^\s*- \*\*([a-z-]+\.R\d+|DR\d+) /;
// Placeholders that change only when Mason edits a file, so they may sit in the cached part.
const STABLE = new Set(['design_rules', 'house_rules', 'proposed_decided']);
const NO_DONE_WHEN = new Set(['common.md', 'dispatcher.md', 'judge.md']);

function markdownFiles(folder: string): string[] {
  if (!fs.existsSync(folder)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) found.push(...markdownFiles(full));
    else if (full.endsWith('.md')) found.push(full);
  }
  return found;
}

// A rule is its own line plus the indented lines under it (a rule with a numbered list carries
// its check on the list's last line).
function ruleText(lines: string[], start: number): string {
  let end = start + 1;
  while (end < lines.length && /^\s{2,}\S/.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

export function checkWorkflow(root: string): { files: number; problems: string[] } {
  const files = ['prompts', 'agents', 'skills', 'evals', 'templates'].flatMap((d) => markdownFiles(path.join(root, d)));
  for (const f of ['Design rules.md', 'Personas.md', 'Proposed rules.md']) {
    if (fs.existsSync(path.join(root, f))) files.push(path.join(root, f));
  }
  const workflow = fs.readFileSync(path.join(root, 'Workflow.md'), 'utf8');
  const tableStart = workflow.indexOf('## Placeholders');
  const defined = new Set(
    [...workflow.slice(Math.max(tableStart, 0)).matchAll(/`\{([a-z_]+)\}`/g)].map((m) => m[1]),
  );
  const problems: string[] = [];
  for (const file of files) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const text = fs.readFileSync(file, 'utf8');
    let inFence = false;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (line.startsWith('```')) inFence = !inFence;
      if (inFence) return;
      const at = `${rel}:${index + 1}`;
      if (RULE.test(line) && !ruleText(lines, index).includes('(check:')) problems.push(`${at} rule without a check`);
      if (/^- C\d+ /.test(line)) {
        const kind = line.match(/^- C\d+ \*\(([^)]*)\)\*/);
        if (!kind) problems.push(`${at} criterion without a kind`);
        else if (!KINDS.test(kind[1])) problems.push(`${at} criterion with an unknown kind "${kind[1]}"`);
      }
    });
    if (!rel.startsWith('prompts/')) continue;
    if (!NO_DONE_WHEN.has(path.basename(file)) && !text.includes('## Done when')) problems.push(`${rel} has no Done when`);
    const requestAt = text.indexOf('## This request');
    if (requestAt >= 0) {
      for (const m of text.slice(0, requestAt).matchAll(/\{([a-z_]+)\}/g)) {
        if (!STABLE.has(m[1])) problems.push(`${rel} {${m[1]}} comes before ## This request`);
      }
    }
    for (const m of text.replace(/```[\s\S]*?```/g, '').matchAll(/\{([a-z_]+)\}/g)) {
      if (!defined.has(m[1])) problems.push(`${rel} {${m[1]}} isn't in Workflow.md's placeholder table`);
    }
  }
  return { files: files.length, problems: [...new Set(problems)] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'workflow');
  const { files, problems } = checkWorkflow(root);
  console.log(`${files} files checked`);
  console.log(problems.length ? problems.join('\n') : 'CLEAN');
  process.exitCode = problems.length ? 1 : 0;
}
