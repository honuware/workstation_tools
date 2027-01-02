// The closers (Workflow.md § Closers): one command underneath. Each runs the stage's Done when
// (the validator), refuses with the unmet criteria and counts an attempt if any fail, and otherwise
// records what the stage reported, moves the item on by § Transitions, and gives back what the
// stage held. The validator runs before the lock is taken (its checks run wst themselves); the
// writes are under the lock, after reading the item again.
import fs from 'node:fs';
import path from 'node:path';
import { budget, loadWorkflow } from './definitions.ts';
import { ownClaimProblem } from './claims.ts';
import { groupGates, provenRows } from './gates.ts';
import { git, revParse } from './git.ts';
import { comparisonFor, getItem, getRepo, itemSlug, list, listFindings, listItems, num, prop, readStatus, signedOff, slotPlace, walkthroughOf } from './items.ts';
import type { Item } from './items.ts';
import { appendJsonl, flag, flags, holds, itemName, Refusal, releaseSlot, STAGE_BUDGETS, tell, today, writeItem, writeNoteBody } from './kernel.ts';
import { BY_RULE } from './signoff.ts';
import type { Args } from './kernel.ts';
import { itemBudget, overHours, overHoursLine } from './hours.ts';
import { displayTime, localStamp, now, runsDir } from './paths.ts';
import { opportunityEntries, queueDue } from './batch.ts';
import { batchOf, leadOf, leadsBatch, releaseCompanion } from './merge-batch.ts';
import type { Purpose } from './batch.ts';
import { isNothingFound } from './checks.ts';
import { recordCheckup } from './checkup.ts';
import { sendSummary } from './notify.ts';
import { pushMerge } from './push.ts';
import { blockItem } from './state.ts';
import { closeFindings, createOptionItems, optionsSectionLines } from './tasks.ts';
import { assertTransitionsMatch } from './transitions.ts';
import type { TransitionKey } from './transitions.ts';
import { restoreLineEndings, stageContext, validate } from './validator.ts';
import type { Validation } from './validator.ts';
import { asBool, getSection, linkTarget, readText, setNoteProperties, setSection, withLock } from './vault.ts';
import type { PropertyValue } from './vault.ts';

/** Closers a later phase builds; refused with that phase's number. */
export const DEFERRED_CLOSERS: Record<string, string> = {};

/** The batch closers: the kernel runs them when the answer comes in (batch.ts), never a session. */
const KERNEL_CLOSERS = new Set(['submitDesign', 'submitTriage']);

interface Move {
  /** Batch requests the move asks for (the tick sends them). */
  due?: { purpose: Purpose; findings?: string[] }[];
  values: Record<string, PropertyValue>;
  key: TransitionKey | null;
  tellValues?: Record<string, string>;
  variant?: number;
  /** Writer `kernel` may also write these owners' properties (signed_off, cleared by a restack). */
  also?: 'owner'[];
  lines: string[];
  /** Blocks the item with this reason (a budget ran out) instead of moving it. */
  block?: string;
  /** A line the kernel adds at the end of the note. */
  note?: string;
  /** A section the closer writes into the note first: [heading, lines]. */
  section?: [string, string[]];
}

const keep = (item: Item): string[] => holds(item).filter((c) => !c.startsWith('slot:') && !c.startsWith('hot:'));

/**
 * The findings to triage: those this run recorded (`wst recordFinding` writes each to the run's findings.jsonl)
 * and, for an item, those an earlier run of its break-it stage did before it was blocked or stopped (recordFinding
 * refuses them a second time). One already decided, or replaced by another, has had its triage.
 * An explore finding names no item, so its earlier runs' are read from their own folders (`runs`).
 */
function recordedFindings(run: string, item = '', runs: string[] = []): string[] {
  const here = [...new Set([run, ...runs])].map((r) => path.join(r, 'findings.jsonl')).filter((f) => fs.existsSync(f))
    .flatMap((f) => readText(f).trim().split(/\r?\n/).filter(Boolean).map((l) => String(JSON.parse(l).name)));
  const findings = listFindings();
  const earlier = item ? findings.filter((f) => prop(f, 'source') === 'breakit' && linkTarget(f.props.related_item) === item).map((f) => f.name) : [];
  return [...new Set([...here, ...earlier])].filter((name) => {
    const f = findings.find((x) => x.name === name);
    return !!f && prop(f, 'status') === 'open' && !prop(f, 'decision');
  });
}

/** Every run folder of an item's stage, whatever its day (kernel.ts, newRunFolder). */
function runsOf(name: string, stage: string): string[] {
  if (!fs.existsSync(runsDir())) return [];
  const stem = `${itemSlug(name)}-${stage}-`;
  return fs.readdirSync(runsDir(), { withFileTypes: true }).filter((day) => day.isDirectory()).flatMap((day) => {
    const dir = path.join(runsDir(), day.name);
    return fs.readdirSync(dir).filter((r) => r.startsWith(stem) && /^\d+$/.test(r.slice(stem.length))).map((r) => path.join(dir, r));
  });
}

function countFindings(text: string, lead: RegExp): number {
  return text.split(/\r?\n/).filter((l) => lead.test(l)).length;
}

function readFileArg(args: Args, name: string, run: string): string {
  const given = flag(args, name);
  const file = given || '';
  if (!file) throw new Refusal(`This closer takes --${name} (in ${run || 'the run folder'}).`);
  if (!fs.existsSync(file)) throw new Refusal(`--${name} ${file} doesn't exist.`);
  return readText(file).replace(/\s+$/, '');
}

// ---------------------------------------------------------------- the next check

/**
 * Workflow.md § Transitions, **the next check**: design when steps changed and the credit is there, otherwise the owner.
 * The item's hours don't come into it: the review is a batch, and no session runs while it's out. They did until 12/17,
 * and as it comes last, every item of VAMP's size went to the owner without one.
 */
function nextCheck(item: Item): Move {
  const changed = num(item, 'changed_steps');
  const credit = String(readStatus().credit_state ?? 'none') || 'none';
  if (changed > 0 && (credit === 'ok' || credit === 'stepped-down')) {
    return {
      key: 'nextCheckDesign',
      values: { status: 'waiting-batch', stage: 'design', stage_state: 'done', waiting: 'waits for the design request (sent once its screenshot batches are in)', waiting_since: localStamp(), design_answered: '', skipped_checks: list(item, 'skipped_checks').filter((c) => c !== 'design') },
      lines: [`${item.name} waits for its design check.`],
    };
  }
  const skipped = changed > 0 ? [...new Set([...list(item, 'skipped_checks'), 'design'])] : list(item, 'skipped_checks');
  return {
    key: 'nextCheckForYou',
    values: { status: 'for-you', stage_state: 'done', skipped_checks: skipped, for_you_since: localStamp() },
    variant: changed > 0 && credit === 'spent' ? 1 : 0,
    lines: [`${item.name} is ready for the owner${changed > 0 ? ` (design skipped: the credit is ${credit === 'none' ? 'not linked yet' : credit})` : ''}.`],
  };
}

// ---------------------------------------------------------------- each closer's effects

type Effect = (item: Item, args: Args, run: string) => Move;

const to = (stage: string, key: TransitionKey, extra: Record<string, PropertyValue> = {}, line = ''): Move => ({
  key,
  values: { status: 'active', stage, stage_state: 'pending', ...extra },
  lines: line ? [line] : [],
});

/**
 * The code is reviewed: break it next, or straight to the walkthrough when the item's hours are spent. An item with no
 * website has no page to break or walk through, so it's the owner's next: on 12/16 VAMP 2's library half couldn't start.
 * One of a desktop app goes to its walkthrough: break it and design only know web pages.
 */
const toBreakit = (item: Item, key: TransitionKey, values: Record<string, PropertyValue> = {}, said = ''): Move => {
  const repo = getRepo(linkTarget(item.props.repo));
  const kind = walkthroughOf(item, repo);
  if (kind === 'app') {
    return {
      ...to('walkthrough', 'appReviewed', { ...values, skipped_checks: [...new Set([...list(item, 'skipped_checks'), 'breakit', 'design'])] }, `${said}${item.name} goes to its walkthrough.`),
      note: 'This is part of a desktop app, so it had no break it or design check: they only work on web pages. It gets a walkthrough of the app.',
    };
  }
  if (kind === 'none') {
    return {
      key: 'noWebsite',
      values: { ...values, status: 'for-you', stage_state: 'done', for_you_since: localStamp(), packet_base_commit: revParse(repo.folder, prop(item, 'base')) || prop(item, 'base_commit'),
        skipped_checks: [...new Set([...list(item, 'skipped_checks'), 'breakit', 'walkthrough', 'design'])] },
      note: `${repo.name} has no website, so there was no break it, walkthrough or design check: the items that use this get them. What was built is under Hand-over, and what the review found under Review findings. If another item uses it, it waits in Active for that one, and you get both together: sign off both.`,
      lines: [`${said}${item.name} is ready for the owner: ${repo.name} has no website to check.`],
    };
  }
  return overHours(item)
    ? { ...to('walkthrough', 'overTime', { ...values, skipped_checks: [...new Set([...list(item, 'skipped_checks'), 'breakit'])] }, `${said}${item.name} goes to its walkthrough; its hours are spent, so break it is skipped.`), note: overHoursLine('break it', item) }
    : to('breakit', key, values, `${said}${item.name} goes to break it.`);
};

export const EFFECTS: Record<string, Effect> = {
  requestReview: (item) => to('review', 'requestReview', {}, `${item.name} goes to code review.`),

  requestOptions: () => {
    throw new Refusal('requestOptions is handled before its effects.');
  },

  submitOption: (item) => to('walkthrough', 'submitOption', {}, `${item.name} goes to its walkthrough.`),

  submitReview: (item, args, run) => {
    const text = readFileArg(args, 'findings-file', run);
    const findings = isNothingFound(text) ? 0 : countFindings(text, /^- \*\*Finding \d+\.\*\*/);
    const rounds = num(item, 'review_rounds') + 1;
    const values = { findings, review_rounds: rounds };
    // The kernel copies the findings into the note (review-findings.md): a later round goes after the earlier ones.
    const lines = text.split(/\r?\n/);
    // Put back after its last round, an item counts from 0 again: what the note holds says which round this is, and is kept.
    const earlier = getSection(item.text, 'Review findings') ?? [];
    const inNote = earlier.reduce((n, l) => Math.max(n, Number(/^\*\*Round (\d+), /.exec(l)?.[1] ?? (/^- \*\*Finding \d+\.\*\*/.test(l) ? 1 : 0))), 0);
    const round = Math.max(rounds, inNote + 1);
    const section: [string, string[]] = ['Review findings', round > 1 ? [...earlier, '', `**Round ${round}, ${displayTime().split(' ')[0]}:**`, ...lines] : lines];
    if (findings && rounds >= budget(loadWorkflow(), 'review_rounds')) {
      return { key: null, values, block: `the review found problems ${round} times; the findings are open in its note`, lines: [], section };
    }
    return {
      ...(findings
        ? to('fix', 'reviewFound', values, `${findings} finding(s): ${item.name} goes to the fix stage.`)
        : toBreakit(item, 'reviewClean', values, 'Nothing found: ')),
      section,
    };
  },

  submitFixes: (item, args) => (args['beyond-findings']
    ? to('review', 'fixesBeyond', {}, `${item.name}'s fixes went beyond the findings: back to review.`)
    : toBreakit(item, 'fixes')),

  submitWalkthrough: (item) => {
    const repo = getRepo(linkTarget(item.props.repo));
    const packetBase = revParse(repo.folder, prop(item, 'base')) || prop(item, 'base_commit');
    const due = [{ purpose: 'screenshots' as const }];
    if (prop(item, 'option_of')) {
      return { key: 'walkthroughOption', due, values: { status: 'option-ready', stage: 'walkthrough', stage_state: 'done', packet_base_commit: packetBase }, lines: [`${item.name} is ready to compare.`] };
    }
    if (prop(item, 'changed_steps') === '') throw new Refusal('Report first: `wst report --changed-steps <n>`.');
    const next = nextCheck(item);
    const values: Record<string, PropertyValue> = { ...next.values, packet_base_commit: packetBase };
    return { ...next, due, values };
  },

  submitBreakit: (item, args, run) => {
    const text = readFileArg(args, 'file', run);
    const recorded = recordedFindings(run, item.name);
    const move: Move = recorded.length
      ? { key: 'breakitFound', due: [{ purpose: 'triage', findings: recorded }], values: { status: 'waiting-batch', stage: 'breakit', stage_state: 'done', waiting: `waits for triage of ${recorded.length} finding(s)`, waiting_since: localStamp() }, lines: [`${recorded.length} finding(s) recorded: ${item.name} waits for triage.`] }
      : to('walkthrough', 'breakitClean', {}, `${item.name} goes to its walkthrough.`);
    const surface = path.join(run, 'surface.md');
    const reached = fs.existsSync(surface) ? countFindings(readText(surface), /^\W*(page|endpoint|email) (?!none)/) : 0;
    return { ...move, values: { ...move.values, user_surface: reached }, section: ['Break it', text.split(/\r?\n/)] };
  },

  submitBreakitFixes: (item) => ({ ...to('breakit-review', 'breakitFixes', { breakit_fix_rounds: num(item, 'breakit_fix_rounds') + 1 }, `${item.name}'s break-it fixes go to review.`) }),

  submitBreakitReview: (item, args, run) => {
    const text = readFileArg(args, 'findings-file', run);
    const findings = isNothingFound(text) ? 0 : countFindings(text, /^- \*\*Finding \d+\.\*\*/);
    const rounds = num(item, 'breakit_review_rounds') + 1;
    const current = getSection(item.text, 'Break it') ?? [];
    const section = [...current, '', `**Review of the fixes, round ${rounds}, ${displayTime().split(' ')[0]}:**`, ...text.split(/\r?\n/)];
    const late = overHours(item);
    if (findings && !late && rounds < itemBudget(item, 'breakit_review_rounds')) {
      return { ...to('breakit-fix', 'breakitReviewFound', { breakit_review_rounds: rounds }, `${findings} finding(s) on the fixes: back to the break-it fix.`), section: ['Break it', section] };
    }
    return {
      ...to('walkthrough', findings && late ? 'overTime' : 'breakitReviewDone', { breakit_review_rounds: rounds }, `${item.name} goes to its walkthrough.`),
      section: ['Break it', section], ...(findings && late ? { note: overHoursLine('the fix of what the last review found', item) } : {}),
    };
  },
  submitDesignFixes: (item) => ({
    key: 'designFixes',
    due: [{ purpose: 'screenshots' }],
    values: { status: 'waiting-batch', stage: 'design', stage_state: 'done', design_fix_rounds: num(item, 'design_fix_rounds') + 1, design_answered: '', waiting: 'waits for the design recheck', waiting_since: localStamp() },
    lines: [`${item.name} waits for the design recheck.`],
  }),

  submitExplore: (item, args, run) => {
    readFileArg(args, 'file', run);
    // A run blocked or stopped after it recorded its findings left them to the one that closes the item.
    const recorded = recordedFindings(run, '', runsOf(item.name, 'explore'));
    return {
      key: 'explore', due: recorded.length ? [{ purpose: 'triage', findings: recorded }] : [],
      values: { status: 'completed', stage: 'explore', stage_state: 'done', completed_on: today() },
      lines: [`${item.name} is complete${recorded.length ? `; ${recorded.length} finding(s) go to triage` : ''}.`],
    };
  },

  submitTweaks: (item) => {
    // One that came to the owner without its design review has it now.
    const next = list(item, 'skipped_checks').includes('design') && num(item, 'design_fix_rounds') === 0 ? nextCheck(item) : null;
    if (next?.key === 'nextCheckDesign') return { ...next, due: [{ purpose: 'screenshots' }], lines: [`${item.name}'s tweaks are made; it has its design review before it goes back to the owner.`] };
    return { key: 'tweaks', due: [{ purpose: 'screenshots' }], values: { status: 'for-you', stage: 'tweaks', stage_state: 'done', for_you_since: localStamp() }, lines: [`${item.name}'s tweaks are made.`] };
  },

  submitRestack: (item, args) => {
    const changed = flag(args, 'code-changed');
    if (changed !== 'true' && changed !== 'false') throw new Refusal('submitRestack takes --code-changed true or false.');
    const restacks = (prop(item, 'restacks_on') === today() ? num(item, 'restacks_today') : 0) + 1;
    // The branch now sits on its base's tip as the restack found it: that's its new base_commit (the range
    // review, the packet and `git diff {base_commit}..HEAD` read from).
    const folder = getRepo(linkTarget(item.props.repo)).folder;
    const onto = git(folder, 'merge-base', prop(item, 'base'), prop(item, 'branch')).stdout.trim();
    const resume = prop(item, 'resume_stage');
    const counted = { restacks_today: restacks, restacks_on: today(), code_changed: changed === 'true', ...(onto ? { base_commit: onto } : {}) };
    // Restacked before its build was finished (12/23, Helpdesk S): the build goes on, and the review reads it all after.
    if (changed === 'true' && resume !== 'build') {
      const wasSigned = asBool(item.props.signed_off);
      return { ...to('review', 'restackChanged', { ...counted, signed_off: false, signed_off_by: '', signed_off_as: '' }, `${item.name}'s code changed: back to review.`), also: ['owner'], key: wasSigned && prop(item, 'signed_off_by') !== BY_RULE ? 'restackChanged' : null };
    }
    if (!resume) throw new Refusal(`${item.name} has no resume_stage to go back to.`);
    // It came from the owner and its code is the same: back to him, with his sign-off as it was.
    if (resume === 'for-you') {
      return { key: 'restackSame', values: { ...counted, status: 'for-you', stage_state: 'done', resume_stage: '' }, lines: [`${item.name} goes back to the owner${asBool(item.props.signed_off) ? ', signed off: its merge is next' : ''}.`] };
    }
    return to(resume, 'restackSame', { ...counted, resume_stage: '' }, `${item.name} goes back to ${resume}.`);
  },

  submitMerge: () => {
    throw new Refusal('submitMerge is handled before its effects.');
  },

  submitCi: (item, args): Move => {
    const state = flag(args, 'state');
    const short = prop(item, 'pushed_commit').slice(0, 7);
    const repo = linkTarget(item.props.repo);
    if (state === 'running') {
      const checks = num(item, 'ci_checks') + 1;
      if (checks >= budget(loadWorkflow(), 'ci_checks')) return { key: null, values: { ci_checks: checks }, block: "CI hasn't finished after two hours", lines: [] };
      return { key: 'ciRunning', values: { ci_checks: checks, ci_state: 'running', stage_state: 'pending', not_before: localStamp(new Date(now().getTime() + 10 * 60_000)) }, lines: [`CI is still running on ${short}; checked again in 10 minutes.`] };
    }
    if (state === 'green') {
      return {
        key: 'ciGreen',
        tellValues: { short_commit: short },
        values: { ci_state: 'green', status: 'completed', stage_state: 'done', completed_on: today(), holds: keep(item).filter((c) => c !== `merge:${repo}`) },
        lines: [`${item.name} is complete: CI is green on ${short}.`],
      };
    }
    if (state === 'red') {
      return { key: 'ciRed', tellValues: { short_commit: short, repo }, values: { ci_state: 'red', status: 'blocked', stage_state: 'done', blocked_reason: `CI failed on ${short} after the push` }, lines: [`${item.name} is blocked: CI is red on ${short}.`] };
    }
    throw new Refusal('submitCi takes --state green, running or red.');
  },

  submitComparison: (item, args) => {
    const note = flag(args, 'note');
    if (!note || !fs.existsSync(note)) throw new Refusal('submitComparison takes --note <the comparison note>.');
    const n = listItems().filter((i) => linkTarget(i.props.option_of) === item.name).length;
    return { key: 'comparison', tellValues: { n: String(n) }, values: { status: 'waiting-choice', stage: 'compare', stage_state: 'done', for_you_since: localStamp() }, lines: [`${item.name} waits for the owner's choice between ${n} options.`] };
  },

  submitChoice: (item, args) => {
    const letter = flag(args, 'chosen').toUpperCase();
    if (!/^[A-C]$/.test(letter)) throw new Refusal('submitChoice takes --chosen A, B or C.');
    const options = listItems().filter((i) => linkTarget(i.props.option_of) === item.name);
    if (!options.some((o) => prop(o, 'option') === letter)) throw new Refusal(`${item.name} has no option ${letter}.`);
    // What choose.md step 5 says the kernel does (ported from the retired PowerShell dispatcher; run 0654's
    // scenario 08 found it missing): the options filed as chosen or not, their branch and migration let go,
    // and the comparison note marked chosen (the tick's syncFolders moves them all to Completed\).
    for (const o of options) {
      const after = prop(o, 'slot') ? writeItem(o, releaseSlot(o).values) : o;
      writeItem(after, { status: prop(o, 'option') === letter ? 'chosen' : 'not-chosen', branch: '', migration: '', completed_on: today() });
    }
    const comparison = comparisonFor(item.name);
    if (comparison) setNoteProperties(comparison.path, { chosen: letter, decided_on: today() });
    return {
      key: 'choice',
      tellValues: { letter },
      values: { status: 'active', stage: 'build', stage_state: 'pending', chosen_option: `${letter}: ${options.find((o) => prop(o, 'option') === letter)!.props.option_text ?? ''}` },
      lines: [`${item.name}: option ${letter} chosen; it carries on with the build.`],
    };
  },
};

// ---------------------------------------------------------------- close

/** What every closer does around its effects. Returns the lines to print; a Refusal on failure. */
export function close(closer: string, args: Args): string[] {
  if (DEFERRED_CLOSERS[closer]) throw new Refusal(`${closer} is built in Phase ${DEFERRED_CLOSERS[closer]}.`);
  if (KERNEL_CLOSERS.has(closer)) throw new Refusal(`${closer} is the kernel's: it runs when the batch's answer comes in (the tick), never from a session.`);
  const workflow = loadWorkflow();
  const def = workflow.closers.get(closer);
  if (!def) throw new Refusal(`No closer called ${closer} (Workflow.md § Closers).`);

  if (closer === 'endDispatch' || closer === 'endPlanning') return closeSession(closer, def.stage);
  if (closer === 'submitCheckup') return [...closeSession(closer, def.stage), ...recordCheckup(flag(args, 'file'))];
  if (closer === 'sendSummary') {
    const ctx = stageContext('', def.stage, closer);
    const lines = sendSummary(args);
    appendJsonl(ctx.run && path.join(ctx.run, 'verdicts.jsonl'), { at: localStamp(), closer, ok: true });
    return lines;
  }

  const name = itemName(args);
  const item = getItem(name);
  const stage = prop(item, 'stage');
  if (stage === 'merge' && leadOf(item)) throw new Refusal(`${name} merges in ${leadOf(item)}'s batch: its merge closes with ${leadOf(item)}'s submitMerge, which pushes them all.`);
  if (stage !== def.stage) throw new Refusal(`${closer} closes the ${def.stage} stage; ${name} is at ${stage || 'no stage'}.`);
  if (process.env.WST_STAGE && process.env.WST_STAGE !== stage) throw new Refusal(`This session is the ${process.env.WST_STAGE} stage; ${closer} closes ${stage}.`);
  if (prop(item, 'stage_state') !== 'running') throw new Refusal(`${name}'s ${stage} stage isn't running (${prop(item, 'stage_state') || 'no state'}); nothing to close.`);

  const was = { stage, run: prop(item, 'run') };
  const ctx = stageContext(name, stage, closer, closer === 'submitCi' && flag(args, 'state') === 'green' ? ['green'] : []);
  restoreLineEndings(ctx);
  const v = validate(ctx, { judges: true });
  const run = ctx.run;
  for (const verdict of v.verdicts) appendJsonl(run && path.join(run, 'verdicts.jsonl'), { at: localStamp(), closer, ...verdict });
  for (const o of v.ownership) appendJsonl(run && path.join(run, 'verdicts.jsonl'), { at: localStamp(), closer, id: 'ownership', ok: false, why: o });

  const failed = v.verdicts.filter((x) => !x.ok);
  if (failed.length || v.ownership.length) return refuse(name, closer, v, was);

  return withLock(() => {
    assertTransitionsMatch(workflow);
    const fresh = getItem(name);
    assertNotMovedOn(fresh, was);
    if (closer === 'requestOptions') return requestOptions(fresh, args);
    if (closer === 'submitMerge') return submitMerge(fresh);
    const lines = apply(fresh, EFFECTS[closer](fresh, args, run));
    if (closer === 'submitCi' && flag(args, 'state') === 'green') closeFindings(getItem(name));
    return lines;
  });
}

/**
 * The item is still in the run whose criteria were checked. On 12/23 a closer stuck for two hours came back after its
 * session had ended and later ones had run, and counted its refusal against the item's next stage.
 */
function assertNotMovedOn(fresh: Item, was: { stage: string; run: string }): void {
  // Before anything is pushed, not only before the note is written.
  const over = ownClaimProblem();
  if (over) throw new Refusal(over);
  if (prop(fresh, 'stage') === was.stage && prop(fresh, 'stage_state') === 'running' && prop(fresh, 'run') === was.run) return;
  throw new Refusal(`${fresh.name} changed while its criteria were checked (${prop(fresh, 'status')} / ${prop(fresh, 'stage')}); nothing was written.`);
}

/**
 * A refusal's last line, which a session that shortens its output (`| tail -5 | cut -c1-700`) still reads. MB C1 (12/24) cut
 * its judge's seven gaps after the second, fixed those two, and was blocked for one it had never seen.
 */
const MEET_ALL = 'Meet every part of them, then call it again. If you shortened this output (tail, head, cut), read it in full first: `wst getTaskStatus --history`.';

/**
 * A failed closer counts an attempt (a judge's fail, a send-back); past the budget, the item is blocked. When all that
 * failed is checks the host never answered, nothing counts: that's never the stage's fault.
 */
export function refuse(name: string, closer: string, v: Validation, was: { stage: string; run: string }): string[] {
  const failed = v.verdicts.filter((x) => !x.ok);
  const onlyJudge = !v.ownership.length && failed.every((f) => f.kind === 'judge');
  const unmet = [...failed.map((f) => `${f.id} (${f.kind}): ${f.why}`), ...v.ownership.map((o) => `Ownership: ${o}`)];
  const onlyLost = !v.ownership.length && failed.every((f) => f.lost);
  const outcome = withLock(() => {
    const item = getItem(name);
    assertNotMovedOn(item, was);
    if (onlyLost) return 'no attempt counted';
    const workflow = loadWorkflow();
    if (onlyJudge) {
      const sendbacks = num(item, 'judge_sendbacks') + 1;
      if (sendbacks > budget(workflow, 'judge_sendbacks')) {
        blockItem(writeItem(item, { judge_sendbacks: sendbacks }), `the judge failed the ${prop(item, 'stage')} stage ${sendbacks} times: ${failed.map((f) => `${f.id}: ${f.why}`).join('; ')}`);
        return 'blocked';
      }
      writeItem(item, { judge_sendbacks: sendbacks });
      return `sent back (judge_sendbacks ${sendbacks} of ${budget(workflow, 'judge_sendbacks')})`;
    }
    const attempts = num(item, 'attempts') + 1;
    if (attempts >= budget(workflow, 'attempts')) {
      blockItem(writeItem(item, { attempts }), `the ${prop(item, 'stage')} stage's ${closer} was refused ${attempts} times; last unmet: ${unmet.slice(0, 3).join('; ')}`);
      return 'blocked';
    }
    writeItem(item, { attempts });
    return `attempt ${attempts} of ${budget(workflow, 'attempts')}`;
  });
  throw new Refusal([`${closer} refused (${outcome}). Unmet:`, ...unmet.map((u) => `- ${u}`), outcome === 'blocked' ? `${name} is blocked; the owner has been told.` : onlyLost ? 'The connection to the host dropped; nothing is wrong with the work. Call it again in a minute.' : MEET_ALL].join('\n'));
}

/**
 * Whether an item keeps its slot after a move. Out for break it's triage or the design answer, it does (the owner, 12/22):
 * given back, a new item took it within minutes and the item then waited about an hour for another, and built there
 * from cold. Once its design fixes are in, nothing before For you needs one.
 */
export function keepsItsSlot(values: Record<string, PropertyValue>, workflow = loadWorkflow()): boolean {
  if (values.status === 'waiting-batch') return budget(workflow, 'hold_slot_until_for_you') === 1 && !Number(values.design_fix_rounds ?? 0);
  return values.status === 'active' && !!workflow.stages.get(String(values.stage))?.needsSlot && values.stage_state === 'pending';
}

/** Writes a move: the section it carries, the values, the slot, the stage budgets, and what the owner is told. */
function apply(item: Item, move: Move): string[] {
  let current = item;
  if (move.section) {
    const [heading, lines] = move.section;
    current = writeNoteBody(current, (t) => setSection(t, heading, lines));
  }
  if (move.note) current = writeNoteBody(current, (t) => t.replace(/\s*$/, `\n\n*${displayTime()}: ${move.note}*\n`));
  if (move.block) {
    blockItem(writeItem(current, move.values), move.block);
    return [`${item.name} is blocked: ${move.block}.`];
  }
  const values: Record<string, PropertyValue> = { ...move.values };
  const status = String(values.status ?? prop(current, 'status'));
  const nextStage = String(values.stage ?? prop(current, 'stage'));
  const keepsSlot = keepsItsSlot({ ...values, status, stage: nextStage });
  let problem = '';
  if (!keepsSlot && prop(current, 'slot')) {
    const released = releaseSlot(current);
    problem = released.problem;
    Object.assign(values, { slot: released.values.slot, holds: values.holds ?? released.values.holds });
  }
  if (values.stage !== undefined && values.stage !== prop(current, 'stage')) Object.assign(values, STAGE_BUDGETS);
  if (values.status && values.status !== 'waiting-batch' && values.status !== 'blocked') Object.assign(values, { waiting: values.waiting ?? '', waiting_since: values.waiting_since ?? '' });
  let written = writeItem(current, values, 'kernel', move.also ?? []);
  if (problem) {
    blockItem(written, problem);
    return [...move.lines, `${item.name} is blocked: ${problem}.`];
  }
  if (move.key) {
    const notice = tell(written, move.key, move.tellValues ?? {}, `${move.key}:${prop(written, 'run')}`, move.variant ?? 0);
    if (notice) written = writeItem(written, { notified: [...list(written, 'notified'), notice] });
  }
  for (const d of move.due ?? []) queueDue(d.purpose, d.purpose === 'triage' && prop(written, 'kind') === 'explore' ? '' : item.name, d.findings ? { findings: d.findings } : {});
  return move.lines.length ? move.lines : [`${item.name}: ${prop(written, 'status')} / ${prop(written, 'stage')}`];
}

function requestOptions(item: Item, args: Args): string[] {
  const question = flag(args, 'question');
  const options = flags(args, 'option').map((o) => {
    const m = o.match(/^([A-C])=(.+)$/s);
    if (!m) throw new Refusal(`--option is "A=<what it is>", not '${o}'.`);
    return [m[1], m[2].trim()] as [string, string];
  });
  const dflt = flag(args, 'default');
  if (!question) throw new Refusal('requestOptions takes --question "<the decision>".');
  if (options.length < 2 || options.length > 3) throw new Refusal('requestOptions takes two or three --option A=…');
  if (new Set(options.map((o) => o[0])).size !== options.length) throw new Refusal('Each --option has its own letter.');
  if (!/^[A-C]: \S/.test(dflt)) throw new Refusal('requestOptions takes --default "A: why".');
  const names = createOptionItems(item, question, options);
  const withSection = writeNoteBody(item, (t) => setSection(t, 'Options', optionsSectionLines(item.name, question, options, dflt)));
  apply(withSection, { key: 'requestOptions', values: { status: 'waiting-options', stage: 'build', stage_state: 'done', options_question: question, options_default: dflt }, lines: [] });
  return [`${item.name} waits for its options: ${names.join(', ')}.`];
}

function submitMerge(item: Item): string[] {
  const repo = getRepo(linkTarget(item.props.repo));
  const folder = prop(item, 'slot') ? slotPlace(repo, prop(item, 'slot')).folder : repo.folder;
  // A merge batch (OQ-45): every item of it, in the order its session merged them, checked and pushed at once.
  const batch = leadsBatch(item) ? batchOf(item).map((n) => (n === item.name ? item : getItem(n))) : [item];
  const companions = batch.slice(1);
  const result = pushMerge({
    folder,
    ownerFolder: repo.folder,
    main: repo.main,
    branch: prop(item, 'branch'),
    signedOff: signedOff(item),
    ...(companions.length ? { batch: batch.map((b) => ({ name: b.name, branch: prop(b, 'branch'), signedOff: signedOff(b) })) } : {}),
    // What this machine's own queue ran, never a worker's word for it.
    gateRows: provenRows(item.name),
    requiredGates: groupGates(repo.name, repo.gates),
    repo: repo.name,
  });
  const run = prop(item, 'run');
  appendJsonl(run && path.join(run, 'push.jsonl'), { at: localStamp(), ...result });
  // Each companion's own record of it: its history says it was pushed, or why not, in its lead's batch.
  const record = (c: Item, out: string[]): void => {
    const cRun = prop(c, 'run');
    appendJsonl(cRun && path.join(cRun, 'push.jsonl'), { at: localStamp(), lead: item.name, ...result });
    appendJsonl(cRun && path.join(cRun, 'wst.jsonl'), { at: localStamp(), command: 'submitMerge', args: [`(${item.name}'s batch)`], code: result.ok ? 0 : 1, out });
  };
  if (!result.ok) {
    // The lead goes to the owner. The others go back to him as they were, signed off: once he puts the lead back, its
    // merge takes them into its batch again (and merges already in his checkout count, as one item's do).
    const held = `the push of ${item.name}'s merge batch (${batch.map((b) => b.name).join(', ')}) to ${repo.main} was held`;
    for (const c of companions) {
      record(c, [`Not pushed: ${held}.`, ...result.why]);
      releaseCompanion(getItem(c.name), held);
    }
    blockItem(companions.length ? writeItem(item, { merge_batch: [] }) : item, `${companions.length ? held : `the push to ${repo.main} was held`}: ${result.why.join(' ')}`);
    throw new Refusal(`Not pushed; ${item.name} is blocked and the owner has been told:\n${result.why.map((w) => `- ${w}`).join('\n')}`);
  }
  // Each item moves on by itself: its own merge commit, its own CI check, its own completion and its own sorting.
  batch.forEach((b, k) => {
    const fresh = getItem(b.name);
    if (k) record(fresh, [`pushed ${result.commit.slice(0, 7)} to ${repo.main} in ${item.name}'s batch; ${b.name} goes to its CI check.`]);
    apply(fresh, {
      key: 'merge',
      // The item's Opportunities for improvement go to the sorting request (Proposed rules.md).
      // (Entries only, less those withdrawn: the template's italic placeholder line isn't one.)
      due: opportunityEntries(fresh.text) ? [{ purpose: 'sorting' }] : [],
      values: {
        status: 'active', stage: 'ci', stage_state: 'pending', merge_commit: result.merges[k] ?? result.merge, pushed_commit: result.commit, ci_state: 'running', ci_checks: 0, holds: [...keep(fresh), `merge:${repo.name}`],
        // Merged: what the batch was, and that it was to merge alone, are done with.
        ...(list(fresh, 'merge_batch').length ? { merge_batch: [] } : {}), ...(prop(fresh, 'merge_alone') ? { merge_alone: '' } : {}),
      },
      lines: [],
    });
    if (k) {
      const cRun = prop(fresh, 'run');
      if (cRun && fs.existsSync(cRun)) fs.writeFileSync(path.join(cRun, 'end.json'), JSON.stringify({ at: localStamp(), reason: `pushed in ${item.name}'s batch` }, null, 2));
    }
  });
  const others = companions.length ? ` with ${companions.map((c) => c.name).join(', ')}` : '';
  return [`pushed ${result.commit.slice(0, 7)} to ${repo.main}; ${item.name}${others} ${companions.length ? 'go' : 'goes'} to ${companions.length ? 'their' : 'its'} CI check${companions.length ? 's' : ''}.`];
}

/** The dispatcher's and the planner's closers: their Done when, and nothing to move. */
function closeSession(closer: string, session: string): string[] {
  const ctx = stageContext('', session, closer);
  const v = validate(ctx, { judges: true });
  for (const verdict of v.verdicts) appendJsonl(ctx.run && path.join(ctx.run, 'verdicts.jsonl'), { at: localStamp(), closer, ...verdict });
  const failed = v.verdicts.filter((x) => !x.ok);
  if (failed.length) throw new Refusal([`${closer} refused. Unmet:`, ...failed.map((f) => `- ${f.id} (${f.kind}): ${f.why}`)].join('\n'));
  return [`${session} done.`];
}

export function closersKnown(): string[] {
  return [...Object.keys(EFFECTS), 'endDispatch', 'endPlanning', 'submitCheckup', 'sendSummary', ...KERNEL_CLOSERS, ...Object.keys(DEFERRED_CLOSERS)];
}
