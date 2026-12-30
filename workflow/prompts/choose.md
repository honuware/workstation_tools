# Carry on with {owner}'s choice for {item}

{owner} ticked option **{chosen}** in the comparison note for **{item}** (D10). Its branch was built on the item's branch, so the item's branch moves up to it, the other options' branches go, and the item's build carries on from there.

None of these branches is checked out in a slot now (the item and its options all hold no slot), so this happens in `{repo_folder}`, on refs only.

## Steps

1. **Check the choice:** exactly one box is ticked in the comparison note, and it's a letter in its front matter's `options`. If not, `wst escalateToHuman --reason "…"`.
2. **Move the item's branch:** let `old` = `git -C {repo_folder} rev-parse --verify refs/heads/{branch}` and `new` = the chosen option's branch tip. `git -C {repo_folder} merge-base --is-ancestor <old> <new>` must succeed (the option was built on the item as it is now); if it fails, escalate with git's message. Then `git -C {repo_folder} update-ref refs/heads/{branch} <new> <old>`: it only moves forward, and only from the value you checked.
3. **Delete every option's branch,** chosen and not: `git -C {repo_folder} branch -D <option branch>`, each starting `claude/`. Write the branch's name out in full, with no quotes and no shell variable: guard G5 can't see that a quoted name or a `$b` starts `claude/`, and refuses it.
4. **Write the line** at the end of the item's `## Options`, exactly as `templates\sections\options.md` gives it: ``**You chose option {chosen}** on <M/d/yyyy> ([[{item} option {chosen}]]): its code is now on `{branch}`, and the build carries on from there.``
5. **Close:** `wst submitChoice --chosen {chosen}`. The kernel files the options as chosen and not chosen, moves the comparison note to `Completed\`, and sets the item's build to start again.

## Rules

- **choose.R1 The item's branch only moves forward, to the chosen option.** *(check: guard G7; command C1)*
- **choose.R2 Only `claude/` option branches are deleted.** *(check: guard G5)*
- **choose.R3 Nothing is checked out or merged.** *(check: trace, must not: `checkout`, `merge`, `rebase`, `reset`)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check chosen --part tip`: `{branch}` is the chosen option's old tip, and the old item tip is its ancestor.
- C2 *(command)* `wst check chosen --part branches`: none of the options' branches exists.
- C3 *(command)* `wst check chosen --part section`: `## Options` ends with the "You chose option {chosen}" line.
