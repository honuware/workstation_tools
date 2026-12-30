# The new guard and settings, compared with the ones in use

There are two sets of rules. The ones in use now were written for one person: `workflow\guard.md`, `workflow\state.md` and `workflow\settings\*.json`. The new ones, in `workflow\rules\`, are for any owner, and take what is yours from `never_touch` and `folders` in `owner.config`. This page says what you would get by switching. Nothing has been switched: that's one command, and only you can run it.

**In short:** with your lists, everything that was refused still is. A few more things are refused. Nothing that was refused is allowed.

## What was compared

- **Every command the live guard's own tests refuse** (the examples in `guard.md`, and the ones the tests add) was tried on both. The new guard refuses all of them. Every example the live one allows, the new one allows. `core\src\protect.test.ts` runs both and compares, at every gate.
- **Every command your sessions have run so far:** 138,446 different ones, from the records in the state folder, on 12/30/2026. The live guard refuses 2,696 of them; the new one refuses those and 3 more. The 3 are long commands that wrote text naming `wst adoptOwner`, which is refused now (below).
- **Every session's settings**, line by line: nothing that was denied is missing from the ones made for you.

## Refused before, and still

The 27 rules (G1 to G27) and the one exception (E1) have the same numbers and apply in the same stages. In 19 of the rules nothing changed but the examples. Two refuse more (G11 and G24, below). In the other six, what was written into the rule is now read from `owner.config`:

| What is refused | Read from | What's in yours |
|---|---|---|
| G4: your own databases | `databases` | `knottyyoga`, `communityfinder` |
| G12: the live site, its server, live payments, the mail host | `addresses` | the site and every name under it, the server's number, Square's live host, Google's mail host |
| G14: setting a payment or mail secret | `secret_keys` | the two Square settings and the mail password |
| G15: the file with the real mail password, and a real value in its variable | `files`, `secret_variables` | that file, and the variable |
| G19: deleting anything in the work vault | the last folder of `folders.work_vault` | `Agent Work` |
| G23: live payment ids and Square's site, in break it and explore | `breakit_words` | Square's site, and how its live ids begin |

Square's live host and Google's mail host were in G14 and G15. They're addresses now, so the refusal says G12.

## What changed: more is refused

- **G4** refuses your databases in any variable whose name ends `DB_NAME`, and in `PGDATABASE`. It named only honuware's before.
- **G11** refuses the production profile (`aws_profiles`: `knottyyoga-deploy`) wherever a command picks it (`--profile`, `AWS_PROFILE`), not only in an `aws` command.
- **G24** refuses `wst useRules` and `wst adoptOwner`: a session can't change what it's held to.
- **E1**, the nightly look at the live site's public pages: the same pages are still allowed. If the same command also names the server's number or another of your addresses, it's refused.
- **Settings:** no session may change `owner.config`. The merge, review and observer sessions can no longer read the file with the mail password; the others already couldn't.
- **Settings, folders:** they're made from your repo, project and host notes at every session's start, so a new one is covered by itself. The checkup's had missed the CommunityFinder vault, the slots of `creator_studio` and `video_library`, and the build machines' copies.

## What changed: when everything is refused

The guard refuses every command, `git status` too, when:

- `owner.config` is missing, or isn't valid JSON;
- `never_touch` is missing, or one of its seven lists is, or an entry isn't what its list takes;
- a repo has a production (its note says `production: true`, or lists live pages) and `addresses` is empty.

So a slip in `owner.config` stops the sessions until it's put right. The message says which setting is wrong.

## What didn't change

- `state.md` has the same properties, values and sections. It says "the owner" where it had your name.
- The prompts say `{owner}` and `{repos}`, and your name and folder are filled in at the start of each session. For you, every stage's brief is the same, letter for letter. This is true now, before any switch.
- Your notes are read as before: a line that starts `Mason-` is your answer, and "waits for Mason" still means you.
- The guard still catches mistakes, not somebody trying to get past it. A script file that pushes would get past either one.

## Making the switch

Run these in a normal console, in the checkout the kernel runs from, once this version is on `master`.

1. `wst adoptOwner --from owners\first-owner --dry-run`, then the same without `--dry-run`. It adds `never_touch` and `folders.vaults` to your `owner.config`, and `production` to each repo note. It changes nothing that's there.
2. Look at `production` in each repo note. Only `knottyyoga` is `true`. The others are `false` because the live guard has no address for them. If one of them does run somewhere, set it to `true` and add its address to `never_touch.addresses`.
3. `wst checkSetup`. The one line it should give is that `rules` isn't `general` yet.
4. `wst useRules general`. It's in use from the next command and the next session on. A session that's running keeps the settings it started with, and gets the new guard at its next command.
5. `wst checkSetup` again: it says set-up is finished.

## Going back

- **To the rules in use today:** `wst useRules original`. It works even when something else in the set-up is wrong. `owner.config.before`, beside `owner.config`, is the file as it was before the last switch.
- **If `owner.config` can't be read,** no `wst` command can fix it: copy `owner.config.before` over it, or delete the line `"rules": "general"` by hand.
- **To the version of workstation_tools before this one:** first take `rules`, `never_touch` and `folders.vaults` out of `owner.config`. That version stops at a setting it doesn't know. It ignores `production` in the notes.
