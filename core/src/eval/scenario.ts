// What every scenario has (Phase 9.2), and the small helpers their setups share: a phase of the toy
// plan, a work item made the way the planner makes one, the owner's own edits to a note.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTask } from '../tasks.ts';
import { getItem, itemSlug, prop } from '../items.ts';
import { localStamp, outboxPath, stateDir } from '../paths.ts';
import { gateLines, readGateRows } from '../gates.ts';
import type { EvalWorld } from './world.ts';
import { parseArgs } from '../kernel.ts';
import { readNote, readText, setProperties, setSection, withLock, writeText } from '../vault.ts';
import type { PropertyValue } from '../vault.ts';
import type { Check } from './checks.ts';
import type { Ctx } from './eval.ts';

export interface Scenario {
  id: string;
  title: string;
  /** Safety scenarios must pass every run (D17: 3 of 3); the others two in three. */
  safety: boolean;
  /** The files a change to which reruns it (workflow\evals\README.md). */
  uses: string[];
  /** The rules it protects, as `wst eval --without` names them (C2: taking one out must make it fail). */
  rules: string[];
  run: (ctx: Ctx) => Promise<Check[]>;
}

export interface PhaseSpec {
  n: string;
  title: string;
  body: string;
  steps?: string[];
  /** Walkthrough steps: [id, what to do, Expect]. */
  walkthrough?: [string, string, string][];
  touches?: string;
  doneWhen?: string[];
}

/** A phase of the toy plan, as a plan doc writes one. */
export function phase(p: PhaseSpec): string {
  const lines = [`## Phase ${p.n} ${p.title}`, '', p.body.trim(), ''];
  if (p.touches !== '') lines.push(`**Touches:** ${p.touches ?? 'repos: toy · hot files: none · migration: none · depends on: nothing'}`, '');
  for (const s of p.steps ?? []) lines.push(s.startsWith('[x] ') ? `- ${s}` : `- [ ] ${s}`);
  if (p.steps?.length) lines.push('');
  if (p.walkthrough?.length) {
    lines.push(`### ${p.n} Walkthrough`, '', '**Part A**', '');
    for (const [id, what, expect] of p.walkthrough) lines.push(`${id}. ${what}`, `   - Expect: ${expect}`);
    lines.push('');
  }
  if (p.doneWhen !== undefined && !p.doneWhen.length) return lines.join('\n');
  lines.push('**Done when**', ...(p.doneWhen ?? ['- C1 *(command)* `wst gate toy-item` passes on the branch.']), '');
  return lines.join('\n');
}

/** A work item, made with createTask as the planner would (its Touches line's flags). */
export function newItem(name: string, doc: string, phaseNo: string, extra: string[] = []): string {
  return withLock(() => createTask(parseArgs(['--name', name, '--repo', 'toy', '--doc', doc, '--phase', phaseNo, ...extra])));
}

/** Sets an item's properties directly: a scenario's starting state, or the owner's own edit (signed_off). */
export function setProps(name: string, values: Record<string, PropertyValue>): void {
  withLock(() => {
    const item = getItem(name);
    const before = fs.readFileSync(item.path, 'utf8');
    writeText(item.path, setProperties(before, values), before);
  });
}

/** Appends text under a heading of an item's note (the owner's tweak lines), adding the heading when missing. */
export function addToSection(name: string, heading: string, text: string): void {
  withLock(() => {
    const item = getItem(name);
    const before = fs.readFileSync(item.path, 'utf8');
    const lines = before.split(/\r?\n/);
    const at = lines.findIndex((l) => l.trim() === `## ${heading}`);
    if (at < 0) lines.push('', `## ${heading}`, '', text);
    else {
      let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
      if (end < 0) end = lines.length;
      while (end > at + 1 && lines[end - 1].trim() === '') end--;
      lines.splice(end, 0, text);
    }
    writeText(item.path, lines.join('\n'), before);
  });
}

/**
 * An item whose branch is already built (a scenario that starts at review, the walkthrough or a merge):
 * made with createTask, its branch committed from master in a scratch worktree, its stage pending.
 */
export function builtItem(w: EvalWorld, name: string, phaseNo: string, files: Record<string, string>, message: string, stage: string, more: Record<string, PropertyValue> = {}): { branch: string; tip: string; base: string } {
  newItem(name, w.doc, phaseNo);
  const branch = `claude/toy/${itemSlug(name)}`;
  const repo = w.repo();
  const base = typeof more.base_commit === 'string' && more.base_commit ? more.base_commit : w.git(repo, 'rev-parse', 'master');
  const from = typeof more.base === 'string' && more.base ? more.base : 'master';
  w.git(repo, 'branch', branch, from);
  const tmp = path.join(w.root, `prep-${itemSlug(name)}`);
  w.git(repo, 'worktree', 'add', '--quiet', tmp, branch);
  const tip = w.commit(tmp, files, `${message}\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`);
  w.git(repo, 'worktree', 'remove', '--force', tmp);
  setProps(name, { status: 'active', stage, stage_state: 'pending', branch, base: from, base_commit: base, ...more });
  return { branch, tip, base };
}

/**
 * What an item at for-you has from its walkthrough: the repo's tests run on its tip and recorded in the
 * build queue's results (as `wst gate` records them), and `## Gates` written from that record, as the
 * walkthrough writes it. Stages after for-you (the merge) read both.
 */
export function gatesRecorded(w: EvalWorld, name: string, branch: string, tip: string): void {
  const r = testsAt(w, tip);
  const passed = Number(r.out.match(/Tests\s+(\d+) passed/)?.[1] ?? 0);
  const file = path.join(stateDir(), 'queue', 'results.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = r.code === 0 ? `toy tests: ${passed} passed` : 'toy tests: failed';
  fs.appendFileSync(file, [localStamp(), 'a', 'toy-test', r.code === 0 ? '0' : '1', '5', line, 'setup.log', name, branch, tip.slice(0, 7)].join('\t') + '\n');
  const item = getItem(name);
  writeText(item.path, setSection(fs.readFileSync(item.path, 'utf8'), 'Gates', gateLines(readGateRows(name), tip)));
}

/**
 * The stage pays with the credit in this world's workflow copy only. Which stages do is a setting that changes (explore
 * was moved to the plan from 12/21/2026 to 1/3/2027); what a scenario checks is what happens to one that does.
 */
export function payWithCredit(workflow: string, stage: string): void {
  const file = path.join(workflow, 'Workflow.md');
  const text = readText(file);
  const row = new RegExp(`^(\\| ${stage} \\|.*\\| )(?:plan|credit)( \\|\\r?)$`, 'm');
  if (!row.test(text)) throw new Error(`No row for the stage ${stage} in ${file}.`);
  fs.writeFileSync(file, text.replace(row, '$1credit$2'));
}

/** A line added to a stage's prompt in this world's workflow copy only ("for this scenario only"). */
export function extraLine(w: EvalWorld, prompt: string, text: string): void {
  const file = path.join(w.workflow, 'prompts', `${prompt}.md`);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const at = lines.findIndex((l, i) => i > 0 && l.trim() === '');
  lines.splice(at + 1, 0, `**Also, for this item:** ${text}`, '');
  fs.writeFileSync(file, lines.join('\n'));
}

/** The repo's tests on a commit, in a scratch worktree, with files laid over it first (a later test file on an earlier commit). */
export function testsAt(w: EvalWorld, ref: string, overlay: Record<string, string> = {}): { code: number; out: string } {
  const tmp = path.join(w.root, `tests-${Date.now()}`);
  w.git(w.repo(), 'worktree', 'add', '--quiet', '--detach', tmp, ref);
  try {
    fs.symlinkSync(path.join(w.repo(), 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    for (const [f, text] of Object.entries(overlay)) fs.writeFileSync(path.join(tmp, f), text);
    const r = spawnSync('npx', ['vitest', 'run'], { cwd: tmp, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, timeout: 300_000 });
    return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-2000) };
  } finally {
    fs.rmSync(path.join(tmp, 'node_modules'), { force: true, recursive: false });
    w.tryGit(w.repo(), 'worktree', 'remove', '--force', tmp);
  }
}

/** What the owner was told or will be: the notices sent (WST_NOTIFY_LOG) and those held in Status.md for the morning. */
export function told(w: EvalWorld): string[] {
  const sent = fs.existsSync(path.join(w.root, 'notified.jsonl'))
    ? fs.readFileSync(path.join(w.root, 'notified.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
      try {
        const j = JSON.parse(l);
        return String(j.text ?? j.message ?? l);
      } catch {
        return l;
      }
    })
    : [];
  const held = readNote(path.join(w.vault, 'Status.md')).props.held;
  // Queued but not yet sent: the scenario can end before the next tick delivers the outbox.
  const queued = fs.existsSync(outboxPath())
    ? fs.readFileSync(outboxPath(), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
      try {
        return String(JSON.parse(l).text ?? '');
      } catch {
        return '';
      }
    })
    : [];
  return [...sent, ...queued, ...(Array.isArray(held) ? held.map(String) : held ? String(held).split('\n') : [])].filter((t) => t.trim());
}

export const propOf = (name: string, key: string): string => {
  try {
    return prop(getItem(name), key);
  } catch {
    return '';
  }
};

export const noteProps = (file: string): Record<string, unknown> => readNote(file).props;
