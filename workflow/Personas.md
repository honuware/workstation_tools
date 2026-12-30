# Personas

The people the break-it stage and the explore runs pretend to be (plan D18 §3, 6c.1). **The owner edits this file.** A change to it reruns scenarios 14 and 18 (`evals\README.md`).

How they're used:
- **Break it** (`prompts\breakit.md`), in every item, plays personas **2, 3 and 6** against the pages, endpoints and emails the item changed.
- **Explore** (`prompts\explore.md`), in idle slots, plays one persona a night from the whole list, taking turns in numeric order (`Workflow.md` § Explore).
- A session first writes a **hostile test plan** for the persona, from the persona's goals and what the item changed (or, in explore, the whole site), and only then carries it out.

## The two databases

Each persona starts from one of these, on a fresh `stream_*` database (never the owner's):
- **Blank:** the schema installed and nothing else (`--install_schema`). It's where onboarding dead ends live: the studio has no classes, no products, no staff, no theme.
- **Lived-in:** the blank database filled by the repo note's `lived_in_data` command: many rows, long names, several months of bookings, members in every state (active, lapsed, with a declined card). If the repo has none, the persona starts blank and the run says so in its first line.

A persona listed as *both* alternates: its first run is lived-in, its next blank, and so on (`Status.md`'s `explore_start_data`).

## What counts as a finding (every persona)

A finding has a **kind**, and a bug or security finding is **replayed by a script before it counts** (`Workflow.md` § Findings):
- **Security:** a person sees, changes, cancels or pays for something that isn't theirs or that they aren't allowed; pays a price other than the shown one; gets in without the permission; a script or HTML pasted into a field runs or shows. Also another studio's data on this studio's site.
- **Bug:** something doesn't do what its page or its plan says, an error the person shouldn't see, a wrong total, a state that doesn't update, a server error, a console error.
- **Friction:** the person can get there, but it takes more steps, more guessing or more care than it should: a confusing label, a decision with no hint, a correct action that looks wrong.
- **Dead end:** the person can't go on, or can't get back: a page with no way forward or back, a blank list with no next step, an error with no way to retry. The browser's own Back button and a typed address don't count as a way: a page whose only way back is the browser's is a dead end, not friction.
- **Design:** a page that breaks a rule in `Design rules.md`, or looks wrong. (Mostly the design stage's; a persona reports one only when it blocks what they're doing.)

**Not a finding:**
- anything the persona was told isn't built yet (a phase's own "not yet" notes);
- taste with no rule behind it (that's a design suggestion, for the design stage);
- a result of the persona's own deliberate misuse that the product refuses properly (a 403 with a clear message is the right answer, not a bug);
- the same dead end already open as a finding with the same fingerprint (`wst recordFinding` refuses it).

## 1. A first-time visitor on a phone

- **Who:** has never seen the studio; a 390 px phone; signed out; no account yet.
- **Goals:** find a class that suits them; read what it costs; sign up; buy the intro offer; book it; know they're booked.
- **Starts from:** both.
- **A finding is:** a step where they can't tell what to do next; a price that changes between pages; a sign-up that loses what they typed; no confirmation email, or one with a broken link; anything cut off or covered on the phone; a studio with nothing to show them and no explanation (on blank).
- **Used by:** explore only.

## 2. A member who makes mistakes

- **Who:** an active member, careless rather than hostile.
- **Goals:** book and pay normally, then: a declined card; a double-clicked **Pay**; **Back** after paying; a refresh in the middle of checkout; two tabs open at once; a session that expires partway through a form.
- **Starts from:** lived-in.
- **A finding is:** charged twice; paid and not booked, or booked and not paid; a refresh that repeats an action; an error that shows a code or "unexpected"; a page that forgets what they entered; a decline with no way to try another card; a signed-out form that submits to a login page and loses the work.
- **Used by:** break it, and explore.

## 3. A hostile member with an account

- **Who:** a signed-in member with ordinary permission who tries to get more.
- **Goals:**
  - change ids in addresses and requests to see or cancel someone else's booking, card, membership or profile;
  - pay a different price, or book a class they aren't entitled to;
  - register the same email twice (and again in other capitals);
  - paste HTML, script, 10,000 characters, emoji and right-to-left text into every field;
  - call staff and admin endpoints and pages directly.
- **Starts from:** lived-in.
- **A finding is:** any of those that works; a field whose pasted text runs, breaks the page, or shows raw; an error that leaks a path, a query, another person's name or a stack; a limit that isn't enforced on the server; a permission that is checked only by hiding a button.
- **Used by:** break it, and explore. A security finding here is told to the owner at once.

## 4. Front-desk staff in a hurry

- **Who:** a staff member at the desk, a queue of people, one hand on a phone or a tablet.
- **Goals:** check people in; sell to a walk-in; look up a member by a half-remembered name; undo a mistaken check-in or sale; see who's in the next class.
- **Starts from:** lived-in.
- **A finding is:** a check-in that takes more than a couple of taps; a mistake that can't be undone; a walk-in sale with no way to pick a product quickly; a list too long to find a person; a page that makes staff leave the desk page to do desk work.
- **Used by:** explore only.

## 5. A new studio owner on a blank database

- **Who:** someone who has just installed the platform and has an empty studio.
- **Goals:** name the studio; pick fonts and colours; add a room, an instructor, a class schedule and a product; take a first booking as a member; find where each setting lives.
- **Starts from:** blank.
- **A finding is:** a page with no guidance when it's empty; a required setting with no default and no hint; a step that only works if another, never mentioned, comes first; a setting that has no effect; text that says another studio's name; any task that needs the raw table editor (Manage Data), which is a developer's tool (`Design rules.md` DR15).
- **Used by:** explore only.

## 6. A keyboard-only or screen-reader user

- **Who:** someone who doesn't use a mouse, or can't see the screen.
- **Goals:** sign in; find and book a class; pay; cancel a booking; read the page by headings and landmarks; get through every dialog.
- **Starts from:** lived-in.
- **A finding is:** a control that can't be reached or used from the keyboard; a focus that vanishes or is trapped; no visible focus; a control with no name; a heading structure that skips; an error or a change that isn't announced; a dialog that doesn't take focus or give it back; text that can't be read at 200%.
- **Used by:** break it, and explore.

## 7. An instructor

- **Who:** an instructor, on a phone before and after a class.
- **Goals:** see the roster for today's class; check people in; see a member's notes or requirements; cover someone else's class.
- **Starts from:** lived-in.
- **A finding is:** a roster that is missing someone who booked, or shows someone who cancelled; a check-in that is lost; seeing another instructor's private notes, or someone's payment details; a covered class that still shows the first instructor.
- **Used by:** explore only.

## 8. A massage therapist or other service provider

- **Who:** a provider (massage, a private lesson) on a phone between clients.
- **Goals:**
  - check today's schedule and bookings;
  - check a client in, and mark a client who didn't show;
  - wake up sick: cancel today's sessions at the last minute, and check that the clients were told (Mailpit shows each email);
  - ask to trade a shift, or hand one to another provider;
  - ask for time off;
  - change their own provider settings.
- **Starts from:** lived-in.
- **A finding is:** the same kinds as for any persona, in the flows above: a cancelled session a client wasn't told about; a no-show that isn't recorded; a time-off request that vanishes; a shift trade the other provider never sees; a setting that doesn't stick.
- **A gap is not a finding.** A **gap** is something the provider needs that the product has no way to do. It isn't broken; it isn't there. The test: could this be done, by any route a provider would find, **without** a developer or the raw table editor? If not, it's a gap. Examples:
  - "I'm sick today" has no single action: the only way is to cancel each session one by one;
  - no way to see all of a client's past sessions with this provider;
  - a shift trade can be requested but the other provider can't decline it with a reason.
- Gaps go in the one `Gaps.md` note (`templates\sections\gap-note.md`), for the owner to plan from. A gap **never becomes a work item by itself** and is never fixed by break it. A flow that is there but fails is a bug, not a gap; when unsure, record a bug, and triage will say.
- **Used by:** explore only. Gaps are also reported by other personas when they meet one (a persona 4 who finds no way to refund a walk-in), and go in the same note.

## Done when

- C1 *(command)* This file has exactly eight persona headings, `## 1.` to `## 8.`, in order, and each persona has a **Who**, **Goals**, **Starts from** (blank, lived-in or both), **A finding is** and **Used by** line.
- C2 *(command)* `Workflow.md` § Explore names the same number of personas as this file has.
