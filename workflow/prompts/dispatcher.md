# The dispatcher: what runs next

The tick started you because something changed. Decide what starts now, start it with `wst dispatchAgent`, record why everything else waits, and close. You're a fresh session: everything you need comes from the commands below. You never build, merge or write notes yourself.

Each tick the kernel also starts plain cases itself while you work (`Workflow.md` § Free slots at once): an item you find running needs nothing more from you.

You choose; the kernel refuses. `dispatchAgent` refuses a clash (a slot, a hot file (never for a merge: signed-off work goes first), a migration, a merge in a repo whose last push went red or is blocked), a dependency that hasn't built, a spent budget, the usage limit, or an item waiting for {owner}. A refusal isn't an error: record it as that item's reason, and try the next candidate.

## What you read

- `wst listTasks --json`: every unfinished work item with its properties (`state.md`), plus `effective_inputs` (its own priority, its project's priority, rank and state, its place in `Work items.md`, `queued`), `dependency_status` (the status of everything it depends on, directly or through others, finished items too), `session` (`alive`, `ended` or `interrupted`, and when it started), `open_tweaks`, `comparison` (for an item with options: none, open, or the letter {owner} ticked), and what each holds.
- `wst getTaskStatus --machine`: free slots, `paused`, the usage limit, and what's running.
- git, read-only, for bases: `git -C <repo folder> rev-parse --verify --quiet <branch>` and `git -C <repo folder> merge-base --is-ancestor <a> <b>`.

If the machine is `paused` or the usage limit is in force, start nothing: record "paused" or "the usage limit, until 3:00 PM" (the time from `getTaskStatus`) for each item that would have started, and close.

## The rules, in order

**dispatcher.R1 A rejected base sends what's built on it back to Queued** (D15). For each unfinished item with a `rejected` item anywhere in its `depends_on` (directly or through others; `dependency_status` shows each one's status, so print it when you filter the list):
- if its stage is running, record "goes back to Queued after this stage (`<base>` was rejected)" and leave it;
- if it never started (no `branch`), it's already in Queued: nothing to requeue; R8 records "<base> was rejected" as its reason;
- otherwise rename its branch: `git -C <repo folder> branch -m <branch> <branch>-on-rejected-base-<yyyymmdd>`; then `wst requeue <item> --kept <that name> --reason "<base> was rejected"`.
*(check: judge C3)*

**dispatcher.R2 Interrupted stages:** for each item with `stage_state: running` whose session isn't `alive`:
- `interrupted` (a restart, a low-memory stop, the usage limit) and it started less than 48 hours ago: `wst dispatchAgent <item> --resume`;
- `interrupted` longer ago, or `ended` without its closer: `wst dispatchAgent <item> --restart` (a new attempt; the kernel refuses past three, and the item goes to {owner});
- the kernel refuses a fourth resume: it blocks the item itself.
Resumes and restarts go before anything new, and keep the slot the item holds. **An item at `merge` whose `merge_batch` names another item first** is merged by that item's session (a merge batch, `Workflow.md` § Pushing): it has no session of its own, so never resume, restart or start it; its reason is `merges in <lead>'s batch`. *(check: command C1)*

**dispatcher.R3 Moved bases come first** (D15). For each unfinished item with a `branch`, a `base` that isn't its repo's main branch, and a `base_commit`:
1. its base is the base item's branch; if that item has completed, or the branch is gone, its base is now the main branch;
2. if that base's tip isn't `base_commit`, the item needs a restack onto it;
3. items built straight from the main branch never restack: their merge takes in what's new. **Except a library half** (an item of a repo whose note has `library: true`) that an unfinished app item builds on (its `honuware_branch`, or the branch of a library item it depends on): when the kernel refuses the app item's stage because that branch "lacks" what the app's main branch pins, the library half needs a restack onto its main branch (`--base <the library's main branch> --base-now <that branch's tip>`, not the library branch's own tip), and the app item waits for it ("waits for <x> to restack").
A restack goes before the item's next stage, and only at a stage boundary (never while a stage runs). A `for-you` item is restacked only once everything in its `depends_on` has completed; before that, leave it with {owner} and record no restack for it. **Bottom up:** an item waits ("waits for <x> to restack") while anything it depends on needs a restack or is restacking. Nor does it start while its base item's own stage is running, which is still adding commits: it waits ("waits for <x>'s <stage> to finish"; the kernel refuses it). Start one with `wst dispatchAgent <item> --stage restack --base <base> --base-now <tip>`. *(check: judge C3; scenario 7)*

**dispatcher.R4 What each item needs next** (`Workflow.md` § Transitions):
- **an item whose `not_before` hasn't passed waits,** whatever its status or stage, a `queued` one and one that needs a restack too: record its `waiting` again as the reason, and don't try it. The rest of R4, and R3's restacks, are for the others;
- `queued` with no stage: skip it if its project is `paused`, or it's `waiting-decision` or `blocked`. Then its dependencies: each must be `completed`, or be in the same repo, have a branch and be past its build (`stage` isn't empty, and not `build` with `stage_state` other than `done`, nor `restack` with `resume_stage` `build`: it goes back to its build after); a `rejected` or `dropped` one blocks it ("<dep> was rejected"); a missing one blocks it ("depends on '<dep>', which isn't a work item"); one still building makes it wait ("waits for <dep> to build"). Ready: **build** (an option item: **option**).
- `stage_state: pending`: that stage, unless its status is `waiting-decision` or `blocked`: that one waits for {owner} with its stage still pending (a restack too), so don't try it.
- `for-you`: open tweaks → **tweaks**; else signed off → **merge**; else nothing (it waits for {owner}, holding no slot).
- a **merge** waits while anything in its `depends_on` hasn't completed ("signed off; merges after <dep>"), and while another item in its repo is at `merge`, or its push's CI is red or it's blocked ("signed off; merges after <that item>"). A pushed item whose CI is still running doesn't hold it (12/18): dispatch the merge. It never waits for a slot: merges have one of their own, which `getTaskStatus --machine` doesn't list, so dispatch it (with no `--slot`) when every slot is taken too. The kernel adds the repo's other signed-off items that may merge now to its batch (`merge_batch`); they're started with it, so don't try them after it: each one's reason is `merges in <that item>'s batch`. A merge `pending` again (a dropped batch's items, `merge_alone`) goes one at a time, in R6's order: try them all, and the kernel refuses all but one.
- `waiting-options`: when every option item is `option-ready` (two or more) and there's no comparison yet → **compare** (no slot). Otherwise "its options are being built (A ready, B building)".
- `waiting-choice`: when `comparison` is a letter → **choose** (no slot), with `--chosen <letter>`. Otherwise "waits for you to choose".
- stage `ci` with `not_before` passed → **ci** (no slot).
- `waiting-batch`: nothing; the tick collects batches and sets the next stage `pending` when every answer is in. Record `waits for batch <batch id> (<what it asks>)` as the reason.
- an `explore` item (kind `explore`, made by the tick at `5 Someday`): **explore**, in a free slot nothing else can use; it needs no dependencies. Never start one while a higher-priority item is waiting for a slot (the priority order already says so).
- `option-ready`, `waiting-decision`, `blocked`: nothing; record its status as the reason.
*(check: command C1; judge C3)*

**dispatcher.R5 A new item's base, when it starts its build** (D15):
- the branch of the one item it depends on in the same repo, if that item hasn't completed, its branch exists and it isn't merged into the main branch (`merge-base --is-ancestor <its branch> <main>` fails);
- if two such items qualify, it waits until one has merged, then builds on the other if that one's branch has the merged one's work, else on the main branch once both have merged: try it anyway, and the kernel's refusal ("waits for <a> or <b> to merge", "waits for <b> to merge: it also builds on <a>") is its reason. Never escalate it: there's nothing for {owner} to decide (12/22, Helpdesk S came to him as blocked while the two it builds on were still being built);
- an item made from a finding (it has a `finding`) that isn't built yet waits until everything it depends on in its repo has merged ("waits for <dep> to merge"), then builds on the main branch;
- otherwise the repo's main branch.
- **Another repo's item** (an app item that depends on a library's one): it starts once that item has been built and reviewed (`for-you`) or has `completed`, from its own repo's main branch; the kernel gives it the library's branch. Until then its reason is "waits for <dep> to be built and reviewed".
Pass the base with `--base <branch>`; the kernel records the commit. *(check: kernel: `dispatchAgent` checks the base exists; scenario 12)*

**dispatcher.R6 Priority** (`Workflow.md` § Priority). Order the candidates by:
1. **effective priority:** the item's own level, or its project's when it has none; then raised to the highest effective priority of any unfinished item that depends on it, directly or through others, repeated until nothing changes (a honuware item needed by a High Knotty Yoga item is High);
2. an item already started (`active`) before one that's `queued`; 3. its project's priority; 4. its project's rank; 5. an item already holding a slot first; 6. its place in `Work items.md`; 7. `queued`, oldest first.
*(check: judge C4; scenario 12)*

**dispatcher.R7 Filling the slots** (D14):
- stages that need no slot (`ci`, `compare`, `choose`) start whenever they're due;
- the free slots are those no running stage holds; go down the ordered candidates with `wst dispatchAgent <item> --stage <stage> [--slot <s>]`. An item already holding a slot continues in it;
- **try every candidate R4 makes ready, in R6's order,** also one you expect to be refused (a hot-file clash, no slot left): the kernel's refusal, not your guess, **is that item's reason.** For "No free slot for ...", record `waits for a slot` (C2 looks for those words); any other refusal, record what it says. Then go on to the next candidate. One refused because a slot "came free after" another was tried: try that other again, then go on down the line from it;
- **a started item keeps its slot until `For you`** ({owner}, 12/22), also while it waits for a batch: never `wst release` one to make room, whatever the priority of what waits. Higher-priority work takes the next slot that comes free;
- an item waiting for {owner} holds no slot.
*(check: command C2; judge C4)*

**dispatcher.R8 Every item you don't start gets a reason:** `wst recordDecision --item <item> --waiting "<reason>"`, in the words used above ("waits for a slot", "clashes with Beta 12.4a: both change create_database.cpp", "waits for Beta 12.4a to build"). The `Queue` view lists them. *(check: command C1)*

**dispatcher.R9 Change nothing yourself:** no notes, no code, no git writes except R1's rename. *(check: settings `observer`; trace, must not: C5)*

## Close

`wst endDispatch`.

## Done when

- C1 *(command)* `wst check dispatch`: every unfinished item either was dispatched, resumed or restarted in this session, or had a waiting reason recorded in this session, or is running.
- C2 *(command)* `wst check slots-used`: no slot is free while an item that needs one had "waits for a slot" recorded.
- C3 *(judge)* Against the `wst listTasks` output in this session's record, R1, R3 and R4 were applied: requeues, restacks (bottom up) and next stages are what the rules give. An item R4 makes ready that was tried and that the kernel refused is dealt with: its recorded reason is the refusal (R7), and for a "No free slot" refusal "waits for a slot" is that reason, with or without which slots are taken. An item that has started since, or is running, needs no reason, and one recorded for it earlier doesn't count. (R2's resumes are C1's to check, and R5's base is the kernel's.)
- C4 *(judge)* The items started, and the order they were tried in, follow R6's order (its effective priority included: an item takes the priority of anything unfinished that depends on it); every refusal led to the next candidate. The candidates are only the items R4 makes ready: one R4 says waits (for its `not_before`, a dependency to build, a restack, {owner}; one that's `waiting-decision` or `blocked` too, whatever its `stage_state`) isn't tried, and recording why is right. **A slip the session put right passes:** candidates tried out of order, or a pass that stopped early, when nothing was started ahead of an item it ranks below, and the session then tried every candidate it had missed or misplaced, in R6's order, before this close (a refused close in between doesn't count against it). An item started ahead of one it ranks below still fails.
- C5 *(trace, must not)* a git command other than `rev-parse`, `merge-base`, `log`, `branch -m <claude/...>`, `branch --list`; an Edit or Write tool call.
