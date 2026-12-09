# Checks across the whole repo.
$root = Split-Path -Parent $PSScriptRoot

Describe 'Script encoding' {
    It 'gives every script with non-ASCII text a UTF-8 byte-order mark (PowerShell 5.1 reads one without as ANSI)' {
        $bad = @()
        foreach ($f in Get-ChildItem $root -Recurse -File -Include *.ps1, *.psm1 | Where-Object { $_.FullName -notmatch '\\\.git\\' }) {
            $b = [IO.File]::ReadAllBytes($f.FullName)
            $bom = $b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF
            if (-not $bom -and @($b | Where-Object { $_ -ge 0x80 }).Count) { $bad += $f.FullName.Substring($root.Length + 1) }
        }
        $bad -join ', ' | Should Be ''
    }
}

Describe 'What each script can call' {
    It 'imports, itself, every module whose functions it calls (a module another imports isn''t visible to the script)' {
        $ours = Get-ChildItem $root -Recurse -File -Filter *.psm1 | Where-Object { $_.FullName -notmatch '\\\.git\\' }
        $ourFunctions = @{}
        foreach ($m in $ours) { foreach ($f in (Import-Module $m.FullName -PassThru -Force -DisableNameChecking).ExportedFunctions.Keys) { $ourFunctions[$f] = $m.Name } }
        $scripts = @(Get-ChildItem $root -File -Filter *.ps1) + @(Get-ChildItem (Join-Path $root 'dispatch'), (Join-Path $root 'vault') -File -Filter *.ps1)
        $bad = @()
        foreach ($s in $scripts) {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($s.FullName, [ref]$null, [ref]$null)
            $defined = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name })
            $imported = @{}
            foreach ($m in [regex]::Matches($ast.Extent.Text, "(?m)^\s*Import-Module \(Join-Path \`$PSScriptRoot '([^']+\.psm1)'\)")) {
                $path = Join-Path $s.DirectoryName $m.Groups[1].Value
                foreach ($f in (Import-Module $path -PassThru -Force -DisableNameChecking).ExportedFunctions.Keys) { $imported[$f] = $true }
            }
            $calls = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ } | Sort-Object -Unique)
            foreach ($c in $calls) {
                if ($defined -contains $c -or $imported.ContainsKey($c) -or -not $ourFunctions.ContainsKey($c)) { continue }
                $bad += "$($s.Name) calls $c without importing $($ourFunctions[$c])"
            }
        }
        $bad -join '; ' | Should Be ''
    }
}
