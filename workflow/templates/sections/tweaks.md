# Format: Tweaks (under Anything you'd like different?)

Written by the tweaks stage under `## Anything you'd like different?` in the work-item note: it ticks each of the owner's lines, writes what it did under it, and for a tweak that changed something visible, puts the screens before and after. It must match this format exactly: the validator compares it against the run record.

## Rules

1. The owner's own lines are never reworded. The only change to his line is `- [ ]` becoming `- [x]`.
2. **Every** unticked line gets ticked, done or not: an unticked `- [ ]` anywhere in the section (nested ones too) counts as an open tweak, and the item comes straight back to this stage.
3. Under each ticked line, nested two spaces, first the line saying what was done, starting with one of:
   - ``Done in `<commit>`:`` what changed, and `Test:` with the test, when it changed behaviour;
   - `Not done:` why (and, if it's the owner's call, the same question under `## Decision needed`).
4. Then, only for a tweak that changed what a screen shows, the before-and-after lines, one pair per step it changed, in the order the steps were given:
   - `  - <step>, before (run <b>) and after (run <n>):` then on the next line, four spaces in, the before run's screenshots then the after run's, each `![[media/<item>/run-<k>/<file>|360]]`, separated by single spaces;
   - when the step isn't in the last run before this stage (a new step), or there's no such run: `  - <step>, after (run <n>):` and the after screenshots only.
5. "Before" is the last run made before this stage started, "after" the latest. The tweaks stage runs the walkthrough **once**, after all its tweaks. When it has to run it again (the judge sent it back), "before" stays the same run: never an earlier try of this stage, which has the tweak already. A step that is new in this stage stays new, after only, however many tries it takes. A run made in this stage of the code as it was before it may be "before" too.
   A tweak that changed only what the AI model reads (its instructions, a tool's or field's description, or the data and notes a tool's answer gives the model and no person sees) has no such lines: its `Done in` line says it changes only what the model is told, names the test, and says whether it was tried on the real model. Nor has one that only raises or lowers a limit the real model alone meets (how long its reply may be, set here or by the library version pinned): its `Done in` line says what a person would see change and why no walkthrough can show it, names the test of the limit, and says whether it was tried on the real model. Any other change to a card, a page, a message, what a tool saves, or a report it opens and the rows in it is shown, in a new step if no step shows it.
6. Width is always `|360`. Embeds are vault-relative (`media/…`), never `C:\` paths.
7. He may tick a line himself to say he means it. The kernel unticks it for you when he hasn't signed off, and files it as a follow-up when he has (`Filed: [[…]]` under it; leave that line).
8. The owner's blank `- [ ] ` placeholder line (nothing after the box) is left alone; it isn't a tweak.
9. Never anyone's email address; never a raw `<` outside a code span (`\<`). Commits 7 characters in backticks.

## Example

The owner wrote two tweaks on the packet from run 2:

```markdown
## Anything you'd like different?
- [ ] The decline message should be red, like the other errors on that page.
- [ ] Say which card was declined.
- [ ] 
```

After the tweaks stage (one walkthrough run, run 3; step A3 changed by both, and the second also added step A5):

```markdown
## Anything you'd like different?
- [x] The decline message should be red, like the other errors on that page.
  - Done in `7c2e4f1`: the message uses the card form's error colour (its `-strong` tone), as the field errors do.
  - A3, before (run 2) and after (run 3):
    ![[media/Beta 12.4f/run-2/03-a3-declined.png|360]] ![[media/Beta 12.4f/run-3/03-a3-declined.png|360]]
- [x] Say which card was declined.
  - Done in `e41b9d3`: the message reads "Your VISA ending 0002 was declined. Try another card." Test: `checkout.component.spec.ts`, "names the declined card".
  - A3, before (run 2) and after (run 3):
    ![[media/Beta 12.4f/run-2/03-a3-declined.png|360]] ![[media/Beta 12.4f/run-3/03-a3-declined.png|360]]
  - A5, after (run 3):
    ![[media/Beta 12.4f/run-3/05-a5-card-list.png|360]]
- [ ] 
```

A tweak that wasn't done:

```markdown
- [x] Can a declined card be removed from the account automatically?
  - Not done: removing a member's card is their call or the studio's, so it's a question for you, now under Decision needed with my default (keep the card).
```

## Facts it must agree with

- Each `Done in` commit is on the item's branch and after the commit the packet was recorded on.
- The run numbers and screenshot names come from the two runs' `walkthrough.json` files (`steps[].id`, `steps[].shots`): the latest run and the "before" run of rule 5. Every embedded file exists.
- A step named in a before-and-after line exists in the latest run (`Step <id> isn't in run <n>` otherwise).
- After the stage, `## Walkthrough` and `## Gates` are rewritten from the new run and the gate results (see `walkthrough.md`, `gates.md`), and no line under this heading is still `- [ ]` with text after it.
