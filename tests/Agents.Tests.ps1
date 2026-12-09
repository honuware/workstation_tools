# The subagents (plan D12, Phase 5): each definition's model and effort are what D12's table
# says, and installing them never overwrites a file that isn't ours.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Agents.psm1') -Force
$source = Join-Path $root 'agents'

# D12's table, for the tasks a stage hands to a subagent.
$expected = @{
    'gate-log-reader'      = @{ Model = 'haiku'; Effort = 'low' }    # reading a failed gate's log
    'hot-file-merge-check' = @{ Model = 'opus'; Effort = 'high' }    # Opus reviews a conflicted hot-file merge
    'decision-options'     = @{ Model = 'opus'; Effort = 'high' }    # D10: which options to build
    'touches-line'         = @{ Model = 'opus'; Effort = 'high' }    # Touches lines, splitting phases (D7)
}

Describe 'The subagent definitions' {
    $defs = @(Get-AgentDefinition -Source $source)
    It 'are exactly the ones D12 names' {
        (@($defs | ForEach-Object Name | Sort-Object) -join ',') | Should Be ((@($expected.Keys) | Sort-Object) -join ',')
    }
    foreach ($d in $defs) {
        It "$($d.Name) runs on D12's model and effort" {
            $d.Model | Should Be $expected[$d.Name].Model
            $d.Effort | Should Be $expected[$d.Name].Effort
        }
        It "$($d.Name) is named after its file, says when to use it, and lists its tools" {
            $d.File | Should Be "$($d.Name).md"
            $d.Description.Length | Should BeGreaterThan 60
            $d.Tools.Count | Should BeGreaterThan 0
        }
        It "$($d.Name) only reads, apart from read-only git" {
            @($d.Tools | Where-Object { $_ -in 'Edit', 'Write', 'NotebookEdit', 'PowerShell' }).Count | Should Be 0
        }
        It "$($d.Name) carries the line install_agents.ps1 recognises" {
            $d.Text | Should Match 'Installed from `workstation_tools\\agents\\`'
        }
    }
}

Describe 'Installing them' {
    It 'installs each, then reports them up to date' {
        $target = Join-Path $TestDrive 'agents1'
        $lines = @(Install-AgentDefinition -Source $source -Target $target)
        @($lines | Where-Object { $_ -match ': installed \(' }).Count | Should Be $expected.Count
        @(Get-ChildItem $target -Filter *.md).Count | Should Be $expected.Count
        @(Install-AgentDefinition -Source $source -Target $target | Where-Object { $_ -notmatch ': up to date$' }).Count | Should Be 0
    }
    It 'updates one of ours that changed' {
        $target = Join-Path $TestDrive 'agents2'
        Install-AgentDefinition -Source $source -Target $target | Out-Null
        $file = Join-Path $target 'touches-line.md'
        [IO.File]::WriteAllText($file, [IO.File]::ReadAllText($file).Replace('model: opus', 'model: sonnet'))
        @(Install-AgentDefinition -Source $source -Target $target) -contains 'touches-line: updated (opus, high)' | Should Be $true
        [IO.File]::ReadAllText($file) | Should Match 'model: opus'
    }
    It 'leaves alone a file of the same name that isn''t ours' {
        $target = Join-Path $TestDrive 'agents3'
        New-Item -ItemType Directory -Force $target | Out-Null
        [IO.File]::WriteAllText((Join-Path $target 'gate-log-reader.md'), "---`nname: gate-log-reader`n---`nMine.")
        @(Install-AgentDefinition -Source $source -Target $target) -join "`n" | Should Match 'gate-log-reader: left alone'
        [IO.File]::ReadAllText((Join-Path $target 'gate-log-reader.md')) | Should Match 'Mine\.'
    }
    It 'install_agents.ps1 installs into the folder it''s given' {
        $target = Join-Path $TestDrive 'agents4'
        $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'install_agents.ps1') -Target $target
        $LASTEXITCODE | Should Be 0
        @($out | Where-Object { $_ -match 'installed' }).Count | Should Be $expected.Count
    }
}
