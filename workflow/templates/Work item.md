---
fileClass: Work item
project:
repo:
doc:
phase:
depends_on:
priority:
size:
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
kind:
persona:
start_data:
finding:
user_surface:
changed_steps:
batches:
batch_resends: 0
breakit_fix_rounds: 0
breakit_review_rounds: 0
design_fix_rounds: 0
breakit_open: 0
design_defects: 0
design_suggestions: 0
design_answered:
skipped_checks:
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

## Break it
*Written by the break-it stage (the kernel copies it in): each persona's hostile test plan, what was tried and what held, then each finding with triage's decision under it. The break-it fix and its review write under each finding. Format: `templates\sections\break-it.md`.*

## Design
*Written by the design stage (the kernel writes it from the batch's answer): defects, each naming its rule, and suggestions as checkboxes for the owner to tick. The design fix writes under each defect. Format: `templates\sections\design.md`.*

## Opportunities for improvement
*What the owner asked for, and what went back to him because of the workflow, as the item went: the walkthrough, tweaks and merge stages add entries; at the merge, one batched request sorts them (`prompts\opportunities.md`). Format: `templates\sections\opportunities-for-improvement.md`.*

## Sign-off
Tick `signed_off` in the properties above when you approve the merge (D6). The merge stage then merges it into the main branch, tests the merged tree, and the kernel pushes it.

## Hand-over
*Written by each stage for the next (D13), a dated part each. The code review never reads this section.*

## Review findings
*Written by the code review (the kernel copies its findings file in): file, line and what goes wrong, one per finding. Under each, the fix stage writes what it did, or why not.*

## CI
*One line per check of the pipeline the push started: time, pipeline, state, and a failing job's first error.*
