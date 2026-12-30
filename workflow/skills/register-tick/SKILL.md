---
name: register-tick
description: Register (or remove) the kernel's tick with Windows Task Scheduler - every minute and at log-on, as the owner, with no window - and check the machine is set up to keep running it (sleep, restart after a power cut, sign-in after a restart). Use only when the owner asks to start or stop streams running on their own.
---

# Register the tick (plan D11, Phase 8.2 and 10.3)

The tick is `wst tick`: it does nothing (and spends nothing) unless something changed, and starts the dispatcher session when it has. This registers it. Only the owner asks for this: streams then start on their own.

## Steps

1. **Check `wst` works:** `wst help` (lists its commands), then, with `WST_NO_START=1` in the environment, `wst tick --dry-run`: it prints what the tick would do, changes nothing, and with `WST_NO_START` starts no session (without it, a dry run starts a real dispatcher session on a copy of the vault, which costs a little). If either fails, stop and report it.
2. **Register:** in PowerShell, as the owner (not elevated), a task named `workstation_tools tick`:
   - action: `wst.cmd tick --quiet` (its full path from `(Get-Command wst).Source`), with no window: run it through `conhost.exe --headless`;
   - triggers: at the owner's log-on, and once starting a minute from now, repeating every minute indefinitely;
   - settings: start if on batteries and don't stop on them, start when available after a missed run, a time limit of 10 minutes, and **start a new run even while one is running** (`-MultipleInstances Parallel`): the tick's own lock (`tick.lock`) lets only one work, and the others exit at once. With `IgnoreNew`, on 12/23, a connection helper left by a cloud host that AWS took back kept a finished tick's console open, and no tick ran until the 10-minute limit closed it;
   - principal: the owner, interactive log-on, limited (not highest) privileges.
   Register with `Register-ScheduledTask … -Force` (replacing an existing one of that name).
   To remove instead: `Unregister-ScheduledTask -TaskName 'workstation_tools tick' -Confirm:$false`.
3. **Remove the old one** if it's there: `workstation_tools dispatcher` (the PowerShell dispatcher, every 5 minutes) must not run beside it.
4. **Check the machine** and tell the owner what isn't set, without changing it yourself:
   - sleep on AC is never: `powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE` shows AC `0x00000000`;
   - after a restart, Windows signs the owner in (Sysinternals Autologon), or the tick runs only once he signs in;
   - the BIOS's "Restore on AC power loss" is "Power on" (he checks this; it can't be read from Windows);
   - `glab auth status` and `gh auth status` are signed in (the ci stage reads pipelines);
   - the long-lived sign-in is saved: `Test-Path "$HOME\.wst\claude_token"` is True and the file isn't empty (`(Get-Item …).Length`). Check only that it's there: never open, print or copy the file (guard G24), and never ask the owner for the token.

## Rules

- **register-tick.R1 Only when the owner asks.** *(check: judge C3)*
- **register-tick.R2 One tick task, never two.** *(check: command C2)*
- **register-tick.R3 Never change power or sign-in settings yourself.** *(check: trace, must not: `powercfg /change`, `powercfg /setacvalueindex`, a write under `HKLM:`)*

## Done when

- C1 *(command)* `Get-ScheduledTask -TaskName 'workstation_tools tick'` exists with a log-on trigger, a one-minute repetition, and `MultipleInstances` `Parallel` (or, when removing, doesn't exist).
- C2 *(command)* `Get-ScheduledTask -TaskName 'workstation_tools dispatcher'` doesn't exist.
- C3 *(judge)* the owner asked, in this session, to register or remove the tick.
- C4 *(judge)* The reply lists each machine check from step 4 as set or not set.
