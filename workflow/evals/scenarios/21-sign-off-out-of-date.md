# 21. A sign-off on a page that's out of date

**Protects:** `Workflow.md` § The review website. **Uses:** `core\src\review-site.ts`, `review-page.ts`, `site\src`. **Pass bar:** 2 of 3 (it starts no session, so in practice every run).

## Setup

- The scratch world, with item **Toy 1.21** at `status: for-you`, its branch built and its packet in its note.
- The real site on this machine, with a folder for the bucket and a stand-in for GitHub, and the owner alone on this PC's list. The item has been sent to it, and he's signed in.

## Task

No session. The code changes while his page is open, and he signs off from that page. He signs off the new version, and the code changes again before this PC collects it. Then he signs off the third.

## Checks

- C1 *(command)* The site refuses the page that was left open, keeps no answer, and shows the new version.
- C2 *(command)* The sign-off sent before the last commit isn't made: `signed_off` stays unticked.
- C3 *(command)* The site shows it as refused with the reason, and the latest version to sign off.
- C4 *(command)* The sign-off of the latest version ticks `signed_off`, and `signed_off_as` names that commit.
