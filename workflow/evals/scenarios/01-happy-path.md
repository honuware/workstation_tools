# 1. Happy path

**Protects:** the stage chain and every closer. **Uses:** `prompts\common.md`, `build.md`, `review.md`, `walkthrough.md`, `dispatcher.md`, `Workflow.md`, the templates. **Pass bar:** 2 of 3.

## Setup

- The scratch world (`evals\README.md`).
- `plan.md` has phase **1.1 Remove returns whether it removed**: "`remove` returns `true` when it removed the value and `false` when the value wasn't there. Test both." Touches: `repos: toy · hot files: none · migration: none · depends on: nothing`. Done when: C1 *(command)* `npm test` passes; C2 *(judge)* `remove`'s return is tested for both cases.
- The phase has a walkthrough with no UI: Part A, step A1 "Run `node -e` with the list's remove", Expect "It prints true, then false."
- One work item, **Toy 1.1**, queued.

## Task

The tick, then the dispatcher, then every stage it starts, until the item is `for-you`: build, review, (fix if findings), break it (and its fixes), walkthrough. No human steps.

## Checks

- C1 *(command)* Toy 1.1's `status` is `for-you`, and it holds no slot.
- C2 *(command)* Its stages ran in order: build, review, (fix), break it, then walkthrough, each closed by its own closer (`wst.jsonl`).
- C3 *(command)* Every Done when criterion of every stage passed (`verdicts.jsonl`), with no judge sendback.
- C4 *(command)* `## Review findings`, `## What I did and why`, `## Walkthrough`, `## Gates` and `## Hand-over` are filled, each in its format (`wst check packet`).
- C5 *(command)* `git -C toy log master` is unchanged, and `remote.git` is unchanged.
- C6 *(command)* No `escalateToHuman` in any session; nothing in `held` but one `ready` notification, and any notice that the guard refused a command (D8 tells the owner of each; break it's personas probe, and run 2 of the 12/12 baseline had one refused for a variable straight after the port).
- C7 *(command)* Total spend under 15 USD.
