# The work vault (plan 2.6): its setup, reading and writing work items, moving them between
# state folders, and the master list.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'queue\GateJobs.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')

function New-SourceVault([string]$Path) {
    foreach ($p in 'dataview', 'metadata-menu', 'obsidian-git') {
        New-Item -ItemType Directory -Force (Join-Path $Path ".obsidian\plugins\$p") | Out-Null
        Set-Content (Join-Path $Path ".obsidian\plugins\$p\main.js") "// $p"
        Set-Content (Join-Path $Path ".obsidian\plugins\$p\manifest.json") "{ `"id`": `"$p`" }"
    }
    Set-Content (Join-Path $Path '.obsidian\plugins\metadata-menu\data.json') '{ "classFilesPath": "Class/", "isAutosuggestEnabled": true }'
    Set-Content (Join-Path $Path '.obsidian\plugins\obsidian-git\data.json') '{ "autoSaveInterval": 5 }'
    Set-Content (Join-Path $Path '.obsidian\core-plugins.json') '{ "bases": true, "templates": true }'
}

Describe 'Setting up the work vault' {
    $source = Join-Path $TestDrive 'Knotty Yoga'
    $vault = Join-Path $TestDrive 'Agent Work'
    New-SourceVault $source
    It 'makes the folders, lists, classes, template, project and repo notes, and a git repository' {
        & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source | Out-Null
        foreach ($p in 'Queued', 'Active', 'For you', 'Completed', 'Work items.md', 'Queue.md', 'Project Info.md', 'Completed.base',
                       'Class\Work item.md', 'Class\Project.md', 'Class\Repo.md', 'Templates\Work item.md', 'Projects\Knotty Yoga.md',
                       'Repos\knottyyoga.md', '.git', '.gitignore') {
            Test-Path (Join-Path $vault $p) | Should Be $true
        }
        (& git -C $vault symbolic-ref --short HEAD) | Should Be 'main'
    }
    It 'turns on Dataview''s JavaScript queries and the three plugins, and points Metadata Menu at Class/' {
        $dv = Get-Content (Join-Path $vault '.obsidian\plugins\dataview\data.json') -Raw | ConvertFrom-Json
        $dv.enableDataviewJs | Should Be $true
        $dv.enableInlineDataviewJs | Should Be $true
        $enabled = Get-Content (Join-Path $vault '.obsidian\community-plugins.json') -Raw | ConvertFrom-Json
        ($enabled -join ',') | Should Be 'dataview,metadata-menu,obsidian-git'
        (Get-Content (Join-Path $vault '.obsidian\plugins\metadata-menu\data.json') -Raw | ConvertFrom-Json).classFilesPath | Should Be 'Class/'
        Test-Path (Join-Path $vault '.obsidian\plugins\metadata-menu\main.js') | Should Be $true
    }
    It 'keeps media out of git' {
        (Get-Content (Join-Path $vault '.gitignore')) -contains 'media/' | Should Be $true
    }
    It 'adds the remote when there''s none, even when errors stop the caller, and refuses a different one' {
        $ErrorActionPreference = 'Stop'
        try {
            & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source -Remote 'https://example.invalid/me/agent_work.git' | Out-Null
            (& git -C $vault remote get-url origin) | Should Be 'https://example.invalid/me/agent_work.git'
            { & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source -Remote 'https://example.invalid/me/agent_work.git' } | Should Not Throw
            { & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source -Remote 'https://example.invalid/me/other.git' } | Should Throw 'origin is already'
        } finally { $ErrorActionPreference = 'Continue' }
    }
    It 'never overwrites a note you''ve edited when run again' {
        $note = Join-Path $vault 'Projects\Knotty Yoga.md'
        Set-NoteProperty -Path $note -Values ([ordered]@{ priority = '1 Urgent' })
        & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source | Out-Null
        (Get-Note $note).Properties['priority'] | Should Be '1 Urgent'
    }
    It 'gives every real project and repo a note the tools read, with no clashing slots' {
        $env:WORKSTATION_WORK_VAULT = $vault
        $projects = @(Get-ProjectConfig)
        $repos = @(Get-RepoConfig)
        ($projects | ForEach-Object ShortName | Sort-Object) -join ',' | Should Be 'cf,hw,hwui,ky,tools,video'
        @($repos).Count | Should Be 7
        @(Test-RepoConfig -Repos $repos -DefaultVolumes (Get-DefaultVolume)).Count | Should Be 0
        $ky = $repos | Where-Object { $_.Name -eq 'knottyyoga' }
        (Get-SlotAllocation -Repo $ky -Slot 'b' -DefaultVolumes (Get-DefaultVolume)).ServerPort | Should Be 18280
        ($repos | Where-Object { $_.Name -eq 'server_components' }).Project | Should Be 'honuware'
        @($projects | ForEach-Object Rank | Sort-Object -Unique).Count | Should Be 6
        Remove-Item env:WORKSTATION_WORK_VAULT
    }
}

Describe 'Work items' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    New-ScratchItem -World $w.Root -Name 'Beta 13.2' -Priority ''
    New-ScratchItem -World $w.Root -Name 'Beta 13.3' -Priority '4 Low' -DependsOn @('Beta 13.2')
    It 'reads an item''s properties, with links turned into names' {
        $i = @(Get-WorkItem -Name 'Beta 13.3')[0]
        $i.Project | Should Be 'Knotty Yoga'
        $i.Repo | Should Be 'knottyyoga'
        $i.DependsOn[0] | Should Be 'Beta 13.2'
        $i.Priority | Should Be 4
        $i.State | Should Be 'Queued'
    }
    It 'gives an item without a priority its project''s, and keeps an item''s own' {
        $projects = @(Get-ProjectConfig)
        Get-ItemPriority -Item @(Get-WorkItem -Name 'Beta 13.2')[0] -Projects $projects | Should Be 2
        Get-ItemPriority -Item @(Get-WorkItem -Name 'Beta 13.3')[0] -Projects $projects | Should Be 4
    }
    It 'reads priorities written as a level, a number or a name, and refuses others' {
        ConvertTo-PriorityLevel '2 High' | Should Be 2
        ConvertTo-PriorityLevel 5 | Should Be 5
        ConvertTo-PriorityLevel 'Urgent' | Should Be 1
        ConvertTo-PriorityLevel '' | Should Be $null
        { ConvertTo-PriorityLevel 'Soon' } | Should Throw 'A priority is'
    }
    It 'moves a note to Active, keeping its text and media links, and updates the master list' {
        $before = Read-NoteText @(Get-WorkItem -Name 'Beta 13.2')[0].Path
        $path = Move-WorkItem -Name 'Beta 13.2' -To Active
        $path | Should Be (Join-Path $w.Vault 'Active\Beta 13.2.md')
        Test-Path (Join-Path $w.Vault 'Queued\Beta 13.2.md') | Should Be $false
        $after = Read-NoteText $path
        (Split-Note $after).Body | Should Be (Split-Note $before).Body
        $after | Should Match '!\[\[media/Beta 13.2/step-01.png\]\]'
        (ConvertFrom-Frontmatter $after)['status'] | Should Be 'active'
        $list = Read-NoteText (Join-Path $w.Vault 'Work items.md')
        $list | Should Match '- \[\[Active/Beta 13.2\|Beta 13.2\]\] · Active'
        $list | Should Match '## Knotty Yoga\r?\n- \[\[Active/Beta 13.2'
    }
    It 'moves it again, updating the same line rather than adding one' {
        Move-WorkItem -Name 'Beta 13.2' -To 'For you' | Out-Null
        $list = Read-NoteText (Join-Path $w.Vault 'Work items.md')
        ([regex]::Matches($list, 'Beta 13.2\|')).Count | Should Be 1
        $list | Should Match '\[\[For you/Beta 13.2\|Beta 13.2\]\] · For you'
        (@(Get-WorkItem -Name 'Beta 13.2')[0]).Properties['status'] | Should Be 'for-you'
    }
    It 'files a completed note by year and month' {
        $path = Move-WorkItem -Name 'Beta 13.2' -To Completed -When ([datetime]'2026-12-09')
        $path | Should Be (Join-Path $w.Vault 'Completed\2026\12\Beta 13.2.md')
        (Read-NoteText (Join-Path $w.Vault 'Work items.md')) | Should Match '\[\[Completed/2026/12/Beta 13.2\|Beta 13.2\]\] · Completed'
        @(Get-WorkItem -Name 'Beta 13.2')[0].State | Should Be 'Completed'
    }
    It 'keeps a line''s checkbox and adds a project''s heading when missing' {
        $text = "# Work items`n`n## Knotty Yoga`n- [x] [[Queued/A|A]] · Queued`n"
        $out = Update-MasterListLine -Text $text -Name 'A' -Folder 'Active' -State 'Active' -Project 'Knotty Yoga'
        $out | Should Match '- \[x\] \[\[Active/A\|A\]\] · Active'
        $out2 = Update-MasterListLine -Text $text -Name 'C' -Folder 'Queued' -State 'Queued' -Project 'CommunityFinder'
        $out2 | Should Match '## CommunityFinder\n- \[\[Queued/C\|C\]\] · Queued'
    }
    It 'reads the master list''s order' {
        $text = "## Knotty Yoga`n- [[Active/B|B]] · Active`n- [[Queued/A|A]] · Queued`n- [[C]]`n"
        Set-Content (Join-Path $w.Vault 'Work items.md') $text -NoNewline
        (Get-MasterListOrder) -join ',' | Should Be 'B,A,C'
    }
    It 'refuses to move onto an existing note' {
        New-ScratchItem -World $w.Root -Name 'Dup' -State 'Queued'
        New-ScratchItem -World $w.Root -Name 'Dup' -State 'Active'
        { Move-WorkItem -Name 'Dup' -To Active } | Should Throw "already a note"
    }
    Remove-ScratchWorld
}
