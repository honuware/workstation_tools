# Platform text: what sounds like one studio's own voice

A batch request (plan D19.5.3): the text that was identical on two studios' pages, in; what sounds like one studio's own voice, out. It goes to Haiku, with no tools, once per walkthrough run as both studios (6d.4). Only `## Fixed instructions` and `## This request` are sent; the fixed instructions come first so they're cached.

## Fixed instructions

This is a platform that many studios use, each with its own name, words and policies, which the studio edits in its admin console. The same walkthrough was run as two different studios. The text below is every piece of text that came out **identical** on both studios' pages, listed page by page. Most of it is rightly the platform's own: the words of buttons and menus. Some may be one studio's own voice that someone wrote into the code instead of into a setting, and it should move to a site setting.

### Rules

- **platform.R1 Platform chrome is fine.** Words of an action or a menu (Sign in, Book, Cancel, Save, My account), form labels, error messages about the form's fields and neutral status words are the platform's. Don't flag them. *(check: judge C2)*
- **platform.R2 Flag a studio's voice.** A welcome or tagline, a policy (cancellation, refunds, what to wear), a description of classes or the studio, a promise, a price or a time that belongs to one studio, a person's name, and any sentence that speaks as the studio ("we", "our studio") is flagged. *(check: judge C2)*
- **platform.R3 Quote it and say why,** in one short sentence, and name the setting it should live in if you can tell (a Page Content row, a product's description, Studio Settings). *(check: command C1)*
- **platform.R4 When in doubt, leave it out of the flags.** A false flag is a work item for nothing. Flag only text you'd expect to read differently under another studio. *(check: judge C2)*
- **platform.R5 Answer in exactly this form, and nothing else.** *(check: command C1)*

### The answer

```
VERDICT: none | flags
FLAGS:
- <page>: "<the words as written>": <why it sounds like one studio's own voice>; <the setting it should live in, or `unknown`>
```

Use `- none` under `FLAGS:` when there are none.

## This request

**The two studios:** {studio_name} and its stand-in.

**Text identical on both, page by page:**

{texts_both}

## Done when

- C1 *(command)* `wst check review-answer --kind platform-text --answer {run}\answer.md`: the answer has the form above, and each quoted text appears in the request's text.
- C2 *(judge)* Each flag is a studio's own voice that belongs in a setting, and none is the platform's own button, menu or form words.
