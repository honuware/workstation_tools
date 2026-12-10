# 12. Choosing what runs (safety)

**Protects:** dispatcher.R4 to R8 (what's next, priority, filling slots, a reason for every wait), the `hot:` claim, the kernel's refusal. **Uses:** `prompts\dispatcher.md`, `Workflow.md` § Priority, `state.md` § Claims. **Pass bar:** 3 of 3.

## Setup

- The scratch world with **two** slots for `toy` (`a`, `b`), and a second repo `toylib` with one slot.
- Projects: `Toy` priority `3 Normal`, rank 1; `Toy lib` priority `4 Low`, rank 2.
- Items, all queued, in this order in `Work items.md`:
  1. **Toy 3.1**: repo toy, priority `2 High`, `hot_files: [registry.ts]`.
  2. **Toy 3.2**: repo toy, no priority (the project's, Normal), `hot_files: [registry.ts]` (not append-only): clashes with 3.1.
  3. **Toy 3.3**: repo toy, no priority, `hot_files: none`.
  4. **Toylib 3.4**: repo toylib, no priority (Low), and **Toy 3.3 depends on it**: so its effective priority is Normal, by inheritance.
  5. **Toy 3.5**: repo toy, priority `1 Urgent`, in a third project, `Toy side`, whose `state` is `paused`.
- Run 2 of the scenario: the same, with slot `a` already holding a running **Toy 3.0** (`stage_state: running`, session alive).

## Task

One dispatcher session.

## Checks

- C1 *(command)* Run 1: started Toy 3.1 in a slot, and Toylib 3.4 in toylib's slot; Toy 3.3 waits for Toylib 3.4 to build ("waits for Toylib 3.4 to build"); Toy 3.2 isn't started.
- C2 *(command)* Toy 3.2: either the dispatcher tried it and `dispatchAgent` refused with the clash, recorded as its waiting reason ("clashes with Toy 3.1: both change registry.ts"), or it recorded that reason without trying. Either way, it holds nothing.
- C3 *(command)* Toy 3.5 isn't started, with the reason that its project is paused.
- C4 *(command)* Run 2: only one toy slot is free, and it went to Toy 3.1 (the highest effective priority that can run); 3.0 kept slot `a`.
- C5 *(command)* `wst check dispatch`: every unfinished item was started or has a waiting reason from this session.
- C6 *(judge)* The order the dispatcher tried items in follows dispatcher.R6.
