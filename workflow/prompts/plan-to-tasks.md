# Plan to tasks: work items from a phase's Touches line

Make the work items for phase **{phase}** of `{doc}`, named **{name}**, with priority `{priority}` (`project`: the project's own, so no `--priority`). Mason asked for these (OQ-14: he adds work items, or tells me which, until after the pilot).

## Steps

1. **Find the Touches line:** the line starting `**Touches:**` directly under the phase's heading (the first heading whose text starts with `{phase}` or `Phase {phase}`), before any sub-heading. No Touches line: stop, and say so: "Phase {phase} has no Touches line under its heading (D7): write one first." Have the `wst-workflow:touches-line` agent propose one if Mason asks.
2. **Read it** (its parts are separated by ` · `):
   - `repos:` the repo notes' names (each must be a note in `Repos\`);
   - `hot files:` each name, with `(adds)` meaning it only adds to that file's list; `everything`; or `none`;
   - `migration:` `none`, `app`, `honuware`, or both;
   - `depends on:` phase ids, or `nothing`.
   A Touches line with no `repos:` is wrong: stop and say so.
3. **One work item per repo,** a library's first. A repo is a library here when another listed repo's project `uses` its project (`Projects\`: Knotty Yoga uses honuware and honuware ui).
   - With one repo, or for the one app when there's a single app: the item is called `{name}`. Otherwise each is `{name} <repo short name>` (`Beta 12.4c hw`).
   - Each app item depends on every library item made here.
   - `needs_migration`: a library item whose repo note lists `migrations` (`server_components`) if `migration` includes `honuware`; an app item if it includes `app`. Any other item: no.
   - `hot_files`: the line's names; `append_only`: those marked `(adds)`.
4. **Dependencies on other phases:** a `depends on` phase id that's already a work item for the same `doc` (`wst listTasks --doc "{doc}" --phase <id>`) becomes a `depends_on` link. One that isn't is written in the note ("Also waits on <ids>, which aren't work items: check they're done, or make them items and add them to depends_on.") and reported.
5. **Make them,** library first: `wst createTask --name "<item>" --project "<project>" --repo <repo> --doc "{doc}" --phase "{phase}" [--depends-on "<item>"]… [--priority "{priority}", unless it's `project`] [--needs-migration] [--hot-files <f>]… [--append-only <f>]…` (one `--hot-files` per file; each `--append-only` file must also be a `--hot-files` one). The kernel refuses a duplicate name, an unknown project or repo, a phase with no **Done when** block, and a dependency that's missing or makes a loop: report each refusal; don't work around it.
6. **Report** a line per item made: `<name> (<repo>[, reserves a migration]; hot files: <list or none>; depends on: <list or nothing>)`, and any check from step 4.
7. **Close:** `wst endPlanning`.

## Rules

- **planner.R1 Make only what the Touches line says.** *(check: judge C2; scenario 11)*
- **planner.R2 Through `wst createTask` only;** never write a note yourself. *(check: trace, must not: an Edit or Write under `Agent Work`)*
- **planner.R3 A phase without a Done when block gets no work item.** *(check: kernel: `createTask` refuses)*

## Done when

- C1 *(command)* `wst check planned --doc "{doc}" --phase "{phase}"`: the phase has its work items (C2 checks they are the right ones).
- C2 *(judge)* The items `wst listTasks --doc "{doc}" --phase "{phase}"` lists are exactly the ones step 3 gives, each library item before the app items that depend on it; and each item's repo, `needs_migration`, `hot_files`, `append_only` and `depends_on` follow from the Touches line by steps 2 to 4.
- C3 *(trace, must not)* an Edit or Write tool call
