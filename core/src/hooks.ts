// The three hooks every stream session runs (workflow\hooks\hooks.json): the guard before each shell
// command, the Stop hook that keeps a stage going until its Done when's code checks pass and it has
// called its closer, and the StopFailure hook that records a usage limit.
import fs from 'node:fs';
import path from 'node:path';
import { ownClaimProblem } from './claims.ts';
import { guardCommand } from './guard.ts';
import { getItem, list, prop } from './items.ts';
import { appendJsonl, tell, writeItem } from './kernel.ts';
import { localStamp, looseHooksPath, now, stateDir } from './paths.ts';
import { recordUsageLimit } from './state.ts';
import { stageContext, unmetLines, validate } from './validator.ts';
import { withLock } from './vault.ts';

export interface HookResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface HookInput {
  tool_name?: string;
  tool_input?: { command?: string };
  cwd?: string;
  transcript_path?: string;
  session_id?: string;
  stop_hook_active?: boolean;
  error?: string;
  [key: string]: unknown;
}

function runOf(): string {
  if (process.env.WST_RUN) return process.env.WST_RUN;
  const item = process.env.WST_ITEM;
  if (!item) return '';
  try {
    return prop(getItem(item), 'run');
  } catch {
    return '';
  }
}

function record(entry: Record<string, unknown>, input: HookInput): void {
  const run = runOf();
  appendJsonl(run ? path.join(run, 'hooks.jsonl') : looseHooksPath(), { at: localStamp(), item: process.env.WST_ITEM ?? '', stage: process.env.WST_STAGE ?? '', ...entry });
  if (run && input.transcript_path) {
    try {
      fs.writeFileSync(path.join(run, 'transcript_path.txt'), input.transcript_path, 'utf8');
    } catch {
      /* the evidence falls back to session.jsonl */
    }
  }
}

function parse(stdin: string): HookInput | null {
  try {
    return JSON.parse(stdin.replace(/^﻿/, '')) as HookInput;
  } catch {
    return null;
  }
}

/** PreToolUse on Bash and PowerShell. Exit 2 with the reason on stderr refuses the command. */
export function guardHook(stdin: string): HookResult {
  const input = parse(stdin);
  if (!input) {
    record({ hook: 'guard', allow: false, rule: 'input', command: stdin.slice(0, 500) }, {});
    return { code: 2, stdout: '', stderr: "The stream guard couldn't read the hook's input, so it refuses the command." };
  }
  const command = input.tool_input?.command ?? '';
  // Another worker may have the stage by now, on the same branch: a session whose claim is over does nothing more.
  const over = ownClaimProblem();
  if (over) {
    record({ hook: 'guard', tool: input.tool_name ?? '', command, allow: false, rule: 'claim' }, input);
    return { code: 2, stdout: '', stderr: `${over} Stop here.` };
  }
  const verdict = guardCommand({ command, stage: process.env.WST_STAGE ?? '', item: process.env.WST_ITEM ?? '', check: process.env.WST_CHECK ?? '', cwd: input.cwd || process.cwd() });
  record({ hook: 'guard', tool: input.tool_name ?? '', command, allow: verdict.allow, rule: verdict.rule }, input);
  if (verdict.allow) return { code: 0, stdout: '', stderr: '' };
  const name = process.env.WST_ITEM;
  if (name) {
    try {
      withLock(() => {
        const item = getItem(name);
        const run = runOf();
        let n = 1;
        if (run && fs.existsSync(path.join(run, 'hooks.jsonl'))) {
          n = fs.readFileSync(path.join(run, 'hooks.jsonl'), 'utf8').split(/\r?\n/).filter((l) => l.includes('"hook":"guard"') && l.includes(`"rule":"${verdict.rule}"`) && l.includes('"allow":false')).length;
        }
        const notice = tell(item, 'guardRefused', { n: String(n), reason: `${verdict.rule}: ${command.slice(0, 80)}` }, verdict.rule);
        if (notice) writeItem(item, { notified: [...list(item, 'notified'), notice] });
      });
    } catch {
      /* telling the owner never changes the verdict */
    }
  }
  return { code: 2, stdout: '', stderr: verdict.reason };
}

/**
 * Stop: a stage session may stop only once its closer has run, or it has escalated. Until then it
 * is sent back with what its Done when still lacks (the command and trace checks and the ownership
 * checks; the judge answers only at the closer). Its turn cap (Workflow.md § Stages) ends a session
 * that can't, and `wst sessionEnded` counts the attempt.
 */
export function stopHook(stdin: string): HookResult {
  const input = parse(stdin) ?? {};
  const name = process.env.WST_ITEM;
  const stage = process.env.WST_STAGE;
  if (!name || !stage) return { code: 0, stdout: '', stderr: '' };
  const over = ownClaimProblem();
  if (over) {
    record({ hook: 'stop', allow: true, why: over }, input);
    return { code: 0, stdout: '', stderr: '' };
  }
  let item;
  try {
    item = getItem(name);
  } catch (e) {
    record({ hook: 'stop', allow: true, why: `the item can't be read: ${(e as Error).message}` }, input);
    return { code: 0, stdout: '', stderr: '' };
  }
  const status = prop(item, 'status');
  if (prop(item, 'stage') !== stage || prop(item, 'stage_state') !== 'running' || ['waiting-decision', 'blocked'].includes(status)) {
    record({ hook: 'stop', allow: true, why: `${status} / ${prop(item, 'stage')} (${prop(item, 'stage_state')})` }, input);
    return { code: 0, stdout: '', stderr: '' };
  }
  const ctx = stageContext(name, stage);
  const v = validate(ctx, { judges: false, transcriptPath: input.transcript_path });
  const unmet = unmetLines(v);
  const reason = unmet.length
    ? `Not done yet. These criteria of your Done when aren't met:\n${unmet.map((u) => `- ${u}`).join('\n')}\nMeet them, then call \`wst ${ctx.closer}\`. If you can't get past one, write it under \`## Decision needed\` with your default and call \`wst escalateToHuman --decision --reason "…"\`, or \`wst escalateToHuman --reason "…"\`.`
    : `Your Done when's code checks pass, but the stage isn't closed: call \`wst ${ctx.closer}\` (it runs the judge's checks too).`;
  record({ hook: 'stop', allow: false, unmet }, input);
  return { code: 0, stdout: JSON.stringify({ decision: 'block', reason }), stderr: '' };
}

/** The reset time in a usage-limit message ("resets 3pm", "reset at 3:30 PM"), the next such time after `at`. */
export function resetTime(message: string, at: Date): Date | null {
  const m = message.match(/\breset[s]?\b[^0-9]{0,20}(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i);
  if (!m) return null;
  let hour = Number(m[1]) % 12;
  if (/p/i.test(m[3])) hour += 12;
  const t = new Date(at.getFullYear(), at.getMonth(), at.getDate(), hour, m[2] ? Number(m[2]) : 0, 0, 0);
  if (t <= at) t.setDate(t.getDate() + 1);
  return t;
}

/** StopFailure: kept in the state folder; a usage limit sets Status.md's usage_limit_until (Workflow.md § Usage limit). */
export function stopFailureHook(stdin: string): HookResult {
  const at = now();
  const dir = path.join(stateDir(), 'stop_failures');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${localStamp(at).replace(/[:T]/g, '-')}-${process.pid}.json`), stdin, 'utf8');
  const input = parse(stdin);
  if (!input || !/rate_limit/.test(String(input.error ?? ''))) return { code: 0, stdout: '', stderr: '' };
  const text = Object.values(input).map((v) => (typeof v === 'string' ? v : '')).join(' ');
  const until = resetTime(text, at) ?? new Date(at.getTime() + 3600_000);
  try {
    recordUsageLimit(until);
  } catch {
    /* the copy in stop_failures stays */
  }
  record({ hook: 'stop-failure', until: localStamp(until) }, input);
  return { code: 0, stdout: '', stderr: '' };
}
