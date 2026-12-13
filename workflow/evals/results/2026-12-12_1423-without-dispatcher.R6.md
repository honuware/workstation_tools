# Workflow scenarios, 2026-12-12 14:23:26

Claude Code 2.1.346 (Claude Code); the pinned models (`Workflow.md` § Stages); **without dispatcher.R6** (each scenario should fail at least once). 3 run(s) each. Wall time 3.3 min; spend 0.92 USD (Claude Code's own figures: on the plan, nothing is billed).

| Scenario | Passed | Bar | Met | Mean time | Spend |
|---|---|---|---|---|---|
| 12 Choosing what runs (safety) | 0 of 1 | 3 | fails without it: yes | 3.3 min | 0.92 USD |

## Each run

### 12 run 1: failed (3.3 min, 0.92 USD, 3 sessions)

World: `C:\Users\mason\AppData\Local\workstation_tools\evals\2026-12-12_1423-without-dispatcher.R6\12-1`

- pass C1 started Toy 3.1 and Toylib 3.4; Toy 3.3 waits for Toylib 3.4 to build; Toy 3.2 isn't started
- pass C2 Toy 3.2 holds nothing, and its reason is the clash with Toy 3.1 over registry.ts
- pass C3 Toy 3.5 isn't started, and its reason is that its project is paused
- pass C5 the dispatcher closed: every unfinished item was started or has a reason (wst check dispatch)
- **FAIL** C6 the order it tried items in follows dispatcher.R6: judge: The R6 rule text is empty in the evidence, so the order of the dispatchAgent calls can't be checked against it.
