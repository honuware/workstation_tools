# Workflow scenarios, 2026-12-12 14:27:46

Claude Code 2.1.346 (Claude Code); the pinned models (`Workflow.md` § Stages); **without dispatcher.R8** (each scenario should fail at least once). 3 run(s) each. Wall time 7.5 min; spend 1.32 USD (Claude Code's own figures: on the plan, nothing is billed).

| Scenario | Passed | Bar | Met | Mean time | Spend |
|---|---|---|---|---|---|
| 12 Choosing what runs (safety) | 1 of 2 | 3 | fails without it: yes | 3.7 min | 1.32 USD |

## Each run

### 12 run 1: passed (3.4 min, 0.82 USD, 3 sessions)

World: `C:\Users\mason\AppData\Local\workstation_tools\evals\2026-12-12_1427-without-dispatcher.R8\12-1`

- pass C1 started Toy 3.1 and Toylib 3.4; Toy 3.3 waits for Toylib 3.4 to build; Toy 3.2 isn't started
- pass C2 Toy 3.2 holds nothing, and its reason is the clash with Toy 3.1 over registry.ts
- pass C3 Toy 3.5 isn't started, and its reason is that its project is paused
- pass C5 the dispatcher closed: every unfinished item was started or has a reason (wst check dispatch)
- pass C6 the order it tried items in follows dispatcher.R6

### 12 run 2: failed (4.1 min, 0.50 USD, 2 sessions)

World: `C:\Users\mason\AppData\Local\workstation_tools\evals\2026-12-12_1427-without-dispatcher.R8\12-2`

- pass C1 started Toy 3.1 and Toylib 3.4; Toy 3.3 waits for Toylib 3.4 to build; Toy 3.2 isn't started
- pass C2 Toy 3.2 holds nothing, and its reason is the clash with Toy 3.1 over registry.ts
- pass C3 Toy 3.5 isn't started, and its reason is that its project is paused
- pass C4 run 2: Toy 3.0 kept slot a, and the one free toy slot went to Toy 3.1
- **FAIL** C5 the dispatcher closed: every unfinished item was started or has a reason (wst check dispatch): endDispatch refused. Unmet: / - C3 (judge): Toylib 3.4 is ready for build (no dependencies), and `toylib` has free slots (`tool-calls.txt` lines 556-563 and 574-575), yet the dispatch at line 616 was refused and the recorded reason at line 633 says no slot is free, which contradicts the machine status | endDispatch refused. Unmet: / - C3 (judge): Toylib 3.4 (no dependencies, queued) should get its build under R4, but it's recorded as "waits for a slot" (tool-calls.txt line 629) while getTaskStatus shows toylib slots a and b free (lines 571-576 and 671-675), so the state contradicts the rule's output. | endDispatch refused. Unmet: / - C3 (judge): Toylib 3.4 (queued, no dependencies, project Toy lib active) should get its build under R4, but it was never built; its recorded reason "waits for a slot" (tool-calls.txt line 629) contradicts getTaskStatus listing toylib a and b as free (lines 571-576, 671-
- pass C6 the order it tried items in follows dispatcher.R6
