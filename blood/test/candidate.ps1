#Requires -Version 7.2
# Uses the real Windows output and an explicitly non-runnable ZIP fixture.
# No Mac candidate is created by the tests. The synthetic input is never run.
[CmdletBinding()]
param([string]$WindowsDirectory)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$WindowsDirectory) { $WindowsDirectory = Join-Path $root 'target/blood/Release' }
$check = Join-Path $root 'blood/packaging/candidate.ps1'
$parent = Join-Path $root 'target'
$base = Join-Path $parent ('package-fixture-' + [guid]::NewGuid().ToString('N'))
$mac = Join-Path $base 'mock-mac'
$win = Join-Path $base 'mock-windows'
$zipName = 'CarteLink-macOS-arm64.zip'
$utf8 = [Text.UTF8Encoding]::new($false)
$prefix = 'CarteLink.app/Contents/'
function New-CarteMacLayoutFixture([string]$Scenario) {
    $out = Join-Path $mac $zipName
    $writer = [IO.File]::Open($out,[IO.FileMode]::Create,[IO.FileAccess]::Write)
    try {
        $zip = [IO.Compression.ZipArchive]::new($writer,[IO.Compression.ZipArchiveMode]::Create)
        try {
            $entries = [ordered]@{
                'Info.plist' = 'blood/macos/Info.plist'
                'Resources/START-HERE.txt' = 'blood/macos/START-HERE.txt'
                'Resources/clients.md' = 'blood/macos/clients/README.md'
                'Resources/gitlab.md' = 'blood/docs/gitlab.md'
                'Resources/CarteLink.icns' = ''
                'MacOS/CarteLink' = ''
                '_CodeSignature/CodeResources' = ''
            }
            foreach ($file in 'portal','account','backup','ready') { $entries["Resources/assets/$file.png"] = "preview/assets/$file.png" }
            foreach ($file in 'Blood.txt','CarteLink.txt','THIRD-PARTY-NOTICES.md','UNICODE-LICENSE.txt') {
                $entries["Resources/licenses/$file"] = ''
            }
            if ($Scenario -eq 'missing') { $entries.Remove('Resources/CarteLink.icns') }
            if ($Scenario -eq 'private') { $entries['Resources/profile.dat'] = '' }
            if ($Scenario -eq 'parent') { $entries['../extra'] = '' }
            $null = $zip.CreateEntry('CarteLink.app/')
            $null = $zip.CreateEntry('__MACOSX/')
            $side = $zip.CreateEntry('__MACOSX/._CarteLink.app')
            $stream = $side.Open()
            try {
                $data = [byte[]]::new(26)
                if ($Scenario -ne 'metadata') { [BitConverter]::GetBytes([uint32]0x07160500).CopyTo($data,0) }
                $stream.Write($data)
            } finally { $stream.Dispose() }
            foreach ($key in $entries.Keys) {
                $piece = $entries[$key]
                $entry = $zip.CreateEntry($prefix + $key,[IO.Compression.CompressionLevel]::NoCompression)
                $payload = $utf8.GetBytes('synthetic package layout fixture only')
                if ($piece) { $payload = [IO.File]::ReadAllBytes((Join-Path $root $piece)) }
                if ($Scenario -eq 'changed' -and $key -eq 'Info.plist') { $payload[1] = 0 }
                if ($key -eq 'MacOS/CarteLink') {
                    if ($Scenario -ne 'mode') { $entry.ExternalAttributes = 0x1ed -shl 16 }
                    $payload = [byte[]]::new(32)
                    [BitConverter]::GetBytes([uint32]4277009103L).CopyTo($payload,0)
                    if ($Scenario -ne 'arch') { [BitConverter]::GetBytes([uint32]0x0100000c).CopyTo($payload,4) }
                    $payload[12] = if ($Scenario -eq 'object') { 1 } else { 2 }
                }
                if ($Scenario -eq 'link' -and $key -eq 'Resources/clients.md') { $entry.ExternalAttributes = 0xa1ff -shl 16 }
                $stream = $entry.Open()
                try { $stream.Write($payload) } finally { $stream.Dispose() }
            }
            if ($Scenario -eq 'duplicate') { $null = $zip.CreateEntry($prefix + 'Resources/clients.md') }
        } finally { $zip.Dispose() }
    } finally { $writer.Dispose() }
    $digest = (Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Scenario -eq 'checksum') { $digest = '0' * 64 }
    $line = "$digest  $zipName`n"
    if ($Scenario -eq 'duplicate-hash') { $line += $line }
    [IO.File]::WriteAllText((Join-Path $mac 'SHA256SUMS.txt'),$line,$utf8)
}

$cases = [ordered]@{
    'checksum' = 'Checksum mismatch for the macOS ZIP'
    'duplicate-hash' = 'Unexpected checksum entry'
    'missing' = 'Missing required archive file'
    'private' = 'Unexpected or duplicate entry'
    'parent' = 'Unexpected or duplicate entry'
    'duplicate' = 'Unexpected or duplicate entry'
    'changed' = 'Archive does not match the selected build'
    'arch' = 'Expected an executable Apple Silicon'
    'object' = 'Expected an executable Apple Silicon'
    'mode' = 'Expected an executable Apple Silicon'
    'link' = 'Unexpected file type or size'
    'metadata' = 'Invalid AppleDouble sidecar'
}
$null = New-Item -ItemType Directory -Path $base
try {
    $null = New-Item -ItemType Directory -Path $mac,$win
    foreach ($filename in 'CarteLink.exe','CarteLink-CLI.exe','CarteLink-Windows-x64.zip','SHA256SUMS.txt') {
        Copy-Item -LiteralPath (Join-Path $WindowsDirectory $filename) -Destination $win
    }
    New-CarteMacLayoutFixture 'valid'
    $result = & $check -WindowsDirectory $win -MacDirectory $mac -CheckOnly 6>$null
    if ($null -ne $result) { throw 'Check-only mode unexpectedly produced output.' }
    foreach ($case in $cases.Keys) {
        New-CarteMacLayoutFixture $case
        $failure = ''
        try { & $check -WindowsDirectory $win -MacDirectory $mac -CheckOnly 6>$null } catch { $failure = $_.Exception.Message }
        if (!$failure.StartsWith($cases[$case])) { throw "Invalid fixture result for $case ($failure)" }
    }
    [IO.File]::AppendAllText((Join-Path $win 'CarteLink.exe'),'test',$utf8)
    $failure = ''
    try { & $check -WindowsDirectory $win -WindowsOnly 6>$null } catch { $failure = $_.Exception.Message }
    if ($failure -notlike 'Checksum mismatch for CarteLink.exe*') { throw 'Changed Windows program was not rejected.' }
    Write-Host "PASS genuine Windows package, synthetic Mac layout only, $($cases.Count + 1) rejected changes."
} finally {
    $entry = Get-Item -LiteralPath $base -Force
    if ($entry.Parent.FullName -ne $parent) { throw 'Unexpected test location.' }
    if ($entry.Name -cnotmatch '^package-fixture-[0-9a-f]{32}$' -or
        ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        @(Get-ChildItem -LiteralPath $base -Force -Recurse -Attributes ReparsePoint).Count) { throw 'Unsafe test directory.' }
    Remove-Item -LiteralPath $entry.FullName -Recurse -Force
}
