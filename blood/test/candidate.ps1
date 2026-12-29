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
# Only load-command geometry is represented. There are deliberately no
# executable instructions, loadable segments or real signatures in this input.
function New-CarteThinFixture([string]$Scenario, [switch]$Intel) {
    $payload = [byte[]]::new(128)
    [BitConverter]::GetBytes([uint32]4277009103L).CopyTo($payload,0)
    $payload[4] = if ($Intel) { 7 } else { 12 }
    $payload[7] = 1
    if ($Intel) { $payload[8] = 3 }
    $payload[12] = 2
    $payload[16] = 3
    $payload[20] = 64
    $payload[32] = 0x32
    $payload[36] = 24
    $payload[40] = 1
    $payload[46] = 15
    $payload[56] = 0x28
    $payload[59] = 128
    $payload[60] = 24
    $payload[64] = 96
    $payload[80] = 0x1d
    $payload[84] = 16
    $payload[88] = 112
    $payload[92] = 16
    switch ($Scenario) {
        'arch' { $payload[4] = 0 }
        'object' { $payload[12] = 1 }
        'platform' { $payload[40] = 2 }
        'version' { $payload[46] = 16 }
        'no-entry' { $payload[59] = 0 }
        'missing-signature' { $payload[80] = 0 }
        'signature-bounds' { $payload[92] = 17 }
        'table' { $payload[20] = 255 }
        'command' { $payload[36] = 0 }
        'overrun' { $payload[36] = 88 }
        'entry' { $payload[64] = 113 }
    }
    return ,$payload
}

function New-CarteFatFixture([string]$Scenario) {
    $payload = [byte[]]::new(384)
    ([byte[]](202,254,186,190,0,0,0,2)).CopyTo($payload,0)
    ([byte[]](1,0,0,12,0,0,0,0,0,0,0,128,0,0,0,128,0,0,0,7)).CopyTo($payload,8)
    ([byte[]](1,0,0,7,0,0,0,3,0,0,1,0,0,0,0,128,0,0,0,7)).CopyTo($payload,28)
    (New-CarteThinFixture 'valid').CopyTo($payload,128)
    (New-CarteThinFixture 'valid' -Intel).CopyTo($payload,256)
    switch ($Scenario) {
        'thin' { return ,(New-CarteThinFixture 'valid') }
        'one-slice' { $payload[7] = 1 }
        'extra' { $payload[7] = 3 }
        'wrong-endian' { [Array]::Reverse($payload,0,4) }
        'duplicate-slice' { [Array]::Copy($payload,8,$payload,28,8) }
        'non-generic' { $payload[35] = 8 }
        'mismatched' { $payload[260] = 12 }
        'intel-object' { $payload[268] = 1 }
        'intel-platform' { $payload[296] = 2 }
        'intel-signature' { $payload[348] = 20 }
        'misaligned' { $payload[39] = 1 }
        'align' { $payload[47] = 64 }
        'offset' { $payload[36] = 255 }
        'overlap' { $payload[38] = 0; $payload[39] = 128 }
        'truncated' { $payload[43] = 129 }
        'empty' { $payload[43] = 0 }
        'lib64' { $payload[267] = 128 }
        'fat-lib64' { $payload[32] = 128; $payload[267] = 128 }
        'wrong-flags' { $payload[267] = 1 }
        'arm-flags' { $payload[139] = 128 }
        'reverse' {
            $head = $payload[8..27]
            [Array]::Copy($payload,28,$payload,8,20)
            $head.CopyTo($payload,28)
        }
    }
    return ,$payload
}

function New-CarteMacLayoutFixture([string]$Scenario,[switch]$Universal) {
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
                if ($Universal -and $key -eq 'Resources/START-HERE.txt' -and $Scenario -ne 'stale-instructions') {
                    $payload = $utf8.GetBytes($utf8.GetString($payload).Replace('з Apple Silicon','з Apple Silicon або Intel'))
                }
                if ($Scenario -eq 'changed' -and $key -eq 'Info.plist') { $payload[1] = 0 }
                if ($key -eq 'MacOS/CarteLink') {
                    if ($Scenario -ne 'mode') { $entry.ExternalAttributes = 0x1ed -shl 16 }
                    if ($Universal) { $payload = New-CarteFatFixture $Scenario }
                    else { $payload = New-CarteThinFixture $Scenario }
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
    'version' = 'Expected deployment target'
    'platform' = 'Expected deployment target'
    'no-entry' = 'Incomplete Mach-O executable structure'
    'missing-signature' = 'Incomplete Mach-O executable structure'
    'signature-bounds' = 'Invalid signature bounds'
    'table' = 'Invalid Mach-O command table'
    'command' = 'Invalid Mach-O command length'
    'overrun' = 'Invalid Mach-O command length'
    'entry' = 'Incomplete Mach-O executable structure'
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
    $fatCases = [ordered]@{
        'thin' = 'Expected a universal Mach-O'
        'one-slice' = 'Expected a universal Mach-O'
        'extra' = 'Expected a universal Mach-O'
        'wrong-endian' = 'Expected a universal Mach-O'
        'duplicate-slice' = 'Expected one generic slice'
        'non-generic' = 'Expected one generic slice'
        'mismatched' = 'Expected an executable Apple Silicon'
        'intel-object' = 'Expected an executable Apple Silicon'
        'intel-platform' = 'Expected deployment target'
        'intel-signature' = 'Invalid signature bounds'
        'misaligned' = 'Invalid universal slice range'
        'align' = 'Invalid universal slice range'
        'offset' = 'Invalid universal slice range'
        'overlap' = 'Invalid universal slice range'
        'truncated' = 'Invalid universal slice range'
        'empty' = 'Invalid universal slice range'
        'stale-instructions' = 'Archive does not match the selected build'
        'wrong-flags' = 'Expected an executable Apple Silicon'
        'arm-flags' = 'Expected a generic Apple Silicon slice'
    }
    $zipName = 'CarteLink-macOS-universal.zip'
    foreach ($case in 'valid','reverse','lib64','fat-lib64') {
        New-CarteMacLayoutFixture $case -Universal
        $result = & $check -WindowsDirectory $win -MacDirectory $mac -CheckOnly -MacTarget universal 6>$null
        if ($null -ne $result) { throw 'Universal check-only mode unexpectedly produced output.' }
    }
    foreach ($case in $fatCases.Keys) {
        New-CarteMacLayoutFixture $case -Universal
        $failure = ''
        try { & $check -WindowsDirectory $win -MacDirectory $mac -CheckOnly -MacTarget universal 6>$null } catch { $failure = $_.Exception.Message }
        if (!$failure.StartsWith($fatCases[$case])) { throw "Invalid universal fixture result for $case ($failure)" }
    }
    [IO.File]::AppendAllText((Join-Path $win 'CarteLink.exe'),'test',$utf8)
    $failure = ''
    try { & $check -WindowsDirectory $win -WindowsOnly 6>$null } catch { $failure = $_.Exception.Message }
    if ($failure -notlike 'Checksum mismatch for CarteLink.exe*') { throw 'Changed Windows program was not rejected.' }
    Write-Host "PASS genuine Windows package, synthetic arm64 and universal Mac layouts, $($cases.Count + $fatCases.Count + 1) rejected changes."
} finally {
    $entry = Get-Item -LiteralPath $base -Force
    if ($entry.Parent.FullName -ne $parent) { throw 'Unexpected test location.' }
    if ($entry.Name -cnotmatch '^package-fixture-[0-9a-f]{32}$' -or
        ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        @(Get-ChildItem -LiteralPath $base -Force -Recurse -Attributes ReparsePoint).Count) { throw 'Unsafe test directory.' }
    Remove-Item -LiteralPath $entry.FullName -Recurse -Force
}
