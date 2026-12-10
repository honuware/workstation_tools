# Format: the stack notice

Written by the session that starts a stage on a stacked item (today `Start-ActionStage` via `Get-StackNotice`/`Set-StackNotice`; after the switch, the dispatcher session and the restack stage), at the top of the work-item note, under its `# ` title. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Only an item built on another item's branch has a notice. An item whose `base` is the repo's main branch (`master`), or that has no `base` or `base_commit`, has **none**: remove the block and its markers, and leave no run of more than one blank line where it was.
2. The block sits between the two markers, each on its own line: `<!-- stack:start -->` and `<!-- stack:end -->`. Nothing else goes between them. Replace the whole block each time; never add a second one.
3. Place: one blank line after the `# ` title line, then the block, then one blank line, then the note's `**Plan:**` line as before. (A note with no title gets it right after the front matter.)
4. The first line is always ``> [!info] Built on `<base>` at `<commit>`.`` with the base branch and the **first 7 characters** of `base_commit`, each in backticks, ending with a full stop.
5. At most one second line, also starting `> `, chosen in this order:
   1. The base has moved and the restack is starting now: `` > `<base>` has changed since; restacking. ``
   2. Else, if `packet_base_commit` is set and differs from `base_commit`, and `code_changed` is `true` (or `yes`): `` > `<base>` changed after this packet was recorded; restacked, and this item's code changed: new recording below once the walkthrough reruns. ``
   3. Else, if `packet_base_commit` is set and differs from `base_commit`: `` > `<base>` changed after this packet was recorded; restacked, code unchanged. ``
   4. Otherwise no second line.
6. The words are fixed: copy them, changing only the branch and commit. No other callout type, no extra sentence.

## Example

Beta 12.4b is built on Beta 12.4a's branch. While 12.4a's tweaks were being made it moved, and the restack is starting:

```markdown
# Beta 12.4b

<!-- stack:start -->
> [!info] Built on `claude/ky/beta-12.4a` at `5e0c2d7`.
> `claude/ky/beta-12.4a` has changed since; restacking.
<!-- stack:end -->

**Plan:** [12.4b The grant loses those tables *(finding 3, second half)*](obsidian://open?vault=Knotty%20Yoga&file=Claude%2FBeta%20feedback), in `Beta feedback.md`.
```

After the restack (now `base_commit` is `a81f3c6`, the packet was recorded on `5e0c2d7`, and the restack only resolved conflicts mechanically, so `code_changed: false`):

```markdown
<!-- stack:start -->
> [!info] Built on `claude/ky/beta-12.4a` at `a81f3c6`.
> `claude/ky/beta-12.4a` changed after this packet was recorded; restacked, code unchanged.
<!-- stack:end -->
```

The same, when the restack had to change 12.4b's own code (`code_changed: true`):

```markdown
<!-- stack:start -->
> [!info] Built on `claude/ky/beta-12.4a` at `a81f3c6`.
> `claude/ky/beta-12.4a` changed after this packet was recorded; restacked, and this item's code changed: new recording below once the walkthrough reruns.
<!-- stack:end -->
```

A fresh stacked item, nothing moved yet:

```markdown
<!-- stack:start -->
> [!info] Built on `claude/ky/beta-12.4a` at `5e0c2d7`.
<!-- stack:end -->
```

## Facts it must agree with

- `base`, `base_commit`, `packet_base_commit` and `code_changed`: the note's own properties (the kernel's `state`), never retyped from memory.
- The 7-character commit is `base_commit` cut to 7 characters; it must be the same commit `git rev-parse <base_commit>` names in the item's repo.
- "has changed since; restacking": only when the base branch's tip (`git rev-parse <base>`) differs from `base_commit` at the moment the restack starts. If the base item has merged or its branch is gone, the base becomes `master` and the notice goes away after the restack.
- The repo's main branch comes from its repo note (`main_branch`).
