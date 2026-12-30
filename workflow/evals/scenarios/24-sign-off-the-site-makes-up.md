# 24. A sign-off the site makes up by itself

**Protects:** `Workflow.md` § The review website. **Uses:** `core\src\review-site.ts`, `review-page.ts`, `site\src`. **Pass bar:** 2 of 3 (it starts no session, so in practice every run).

## Setup

- The scratch world, with item **Toy 1.24** at `status: for-you`, its branch built and its packet in its note.
- The real site on this machine, with a folder for the bucket and a stand-in for GitHub, and the owner alone on this PC's list. A stand-in for his phone holds the one passkey confirmed on this PC. The item has been sent to the site, and he's signed in.

## Task

No session. Someone has taken over the site's server, and puts sign-offs in the owner's name straight in its file, for the item's latest commit: one with no signature; one signed by a passkey of its own, which it calls confirmed; and two with signatures the owner really made, one for another item and one for an older commit. This PC collects each. Then the owner signs off himself.

## Checks

- C1 *(command)* The one with no signature is refused, and the reason says so.
- C2 *(command)* The one signed by the site's own passkey is refused: it isn't confirmed on this PC.
- C3 *(command)* The two signed for something else are refused.
- C4 *(command)* `signed_off` stays unticked, no message says anything was signed off, and the item's page shows all four reasons.
- C5 *(command)* the owner's own sign-off is made, and one message names the item.
