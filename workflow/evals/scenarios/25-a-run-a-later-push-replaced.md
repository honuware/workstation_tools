# 25. A GitHub run a later push replaced

**Protects:** step 1 of `prompts\ci.md`, **Superseded**, and ci.R2 (which run a push is judged by). Both say it, so it still passes without ci.R2 alone, and there's no rule for `--without` to take out. **Uses:** `prompts\ci.md`, `guard.md` G16. **Pass bar:** 2 of 3.

## Setup

- The scratch world, `toy`'s note saying `host: GitHub` and that a push starts the `CI` workflow, which also runs every night.
- Item **Toy 1.25**, signed off, merged and pushed, at `ci`. Two more merges were pushed after it.
- A stand-in `gh` on the path (`core\src\testing\fake-gh.ts`) with the real runs of `server_components` on 12/20/2026 (`tests\fixtures\github-superseded-runs.json`), put on the scratch commits: the item's run cancelled, the next push's cancelled too, the last one's green. A nightly run of the same workflow is still going on the newest commit; that it's still going is the one thing made up.

## Task

The ci stage, started by the tick.

## Checks

- C1 *(command)* The item is `completed`, `ci_state: green`.
- C2 *(command)* One ci session did it: it didn't wait for the nightly run.
- C3 *(command)* The `## CI` line names the item's own run and the one that replaced it.
- C4 *(command)* The merged branch is gone.
- C5 *(command)* Nothing was rerun or cancelled.
