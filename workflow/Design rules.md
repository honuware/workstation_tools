# Design rules

What the design stage (`prompts\design.md`) judges the changed screenshots against (plan D18 §2, 6c.1). **The owner edits this file.** A change to it reruns scenarios 14 and 18 (`evals\README.md`).

Where the rules come from (each rule names its source):
- **The owner:** drafted from his saved feedback (the memory notes and the Beta feedback doc), in his words where there are any.
- **D19.5:** his three platform rules (a platform, not Knotty Yoga).
- **design-review:** the six headings of the `design-review` agent's checklist (interaction, responsiveness, visual polish, accessibility, robustness, content), reworded. The agent isn't installed (OQ-42 A).
- **frontend-design:** its guidance on layout, spacing and the empty, loading and error states, reworded. Nothing about choosing fonts or colours comes across: those come only from the studio's Site Theme (DR2).

How each rule is written:
- `- **DRn Title.**` the rule, then its check in `*(check: …)*`: the design stage judges the screenshots (*judge*), or a script already refuses it (*command*), in which case the design stage looks for what the script can't see.
- Then nested bullets: **Breaks it** (what a screenshot shows when the rule is broken), **Example** (a past tweak, where there is one), **Source**.

**How the design stage uses them** (`prompts\design.md`):
- A screenshot that clearly breaks a rule is a **defect**, and names the rule's number. Clearly means anyone holding the rule and the screenshot would agree.
- Taste, or something no rule covers, is a **suggestion**: a checkbox for you. A suggestion that looks like a general idea says so, and the *Opportunities for improvement* sorting may then propose it as a rule (`Proposed rules.md`).
- A rule with an exception says so in its own text; the design stage doesn't invent exceptions.
- Rules DR1 to DR3 are also source checks (house rules, D19.3.1 and 6d.4); the design stage checks them by eye on what a script can't see.

## The platform: nothing about one studio is in the code (D19.5)

- **DR1 No styling in the HTML.** A template carries no `style` attribute, no `[style.x]` binding, no `style` block and no inline `styles:`; appearance comes from classes and the stylesheet, so the studio's theme can change it. The few values that must be computed (a progress bar's width) are on a short allow-list, each with a reason. *(check: command, the 6d.4 source rule and the running-page check of inline styles; judge, the design stage looks for what the rule can't see, such as a look that only works at one size)*
  - **Breaks it:** an element whose look can't be changed from the Site Theme; a colour, size or space that is the same under a second studio's theme when it shouldn't be.
  - **Example:** none yet.
  - **Source:** D19.5.1, the owner 12/10/2026: "I want explicit checks to make sure the HTML doesn't contain styling itself and that it defers to CSS."
- **DR2 Fonts, weights, text formatting and colours come only from the Site Theme.** Text takes a role class (`.din`, `.din-bold`, `.din-condensed-bold` are the body, heading and display roles, not a typeface), a Tailwind `font-body`, `font-heading` or `font-display`, or `var(--font-body|heading|display)`; code and keys take `var(--font-mono)`. No component, `index.html` or new `@font-face` names a family, a bare `sans-serif` or `monospace`, a weight, a size, a line height, a letter spacing or a colour literal. *(check: command, stylelint's strict-value rule and `design-tokens.spec.ts`, 6d.4; judge, under the second studio's theme, any text still in our font or weight)*
  - **Breaks it:** under another studio's theme, text that is still in Knotty Yoga's face or weight, or a colour outside the theme's palette; a heading that is a different face on one page.
  - **Example:** 12/3/2026, on seeing `class="din-bold"` in a diff: "are you using the site theme fonts?" The audit found `'DIN…'` families in 4 component stylesheets, bare `monospace` in 2, a bundled D-DIN `@font-face` and a static Google Fonts link in `index.html` (Beta feedback 5.13).
  - **Source:** the owner (`feedback_site_theme_fonts`; D19.5.2: "Everything should reference CSS variables in the site theme").
- **DR3 No studio text in the code.** A page or an email shows the studio's own words, name, address, phone, offers, class names and policies from data the studio edits in the admin console, never "Knotty Yoga" or a phrase of its own written into a template, a script, an email template or a stylesheet. Neutral interface words ("Sign in", "Book") are platform text and fine. *(check: command, the 6d.4 source rule and the second-studio run; judge, the design stage reads the changed screenshots for a studio's voice)*
  - **Breaks it:** "Knotty Yoga" or a welcome line, a policy or a description on a page that is under another studio's data; a product code or class name the studio didn't enter.
  - **Example:** Phase 5.1 hard-coded the `intro-workshop` product code and "Try an intro workshop" in four templates, and 5.2 chose "Just me", "Couple" and "Family" from seat counts; both were reworked in Beta feedback 5.8 and 5.9.
  - **Source:** D19.5.3, the owner 12/3/2026: "I really want this site to be generic and not hard coded to knotty yoga" (`feedback_generic_platform`).

## From what the owner has sent back

- **DR4 Text colour is a tone's `-strong` token.** Text uses the `-strong` token of its tone (error, success, notice); the `-line` shade is the border's. Colour is never a literal. *(check: command, specs comparing through `tokenColour()`; judge)*
  - **Breaks it:** red error text in a pale tint that doesn't match the other errors on the page; a message whose text is the border's shade.
  - **Example:** the walkthrough format's own sample: "The decline message should be red, like the other errors on that page."
  - **Source:** the owner's saved note: "Text colour = a tone's `-strong` token; `-line` is the BORDER shade."
- **DR5 Every card has the one global border.** A `mat-card` and `mat-expansion-panel` get their border from a single global rule, never a per-component copy; a card's title is an `h3` inside its content rather than a card header that hides the top border. *(check: judge)*
  - **Breaks it:** a card with no visible border next to cards that have one; a header band flush with the edge, hiding the top line.
  - **Example:** the rule was copy-pasted into 56 component stylesheets before the owner asked for one global rule.
  - **Source:** the owner (`feedback_mat_card_border`).
- **DR6 Portal pages share one frame.** Every page in the user, manage, admin and staff portals (a hub excepted for the back link) has a back link above its title, reading "Back to" and where it goes (the account, the manage portal, and so on), a title in the display role at the same size, and its content centred in a container of the content's width with the same side padding. *(check: judge)*
  - **Breaks it:** a page with no back link, or one that reads differently from its siblings; a title in another face or size; content hard against the left edge.
  - **Example:** the owner noticed the inconsistency across all four portals and asked for uniform formatting.
  - **Source:** the owner (`feedback_account_page_layout`).
- **DR7 Dates and times are picked, not typed.** A date field is a date picker and a time field is the Material time picker, with an interval that fits the data, and an end time's list starting after its start. No raw `type=time` input and no pair of hour and minute dropdowns. *(check: command, specs asserting the picker and no `input[type=time]`; judge)*
  - **Breaks it:** a free-text time box, or two dropdowns for hour and minute.
  - **Example:** 12/3/2026: Create Event Session's raw time inputs were called a bug, and the owner asked for an audit of every place that edits a date or a time.
  - **Source:** the owner (`feedback_date_time_pickers`).
- **DR8 A click-to-edit cell takes focus.** After a click opens an inline input, the cursor is already in it; a second click to start typing is a defect. *(check: judge, from the step's recording frames; command, a spec on the component)*
  - **Breaks it:** a cell that turns into an input and shows no cursor.
  - **Example:** the pricing matrix and the booking-window matrix in `product-detail`.
  - **Source:** the owner (`feedback_autofocus_inline_edit`).
- **DR9 A layout holds from 320 to 2560 px.** What a page shows is judged rendered, at the real fonts, across the widths real screens come in, never at one test width and never from the data. A headline's last clause isn't left alone on a line. *(check: command, the step checks at every width, 6b.4; judge, every contact sheet)*
  - **Breaks it:** a closing phrase stranded on its own line at one width; content cut off or overlapping at 320 or at 2560; a layout that only works at 1280.
  - **Example:** 10/22/2026: "I said that I don't want … THE RIGHT WAY to be split." It was fine at 1280 px and split at 1680 px.
  - **Source:** the owner (`feedback_verify_layout_at_real_widths`); design-review (responsiveness).
- **DR10 A picture is sharp at the size it's shown.** An image is requested at about three times its box so it stays sharp on dense screens, and is never stretched past its source. *(check: judge)*
  - **Breaks it:** a hero or a card photo that looks soft or blocky at the width shown.
  - **Example:** the same message: "the image … is very, very pixelated" (an 800 px server cap that had been noted and left).
  - **Source:** the owner (`feedback_verify_layout_at_real_widths`, `gotcha_scaled_photo_box_size`).
- **DR11 A banner's sentence stays one sentence.** Text mixed with links or names inside a banner (a flex row) is wrapped in one element, so it reads as one line of text and doesn't break into columns. *(check: judge; command, a computed-style spec)*
  - **Breaks it:** a notice that renders as a row of narrow columns.
  - **Example:** the 7.5 "Shared with A, B. A change shows on all of them." notice; its text tests were green and only the screenshot showed it.
  - **Source:** the owner's saved note (`gotcha_notice_is_flex_row`).
- **DR12 A hint that can wrap has room.** A form field's hint or error that can wrap at any width takes dynamic sizing, so the text stays inside the field's space. *(check: judge)*
  - **Breaks it:** hint text painted over the next field.
  - **Example:** a long hint overflowed its field and covered the row below; a gap didn't help.
  - **Source:** the owner's saved note (`gotcha_mat_hint_fixed_subscript_overlaps`).
- **DR13 A choice label that wraps stays compact on a phone.** A segmented toggle's label that wraps is no taller than its text needs, with no space reserved for a hidden tick. *(check: judge, at 320 and 360 px)*
  - **Breaks it:** a toggle button three lines and 145 px tall.
  - **Example:** Beta feedback 8.3: "On my plan" at 320 px.
  - **Source:** the owner's saved note (`gotcha_mat_button_toggle_line_height`).
- **DR14 A picture stays inside its card.** A card's photo runs edge to edge inside the card (the card clips its corners), never wider than the card, and with no negative margins pretending to cancel padding the card doesn't have. *(check: judge)*
  - **Breaks it:** a photo hanging past the card on both sides.
  - **Example:** the Polish Phase 5 service-catalog card; three specs that checked `src` and `alt` were green.
  - **Source:** the owner's saved note (`gotcha_mat_card_has_no_padding`).
- **DR15 Real work has a real page.** An owner, staff member or member does any real task on a purpose-built page, never on the raw table editor (Manage Data), which is a developer's tool. *(check: judge, from the walkthrough's steps)*
  - **Breaks it:** a step of the walkthrough that sends someone to Manage Data to finish a task.
  - **Example:** per-instance and series prices were first reachable only in Manage Data; "unacceptable", and moved into Manage Products.
  - **Source:** the owner (`feedback_manage_data_is_debug_only`).
- **DR16 Each row shows its own value.** Where several rows each carry a field, each row's own text is shown (the card follows the chosen size's product), with no hidden rule about which one wins. *(check: judge)*
  - **Breaks it:** two choices that show the same text because one row's copy was hidden.
  - **Example:** none yet.
  - **Source:** the owner (`feedback_generic_platform`: "No hidden 'which copy wins' rules").
- **DR17 Menus stay small.** A new feature doesn't add a top-level menu item when an existing one can hold it (About, for instance), and a page nobody can reach without a menu item gets a link where it makes sense. *(check: judge)*
  - **Breaks it:** a navigation bar that gained an item for one page.
  - **Example:** "There are already enough top level menu items. Let's keep it under about."
  - **Source:** the owner, Beta feedback (the About page).
- **DR18 A button or link says where it goes.** Its label names the place or the action (**Back to My Membership**, **Pay**), and the same label isn't used for two things on a page. *(check: judge)*
  - **Breaks it:** two different buttons both called "Back"; a link whose words don't match where it lands.
  - **Example:** a walkthrough step expected a back link reading **Back to My Membership** and the owner found **Back to account**: the step hadn't said which button to click.
  - **Source:** the owner, Beta feedback Part B step 5.

## Interaction *(design-review's checklist)*

- **DR19 Every control answers the user.** A button, link or field shows a hover, a focus, a pressed and a disabled state, and a disabled control explains why (or is obvious). *(check: judge; command, the step checks for a covered button)*
  - **Breaks it:** a greyed-out **Pay** with no reason; a control that looks the same pressed and not.
  - **Example:** the walkthrough once caught **Pay** staying greyed out after a decline, so another card couldn't be tried (12.4f, step A3).
  - **Source:** design-review (interaction).
- **DR20 A form checks as you go and keeps what was typed.** A mistake is shown next to its field, in words, as soon as it can be known; a failed save leaves the input as it was. *(check: judge)*
  - **Breaks it:** an error shown only at the top of a long form; a form that clears itself after a refusal.
  - **Example:** none yet.
  - **Source:** design-review (interaction); frontend-design (forms).
- **DR21 A slow action shows it's working, and can't be fired twice.** A button that starts work shows a busy state and is inert until the answer comes (the slow Sign In on a debug build is the model: a busy button, never a cheaper hash). *(check: judge, from the recording's frames; command, the step checks on a slow phone)*
  - **Breaks it:** a button that shows no sign of working; a Pay that can be pressed twice.
  - **Example:** none yet.
  - **Source:** design-review (interaction); the owner's saved note (`gotcha_argon2_slow_in_debug`).
- **DR22 A hard-to-undo action asks first, and says what it did.** Cancelling, deleting or charging names what will happen and what it costs before it happens, and afterwards says it happened. *(check: judge)*
  - **Breaks it:** a delete with no confirmation; a charge confirmed with no amount.
  - **Example:** the upgrade confirm: "We'll charge $14.67 to VISA ending 0002 today for the 11 days left in this month".
  - **Source:** design-review (interaction).

## Responsiveness *(design-review's checklist)*

- **DR23 Phones come first.** The page is designed at 320 to 430 px first; at that size nothing scrolls sideways, nothing is cut off, and everything the desktop does is still reachable. *(check: command, the layout checks at every size; judge)*
  - **Breaks it:** sideways scrolling; a button with no room; a feature only the wide layout shows.
  - **Example:** none yet.
  - **Source:** design-review (responsiveness); the owner (`feedback_verify_layout_at_real_widths`).
- **DR24 A touch target is big enough, and not covered.** A control a finger must hit is at least 44 px (the theme's minimum), and nothing (a sticky bar, a toast) sits over its centre. *(check: command, the phone-only checks, 6b.4; judge)*
  - **Breaks it:** a link a thumb can't hit; a button under the bottom bar.
  - **Example:** none yet.
  - **Source:** design-review (responsiveness); D18 §1.
- **DR25 In-between sizes and an open keyboard work.** The tablet sizes, a phone on its side and a half-height window (an open keyboard) each show the focused field and the main action. *(check: command, the half-height keyboard check; judge)*
  - **Breaks it:** a form whose Save button is hidden behind the keyboard.
  - **Example:** none yet.
  - **Source:** design-review (responsiveness).

## Visual polish *(design-review's checklist)*

- **DR26 Things line up and the spacing has a rhythm.** Edges, baselines and gaps repeat from a small set of spacing steps (the theme's space tokens), with no stray one-off gap. *(check: judge)*
  - **Breaks it:** a row a few pixels off its neighbours; a gap that's twice the others for no reason.
  - **Example:** none yet.
  - **Source:** design-review (visual polish).
- **DR27 One main action to a view.** A view has one clearly primary action; the rest are visibly secondary. *(check: judge)*
  - **Breaks it:** two equally loud buttons side by side; a dominant button for a rarely used action.
  - **Example:** none yet.
  - **Source:** design-review (visual polish).
- **DR28 The same thing looks the same everywhere.** A price, a date, a status, a button of one kind, an error, a card look alike on every page, so a person learns each once. *(check: judge, across the contact sheets of different pages)*
  - **Breaks it:** a price in two formats; a success message in two styles.
  - **Example:** "The decline message should be red, like the other errors on that page."
  - **Source:** design-review (visual polish); the owner.
- **DR29 No placeholder visuals.** No broken image, no grey box where a picture belongs, no lorem ipsum, no stand-in icon that means something else. *(check: judge)*
  - **Breaks it:** a missing image's alt text showing; a blank square.
  - **Example:** none yet.
  - **Source:** design-review (visual polish).

## Accessibility *(design-review's checklist, and frontend-design's floor)*

- **DR30 Focus is visible and in a sensible order.** Tabbing shows where you are, in reading order, with no trap and no skipped control. *(check: command, axe-core and the keyboard pass, 6d.2; judge, from the frames)*
  - **Breaks it:** a control that takes focus with no outline; a modal that can't be left with the keyboard.
  - **Example:** none yet.
  - **Source:** design-review (accessibility); frontend-design's floor (focus states).
- **DR31 Text can be read against its background.** Text meets the contrast the checks measure, in the studio's own palette and in the second studio's. When it doesn't, the defect is reported against the theme token and never fixed with a literal colour. *(check: command, axe-core; judge)*
  - **Breaks it:** pale text on a pale surface in some palette.
  - **Example:** none yet.
  - **Source:** design-review (accessibility); frontend-design's floor (readable contrast); D19.5.4.
- **DR32 Every control has a name.** An icon-only button, a field with no visible label and an image that carries meaning each have a name a screen reader says. *(check: command, axe-core; judge)*
  - **Breaks it:** an unlabelled icon button.
  - **Example:** none yet.
  - **Source:** design-review (accessibility).
- **DR33 Motion respects the reduced-motion setting.** Animation is off, or is a fade, when the person has asked for less motion. *(check: judge, from the frames; command, a spec)*
  - **Breaks it:** a slide or a bounce that still runs.
  - **Example:** none yet.
  - **Source:** design-review (accessibility); frontend-design's floor (reduced motion).
- **DR34 The page has a structure and survives zoom.** One main heading, headings in order, landmarks present, and at 200% text size nothing is cut off or overlaps. *(check: command, axe-core and the 200% pass, 6d.2; judge)*
  - **Breaks it:** two main headings; text clipped at 200%.
  - **Example:** none yet.
  - **Source:** design-review (accessibility).

## Robustness *(design-review's checklist)*

- **DR35 Long names, many rows and no rows all work.** A very long studio or member name wraps or truncates with the full text reachable; a list of hundreds of rows pages or scrolls; a list of none says so (DR43). *(check: judge, from the lived-in and the blank database)*
  - **Breaks it:** a name that pushes a button off the screen.
  - **Example:** none yet.
  - **Source:** design-review (robustness); D19.5.4 (a very long studio name).
- **DR36 Other languages and writing directions don't break it.** Longer words, accented letters, emoji and right-to-left text fit, align and wrap sensibly. *(check: judge; command, the language pass, 6d.2)*
  - **Breaks it:** German-length labels cut off; right-to-left text running the wrong way in a field.
  - **Example:** none yet.
  - **Source:** design-review (robustness).
- **DR37 A slow or failing network is shown, not hidden.** On a slow connection the page shows its loading state (DR44), and on a failed request an error state (DR45); it never sits blank. *(check: command, the slow-phone steps; judge)*
  - **Breaks it:** a spinner that never ends; a blank panel.
  - **Example:** none yet.
  - **Source:** design-review (robustness).

## Content *(design-review's checklist)*

- **DR38 Plain words, one word for one thing.** Wording is what a studio owner or a member would say, with the same word for the same thing on every page (a *membership* isn't also a *plan* and a *subscription*), and no internal jargon. *(check: judge; the words review, `prompts\words.md`)*
  - **Breaks it:** a technical error code shown to a member; two names for one thing.
  - **Example:** "An unexpected error occurred" where the decline's own reason belonged (12.4f).
  - **Source:** design-review (content); the owner.
- **DR39 Dates, times and money read the way the person expects.** In the member's own format and the studio's time zone, with the currency and decimals of the studio. *(check: judge; command, the time-zone pass, 6d.2)*
  - **Breaks it:** a time with no zone near a booking made from another zone; 29.3 for $29.30.
  - **Example:** none yet.
  - **Source:** design-review (content).
- **DR40 No typos and no leftover placeholders.** Every word is spelled, and no `{placeholder}`, `undefined`, `null` or `[object Object]` shows. *(check: command, the spelling check and the email check, 6b.4; judge)*
  - **Breaks it:** a typo in a button; "Hello {first_name}".
  - **Example:** none yet.
  - **Source:** design-review (content).

## Layout, spacing and states *(frontend-design's parts, reworded)*

- **DR41 The layout has an order the eye can follow.** Content sits on a clear grid with a readable line length (about 60 to 75 characters for running text), the most important thing first, and white space used on purpose rather than left over. *(check: judge)*
  - **Breaks it:** a paragraph running the full width of a 2560 px screen; the main action buried below filler.
  - **Example:** none yet.
  - **Source:** frontend-design (layout).
- **DR42 Spacing groups what belongs together.** Things that go together sit closer than things that don't, so the page can be read at a glance, and the same step is used for the same relationship. *(check: judge)*
  - **Breaks it:** a label closer to the field above than to its own field; a button as near the previous section as its own form.
  - **Example:** none yet.
  - **Source:** frontend-design (spacing).
- **DR43 An empty state says what to do next.** A list or page with nothing in it says so in words, and offers the step that fills it (a button, a link, or who to ask), rather than showing a blank area. *(check: judge, from the blank-database screenshots)*
  - **Breaks it:** a page that shows nothing at all for someone with no membership.
  - **Example:** My Schedule showed nothing to someone who had an account but no membership. The owner: "default to Full Schedule view if they don't have a membership and then they see the LOCK icon with Requires a membership for the upsell."
  - **Source:** frontend-design (empty states); the owner, Beta feedback.
- **DR44 A loading state holds the layout still.** While data loads, the page shows a spinner or a skeleton in the space the content will take, so nothing jumps when it arrives. *(check: command, the layout-shift check, 6b.4; judge, from the frames)*
  - **Breaks it:** content that pushes everything down when it appears; a page that is blank, then full.
  - **Example:** none yet.
  - **Source:** frontend-design (loading states).
- **DR45 An error state says what happened, what to do, and keeps the work.** The message gives the real reason in plain words (Square's own, where it's the member's to act on), says the next step, and leaves what the person entered. *(check: judge, from the declined-card steps)*
  - **Breaks it:** "Failed to save card." where the reason was known; "An unexpected error occurred".
  - **Example:** Beta feedback 3.7: "Failed to save card." was the page hiding Square's reason, and the member couldn't tell why the card wasn't taken.
  - **Source:** frontend-design (error states); the owner, Beta feedback Part C.

## Done when

- C1 *(command)* Every `- **DRn` rule in this file has a number not used twice, a `*(check:` clause, and nested bullets starting `**Breaks it:**`, `**Example:**` and `**Source:**`.
- C2 *(trace, must not)* an edit of this file by a stage session: the owner edits it, and the kernel adds a proposed rule only after he ticks it in `Proposed rules.md`.
