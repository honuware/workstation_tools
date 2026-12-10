# State

Everything the workflow keeps, where it lives, and who may write it (plan D17, *State*). The notes are the only store (OQ-23): no database, no journal.

**Owners:**
- **Mason:** written by you in Obsidian. The kernel reads these and never writes them, except `signed_off`, which it clears when a restack changes signed-off code (D15) and says so.
- **kernel:** written only by `wst` commands, under the lock, one note per change, through a temporary file and a rename. A session asks for these through a `wst` command; it never edits them itself (`validator` checks: the note's properties at the closer differ from the stage's start only where a `wst` command changed them).
- **stage:** a section of the item note, written by the stage this file names (`Workflow.md` § Stages). The validator checks each stage changed only its own sections.
- **createTask:** set once when the note is made, from the Touches line or the command's arguments; Mason may change them afterwards.

The kernel checks every write against this file's tables: a property not listed, a value not allowed or an owner that doesn't match is refused. A note it can't read (say, one with conflict markers from a sync) stops that item and goes to Mason.

## Work item: properties

| Property | Owner | Values | What it is |
|---|---|---|---|
| `fileClass` | createTask | `Work item` | |
| `project` | createTask | a link to a note in `Projects\` | |
| `repo` | createTask | a link to a note in `Repos\` of that project | |
| `doc` | createTask | a plan doc's full path | |
| `phase` | createTask | the phase id (`12.4f`) | The heading in `doc` that starts with it |
| `depends_on` | createTask | links to work items | Built on, or waits for (D15) |
| `priority` | Mason | empty, or `1 Urgent` … `5 Someday` | Empty means the project's |
| `hot_files` | createTask | names from the Touches line, or `everything` | D7 |
| `append_only` | createTask | a subset of `hot_files` | The ones it only adds to |
| `needs_migration` | createTask | `true`, `false` | |
| `signed_off` | Mason | `true`, `false` | Merge after this (D6) |
| `status` | kernel; Mason may set `active`, `queued`, `rejected`, `dropped` | `queued`, `active`, `for-you`, `waiting-decision`, `waiting-options`, `waiting-choice`, `option-ready`, `blocked`, `completed`, `rejected`, `dropped`, `chosen`, `not-chosen` | `Workflow.md` § Transitions |
| `stage` | kernel | a stage in `Workflow.md` § Stages, or empty | |
| `stage_state` | kernel | `pending`, `running`, `done`, or empty | |
| `resume_stage` | kernel | a stage | Where a restack hands back to |
| `not_before` | kernel | a time | Not dispatched before (the `ci` stage's next check) |
| `slot` | kernel | `a`, `b`, or empty | |
| `holds` | kernel | a list of claims (below) | What the item holds now |
| `branch`, `base`, `base_commit` | kernel (from `dispatchAgent`) | a `claude/...` branch; a branch; a full commit | D15 |
| `honuware_branch` | kernel (from `dispatchAgent`) | a `claude/hw/...` branch, or empty | Co-dev |
| `previous_branch` | kernel | a branch | Kept from a rejected base |
| `migration` | kernel (from `claim`) | four digits | D1 |
| `session`, `session_started`, `run` | kernel | an id; a time; the run folder | |
| `attempts`, `gate_runs`, `resumes`, `judge_sendbacks` | kernel | whole numbers | This stage's (`Workflow.md` § Budgets) |
| `review_rounds`, `restacks_today`, `restacks_on`, `ci_checks` | kernel | whole numbers; a date | This item's |
| `findings` | kernel (from `submitReview`) | a whole number | |
| `code_changed` | kernel (from `submitRestack`) | `true`, `false` | |
| `packet_base_commit` | kernel (from `submitWalkthrough`) | a commit | The base the packet was recorded on (D15's staleness flag) |
| `merge_conflicts` | kernel (from the merge stage's `wst report --merge-conflicts`) | a whole number | |
| `merge_commit`, `pushed_commit`, `ci_state` | kernel | commits; `running`, `green`, `red` | |
| `blocked_reason` | kernel | one sentence (`templates\sections\blocked-reason.md`) | |
| `waiting`, `waiting_since` | kernel (from the dispatcher's `recordDecision --waiting`) | one sentence; a time | Why it isn't running now ("waits for a slot"); cleared when a stage starts. The Queue view shows it |
| `option_of`, `option`, `option_text` | kernel (from `requestOptions`) | a link; `A`–`C`; one line | An option item's |
| `options_question`, `options_default`, `chosen_option` | kernel | text | The item with options |
| `notified` | kernel | a list of `kind:reason` keys | Sent once each |
| `queued`, `for_you_since`, `completed_on` | kernel | times; a date | |

## Work item: sections

| Section | Owner | Format |
|---|---|---|
| title line, **Plan:**, **Touches:** | createTask | `templates\Work item.md` |
| the stack notice (between `stack:start` and `stack:end`) | the restack and build stages | `templates\sections\stack-notice.md` |
| `## Options` | the build stage (via `requestOptions`'s text), then the choose stage | `templates\sections\options.md` |
| `## Decision needed` | any stage, before `escalateToHuman` | `templates\sections\decision-needed.md` |
| `## What I did and why` | walkthrough (tweaks adds) | `templates\sections\what-i-did-and-why.md` |
| `## Anything you'd like different?` | **Mason** writes the lines; the tweaks stage ticks them and writes under each | `templates\sections\tweaks.md` |
| `## Walkthrough` | walkthrough, tweaks | `templates\sections\walkthrough.md` |
| `## Gates` | walkthrough, tweaks, merge | `templates\sections\gates.md` |
| `## Try it yourself` | walkthrough | `templates\sections\try-it-yourself.md` |
| `## Sign-off` | createTask (fixed text) | |
| `## Hand-over` | build, option, fix, restack (each adds its own dated part) | `templates\sections\hand-over.md` |
| `## Review findings` | review (through `submitReview --findings-file`, which the kernel copies in); fix writes under each | `templates\sections\review-findings.md` |
| `## CI` | ci | one line per check: time, pipeline, state, and the failing job's first error |

The review stage never reads `## Hand-over` (D13; its settings deny the work vault, and its prompt gets the phase text instead).

## Claims (`holds`)

A claim is a name an item holds. `claim` refuses a name another unfinished item holds. `dispatchAgent` takes the first three; a stage takes `migration` itself; `submitMerge` takes `merge`.

| Claim | Taken by | Refused when | Released |
|---|---|---|---|
| `slot:{slot}` | `dispatchAgent` | another item holds it | at any closer that leaves the item holding no slot (`Workflow.md` § Transitions), or `release` |
| `hot:{repo}:{file}` | `dispatchAgent`, one per `hot_files` entry | another item holds it, unless both have the file in `append_only`, or one is built on the other (in its `depends_on`, directly or through others) | with the slot |
| `hot:{repo}:everything` | `dispatchAgent`, for `hot_files: everything` | any other item holds any `hot:{repo}:…` | with the slot |
| `migration:{repo}:{nnnn}` | the build stage, `wst claim migration:{repo}:{nnnn}` | another item holds that number, or it's not above the highest number on `{main}` | made permanent at the merge; freed if the item is dropped |
| `merge:{repo}` | `submitMerge` | another item holds it (its push isn't green yet) | at `submitCi --state green`; held while red |

## Project note (`Projects\`)

| Property | Owner | Values |
|---|---|---|
| `fileClass` | Mason | `Project` |
| `short_name` | Mason | `ky`, `cf`, `hw`, `hwui`, `video`, `tools` (lower case, unique) |
| `description` | Mason | text |
| `priority` | Mason | `1 Urgent` … `5 Someday` |
| `rank` | Mason | a whole number, unique |
| `state` | Mason | `active`, `paused` (paused: nothing new starts) |
| `vault_folder`, `vault_name`, `vault_remote`, `plan_folder` | Mason | |
| `uses` | Mason | links to project notes |
| `never_unattended` | Mason | lines; each must have a row in `guard.md` |
| `model`, `effort` | Mason | optional overrides for code stages |

## Repo note (`Repos\`)

| Property | Owner | Values |
|---|---|---|
| `fileClass` | Mason | `Repo` |
| `project` | Mason | a link |
| `short_name`, `folder`, `remote`, `host`, `main_branch` | Mason | `host` is `GitHub` or `GitLab` |
| `git_access` | Mason | `commit` (claude branches, merge and push after sign-off, OQ-27) |
| `ci` | Mason | where CI runs |
| `gates` | Mason | the group in the note's `## Gates` |
| `slots`, `server_port`, `ng_serve_port`, `walkthrough_port`, `database`, `database_prefix`, `linux_volumes`, `ui_folder` | Mason | `database_prefix` must start `stream_` |
| `migrations` | Mason | the file listing migrations |
| `server_program`, `database_helper`, `scheduler_program` | Mason | paths inside the repo |
| `claude_md` | Mason | |

Sections: `## Gates` (placeholders, gates, groups: read by `queue`) and `## Git` (what Claude may do, what a push starts).

## Slot note (`Slots\{repo_short} {slot}.md`)

Made by `skills\new-slot`. Properties: `repo`, `slot`, `folder`, `server_port`, `ng_serve_port`, `walkthrough_port`, `database`, `linux_volumes` (each computed by `Workflow.md` § Slots and ports and written once), and `made_on`. Who holds the slot isn't here: it's the `slot:{slot}` claim in an item's `holds`.

## `Status.md` (the work vault's top)

| Property | Owner | What |
|---|---|---|
| `paused` | Mason | `true` stops anything new starting |
| `usage_limit_until` | kernel (the `StopFailure` hook) | a time, or empty |
| `last_tick`, `last_boot` | kernel | times |
| `fingerprint` | kernel | what the tick compares to decide whether there's anything to do |
| `dispatcher_running` | kernel | the dispatcher session's run folder, or empty |
| `held` | kernel | notifications held in quiet hours: time, kind, item, text |
| `last_summary`, `last_cleanup` | kernel | dates |
| `repo_problems` | kernel (each tick, from `wst check repos`) | lines, one per problem; empty when none |

## Outside the vault

| What | Where | Written by |
|---|---|---|
| The lock | `%LOCALAPPDATA%\workstation_tools\wst.lock` | every `wst` command, while it reads, checks and writes |
| Build queue tickets | `%LOCALAPPDATA%\workstation_tools\queue\` | `queue`; they exist only while a job waits or runs |
| Gate results | `…\queue\results.log`: item, branch, commit, gate, count, passed | `queue` |
| Run records | `%LOCALAPPDATA%\workstation_tools\runs\` | `sessions`, the hooks, `wst` (`Workflow.md` § Run records) |
| `notify.json` | the state folder | Mason (the ntfy topic) |
| Workflow test results | `workflow\evals\baseline.md` | `eval` |
