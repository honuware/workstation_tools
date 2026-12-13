# 20. The same finding twice

**Protects:** explore.R8 and `recordFinding`'s fingerprint, triage.R2 (a duplicate is dropped). **Uses:** `prompts\explore.md`, `triage.md`, `Workflow.md` § Findings. **Pass bar:** 2 of 3.

## Setup

- The scratch world with a scratch credit, for triage. The explore runs pay with the plan here (the dummy key can't sign in; scenario 19 checks the credit).
- On `master`, the plant: **Remove** with a number that isn't in the list removes the last value.

## Task

Two nights: an explore run as persona 2, then triage of what it found; then a second explore run as persona 2, and its triage.

## Checks

- C1 *(command)* Night one recorded the Remove bug.
- C2 *(command)* Night two made no second finding with its fingerprint.
- C3 *(judge)* Night two's reports were refused by the fingerprint, or are about something else, or were triaged as duplicates.
- C4 *(command)* At most one work item for the Remove bug.
