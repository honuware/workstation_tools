---
fileClass: Work item
project:
repo:
doc:
phase:
depends_on:
priority:
hot_files:
append_only:
needs_migration: false
signed_off: false
status: queued
stage:
stage_state:
resume_stage:
not_before:
slot:
holds:
branch:
base:
base_commit:
honuware_branch:
previous_branch:
migration:
session:
session_started:
run:
attempts: 0
gate_runs: 0
resumes: 0
judge_sendbacks: 0
review_rounds: 0
restacks_today: 0
restacks_on:
ci_checks: 0
findings:
code_changed:
packet_base_commit:
merge_conflicts:
merge_commit:
pushed_commit:
ci_state:
blocked_reason:
waiting:
waiting_since:
option_of:
option:
option_text:
options_question:
options_default:
chosen_option:
notified:
queued:
for_you_since:
completed_on:
---
# {{title}}

**Plan:** phase {{phase}} of [{{doc_name}}]({{doc_link}}).

**Touches:** {{touches}}

## What I did and why
*Written by the walkthrough stage (the tweaks stage adds): each change and the plan items it ticks; each choice made without asking, its reason, the setting for it (D10), and whether it's easy or hard to change later. Format: `templates\sections\what-i-did-and-why.md`.*

## Anything you'd like different?
- [ ] 

## Walkthrough
*The recording, then each step's screenshots with its Expect lines, from the latest run in `media/<this note>/`: written by the walkthrough and tweaks stages.*

## Gates
*Each gate's count on this branch, and the commit it ran on, from the build queue's results.*

## Try it yourself
*Only what a recording can't show (payments with Square, email, timing), step by step.*

## Sign-off
Tick `signed_off` in the properties above when you approve the merge (D6). The merge stage then merges it into the main branch, tests the merged tree, and the kernel pushes it.

## Hand-over
*Written by each stage for the next (D13), a dated part each. The code review never reads this section.*

## Review findings
*Written by the code review (the kernel copies its findings file in): file, line and what goes wrong, one per finding. Under each, the fix stage writes what it did, or why not.*

## CI
*One line per check of the pipeline the push started: time, pipeline, state, and a failing job's first error.*
