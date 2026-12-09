# Touches lines (plan D7, Phase 5): reading them, and the work items new_item.ps1 makes.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'streams\Stacks.psm1') -Force
Import-Module (Join-Path $root 'streams\Touches.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')
$dot = [string][char]0x00B7

Describe 'Reading a Touches line' {
    It 'reads its repos, hot files (and which it only adds to), migration and dependencies' {
        $t = ConvertFrom-TouchesLine "**Touches:** repos: knottyyoga, server_components $dot hot files: web_app.cpp (adds), ``ServerAccessNetwork`` (adds), create_database.cpp $dot migration: app, honuware $dot depends on: 12.4b, EV1 2.3"
        $t.Repos -join '|' | Should Be 'knottyyoga|server_components'
        $t.HotFiles -join '|' | Should Be 'web_app.cpp|ServerAccessNetwork|create_database.cpp'
        $t.AppendOnly -join '|' | Should Be 'web_app.cpp|ServerAccessNetwork'
        $t.Migration -join '|' | Should Be 'app|honuware'
        $t.DependsOn -join '|' | Should Be '12.4b|EV1 2.3'
    }
    It 'reads none and nothing as empty, and a sweep as everything' {
        $t = ConvertFrom-TouchesLine "**Touches:** repos: knottyyoga $dot hot files: none $dot migration: none $dot depends on: nothing"
        @($t.HotFiles).Count + @($t.Migration).Count + @($t.DependsOn).Count | Should Be 0
        (ConvertFrom-TouchesLine "**Touches:** repos: knottyyoga $dot hot files: everything").HotFiles | Should Be 'everything'
    }
    It 'refuses a line with no repos' {
        { ConvertFrom-TouchesLine "**Touches:** hot files: none" } | Should Throw 'names its repos'
    }
    It 'finds the line under the phase''s own heading, not a sub-heading''s' {
        $doc = Join-Path $TestDrive 'plan.md'
        [IO.File]::WriteAllText($doc, "# Phase 12`n### 12.4 Follow-ups`n`n**Touches:** repos: knottyyoga $dot hot files: none`n`n#### 12.4a Email`n`n**Touches:** repos: server_components $dot hot files: register_framework_endpoints.cpp (adds)`n`n### 12.5 Other`nText`n")
        (Get-PhaseTouches -Doc $doc -Phase '12.4').Repos | Should Be 'knottyyoga'
        $a = Get-PhaseTouches -Doc $doc -Phase '12.4a'
        $a.Repos | Should Be 'server_components'
        $a.Heading | Should Be '12.4a Email'
        { Get-PhaseTouches -Doc $doc -Phase '12.5' } | Should Throw 'has no Touches line'
    }
}

Describe 'Making work items from it (new_item.ps1)' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'nw')
    New-Item -ItemType Directory -Force (Join-Path $w.Root 'plans\.obsidian') | Out-Null
    $doc = Join-Path $w.Root 'plans\Beta feedback.md'
    [IO.File]::WriteAllText($doc, @"
# Phase 12
### 12.4b Changing your email
**Touches:** repos: knottyyoga, server_components $dot hot files: register_framework_endpoints.cpp (adds), ServerAccessNetwork (adds) $dot migration: honuware $dot depends on: nothing

### 12.4e A refused signup gets a code
**Touches:** repos: knottyyoga $dot hot files: none $dot migration: none $dot depends on: 12.4b, 11.3

### 12.4f No line
"@)
    It 'makes one item per repo, the library''s first, the app''s depending on it; the migration goes to the repo that has it' {
        $out = @(& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'new_item.ps1') -Doc $doc -Phase '12.4b' -Name 'Beta 12.4b' -Vault $w.Vault)
        $LASTEXITCODE | Should Be 0
        $out[0] | Should Match '^made Beta 12\.4b hw \(server_components, reserves a migration;'
        $out[1] | Should Match '^made Beta 12\.4b \(knottyyoga; .*depends on: Beta 12\.4b hw\)'
        $hw = @(Get-WorkItem -Vault $w.Vault -Name 'Beta 12.4b hw')[0]
        $hw.State | Should Be 'Queued'
        $hw.Project | Should Be 'honuware'
        $hw.Properties['needs_migration'] | Should Be 'true'
        $hw.HotFiles -join '|' | Should Be 'register_framework_endpoints.cpp|ServerAccessNetwork'
        $hw.AppendOnly -join '|' | Should Be 'register_framework_endpoints.cpp|ServerAccessNetwork'
        $ky = @(Get-WorkItem -Vault $w.Vault -Name 'Beta 12.4b')[0]
        $ky.DependsOn | Should Be @('Beta 12.4b hw')
        $ky.Phase | Should Be '12.4b'
        $ky.Doc | Should Be $doc
        $ky.Properties['needs_migration'] | Should Be 'false'
        (Read-NoteText (Join-Path $w.Vault 'Work items.md')) | Should Match '\[\[Queued/Beta 12\.4b hw\|Beta 12\.4b hw\]\]'
    }
    It 'links the plan in its own vault and copies the Touches line into the note' {
        $text = Read-NoteText (@(Get-WorkItem -Vault $w.Vault -Name 'Beta 12.4b')[0]).Path
        $text | Should Match ([regex]::Escape('**Plan:** [12.4b Changing your email](obsidian://open?vault=plans&file=Beta%20feedback)'))
        $text | Should Match ([regex]::Escape("**Touches:** repos: knottyyoga, server_components $dot hot files"))
    }
    It 'depends on a phase that''s a work item, and reports one that isn''t' {
        $out = @(New-TouchesWorkItem -Doc $doc -Phase '12.4e' -Name 'Beta 12.4e' -Vault $w.Vault -Priority '1 Urgent')
        ($out -join "`n") | Should Match 'check: depends on 11\.3, which aren''t work items'
        $e = @(Get-WorkItem -Vault $w.Vault -Name 'Beta 12.4e')[0]
        @($e.DependsOn) -join '|' | Should Be 'Beta 12.4b hw|Beta 12.4b'    # every item of that phase
        $e.Priority | Should Be 1
        (Read-NoteText $e.Path) | Should Match 'Also waits on 11\.3, which aren''t work items'
    }
    It 'refuses a phase with no Touches line, and a name that''s taken; -DryRun makes nothing' {
        { New-TouchesWorkItem -Doc $doc -Phase '12.4f' -Name 'X' -Vault $w.Vault } | Should Throw 'has no Touches line'
        { New-TouchesWorkItem -Doc $doc -Phase '12.4e' -Name 'Beta 12.4e' -Vault $w.Vault } | Should Throw 'already a work item called Beta 12.4e'
        (New-TouchesWorkItem -Doc $doc -Phase '12.4e' -Name 'Beta 12.4e again' -Vault $w.Vault -DryRun)[0] | Should Match '^would make Beta 12\.4e again'
        @(Get-WorkItem -Vault $w.Vault | Where-Object { $_.Name -eq 'Beta 12.4e again' }).Count | Should Be 0
    }
    Remove-ScratchWorld
}
