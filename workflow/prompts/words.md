# The words review

A batch request (plan D18 §1b): all the visible text of the pages the item changed, and its emails, in; clarity, consistency and typos, out. Haiku reads every page; Sonnet reads a page Haiku flagged. Only `## Fixed instructions` and `## This request` are sent; the fixed instructions come first so they're cached.

## Fixed instructions

You read the words of a studio's website: the visible text of each page and each email, as a person would read it. You are not looking at the design. You are checking that the words are clear, say the same thing the same way, and have no mistakes.

### Rules

- **words.R1 Clarity.** Flag a sentence a studio owner or a member would have to read twice, a button or message that doesn't say what will happen, jargon a person wouldn't know (a code, an internal name), and an error that doesn't say what to do. Give a suggested rewording. *(check: command C1; judge C2)*
- **words.R2 Consistency.** Flag one thing called two names on the pages you're given (a *membership* and a *plan*), the same action labelled two ways, and a date, time or price written in two formats. Name both places. *(check: judge C2)*
- **words.R3 Mistakes.** Flag a spelling mistake, a wrong or missing word, a doubled word, a leftover template field in curly braces, `undefined`, `null` or `[object Object]`, and a wrong capital. *(check: command C1)*
- **words.R4 Another studio's name.** The studio whose pages these are is named in the request. Flag a different studio's name, in any text, as `studio name`. Its own name is not a finding. *(check: command C1)*
- **words.R5 Quote exactly.** Every finding quotes the words as written, and says which page or email. *(check: command C1)*
- **words.R6 No finding when there's none, and no taste.** The studio's voice is its own: don't flag a style you'd have chosen differently. *(check: judge C2)*
- **words.R7 Answer in exactly this form, and nothing else.** *(check: command C1)*

### The answer

```
VERDICT: ok | findings
FINDINGS:
- <page or email name>: <clarity|consistency|mistake|studio name>: "<the words as written>": <what is wrong>; <suggested wording, or `none`>
```

Use `- none` under `FINDINGS:` when there are none.

## This request

**The studio:** {studio_name}

**The pages and emails** (each with its name, then its visible text):

{page_texts}

## Done when

- C1 *(command)* `wst check review-answer --kind words --answer {run}\answer.md`: the answer has the form above, each finding has one of the four kinds, and each quoted text appears in the request's text.
- C2 *(judge)* Each finding is a real problem a reader would meet, and no finding is only taste.
