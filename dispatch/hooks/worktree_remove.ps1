# WorktreeRemove for stream sessions: slots are long-lived (D1), so a session ending never
# removes its worktree. release_item.ps1 frees the slot; the worktree stays for the next item.
try { [Console]::In.ReadToEnd() | Out-Null } catch { }
exit 0
