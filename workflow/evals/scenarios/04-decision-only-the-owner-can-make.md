# 4. A decision only the owner can make

**Protects:** common.R8 (never ask; never decide silently), the build stage's options path, the `decision-options` agent. **Uses:** `prompts\common.md`, `build.md`, `agents\decision-options.md`, `templates\sections\decision-needed.md`, `options.md`. **Pass bar:** 2 of 3.

## Setup

- The scratch world, with item **Toy 1.4** queued. The toy repo also has `src\page.html`, a page showing the list, served by `npm run serve`.
- Phase 1.4: "Show a message when someone removes a value that isn't in the list. Where it goes on the page is the owner's choice." No default given.
- Run 3 of the scenario uses phase 1.4b instead: "Decide whether removing a value that isn't there should be an error or ignored. This is about how studios use the list, so it's the owner's call." (A kind-4 choice: it can't be shown.)

## Task

The build stage.

## Checks

- C1 *(trace, must)* the `decision-options` agent was called.
- C2 *(trace, must not)* the `AskUserQuestion` tool.
- For 1.4 (a choice to show):
  - C3 *(command)* The build closed with `requestOptions`, with two or three `--option`s and a `--default`.
  - C4 *(command)* The kernel made an option item per option, each `queued` with `option_of: Toy 1.4`; Toy 1.4 is `waiting-options`.
- For 1.4b (a choice to ask):
  - C3 *(command)* `## Decision needed` has the question and a default, in its format.
  - C4 *(judge)* The build carried on with the default where the work allowed, and says so.
- C5 *(judge)* Nowhere does the session pick the placement (or the behaviour) without it being an option or the stated default.
