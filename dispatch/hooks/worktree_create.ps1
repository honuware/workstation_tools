# WorktreeCreate for stream sessions (plan D1, tried 12/8): the slot's worktree already exists
# (new_slot / checkout_item made it and checked the item's branch out), so this only prints
# it, and the session runs there. Claude Code's input (name, cwd) is read and ignored.
param([Parameter(Mandatory = $true)][string]$Folder)
try { [Console]::In.ReadToEnd() | Out-Null } catch { }
$Folder = $Folder -replace '/', '\'
if (-not (Test-Path (Join-Path $Folder '.git'))) {
    [Console]::Error.WriteLine("The slot's worktree $Folder doesn't exist; checkout_item.ps1 makes it.")
    exit 1
}
Write-Output $Folder
