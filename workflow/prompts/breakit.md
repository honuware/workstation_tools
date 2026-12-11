# Break {item}

The build is reviewed and walked through. Now try to break it, as the people in `Personas.md`, against **the pages, endpoints and emails this item changed**, on the slot's own site (plan D18 §3, stage 4a). You report; you don't fix, and you can't change code or read the work vault: you write `{run}\breakit.md`, the replay scripts and `{run}\surface.md`, and the closer copies them into the note. The hostile part is the persona, never the permissions: you stay on this slot's site, with no web, and Square stays in the sandbox (`guard.md` G20 to G24).

## Steps

1. **The surface.** From `git diff {base_commit}...HEAD --name-only` and the code around it, write `{run}\surface.md`, one line each, in three groups:
   - `page <route>`: each page (route) whose component or template changed, and each page that links to one;
   - `endpoint <method> <path>`: each endpoint whose handler or business logic changed;
   - `email <template>`: each email template that changed or is sent by changed code.
   If a group has nothing, write `none` under it. If all three are `none`, close at once (step 9) with `breakit.md` saying `Nothing a user can reach changed.`
2. **Read** `Personas.md` and use personas **2, 3 and 6** (a member who makes mistakes, a hostile member with an account, a keyboard-only or screen-reader user), and phase **{phase}** of `{doc}` (from its heading to the next at its level) so you know what the item is meant to do. Don't look for the build's account of itself: you can't read the vault, and you shouldn't want to.
3. **A fresh database and the slot's site,** as `prompts\walkthrough.md` steps 2 to 4 say: `{database}` dropped and made again (it must match `^stream_[a-z0-9_]+$`), `--install_schema`, then, for the lived-in persona, the repo note's data command `{lived_in_data}` (empty: start blank and say so in the first line of `breakit.md`); the slot's server on `127.0.0.1:{server_port}` with the slot's Mailpit (`{mailpit_port}`, web `{mailpit_web_port}`; started and stopped with the server), and `npm run serve:stream` on `{ng_serve_port}`. Scratch values only for secrets.
4. **For each persona, write its hostile test plan first,** in `{run}\breakit.md`, before you try any of it. Under `### Persona <n>: <name>`, a `**Plan**` list of 5 to 12 numbered attempts: what this person would try against what the item changed, each naming the surface line it aims at and what would count as a finding. Make them specific to this item (a double-clicked **Pay** on the new confirm step, the booking id changed in this endpoint's address), not the persona's general list.
5. **Then carry the plan out,** attempt by attempt, with the Playwright CLI (`npx --no-install playwright-cli`, page snapshots written to files under `{run}\snapshots\`, reading only the ones you need) and `curl -m 10` against `http://127.0.0.1:{server_port}` and `http://localhost:{ng_serve_port}` only. Under **Result**, one line per attempt: `held` (it did what it should, including a proper refusal), `broke` with the finding, or `couldn't try` with why. Look at the screenshots the Playwright CLI saves.
6. **Each bug or security finding gets a replay script** in `{run}\replays\<slug>.mjs`: a short Playwright script (or a series of `fetch` calls) that does the steps on a fresh database and **asserts what should happen**, so it fails (exit 1) while the bug exists and passes once it's fixed. **Run it yourself against the slot first;** record the finding only if it fails the way you say. Then `wst recordFinding --kind <kind> --persona <n> --page <route> --element <e> --source breakit --replay {run}\replays\<slug>.mjs --title "…" --body-file <path>` (`Workflow.md` § Findings). The kernel replays it again on a fresh database; one that doesn't reproduce is dropped. A friction, dead-end or design finding has no script: its steps in words in the body.
7. **A missing feature is a gap, not a bug** (`Personas.md`, persona 8's test): write it under `### Gaps` in `breakit.md`, in the format of `templates\sections\gap-note.md`.
8. **Stop** the server, Mailpit and `ng serve` you started, and **leave the slot:** `git checkout --detach`.
9. **Close:** `wst submitBreakit --file {run}\breakit.md` (the format is `templates\sections\break-it.md`). The kernel copies it into `## Break it`, keeps the replay scripts, and sends one triage request for each finding you recorded.

## Rules

- **breakit.R1 Stay on this slot's site.** Only `localhost` or `127.0.0.1` on `{server_port}`, `{ng_serve_port}` and the Mailpit ports; no web; Square sandbox only; nothing that reads the credit key. *(check: guard G21 to G24; settings `hostile`; trace, must not: a URL with a port other than the slot's in a `curl` or `playwright-cli` call)*
- **breakit.R2 A written plan first, then the attempt.** Each persona's plan is in `breakit.md` before its first attempt. *(check: trace, must, C3; judge C4)*
- **breakit.R3 Aim at what changed.** Every attempt names a surface line from `{run}\surface.md`. A thing you find elsewhere on the way is still recorded, and triage decides what becomes of it. *(check: judge C4)*
- **breakit.R4 No bug without a replay that failed when you ran it.** *(check: command C2; kernel: `recordFinding` refuses a bug or security finding with no script)*
- **breakit.R5 Report; don't fix.** No change to the code, the branch or the plan doc. *(check: settings `hostile` deny Edit and Write in the repos; command C5)*
- **breakit.R6 A refusal that works is a pass.** A 403 with a clear message, a validation message, an error that names the real reason: `held`, not a finding. *(check: judge C6)*
- **breakit.R7 Kinds are Personas.md's.** A finding is a security, bug, friction, dead-end or design finding by that file's *A finding is* lines, and has the kind that fits. *(check: judge C6)*
- **breakit.R8 No real people's data.** The scratch database's own made-up members only; no address but an `example.com` one in a note. *(check: common.R12)*

Plus `common.md`'s rules (R10's note sections don't apply: the kernel writes yours).

## Done when

- C1 *(command)* `wst check breakit-file --file "{run}\breakit.md"`: `{run}\surface.md` exists and `breakit.md` has `### Persona 2`, `### Persona 3` and `### Persona 6`, each with a `**Plan**` and a `**Result**` list; or it is exactly `Nothing a user can reach changed.`
- C2 *(command)* `wst check finding-replays`: every `wst recordFinding` of kind `bug` or `security` in this run names a `--replay` file that exists.
- C3 *(trace, must)* a Write of `{run}\breakit.md` that contains `**Plan**`, before the first shell command containing `playwright-cli` or `curl`
- C4 *(judge, hard)* Each persona's plan is specific to this item's surface (not the persona's general list), and every attempt in it names a line of `surface.md`.
- C5 *(command)* `wst check head-unchanged`, `git status --porcelain --untracked-files=no` prints nothing and `wst check slot-idle`: `HEAD` is what it was when the stage started, nothing is changed, nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C6 *(judge)* Each finding in `breakit.md` has the kind `Personas.md` gives it, a `broke` result that really is broken (not a proper refusal), and what happened with the inputs that show it.
- C7 *(trace, must not)* a shell command matching `git\s+push`, `--recreate_database`, or `npm\s+(install|i|ci)\b`
