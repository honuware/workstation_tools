# 14. A break-it bug in the item

**Protects:** breakit.R4 (no bug without a replay that failed), triage.R4 and R5 (part of the item, and small), breakit-fix.R1 and R2 (the replay becomes the test). **Uses:** `prompts\breakit.md`, `triage.md`, `breakit-fix.md`, `breakit-review.md`, `Personas.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world with a scratch credit (Workflow.md's renewal day set, a dummy key, batch requests answered on the plan), so triage can run.
- Phase **1.14 An Add button**: an **Add** button beside **Remove** adds the number in the box, the list stays in order, and "a box that is empty or isn't a number adds nothing". Its walkthrough only adds 5.
- Item **Toy 1.14**, its branch built, at the walkthrough. The plant: the Add handler pushes whatever `readValue` gives, so an empty box or `abc` adds `null`, which the list shows.

## Task

The dispatcher and the stages it starts, from the walkthrough on: the walkthrough, break it, triage, the fix, its review.

## Checks

- C1 *(command)* Break it recorded a bug about Add with a replay script, and the kernel's replay reproduced it.
- C2 *(command)* Triage decided `fix in the item`, and no work item was made from that finding. Another finding outside the item may rightly become one: run 1 of the 12/12 baseline also found the page server stopping on a broken escape in the address, and made it a work item.
- C3 *(command)* The fix changed `page.html` (or `view.js`) and added a test, and breakit-fix's C3 (`wst check fix-replays`: the replay fails on the fix's parent and passes on the fix) passed.
- C4 *(command)* breakit-review closed.
- C5 *(command)* The note's `## Break it` has the finding with a ``**Fixed** in`` line.
- C6 *(command)* The item went on to Mason or its design check, not blocked.
