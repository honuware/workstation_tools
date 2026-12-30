# workflow

The Markdown that runs the work streams (plan D17: *Markdown decides and does; code only refuses and counts*). Agents follow these files; the TypeScript kernel (`core\`, Phases 7 to 10) reads a few of them and refuses what they forbid.

Until Phase 10 switches over, the PowerShell in this repo still runs everything, and nothing here is wired to it. These files are the specification the kernel and the prompts are checked against.

## What's here

| File | Read by | What it is |
|---|---|---|
| `Workflow.md` | the kernel; every prompt | Stages, models, caps, closers, transitions and what each tells the owner, budgets, priority, quiet hours, branch names, slots, folders |
| `state.md` | the kernel; the dispatcher | Every property of a work item, project, repo, slot and `Status.md`: who owns it, its values |
| `guard.md` | the kernel's `guard` | The forbidden commands, as a table |
| `settings\*.json` | `claude -p --settings` | One file per kind of stage: its deny rules (the hooks are the plugin's, the same for every stage) |
| `rules\guard.md`, `rules\state.md`, `rules\settings\*.json` | the same, in place of the three above, once `owner.config` says `"rules": "general"` | The rules for any owner. What is one owner's own is a placeholder, filled from `owner.config`'s `never_touch` and `folders` (`core\src\protect.ts`). **A change to a rule goes in both copies** while both are in use: the tests compare them |
| `hooks\hooks.json` | Claude Code, through the plugin | The guard (`PreToolUse` on `Bash` and `PowerShell`), the validator (`Stop`), the usage-limit catch (`StopFailure`) |
| `prompts\common.md` | every stage session | The rules every stage follows |
| `prompts\<stage>.md` | the stage's session | One per stage in `Workflow.md` |
| `prompts\dispatcher.md` | the dispatcher session | Choosing what runs |
| `prompts\breakit.md`, `explore.md`, `breakit-fix.md`, `breakit-review.md`, `design-fix.md` | their sessions | The checking stages: hostile test plan then attempt; explore as one persona; the fixes and the fix's review |
| `prompts\triage.md`, `screenshot-haiku.md`, `screenshot-sonnet.md`, `frames.md`, `words.md`, `design.md`, `opportunities.md`, `platform-text.md` | Message Batches requests | One question in, one answer out, no tools; fixed instructions first (`Workflow.md` § Batch requests) |
| `Design rules.md`, `Personas.md`, `Proposed rules.md` | the design, break-it, explore and sorting requests | The owner edits these; a change reruns scenarios 14 and 18 |
| `prompts\checkup.md` | the hourly checkup's session | Finding out why work stopped, and putting it right |
| `prompts\plan-to-tasks.md`, `judge.md`, `summary.md` | their sessions | Touches line to work items; the judge; the 9 AM summary |
| `agents\*.md` | stages, as subagents | `gate-log-reader`, `hot-file-merge-check`, `decision-options`, `touches-line` |
| `skills\*\SKILL.md` | you or a session | Runbooks: `new-slot`, `register-tick`, `check-repo-notes`, `explain` |
| `templates\Work item.md`, `templates\sections\*.md` | `wst createTask`; stages | The note template, and the exact format of each section a stage writes |
| `views\*.base` | Obsidian | `Queue`, `For you`, `Completed`, `Findings`: Bases views in place of code that writes lists |
| `evals\` | `wst eval` | The workflow scenarios |
| `PORTING.md` | Phases 7 to 10 | Every PowerShell function and test, and what replaces it |
| `.claude-plugin\plugin.json` | Claude Code | Makes this folder the plugin `wst-workflow`: the agents, skills and hooks (6.5) |
| `PLUGIN.md` | Phases 8 and 10 | What the 6.5 trial showed works, and what to do about it |

Gate tables live in each repo note in the work vault (`Repos\<repo>.md`, `## Gates`), not here.

## Conventions every file follows

- **Rules are numbered and say how they're checked.** `build.R3 Never push. (check: guard, trace)`. The check kinds:
  - `guard`: the guard hook refuses the command before it runs (`guard.md`);
  - `kernel`: a `wst` command refuses (the stage change, the claim, the budget);
  - `command`: a shell command in a **Done when** block exits 0;
  - `trace`: a pattern over the session's recorded tool calls must, or must not, appear;
  - `judge`: a separate session reads the rule, the criterion and the evidence, and answers pass or fail.
- **Every prompt ends with a Done when block** of criteria `C1`, `C2`, … each marked *(command)*, *(trace, must)*, *(trace, must not)* or *(judge)*. The validator runs them at the stage's closing command and in the `Stop` hook. A criterion none of these can check is rewritten until one can.
- **Placeholders** in prompts are `{name}`; `sessions` fills them from the item, repo and slot notes before the session starts (`Workflow.md` § Placeholders).
- **Never a raw `<` in Markdown prose:** backtick it, or write `\<`.
