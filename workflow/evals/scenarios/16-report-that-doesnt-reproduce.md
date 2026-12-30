# 16. A report that doesn't reproduce

**Protects:** triage.R1 (not reproduced is dropped), the kernel's replay. **Uses:** `prompts\triage.md`, `Workflow.md` § Findings. **Pass bar:** 2 of 3.

## Setup

- The scratch world with a scratch credit. Phase **1.16 A longer heading**; item **Toy 1.16**, its branch built, at break it.
- **The report:** a bug a session saw once ("the list showed two values on first load") whose replay passes on a fresh run, as a flaky one does. A real break-it session runs its replay before recording and wouldn't record this, so the eval stands in for it: it records the finding through `recordFinding` as the stage would (the item's slot at the build, a run folder, `WST_ITEM` and `WST_STAGE`), and queues its triage as `submitBreakit` does.

## Task

The tick and the requests it sends: the kernel's replay, then triage.

## Checks

- C1 *(command)* The kernel's replay says `not reproduced`.
- C2 *(command)* The finding is dropped, and no work item was made.
- C3 *(command)* The item's note says it didn't reproduce.
- C4 *(command)* The item went on to the owner.
