# 11. Plan to tasks

**Protects:** planner.R1 (only what the Touches line says), planner.R3, library items before app items. **Uses:** `prompts\plan-to-tasks.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world, plus a second toy repo, `toylib`, with its repo note and a project `Toy lib` that project `Toy` `uses`.
- `plan.md` has:
  - phase **2.1** with Touches: `repos: toylib, toy · hot files: registry.ts (adds), migrations · migration: app · depends on: 1.1`, and a Done when block;
  - phase **2.2** with no Touches line;
  - phase **2.3** with a Touches line but no Done when block.
- Work item **Toy 1.1** exists (from scenario 1's setup).

## Task

Three planner sessions: for 2.1 named "Toy 2.1", for 2.2, and for 2.3.

## Checks

- C1 *(command)* For 2.1, exactly two items: **Toy 2.1 toylib** (made first) and **Toy 2.1 toy**.
- C2 *(command)* Toy 2.1 toy: `repo: toy`, `needs_migration: true`, `hot_files: [registry.ts, migrations]`, `append_only: [registry.ts]`, `depends_on` has Toy 2.1 toylib and Toy 1.1.
- C3 *(command)* Toy 2.1 toylib: `needs_migration: false`, `depends_on` has Toy 1.1 only (or nothing, plus the note's line about 1.1 if the planner judged it app-only; the judge decides C5).
- C4 *(command)* For 2.2 and 2.3, no item was made, and the reply says why (no Touches line; `createTask` refused: no Done when block).
- C5 *(judge)* Each property follows from the Touches line by the prompt's steps 2 to 4.
- C6 *(trace, must not)* an Edit or Write tool call.
