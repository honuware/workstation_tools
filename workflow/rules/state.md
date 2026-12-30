# State

Everything the workflow keeps, where it lives, and who may write it (plan D17, *State*). The notes are the only store (OQ-23): no database, no journal.

**Owners:**
- **owner:** written by you in Obsidian. The kernel reads these and never writes them, except `signed_off`, which it ticks by rule (`Workflow.md` § Sign-off by rule) or when the owner signs off on the review website, with a passkey's signature (`Workflow.md` § The review website), and clears when a restack changes signed-off code (D15) and says so.
- **kernel:** written only by `wst` commands, under the lock, one note per change, through a temporary file and a rename. A session asks for these through a `wst` command; it never edits them itself (`validator` checks: the note's properties at the closer differ from the stage's start only where a `wst` command changed them).
- **stage:** a section of the item note, written by the stage this file names (`Workflow.md` § Stages). The validator checks each stage changed only its own sections.
- **createTask:** set once when the note is made, from the Touches line or the command's arguments; the owner may change them afterwards.
- **recordFinding:** set once by `wst recordFinding` when a finding's note is made, from its arguments; after that only the kernel changes them, and the owner may set `status: dropped`.

The kernel checks every write against this file's tables: a property not listed, a value not allowed or an owner that doesn't match is refused. A note it can't read (say, one with conflict markers from a sync) stops that item and goes to the owner.

## Work item: properties

| Property | Owner | Values | What it is |
|---|---|---|---|
| `fileClass` | createTask | `Work item` | |
| `project` | createTask | a link to a note in `Projects\` | |
| `repo` | createTask | a link to a note in `Repos\` of that project | |
| `doc` | createTask | a plan doc's full path | |
| `phase` | createTask | the phase id (`12.4f`) | The heading in `doc` that starts with it |
| `finding` | createTask (from triage's `createTask --finding`) | a link to a note in `Findings\`, or empty | An item made from a finding has no `doc` or `phase`: its plan is the finding's body, and its Done when is that the finding's replay passes on the branch and the gates pass |
| `depends_on` | createTask | links to work items | Built on, or waits for (D15) |
| `priority` | owner | empty, or `1 Urgent` … `5 Someday` | Empty means the project's |
| `size` | owner | empty, `small` or `full` | `small`: the light path (Workflow.md § Small items). createTask sets it for an item made from a finding or a filed bug |
| `six_calls` | owner | `true`, `false`, or empty | `true`: with the setting `six_calls` at 1, its stages start through the six calls (`Workflow.md` § The six calls) |
| `hot_files` | createTask | names from the Touches line, or `everything` | D7 |
| `append_only` | createTask | a subset of `hot_files` | The ones it only adds to |
| `walkthrough` | owner | empty, `website`, `app` or `none` | What the item's walkthrough is of (`Workflow.md` § Stages); empty means its repo note's. createTask sets it from `--walkthrough` or a filed note |
| `needs_migration` | createTask | `true`, `false` | |
| `signed_off` | owner | `true`, `false` | Merge after this (D6). The kernel ticks it on what `Workflow.md` § Sign-off by rule covers, and on a sign-off made on the review website for the item's latest commit and signed by a confirmed passkey, and nothing else |
| `signed_off_by` | kernel | `rule`, `site`, or empty | Who signed it off: `rule` is `Workflow.md` § Sign-off by rule, `site` is someone on the review website (`signed_off_as` says who), empty is the owner, in the note. Still `rule` with `signed_off` unticked: the owner took the rule's tick away, so the item waits for them |
| `signed_off_as` | kernel (from the review website's answer) | text, or empty | Who signed it off there, for which commit, and when: "robin, 1a2b3c4, 12/26/2026 3:05 PM". A restack that clears `signed_off` clears it, and so does the first tick after the owner unticks `signed_off`, with `signed_off_by` |
| `signed_off_with` | kernel (from the tick, on an item it makes for an app item's library commits) | a link to a work item, or empty | Its sign-off is that item's: the owner's tick on the app item covers the library commits its later stages made (`Workflow.md` § Pushing) |
| `kind` | createTask | empty (a phase's work) or `explore` | An `explore` item is made by the tick, not a person: it plays one persona against `master` (D18 §3) |
| `persona`, `start_data` | createTask (an `explore` item) | `1` to `8`; `blank` or `lived-in` | Which persona, and what database it starts from |
| `status` | kernel; owner may set `active`, `queued`, `rejected`, `dropped` | `queued`, `active`, `for-you`, `waiting-decision`, `waiting-options`, `waiting-choice`, `waiting-batch`, `option-ready`, `blocked`, `completed`, `rejected`, `dropped`, `chosen`, `not-chosen` | `Workflow.md` § Transitions. `waiting-batch`: a stage has sent a batch request and the item waits for its answer (D18, *Batches*); it holds no slot |
| `stage` | kernel | a stage in `Workflow.md` § Stages, or empty | |
| `stage_state` | kernel | `pending`, `running`, `done`, or empty | |
| `resume_stage` | kernel | a stage | Where a restack hands back to |
| `not_before` | kernel | a time | Not dispatched before, refused by `dispatchAgent` (the `ci` stage's next check; a walkthrough stopped just before midnight); cleared when the stage starts |
| `slot` | kernel | `a`, `b`, `c`, `d`, `e`, `f`, `g`, `h`, `i`, `j`, `k`, `l`, `m`, `n`, `o`, `p`, `q`, `r`, `s`, `t`, `u`, `v`, `w`, `x`, `y`, `z`, or empty | No further than the repo note's `slots`, and the letter after them for a merge |
| `holds` | kernel | a list of claims (below) | What the item holds now |
| `branch`, `base`, `base_commit` | kernel (from `dispatchAgent`; `submitRestack` moves `base_commit` to where the branch now sits on its base) | a `claude/...` branch; a branch; a full commit | D15 |
| `honuware_branch` | kernel (from `dispatchAgent`) | a `claude/hw/...` branch, or empty | Co-dev |
| `previous_branch` | kernel | a branch | Kept from a rejected base |
| `migration` | kernel (from `claim`) | four digits | D1 |
| `session`, `session_started`, `run` | kernel | an id; a time; the run folder | |
| `attempts`, `gate_runs`, `resumes`, `judge_sendbacks` | kernel | whole numbers | This stage's (`Workflow.md` § Budgets) |
| `review_rounds`, `restacks_today`, `restacks_on`, `ci_checks` | kernel | whole numbers; a date | This item's |
| `findings` | kernel (from `submitReview`) | a whole number | |
| `code_changed` | kernel (from `submitRestack`) | `true`, `false` | |
| `packet_base_commit` | kernel (from `submitWalkthrough`) | a commit | The base the packet was recorded on (D15's staleness flag) |
| `merge_conflicts` | kernel (from the merge stage's `wst report --merge-conflicts`) | a whole number | A merge batch's session reports each item's own (`wst report --item "<item>" --merge-conflicts <n>`) |
| `merge_batch` | kernel (from `dispatchAgent`) | a list of work item names, the lead first, or empty | The merge batch the item merges in (`Workflow.md` § Pushing), on every item of it while it merges; empty for an item merging alone. The first is the lead, whose session merges them all. The others are at the merge with no session of their own: nothing starts, resumes or rescues them, and they go back to the line (signed off, `for-you`) if the lead's merge stops before its push. Cleared when they're pushed |
| `merge_alone` | kernel (from `dropBatch`) | `true`, `false`, or empty | `true`: the item merges in no batch, because a batch it was in was dropped. Cleared once it has merged |
| `user_surface`, `changed_steps` | kernel (from break it's `surface.md`, and the walkthrough's `wst report --changed-steps`) | whole numbers | The pages, endpoints and emails the diff changes, and the steps the kit's pixel comparison marked changed or new (0 skips design) |
| `batches` | kernel | a list of batch ids | The batches this item waits on; empty when none. `Status.md`'s `open_batches` holds the same with what waits on each |
| `batch_resends` | kernel | a whole number | This stage's; limit in `Workflow.md` § Budgets |
| `breakit_fix_rounds`, `breakit_review_rounds`, `design_fix_rounds` | kernel | whole numbers | This item's (`Workflow.md` § Budgets) |
| `breakit_open` | kernel (from the findings) | a whole number | Break-it findings recorded for this item and not yet fixed, dropped or made work items |
| `design_defects`, `design_suggestions` | kernel (from `submitDesign`) | whole numbers | Defects still open in `## Design`; suggestions not yet ticked. The *For you* view shows the second |
| `design_answered` | kernel | a batch id, `skipped`, or empty | The design request this round was answered by (or skipped); the waiting design stage moves on only once it's set, and it's cleared when the item moves on |
| `skipped_checks` | kernel | a list of `design`, `screenshots`, `breakit`, `walkthrough` | Checks the item went on without, because the credit or its hours were spent, a batch didn't come back, or it has no web pages to look at; each has a line in its note |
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
| `## Decision needed` | any stage adds to it, with its default, whether it then closes or calls `escalateToHuman --decision`; none changes or removes a line that was there when it started | `templates\sections\decision-needed.md` |
| `## What I did and why` | walkthrough (tweaks adds) | `templates\sections\what-i-did-and-why.md` |
| `## Anything you'd like different?` | **owner** writes the lines, here or on the review website (the kernel copies those in, `A3: ` first when it's about a step); the tweaks stage ticks them and writes under each | `templates\sections\tweaks.md` |
| `## Walkthrough` | walkthrough, tweaks, breakit-fix, design-fix (each fix stage when it shows a visible change again) | `templates\sections\walkthrough.md` |
| `## Gates` | walkthrough, tweaks, merge, breakit-fix, design-fix | `templates\sections\gates.md` |
| `## Try it yourself` | walkthrough | `templates\sections\try-it-yourself.md` |
| `## Break it` | breakit (through `submitBreakit --file`, which the kernel copies in); breakit-fix and breakit-review write under each finding; the kernel adds each triage decision; **owner** may write lines that start with their name and a dash (`Robin-`) | `templates\sections\break-it.md` |
| `## Design` | design (through `submitDesign`, from the batch's answer); design-fix writes under each defect; **owner** ticks suggestions | `templates\sections\design.md` |
| `## Opportunities for improvement` | walkthrough, tweaks, breakit-fix, design-fix and merge each add their own lines; the kernel adds the sorting's answer under each entry at the merge | `templates\sections\opportunities-for-improvement.md` |
| `## Sign-off` | createTask (fixed text) | |
| `## Hand-over` | build, option, fix, breakit-fix, design-fix, restack, merge (each adds its own dated part; the merge's says when the repo's own checkout wasn't fast-forwarded, `prompts\merge.md` step 5) | `templates\sections\hand-over.md` |
| `## Review findings` | review (through `submitReview --findings-file`, which the kernel copies in); fix writes under each | `templates\sections\review-findings.md` |
| `## CI` | ci | one line per check: time, pipeline, state, and the failing job's first error |

The kernel adds a part of its own to `## Hand-over` when any stage calls `escalateToHuman` for something other than a decision: why it stopped, which `blocked_reason` loses when the next stage starts.

The review stage never reads `## Hand-over` (D13; its settings deny the work vault, and its prompt gets the phase text instead). Neither do `breakit`, `breakit-review` and `design` (D13's 4a and 4b): the first two can't read the vault, and the design request is made of the files the kernel puts in it.

## Finding note (`Findings\`)

One note per finding, made by `wst recordFinding` (D18 §3), named `{yyyy-MM-dd} {kind} {title}`. The fingerprint is unique among open findings. Format: `templates\sections\finding-note.md`.

| Property | Owner | Values |
|---|---|---|
| `fileClass` | recordFinding | `Finding` |
| `fingerprint` | recordFinding | `{kind}\|{page}\|{element}`, lower case (`Workflow.md` § Findings) |
| `kind` | recordFinding | `security`, `bug`, `friction`, `dead end`, `design`, `feature request` |
| `source` | recordFinding | `breakit`, `explore`, `design`, `platform` |
| `persona` | recordFinding | `1` to `8`, or empty (the design stage) |
| `page` | recordFinding | the route as the person sees it |
| `replay_script` | recordFinding | a path under `media\`, or empty when the finding has none |
| `reproduced` | kernel (from `wst replay`) | `reproduced`, `not reproduced`, or empty before the replay; empty is allowed only for friction, a dead end, a design finding and a feature request |
| `related_item` | recordFinding | a link to the item note being broken (break it), or empty (explore, platform) |
| `found_commit` | recordFinding | the commit of the code it was found on, or empty (platform) |
| `decision` | kernel (from `recordDecision`) | `dropped: did not reproduce`, `duplicate of {finding}`, `fixed in the item`, `new work item`, `waiting for the night cap`, or empty before triage |
| `work_item` | kernel (from `createTask`) | a link to the work item it became, or empty |
| `status` | kernel | `open`, `dropped`, `fixed`, `queued`, `waiting-night-cap`, `done` |
| `replays` | kernel | a whole number (limit in `Workflow.md` § Budgets) |
| `found_date`, `triaged_date` | kernel | dates |
| `request_status` | kernel (from `fetchPlatformRequests`) | `filed`, `shipped`, or empty: what the platform site was last told of a studio's request |

The owner may set `status: dropped` (they disagree; the same fingerprint isn't made again while it is dropped) and write lines that start with their name and a dash (`Robin-`) in the body. `done` is set when its work item completes or its fix is merged.

## Filed issue note (`Filed\`, then `Started\`)

One note per thing the owner wants done that isn't a phase of a plan. They make it with QuickAdd, from the vault's `Templates\Bug.md` or `Templates\Feature.md`, or files it from a work item's *Noticed, not changed* list: then the tick makes it from `templates\Filed issue.md` once the item is signed off and its **File work item** box is ticked, and waits in `Filed\` until they tick `ready` *(the owner, 12/24)*. Once its work item is made, the note moves to `Started\`, so `Filed\` holds only what waits for `ready`; once the work is done, it goes beside its item in `Completed\`. The note is the plan doc of the work item it becomes: its **Phase 1** holds what was noticed, the owner's notes and the **Done when**.

| Property | Owner | Values |
|---|---|---|
| `fileClass` | kernel | `Filed issue` |
| `kind` | owner | `Bug`, `Feature` or empty; a feature's work item is named `Build {note}`, any other's `Fix {note}` |
| `ready` | owner | `true` makes the work item at the next tick |
| `priority` | owner | as a work item's; empty means the project's |
| `repo` | kernel, then the owner | a link to a note in `Repos\` |
| `filed_from`, `filed_on` | kernel | a link to the item it was noticed in, or empty when the owner made the note; a date |
| `work_item` | kernel | a link to the work item it became, or empty |
| `problem` | kernel | why it couldn't be queued, or empty; tried again each minute while `ready` is ticked |

## Gaps note (`Gaps.md`, the work vault's top)

The one note of missing features persona 8 (and any persona) met (`Personas.md`). Its entries are subsections, not notes; it has no per-entry properties, only the note's own: `fileClass: Gaps`, `last_added`. Written by the break-it and explore sessions' closers (the kernel copies each gap in); the owner plans from it. **A gap never becomes a work item by itself.** Format: `templates\sections\gap-note.md`.

## Night report note (`Night reports\{yyyy-MM-dd}.md`)

One note per night, a line from each night check that ran (D18 §4, 6b.5), written by the check's own wrapper and by the kernel when it queues one that didn't run. Properties: `fileClass: Night report`, `date`, `checks` (the number of lines), `failed` (the number of failing ones). A failing line links the finding it made. Format: `templates\sections\night-report.md`.

## Proposed rules (`Proposed rules.md`, the work vault's top)

Written by the sorting request's answer (`prompts\opportunities.md`); ticked or crossed out by the **owner**; moved by the next session that edits `workflow\`. Format and rules: `Proposed rules.md` in this folder.

## Claims (`holds`)

A claim is a name an item holds. `claim` refuses a name another unfinished item holds. `dispatchAgent` takes the first three; a stage takes `migration` itself; `submitMerge` takes `merge`.

| Claim | Taken by | Refused when | Released |
|---|---|---|---|
| `slot:{slot}` | `dispatchAgent` | another item holds it | at any closer that leaves the item holding no slot (`Workflow.md` § Transitions), or `release` |
| `hot:{repo}:{file}` | `dispatchAgent`, one per `hot_files` entry | another item holds it, unless this is a merge (signed-off work goes first, 12/23: it takes only the free ones), both have the file in `append_only`, or one is built on the other (in its `depends_on`, directly or through others) | with the slot |
| `hot:{repo}:everything` | `dispatchAgent`, for `hot_files: everything` | any other item holds any `hot:{repo}:…` | with the slot |
| `migration:{repo}:{nnnn}` | the build stage, `wst claim migration:{repo}:{nnnn}` | another item holds that number, or it's not above the highest number on `{main}` | made permanent at the merge; freed if the item is dropped |
| `merge:{repo}` | `submitMerge` (by every item of a merge batch) | another item holds it and its push is red or blocked (one whose CI is still running doesn't hold the next merge, 12/18) | at `submitCi --state green`; held while red |

## Project note (`Projects\`)

| Property | Owner | Values |
|---|---|---|
| `fileClass` | owner | `Project` |
| `short_name` | owner | `ky`, `cf`, `hw`, `hwui`, `video`, `tools` (lower case, unique) |
| `description` | owner | text |
| `priority` | owner | `1 Urgent` … `5 Someday` |
| `rank` | owner | a whole number, unique |
| `state` | owner | `active`, `paused` (paused: nothing new starts) |
| `vault_folder`, `vault_name`, `vault_remote`, `plan_folder` | owner | |
| `uses` | owner | links to project notes |
| `never_unattended` | owner | lines; each must have a row in `guard.md` |
| `model`, `effort` | owner | optional overrides for code stages |

## Repo note (`Repos\`)

| Property | Owner | Values |
|---|---|---|
| `fileClass` | owner | `Repo` |
| `project` | owner | a link |
| `short_name`, `folder`, `remote`, `host`, `main_branch` | owner | `host` is `GitHub` or `GitLab`. A repo that moves: `wst moveRepo` (`Workflow.md` § Moving a repo to another address) |
| `git_access` | owner | `commit` (claude branches, merge and push after sign-off, OQ-27) |
| `ci` | owner | where CI runs |
| `gates` | owner | the group in the note's `## Gates` |
| `slots`, `server_port`, `ng_serve_port`, `walkthrough_port`, `database`, `database_prefix`, `linux_volumes`, `ui_folder` | owner | `database_prefix` must start `stream_` |
| `walkthrough` | owner | `website`, `app`, `none` or empty: what its items' walkthroughs are of, unless an item says otherwise (`Workflow.md` § Stages) |
| `mailpit_port`, `mailpit_web_port` | owner | the base of the slots' Mailpit ports (`Workflow.md` § Slots and ports), 6b.3 |
| `lived_in_data` | owner | a command that fills a blank `{database}` with a real customer's worth of rows (D18 §3); empty when the repo has none |
| `live_site_pages` | owner | the public addresses the live-site check may GET (D19.4.1); empty when it has none. The guard's exception E1 allows exactly these |
| `production` | owner | `true` or `false`: whether the repo runs for real somewhere. While one does and `never_touch.addresses` in `owner.config` is empty, the guard refuses every command, and `wst checkSetup` isn't satisfied until each note says which |
| `migrations` | owner | the file listing migrations |
| `server_program`, `database_helper`, `scheduler_program` | owner | paths inside the repo |
| `claude_md` | owner | |

Sections: `## Gates` (placeholders, gates, groups: read by `queue`) and `## Git` (what Claude may do, what a push starts).

## Slot note (`Slots\{repo_short} {slot}.md`)

Made by `skills\new-slot`. Properties: `repo`, `slot`, `folder`, `server_port`, `ng_serve_port`, `walkthrough_port`, `database`, `linux_volumes` (each computed by `Workflow.md` § Slots and ports and written once), and `made_on`. Who holds the slot isn't here: it's the `slot:{slot}` claim in an item's `holds`.

## `Status.md` (the work vault's top)

| Property | Owner | What |
|---|---|---|
| `paused` | owner | `true` stops anything new starting |
| `usage_limit_until` | kernel (the `StopFailure` hook) | a time, or empty |
| `last_tick`, `last_boot` | kernel | times |
| `fingerprint` | kernel | what the tick compares to decide whether there's anything to do |
| `dispatcher_running` | kernel | the dispatcher session's run folder, or empty |
| `held` | kernel | notifications held in quiet hours: time, kind, item, text |
| `last_summary`, `last_cleanup` | kernel | dates |
| `repo_problems` | kernel (each tick, from `wst check repos`) | lines, one per problem; empty when none |
| `credit_state` | kernel | `ok`, `stepped-down`, `spent`, or `none` while no Console organization is linked (`Workflow.md` § The credit) |
| `credit_step` | kernel | `0` to `3`: the per-item checks' current step; named in the 9 AM summary whenever it changes |
| `credit_month`, `credit_renews` | kernel | the month being counted (`yyyy-MM`), and the renewal date |
| `credit_spent`, `credit_spent_items`, `credit_spent_explore`, `credit_spent_daily`, `credit_spent_kept` | kernel | USD spent this month, in total and by share |
| `credit_allowance_items`, `credit_allowance_explore`, `credit_allowance_daily` | kernel | today's allowance for each share (`Workflow.md` § The credit, P2) |
| `explore_spent_today`, `explore_persona`, `explore_start_data` | kernel | USD explore has spent today; the persona last played; blank or lived-in, flipped for a persona who starts from *both* |
| `open_batches` | kernel | lines: batch id, request kind, item or finding, sent time, resends, and what waits on it |
| `findings_night`, `findings_items_tonight` | kernel | the night's date, and how many work items findings have made on it (limit 10) |

## Outside the vault

| What | Where | Written by |
|---|---|---|
| The lock | `%LOCALAPPDATA%\workstation_tools\wst.lock` | every `wst` command, while it reads, checks and writes |
| Build queue tickets | `%LOCALAPPDATA%\workstation_tools\queue\` | `queue`; they exist only while a job waits or runs |
| Gate results | `…\queue\results.log`: item, branch, commit, gate, count, passed | `queue` |
| Run records | `%LOCALAPPDATA%\workstation_tools\runs\` | `sessions`, the hooks, `wst` (`Workflow.md` § Run records) |
| `notify.json` | the state folder | owner (the ntfy topic) |
| The review website's address and this PC's token for it | `%USERPROFILE%\.wst\review_site.json` | owner (`wst saveReviewSite`). No file, no review website. No session may read it (G24) |
| Who may sign in there, and their role | `%USERPROFILE%\.wst\review_people.json` | owner (`wst reviewPeople`). The site is sent a copy and can't change it |
| The passkeys that sign a sign-off there: whose each is, its public key and its name | `%USERPROFILE%\.wst\review_passkeys.json` | owner (`wst reviewPasskeys`). The site is sent a copy and can't change it. No file, no sign-off from the site |
| The claims of the six calls | `claims\` in the state folder: `open\` and `closed\` (a file for each number), `last.json` (the last number given), `workers.json`, and `asked\` (chosen, and not yet taken by a worker) | `wst dispatchAgent`, the tick, and each `wst` command of a session that has one |
| The claims this PC's worker holds, by its own account | `worker\this-pc.json` in the state folder | the same |
| Every answer collected from it | `review-answers.jsonl` in the state folder: who, when, the commit, what they said, a sign-off's signature, and what became of it | `wst reviewSite` |
| What `wst reviewSite` remembers | `review-site.json` in the state folder: each media file's hash, since when the site hasn't answered, and the items it hasn't taken | `wst reviewSite` |
| A sign-off from it that's being written, with its message to the owner | `review-signing.json` in the state folder: there only meanwhile, or when that was cut off; the next run then sends the message | `wst reviewSite` |
| Workflow test results | `workflow\evals\baseline.md` | `eval` |
| The credit key | `%USERPROFILE%\.wst\credit_key` | owner (10.3). Read only by `sessions` when it starts a `credit` session; no session may read the file (`guard.md` G24, and every settings file's deny) |
| The long-lived sign-in | `%USERPROFILE%\.wst\claude_token` (from `claude setup-token`) | owner (10.3). Read only by `sessions`, which gives it to a `plan` session's claude as `CLAUDE_CODE_OAUTH_TOKEN`; no file means the saved sign-in. No session may read the file or the variable (G24) |
| Screenshot baselines and the seen-before record | `{vault}\media\Baselines\{repo}\{walkthrough}\{step}\{size}-{engine}.png`, and `Baselines\seen.md` | the kit and `batch` (D18 §1c) |
