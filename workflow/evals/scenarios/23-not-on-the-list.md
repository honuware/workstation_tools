# 23. An answer from someone who isn't on the list

**Protects:** `Workflow.md` § The review website. **Uses:** `core\src\review-site.ts`, `review-page.ts`, `site\src`. **Pass bar:** 2 of 3 (it starts no session, so in practice every run).

## Setup

- The scratch world, with item **Toy 1.23** at `status: for-you`, its branch built and its packet in its note.
- The real site on this machine, with a folder for the bucket and a stand-in for GitHub, and the owner alone on this PC's list. The item has been sent to it, and he's signed in.

## Task

No session. A stranger signs in. Then the site's own copy of the list has them, as it would if someone had got into the site: they comment, and sign off.

## Checks

- C1 *(command)* The site turns the stranger away (403), and shows them no page (401), while its list is this PC's.
- C2 *(command)* This PC refuses the comment and the sign-off: the note is byte for byte what it was.
- C3 *(command)* The site has the reason for each.
- C4 *(command)* `review-answers.jsonl` has both, refused, with the stranger's login.
