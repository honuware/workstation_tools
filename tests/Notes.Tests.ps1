$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force

$note = @"
---
fileClass: Work item
project: "[[Knotty Yoga]]"
priority: 2
depends_on:
  - "[[Beta 13.1]]"
  - "[[Beta 11.10]]"
tags: [agentic, "a, b"]
doc: C:\Users\mason\Documents\Obsidian\Knotty Yoga\Claude\Beta feedback.md
empty:
quoted: 'it''s here'
---
# Beta 13.2

Some text with --- in it.
![[media/beta-13-2/step-01.png]]
"@

Describe 'Reading properties' {
    It 'reads text, numbers as text, links and paths' {
        $p = ConvertFrom-Frontmatter $note
        $p['fileClass'] | Should Be 'Work item'
        $p['project'] | Should Be '[[Knotty Yoga]]'
        $p['priority'] | Should Be '2'
        $p['doc'] | Should Be 'C:\Users\mason\Documents\Obsidian\Knotty Yoga\Claude\Beta feedback.md'
        $p['quoted'] | Should Be "it's here"
    }
    It 'reads block lists and inline lists, commas inside quotes kept' {
        $p = ConvertFrom-Frontmatter $note
        @($p['depends_on']).Count | Should Be 2
        $p['depends_on'][1] | Should Be '[[Beta 11.10]]'
        @($p['tags']).Count | Should Be 2
        $p['tags'][1] | Should Be 'a, b'
    }
    It 'reads an empty key as empty' {
        $p = ConvertFrom-Frontmatter $note
        $p.Contains('empty') | Should Be $true
        $p['empty'] | Should Be $null
    }
    It 'reads list items written at the margin' {
        $p = ConvertFrom-Frontmatter "---`nrepos:`n- knottyyoga`n- server_components`n---`n"
        @($p['repos']).Count | Should Be 2
    }
    It 'a note without frontmatter has no properties' {
        (ConvertFrom-Frontmatter "# Just a heading`n").Count | Should Be 0
    }
}

Describe 'Writing properties' {
    It 'changes only the line of the property it sets' {
        $out = Set-FrontmatterValue -Text $note -Values ([ordered]@{ priority = 1 })
        $before = $note -split "`r?`n"
        $after = $out -split "`r?`n"
        $after.Count | Should Be $before.Count
        $changed = @(0..($before.Count - 1) | Where-Object { $before[$_] -ne $after[$_] })
        $changed.Count | Should Be 1
        $after[$changed[0]] | Should Be 'priority: 1'
    }
    It 'leaves the body exactly as it was' {
        $out = Set-FrontmatterValue -Text $note -Values ([ordered]@{ status = 'Active'; slot = 'a' })
        (Split-Note $out).Body | Should Be (Split-Note $note).Body
    }
    It 'adds a new property at the end of the frontmatter' {
        $out = Set-FrontmatterValue -Text $note -Values ([ordered]@{ slot = 'a' })
        $lines = (Split-Note $out).Lines
        $lines[-1] | Should Be 'slot: a'
    }
    It 'replaces a whole list, and quotes links' {
        $out = Set-FrontmatterValue -Text $note -Values ([ordered]@{ depends_on = @('[[Beta 9]]') })
        $p = ConvertFrom-Frontmatter $out
        @($p['depends_on']).Count | Should Be 1
        $p['depends_on'][0] | Should Be '[[Beta 9]]'
        $out | Should Match '  - "\[\[Beta 9\]\]"'
        $p['tags'][0] | Should Be 'agentic'
    }
    It 'empties a property set to null, keeping the key' {
        $out = Set-FrontmatterValue -Text $note -Values ([ordered]@{ project = $null })
        $p = ConvertFrom-Frontmatter $out
        $p.Contains('project') | Should Be $true
        $p['project'] | Should Be $null
    }
    It 'reads back what it wrote, for awkward values' {
        $values = [ordered]@{ a = 'x: y'; b = '#tag'; c = 'yes'; d = ' padded'; e = 'C:\path\with "quotes"'; f = '' }
        $p = ConvertFrom-Frontmatter (Set-FrontmatterValue -Text "---`n---`nbody" -Values $values)
        foreach ($k in 'a', 'b', 'c', 'd', 'e') { $p[$k] | Should Be $values[$k] }
    }
    It 'gives a note without frontmatter one, keeping its text' {
        $out = Set-FrontmatterValue -Text "# Title`nbody" -Values ([ordered]@{ status = 'Queued' })
        $out | Should Match '^---\r?\nstatus: Queued\r?\n---\r?\n# Title\r?\nbody$'
    }
    It 'keeps Windows line endings' {
        $crlf = $note -replace "`r?`n", "`r`n"
        $out = Set-FrontmatterValue -Text $crlf -Values ([ordered]@{ priority = 4 })
        ($out -split "`r`n").Count | Should Be ($crlf -split "`r`n").Count
        $out | Should Not Match "[^`r]`n"
    }
}

Describe 'Note files' {
    It 'writes UTF-8 without a byte-order mark, and reads it back' {
        $path = Join-Path $TestDrive 'n\Item é.md'
        Write-NoteText $path $note
        $bytes = [IO.File]::ReadAllBytes($path)
        ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB) | Should Be $false
        Set-NoteProperty -Path $path -Values ([ordered]@{ status = 'Active' })
        $n = Get-Note $path
        $n.Name | Should Be 'Item é'
        $n.Properties['status'] | Should Be 'Active'
        Test-Path "$path.partial" | Should Be $false
    }
}

Describe 'Links' {
    It 'takes the note name from a link, an aliased link, a path or plain text' {
        Get-LinkTarget '[[Knotty Yoga]]' | Should Be 'Knotty Yoga'
        Get-LinkTarget '[[Projects/Knotty Yoga|KY]]' | Should Be 'Knotty Yoga'
        Get-LinkTarget '[[Knotty Yoga#Repos]]' | Should Be 'Knotty Yoga'
        Get-LinkTarget 'Knotty Yoga' | Should Be 'Knotty Yoga'
        Get-LinkTarget 'Repos/knottyyoga.md' | Should Be 'knottyyoga'
        Get-LinkTarget '' | Should Be $null
    }
}
