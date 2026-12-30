# Format: Opportunities for improvement

Written under `## Opportunities for improvement` in the work-item note (plan D18 §2b). It fills in as the item goes: the walkthrough stage adds what it caught, the tweaks stage adds the owner's tweaks and the design suggestions he ticked, the merge stage adds what only the whole note shows, and at the merge one batched request (`prompts\opportunities.md`) sorts each entry, which the kernel writes under it. It must match this format exactly: the validator compares it against the note's other sections and the run record.

## Rules

1. One top-level bullet per entry: ``- **O<n>** (<kind>) <what>`` where `n` counts from 1 in the order entries were added (never renumbered), and `kind` is one of:
   - `caught by the walkthrough`: a code commit the walkthrough stage made because a step failed or looked wrong (the build missed it); a change to the doc's steps or to the walkthrough script is not one;
   - `your tweak`: a line under `## Anything you'd like different?`;
   - `a design suggestion you ticked`: a ticked suggestion under `## Design`;
   - `a correction you gave`: a `<name>-` line that corrected how the item was built;
   - `a finding you disagreed with`: a `<name>-` line under a finding in `## Break it` or `## Design`, or a decision of triage he reversed;
   - `went back to you because of the workflow`: a question that shouldn't have reached him, a stage that stalled or blocked, a packet that missed something.
2. `<what>` for a tweak, suggestion, correction or disagreement is **the owner's own line, word for word** in quotation marks, with nothing added inside the quotes. For the other two kinds, one plain sentence of what happened.
3. Then, on the same line, `*Where:*` the step ids (`A3`) or the section it was about, and `*Commit:*` the commit that answered it, in backticks, when there is one.
4. Each entry is added by the stage that saw it and is never edited, reworded or removed after: a mistake is answered by a later line, not an edit.
   - **An entry that isn't one** (a judge said so, or you wrote it in passing) is withdrawn, never deleted or renumbered: it keeps its line and number, and under it you add one nested bullet `- Withdrawn: <why it isn't one>.` A withdrawn entry isn't sorted, and later entries keep counting after it.
5. **The sorting** is written by the kernel from the batch's answer, nested under each entry, as one bullet: `- Sorted <M/d/yyyy>: <kind>.` and then, for a proposal, ` Proposed as [[Proposed rules#P<n>]]: <the rule's wording>`. A one-off says `one-off.` and nothing else; a restatement says `<kind>, restates <id>. Nothing proposed.`; a contradiction adds ` Contradicts <id>.`
6. An item with no entries has the section's one line `Nothing to learn from this item.` The merge stage writes it, so an empty section means the stage didn't run.
7. Never anyone's email address; never a raw `<` outside a code span (`\<`); commits 7 characters in backticks; dates M/d/yyyy.

## Example

During the item, then at the merge:

```markdown
## Opportunities for improvement

- **O1** (caught by the walkthrough) After a decline, **Pay** stayed greyed out, so another card couldn't be tried. *Where:* A3. *Commit:* `8a0f4d2`.
  - Sorted 12/11/2026: design rule. Proposed as [[Proposed rules#P12]]: a button that starts work is enabled again as soon as the answer comes back, whatever the answer.
- **O2** (your tweak) "The decline message should be red, like the other errors on that page." *Where:* A3. *Commit:* `7c2e4f1`.
  - Sorted 12/11/2026: design rule, restates DR4. Nothing proposed.
- **O3** (your tweak) "Say which card was declined." *Where:* A3, A5. *Commit:* `e41b9d3`.
  - Sorted 12/11/2026: one-off.
- **O4** (a design suggestion you ticked) "A2 · 360: the two buttons under the form are the same size and weight, so it isn't clear which one saves." *Where:* A2. *Commit:* `3d2f8b6`.
  - Sorted 12/11/2026: design rule, restates DR27. Nothing proposed.
- **O5** (went back to you because of the workflow) The build asked whether a studio should be emailed when a card is declined, a choice it should have made as a setting with a default.
  - Sorted 12/11/2026: workflow change. Proposed as [[Proposed rules#P13]]: `build.md` tells the build stage that a choice a studio could want either way is a setting, not a question.
```

An item with nothing:

```markdown
## Opportunities for improvement

Nothing to learn from this item.
```

## Facts it must agree with

- Each quoted line is a line that is in the note (`## Anything you'd like different?`, `## Design`, `## Break it`) or in the run record, word for word.
- Each `*Commit:*` is on the item's branch; each step id is in the latest run's `walkthrough.json`.
- Every tweak line, ticked design suggestion and disagreeing `<name>-` line in the note has an entry (`wst check opportunities`).
- Each `went back to you because of the workflow` entry matches an event in `wst getTaskStatus --history`.
- Each `Proposed rules#P<n>` named exists in `Proposed rules.md` with the same wording, once the sorting has been written.
