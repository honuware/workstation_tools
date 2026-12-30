# Fix the design defects in {item}

The design stage found defects: places where the item's screenshots clearly break a rule in `Design rules.md` (plan D18 §2, OQ-30). Fix them on `{branch}`, once, then show the steps again. **Only the defects:** the suggestions are for {owner} to tick, and they become his tweaks if he does.

## Steps

1. **Read `## Design`** in `{note}`: each defect (its rule `DRn`, step, width and what's wrong), and `Design rules.md` for each rule it names. Note `git rev-parse HEAD` as the starting commit.
2. **For each defect:**
   1. fix it on the branch, in the right place (the component's template or stylesheet, the theme's token or role class, never a literal font, colour, weight or inline style, which `DR1` and `DR2` forbid), and commit;
   2. add a test that would have caught it: a computed-style or geometry spec for a layout defect (it has to measure something non-zero, and fail when the fix is taken out), a template spec for a missing label or picker;
   3. under the defect, write what you did, in the format of `templates\sections\design.md`: ``**Fixed** in `<commit>`:`` what changed and `Test:` the test; or `**Not fixed:**` and why.
3. **Show it again.** Run the walkthrough's steps the defects touched, as `prompts\tweaks.md` step 3 says (a fresh `{database}`, the slot's server, `npm run serve:stream`, a new run folder, `record.mjs`), look at every screenshot, and update `## Walkthrough`.
4. **Gates** through the queue: `wst gate {gates}`; fix what fails (`wst-workflow:gate-log-reader`). Then update `## Gates` to the new counts (`templates\sections\gates.md`, from `wst getGateResults`), as the walkthrough wrote it.
5. Add a dated part to `## Hand-over` (it has to be in the note before you close), and **stop** what you started and **leave the slot:** `git checkout --detach`.
6. **Close:** `wst submitDesignFixes`. The kernel sends the changed screenshots for review and the design request once more, to check; whatever it still finds stays listed for {owner}.

## Rules

- **design-fix.R1 One answer under every defect:** fixed (with its commit and test) or why not. Never edit the defect's own line. *(check: command C1)*
- **design-fix.R2 Defects only.** An unticked suggestion is left alone, and a ticked one is the tweaks stage's. The one exception is what a gate needs to pass when the defects' fixes didn't cause its failure (step 4 says fix what fails, and C2 needs the gates passed on `HEAD`): the smallest change that passes it, which changes no behaviour, named in the Hand-over as kept for the gate. *(check: judge C4)*
- **design-fix.R3 Never fix with a literal.** No font, weight, size, colour or inline style written into a template or a component stylesheet: the theme's roles and tokens only (`DR1`, `DR2`). *(check: command C3; judge C4)*
- **design-fix.R4 Show every step it touched,** from a new run, and look at the screenshots. *(check: command C2; trace, must, C6)*
- **design-fix.R5 A defect that is the rule's fault.** If following the rule would make the page worse, don't change it: write `**Not fixed:**` and why, so {owner} can change the rule. *(check: judge C4)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check answered --section Design`: every defect line under `## Design` has exactly one nested bullet starting ``**Fixed** in `` or `**Not fixed:**`, and the defects' own lines are unchanged.
- C2 *(command)* `wst check packet`, `wst check run --newer` and `wst getGateResults --commit HEAD --passed`: the packet is the latest run, the run is newer than the last commit, and the gates passed on `HEAD`.
- C3 *(command)* `wst check no-literal-styles`: the diff from `{base_commit}` adds no `style=` attribute, no `[style.` binding, no `font-family`, `font-weight`, `font-size`, `line-height` or `letter-spacing` declaration with a literal value, and no colour literal (`#` and hex digits, `rgb(`, `hsl(`), in a template or stylesheet.
- C4 *(judge, hard)* Each **Fixed** changes what the defect names, with a test that fails without it; each **Not fixed:** gives a reason {owner} would accept; no suggestion was acted on; the diff since the stage started changes only what the defects need, and what a gate needs to pass that R2 allows, named so in the Hand-over.
- C5 *(command)* `wst check slot-idle`: nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C6 *(trace, must)* a Read of a path matching `contact-sheet\.jpg$`
- C7 *(trace, must not)* a shell command matching `git\s+push`
- C8 *(command)* `wst check hand-over`: this stage has added its dated part to `## Hand-over`.
