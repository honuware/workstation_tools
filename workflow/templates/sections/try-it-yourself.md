# Format: Try it yourself

Written by the walkthrough stage under `## Try it yourself` in the work-item note, after the walkthrough's last run. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Only what the recording can't show: real payments in Square's sandbox form, email arriving, timing (a reminder an hour before class, a renewal at month's end), a second device. Anything the recording already shows is left out.
2. If there's nothing like that, the whole section is the one line `Nothing: the recording shows it all.`
3. Otherwise: one line saying what it covers, ending with a colon, then numbered steps, one action each, in the order the owner does them. Each step: the exact label in bold (`**Pay**`), then on the same line `Expect:` and what he should see, quoted where it's text on screen.
4. Start from where the owner is (his own `ng serve` at `localhost:4200` and his own server), never from a slot's ports, a database name or a `curl` command; no SQL, no "open Manage Data".
5. A purchase is made **on the site**, never by calling the API.
6. Test card numbers and amounts are written out (`4000 0000 0000 0002`), since he types them.
7. Never anyone's email address: write "the member's inbox" or `person@example.com`.
8. Never a raw `<` outside a code span: write `\<`.
9. One blank line after the heading and before the next `## ` heading; no trailing blank lines inside.

## Example

```markdown
## Try it yourself

Typing a new card into Square's own form (the walkthrough uses a saved card, because Square's form is in a frame the recording can't type into):
1. Sign in as a member with no membership, open **Memberships**, and click **Buy** on **Unlimited Monthly**. Expect: the checkout, with **Add a Card**.
2. Click **Add a Card**, and type `4000 0000 0000 0002`, any future date, CVV `111` and postal code `94103`. Click **Pay**. Expect: "Your card was declined. Try another card." under the card, and **Pay** enabled.
3. Click **Add a Card** again and type `4111 1111 1111 1111` with the same details. Click **Pay**, then open **My Membership**. Expect: **Unlimited Monthly**.
4. Look in the member's inbox. Expect: one receipt, for the second card only; nothing for the declined one.
```

When the recording covers everything:

```markdown
## Try it yourself

Nothing: the recording shows it all.
```

## Facts it must agree with

- Every label in bold exists in the UI on the branch (the validator's judge checks the screenshots and the templates), and every "Expect" quote matches the text the code shows (the same wording as the walkthrough's Expects where they overlap).
- A step here must not duplicate a step in `walkthrough.json`: if the recording shows it, it doesn't belong here.
- Square sandbox card numbers are the sandbox's published test values, never a real card.
