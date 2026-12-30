# Optional first-party Windows CLI packages for isolated tests. No installer,
# npm lifecycle hooks, PATH changes or profile writes. Not shipped in the ZIP.
[CmdletBinding()]
param([switch]$Offline, [ValidateSet('Base','Additional','All')][string]$Group = 'All')
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'PowerShell 7 and Windows x64 are required.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$lab = Join-Path $root 'target\clients-dev'
$null = New-Item -ItemType Directory -Force -Path $lab
foreach ($dir in ((Split-Path -Parent $lab),$lab)) {
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected tools directory' }
}

function Get-CartePinnedClient {
    param([string]$Folder, [string]$Archive, [string]$Url, [string]$Integrity, [string]$Entry, [string]$Digest, [string[]]$Include = @())
    $cache = Join-Path $lab $Folder
    $null = New-Item -ItemType Directory -Force -Path $cache
    if ((Get-Item -LiteralPath $cache).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected directory for $Folder" }
    $file = Join-Path $cache $Archive
    $binary = Join-Path $cache $Entry
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        if ($Offline) { throw "Missing $Archive for $Folder. Run this script once without -Offline." }
        $partial = Join-Path $cache ([Guid]::NewGuid().ToString('N') + '.tgz')
        try {
            Invoke-WebRequest -Uri $Url -OutFile $partial -MaximumRedirection 0 -TimeoutSec 360
            $stream = [IO.File]::OpenRead($partial)
            try { $actual = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData($stream)) }
            finally { $stream.Dispose() }
            if ($actual -cne $Integrity) { throw "Archive checksum failed for $Folder" }
            [IO.File]::Move($partial,$file)
        } finally {
            if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        }
    }
    $stream = [IO.File]::OpenRead($file)
    try { $actual = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData($stream)) }
    finally { $stream.Dispose() }
    if ($actual -cne $Integrity) { throw "Cached archive checksum failed for $Folder" }
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) {
        if (Test-Path -LiteralPath (Join-Path $cache 'package')) { throw "Incomplete existing directory for $Folder" }
        $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
        $paths = @(& $tar -tf $file)
        if ($LASTEXITCODE -ne 0 -or $paths.Count -eq 0 -or @($paths | Where-Object {
            $_ -notlike 'package/*' -or $_ -match '\.\.|:|\\'
        }).Count) { throw "Unexpected archive entries for $Folder" }
        & $tar -xf $file -C $cache @Include
        if ($LASTEXITCODE -ne 0) { throw "Failed to extract $Folder" }
    }
    $path = $cache
    foreach ($piece in ($Entry -split '\\')) {
        $path = Join-Path $path $piece
        if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link for $Folder" }
    }
    if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -cne $Digest) { throw "Executable checksum failed for $Folder" }
    Write-Host "Verified $Folder for isolated tests"
    $binary
}

$codex = @{
    Folder = 'codex-0.180.0'
    Archive = 'codex-0.180.0-win32-x64.tgz'
    Url = 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz'
    Integrity = 'd2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q=='
    Entry = 'package\vendor\x86_64-pc-windows-msvc\bin\codex.exe'
    Digest = '1CED3037C27AB68BD7E53E7EF5801293FEA743EC7474B6318D2788C8D0BBF9A2'
}
$opencode = @{
    Folder = 'opencode-2.7.0'
    Archive = 'release.tgz'
    Url = 'https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.7.0.tgz'
    Integrity = 'FgPDdn2VLfbhiqDivk/nPnvr/a+Jq+nIZYs549b51lV1JJ9ts4iQROeeSQK3B0X7ak3/GU1kyvEU/bSn3ST1sA=='
    Entry = 'package\bin\opencode.exe'
    Digest = 'C5B30F63511B44E04F3D1C4A5474EE03133E2549047032F932D9E7CB4F121522'
}
$copilot = @{
    Folder = 'copilot-1.0.129'
    Archive = 'copilot-win32-x64-1.0.129.tgz'
    Url = 'https://registry.npmjs.org/@github/copilot-win32-x64/-/copilot-win32-x64-1.0.129.tgz'
    Integrity = 'j+84j4psMS030DJeciojt59YB3XfERP17F9yfBHocqYgEZoamKf8acMeLFVUe3+G3Dzixd+YJ7iFpS+LzcL96w=='
    Entry = 'package\copilot.exe'
    Digest = '6FBEE884AF6ADBCA811A089E1A450B00C6D20829DFE8D378E94157BDA6068ED9'
    Include = @('package/copilot.exe','package/LICENSE.md')
}
$kimi = @{
    Folder = 'kimi-code-2.11.1'
    Archive = 'kimi-code-2.11.1.tgz'
    Url = 'https://registry.npmjs.org/@moonshot-ai/kimi-code/-/kimi-code-2.11.1.tgz'
    Integrity = 'uNtYZ1jlPOm6cpFPFUdMmFKkkFys4Jdsv88tZWSzRl+oQq0ambL6p9woCEcxg5dM6+FVnUEPeGwFmigLCsPgZg=='
    Entry = 'package\dist\main.mjs'
    Digest = 'BBB02168AADB468D9021451514DE22F756431FC29DBC7DE024CE88B4679D4F16'
    Include = @('package/dist/main.mjs','package/package.json','package/LICENSE')
}
$claude = @{
    Folder = 'claude-2.1.358'
    Archive = 'claude-code-win32-x64-2.1.358.tgz'
    Url = 'https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.358.tgz'
    Integrity = 'b9yS5gEnQTGbNsu3FIhbqlgQ9g7Yplc9VCZWuOHR2Y4Wc996iZ/u8+3BE8W2IkPGn0+iqnaX/7gQ+NZbL3OHGA=='
    Entry = 'package\claude.exe'
    Digest = '3AA9DA6362BA934B2FD096415918AAB8281AA8C9D0FD03341477DE9FBFAF5454'
    Include = @('package/claude.exe','package/LICENSE.md')
}
$verified = [ordered]@{}
if ($Group -eq 'All') { $verified.Claude = Get-CartePinnedClient @claude }
if ($Group -ne 'Additional') {
    $verified.Codex = Get-CartePinnedClient @codex
    $verified.OpenCode = Get-CartePinnedClient @opencode
}
if ($Group -ne 'Base') {
    $verified.Copilot = Get-CartePinnedClient @copilot
    $verified.Kimi = Get-CartePinnedClient @kimi
    $manifest = Join-Path $lab 'kimi-code-2.11.1\package\package.json'
    if (((Get-Item -LiteralPath $manifest).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -cne 'AC0EE2FE8E273B145F42453CF20F0B11203105A3DEB70AAFDA2026ABE29A52FB') {
        throw 'Kimi Code package manifest checksum failed'
    }
}
[pscustomobject]$verified
