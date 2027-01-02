# Workflow

The definitions the kernel enforces and every prompt follows (plan D11 to D17). Change a value here, not in code. A change to this file runs the workflow scenarios that use it (`evals\`).

The kernel reads the tables in this file by their headings, so keep the headings and the column order. A table it can't read stops the kernel, with the line it couldn't read.

## Stages

Each stage of a work item is a new `claude -p` session (D13), started by `wst dispatchAgent` in the item's slot, with these settings. Models are pinned by full ID; to try a new one, `wst eval --model <id>` first (`evals\README.md`). When Claude Code's own version changes, the tick starts no new stage until the safety scenarios have passed on it (`wst eval --safety`, started by the tick; `evals\README.md` § When they run).

| Stage | Model | Effort | Settings | Prompt | Closer | Max turns | Max spend (USD) | Needs a slot | Pays with |
|---|---|---|---|---|---|---|---|---|---|
| build | claude-opus-5-6 | medium | build | build | requestReview | 300 | 30 | yes | plan |
| option | claude-sonnet-5-6 | high | build | option | submitOption | 150 | 5 | yes | plan |
| review | claude-opus-5-6 | high | review | review | submitReview | 80 | 5 | yes | plan |
| fix | claude-opus-5-6 | medium | build | fix | submitFixes | 150 | 5 | yes | plan |
| walkthrough | claude-sonnet-5-6 | medium | walkthrough | walkthrough | submitWalkthrough | 150 | 5 | yes | plan |
| breakit | claude-sonnet-5-6 | medium | hostile | breakit | submitBreakit | 150 | 5 | yes | plan |
| breakit-fix | claude-opus-5-6 | medium | walkthrough | breakit-fix | submitBreakitFixes | 150 | 5 | yes | plan |
| breakit-review | claude-opus-5-6 | high | review | breakit-review | submitBreakitReview | 60 | 3 | yes | plan |
| design | claude-opus-5-6 | medium | (none: a batch request) | design | submitDesign | 1 | 1 | no | credit |
| design-fix | claude-opus-5-6 | low | walkthrough | design-fix | submitDesignFixes | 150 | 5 | yes | plan |
| tweaks | claude-sonnet-5-6 | medium | walkthrough | tweaks | submitTweaks | 100 | 5 | yes | plan |
| restack | claude-sonnet-5-6 | high | build | restack | submitRestack | 150 | 5 | yes | plan |
| merge | claude-sonnet-5-6 | medium | merge | merge | submitMerge | 120 | 10 | yes | plan |
| ci | claude-haiku-5-5 | low | observer | ci | submitCi | 30 | 1 | no | plan |
| compare | claude-opus-5-6 | high | observer | compare | submitComparison | 60 | 5 | no | plan |
| choose | claude-sonnet-5-6 | low | merge | choose | submitChoice | 30 | 1 | no | plan |
| explore | claude-sonnet-5-6 | high | hostile | explore | submitExplore | 80 | 3 | yes | plan |
| triage | claude-sonnet-5-6 | high | (none: a batch request) | triage | submitTriage | 1 | 0.25 | no | credit |

Sessions that aren't stages of an item:

| Session | Model | Effort | Settings | Prompt | Closer | Max turns | Max spend (USD) | Pays with |
|---|---|---|---|---|---|---|---|---|
| dispatcher | claude-sonnet-5-6 | medium | observer | dispatcher | endDispatch | 30 | 1 | plan |
| checkup | claude-opus-5-6 | medium | checkup | checkup | submitCheckup | 150 | 10 | plan |
| planner | claude-opus-5-6 | high | observer | plan-to-tasks | endPlanning | 60 | 5 | plan |
| judge | claude-haiku-5-5 | low | observer | judge | (its answer) | 20 | 0.5 | plan |
| judge, hard | claude-sonnet-5-6 | medium | observer | judge | (its answer) | 20 | 1 | plan |
| summary | claude-haiku-5-5 | low | observer | summary | sendSummary | 10 | 0.25 | credit |

- **Pays with** (D18, *Paying for it*; OQ-31): `plan` sessions run with `ANTHROPIC_API_KEY` removed and use the owner's plan; `credit` sessions and batch requests use the key and are counted against the month's credit (**The credit**, below). No session's environment holds the key: every session runs with `ANTHROPIC_API_KEY` removed, and a `credit` session's claude gets the key from `wst creditKey` through Claude Code's `apiKeyHelper` setting (the run's `credit-settings.json`), so nothing the session starts inherits it. Building, reviewing, fixing, the walkthrough and **break it** (it needs tools, every turn depends on the last, so it can't be batched) pay with the plan; the checking that is one question, or a paced run of its own, pays with the credit.
- **Until 1/3/2027: the plan's doubled usage** (the owner, 12/21/2026). While Anthropic doubles the plan's usage, `build`, `fix`, `breakit-fix` and `design-fix` run on `claude-opus-5-6` (they were `claude-sonnet-5-6`), the judges and `explore` pay with the plan (they were `credit`), and explore runs up to three a night at 80 turns and 3 USD (**Explore**). On 1/3/2027 put each back as it was: the four models to `claude-sonnet-5-6`, `judge`, `judge, hard` and `explore` to `credit`, explore to 1 run, 40 turns and 1.50 USD. The batch stages (design, triage, the screenshot reviews) stay on the credit throughout: a batch can't use the plan.
- **Lower effort since 12/23/2026** (the owner): on the 5.6 models `build`, `fix`, `breakit-fix` and `breakit` run at medium and `design-fix` at low (all were high), to get more items out of the plan's usage. The reviews stay at high: they catch what a cheaper build misses. If reviews start finding more, or items take more rounds, put these back to high.
- **One item on another model**: `model` in a work item's note is used for its `build`, `option`, `fix`, `tweaks` and `restack`, ahead of its project's. For trying a cheaper model on a few small items (12/23: `claude-sonnet-5-6` on small bug fixes, against like ones on Opus).
- **What an item's walkthrough is of** (the owner, 12/23/2026: none of the video items had one): the item's `walkthrough`, or when that's empty its repo note's: `website` (the usual: break it, the walkthrough, design), `app` (a desktop program, creator_studio's creator app: a recorded walkthrough of the app on its demo data, with `prompts\walkthrough-app.md`; break it and design look at web pages, so they're skipped) or `none` (a library: straight to the owner). With neither, a repo with an `ng_serve_port` is a `website` and any other is `none`.
- **The order of an item's stages** (D13): build, review, fix, then **break it**, then the walkthrough, then **design**, then `For you`. The walkthrough is recorded after break it's fixes, so it's recorded once and shows the finished work (until 12/15/2026 it came before break it, and every fix recorded it again). Break it closes at once on an item that changes nothing a user can reach (a refactor). Design happens only when a script marked a step changed (`changed_steps` above 0) and the credit is there; its fix (`design-fix`) happens once. Neither break it nor design reads `## Hand-over` (D13).
- **A batch stage** (`design`, `triage`, and the screenshot reviews of **Batch requests** below) isn't a `claude -p` session: the kernel sends one request through the Message Batches API with the stage's prompt, the tick collects the answer, and the kernel's closer writes it where it goes. Its **Max turns** is 1 and its **Max spend** caps one request.
- **Overrides.** A project note's `model` and `effort` replace these for its code stages (build, option, fix, tweaks, restack), as today (D16). A merge with conflicts (`merge_conflicts` above 0, set by the merge stage's first `wst` call) runs at effort `high` (D12).
- **A later check is narrower** (the owner, 12/23/2026). A judge searches the whole diff for a criterion in its first two checks of a stage. From the third, it holds the stage to what the earlier checks named and to all that changed since the last one. Another small gap it notices is passed, and the review gets it in its run folder (`seen-gaps.md`). Video W11 was sent back six times, each time for other small gaps. After a rebase, or when the last check's commit isn't known, the whole diff is searched.
- **Which judge.** Each criterion marked *(judge)* says `hard` if it needs the stronger one; otherwise the plain judge answers.
- **Settings files** are `settings\<name>.json`. With the rules for any owner (`"rules": "general"` in `owner.config`), `rules\settings\<name>.json` is a template instead: the kernel fills in the owner's folders, those of their hosts and the files in `never_touch`, and writes the result to the run's `settings.json` at every start. `review` can't read the work vault (D13: the review never sees the hand-over). `hostile` is for the two sessions that play a hostile persona (`breakit`, `explore`): the same vault and code denials as `review`, no web tools, and no reading the credit key. The `breakit-review` session uses `review` (it reads the fix's commits and the finding file the kernel writes, nothing else), and `breakit-fix` and `design-fix` use `walkthrough` (they change code, and run the walkthrough's steps again).
- **A hostile session writes files, not notes.** Like the review, `breakit` and `explore` can't read or write the work vault: they write `{run}\breakit.md` (or `explore.md`) and each replay script under `{run}\replays\`, and the closer copies them into the note and `media\{item}\breakit\`.

## Batch requests

One question in, one answer out, no tools, and nothing waits on it this minute (D18, *Batches*): sent through the Message Batches API at half price, by `wst sendBatch`. All of them pay with the credit. Each request's text is the prompt file in two parts: the **fixed instructions** first (nothing filled in, so the start of every request is identical and is cached at a tenth of the price), then `## This request` with the placeholders filled in (`wst check cache-order --prompt <file>` checks that no placeholder comes before it, except the **stable** ones: `{design_rules}`, `{house_rules}` and `{proposed_decided}` change only when the owner edits a file, so they may sit before it). The rules sit inside the fixed instructions; a prompt's `## Done when` is for the kernel and is **not** sent.

| Request | Model | Effort | Prompt | Sent by | The answer goes to | Max output tokens |
|---|---|---|---|---|---|---|
| screenshot review | claude-haiku-5-5 | low | screenshot-haiku | `submitWalkthrough`, `submitTweaks`, `submitBreakitFixes`, `submitDesignFixes`: every capture of a step the run covers, unless seen before (`Baselines\seen.md`) | the step's result line in `## Walkthrough`, and `Baselines\seen.md` | 1000 |
| screenshot review, closer look | claude-sonnet-5-6 | medium | screenshot-sonnet | the same closers: the phone captures of a changed step, and any capture a script or Haiku flagged | the same | 2000 |
| recording frames | claude-haiku-5-5 | low | frames | the same closers: the frames after each click of a step | the step's result line | 600 |
| the words | claude-haiku-5-5 | low | words | the same closers: the visible text of each page the item changed, and its emails | the `## Walkthrough` section's text line | 800 |
| design | claude-opus-5-6 | medium | design | the kernel, when `breakit` is done (or skipped) and every screenshot batch is in | `## Design` (through `submitDesign`) | 4000 |
| triage | claude-sonnet-5-6 | high | triage | `submitBreakit`, `submitExplore`: one request per finding | the finding's decision and, for a work item, `createTask` (through `submitTriage`) | 4000 |
| sorting your tweaks | claude-sonnet-5-6 | medium | opportunities | `submitMerge`: the item's *Opportunities for improvement* | `Proposed rules.md` | 3000 |
| platform text | claude-haiku-5-5 | low | platform-text | the 6d.4 run, after the walkthrough has run as both studios | a finding for each flagged text | 1500 |

- **An item waiting on a batch** is `waiting-batch` (**Transitions**): the batch's id goes in the item's `batches` and in `Status.md`'s `open_batches`, and the item's `waiting` says what for. The tick checks every open batch every ten minutes, writes each answer where the table says, and moves a stage on only when **every** batch it waits on is in. A batch not back in 24 hours is sent once more (`batch_resends`, limit 1); if that fails too, the stage goes on without it and the note says so. A request that can't be made, or that the API refuses, stays due: it's tried again every ten minutes, holds up no other request, and the item's `waiting` says why.
- **Which model sees a capture** (D18 §1b) comes from the step-down (**The credit**): Haiku looks at every capture that isn't seen before; Sonnet only at what the table says, and not at all from step 1 on except what Haiku or a script flagged.
- **Never seen again.** A capture whose hash `Baselines\seen.md` has with no open finding isn't sent; its earlier findings are copied to the step's line instead (D18 §1c).
- **Duplicates.** A finding's fingerprint is checked first by `wst recordFinding`; whether a finding is the same as an open one on the same page, beyond the fingerprint, is the triage request's first question, so there is no request of its own for it.

## Closers

A stage ends by calling its closer. The closers are one command underneath (`wst close`): each runs the stage's **Done when**, refuses with the unmet criteria if any fail, and otherwise records what the stage reported, moves the item on by the next table, and releases what the stage held.

| Closer | Stage | Takes | Also |
|---|---|---|---|
| requestReview | build | | |
| requestOptions | build | `--question`, `--option A=…` two or three times, `--default "A: why"` | Ends the build stage on the options path instead of `requestReview`: one `createTask` per option, the item waits for them (D10) |
| submitOption | option | | |
| submitReview | review | `--findings-file {run}\findings.md` | Counts a review round. The review can't read or write the work vault (D13), so the kernel copies the file into the note's `## Review findings` and sets `findings` to the number of findings in it |
| submitFixes | fix | `--beyond-findings` if the fixes changed more than the findings asked for | |
| submitWalkthrough | walkthrough | | Records `packet_base_commit`. Needs `wst report --changed-steps <n>` first (the kit's pixel comparison). Sends the screenshot batches |
| submitBreakit | breakit | `--file {run}\breakit.md` | The kernel copies the file into `## Break it`, sets `user_surface` to the number of lines in `{run}\surface.md`, keeps each replay script, and sends one triage request per finding recorded with `wst recordFinding` (**Findings**) |
| submitBreakitFixes | breakit-fix | | Counts the fix round |
| submitBreakitReview | breakit-review | `--findings-file {run}\findings.md` | Counts a break-it review round, as `submitReview` does; the findings are copied under `## Break it` |
| submitDesign | design | (the kernel's, from the batch's answer) | Writes `## Design`: each defect and each suggestion as a checkbox; sets `design_defects` and `design_suggestions` |
| submitDesignFixes | design-fix | | Counts the design fix round. Sends the changed steps' screenshots and the design request once more |
| submitExplore | explore | `--file {run}\explore.md` | The kernel records the findings, keeps the replay scripts, and sends one triage request each; the item completes |
| submitTriage | triage | (the kernel's, from the batch's answer) | Runs the answer's `wst recordDecision` and `wst createTask`, after checking them against `prompts\triage.md`'s rules |
| submitTweaks | tweaks | | |
| submitRestack | restack | `--code-changed true` or `false` | Counts a restack for the day |
| submitMerge | merge | | Checks sign-off, the merge and its gates, then **pushes** the merge commit (below) |
| submitCi | ci | `--state green`, `running` or `red` | |
| submitComparison | compare | `--note <path>` | |
| submitChoice | choose | `--chosen <letter>` | Files the options as chosen or not |
| endDispatch | dispatcher | | |
| endPlanning | planner | | |
| submitCheckup | checkup | `--file {run}\checkup.md` | The kernel puts the report at the top of the vault's `Checkups.md` and sends the owner one message |
| sendSummary | summary | `--tonight` | Sends it, once |

**Any stage** may instead call `wst escalateToHuman --reason "…"` (a decision only the owner can make, or something it can't get past). The item stops there, holds no slot, and the owner is told once. Being nearly out of money or turns is no reason to: the kernel refuses that once a session (12/27), which then goes on until it's stopped, as one attempt (**Budgets**).

**A merge batch's session** may also call `wst dropBatch --reason "…" [--only "<item>"]`, when its items won't merge or pass the gates together (**Pushing**, *Merge batches*). It isn't a closer: the batch goes back to the line, each item to merge alone, and nothing counts against them.

## Transitions

The kernel allows only these. Anything else is refused, with this table's line for the stage named.

| From (status / stage) | Event | To (status / stage) | Tells the owner |
|---|---|---|---|
| queued / (none) | `dispatchAgent` | active / build | |
| queued / (none), an option | `dispatchAgent` | active / option | |
| active / build | requestReview | active / review | |
| active / build | requestOptions | waiting-options / build | |
| active / option | submitOption | active / walkthrough | |
| active / review | submitReview, findings above 0 | active / fix | |
| active / review | submitReview, no findings | active / breakit | |
| active / fix | submitFixes | active / breakit | |
| active / review or fix | the review found nothing, or submitFixes, on an item with nothing to walk through (its `walkthrough`, or its repo's, is `none`, or the repo has no `ng_serve_port` in its note) | for-you / (the stage that was last), with the checks it skips listed | "{item} is ready for you." |
| active / review or fix | the review found nothing, or submitFixes, on an item whose `walkthrough` (or its repo's) is `app` | active / walkthrough, with break it and design listed as skipped | |
| active / fix | submitFixes `--beyond-findings` | active / review | |
| active / walkthrough | submitWalkthrough, an option | option-ready / walkthrough | |
| active / walkthrough | submitWalkthrough | the next check (below) | |
| active / breakit | submitBreakit, findings recorded | waiting-batch / breakit (one triage request per finding) | |
| active / breakit | submitBreakit, nothing found | active / walkthrough | |
| waiting-batch / breakit | every triage answer is in, and one decided "in the item" | active / breakit-fix | |
| waiting-batch / breakit | every triage answer is in, none "in the item" | active / walkthrough | |
| active / breakit-fix | submitBreakitFixes | active / breakit-review | |
| active / breakit-review | submitBreakitReview, findings above 0, `breakit_review_rounds` within its budget | active / breakit-fix (the same round) | |
| active / breakit-review | submitBreakitReview, no findings, or its budget is spent | active / walkthrough | |
| active / review, fix or breakit-review; waiting-batch / breakit | the item's hours are spent (**Budgets**) | active / walkthrough, with the checks it skips listed | |
| **the next check** | `changed_steps` above 0, and the credit isn't spent | waiting-batch / design when a screenshot batch is still open, otherwise the design request is sent and it is waiting-batch / design | |
| **the next check** | `changed_steps` 0, or the credit is spent | for-you / (the stage that was last) | "{item} is ready for you." (when the credit was spent: "{item} is ready for you; its design check was skipped because the month's credit is spent." and `skipped_checks` says which) |
| waiting-batch / design | the design answer is in, defects above 0, `design_fix_rounds` 0 | active / design-fix | |
| active / design-fix | submitDesignFixes | waiting-batch / design (the recheck) | |
| waiting-batch / design | the answer is in, and there are no defects, or a fix round has been made | for-you / design | "{item} is ready for you." (a defect still open is listed in `## Design`) |
| waiting-batch / any | a batch not back after its resend | the stage it was waiting to start, without that answer | |
| queued / (none), an explore item | `dispatchAgent` | active / explore | |
| active / explore | submitExplore | completed / explore | |
| any / any | a finding of kind `security` is recorded | unchanged | "Security finding on {page}: {title}. It's in Findings." (at once, outside quiet hours) |
| for-you / any | the owner adds unticked tweaks | for-you, then active / tweaks when dispatched | |
| active / tweaks | submitTweaks | for-you / tweaks; the next check (above) when its design review was skipped | "{item}: your tweaks are made; ready for you again." |
| for-you / any | the owner ticks `signed_off` | for-you, then active / merge when dispatched | |
| active / merge | submitMerge (pushed) | active / ci | |
| for-you / any, signed off | another item's merge is dispatched and takes it into its batch (**Pushing**, *Merge batches*) | active / merge, merged by that item's session | |
| active / merge, in a batch | its lead's merge stops before the push | for-you / merge, signed off | |
| active / merge, in a batch | `dropBatch` | active / merge (`stage_state: pending`), with `merge_alone` | |
| active / ci | submitCi `--state running` | active / ci, again in 10 minutes | |
| active / ci | submitCi `--state green` | completed / ci | "{item} merged and pushed: {short_commit}." |
| active / ci | submitCi `--state red` | blocked / ci | "{item}: CI failed on {short_commit} after the push. Merges in {repo} wait for you." |
| any active / any | a moved base, seen by the dispatcher | active / restack | |
| active / restack | submitRestack `--code-changed true` | active / review (sign-off cleared); one whose build isn't finished goes back to `build` | "{item}: its restack changed its code, so it goes back through review; your sign-off is cleared." (only if it was signed off) |
| active / restack | submitRestack `--code-changed false` | the stage it was going to next (`resume_stage`); one that came from `for-you` goes back there, its sign-off kept | |
| waiting-options / build | every option is option-ready | waiting-options / compare when dispatched | |
| waiting-options / compare | submitComparison | waiting-choice / compare | "{item}: choose between {n} options." |
| waiting-choice / compare | the owner ticks an option | waiting-choice / choose when dispatched | |
| waiting-choice / choose | submitChoice | active / build (`stage_state: pending`) | "{item}: you chose option {letter}; it carries on." |
| any / any | escalateToHuman, a decision | waiting-decision / same | "{item} needs a decision only you can make (its note's Decision needed)." |
| any / any | escalateToHuman, anything else; a budget runs out | blocked / same | "{item} is blocked: {reason}." |
| build / running | escalateToHuman `--already-done <commit>`: the main branch, or another repo's when the work was that repo's to do, has the work already (the commit is on it, and the item's branch has none of its own) | completed / done | |
| any / any | escalateToHuman `--retry-after <HH:mm>` | unchanged, pending again from that time | |
| any / any | the guard refuses a command | unchanged | "{item}: the stream guard refused {n} command(s) ({reason})." (once per item and reason) |
| waiting-decision or blocked / any | the owner sets `status` back to `active` (or `queued`) | that | |
| any unfinished / any | the owner sets `status: rejected` or `dropped` | rejected or dropped / same | |
| any unfinished / any | an item it's built on was rejected | queued / (none), branch kept | "{item} went back to Queued: {base} was rejected. Its branch is kept as {kept}." |

- **`stage_state`** is `pending` (dispatched next), `running` (a session is on it) or `done` (its closer ran). A stage's closer sets `done`; `dispatchAgent` sets `running`.
- **An item that's for-you, waiting-decision, waiting-options, waiting-choice, waiting-batch, option-ready or blocked holds no slot** (D14). Its closer released it; the next stage takes a slot again when it's dispatched. (The slot's server and `ng serve` from the walkthrough are stopped, so a later stage starts them again.)
- **`stage_state` while a batch is out:** the stage that sent it is `done`; the item's `waiting` says `waits for batch <batch id> (<what it asks>)`, and the tick sets the next stage `pending` when the answers are in.
- **The explore item** is a work item of kind `explore` (`state.md`), made by the tick at priority `5 Someday`, not by a person; it ends `completed` when its closer has run.
- **An item you put back** (`blocked` or `waiting-decision` to `active`) starts its stage with that stage's budgets at 0 (attempts, gate runs, resumes, the judge's send-backs): what blocked it would otherwise block it again at the first refusal. The next tick also clears its `blocked_reason` and `waiting`, so the dispatcher doesn't take it for blocked still.
- **A break-it or design budget running out doesn't block the item** (**Budgets**): the finding or defect stays open, listed in its section, and the item goes to the owner with it.
- **Signed off with open tweaks:** the tweaks go first, then the merge.
- **Merges go in order** (D15): `dispatchAgent` refuses a merge while anything the item depends on hasn't completed, unless it merges earlier in the same merge batch (**Pushing**, *Merge batches*). A merge waiting to start again (`active / merge`, pending) waits for a merge that's running in its repo, as a signed-off item does. One whose `not_before` hasn't passed holds up no other merge.
- **A repo whose note has a problem** (`wst check repos`, `skills\check-repo-notes`) gets nothing started: `dispatchAgent` refuses with the problem, and the `Queue` view's Machine table lists it (`Status.md`'s `repo_problems`).
- **Releasing a slot.** Whenever an item stops holding its slot (any closer in the table that leaves it waiting for the owner or for options, `escalateToHuman`, `release`), its worktree must be detached: the stage detaches it as its last step, and the kernel runs `git -C {folder} checkout --detach` if it didn't (only if nothing is uncommitted there; otherwise the item is blocked with "uncommitted changes left in slot {slot}").
- **Requeue after a rejected base** (`wst requeue <item> --kept <name> --reason "…"`): the dispatcher first renames the branch to `{branch}-on-rejected-base-{yyyymmdd}`; the kernel records that name in `previous_branch`, clears `branch`, `base`, `base_commit`, `stage`, `stage_state`, `holds` and the stage budgets, and sets `status: queued`. A running stage is never interrupted: the requeue waits for its closer.
- **An item in `for-you` whose base has merged** counts as built on the main branch when its `base_commit` is in it: the tick sets `base`, and the merge takes in what's new. Only one whose base was rewritten before it merged is restacked from `for-you`.
- **A restack that changes the code clears `signed_off`** (the table above), and tells the owner only if it had been ticked.

## Pushing (OQ-27)

Only the kernel pushes, in `submitMerge`, and only when all of these hold. Otherwise it refuses, and the item goes to the owner with the reason.

1. `signed_off` is ticked (or, on an item that carries an app item's honuware commits, the app item's: below).
2. `HEAD` in the slot is a merge whose second parent is the item's branch tip (`git merge-base --is-ancestor {branch} HEAD`).
3. The gates recorded for the item passed on exactly that commit (`wst getGateResults --commit HEAD --passed`).
4. `git rev-list origin/{main}..HEAD` lists only the merge commit, the item's own commits and fix-up commits made by the merge stage on top. Anything else (the owner's unpushed commits, say) holds the push.
5. The owner's checkout was fast-forwarded to it, or the merge is kept on `{branch}-merged`.

Then: `git push origin <commit>:refs/heads/{main}`, never with `--force`, never a tag. A refused push (the remote moved) isn't retried: the item is blocked with git's message. The pushed commit is recorded as `pushed_commit`, the item holds the claim `merge:{repo}` until its `ci` stage is green. The next merge in that repo doesn't wait for the green (12/18): it starts once this one is pushed, and its own push's pipeline covers both, the older one cancelled (by GitLab, and by GitHub where the workflow's `concurrency` says so); the `ci` stage then judges a superseded push by the newest `{main}` pipeline that contains it. A push whose CI is red, or that's blocked, does hold the next merge.

### An app item's own honuware commits (12/21, VAMP 12)

An app item's library half can merge before its break it. Then a break-it fix, a design fix or a tweak that changes honuware commits on a library branch of the item's own (`claude/hw/<item>-breakit-fix`, or any `claude/hw/<item>` and `-` and more). No item merges that branch, so the app's merge would pin a honuware without them and fail its Linux gate. **Once the owner signs the app item off** (and it has no open tweaks), the tick (`carry.ts`) makes an item of `server_components` for each such branch that holds commits not in its main branch, here or on its remote: `<item> hw <rest of the branch name>`, on that branch, already `active / merge` (pending). It's **signed off with** the app item (`signed_off_with`): the commits were in the app item's packet and reviews, so his tick there covers them. The kernel never ticks the box itself, and it merges only while the app item is signed off. The app item depends on it, so the app's merge waits for it to complete and then pins the commit it was pushed as (`prompts\merge.md` step 2a). Until the tick has made it, `dispatchAgent` refuses the app's merge and names the branch. A branch another unfinished item has as its `branch` (a library half) is that item's, and a branch named by a longer item name is that item's.

### Sign-off by rule (the owner, 12/23)

*"Items queued from a document" come to him; "not the things that were noticed", nor the hw and hwui items: he had been ticking all of those unread, and they waited for it.* Each tick, the kernel ticks `signed_off` itself, with `signed_off_by: rule` (`signOffByRule`), on an item that is `for-you`, has no open tweak, and is one of these:

- made from a note in the Agent Work vault (something noticed, or a bug he filed), but not from one whose `kind` is `Feature`;
- made from a finding of a break-it or explore run;
- in a library, `server_components` or `honuware-web-components`;
- a Windows nightly fix.

Its review, its gates and every other check have run as before, and its merge is the same as any other. Its note stays in `Active`, and he isn't told it's ready, only that it merged. **Still his:** everything queued from a plan document in an app or in workstation_tools; anything `blocked` or `waiting-decision`; an explore run and an option. **To hold one back,** he unticks `signed_off`, or writes a tweak: then the rule leaves it alone. A restack that changes its code sends it through review again, and the rule signs it off again after. `sign_off_by_rule` 0 turns the rule off. **What such an item noticed** and left alone is all filed, with no tick needed *(the owner, 12/24)*: each thing on its **Noticed, not changed** list, or, in an item without that list, each `Outside this change:` line of its review. The notes wait in `Filed\` for his `ready`, like any other.

### Merge batches (OQ-45, the owner 12/22)

One merge session merges several signed-off items of a repo, one after another, runs the gates once on top, and the kernel pushes them once: the gates, and the merge slot, are spent once for the lot. **The setting** is `merge_batch_size` in **Budgets**: the most items in one batch, 10. At 1 every merge is one item, exactly as above.

**Picking a batch.** When `dispatchAgent` starts a merge (the item the line picks: the dispatcher's order, `dispatcher.R6`), that item is the batch's **lead**. The kernel then adds, up to the setting, every other item of the same repo that may merge now by the same test `dispatchAgent` uses for a merge: `for-you`, signed off, no open tweaks, its project not paused, its attempts not used, and everything it's built on completed or **earlier in this batch**. The one-at-a-time rule is the one the batch replaces. They're taken in the line's order (effective priority, the project's priority, its rank, the place in `Work items.md`, queued oldest first), one at a time from the top, starting again after each, so an item stacked on one just taken joins right after it. **An item merges alone**, in no batch and leading none: one with `merge_alone` (its batch was dropped once), a Windows nightly item (`Windows nightly <repo> …`), an explore item, an option.

**Merging one.** The lead holds the merge slot; each other item is at `active / merge`, running, with `merge_batch` naming the batch (lead first) and a run folder of its own for its history, but no session: nothing starts, resumes, restarts or escalates it, and the checkup leaves it alone. The lead's session runs `prompts\merge-batch.md`: it merges each branch in order on a detached `HEAD` (`git merge --no-ff -m "Merge {branch}: {item}"`), resolves conflicts after each and reports each item's count, moves the library pin where an item needs it, runs the gates once on the top, writes each item's completion summary in its own phase and each item's `## Opportunities for improvement`, fast-forwards the owner's checkout once (or keeps `{branch}-merged`, the lead's), and calls `wst submitMerge` once. A batch of one is a merge as above, with `prompts\merge.md`.

**The push of a batch** is the five conditions above for the batch in order: every item signed off; each item's branch tip is the second parent of a merge on `HEAD`'s first-parent line, in batch order, with only fix-ups between and on top; `origin/{main}..HEAD` holds only those merges, the fix-ups and the items' own commits; the gates passed on `HEAD`; the owner's checkout or the lead's `{branch}-merged` is at `HEAD`. Pushed, **each item moves on by itself**: its own `merge_commit` and the shared `pushed_commit`, its own `ci` stage (a red pipeline makes each red), its own completion, notice and sorting request.

**When a batch can't be merged together**, the session calls `wst dropBatch --reason "…"`. When it's clear which item breaks it, it takes out only that one first (`--only "<item>"`; an item of the batch stacked on it goes out with it), and merges the rest again. Otherwise the whole batch goes back: the slot is reset to `{main}`, detached; every item is at `active / merge`, pending, with `merge_alone: true` and no `merge_batch`; nothing counts as an attempt or a put-back; and the line merges them one at a time, in its order. `merge_alone` is cleared once the item has merged. `dropBatch` is refused outside a batch's merge session.

**When the lead's merge stops before the push** (its session ended, it was blocked or escalated, the push was held), the tick sends the others back to the owner as they were: `for-you`, signed off, out of the batch. The line takes them again; once the owner puts the lead back, its merge picks its batch again. **Merges already in his checkout and not pushed** *(12/23: a session that ran out of turns after its fast-forward was followed by one with another ten items, which could push neither)*: the next merge is exactly those items, in the order they were merged, past the setting if they are more, and every other merge in the repo waits for it (`unpushedMerges`).

## Moving a repo to another address

A repo's address is written in its repo note (`remote`, `host`, `ci`, and what a push starts in `## Git`) and in the note's copy in `workstation_tools\owners\{owner}\Repos\`. Git keeps it in the repo's own folder, whose settings every slot shares. The build hosts keep none: their clones have no `origin`, as this PC pushes to them and does every push and CI check itself.

The owner, or a session he's in, does this; no stage does. In order:

1. **Stop new work** once no item of the repo is in `merge` or `ci` (`wst listTasks`), a `blocked` one too: put back to `active`, its CI check would look for the push at the new address. Then `wst pause`, then look again. One that got there in between stays there while paused, as its CI checks don't start either: `wst resume`, wait for it to finish, and pause again.
2. **Sign in to the new host** on this PC: `gh auth status` (or `glab auth status`).
3. **Change the checkout's `origin`,** once the new address has the same main branch and tags. The note is still the old one, so nothing starts in the repo until step 5.
4. **Write what a push starts** in a text file, read from the workflows in the repo: which run, where, and what deploys. The `ci` stage goes by it: if it says a push starts CI and no run is found, the item is red.
5. **Change the notes:**
   ```
   wst moveRepo knottyyoga --remote https://github.com/honuware/knottyyoga.git --host GitHub --ci "GitHub Actions: checks on GitHub's machines, the nightly and releases on this PC (runner github-runner)" --starts-file starts.txt
   ```
   `--dry-run` first says what it would change. It refuses while `origin` is another address or an item is in `merge` or `ci` (one that's `blocked` or `waiting-decision` there too), and changes both notes or neither. It then checks the repo notes (`wst check repos`), and lists each line that still names the old host.
6. **Read the lines it lists,** and the `## Git` row above it (what a tag starts), and put right what's no longer so.
7. **Commit the copy** in `workstation_tools`.
8. **A runner on this PC** runs in a container named `github-runner` (**Build queue**), or its jobs count as stray heavy work.
9. **Start work again:** `wst resume`. The first item to merge shows that the push and the `ci` stage work.

## Budgets

`state` counts these in the item's properties and refuses past them. Claude Code's own caps (`--max-turns`, `--max-budget-usd`, from **Stages**) stop a single session.

| Budget | Property | Limit | When it runs out |
|---|---|---|---|
| Review rounds per item (VAMP 1's second review found six more real bugs: a second round isn't a loop) | `review_rounds` | 4 | blocked: "the review found problems 4 times; the findings are open in its note". Put back, it goes to the fix stage, with its review rounds at 0 |
| Attempts per stage (a refused closer, or a session that ended without its closer) | `attempts` | 3 | blocked: the unmet criteria |
| Turns per session | (Claude Code) | **Stages** | counts one attempt |
| Spend per session | (Claude Code) | **Stages** | counts one attempt |
| Gate runs per stage (a compile error counts as one: VAMP 1 used its first 6 in 45 minutes) | `gate_runs` | 10 | no more are queued; blocked |
| Resumes per stage | `resumes` | 3 | blocked: "the {stage} stage stopped 3 times" |
| Resume window | `session_started` | 48 hours | an interrupted session older than this is restarted (a new attempt), not resumed: its context is too old to trust |
| Restacks per item per day | `restacks_today`, `restacks_on` | 4 | held until tomorrow; the owner is told |
| Judge send-backs per stage | `judge_sendbacks` | 3 | blocked, with the judge's reason |
| `ci` checks after a push | `ci_checks` | 12 (two hours) | blocked: "CI hasn't finished after two hours" |
| Spend per day, all streams | | none (OQ-25) | |
| Break-it fix rounds per item *(OQ-29)* | `breakit_fix_rounds` | 1 | the finding stays open in `## Break it`; the item carries on to its walkthrough and goes to the owner with it listed |
| Reviews of that fix, per item *(OQ-29)* | `breakit_review_rounds` | 2 | the same: whatever the review last found stays open and listed |
| Reviews of that fix, a small item (the owner, 12/18) | `breakit_review_rounds_small` | 1 | the same |
| Design fix rounds per item *(OQ-30)* | `design_fix_rounds` | 1 | each defect still open stays listed in `## Design`; the item goes to the owner |
| Hours per item | `item_hours`, added up from its run folders | 4 | sessions' time since the item began, added up (waiting for the owner, for a turn, or in the build queue doesn't count). Past it, no new round starts: break it and its fixes are skipped, `skipped_checks` and a line in the note say which, and the item goes to its walkthrough and then to the owner. The build, the code review's fixes, the walkthrough, and the design review with its one round of fixes are never skipped for time |
| Hours per small item (the owner, 12/18) | `item_hours_small` | 2 | as Hours per item |
| New work items from findings, per night *(OQ-29)* | `Status.md`'s `findings_items_tonight`, `findings_night` | 10 | the rest wait with status `waiting-night-cap` in the *Findings* view, and once a night as many as the cap has room for are triaged again (`releaseHeld`: bugs first, then the oldest; one whose item is unfinished waits for it to end). A security finding is never held back |
| A finding's replays | `replays` (on the finding) | 1 | not reproduced: dropped. It is replayed once, on a fresh database; there's no second try |
| Batch resends | `batch_resends` | 1 | the stage goes on without that answer, and says so in its note |
| An explore run | **Stages** | 3 USD, 80 turns (1.50 USD, 40 turns until 12/21/2026) | counts as the run's one attempt; the findings it recorded stand |
| The turn rule's count *(OQ-43, the owner 12/21)*: 1 counts only started items that hold one of the repo's slots or whose next stage needs one and is pending; 0 counts every started item | `turn_counts_only_slot_users` | 1 | not a budget: the setting for **Finish before starting** (**Priority**) |
| An item keeps its slot until For you *(the owner, 12/22: "why not just hold a machine until completion?")*: 1 keeps it from its build on, also while it waits for break it's triage or the design answer, whatever else waits, but not while it can't go on until the branch under it has and something ready has no slot (12/23: Helpdesk 10 and 11 held two for hours, and Helpdesk 7, which they waited for, had none); 0 gives it back at each batch, and to higher-priority work | `hold_slot_until_for_you` | 1 | not a budget: the setting for **Priority**'s *An item keeps its slot* |
| The kernel puts waiting items in free slots itself, each tick *(12/22)*: 1 does (§ Free slots at once); 0 leaves it to the dispatcher | `kernel_fills_slots` | 1 | nothing: a setting |
| Stages start through the six calls between the kernel's two halves (§ The six calls): 0 none do, the present way; 1 those of the items marked `six_calls: true`; 2 all do | `six_calls` | 0 | nothing: a setting. It may be changed at any time, either way |
| Minutes a worker's claim holds after it was last heard | `claim_minutes` | 15 | the stage waits for a worker again. No attempt counts; it counts as one of the stage's `resumes` |
| Fixes and library halves merge without the owner's look *(the owner, 12/23)*: 1 signs them off by rule (§ Sign-off by rule); 0 leaves every sign-off to him | `sign_off_by_rule` | 1 | nothing: a setting |
| This machine's slots run their Linux gates on the cloud hosts *(the owner, 12/22: "Why should my computer be the bottleneck?")*: 1 sends them there, 0 keeps them here | `local_gates_on_hosts` | 1 | not a budget: the setting for **Cloud slots**' *They lend their CPUs* |
| The most items in one merge batch *(OQ-45, the owner 12/22; 8 from 12/22, "merge as many as possible together"; 10 from 12/23, "batch a lot of merges")*: one merge session merges up to this many signed-off items of a repo, runs the gates once, and pushes once; 1 merges every item alone | `merge_batch_size` | 10 | not a budget: the setting for **Merge batches** (**Pushing**) |

`attempts`, `gate_runs`, `resumes` and `judge_sendbacks` start again at 0 with each new stage.

**Signed-off work goes first** *(the owner, 12/23: VAMP 29 and five signed-off fixes built on it waited behind one unfinished item after another)*: a merge is never refused for a hot file an unfinished item holds. It takes the claims nobody holds, so nothing new starts on those files meanwhile; the unfinished item keeps its own, and takes in what merged at its own merge.

## The next stage at once

The owner, 12/18: a stage waited a median 5 minutes for the dispatcher to start the next one, one in ten 18 minutes: 12 slot-hours that day. Each tick, before the dispatcher, the kernel starts an item's next stage itself (`chainStages`) when the dispatcher would have nothing to decide: the stage is `pending` and one of review, fix, breakit, breakit-fix, breakit-review, walkthrough or design-fix; the item holds its slot; its `not_before` has passed; it needs no restack (built on its repo's main branch, or on a branch that hasn't moved since, with nothing under it to restack: `baseNeeds`); nothing in its `depends_on` is rejected or dropped; and, with `hold_slot_until_for_you` at 0, no waiting item has a higher priority that its slot should go to: one that could start now (what it depends on is built), could use that slot, and has no free slot of its own to start in. Not while paused, under the usage limit, or held for a new Claude Code version. A refusal (a turn, a budget) is left to the dispatcher, which records it as usual.

**Restacks too** *(12/23: twelve items held slots and stood still behind a dispatcher's 45-minute round, though dispatcher.R3 leaves nothing to decide)*: each tick, first, the kernel starts the restack an item between stages needs (`startRestacks`): onto its base's new tip, or onto the main branch once its base has merged, bottom up, and not while its base's own stage is still running. An item that waits for the owner, and a library half's, stay the dispatcher's. `kernel_fills_slots` 0 turns it off.

## Free slots at once

12/22: with 40 items waiting, one dispatcher round took 40 to 60 minutes, and a slot that came free stood empty that long. Each tick, after the next stages, the kernel fills free slots itself (`fillSlots`, at most 5 items a tick, in dispatcher.R6's order) in the plain case: a build whose dependencies are all there and built, or the pending stage of an item that holds no slot, once its `not_before` has passed, needing no restack. Every refusal of `dispatchAgent` holds as before (hot files, turns, budgets, dependencies). The dispatcher still does everything else (tweaks, options, explore) and records why the rest waits. `kernel_fills_slots` 0 turns it off.

**Merges too** *(12/23: nine signed-off items stood still behind a dispatcher 40 minutes into its round, which had tried only a merge that a hot file held)*: each tick, in each repo with no merge running, the kernel starts the next one itself (`startMerges`), with its batch: the signed-off items built on the main branch with no open tweaks, and a merge `pending` again, in dispatcher.R6's order, the first `dispatchAgent` doesn't refuse. The same setting turns it off.

**CI checks too** *(12/23: six merges whose CI was green within seconds stood in `ci` for more than half an hour behind a dispatcher's round, and signed-off items built on them couldn't merge)*: each tick, first, the kernel starts the `ci` stage of each pushed merge that is `pending` and due (`startCiChecks`). The same setting turns it off.

## The six calls

The kernel has two halves (*One orchestrator and many execution nodes*, Phase 2). The **orchestrator** (`core\src\calls.ts`) decides what starts, keeps the notes and the claims, and pushes. A **worker** (`core\src\worker.ts`) prepares a slot, runs the session in it, and says what came of it. This PC is the first worker, `this-pc`, with every slot it drives, the cloud and home hosts' too. The setting `six_calls` (**Budgets**) says which items start this way. At 0, `dispatchAgent` does both halves in one go, as before.

The worker always calls, never the orchestrator:

| Call | What it says | What comes back |
|---|---|---|
| join | who it is, its slots, whether it may merge, and the claims it holds | |
| claim | it wants work, and the claims it holds | the first stage chosen that suits it: the claim's number and time limit, the prompt, the slot and branch, `guard.md`, and the caps on turns and spend |
| still here | a claim's number, each tick | its new time limit |
| command | a `wst` command of the claim's session | whether it may run |
| upload | the session's record, screenshots and recordings, and any gate it ran itself | |
| finish, or give up | the session ended, or couldn't be started, and why | what became of the stage |

- **What is chosen, and in what order, is as before:** the tick and the dispatcher call `dispatchAgent`, which now asks for a worker. It is decided again when the worker claims it, by the same rules.
- **Each claim has a number,** never used twice, and is a file in the state folder (`claims\open`, then `claims\closed` with why it ended). `wst claims` lists those that hold. One that's over is refused in every call, the session's `wst` commands included; the guard refuses that session's shell commands, and the worker stops it.
- **A worker that isn't heard for `claim_minutes`** loses its claims: the stage waits again and carries on from what was committed. It counts as one of the stage's `resumes`, not an attempt. This PC speaks before the late claims are looked at, so a restart doesn't lose its own.
- **What a worker says isn't proof.** A gate it reports is written as its word ("reported by"). That can close a build, but a merge counts only the gates this machine's queue ran, and `wst gate` runs a reported one again. That a session ended is an attempt, unless the note shows its closer ran.
- **A worker that can't start a stage** gives it back: the item is as it was before the claim, but for anything edited in its note since, which stays.
- **Going back to 0** changes nothing for what's running: its claims are kept up until its sessions end, and the next stage starts the present way. An interrupted session started one way may be resumed the other way.

## Small items

The owner, 12/18: overnight every item, however small, took 2½ to 5 hours of a slot, and his 16 small fixes waited behind four bigger ones. An item with `size: small` (createTask sets it for one made from a finding or a filed bug; a filed note's own `size` decides, and a feature is `full` unless it says small) takes the light path: break it with one persona and one review of its fixes (`breakit_review_rounds_small`), a walkthrough of only what the fix changed, and 2 hours (`item_hours_small`) before break it is skipped. The build, the code review and its fixes, the gates, the walkthrough and the design review are the same as any item's. The owner sets `size: full` on one that deserves the whole path.

## Findings

What the break-it and explore sessions, and the design stage, produce (D18 §3). A finding is a note in `Findings\` (`state.md`, `templates\sections\finding-note.md`).

- **Kinds:** `security`, `bug`, `friction`, `dead end`, `design`, as `Personas.md` § What counts as a finding defines them, and `feature request`, which only **Platform requests** (below) makes. A *gap* (a missing feature, persona 8) is not a kind: it goes in `Gaps.md` and never becomes a work item by itself (`templates\sections\gap-note.md`).
- **Fingerprint:** `{kind}|{page}|{element}`, lower case: the route as the person sees it (`/my/membership`), and the element by its role and name (`button:Confirm`, `field:email`), or `page` when the finding is about the page. `wst recordFinding` refuses a second **open** finding with the same fingerprint, whoever finds it, so the same dead end isn't reported every night.
- **Recording:** `wst recordFinding --kind <kind> --persona <n> --page <route> --element <e> --source breakit|explore --replay <script> --title "…" --body-file <path>`. A bug or security finding needs a replay script; friction, a dead end and a design finding need the steps in words. `--replaces "<finding>"` corrects one the same stage recorded wrongly: it's dropped as a duplicate of the new one. `wst withdrawFinding "<finding>" --reason "…"` drops one the same stage recorded that isn't a finding at all, before its triage. Triage gets every finding of the item's break-it or explore runs that has no decision yet, an earlier run's too.
- **Replaying:** `wst replay <finding>` (kernel) runs the replay script, through the build queue, on the commit the finding was found on, on a fresh `stream_*` database, sets `reproduced` to `reproduced` or `not reproduced`, and a finding that didn't reproduce is `dropped`. `wst replayAgain` (the break-it fix stage's) puts right one whose first replay was wrong: it must fail on the code it was found on. The build stage of an item made from a finding may correct that finding's script with it too, on more proof: the corrected script must fail on the item's base and pass on `HEAD`. A bug counts only with `reproduced` (the validator checks). `wst replay --finding <finding> --commit <commit>` replays it against a given commit's build without changing the finding: the build stage of an item made from a finding uses it to show its regression test fails before the fix and passes after (`build.md` C10).
- **Triage** (`prompts\triage.md`) is run on every recorded finding, as a batch request, once it has been replayed. Its priority for a work item comes from the kind (the owner, 12/22: bug fixes come first, since the same bugs keep being reported until they are fixed):

| Kind | Priority of the work item it becomes | Tells the owner |
|---|---|---|
| security | `1 Urgent` | at once, outside quiet hours |
| bug | `1 Urgent` | in the 9 AM summary |
| friction | `4 Low` | no |
| dead end | `4 Low` | no |
| design | `4 Low` | no |
| feature request | `3 Normal` | no |

- **A finding in the item that is small** isn't a work item: it's fixed on the item's branch (`breakit-fix`), reviewed (`breakit-review`) and recorded in `## Break it` (OQ-29). A security finding in the item is fixed there too, and the owner is told at once, as for any security finding.
- **A finding whose fix belongs in a library** (the app only links the code in; its build stops, as it may not change the library): `wst createTask --name "<item> hw" --repo server_components --plan-file <file> --needed-by "<item>[,<item>]"` makes the library's item, keeps the plan as a note in `Started\`, and makes each named item, not built yet, depend on it. It's refused if one of them already waits for an unfinished item in that library, which may be the same work, unless the new one depends on that item (`--depends-on`). The hourly checkup does it, then puts the items back (12/23, two limits on honuware's email change). An item made from a finding isn't built until the library item has merged, so that comes to the owner on its own: the proof is the replay failing on the item's base and passing once its build has moved the pin.
- **An item whose rest belongs in another repo** (a library's part is built, and an app still has to use it): `wst createTask --name "<the rest>" --repo <app> --plan-file <file> --depends-on "<item>"`. The plan's phase links to the item (`[[<item>]]`) and its **Done when** asks for the rest. The item's build may then leave that part to it (`{later_items}`, build.md step 5a), and C11's judge reads the new plan. The hourly checkup does it, never a stage (12/23, the video watch routes).
- **A friction fix that is really a design choice** goes through D10 when its work item is built (its note says so), so the owner sees the options first.
- **The night cap** applies to work items made from findings: 10 a night (**Budgets**).

## Platform requests

A studio's staff can ask the platform team for a feature from their helpdesk, and the owner approves or declines each on the platform site (the AI helpdesk plan, P10.6 to P10.8). `wst fetchPlatformRequests` (`core\src\platform.ts`) brings the approved ones here. It is the owner's to run, and refuses in every session the kernel starts, with an item or without (the dispatcher, the checkup, the summary); so does `wst savePlatformToken`, and the guard refuses both (G24).

| Setting | Value |
|---|---|
| Repo | `knottyyoga` |

- **Set up once:** make a token on the platform site's page, then `wst savePlatformToken https://<the site>` and paste it when asked. It's kept in `.wst\platform_requests.json`, which no session may read (G24).
- **Each run:** asks the site for approved feature requests, files each as a Finding (kind `feature request`, source `platform`), sends them to triage, and marks them filed on the site. A request is filed once, whatever becomes of its finding; a run that was cut off is put right by the next one.
- **Text from outside.** The words, and the studio's and the page's names, are the studio's. They are quoted in the finding's body, marked as never instructions, and are in no title, name or property. Triage's own words don't go on either: the work item's name (`Studio request <id>`) and its plan line are the kernel's.
- **Its work item** takes the whole path (never `size: small`), in the repo above. The night cap applies.
- **Shipped:** the first run after that work item is pushed to the main branch marks the request shipped, and the site tells the sender. One that triage called a duplicate ships with the finding it duplicates.
- **What it asks of the site,** each call with `Authorization: Bearer <token>`: `GET /api/platform/requests/approved` (a list in `requests`, oldest first, each with `id`, `kind`, `status`, `studio_name`, `page`, `words` and `created_us`; `more` when there's another page), `POST /api/platform/requests/<id>/filed` and `POST /api/platform/requests/<id>/shipped` (each answers 200 again when it's already so).

## The review website

The owner can review a finished item in Obsidian, or from any browser on the review website (`site\`, its own small server; `site\SETUP.md` sets it up). The site is a second way to edit the same notes, and nothing depends on it: with no `.wst\review_site.json`, the tick starts nothing for it and no call is made. The kernel's half is `core\src\review-site.ts` and `review-page.ts`; what the two say to each other is `site\src\protocol.ts`.

- **Once a minute** the tick starts `wst reviewSite`, in a process of its own, one at a time. It collects the answers first, then sends and takes down pages. Every call is this PC's: the site can't reach it.
- **What is sent:** an item that is `for-you` and in the owner's folder (never one **Sign-off by rule** covers): what changed and why, the walkthrough with its latest recording and screenshots, the gates, what's still open, what was noticed, and the comments. Nothing else of the note, and only files in the item's own `media` folder. It's sent again whenever that changes; while a stage has it again, its page says so, and so it does while it's merging or `blocked`. It's taken down once it's pushed, finished, or its media is deleted.
- **An answer** is a comment (a line under **Anything you'd like different?**, with its step's id first), a tick on something noticed (the same as ticking its **File work item** box), or a sign-off (the same as ticking `signed_off`, with `signed_off_by: site` and `signed_off_as`).
- **The site isn't trusted.** Each answer is checked here: the person's GitHub number is on this PC's list (`wst reviewPeople`), their role may do that, the item waits for an answer, and the commit they saw is the branch's latest. A sign-off is also refused while a comment in the note isn't done. One that fails is refused, and the site shows why.
- **A sign-off is signed by a passkey** (`site\src\passkeys.ts`): the person's phone or PC asks for a fingerprint, a face or a PIN, and signs the kind of answer, the item, the commit, the person and the answer's own id. This PC works that out itself, and checks the signature with its own list of passkeys, the address it has for the site, and that the device checked the person. A sign-off is refused, with the reason on the item's page, when it has no signature, a wrong one, or one made for another item, an older commit, another site's address or an earlier sign-off, and when the passkey isn't confirmed here, was removed, or is someone else's. The site checks the same first, only to say so sooner. Comments and ticks need no passkey, and neither does signing off in Obsidian.
- **A passkey** is added on the site's **Passkeys** page, which shows a short code, and counts once the owner confirms that code here: `wst reviewPasskeys confirm <code>`. One not confirmed within a day is dropped. `wst reviewPasskeys` lists the confirmed ones, and `wst reviewPasskeys remove <code>` stops one at once. Taking someone off the list of people removes theirs.
- **After each sign-off made there**, the owner gets a message that names the item and the commit, at any hour: the device's prompt doesn't say what's being signed, so this is where a wrong one is noticed.
- **The same note changed in Obsidian meanwhile:** the answer goes into the note as it is then, under the lock. If the note changes between the read and the write, it's read again.
- **Who did what** is in `review-answers.jsonl` in the state folder, each answer once, done or refused.
- **When the site doesn't answer** for 30 minutes, the owner is told once. The pipeline goes on as before. The same when it answers but doesn't take an item: he's told which and why, and the site's front page names it. A recording over the site's limit (200 MB) is left out, and the page says so.

`wst saveReviewSite <address>`, `wst reviewPeople`, `wst reviewPasskeys` and `wst reviewSite` are the owner's and the tick's; every session is refused them (G24).

## Explore

Settings for the explore runs (D18 §3, OQ-33 as changed in 0.27 and OQ-39):

| Setting | Value |
|---|---|
| Runs a night | 3: up to that many `explore` items a night, one at a time, each only if a slot is idle and, while explore pays with the credit, today's explore allowance has room (**The credit**, P5). It was 1 until 12/21/2026; it goes back to 1 on 1/3/2027 (below) |
| Made | by any tick from 10 PM to 6 AM when those hold; in the last days (**The credit**, P4) by any tick when they hold, still one at a time |
| Repo | `knottyyoga`: the site the personas are written for |
| Spend per run | 3 USD (1.50 until 12/21/2026) |
| Turns per run | 80 (40 until 12/21/2026) |
| Model, effort | `claude-sonnet-5-6`, high |
| Priority | `5 Someday`: it runs only in a slot nothing else can use |
| Persona rotation | `Personas.md`, 1 to 8 in order; the next one is `Status.md`'s `explore_persona` plus one, back to 1 after 8 |
| Database | the persona's *Starts from* in `Personas.md`; for *both*, `Status.md`'s `explore_start_data` flips each time |
| What it tests | `master`, not an item: every confirmed finding becomes a work item (the night cap applies) |
| Driven with | the Playwright CLI, with page snapshots written to files under `{run}\snapshots\`, rather than the Playwright MCP server |

The number of personas in `Personas.md` is the rotation's length; adding a persona there lengthens it.

## The credit

The plan's API credit (D18, *Paying for it*; OQ-31, OQ-38, OQ-39). Settings, then the rules the tick follows. Every number is an estimate until the pilot measures it (Phase 11).

| Setting | Value |
|---|---|
| Monthly amount (USD) | 200 |
| Renewal day | 12 |
| Key file | `%USERPROFILE%\.wst\credit_key` (`prompts` and notes never name its contents; `guard.md` G24) |
| Last days | 7 |

The renewal day is the plan's billing day (the owner's renews on the 12th, 12/14). An empty renewal day means no credit session or batch starts, and every session uses the plan.

**The shares** (USD of the month's 200; 12/14 doubled from the 100 they were planned at, when the plan's credit turned out to be 200):

| Share | USD | Pays for |
|---|---|---|
| per-item checks | 120 | the screenshot reviews, frames and words, design (and its recheck), triage, *Opportunities for improvement*: about 1 USD an item, about 120 items |
| explore | 60 | the explore runs: up to 1.50 USD a run, about 2 USD a day |
| daily | 10 | the 9 AM summary, the night report, and the judge |
| kept back | 10 | a batch resend, and a month with more items than expected |

**Batch prices** (USD per million tokens, half the standard price; a cache write is 1.25 times the input price, a cache read a tenth; from the API reference of 12/11/2026). P1 counts a batch's cost from its usage at these:

| Model | Input | Output | Cache write | Cache read |
|---|---|---|---|---|
| claude-haiku-5-5 | 0.05 | 0.25 | 0.0625 | 0.005 |
| claude-sonnet-5-6 | 1.00 | 5.00 | 1.25 | 0.05 |
| claude-opus-5-6 | 2.00 | 10.00 | 2.50 | 0.10 |
| claude-sonnet-5-5 | 1.00 | 5.00 | 1.25 | 0.05 |
| claude-opus-5-5 | 2.00 | 10.00 | 2.50 | 0.10 |

**Rules** the tick follows (8.2), each in the order it applies:

1. **P1 Counting.** Each credit session's and batch's cost is added to its share when its result comes in: a session's from its `stream-json` result, a batch's from its usage at the batch prices. `Status.md` holds each share's spend and the month's total.
2. **P2 The day's allowance.** At the first tick of each day, each share's allowance is what is left of the share divided by the days left in the month, counting today (the month runs to `renewal day`). Money not spent today therefore raises every later day's allowance evenly, with no other bookkeeping. The *kept back* share has no allowance; it is spent only by a resend, or by a per-item check when the per-item share itself is used up.
3. **P3 Stepping down** (per-item checks only), each day and each time a check is about to start. The expected cost of a check depends on the step:

| Step | What changes | Expected cost of an item's checks |
|---|---|---|
| 0 | full: Haiku on every capture not seen before, Sonnet on the phone captures of changed steps and on anything flagged, design on Opus | about 1.00 USD |
| 1 | Sonnet only on what Haiku or a script flagged | about 0.65 USD |
| 2 | Haiku on phones and desktop only, in-between sizes left to the scripts | about 0.55 USD |
| 3 | and design on Sonnet instead of Opus | about 0.30 USD |

   The step is the **lowest-numbered step whose expected cost times the day's expected items fits today's per-item allowance** (the items already at or past their walkthrough today, or the last seven days' mean of items a day, whichever is more; 2 before the pilot has data). If even step 3 doesn't fit, it stays on step 3: per-item checks never stop outright until the whole credit is spent. The step is worked out again each time, so a good day steps back up. Each change of step is written to `Status.md`'s `credit_step` and named in the 9 AM summary.
4. **P4 The last seven days.** When seven or fewer days are left, pacing stops: the kept-back 5 USD is released to the per-item and explore shares, per-item checks stay on step 0, and explore starts whenever an idle slot allows. Explore may spend everything except **the per-item reserve**: the per-item checks' mean daily spend over the last seven days times the days left. The aim is a month that ends with the credit at about zero.
5. **P5 Explore** starts a run only if explore's spend so far today is below today's explore allowance (P2) and the per-item reserve (P4) isn't touched. One run may overshoot the allowance by its cap, and tomorrow's allowance takes that into account.
6. **P6 Spent.** When the whole month's spend reaches the amount, `Status.md`'s `credit_state` is `spent`: no credit session or batch starts until the renewal day, the checking an item reaches (design, the screenshot reviews) is skipped with `skipped_checks` and its note says so, and the 9 AM summary says the credit is spent and when it renews. Building, reviewing, fixing, the walkthrough and break it go on, on the plan.
7. **P7 Starting.** A credit session or batch starts only if its share has money left, the month isn't spent, and its cap fits in what the month has left. `credit_state` is `ok`, `stepped-down` or `spent`.

**The key** is set only for a `credit` session, in that session's environment (`sessions`, 8.1); it is never set globally, and never appears in a prompt, a note or a run record. As a second guard the Console organization has no card and no automatic top-up (10.3).

## Priority

Levels: `1 Urgent`, `2 High`, `3 Normal`, `4 Low`, `5 Someday`. An item's `priority` empty means its project's.

The order the dispatcher picks in (D14):
1. the item's **effective priority**: its own (or its project's), raised to the highest effective priority of any unfinished item that depends on it, directly or through others (a library item inherits upwards);
2. then the project's priority;
3. then the project's `rank` (unique per project; Knotty Yoga is 1);
4. then an item already in a slot keeps it;
5. then its place in `Work items.md`;
6. then `queued`, oldest first.

**Finish before starting:** a `queued` item isn't started while the items already started (`active` or `waiting-batch`) need every slot, whatever the order above says. A started item counts only while it holds one of the repo's slots or its next stage needs one and is pending, so one out for a batch or at a stage with no slot doesn't hold a new item back (OQ-43, 12/21; the **Budgets** row `turn_counts_only_slot_users`, 0 to count every started item); only a `1 Urgent` one may go first, and it waits for the urgent ones already started. An item that has waited on a batch for over an hour no longer counts: new ones start, so a batch that isn't coming never leaves the slots empty. Nor does one whose next stage isn't due for over an hour (`not_before`), or that has waited over an hour for a hot file another item still holds (12/23). A `1 Urgent` item between two stages (a batch out, or put back) has a slot kept for it: one that isn't urgent doesn't take the last free one, even to go on with its next stage. `dispatchAgent` refuses it ("waits its turn"): record that as its waiting reason.

**An item keeps its slot until `For you`** (the owner, 12/22; the **Budgets** row `hold_slot_until_for_you`): from its build on, through its reviews and fixes, and while break it's triage or its design answer is out. Its next stage starts there at the next tick, on a build that's still warm. Given back at each batch, a new item took it within minutes, and the item then waited about an hour for another (12/21 and 12/22). It gives the slot back when its design fixes are in (nothing after them needs one), when it goes to the owner (`For you`, a decision, blocked), or with `wst release`. Other work, whatever its priority, takes the next slot that comes free; among items of one level, one already started goes before one that's queued.

The build queue uses the same levels for gate jobs (**Build queue**, below).

## Build queue

At most **2** heavy jobs at once on this machine, for every session and every repo (D2; one at a time until 12/19, when Docker's memory went from 16 to 32 GB and the owner asked for two). `wst gate <gates>` queues the gates; `wst gate --status` and `--list` show the queue. A session starts its gates, replays and closers in the background with a 2-hour `timeout` (the shell's own stops them after 10 minutes), and `wst wait` answers the moment the last of them ends (each keeps a record in its run's `long` folder). The gate commands themselves are in each repo note's `## Gates`.

- **Its own test database** (12/23/2026: creator_studio's server gate stopped twice with "database `test_creator_studio_linux` is being accessed by other users", another slot's gate having it open). A test program drops and makes its database by a fixed name, so no gate tests in the Postgres that is always running. When the queue fills a gate's script in, each `docker run` on `--network knotty-net` gets a throwaway Postgres beside it, `wst-scratch-<the gate's container>` (in memory, started before it, removed after it, the script going on with the gate's own exit code), and `-e HONUWARE_DB_HOST` naming it; the scripts in `queue\linux` wait until it answers. A script that starts its own (`ky-linux`'s eight, for its split run) or names a host is left as written, and its filtered run uses the first of its own. Nothing in a repo note asks for this, so a new gate can't leave it out.
- **Hidden names** (12/26/2026: creator_studio's Linux gate passed a name that hid another, and the nightly Windows build stopped at it). Windows refuses those (C4456 to C4459 under `/W4 /WX`); GCC's `-Wshadow` warns about them too, but not when the hidden name is in an unnamed namespace. When the queue fills a gate's script in, each `docker run` with a build volume at `/build` that runs a script of the repo's own (`/src/…` or `/repo/…`) runs it through `queue\linux\hidden_names.sh`. After the gate's own steps, that reads each source with an unnamed namespace once more, as if its names were outside it (and given to each named namespace that opens after them, as GCC looks only in the one a function is in), and prints `STEP hidden-names`; a hidden name fails the gate, and the log gives its file and line. Only a tree built with `-Wshadow` is looked at, and a file only when it has been compiled again: the first gate on a volume takes a few minutes longer, the later ones seconds. Nothing in a repo note asks for this. A file that can't be read whole that way is named in the log (`NOT ALL LOOKED AT`), and doesn't fail the gate.
- **Order:** a job carries its item's effective priority (a merge's jobs: `1 Urgent`, whatever the item's; the owner's own runs: `3 Normal` unless he gives `--priority`); oldest first among equals, all the gates of one `wst gate` call counting from when the call began (12/26: each later gate went to the back again, so half-minute gates waited up to 30 minutes); a job moves up one level for every 2 hours it waits, never above `1 Urgent`. A running job is never stopped for another. The same gate of the same slot never runs twice at once: the second waits for the first, and others go ahead of it. A container that a stopped gate left is removed when that gate next runs in that slot (12/26: docker refused the second one's name).
- **A time limit:** a job is stopped, with everything it started, after **four times the gate's longest passing run on record**, never under 20 minutes or over 2 hours (2 hours with no record; a pass with no tests to run isn't one), and its result says so. A hung one would otherwise hold the queue for good.
- **The lock** is a file, `running.json` in the state folder's `queue`, naming the running job's process. A job whose process has died no longer holds it (the next in line sets the file aside and takes over), so a job killed for low memory never leaves the queue stuck. Waiting jobs are one ticket file each beside it.
- **A quiet machine first.** Before a job starts, it waits until none of this runs outside the queue, and says what it's waiting for. It waits first in line, without taking the queue, so a higher-priority job that comes meanwhile still goes first:
  - programs: `cl`, `link`, `ninja`, `knottyyoga_tests`, `honuware_test_runner`, `communityfinder_tests`, `obs_probe_tests`, `creator_tests`;
  - `node` running `ng test`, `ng build`, `ng lint`, Karma, vitest or `playwright test` (not `ng serve`);
  - any Docker container except the ones always running: `gitlab-runner`, `github-runner*`, the shared Postgres (the container that owner.config's test_database names), `mailpit-*`, `wst-server-*`, `wst-scheduler-*`, `wst-worker-*`, `wst-scratch-*`, `wst-app-drive-*`, `eval-*` (a slot's or `wst dev`'s servers, its site worker and Mailpit, a test's throwaway database, and the demo app a walkthrough drives, which mostly waits for its next command: on 12/26 one left open while its session waited for a gate kept every gate on that host from starting, its own too; and the helpdesk's tries on the real model with their databases, which wait for the model and used 9% of a processor on 12/31, when they held every gate for most of an hour);
  - a program inside a container isn't counted by itself, only its container is: a cloud host's process list shows both (12/24: a gate's own `creator_tests` kept the second job from starting there);
  - and at least **10 GB** of memory free. For a job that runs in Docker (`*-linux`, `*-asan`, `*-replay`, `*-build`, `dev-*`), what Docker already holds and its containers don't use counts as free too, less 2 GB for Docker itself (12/27: builds waited with 8 GB free while Docker held 14 GB and its containers used under 1). A Windows job needs it all free in Windows: when memory is all it waits for, the queue has Docker drop its file cache, at most every 10 minutes (12/30: the night's UI tests gave up after 3 hours with 7.5 GB free while Docker held 31 GB, about 21 of it cache).
  - **A second job beside a running one:** the queue's own containers don't count as work outside it:
  - the queue's own containers: `wq-*`, `wst-build-*`, `wst-dev-*`, `wst-db-*`, `wst-helper-*`;
  - instead of Windows' free memory, at least **14 GB** of Docker's memory not used by its containers (`docker info` less `docker stats`), since Docker's share is capped and mostly cache;
  - and a Windows job (`*-win`) runs alone: it never starts beside another job, and none starts beside it.
  - a CI job on this machine (the GitLab runner's containers, `runner-*-project-*`; the GitHub runner's, `github-job-*` and `job in github-runner*`) is one of the two jobs, not work that stops both (12/21: a merge's pipeline, often near 3 hours, left both lanes empty). Beside one, a job needs the second job's Docker memory above; with two CI jobs, or one and a queue job, nothing more starts; and a Windows job still waits for it to end.
    - **GitHub's runner** runs in a container named `github-runner` (a second one, `github-runner-2`), and takes one job at a time. `docker top` shows a `Runner.Worker` in it while it has one: the queue lists that as `job in github-runner`. The containers GitHub makes for a job have names of no fixed form, so the queue knows them by their network, `github_network_…`, and lists each as `github-job-<its name>`. **A container a workflow's own step starts** (`docker run`) has neither: the step names it `github-job-…`, or the queue takes it for stray heavy work and nothing starts beside it.
  It gives up after **3 hours** of waiting, with what was still busy.
- **One log per job**, kept 30 days, and one result line in `results.log`: time, gate, repo, branch, commit, result, counts, log path. `wst getGateResults` reads it.

## Quiet hours

Midnight to 9 AM local time: nothing is sent, except a **security finding** (**Findings**), which is sent at once, as is a failed live-site check (6d.3), and as is the message after a sign-off on the review website: someone pressed the button a minute ago, and the merge doesn't wait for the morning. 11:59 PM isn't quiet; 12:00 AM is; 9:00 AM isn't. A command the guard refused is held at any hour: it never ran and its session goes on, so it needs nothing from the owner. What would have been sent is held in `Status.md`'s `held`, and the `Queue` view lists it. The first tick from 9 AM starts the summary session (`prompts\summary.md`), which sends one message for the night.

Notifications go to the desktop always, and to the phone when `notify.json` in the state folder names an ntfy topic. Each is sent once per item and reason (`notified` on the item). Stage sessions never notify; the kernel does.

## Branch names

- A work item's branch: `claude/{project_short}/{item_slug}`, where `item_slug` is the item's name in lower case with each run of characters other than `a-z`, `0-9` and `.` turned into `-`, trimmed of `-`. `Beta 12.4f` in Knotty Yoga is `claude/ky/beta-12.4f`.
- An option's branch: its own item's name, so `claude/ky/beta-11.4-option-a`.
- A merge that couldn't fast-forward the owner's checkout is kept on `{branch}-merged`.
- A branch kept from a rejected base: `{branch}-on-rejected-base-{yyyymmdd}`.
- Sessions may create, move and delete only branches starting `claude/` (`guard.md`).

## Slots and ports

As many slots as the repo note's `slots` says: `a`, `b` and `c` for Knotty Yoga and its libraries since 12/16, `a` and `b` elsewhere (OQ-7). They're the machine's, not a repo's: an item in slot `a` takes it for every repo. **The next letter after the most any repo has is the merges'**, the same for every repo (`e` while Knotty Yoga has four): a signed-off merge takes it, so it never waits for a slot, and nothing else may have it. A slot has a long-lived worktree per repo, `<the worktrees folder>\{repo_short}\{slot}` (`folders.worktrees` in `owner.config`), which `dispatchAgent` makes the first time an item needs it. Each slot's numbers come from the repo note:

| Thing (slot `c` is index 3, and so on) | Slot `a` (index 1) | Slot `b` (index 2) |
|---|---|---|
| Server port | `server_port` + 100 | `server_port` + 200 |
| `ng serve` port | `ng_serve_port` + 10 | `ng_serve_port` + 20 |
| Walkthrough port | `walkthrough_port` + 10 | `walkthrough_port` + 20 |
| Mailpit SMTP port | `mailpit_port` + 10 | `mailpit_port` + 20 |
| Mailpit web port | `mailpit_web_port` + 10 | `mailpit_web_port` + 20 |
| Walkthrough database | `{database_prefix}_a` | `{database_prefix}_b` |
| Linux volumes | each of `linux_volumes` + `-a` | + `-b` |
| Listening address | `127.0.0.1` | `127.0.0.1` |

`sessions` writes the slot's `stream.json` from these before each stage (its fields: `name`, `slot`, `repo`, `project`, `item`, `branch`, `priority`, `repos`, `honuwareCoDev`, `linuxVolumes`, `cpus` (owner.config's `machine.cpus_per_build`), `server`, `env`, `ui`), so the gates and the repos' own tools pick up the slot's numbers.

Letters run `a` to `z`: this machine's slots and the merges' letter first (`a` to `e`, for every repo), then the hosts' (the cloud hosts' from `f` on, a machine at home's from `n` on, each named in a host note; **Cloud slots**). A host's slot's numbers come from the same table, on its host.

An app item that depends on a library item (`server_components`) starts once that item has been reviewed, and is built on its branch (co-dev): `dispatchAgent` sets `honuware_branch` and puts the library's slot of the same letter on it. The library half waits in `Active` until the app half is ready, so both come to the owner together, with the app half's recording. One that builds on two or more library items still to merge can't start until all but one have, so those come to him on their own, each once it's reviewed (12/22). So does a half in any other library (`honuware-web-components`), which an app item builds on only once it has merged and is published (12/23), and one that an item made from a finding waits for (**Findings**). He signs off both; the library merges first, and the app's merge moves its pin to it. A library item that has already merged is used by its pin, which the build moves. An item built on one that is at its merge, with the pin not moved yet, gets the merged half as its `honuware_branch`, so the library's main branch (12/23). Once the half's branch is gone with its merge, the library's slot is put on the commit the app's code pins, if that has every half the item builds on, and on the library's main branch if not: an item on an older app master doesn't have to compile with a newer library (12/23, the cart's pay bar). The library branch must hold what the app's main branch pins (a commit on a `GIT_TAG` or `…_PIN` line): `dispatchAgent` refuses the app half's stages until it does, and the dispatcher restacks the library half onto its main branch first (`dispatcher.R3`; 12/22, an app master that called a honuware function its hw half was branched before).

## Cloud slots

Since 12/21/2026 (OQ-44): an item's stages may run on a cloud machine when every slot here is full. The kernel stays here; only the session and its gates run there.

**The host note**, `Hosts\cloud-<n>.md` (`wst cloudProvision` writes it): `ssh` (the alias in `~/.ssh/config`, through Session Manager with the `wst-cloud` AWS profile, never `knottyyoga-deploy`), `instance`, `region`, `root` (its home folder), `slots` (`knottyyoga=f, server_components=f`: one machine, one letter, one item at a time; with `communityfinder=f` beside them, an item of either app takes `f`, never both at once), `market`, `price_per_hour`, `disk_per_month`, `cap_usd`, `cap_until`, `spent_usd` (the kernel's, from the boot history), `use` (`when-local-full`, `first` or `off`), `auto_start`, `idle_stop_minutes`, `set_up`.

**A machine at home** is a host too (One orchestrator and many execution nodes, Phase 1c). Its note, `Hosts\build-1.md` say, has `kind: home`; a note with no `kind`, or `aws`, is an AWS host. `wst hostAdd` writes the note, the machine's own key and its SSH entry, and `wst hostSetup` checks the machine and sets it up; the owner runs both (`cloud/README.md`). All this section says of a host holds for it, except:
- **Nothing of AWS.** It has no instance, region, price or cap, and no `aws` command is run for it. The kernel never starts or stops it, and the cloud cap neither counts it nor holds it back.
- **When it doesn't answer,** new items take this PC's slots, the owner is told once, and the tick asks it again each minute. It's used again as soon as it answers. An item that was running there waits and resumes there, as on an AWS host (**Budgets**).
- **Filled first.** `use: first`, which `hostAdd` writes, fills it before this PC's slots. Merges, the Windows gates and the night checks stay here.
- **Its limits come from its own `cpus` and `memory_gb`,** which `hostSetup` writes: a slot for each 15 GB of memory, and a heavy job at once for each 20 GB and 8 processors, 4 at most. Each job gets processors of its own. `hostAdd` gives it three slots. A fourth is the owner's to add, by the least memory free in the last day, which `wst hosts` shows with its free memory and disk, its load and what runs there; `use` is `off` while `hostSetup` adds it (`cloud/README.md`), so no item takes the slot before it's warm.
- **Messages call it by its name.** A clash's copy is `note-from-build-1.md` or `doc-from-build-1.md`.

**Which slot.** `chooseSlot` tries this machine's letters first, then a host's, which it takes only when:
- the host note has no problem and `use` isn't `off`;
- the hosts' spend is under `cap_usd` until `cap_until` (200 USD to 1/3/2027); at the cap, no cloud slot is chosen and the owner is told once;
- the item isn't co-dev (`honuware_branch`), or the host's `slots` names `server_components` too;
- no finding's replay is in its slot (nor in one of this machine's: a replay swaps the code and the database there);
- the host answers, or `auto_start` lets the kernel start it. When it can't be started (AWS has no spot capacity, say), the item goes to the next free slot, and that host is passed over for 10 minutes.

**They lend their CPUs to this machine's slots** (the **Budgets** row `local_gates_on_hosts`; `lend.ts`): a Linux gate of slots `a` to `e` runs on a host, in a checkout of that slot's own there (`~/wt/ky/a`) with its own build volumes, so it takes no cloud slot, and the next one builds warm: each letter goes to the same host while that one answers, unless that host's queue is full and another host has a lane free (12/26: slots `a` and `c` waited up to 40 minutes behind three video builds on cloud-2, with cloud-1 free). The worktree goes as it stands, uncommitted changes included, and the result is recorded here as always. A stopped host isn't started for it. When no host answers, the cap is reached, or the host is lost during the gate, the gate runs in this machine's queue. Replays, Windows gates and night checks stay here.

An item keeps its slot until `For you` (**Priority**). The merge always runs here, in the merges' slot. Where a repo has cloud slots on a host that isn't off (`use: off`) and three or more here, the last free one here is kept for a merge too (the owner, 12/24): nothing else starts in it.

**The map.** Each folder here has its place on the host: the vault's parent is `<root>/Obsidian`, the state folder `<root>/wst-state`, `wt` is `<root>/wt`, and `workstation_tools` is `<root>/workstation_tools`. Prompts, arguments, `stream.json` and gate scripts are filled with the host's paths (`{tools}` among them); what comes back is mapped again.

**What runs where.**
- Here: the kernel, the closers, the validator, the judges, the merge, the push. The slot's folder here is its *shadow*: the same branch, fetched from the host.
- There: `claude -p` in the slot's clone (`remote.ts session`), its gates' and replays' `sh` blocks through the host's own queue (a replay falls back to this machine only when the host doesn't answer), the walkthrough's server and browser.
- Every `wst` call there comes back here through the ssh connection's reverse forward (`forward.ts`). Before each, the kernel brings back the commits (compare-and-swap on the branch), the run folder, the media and the item's note and plan doc (a three-way merge). A host has one copy of a plan doc for all its sessions, so the doc's starting copy is kept per host (`cloud\docs` in the state folder), and a dispatch to a host where another session works from that doc merges it instead of sending it over. The notes of the items in `depends_on` go down at dispatch too, as they are then (not one whose own session is running there); any other item's note on a host is an old copy. In co-dev the host's `wt/hw/<letter>` is put on the item's honuware branch at dispatch, its gates build with it, and any honuware branch the session makes or moves comes back the same way. A clash, or a branch that moved here, writes nothing and blocks the item, keeping the host's copy as `note-from-cloud.md` or `doc-from-cloud.md` in the run's `sync` folder.
- The Claude token goes in the session's stdin, never to the host's disk. The host never holds Git credentials: this machine pushes and fetches over ssh.

**Budgets.** A gate run lost with the host isn't counted. A host that stops answering mid-session leaves the stage running (`end.json`'s `host_lost`); the tick tries it at once, then every 10 minutes (each stage by its own timer), starting the host when it's stopped (under the cap, with `auto_start`), and resumes it once the host answers. Back without the slot's clone (the instance was replaced), the stage starts again as a new attempt, from the commit fetched at its last `wst` call. A gate with only a `bat` block is refused on a cloud slot; its `#### name` needs a second, `sh` block. Walkthrough screenshots there are compared with `Baselines-linux\`.
- **A dropped connection** (ssh's 255, or a time-out) gets one more try for every call that reads or writes files there; twice is the host not answering. When that happens while a stage's files go down at dispatch, nothing ran, so no attempt counts: the slot is given back and the stage waits for a slot again. When it happens to a closer's own `git status` there, the closer is refused with no attempt counted, and the session calls it again. A closer that comes back after its item has gone on to another run writes nothing.
- **A stage whose session never started** (its dispatch was killed after it wrote the item, before `session.json`): after 15 minutes the tick gives back its slot and puts it back in line, with no attempt counted. On 12/22 a dispatch killed so held slot `f` for 40 minutes with nothing running.
- **A session that stopped at its turn or spend cap** but waits for something it left running in the background (a UI server): after 5 minutes the tick ends it with what it started, and it counts one attempt, as **Budgets** says. One with a gate in the build queue is left until the gate ends; a cloud slot's session is left alone. On 12/31 three tweaks sessions waited so for 38, 102 and 83 minutes.

## Folders

The tick keeps each item note in the folder its properties say, and its line in `Work items.md` in step: once before it sends and collects the batches, which can take minutes, and once after. A stage's dispatch moves its item's note to `Active\` itself, before its prompt names the note and a cloud host gets it. A crash part-way leaves a mismatch the next tick puts right.

| Status | Folder |
|---|---|
| queued | `Queued\` |
| active, waiting-options, waiting-batch, option-ready; blocked with a branch, until the checkup has looked at it | `Active\` |
| blocked without a branch, until then | `Queued\` |
| blocked, whatever its reason: the checkup's or the main session's to clear (the owner, 12/24) | as above for six hours after it blocked, then `For you\`; red CI at once |
| for-you, waiting-decision, waiting-choice | `For you\` |
| completed, rejected, dropped | `Completed\{yyyy}\{MM}\{dd}\`, by `completed_on`; without one (a dropped item), the day it was filed |
| chosen, not-chosen (an item's options, once one is picked) | `Options\` |

Comparison notes go in `For you\` while open, and to `Completed\{yyyy}\{MM}\{dd}\` once chosen. Media never moves: `media\{item}\run-{n}\`, embedded by its path from the vault's top.

A filed issue is in `Filed\` until its work item is made, in `Started\` while that's worked on (each is its work item's plan doc, `state.md` § Filed issue note), then beside the finished item in `Completed\`. The `Filed` view lists the first two.

Checking notes (D18), which the tick doesn't move:
- `Findings\`: one note per finding, kept for good (`templates\sections\finding-note.md`); its status says where it is, and the `Findings` view lists them.
- `Gaps.md` at the vault's top: the one note of missing features (`templates\sections\gap-note.md`).
- `Night reports\{yyyy-MM-dd}.md`: one note a night, a line for each night check (`templates\sections\night-report.md`).
- `Proposed rules.md` at the vault's top (`Proposed rules.md` in this folder is its starting copy).
- `Baselines\`: the screenshot baselines and `seen.md`, in the media folder (D18 §1c).
- Replay scripts: `media\{item}\breakit\` for an item's, `media\explore\{date}\` for an explore run's.

## The tick

Every minute from Task Scheduler, at log-on and after (`skills\register-tick`). Each run:

1. **Is there anything to do?** In code, at no token cost. Yes when any of these changed since the last tick (a fingerprint in `Status.md`): a slot is free and an item is `queued` or has `stage_state: pending`; a session's process ended; a property the owner writes (`signed_off`, `priority`, `status`, `depends_on`), a tweak line or a comparison note's tick changed; an item's `not_before` passed; a base branch moved. If none, it does only steps 3 to 5 and exits.
2. **Start the dispatcher session** (`prompts\dispatcher.md`), unless one is running or the usage limit is in force.
2a. **Batches and the credit** (D18; no session). The batches go in a process of their own, `wst batches`, one at a time: the tick starts it and goes on, as sending one batch of screenshots can take minutes. It sends what is due, collects every open batch that is due (every ten minutes), writes each answer where **Batch requests** says, and moves each waiting stage on when all its batches are in; resends a batch not back in 24 hours; adds each result's cost to its share; at the day's first tick, works out each share's allowance and the step (**The credit**, P2 and P3); and makes the night's explore item when its conditions hold (**Explore**).
   The review website, when one is set up, is asked the same way, by `wst reviewSite` (**The review website**).
2b. **The hourly checkup** (`core\src\checkup.ts`, 12/16/2026). Once an hour, in code and at no token cost: is an item `blocked`, has a running stage written nothing for two hours, is an item waiting on a batch that can't be sent or read, or that isn't out at all (two hours), or has the queue stopped (work due, nothing running, nothing started in an hour)? Trouble no checkup has looked at starts one `checkup` session (`prompts\checkup.md`). Work that still isn't moving an hour later is looked at again, three times in all; then the owner is told. It may put a blocked item back (`wst putBack`, three times an item), and fix the workflow itself in its own worktree (`wt\tools\checkup`); `wst mergeCheckup` makes a fix live once `tools-item` (Linux) has passed on it, and refuses one that touches the guard, the settings, the credit, the push, the scenarios or the checkup's own limits. It never signs off, pushes, or changes an item's code. Its report goes to the vault's `Checkups.md`. Nothing starts while paused, at the usage limit, or while a new Claude Code version waits for its safety scenarios.
3. **Folders and the master list** follow the notes (**Folders**).
4. **Notifications:** sends what's due, holds in quiet hours; at the first tick from 9 AM, starts the summary session; after a restart or a gap of 30 minutes with work waiting, one "Back after a restart: resumed {n} stage(s)."
5. **Once a day:** the media clean-up (below), and run records older than 90 days removed (failures kept).

The task runs `wst tick --quiet` through `conhost.exe --headless`, so no window opens. The owner's controls:
- `wst pause` and `wst resume` set `Status.md`'s `paused` (nothing new starts; running stages finish);
- `wst tick --dry-run` says what the tick and the dispatcher would do, and changes nothing (the dispatcher session runs with `--dry-run`: `dispatchAgent` and `requeue` answer what they would do without doing it).

## Usage limit

A `StopFailure` hook records a usage limit in `Status.md`'s `usage_limit_until`: the reset time in its message ("resets 3pm", "reset at 3:30 PM"), as the next such time; or an hour after, when the message has none. Until then nothing starts or resumes, and the `Queue` view says so. Whichever limit it is (five-hour or weekly), the same applies.

## Media clean-up

Once a day: an item completed (`completed_on`) 30 or more days ago loses its screenshots and recordings (`media\{item}\run-*\` files other than the walkthrough script), and each embed in its note becomes "Screenshots and recording removed on {M/d/yyyy}." The walkthrough script (`media\{item}\walkthrough.mjs`) stays. A note that's for-you or waiting is never touched. Deleting is the kernel's, never a session's.

## Run records

Each session's run folder, `%LOCALAPPDATA%\workstation_tools\runs\{yyyy-MM-dd}\{item_slug}-{stage}-{n}\`, outside the vault (the records hold code and command output, and the vault is on GitHub):

- `prompt.md`: the prompt exactly as sent;
- `command.json`: the command line, settings file, model's full ID, Claude Code's version, `HEAD` before;
- `session.jsonl`: `--output-format stream-json --verbose`, every message and tool call;
- `hooks.jsonl`: the guard's verdicts and every hook call;
- `wst.jsonl`: every `wst` command, what was passed and what came back;
- `verdicts.jsonl`: the validator's and the judge's verdicts;
- `doc-edits.jsonl`: each edit to the plan doc recorded as not the stage's (below);
- `end.json`: `HEAD` after, the exit reason, turns and spend.

Kept 90 days; a failed or blocked one is kept until the owner removes it.

**An edit to a plan doc while its items run** (12/21/2026). The validator holds each stage to its own phase by comparing the doc with `start-doc.md`, the copy taken when the stage started (D5). So an edit by the owner, or by his own Claude session, elsewhere in the doc would stop the next closer of every stage running on it. To prevent that: copy the doc before editing, edit, then `wst recordDocEdit --doc "<the plan doc>" --before "<the copy>" --reason "<what changed>"`. Each running stage on the doc gets the edit in its starting copy, outside its own phase only, so it is still held to that phase. A stage that had already changed the doc outside its phase before the edit (the copy shows it) keeps its starting copy, and its closer judges that. A session the kernel started can't run it.

## Placeholders

What `sessions` fills into a prompt. A placeholder with no value is an error, so a prompt never runs with a hole in it.

| Placeholder | From |
|---|---|
| `{item}` | the item note's name |
| `{note}` | the item note's full path |
| `{doc}`, `{phase}` | the item's `doc` and `phase` |
| `{repo}`, `{repo_folder}`, `{main}` | the repo note: name, `folder`, `main_branch` |
| `{project_short}` | the project note's `short_name` |
| `{slot}`, `{folder}` | the slot, and the item repo's worktree in it |
| `{branch}`, `{base}`, `{base_commit}` | the item's |
| `{base_now}` | the base branch's tip now (restack) |
| `{honuware_branch}`, `{honuware_folder}` | co-dev: the branch of the library the repo builds on (the note with `library: true` and the repo in its `used_by`), and the slot's worktree of it, or empty |
| `{library}`, `{library_pin}`, `{library_pin_files}` | the library the repo builds on, and its note's `pin_pattern` and `pin_files` (the lines that say which commit of it the app builds with, and the files they're in), or `none` |
| `{gates}` | the repo note's group (`gates`), or "none: its own tests" |
| `{gate_runs_limit}` | the `gate_runs` budget (**Budgets**), so a prompt never names a limit of its own |
| `{stack_line}` | the build stage: empty when `{base}` is `{main}`; otherwise ", which is **{base item}**'s branch: it isn't merged yet, so build on it as it is" |
| `{later_items}` | the build stage: the items that build the rest of the same phase in another repo after this one (same `doc` and `phase`, or split off this item with a plan of its own; not finished, depending on this item), a line each, or `none` |
| `{migrations}` | the repo note's `migrations` file (`none: the repo has no migrations` when it names none) |
| `{database}`, `{server_port}`, `{ng_serve_port}` | the slot's walkthrough database and ports (**Slots and ports**) |
| `{server_program}`, `{database_helper}`, `{scheduler_program}`, `{ui_folder}` | the repo note's |
| `{setup}`, `{make_database}`, `{start}`, `{stop}`, `{server_log}`, `{test_helper}`, `{build_app}` | the repo note's command of that name, with the `{tools}` and `{folder}` in it filled in; one the note hasn't got reads `none: the repo's note names no …` |
| `{host}` | the repo note's `host` (`GitHub` or `GitLab`) |
| `{troubles}`, `{fix_folder}`, `{fix_branch}`, `{put_backs}` | the checkup: what the tick found wrong, its worktree and branch of `workstation_tools`, and how often it may put one item back |
| `{owner}` | `name` in `owner.config`: what the prompts call the person whose system this is |
| `{repos}` | `folders.repos` in `owner.config`, with its last separator |
| `{name}`, `{priority}` | the planner: the work item name and priority the owner gave |
| `{later_check}` | the judge: at a criterion's second check in a stage, what the first named; from the third, where to look; else nothing |
| `{criterion}`, `{rule}`, `{evidence}` | the judge: the criterion's text, the rule it checks (or "none"), and the evidence files' paths |
| `{vault}` | the work vault's folder |
| `{workflow}` | the workflow folder (`workstation_tools\workflow`): where a prompt's `templates\…`, `prompts\…`, `settings\…`, `guard.md` and `Workflow.md` are |
| `{tools}` | the `workstation_tools` folder (on a cloud slot, the host's copy) |
| `{run}` | the session's run folder |
| `{option_of}`, `{option}`, `{option_text}`, `{question}` | an option item's |
| `{options}` | the compare stage: each option's letter, item and run folder |
| `{chosen}` | the choose stage: the letter the owner ticked |
| `{merge_commit}`, `{pushed_commit}` | the ci stage's |
| `{batch_items}` | `merge-batch`: the merge batch's items in merge order, one numbered line each: its name, branch, note and plan doc with its phase (or none), and whether step 2a applies to it (**Pushing**, *Merge batches*) |
| `{now}` | the time, `M/d/yyyy h:mm tt` |
| `{model_name}` | the stage's model as a commit names it: `Claude Sonnet 5.6` |
| `{persona}`, `{persona_text}` | `breakit`, `explore`: the persona's number, and its section of `Personas.md` |
| `{start_data}` | `explore`: `blank` or `lived-in`, from the persona's *Starts from* (`Status.md`'s `explore_start_data` for *both*) |
| `{lived_in_data}` | the repo note's `lived_in_data` command, or empty |
| `{mailpit_port}`, `{mailpit_web_port}`, `{slot_ports}` | the slot's Mailpit ports, and every port of the slot's (`server_port`, `ng_serve_port`, `walkthrough_port`, the Mailpit two) joined with a vertical bar (for a pattern): what the hostile guard rules fill in (`guard.md`) |
| `{surface}` | `breakit`, `triage`: the text of `{run}\surface.md`, the pages, endpoints and emails the diff changes |
| `{touches}` | `triage`: the item's Touches line |
| `{findings_items_tonight}` | `triage`: the work items made from findings tonight (`Status.md`'s `findings_items_tonight`), out of the night cap |
| `{studio_name}` | `words`, `platform-text`: the studio's name from its Studio Settings, as the run's database holds it |
| `{haiku_findings}` | `screenshot-sonnet`: what Haiku found on the capture, in its answer's form |
| `{plan_text}` | `breakit`, `design`, `triage`: phase `{phase}`'s text in `{doc}`, from its heading to the next at its level |
| `{finding}`, `{finding_text}`, `{finding_file}` | a finding's note name, its text, and the file the kernel wrote it to (`{run}\finding.md`) |
| `{open_findings}` | `triage`: the open findings on the same page, with their fingerprints |
| `{fix_base}`, `{fix_commits}` | `breakit-review`: the commit before the break-it fix started, and the range `{fix_base}..HEAD` |
| `{defects}` | `design-fix`: the defects in `## Design`, each with its rule and step |
| `{step}`, `{step_text}`, `{expect}`, `{script_findings}` | the screenshot prompts: a step's id, its text, its Expect line, and what the scripts found on it |
| `{capture}`, `{marks}`, `{size}`, `{engine}` | the screenshot prompts: the image, the numbered boxes drawn on it (element number, role, name), its width and its engine |
| `{frames}`, `{page_texts}` | the `frames` and `words` prompts: the frames after a click, and the visible text of each changed page and email |
| `{contact_sheets}`, `{review_findings}` | `design`: the contact sheet of each changed step (phones, then wider screens), and §1b's findings for those steps |
| `{design_rules}`, `{house_rules}`, `{proposed_decided}` | `design`, `opportunities`: the text of `Design rules.md`, the house rules list, and the accepted and declined parts of `Proposed rules.md` |
| `{entries}` | `opportunities`: the item note's *Opportunities for improvement* entries |
| `{texts_both}` | `platform-text`: the text that was identical on both studios' pages, listed per page |
