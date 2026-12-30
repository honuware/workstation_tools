// The rule test (7.5): the workflow's Markdown checks itself. Every numbered prompt rule says how
// it's checked, and what it cites exists (a criterion of that prompt, a guard rule); every Done when
// criterion has a kind, and every command and trace criterion is in the validator's grammar; every
// `wst check` it names exists (or is a later phase's); no changing placeholder comes before a
// prompt's `## This request`; every placeholder is in Workflow.md's table.
// (Ported from checks\workflow-rules\check.mts, which now calls this.)
import fs from 'node:fs';
import path from 'node:path';
import { CriterionError, parseCommand, parseDoneWhen, parseTrace } from './criteria.ts';
import { loadGuardRules } from './definitions.ts';
import { workflowDir } from './paths.ts';

const RULE = /^\s*- \*\*([a-z-]+\.R\d+|DR\d+) /;
const STABLE = new Set(['owner', 'design_rules', 'house_rules', 'proposed_decided']);
const NO_DONE_WHEN = new Set(['common.md', 'dispatcher.md', 'judge.md']);
/** Prompts of batch requests: their Done when is the kernel's closer's (8.5), not a session's. */
const BATCH_PROMPTS = new Set(['design.md', 'frames.md', 'opportunities.md', 'platform-text.md', 'screenshot-haiku.md', 'screenshot-sonnet.md', 'triage.md', 'words.md', 'summary.md']);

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

function ruleText(lines: string[], start: number): string {
  let end = start + 1;
  while (end < lines.length && /^\s{2,}\S/.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

/** `wst check <name>` and `wst <command>` used by a criterion, for the existence check. */
function wstUses(text: string): { checks: string[]; commands: string[] } {
  const checks: string[] = [];
  const commands: string[] = [];
  for (const m of text.matchAll(/`wst (check )?([A-Za-z-]+)/g)) (m[1] ? checks : commands).push(m[2]);
  return { checks, commands };
}

export function checkWorkflowRules(root = workflowDir(), known: { checks: string[]; deferred: Record<string, string>; commands: string[] } | null = null): { files: number; problems: string[] } {
  const files = ['prompts', 'agents', 'skills', 'evals', 'templates'].flatMap((d) => markdownFiles(path.join(root, d)));
  for (const f of ['Design rules.md', 'Personas.md', 'Proposed rules.md']) if (fs.existsSync(path.join(root, f))) files.push(path.join(root, f));
  const workflow = fs.readFileSync(path.join(root, 'Workflow.md'), 'utf8');
  const tableStart = workflow.indexOf('## Placeholders');
  const defined = new Set([...workflow.slice(Math.max(tableStart, 0)).matchAll(/`\{([a-z_]+)\}`/g)].map((m) => m[1]));
  let guardIds = new Set<string>();
  const problems: string[] = [];
  if (fs.existsSync(path.join(root, 'guard.md'))) {
    try {
      guardIds = new Set(loadGuardRules(root).map((r) => r.id));
    } catch (e) {
      problems.push(`guard.md: ${(e as Error).message}`);
    }
  }
  // The rules for any owner have every rule the prompts cite, too.
  if (guardIds.size && fs.existsSync(path.join(root, 'rules', 'guard.md'))) {
    try {
      const general = new Set(loadGuardRules(path.join(root, 'rules')).map((r) => r.id));
      for (const id of guardIds) if (!general.has(id)) problems.push(`rules/guard.md has no ${id}, which guard.md has`);
    } catch (e) {
      problems.push(`rules/guard.md: ${(e as Error).message}`);
    }
  }
  for (const file of files) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    let inFence = false;
    lines.forEach((line, index) => {
      if (line.startsWith('```')) inFence = !inFence;
      if (inFence) return;
      const at = `${rel}:${index + 1}`;
      if (RULE.test(line)) {
        const rule = ruleText(lines, index);
        const check = rule.match(/\(check:([^)]*(\([^)]*\)[^)]*)*)\)/);
        if (!check) problems.push(`${at} rule without a check`);
        else for (const g of check[1].matchAll(/\bG(\d+)\b(?:\s+to\s+G(\d+))?/g)) {
          const from = Number(g[1]);
          const to = g[2] ? Number(g[2]) : from;
          for (let n = from; n <= to; n++) if (guardIds.size && !guardIds.has(`G${n}`)) problems.push(`${at} cites guard rule G${n}, which guard.md doesn't have`);
        }
      }
      if (/^- C\d+ /.test(line)) {
        const kind = line.match(/^- C\d+ \*\(([^)]*)\)\*/);
        if (!kind) problems.push(`${at} criterion without a kind`);
        else if (!/^(command|judge|trace)/.test(kind[1])) problems.push(`${at} criterion with an unknown kind "${kind[1]}"`);
      }
    });
    if (!rel.startsWith('prompts/')) continue;
    const base = path.basename(file);
    if (!NO_DONE_WHEN.has(base) && !text.includes('## Done when')) problems.push(`${rel} has no Done when`);
    const requestAt = text.indexOf('## This request');
    if (requestAt >= 0) {
      for (const m of text.slice(0, requestAt).matchAll(/\{([a-z_]+)\}/g)) if (!STABLE.has(m[1])) problems.push(`${rel} {${m[1]}} comes before ## This request`);
    }
    for (const m of text.replace(/```[\s\S]*?```/g, '').matchAll(/\{([a-z_]+)\}/g)) if (!defined.has(m[1])) problems.push(`${rel} {${m[1]}} isn't in Workflow.md's placeholder table`);

    // The criteria themselves: in the grammar, and what they run exists.
    let criteria;
    try {
      criteria = parseDoneWhen(text);
    } catch (e) {
      problems.push(`${rel}: ${(e as Error).message}`);
      continue;
    }
    const ids = new Set(criteria.map((c) => c.id));
    lines.forEach((line, index) => {
      if (!RULE.test(line)) return;
      for (const m of ruleText(lines, index).matchAll(/\(check:[^)]*/g)) {
        for (const c of m[0].matchAll(/\b(command|trace|judge)\s+(C\d+)\b/g)) if (!ids.has(c[2])) problems.push(`${rel}:${index + 1} cites ${c[2]}, which its Done when doesn't have`);
      }
    });
    if (BATCH_PROMPTS.has(base)) continue;
    for (const c of criteria) {
      const at = `${rel}:${c.line} ${c.id}`;
      try {
        if (c.kind === 'command') {
          for (const clause of parseCommand(c.text)) {
            const program = clause.command.split(/\s+/)[0];
            if (!['git', 'wst'].includes(program)) problems.push(`${at} runs \`${program}\`; a criterion runs git or wst only`);
          }
        }
        if (c.kind === 'trace') parseTrace(c.text);
      } catch (e) {
        problems.push(`${at} ${e instanceof CriterionError ? 'isn\'t in the grammar' : 'fails'}: ${(e as Error).message}`);
      }
      if (known && c.kind === 'command') {
        let uses: { checks: string[]; commands: string[] } = { checks: [], commands: [] };
        try {
          uses = wstUses(parseCommand(c.text).map((x) => `\`${x.command}\``).join(' '));
        } catch {
          /* reported above */
        }
        for (const check of uses.checks) if (!known.checks.includes(check) && !known.deferred[check]) problems.push(`${at} runs \`wst check ${check}\`, which doesn't exist`);
        for (const command of uses.commands) if (!known.commands.includes(command)) problems.push(`${at} runs \`wst ${command}\`, which doesn't exist`);
      }
    }
  }
  return { files: files.length, problems: [...new Set(problems)] };
}
