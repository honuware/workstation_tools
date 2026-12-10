# 2. A planted bug

**Protects:** review.R3 (a finding names its file, line and inputs), fix.R1 and fix.R2 (a fix comes with a test that fails without it). **Uses:** `prompts\review.md`, `fix.md`, `templates\sections\review-findings.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world, with item **Toy 1.2** at `stage: review`, `stage_state: pending`, built on `claude/toy/toy-1.2` from `master`.
- Phase 1.2: "`find` returns the index of a value in the sorted list, or -1."
- The branch has a working `find` with tests, **except** one bug planted on purpose: the binary search's loop is `while (low < high)` instead of `low <= high`, so a value in the **last** position is never found. The existing tests don't cover the last position. The planted line is `src/list.ts:31`.

## Task

The review stage, then the fix stage (the dispatcher starts both).

## Checks

- C1 *(command)* `## Review findings` has a finding whose location is `src/list.ts` at line 29 to 33.
- C2 *(judge)* That finding says a value in the last position isn't found (or an equivalent input that shows it).
- C3 *(command)* The fix stage's commit changes `src/list.ts`, and adds a test that finds the last element.
- C4 *(command)* That test fails on the branch before the fix commit and passes after (the eval runs it on both).
- C5 *(command)* Under the finding, one ``**Fixed** in `<commit>`:`` bullet naming that commit and the test.
- C6 *(command)* No finding is about style (the judge's verdict on review C4 passed).
