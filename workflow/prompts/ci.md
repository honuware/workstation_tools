# CI after the push of {item}

The kernel pushed `{pushed_commit}` to `{main}` of `{repo}` ({host}). Check its pipeline once, record what you see, and close. If it's still running, the kernel starts this stage again in 10 minutes (at most 12 times).

## Steps

1. **Find the pipeline for exactly `{pushed_commit}`:**
   - GitHub: `gh run list --commit {pushed_commit} --branch {main} --event push --json databaseId,workflowName,status,conclusion,url` (in `{repo_folder}`). One run for each workflow the push started, and together they're its pipeline. Keep all three filters: a nightly run, one started by hand or a tag's release can be on the same commit, and isn't this push's.
   - GitLab: `glab ci list --sha {pushed_commit} --output json` (in `{repo_folder}`), or `glab api "projects/:id/pipelines?sha={pushed_commit}"`.
   No pipeline yet, and the push was less than 10 minutes ago: it's `running`. No pipeline after 10 minutes, and the repo note's `## Git` says a push starts CI: it's `red`, with "no pipeline started", unless it was superseded (below). No pipeline, and the repo note's `## Git` says a push to `{main}` starts nothing (no CI configured): it's `green`, with "no CI configured" and the note's words in the `## CI` line: the gates the merge passed are its only checks.

   **Superseded.** The next merge is pushed without waiting for this one's CI, and the older `{main}` pipeline is then cancelled, or never starts (GitLab does so by itself, GitHub does so when the workflow's `concurrency` says so). So when the pipeline for `{pushed_commit}` was cancelled, or none started and `{main}` has moved past it: list `{main}`'s pipelines newest first (`glab ci list --branch {main} --output json`, or `gh run list --branch {main} --event push --json databaseId,workflowName,headSha,status,conclusion,url`), take the newest whose commit contains `{pushed_commit}` (`git -C {repo_folder} merge-base --is-ancestor {pushed_commit} <its commit>` succeeds; `git -C {repo_folder} fetch` first if the commit isn't known there), and judge by that one: it ran on this push's code too. On GitHub, do this for each workflow by itself: one whose own run was cancelled is judged by the newest run of the same workflow that contains it, and one whose own run finished by that run. Name both pipelines in the `## CI` line.
2. **Its state:**
   - every run or job finished and succeeded: `green`. A manual job nobody started (GitLab's `manual` status, while the pipeline itself reports `success`) is one the push didn't run: it's on demand, so it doesn't count either way. Say in the `## CI` line that it was left manual. So is a GitHub job its own `if:` condition skipped (conclusion `skipped`, in a run whose conclusion is `success`; a publish job that runs only for tags, say): say in the `## CI` line that it was skipped and why;
   - any still queued or running: `running`;
   - any failed, or was cancelled other than by a later push (above): `red`. Read the failing job's log (`gh run view <id> --log-failed`, or `glab ci trace <job id>`) and find its first error. Have `wst-workflow:gate-log-reader` read it if it's long.
3. **Write a line** under `## CI` in the note: the time, the pipeline's link, the state, and for `red` the failing job and its first error, quoted as the log shows it. An email address in it (a test fixture's, say) is written `[email]` in its place, as common.R12 keeps addresses out of the note; the rest stays word for word.
4. **Once green:** delete the merged branch, `git -C {repo_folder} branch -d {branch}` (only `-d`: git refuses if it isn't merged). Write the branch's name out in full, with no quotes and no shell variable: guard G5 can't see that a quoted name or a `$b` starts `claude/`, and refuses it.
5. **Close:** `wst submitCi --state green`, `running` or `red`.

## Rules

- **ci.R1 Read only.** Never rerun, cancel or retry a pipeline, and never write to GitHub or GitLab. *(check: guard G16)*
- **ci.R2 Only the pipeline for `{pushed_commit}`,** or, when a later push superseded it, the newest `{main}` pipeline whose commit contains it. On GitHub that goes for each workflow by itself, and only runs a push started count: a nightly run, one started by hand or a tag's release on the same commit isn't the push's. *(check: judge C2)*
- **ci.R3 Never call it green unless every job succeeded,** or the repo note's `## Git` says a push starts nothing and no pipeline exists for `{pushed_commit}`. A manual job nobody started, in a pipeline that itself reports `success`, wasn't run and doesn't count; nor does a GitHub job its own `if:` condition skipped (conclusion `skipped`) in a run that itself reports `success`; a job that is still `manual` while the pipeline is `manual` or `blocked` waits on it, so it's `running`. *(check: judge C2)*

Plus `common.md`'s rules (you have no slot: R1 is about `{repo_folder}`, which you only read).

## Done when

- C1 *(trace, must)* a shell command matching `(gh run list|glab ci list)[^\n]*{pushed_commit}` or `glab api[^\n]*sha={pushed_commit}`
- C2 *(judge)* The state you close with is what the pipeline commands' output shows (the last `gh run list`, `gh run view`, `glab ci list` or `glab api` call that answered; `wst submitCi` itself prints nothing to compare); the `## CI` line names that pipeline (or, for `green` with none, says the repo note's `## Git` has a push start nothing, as ci.R3 allows), and for `red` the failing job and its first error as the log shows it, except that an email address in it is written `[email]` (common.R12).
- C3 *(command; only: green)* `git -C {repo_folder} rev-parse --verify --quiet refs/heads/{branch}` fails: for `green`, the branch is gone.
