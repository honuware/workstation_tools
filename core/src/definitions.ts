// The definitions the kernel enforces, read from the Markdown (plan D17: "change a value there,
// not in code"): Workflow.md's tables, state.md's owners and values, guard.md's rules. A table
// the kernel can't read stops it, naming the line.
import fs from 'node:fs';
import path from 'node:path';
import { rulesDir, workflowDir } from './paths.ts';
import { codeWords, readTable, VaultError, readText } from './vault.ts';
import type { TableRow } from './vault.ts';

export interface StageDef {
  name: string;
  model: string;
  effort: string;
  settings: string;
  prompt: string;
  closer: string;
  maxTurns: number;
  maxSpend: number;
  needsSlot: boolean;
  paysWith: string;
  line: number;
}

export interface CloserDef {
  closer: string;
  stage: string;
  takes: string;
  also: string;
}

export interface TransitionRow {
  from: string;
  event: string;
  to: string;
  tells: string;
  line: number;
}

export interface Workflow {
  file: string;
  stages: Map<string, StageDef>;
  /** Sessions that aren't stages of an item: dispatcher, planner, judge, summary. */
  sessions: Map<string, StageDef>;
  closers: Map<string, CloserDef>;
  transitions: TransitionRow[];
  /** Budget property -> limit, for the budgets with a whole-number limit. */
  budgets: Map<string, number>;
  /** Finding kind -> the priority of the work item it becomes. */
  findingPriority: Map<string, string>;
}

function read(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    throw new VaultError(`${path.basename(file)} can't be read (${file}).`);
  }
}

function whole(row: TableRow, column: string, file: string): number {
  const v = Number(row.cells[column]);
  if (!Number.isFinite(v)) throw new VaultError(`${file}:${row.line}: "${row.cells[column]}" in ${column} isn't a number.`);
  return v;
}

function stageRows(rows: TableRow[], key: string, file: string): Map<string, StageDef> {
  const out = new Map<string, StageDef>();
  for (const r of rows) {
    const c = r.cells;
    out.set(c[key], {
      name: c[key],
      model: c.Model,
      effort: c.Effort,
      settings: c.Settings,
      prompt: c.Prompt,
      closer: c.Closer,
      maxTurns: whole(r, 'Max turns', file),
      maxSpend: whole(r, 'Max spend (USD)', file),
      needsSlot: (c['Needs a slot'] ?? 'no') === 'yes',
      paysWith: c['Pays with'],
      line: r.line,
    });
  }
  return out;
}

let cachedWorkflow: { dir: string; value: Workflow } | null = null;

export function loadWorkflow(dir = workflowDir()): Workflow {
  if (cachedWorkflow?.dir === dir) return cachedWorkflow.value;
  const file = path.join(dir, 'Workflow.md');
  const label = 'Workflow.md';
  const text = read(file);
  const stages = stageRows(
    readTable(text, label, 'Stages', ['Stage', 'Model', 'Effort', 'Settings', 'Prompt', 'Closer', 'Max turns', 'Max spend (USD)', 'Needs a slot', 'Pays with']),
    'Stage',
    label,
  );
  const sessions = stageRows(
    readTable(text, label, 'Stages', ['Session', 'Model', 'Effort', 'Settings', 'Prompt', 'Closer', 'Max turns', 'Max spend (USD)', 'Pays with']),
    'Session',
    label,
  );
  const closers = new Map<string, CloserDef>();
  for (const r of readTable(text, label, 'Closers', ['Closer', 'Stage', 'Takes', 'Also'])) {
    closers.set(r.cells.Closer, { closer: r.cells.Closer, stage: r.cells.Stage, takes: r.cells.Takes, also: r.cells.Also });
    if (!stages.has(r.cells.Stage) && !sessions.has(r.cells.Stage)) {
      throw new VaultError(`${label}:${r.line}: the closer ${r.cells.Closer} names the stage "${r.cells.Stage}", which isn't in the Stages tables.`);
    }
  }
  const transitions = readTable(text, label, 'Transitions', ['From (status / stage)', 'Event', 'To (status / stage)', 'Tells the owner']).map((r) => ({
    from: r.cells['From (status / stage)'],
    event: r.cells.Event,
    to: r.cells['To (status / stage)'],
    tells: r.cells['Tells the owner'],
    line: r.line,
  }));
  const budgets = new Map<string, number>();
  for (const r of readTable(text, label, 'Budgets', ['Budget', 'Property', 'Limit', 'When it runs out'])) {
    const limit = r.cells.Limit.match(/^(\d+)\b/);
    const names = codeWords(r.cells.Property).filter((w) => !w.endsWith('.md'));
    if (limit && names.length) budgets.set(names[0], Number(limit[1]));
  }
  const findingPriority = new Map<string, string>();
  for (const r of readTable(text, label, 'Findings', ['Kind', 'Priority of the work item it becomes', 'Tells the owner'])) {
    findingPriority.set(r.cells.Kind, codeWords(r.cells['Priority of the work item it becomes'])[0] ?? '');
  }
  const value: Workflow = { file, stages, sessions, closers, transitions, budgets, findingPriority };
  cachedWorkflow = { dir, value };
  return value;
}

export function budget(workflow: Workflow, property: string): number {
  const limit = workflow.budgets.get(property);
  if (limit === undefined) throw new VaultError(`Workflow.md § Budgets has no whole-number limit for \`${property}\`.`);
  return limit;
}

// ---------------------------------------------------------------- state.md

/** A value in a settings table of Workflow.md (`## <section>`, the row `| <name> | <value> |`), or ''. */
export function workflowSetting(section: string, name: string): string {
  const text = readText(path.join(workflowDir(), 'Workflow.md'));
  const start = text.indexOf(`## ${section}`);
  const body = start < 0 ? '' : text.slice(start, text.indexOf('\n## ', start + 3) < 0 ? undefined : text.indexOf('\n## ', start + 3));
  const row = body.split(/\r?\n/).find((l) => l.startsWith(`| ${name} |`));
  return row?.split('|')[2]?.trim() ?? '';
}

/** Who may write a property. `owner` is the person whose system this is, whatever state.md calls them. */
export type Owner = 'owner' | 'kernel' | 'createTask' | 'recordFinding' | 'stage';

export interface PropertyRule {
  name: string;
  owner: Owner;
  /** The values it may take, when state.md lists them; null when it describes them in words. */
  values: string[] | null;
  allowEmpty: boolean;
  wholeNumber: boolean;
  /** "a stage in Workflow.md § Stages, or empty". */
  stageName: boolean;
  line: number;
}

export interface SectionRule {
  /** The section's heading, or (top) / (stack notice). */
  section: string;
  /** Stage names that may write it. */
  stages: string[];
  /** The kernel writes it (a closer copies a file in). */
  kernel: boolean;
  ownerWrites: boolean;
  line: number;
}

export interface StateRules {
  item: Map<string, PropertyRule>;
  finding: Map<string, PropertyRule>;
  status: Map<string, PropertyRule>;
  sections: SectionRule[];
}

/**
 * What state.md calls the owner: the word its § Owners gives for what's "written by you in Obsidian". The first
 * owner's file has a name there, and the one every owner can use says `owner`.
 */
function ownersWord(text: string, file: string): string {
  const word = text.match(/^- \*\*(\S+):\*\* written by you in Obsidian\b/m)?.[1];
  if (!word) throw new VaultError(`${file}: its **Owners:** list has no line for what is "written by you in Obsidian", so nobody could be told apart from the kernel.`);
  return word;
}

function ownerOf(cell: string, owner: string, file: string, line: number): Owner {
  const word = cell.replace(/\*/g, '').trim().split(/[\s;(,]/)[0];
  if (word === owner) return 'owner';
  if (['kernel', 'createTask', 'recordFinding'].includes(word)) return word as Owner;
  throw new VaultError(`${file}:${line}: the owner "${cell}" isn't ${owner}, kernel, createTask or recordFinding.`);
}

function propertyRules(rows: TableRow[], owner: string, file: string): Map<string, PropertyRule> {
  const out = new Map<string, PropertyRule>();
  for (const r of rows) {
    const values = r.cells.Values ?? '';
    const names = codeWords(r.cells.Property);
    const prose = values.replace(/`[^`]*`/g, '').replace(/\bor\b|\bempty\b|[,;…\s]/g, '');
    const enumerated = codeWords(values).length > 0 && prose === '' && !values.includes('…');
    for (const name of names) {
      out.set(name, {
        name,
        owner: ownerOf(r.cells.Owner, owner, file, r.line),
        values: enumerated ? codeWords(values) : null,
        allowEmpty: /\bempty\b/.test(values) || !enumerated,
        wholeNumber: /^(an? )?whole numbers?$/.test(values.trim()),
        stageName: values.startsWith('a stage in `Workflow.md` § Stages'),
        line: r.line,
      });
    }
  }
  return out;
}

let cachedState: { dir: string; value: StateRules } | null = null;

export function loadState(dir = rulesDir()): StateRules {
  if (cachedState?.dir === dir) return cachedState.value;
  const label = 'state.md';
  const text = read(path.join(dir, label));
  const person = ownersWord(text, label);
  const writes = new RegExp(`(?<![\\w-])${person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
  const item = propertyRules(readTable(text, label, 'Work item: properties', ['Property', 'Owner', 'Values', 'What it is']), person, label);
  const finding = propertyRules(readTable(text, label, 'Finding note (`Findings\\`)', ['Property', 'Owner', 'Values']), person, label);
  const status = propertyRules(readTable(text, label, "`Status.md` (the work vault's top)", ['Property', 'Owner', 'What']), person, label);
  const stageNames = [...loadWorkflow().stages.keys()];
  const sections: SectionRule[] = readTable(text, label, 'Work item: sections', ['Section', 'Owner', 'Format']).map((r) => {
    const cell = r.cells.Section;
    const heading = cell.match(/^`## (.+)`$/);
    const section = heading ? heading[1] : cell.startsWith('title line') ? '(top)' : cell.startsWith('the stack notice') ? '(stack notice)' : '';
    if (!section) throw new VaultError(`${label}:${r.line}: the section "${cell}" isn't a \`## heading\`, the title line or the stack notice.`);
    const owner = r.cells.Owner;
    return {
      section,
      // `any stage` is every one of them (Decision needed): read as no stage's name, it refused 15 closes from 12/20 to 12/29.
      stages: /^any stage\b/.test(owner) ? stageNames : stageNames.filter((s) => new RegExp(`(?<![\\w-])${s}(?![\\w-])`).test(owner)),
      kernel: /\bkernel\b/.test(owner),
      ownerWrites: writes.test(owner),
      line: r.line,
    };
  });
  const value = { item, finding, status, sections };
  cachedState = { dir, value };
  return value;
}

/**
 * Refuses a write state.md doesn't allow: a property it doesn't list, a value it doesn't allow,
 * or a writer that isn't the property's owner (the owner check, 7.3).
 */
export function checkWrite(
  rules: Map<string, PropertyRule>,
  values: Record<string, unknown>,
  writer: Owner,
  stages: Set<string>,
  also: Owner[] = [],
): void {
  for (const [key, value] of Object.entries(values)) {
    const rule = rules.get(key);
    if (!rule) throw new VaultError(`\`${key}\` isn't a property state.md lists; nothing was written.`);
    const owners: Owner[] = [writer, ...also];
    if (writer === 'createTask' || writer === 'recordFinding') owners.push('kernel');
    if (!owners.includes(rule.owner)) {
      throw new VaultError(`\`${key}\` is ${rule.owner === 'owner' ? 'the owner' : rule.owner}'s to write (state.md line ${rule.line}), not the ${writer}'s; nothing was written.`);
    }
    const items = Array.isArray(value) ? value : [value];
    for (const v of items) {
      const text = v === null || v === undefined ? '' : String(v);
      if (text === '') {
        if (!rule.allowEmpty && !rule.wholeNumber) throw new VaultError(`\`${key}\` can't be empty (state.md line ${rule.line}).`);
        continue;
      }
      if (rule.values && !rule.values.includes(text)) {
        throw new VaultError(`\`${key}: ${text}\` isn't allowed; state.md line ${rule.line} allows ${rule.values.join(', ')}.`);
      }
      if (rule.wholeNumber && !/^\d+$/.test(text)) throw new VaultError(`\`${key}: ${text}\` isn't a whole number (state.md line ${rule.line}).`);
      if (rule.stageName && !stages.has(text)) throw new VaultError(`\`${key}: ${text}\` isn't a stage in Workflow.md § Stages.`);
    }
  }
}

// ---------------------------------------------------------------- guard.md

export interface GuardRule {
  id: string;
  title: string;
  pattern: string;
  /** Stages it applies to; empty means every session. */
  appliesTo: string[];
  refuses: string[];
  allows: string[];
  line: number;
}

/** The first backticked command in each " · "-separated example. */
function examples(line: string): string[] {
  const list = line.replace(/^- \*\*(Refuses|Allows)\*\*[^:]*:\*\*\s*|^- \*\*(Refuses|Allows)(\*\*)?\s*\([^)]*\):(\*\*)?\s*/, '');
  return list
    .split(' · ')
    .map((part) => part.match(/`([^`]+)`/)?.[1])
    .filter((x): x is string => !!x);
}

/** guard.md's rules. Throws when the file can't be read or a rule has no pattern: the guard then refuses everything. */
export function loadGuardRules(dir = rulesDir()): GuardRule[] {
  const text = read(path.join(dir, 'guard.md'));
  const lines = text.split(/\r?\n/);
  const rules: GuardRule[] = [];
  for (let n = 0; n < lines.length; n++) {
    const h = lines[n].match(/^## (G\d+|E\d+) (.*)$/);
    if (!h) continue;
    let end = lines.findIndex((l, i) => i > n && l.startsWith('## '));
    if (end < 0) end = lines.length;
    const body = lines.slice(n + 1, end);
    const fence = body.indexOf('```regex');
    const rule: GuardRule = { id: h[1], title: h[2], pattern: '', appliesTo: [], refuses: [], allows: [], line: n + 1 };
    if (fence >= 0) rule.pattern = body[fence + 1] ?? '';
    for (const l of body) {
      // The stages are the line's first sentence: "**Applies to:** `breakit`, `explore`. …".
      if (l.startsWith('**Applies to:**')) rule.appliesTo = codeWords(l.split(/\.\s/)[0]);
      if (l.startsWith('- **Refuses')) rule.refuses = examples(l);
      if (l.startsWith('- **Allows')) rule.allows = examples(l);
    }
    if (h[1].startsWith('G') && !rule.pattern) throw new VaultError(`guard.md:${n + 1}: ${h[1]} has no \`\`\`regex block.`);
    rules.push(rule);
  }
  if (!rules.some((r) => r.id.startsWith('G'))) throw new VaultError('guard.md has no rules.');
  return rules;
}
