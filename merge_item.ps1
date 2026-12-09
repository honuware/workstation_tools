<#
.SYNOPSIS
  Merges a signed-off work item (plan D6, D15, 2.8), in three steps the merge stage runs.

.DESCRIPTION
  -Prepare   merges the item's branch into the main branch in its slot's worktree (a detached
             HEAD), once everything it's built on has merged. Lists the files in conflict,
             if any, and leaves the merge in progress to resolve.
  -Summary   adds the completion summary (a JSON file: built, choices, review, tweaks, gates,
             each a list of lines) under the item's phase in its plan doc, with the merge
             commit and a link to the item's note. Nothing else in the plan doc changes.
  -Finish    fast-forwards the main branch, in your checkout, to the tested merge; deletes the
             branch, makes the migration number permanent and frees the slot. If your checkout
             can't fast-forward, the merge is kept on <branch>-merged and the item waits for you.
  Never pushes.

.EXAMPLE
  .\merge_item.ps1 -Item 'Beta 13.2' -Prepare
  .\merge_item.ps1 -Item 'Beta 13.2' -Summary C:\temp\summary.json
  .\merge_item.ps1 -Item 'Beta 13.2' -Finish
#>
param(
    [Parameter(Mandatory = $true)][string]$Item,
    [switch]$Prepare, [string]$Summary, [switch]$Finish
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'queue\GateJobs.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Slots.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Stacks.psm1')

if ($Prepare) {
    $conflicts = @(Start-ItemMerge -Item $Item)
    if ($conflicts.Count) { "Merged with conflicts in:"; $conflicts | ForEach-Object { "  $_" }; exit 2 }
    'Merged cleanly; run the gates on the merged tree.'
}
if ($Summary) {
    $it = @(Get-WorkItem -Name $Item)[0]
    if (-not $it.Doc -or -not $it.Phase) { throw "$Item has no doc or phase to write the summary under." }
    $repo = @(Get-RepoConfig | Where-Object { $_.Name -eq $it.Repo })[0]
    $folder = (Get-SlotAllocation -Repo $repo -Slot $it.Slot).Folder
    $commit = @(Invoke-Git $folder rev-parse HEAD)[0]
    $parts = [IO.File]::ReadAllText($Summary).TrimStart([char]0xFEFF) | ConvertFrom-Json
    $lines = Get-CompletionSummary -Summary $parts -Item $Item -MergeCommit $commit -ItemLink (Get-ObsidianLink -Vault (Get-WorkVaultPath) -Path $it.Path)
    Write-CompletionSummary -Doc $it.Doc -Phase $it.Phase -SummaryLines $lines
    "Completion summary written under $($it.Phase) in $($it.Doc)."
}
if ($Finish) {
    $r = Complete-ItemMerge -Item $Item
    if ($r.Merged) { "$Item merged: master is $($r.Commit.Substring(0, 7)). Push when you're ready." }
    else { "Merged as $($r.Commit.Substring(0, 7)), kept on $($r.Kept): $($r.Reason)."; exit 3 }
}
