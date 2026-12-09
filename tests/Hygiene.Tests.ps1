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
