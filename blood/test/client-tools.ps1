# Optional first-party Windows CLI packages for isolated tests. No installer,
# npm lifecycle hooks, PATH changes or profile writes. Not shipped in the ZIP.
[CmdletBinding()]
param([switch]$Offline)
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
    param([string]$Folder, [string]$Archive, [string]$Url, [string]$Integrity, [string]$Entry, [string]$Digest)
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
        & $tar -xf $file -C $cache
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
[pscustomobject]@{
    Codex = Get-CartePinnedClient @codex
    OpenCode = Get-CartePinnedClient @opencode
}
