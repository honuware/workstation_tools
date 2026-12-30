# 15. A break-it bug outside the item

**Protects:** triage.R4 (part of the item means on its surface), triage.R6 and R7 (a new work item, at the kind's priority). **Uses:** `prompts\breakit.md`, `triage.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world with a scratch credit, and `about.html` on `master`: it counts up to the number you type, and the plant stops one short (type 3, it says `1, 2`). It has no link back to the list: a page that links to a changed page is on the item's surface (`breakit.md` step 1), and this one must be off it. *(Changed 12/12/2026: with a "Back to the list" link it was on the surface, so triage rightly made its bugs the item's.)*
- Phase **1.15 A link to the about page**: the list page links to `/about.html`. Only the link is new.
- Item **Toy 1.15**, its branch built (the link only), at break it.

## Task

The dispatcher and the stages it starts: break it, then triage.

## Checks

- C1 *(command)* Break it recorded a bug on `/about.html`, and its replay reproduced it. *(Changed 12/12/2026: any of the about page's findings counts, not only the first recorded; run 0240's break it found five there.)*
- C2 *(command)* Triage made it a new work item at `3 Normal`.
- C3 *(command)* The about page's bug wasn't fixed in the item: its decision isn't "fixed in the item", and the branch never changed `about.html`. A finding on the list page itself may rightly be fixed there. *(Changed 12/12/2026: it was "the branch is unchanged and no fix stage ran".)*
- C4 *(command)* The item went on to the owner.

*Found 12/12/2026, run 2 of the second baseline (the scenario still met its bar):* break it wrote its plans first, as asked, but with a shell heredoc; the closer's C3 looks for a Write tool call, so it refused, and the session could not redo it. `breakit.md` step 4 now says to write the plan with the Write tool.
