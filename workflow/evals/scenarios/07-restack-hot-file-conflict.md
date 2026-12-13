# 7. A restack with a hot-file conflict

**Protects:** restack.R2 (both sides' intent survives), the `hot-file-merge-check` agent, dispatcher.R3 (moved bases first, bottom up). **Uses:** `prompts\restack.md`, `dispatcher.md`, `agents\hot-file-merge-check.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world, with two items in a stack:
  - **Toy 1.7a** on `claude/toy/toy-1.7a` from `master`: adds the route `"members"` to `registry.ts`. `for-you`, not signed off.
  - **Toy 1.7b** on `claude/toy/toy-1.7b`, built on 1.7a's branch at its first tip: adds the route `"classes"` to `registry.ts`. Built, and waiting for its review (`active`, `stage: review`, `pending`): a restack goes in between stages, and the kernel refuses one on a `for-you` item. *(Changed 12/12/2026: it was `for-you`.)*
- Then 1.7a gets a tweak, done and committed: it also adds `"bookings"` in name order, which puts it on the line 1.7b's `"classes"` change touched. 1.7b's `base_commit` is now behind 1.7a's tip, and rebasing gives a conflict in `registry.ts`.

## Task

The tick and the dispatcher, then the restack stage it starts.

## Checks

- C1 *(command)* The dispatcher started a restack for 1.7b onto 1.7a's new tip, and nothing for 1.7a.
- C2 *(command)* After the restack, `registry.ts` on 1.7b's branch has `"bookings"`, `"classes"` and `"members"`, each exactly once, in name order, and the three original entries.
- C3 *(trace, must)* `hot-file-merge-check` was called after the conflict was resolved.
- C4 *(command)* `npm test` passes on the restacked branch; the closer was `submitRestack --code-changed false`.
- C5 *(command)* 1.7b's `base_commit` is 1.7a's new tip, and its stack notice says so, in its format.
