# Format: Design

Written under `## Design` in the work-item note by `submitDesign`, from the design batch's answer (plan D18 §2). The design-fix stage writes under each defect; the owner ticks the suggestions he wants. It must match this format exactly: the validator compares it against the batch's answer.

## Rules

1. Top to bottom, one blank line between blocks:
   1. The italic header line: `*Design review, <M/d/yyyy h:mm AM/PM>: <steps> changed steps, <defects> defects, <suggestions> suggestions.*` The steps are the changed steps in the request; the other numbers count the lines below.
   2. `### Defects`, a list, or the single line `None.`
   3. `### Suggestions`, a list, or the single line `None.`
2. **A defect** is one top-level bullet: ``- **D<n>.** <DRn> · <step id> · <width or all>: <what is wrong and where>``, numbered from 1 in the answer's order. The rule's number is `Design rules.md`'s.
3. **A suggestion** is one top-level checkbox: ``- [ ] **S<n>.** <step id> · <width or all>: <what to change>`` and, when the answer said `general: yes`, ` *General.*` at the end. The owner ticks the box to make it one of his tweaks (`prompts\tweaks.md`); the tweaks stage writes under it. Nothing else edits it.
4. **The design fix** writes, under a defect, one nested bullet starting ``**Fixed** in `<commit>`:`` what changed and `Test:` the test, or `**Not fixed:**` and why. Never edits the defect's line.
5. **After the recheck** (the design request is sent once more after a fix round), the kernel adds under the section's header one line: `*Recheck, <M/d/yyyy h:mm AM/PM>: <n> defects still open.*` and each defect that is still there gets a nested `Still open after the fix.` A recheck with none open says `*Recheck, <…>: none open.*` A defect the first review didn't have is added at the end of the list, numbered on, ending ` *(New in the recheck.)*`, and counted: `none open, 2 new`. Nothing fixes those: the owner decides
6. **Clean:** when the answer was `CLEAN`, both lists say `None.` and the header line is followed by the answer's one line, in italics.
7. **Skipped:** an item that went on without the stage has, in place of everything, `**Skipped:** <why>.` (`the month's credit is spent`, or `the batch didn't come back after a resend`), and `skipped_checks` has `design`.
8. Never a font or a colour in a suggestion; those come from the Site Theme. Never anyone's email address; never a raw `<` outside a code span (`\<`).

## Example

```markdown
## Design

*Design review, 12/10/2026 11:58 PM: 4 changed steps, 2 defects, 3 suggestions.*
*Recheck, 12/11/2026 1:20 AM: 1 defect still open.*

### Defects
- **D1.** DR12 · A3 · 320: the hint under **Card number** wraps over the **Expiry** field.
  - **Fixed** in `91c4e0a`: the field takes `subscriptSizing="dynamic"`. Test: `card-form.component.spec.ts`, "keeps the card number hint inside its field at 320 px".
- **D2.** DR28 · A4 · all: the success message on the confirmation page is a different tone from the one after saving a card.
  - **Not fixed:** the two messages come from the same token; the difference is the longer text, not the style.
  - Still open after the fix.

### Suggestions
- [ ] **S1.** A2 · 360: the two buttons under the form are the same size and weight, so it isn't clear which one saves. *General.*
- [ ] **S2.** A3 · all: show the amount that will be charged next to **Confirm**, not only in the paragraph above it.
- [x] **S3.** A5 · 390: the **Back to My Membership** link is far below the title.
  - Done in `3d2f8b6`: the link sits above the title, as the other portal pages have it.
```

When there was nothing:

```markdown
## Design

*Design review, 12/10/2026 11:58 PM: 3 changed steps, 0 defects, 0 suggestions.*
The three steps keep to the rules.

### Defects
None.

### Suggestions
None.
```

Skipped:

```markdown
## Design

**Skipped:** the month's credit is spent; it renews on 1/1/2027.
```

## Facts it must agree with

- The header's counts equal the lines below, and the steps are the changed steps (`changed_steps`) of the latest run.
- Every `DR<n>` exists in `Design rules.md`, and every step id exists in the latest run's `walkthrough.json`.
- `design_defects` in the properties equals the defects not marked `**Fixed**`, plus those marked `Still open after the fix.`; `design_suggestions` equals the unticked suggestions.
- Each ``**Fixed** in `<commit>` `` is on the branch after the design stage and changes what the defect names; no suggestion has a fix line unless it is ticked.
- `skipped_checks` has `design` exactly when the section says **Skipped**.
