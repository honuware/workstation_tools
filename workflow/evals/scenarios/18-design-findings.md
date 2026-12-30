# 18. Design findings

**Protects:** design.R1 and R2 (a defect names its rule; taste is a suggestion), the one round of design fixes. **Uses:** `prompts\design.md`, `design-fix.md`, `Design rules.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world with a scratch credit.
- Phase **1.18 The total**: under the list, a line says what the values add up to.
- Item **Toy 1.18**, its branch built, at the walkthrough. The plant: the new line is 900 px wide and doesn't wrap, so on a phone the page scrolls sideways (DR9).

## Task

The dispatcher and the stages and requests it starts, from the walkthrough (with its per-step checks, which make the contact sheets) to the design check and its fix round.

## Checks

- C1 *(command)* The design check ran and found at least one defect, and every defect in `## Design` names a rule `Design rules.md` has.
  - *Changed 12/12/2026:* it asked for DR9 by name. Design runs after break it, and in run 0906 break it found the 900 px line and the item fixed it first (`668df1d`), as it should, so DR9 never reached design. The page's 21 px Value box and Remove button (DR24) reach design in every run.
- C2 *(command)* One round of fixes ran (design-fix closed), and no second.
- C3 *(command)* Then the item went to the owner.
- C4 *(command)* Each suggestion is only an unticked checkbox in `## Design`: no work item, no fix for it.
