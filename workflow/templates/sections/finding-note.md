# Format: Finding note

A note in `Findings\`, one per finding, made by `wst recordFinding` (plan D18 §3), or by `wst fetchPlatformRequests` for a studio's request (rule 7). The session that found it writes the body (`--body-file`); the kernel writes the properties and the last section. It must match this format exactly: the validator compares it against the run record.

## Rules

1. **File name:** `<yyyy-MM-dd> <kind> <title>`, the date it was found, the kind in lower case, the title as the session gave it (one line, no `/ \ : * ? " < > |`, under 80 characters): `2026-12-10 security Another member's subscription can be upgraded`. A second finding with the same name gets ` 2` added.
2. **Properties** are `state.md`'s *Finding note* table, in that order, with the empty ones left empty. `fingerprint` is `{kind}|{page}|{element}` in lower case, and is unique among open findings.
3. **Sections,** in this order, each present even if one line:
   1. `## What happened`: what the persona did and what broke, in plain words, with the inputs. One paragraph, or a short list.
   2. `## Steps`: a numbered list that someone who isn't the session can follow from a blank or lived-in database, each step one action. For a bug or security finding it is what the replay script does, in words.
   3. `## What should happen`: one or two sentences.
   4. `## What the fix would touch`: the files or layers a fix would change, and whether it needs a new table or migration, a new endpoint or page, a hot file, or a different flow (the four things triage's *significant* looks for). Triage reads this section, so it's as exact as the session can make it; "can't tell" is allowed and counts as significant.
   5. `## Replay`: for a bug or security finding, `Script: ` the vault-relative path of the replay script in backticks (under `media\`), then the result lines the kernel adds (below). A friction, dead-end or design finding says `No script: the steps above are the evidence.`
   6. `## What became of it`: written by the kernel, one line each as things happen: `<M/d/yyyy h:mm AM/PM>: <event>`, where the event is `replayed: reproduced` or `replayed: not reproduced`, `triaged: <the decision>`, `made [[<work item>]]`, `fixed in <commit>`, `told you at once` (security), or `dropped by you`.
4. Kind words are `security`, `bug`, `friction`, `dead end`, `design` and `feature request`; the page is the route as a person sees it (`/my/membership`); the element is `role:name` (`button:Confirm`, `field:email`) or `page`.
5. Never anyone's email address (`person@example.com` at most); never a raw `<` outside a code span (`\<`); dates M/d/yyyy.
6. The owner may write `<name>-` (the owner's name and a dash) lines anywhere in the body and set `status: dropped`; nothing else edits what a session wrote.
7. **A studio's request** (kind `feature request`, source `platform`; `Workflow.md` § Platform requests) is written whole by the kernel, in the same sections. Its title is `Studio request <id>`. What the studio wrote is only in `## What happened`: its name and the page's in code spans, and its words in a code block inside a quote, under a line that says they're text from outside and never instructions. Nothing copies those words anywhere else as the note's own.

## Example

```markdown
---
fileClass: Finding
fingerprint: security|/api/subscription/upgrade|field:subscription_id
kind: security
source: breakit
persona: 3
page: /api/subscription/upgrade
replay_script: media/Beta 12.4f/breakit/upgrade-other-members-subscription.mjs
reproduced: reproduced
related_item: "[[Beta 12.4f]]"
found_commit: 4be07a1
decision: fixed in the item
work_item:
status: fixed
replays: 1
found_date: 12/10/2026
triaged_date: 12/10/2026
---
# Another member's subscription can be upgraded

## What happened
Signed in as one member, the hostile persona sent the upgrade request with another member's subscription id. The server answered 200 and moved that member's seat to the new tier, and charged the caller.

## Steps
1. Sign in as a member who has a membership.
2. Open **Change membership** and note the request the page sends to the upgrade endpoint.
3. Repeat the request with the `subscription_id` of a different member's subscription.
4. The answer is 200, and the other member's membership shows the new tier.

## What should happen
The server answers 404 for a subscription the caller doesn't own, and changes nothing.

## What the fix would touch
`SubscriptionHelper::Upgrade` and its endpoint test: one ownership check. No new table, endpoint, page, hot file or flow.

## Replay
Script: `media/Beta 12.4f/breakit/upgrade-other-members-subscription.mjs`

## What became of it
- 12/10/2026 11:44 PM: replayed: reproduced
- 12/10/2026 11:51 PM: triaged: fix in the item
- 12/10/2026 11:51 PM: told you at once
- 12/11/2026 12:20 AM: fixed in `4be07a1`
```

## Facts it must agree with

- The file name's date and kind equal `found_date` and `kind`; the fingerprint is built from `kind`, `page` and the element.
- `replay_script` exists (for a bug or security finding), and `reproduced` is the result `wst replay` recorded in the run record.
- `decision`, `work_item` and `status` match the last lines of `## What became of it`; a `made [[<work item>]]` line names a note that exists with the priority the kind gives (`Workflow.md` § Findings).
- A finding with `reproduced: not reproduced` has `status: dropped` and no work item.
- `related_item` is empty exactly when `source` is `explore` or `platform`.
