// Workflow.md § Transitions, as the kernel carries them out. Each row here is one of that table's
// rows, cell for cell: the kernel refuses to change any stage while the two tables differ, and a
// test checks it. The words the owner is told come from the Markdown table at run time.
import type { TransitionRow, Workflow } from './definitions.ts';
import { VaultError } from './vault.ts';

type Row = readonly [from: string, event: string, to: string];

export const T = {
  dispatch: ['queued / (none)', '`dispatchAgent`', 'active / build'],
  dispatchOption: ['queued / (none), an option', '`dispatchAgent`', 'active / option'],
  requestReview: ['active / build', 'requestReview', 'active / review'],
  requestOptions: ['active / build', 'requestOptions', 'waiting-options / build'],
  submitOption: ['active / option', 'submitOption', 'active / walkthrough'],
  reviewFound: ['active / review', 'submitReview, findings above 0', 'active / fix'],
  reviewClean: ['active / review', 'submitReview, no findings', 'active / breakit'],
  fixes: ['active / fix', 'submitFixes', 'active / breakit'],
  noWebsite: ['active / review or fix', "the review found nothing, or submitFixes, on an item with nothing to walk through (its `walkthrough`, or its repo's, is `none`, or the repo has no `ng_serve_port` in its note)", 'for-you / (the stage that was last), with the checks it skips listed'],
  appReviewed: ['active / review or fix', "the review found nothing, or submitFixes, on an item whose `walkthrough` (or its repo's) is `app`", 'active / walkthrough, with break it and design listed as skipped'],
  fixesBeyond: ['active / fix', 'submitFixes `--beyond-findings`', 'active / review'],
  walkthroughOption: ['active / walkthrough', 'submitWalkthrough, an option', 'option-ready / walkthrough'],
  walkthrough: ['active / walkthrough', 'submitWalkthrough', 'the next check (below)'],
  breakitFound: ['active / breakit', 'submitBreakit, findings recorded', 'waiting-batch / breakit (one triage request per finding)'],
  breakitClean: ['active / breakit', 'submitBreakit, nothing found', 'active / walkthrough'],
  triageInItem: ['waiting-batch / breakit', 'every triage answer is in, and one decided "in the item"', 'active / breakit-fix'],
  triageNoneInItem: ['waiting-batch / breakit', 'every triage answer is in, none "in the item"', 'active / walkthrough'],
  breakitFixes: ['active / breakit-fix', 'submitBreakitFixes', 'active / breakit-review'],
  breakitReviewFound: ['active / breakit-review', 'submitBreakitReview, findings above 0, `breakit_review_rounds` within its budget', 'active / breakit-fix (the same round)'],
  breakitReviewDone: ['active / breakit-review', 'submitBreakitReview, no findings, or its budget is spent', 'active / walkthrough'],
  overTime: ['active / review, fix or breakit-review; waiting-batch / breakit', `the item\'s hours are spent (**Budgets**)`, 'active / walkthrough, with the checks it skips listed'],
  nextCheckDesign: [
    '**the next check**',
    '`changed_steps` above 0, and the credit isn\'t spent',
    'waiting-batch / design when a screenshot batch is still open, otherwise the design request is sent and it is waiting-batch / design',
  ],
  nextCheckForYou: ['**the next check**', '`changed_steps` 0, or the credit is spent', 'for-you / (the stage that was last)'],
  designDefects: ['waiting-batch / design', 'the design answer is in, defects above 0, `design_fix_rounds` 0', 'active / design-fix'],
  designFixes: ['active / design-fix', 'submitDesignFixes', 'waiting-batch / design (the recheck)'],
  designDone: ['waiting-batch / design', 'the answer is in, and there are no defects, or a fix round has been made', 'for-you / design'],
  batchLost: ['waiting-batch / any', 'a batch not back after its resend', 'the stage it was waiting to start, without that answer'],
  dispatchExplore: ['queued / (none), an explore item', '`dispatchAgent`', 'active / explore'],
  explore: ['active / explore', 'submitExplore', 'completed / explore'],
  security: ['any / any', 'a finding of kind `security` is recorded', 'unchanged'],
  tweaksAdded: ['for-you / any', 'the owner adds unticked tweaks', 'for-you, then active / tweaks when dispatched'],
  tweaks: ['active / tweaks', 'submitTweaks', 'for-you / tweaks; the next check (above) when its design review was skipped'],
  signedOff: ['for-you / any', 'the owner ticks `signed_off`', 'for-you, then active / merge when dispatched'],
  merge: ['active / merge', 'submitMerge (pushed)', 'active / ci'],
  batchJoined: ['for-you / any, signed off', "another item's merge is dispatched and takes it into its batch (**Pushing**, *Merge batches*)", "active / merge, merged by that item's session"],
  batchReleased: ['active / merge, in a batch', "its lead's merge stops before the push", 'for-you / merge, signed off'],
  batchDropped: ['active / merge, in a batch', '`dropBatch`', 'active / merge (`stage_state: pending`), with `merge_alone`'],
  ciRunning: ['active / ci', 'submitCi `--state running`', 'active / ci, again in 10 minutes'],
  ciGreen: ['active / ci', 'submitCi `--state green`', 'completed / ci'],
  ciRed: ['active / ci', 'submitCi `--state red`', 'blocked / ci'],
  movedBase: ['any active / any', 'a moved base, seen by the dispatcher', 'active / restack'],
  restackChanged: ['active / restack', 'submitRestack `--code-changed true`', 'active / review (sign-off cleared); one whose build isn\'t finished goes back to `build`'],
  restackSame: ['active / restack', 'submitRestack `--code-changed false`', 'the stage it was going to next (`resume_stage`); one that came from `for-you` goes back there, its sign-off kept'],
  optionsReady: ['waiting-options / build', 'every option is option-ready', 'waiting-options / compare when dispatched'],
  comparison: ['waiting-options / compare', 'submitComparison', 'waiting-choice / compare'],
  optionTicked: ['waiting-choice / compare', 'the owner ticks an option', 'waiting-choice / choose when dispatched'],
  choice: ['waiting-choice / choose', 'submitChoice', 'active / build (`stage_state: pending`)'],
  escalateDecision: ['any / any', 'escalateToHuman, a decision', 'waiting-decision / same'],
  escalateBlocked: ['any / any', 'escalateToHuman, anything else; a budget runs out', 'blocked / same'],
  alreadyDone: ['build / running', "escalateToHuman `--already-done <commit>`: the main branch, or another repo's when the work was that repo's to do, has the work already (the commit is on it, and the item's branch has none of its own)", 'completed / done'],
  escalateRetry: ['any / any', 'escalateToHuman `--retry-after <HH:mm>`', 'unchanged, pending again from that time'],
  guardRefused: ['any / any', 'the guard refuses a command', 'unchanged'],
  ownerUnblocks: ['waiting-decision or blocked / any', 'the owner sets `status` back to `active` (or `queued`)', 'that'],
  ownerRejects: ['any unfinished / any', 'the owner sets `status: rejected` or `dropped`', 'rejected or dropped / same'],
  baseRejected: ['any unfinished / any', "an item it's built on was rejected", 'queued / (none), branch kept'],
} as const satisfies Record<string, Row>;

export type TransitionKey = keyof typeof T;

const keyOf = (r: Row | TransitionRow): string => (Array.isArray(r) ? r.join(' ⟶ ') : [(r as TransitionRow).from, (r as TransitionRow).event, (r as TransitionRow).to].join(' ⟶ '));

/** The rows that are in one table and not the other: both lists empty when they agree. */
export function compareTransitions(workflow: Workflow): { onlyInCode: string[]; onlyInMarkdown: string[] } {
  const code = new Set(Object.values(T).map((r) => keyOf(r)));
  const markdown = new Set(workflow.transitions.map((r) => keyOf(r)));
  return {
    onlyInCode: [...code].filter((k) => !markdown.has(k)),
    onlyInMarkdown: [...markdown].filter((k) => !code.has(k)),
  };
}

/** Refuses to change a stage while Workflow.md's table and the kernel's differ. */
export function assertTransitionsMatch(workflow: Workflow): void {
  const d = compareTransitions(workflow);
  if (d.onlyInCode.length || d.onlyInMarkdown.length) {
    const lines = [...d.onlyInMarkdown.map((k) => `in Workflow.md only: ${k}`), ...d.onlyInCode.map((k) => `in the kernel only: ${k}`)];
    throw new VaultError(`Workflow.md § Transitions and the kernel's table (core\\src\\transitions.ts) differ, so no stage changes until they agree:\n${lines.join('\n')}`);
  }
}

/** The row's "Tells the owner" sentences, each in its quotes: the first is the usual one. */
export function tellsFor(workflow: Workflow, key: TransitionKey): string[] {
  const row = workflow.transitions.find((r) => keyOf(r) === keyOf(T[key]));
  if (!row) throw new VaultError(`Workflow.md § Transitions has no row "${keyOf(T[key])}".`);
  return [...row.tells.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** Fills {item}, {short_commit} and the rest into a sentence; an unfilled one is left visible. */
export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{([a-z_]+)\}/g, (all, name: string) => (name in values ? values[name] : all));
}
