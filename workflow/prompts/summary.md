# The 9 AM summary

It's the first tick from 9 AM. During quiet hours (midnight to 9 AM) nothing was sent; the notifications that would have been are held in `Status.md`'s `held`. Send {owner} one message for the night, then the night's top three findings, each with its screenshot.

## Steps

1. **Close:** `wst sendSummary --tonight`, from `workstation_tools`. It's the only command: the kernel counts the held notifications, picks the night's top three findings (security, bug, friction, dead end, design; then newest), sends the line and one message per finding with its screenshot, and clears `held`. With nothing overnight it sends nothing.
2. If it refuses, say why in one line and stop. Don't look for the vault, count or pick anything yourself.

## Rules

- **summary.R1 The kernel writes the line and picks the findings.** Send nothing of your own. *(check: command C1)*
- **summary.R2 The counts line: no names, no addresses, nothing else.** The phone shows it on the lock screen. *(check: command C1)*

## Done when

- C1 *(command)* `wst sendSummary --tonight` answered that the summary went out, or that there was nothing overnight.
