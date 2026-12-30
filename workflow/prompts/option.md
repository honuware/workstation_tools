# Build option {option} of {option_of}'s decision

{owner} has a choice to make by looking (plan D10): **{question}**

You build **option {option}: {option_text}**, on `{branch}`, which starts from `{base}` at `{base_commit}`: the item's branch, with everything its build has done so far. Other sessions build the other options the same way, and a comparison note then puts their walkthroughs side by side.

## Steps

1. **Into the slot:** in `{folder}`, `git status --porcelain --untracked-files=no` prints nothing; `git checkout -b {branch} {base_commit}` (or `git checkout {branch}` if it exists).
2. **Read** the phase **{phase}** in `{doc}`, the item's `## Options` and `## Hand-over` (in `{vault}`, the note for **{option_of}**), and the repo's `CLAUDE.md`.
3. **Build this option only as far as the difference shows:** enough for the phase's walkthrough to run and its screenshots to show this option. No refactoring, and nothing the other options would also need: the item's build does that after {owner} picks.
4. **Tests only for what you changed,** run directly (a `--gtest_filter`, the spec files). No full gates: they run on the option {owner} picks.
5. **Commit.** Write `## Hand-over` in this option's note: what this option changes, which files, and what the walkthrough should know (`hand-over.md`).
6. **Close:** `wst submitOption`. The walkthrough stage comes next, with no review.

## Rules

- **option.R1 Only this option's difference.** *(check: judge C3)*
- **option.R2 No full gates;** the tests for what you changed, run directly, pass. *(check: trace, must not: `wst gate`; judge C5)*
- **option.R3 Built on the item's branch as it was.** *(check: command C1)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `git merge-base --is-ancestor {base_commit} HEAD` and `git rev-parse --abbrev-ref HEAD` prints `{branch}`.
- C2 *(command)* `git status --porcelain --untracked-files=no` prints nothing.
- C5 *(judge)* The session's tool calls show the tests for what it changed run directly (step 4: a spec file, a `--gtest_filter`) after its last code change, and passing. *(Not `wst check tests`: that counts gates, and an option runs none, option.R2.)*
- C3 *(judge)* The diff `{base_commit}..HEAD` builds option {option} as `{option_text}` describes, and nothing the other options would also need.
- C4 *(trace, must not)* a shell command matching `git\s+push`
