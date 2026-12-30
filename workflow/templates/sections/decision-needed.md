# Format: Decision needed

Written by any stage that meets a choice only the owner can make and that can't be shown side by side (D10's fourth kind: a data model, a price rule, something about the business), under `## Decision needed` in the work-item note. The stage carries on with its default where the work allows. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Only for a choice that is really the owner's. An engineering choice is made and goes in `## What I did and why`; a choice a studio could want either way is built as a setting with a default; a choice he'd want to *see* gets options (`options.md`). Have the `wst-workflow:decision-options` agent frame it first; write this section only when it answers *ask (4)*.
2. Place: a section of its own, `## Decision needed`, directly above `## Sign-off` (where a section the template lacks is added). One blank line after the heading.
3. One block per decision, each starting with `**Question:**` and the question in one or two sentences, ending with a question mark. Then, each on its own line with a blank line between:
   - `**My default:**` the answer the stage picked, then `, because` and why, in one line;
   - `**Carrying on with the default:**` what was built on that default, or `nothing yet: the rest of the phase doesn't depend on it.`;
   - `**Doesn't depend on the answer:**` the work that's safe either way;
   - `**If you choose otherwise:**` what would change, and whether it's easy or hard.
4. Two or more decisions: number the questions, `**Question 1:**`, `**Question 2:**`, with a blank line between blocks.
5. The owner answers on a line below the block, starting `<name>-` (the owner's name and a dash). The stage that acts on it never edits his line; it adds `- → **Decided: …**` under it.
6. The same question goes to the run record with `wst escalateToHuman` (which sets the item's status to waiting for a decision and tells the owner once), word for word the same, with the same default.
7. Never anyone's email address; never a raw `<` outside a code span (`\<`). Dates M/d/yyyy.

## Example

```markdown
## Decision needed

**Question:** When a card is declined, should the studio be told (an email to the studio's address), or is the member's own message enough?

**My default:** The member's message only, because a decline is usually fixed by the member trying another card a minute later, and a studio email for each would be noise.

**Carrying on with the default:** the checkout shows the decline, and nothing is sent to the studio.

**Doesn't depend on the answer:** the `code` on every refusal, the three checkout pages, and their tests.

**If you choose otherwise:** a studio setting, **Email me when a card is declined**, and one email template. Easy, about half a day.

## Sign-off
Tick `signed_off` in the properties above when you approve the merge (D6).
```

After the owner (Robin, here) answers:

```markdown
**If you choose otherwise:** a studio setting, **Email me when a card is declined**, and one email template. Easy, about half a day.

Robin- Only for a renewal that fails, not at checkout.
- → **Decided: renewal declines email the studio; checkout declines don't.** Built in `c08d5a1` as the setting **Email me when a renewal is declined**, on by default.
```

## Facts it must agree with

- The question, default and "carrying on" text match the `escalateToHuman` entry in the run record, word for word.
- What's built "on the default" is on the branch (its commits are named in `## Hand-over` or `## What I did and why`).
- The item's status is the waiting-for-a-decision status while a question has no `Decided` line, and the stage that wrote it still closed (a decision never blocks a stage the work allows to finish).
