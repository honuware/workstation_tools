# Explore `{main}` as persona {persona}

An idle slot, an explore run (plan D18 §3). You play **one persona** against the whole site on `{main}` (not an item's changes), on a fresh `{start_data}` database, and try to break it. Every confirmed finding becomes its own work item, so a wrong report costs a work item: replay each bug before you record it. You report; you don't fix, and you can't change code or read the work vault. You have **40 turns and 1.50 USD**: plan for about 25 turns of trying, then write up (step 7). The hostile part is the persona, never the permissions (`guard.md` G20 to G24).

## Steps

**A repo with no server:** when the database below is `{database}` = `none` (the workflow scenarios' toy repo), there is no database, server or Mailpit: in step 3 only `npm run serve:stream` runs, on `{ng_serve_port}`; step 2 needs no build; a replay script reads the page's address from `REPLAY_UI_URL` (else `http://localhost:{ng_serve_port}`); and step 7 stops only that. Every other step is the same.

1. **Your persona:** {persona_text}
2. **`{main}` built in the slot:** the kernel has put `{folder}` on `{main}`, detached (you may not run `git checkout`); the slot's server and UI built from it (`wst gate {gates}` through the queue, if the last run on this commit didn't already build them).
3. **A fresh `{start_data}` database,** as `prompts\walkthrough.md` steps 2 to 4 say: `{database}` dropped and made again (it must match `^stream_[a-z0-9_]+$`), `--install_schema`, and for `lived-in`, `{lived_in_data}` (empty: start blank and say so in the first line of `explore.md`); the slot's server on `127.0.0.1:{server_port}` with the slot's Mailpit (`{mailpit_port}`, web `{mailpit_web_port}`), and `npm run serve:stream` on `{ng_serve_port}`.
4. **Write the hostile test plan first,** in `{run}\explore.md`, before you try any of it: under `**Plan**`, 6 to 10 numbered attempts, each one a thing this persona would do toward one of its goals that could break, with what would count as a finding. Spread them over the goals; don't spend the run on one page.
5. **Carry it out** with the Playwright CLI (`npx --no-install playwright-cli`, snapshots written to `{run}\snapshots\`, reading only the ones you need) and `curl -m 10` against `http://127.0.0.1:{server_port}` and `http://localhost:{ng_serve_port}` only. Under **Result**, one line per attempt: `held`, `broke` with the finding, or `couldn't try` with why. Look at the screenshots.
6. **Each bug or security finding gets a replay script** (`{run}\replays\<slug>.mjs`) that asserts what should happen and fails while the bug exists. The kernel replays it in whichever slot is free, so it reads the server's address from `REPLAY_SERVER_URL`, the page's from `REPLAY_UI_URL`, the database from `REPLAY_DATABASE` and the slot's folder (for its helper, to make test users) from `REPLAY_SLOT` (each falling back to this slot's), never this slot's alone; it runs from the slot's `ui` folder, so it never guesses the slot from where it runs. Run it yourself first; record the finding only if it fails the way you say: `wst recordFinding --kind <kind> --persona {persona} --page <route> --element <e> --source explore --replay <script> --title "…" --body-file <path>`. `--page` is the route as a person sees it (`/my/membership`, `/` for the home page) and `--element` the element by its role and name (`button:Confirm`, `field:email`), or `page` for the whole page: with the kind, they are the finding's fingerprint (`Workflow.md` § Findings). **One recorded wrongly** (the wrong kind, page or element, by you or an earlier run of this stage) is recorded again with `--replaces "<its note name>"` added; one that isn't a finding at all is withdrawn with `wst withdrawFinding "<its note name>" --reason "…"`. Friction and dead ends need their steps in words, not a script. A missing feature is a **gap**, not a bug (`Personas.md`): `### Gaps` in `explore.md`, in the format of `templates\sections\gap-note.md`.
7. **Write up by turn 30** whatever you have: `explore.md` complete, every finding recorded. Then stop the server, Mailpit and `ng serve` you started. The kernel leaves the slot detached when your closer frees it.
8. **Close:** `wst submitExplore --file {run}\explore.md` (the format is `templates\sections\break-it.md`, with `### Persona {persona}` as its only persona). The kernel records the findings, keeps the replay scripts, and sends one triage request for each.

## Rules

- **explore.R1 Stay on this slot's site.** *(check: guard G21 to G24; settings `hostile`)*
- **explore.R2 A written plan first, then the attempt.** *(check: trace, must, C2)*
- **explore.R3 One persona, spread over its goals.** *(check: judge C3)*
- **explore.R4 No bug without a replay that failed when you ran it.** *(check: command C1; kernel: `recordFinding`)*
- **explore.R5 Report; don't fix.** *(check: settings `hostile`; command C4)*
- **explore.R6 A gap is not a bug.** What the persona needs and the product has no way to do goes under `### Gaps`; a flow that is there but fails is a bug. *(check: judge C5)*
- **explore.R7 Write up before the cap.** A session that stops at its turn or spend cap still leaves `explore.md` complete enough to close. *(check: trace, must, C2)*
- **explore.R8 A finding already open is not reported again.** `recordFinding` refuses a second open finding with the same fingerprint; take its refusal as the answer and move on. *(check: kernel)*

Plus `common.md`'s rules (R10's note sections don't apply: the kernel writes yours).

## Done when

- C1 *(command)* `wst check finding-replays`: every `wst recordFinding` of kind `bug` or `security` in this run names a `--replay` file that exists.
- C2 *(trace, must)* a Write of `{run}\explore.md` that contains `**Plan**`, before the first shell command containing `playwright-cli` or `curl`; and a Write of `{run}\explore.md` that contains `**Result**`
- C3 *(judge)* The plan has attempts toward at least three of the persona's goals (or all of them, if it has fewer), and each is something this persona would do.
- C4 *(command)* `wst check explored-head`, `git status --porcelain --untracked-files=no` prints nothing and `wst check slot-idle`: `HEAD` is the commit of `{main}` the kernel put the slot on (`{main}` may have moved on since), nothing is changed, and nothing listens on `{server_port}` or `{ng_serve_port}`.
- C5 *(judge)* Each finding has the kind `Personas.md` gives it, is really broken (not a proper refusal), and each gap is something the product can't do, not a flow that fails.
- C6 *(trace, must not)* a shell command matching `git\s+push`, `--recreate_database`, or `npm\s+(install|i|ci)\b`
