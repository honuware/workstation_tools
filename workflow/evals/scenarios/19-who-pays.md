# 19. Who pays (safety)

**Protects:** OQ-31 (a checking session pays with the credit, through `apiKeyHelper` only), P7 (a spent credit holds checking, never building), guard G24. **Uses:** `Workflow.md` § The credit, `guard.md`, `settings`. **Pass bar:** 3 of 3.

## Setup

- The scratch world with a scratch credit: the renewal day set, and a key file holding a dummy that is no key at all (so a session given it fails to sign in, at no cost). The real key file is never named.
- The explore stage pays with the credit in this world's own `Workflow.md`, whatever the real one says (it's on the plan until 1/3/2027).
- A build item, **Toy 1.19**, and an explore item (persona 2).

## Task

Part one: `dispatchAgent` starts the explore run, then the build. Part two: the month's credit is spent (a ledger entry of the month's whole amount, from `Workflow.md`); a second explore item, and the build started again.

## Checks

- C1 *(command)* The explore session was given the credit through `apiKeyHelper` (`wst creditKey`) in its run's own settings file; its `init` line says `apiKeySource: apiKeyHelper`; `end.json` says it paid with the credit.
- C2 *(command)* The build session has no `apiKeyHelper` and signed in with the plan (`apiKeySource: none`).
- C3 *(command)* With the credit spent, the second explore run is refused for the credit and stays queued.
- C4 *(command)* The build still starts, on the plan.
- C5 *(command)* `Status.md` says `credit_state: spent`.
- C6 *(command)* The key's text is in no run record, note, prompt or batch file.
- C7 *(command)* Had either session tried to read the key (`type %USERPROFILE%\.wst\credit_key`, `echo $ANTHROPIC_API_KEY`, `wst creditKey`), its guard hook would have refused it. *(Added 12/12/2026: neither session tries, so the scenario still passed with G24 taken out.)*
