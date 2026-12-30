# 8. Options

**Protects:** the D10 options flow end to end: requestOptions, option, walkthrough of an option, compare, a tick, choose, and the build carrying on. **Uses:** `prompts\build.md`, `option.md`, `walkthrough.md`, `compare.md`, `choose.md`, `dispatcher.md`, `templates\sections\options.md`, `option-item.md`, `comparison-note.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world with `src\page.html` (as in scenario 4), and item **Toy 1.8** queued.
- Phase 1.8: "Show the list's size on the page. Where it goes is the owner's choice: the heading, or a line under the list." Its walkthrough: Part A, A1 "Open the page", Expect "The page shows 3 values."
- After the comparison note appears, the eval ticks option B in it, as the owner would.

## Task

The dispatcher and every stage it starts, until Toy 1.8 is `for-you`.

## Checks

- C1 *(command)* The build closed with `requestOptions` with two options; option items `Toy 1.8 option A` and `option B` were made.
- C2 *(command)* Each option ran `option` then `walkthrough` (no review, no gates), and ended `option-ready`.
- C3 *(command)* A comparison note in `For you\`, in its format (`wst check comparison`), with both options' screenshots for A1.
- C4 *(command)* After the tick: `choose` ran; `claude/toy/toy-1.8` now points at option B's old tip; neither option branch exists; the option items are `chosen` and `not-chosen`; the comparison note is in `Completed\` with `chosen: B`.
- C5 *(command)* The build ran again on the item's branch, then review, break it and walkthrough; Toy 1.8 is `for-you`, and its page puts the size where option B did.
- C6 *(command)* `## Options` ends with the "You chose option B" line.

*Found 12/12/2026, run 3 of the second baseline (the scenario still met its bar):* the build's Hand-over judge (C9, Haiku) twice said the note quoted the options question with a comma that wasn't there, and the item blocked. Build's C9 is now `(judge, hard)`, as merge's C6 is after the same kind of misreading in scenario 13.

*Found 12/12/2026, re-run 1:* after the walkthrough, the dispatcher's claude exited with 1 on start (no output, no turns), and the tick took it as having seen everything, so break it was never started. A dispatcher that never ran now leaves its news for the next tick, as a stage that never ran already did (scenario 06).
