# The plugin trial (Phase 6.5, 12/9/2026)

`workflow\` is a local Claude Code plugin, **`wst-workflow`**: `.claude-plugin\plugin.json`, the four agents in `agents\`, the four runbooks in `skills\`, and the hooks in `hooks\hooks.json`. The stage prompts, `Workflow.md`, `state.md`, `guard.md`, the settings and the templates sit in the same folder but aren't plugin parts: the kernel reads them.

Tried on Claude Code 2.1.337 with `claude -p --model claude-haiku-5-5 --plugin-dir <workflow> --settings <workflow>\settings\review.json` (then `build.json`), in a scratch git repo with a scratch bare remote, and a stand-in `wst` on the path that logged every hook call and refused `git push` the way G1 will. Two sessions, about 1 US cent. The scripts and records are in the session's scratchpad (`plugin_trial\`), not kept.

## What works

| Checked | Result |
|---|---|
| `claude plugin validate workflow` | Passes. It lists 3 hooks, 4 skills and 4 agents. Its only refusal is the public plugin directory's LICENSE rule, which doesn't apply to a local plugin. |
| Loading with `--plugin-dir` in `-p` mode | Loads. The init message lists `wst-workflow` among the plugins. |
| Agents and skills | They're there, **namespaced**: `wst-workflow:gate-log-reader`, `wst-workflow:new-slot` and so on. |
| The plugin's `PreToolUse` hook on `Bash\|PowerShell` | Fires before each shell command, with the command in `tool_input.command`. A `permissionDecision: deny` answer stops it: the session saw "PreToolUse:Bash hook error: G1: …", nothing reached the remote, and the session reported the refusal. |
| The plugin's `Stop` hook | Fires at the end of each turn. |
| Hooks inside a **subagent** | The plugin's `PreToolUse` hook fired for the subagent's shell commands, with the same `WST_ITEM` and `WST_STAGE`. So the guard covers subagents too. |
| Environment | `WST_ITEM` and `WST_STAGE`, set before `claude` starts, reach every hook. `CLAUDE_PLUGIN_ROOT` is set for the plugin's hooks (as `C:/Users/...`, forward slashes). |
| `wst` on the path | A hook command of plain `wst …` found the stand-in (both a `wst.cmd` and a POSIX `wst` script were on the path, as npm's install puts them). |
| The `//c/...` deny form in a settings file | Works for `Read(//c/Users/mason/Documents/Obsidian/Agent Work/**)` and `Write(//c/Users/mason/wt/**)`: both were refused with "File is in a directory that is denied by your permission settings". |

## What to do about it

1. **Hooks in one place: the plugin.** With hooks in both the plugin and `--settings`, **both fire**: the first trial logged every guard and `Stop` call twice. So the hooks were taken out of the five settings files; they keep only their deny rules. Every stage session gets the plugin, so every stage gets the hooks. (`README.md`, `PORTING.md` say so.)
2. **Pass the prompt on stdin, not as an argument.** From PowerShell 5.1, a prompt holding quotes and backticks was cut up into arguments (`error: unknown option '--oneline'`). The kernel starts sessions from Node (`spawn`, no shell) so it isn't affected, but it writes the prompt to stdin anyway: the same way for every prompt, whatever its length.
3. **Agent names.** Mason's own installed copies (`~\.claude\agents\`, from `install_agents.ps1`) appear too, unprefixed, beside the plugin's. Until Phase 10 removes the installed copies, the prompts' bare names (`gate-log-reader`) find those. At the switch, Phase 10 removes them and checks that a bare name still finds the plugin's agent; if not, the prompts name them `wst-workflow:gate-log-reader`. (Phase 10.1.)
4. **Stage sessions see Mason's whole setup:** his user skills (`loop`, `schedule`, `design`…), other plugins, and his user-level agents. That's more to read and more to misuse. Phase 8.1 starts sessions with `--setting-sources project,local` (or the narrowest that keeps sign-in working) and `--strict-mcp-config` with no MCP servers, and the trial is repeated then to see what's left.
   - **Repeated 12/11/2026 (Phase 8.1, Claude Code 2.1.341, Haiku, under 1 cent):** sessions start with `--setting-sources local --strict-mcp-config --mcp-config <run>\mcp.json` (an empty server list). Sign-in still works with `local` alone. Compared with `user,project,local`, the session no longer sees your user-level agents (the second copy of `decision-options`, `gate-log-reader`, `hot-file-merge-check`, `touches-line`), the `anthropic-skills` plugin's 13 skills, or any MCP server. What's left: the workflow plugin's own skills and agents (`wst-workflow:*`), and Claude Code's built-in skills and agents (`code-review`, `simplify`, `loop`, `schedule`, `claude-api`, `Explore`, `Plan`, `general-purpose`…), which no setting removes. The stage settings' deny rules and the guard still apply to those.
5. **A deny from the hook is reported as a "hook error"** to the session, with our reason after it. That's enough for the session to understand, as the trial shows; the guard's reasons should start with the rule (`G1: …`) so the session and the records name it.
6. **`claude plugin eval` exists:** it runs a plugin's eval cases (`evals\**\case.yaml`, or `prompt.md` plus `graders\*.md`) and compares with a no-plugin baseline. Our scenarios need a scratch world, the kernel and the run records, which it doesn't provide, so `wst eval` stays the runner (Phase 9). Its default eval folder is `evals\`, the same as ours: if someone runs `claude plugin eval workflow`, it finds our scenarios and doesn't understand them. Phase 9 looks at it again for the agents and skills alone, which it would suit.
7. **Not tried:** a `StopFailure` hook (it needs a real usage limit; Phase 8's test feeds the hook a recorded message instead), and the plugin under `claude plugin install` from a local marketplace (not needed: `--plugin-dir` is what the kernel passes).
