#requires -Version 7.0
# Offline PE and SDK inspection. Neither the EXEs nor any import is loaded.
[CmdletBinding()]
param(
    [string]$Directory = (Join-Path $PSScriptRoot '..\..\target\blood\Release'),
    [string]$SdkArchive
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (![BitConverter]::IsLittleEndian) { throw 'A little-endian host is required' }

# The reviewed set is the SHA-256 of sorted ASCII "dll!symbol" lines (DLL
# lowercase, symbol case preserved, ordinals as "#123", LF, no final LF).
# Both release images were checked against the pinned Windows 10 SDK below.
# Recheck a changed table with -SdkArchive before updating this baseline.
# WARP retry adds kernel32!SetEnvironmentVariableW and the startup
# diagnostic adds user32!MessageBoxW. Project path resolution adds
# kernel32!GetCurrentDirectoryW. Local x64 build tools produce 349 imports.
# The Windows 2025 / Visual Studio 2026 image uses a different static CRT
# with FlsFree and InitializeCriticalSectionEx. Its 341 imports were also
# reviewed against Microsoft.Windows.SDK.CPP.x64 10.0.19041.5 for both EXEs.
$reviewed = @(
    '6a6afd655f3f9790e2324d8ecb8165a38ea52bcebc94a39e481b0a62b682b4f3'
    '27411ee9cf4682426ec0aafe1b88882f9e0cb6406175e8041a4948f492e3bc15'
)

function Test-CarteActivation([byte[]]$Image, [int]$Start, [int]$Length) {
    if ($Length -lt 1 -or $Length -gt 65536) { throw 'Unexpected manifest size' }
    $stream = [IO.MemoryStream]::new($Image, $Start, $Length, $false)
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $reader = [Xml.XmlReader]::Create($stream, $settings)
    try {
        $manifest = [Xml.XmlDocument]::new()
        $manifest.XmlResolver = $null
        $manifest.Load($reader)
    } finally { $reader.Dispose(); $stream.Dispose() }
    $level = $manifest.GetElementsByTagName('requestedExecutionLevel', 'urn:schemas-microsoft-com:asm.v3')
    if ($level.Count -ne 1 -or $level[0].GetAttribute('level') -cne 'asInvoker' -or
        $level[0].GetAttribute('uiAccess') -cne 'false') { throw 'Unexpected execution level in manifest' }
    $os = $manifest.GetElementsByTagName('supportedOS', 'urn:schemas-microsoft-com:compatibility.v1')
    if ('{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}' -notin @($os | ForEach-Object { $_.GetAttribute('Id') })) {
        throw 'Missing Windows 10 compatibility declaration'
    }
    $dpi = $manifest.GetElementsByTagName('dpiAwareness', 'http://schemas.microsoft.com/SMI/2016/WindowsSettings')
    if ($dpi.Count -ne 1 -or $dpi[0].InnerText -notmatch '^\s*PerMonitorV2\s*(,|$)') { throw 'Unexpected DPI awareness' }
    $paths = $manifest.GetElementsByTagName('longPathAware', 'http://schemas.microsoft.com/SMI/2016/WindowsSettings')
    if ($paths.Count -ne 1 -or $paths[0].InnerText.Trim() -ine 'true') { throw 'Missing long path declaration' }
    if ($manifest.SelectNodes("//*[local-name()='dependentAssembly']").Count) {
        throw 'Review the new side-by-side application dependency'
    }
}

function Get-CarteWindowsImage([string]$File, [int]$Subsystem) {
    $item = Get-Item -LiteralPath $File
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -lt 512 -or $item.Length -gt 128MB) { throw 'Expected an ordinary release executable' }
    $image = [IO.File]::ReadAllBytes($item.FullName)
    $pe = [BitConverter]::ToInt32($image, 60)
    if ([BitConverter]::ToUInt16($image, 0) -ne 0x5a4d -or $pe -lt 64 -or $pe + 264 -gt $image.Length -or
        [BitConverter]::ToUInt32($image, $pe) -ne 0x4550 -or [BitConverter]::ToUInt16($image, $pe+4) -ne 0x8664 -or
        ([BitConverter]::ToUInt16($image, $pe+22) -band 0x2002) -ne 2) { throw 'Expected an AMD64 PE executable' }
    $opt = $pe + 24
    $optSize = [BitConverter]::ToUInt16($image, $pe+20)
    if ($optSize -lt 240 -or [BitConverter]::ToUInt16($image, $opt) -ne 0x20b -or
        [BitConverter]::ToUInt32($image, $opt+108) -ne 16 -or
        [BitConverter]::ToUInt16($image, $opt+68) -ne $Subsystem) { throw 'Wrong PE32+ optional header or subsystem' }
    foreach ($field in 40, 48) {
        $major = [BitConverter]::ToUInt16($image, $opt+$field)
        $minor = [BitConverter]::ToUInt16($image, $opt+$field+2)
        if ($major -gt 10 -or ($major -eq 10 -and $minor -gt 0)) { throw "Windows 10 cannot satisfy PE version $major.$minor" }
    }
    # IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT and IMAGE_DIRECTORY_ENTRY_COM_DESCRIPTOR
    foreach ($index in 13, 14) {
        if ([BitConverter]::ToUInt64($image, $opt+112+8*$index)) { throw 'Review the new delay-load or managed runtime dependency' }
    }
    $count = [BitConverter]::ToUInt16($image, $pe+6)
    if (!$count -or $count -gt 96 -or $opt+$optSize+40*$count -gt $image.Length) { throw 'Invalid sections' }
    $map = for ($i=0; $i -lt $count; $i++) {
        $at = $opt + $optSize + 40*$i
        [pscustomobject]@{
            Rva = [long][BitConverter]::ToUInt32($image,$at+12)
            Length = [long][BitConverter]::ToUInt32($image,$at+16)
            File = [long][BitConverter]::ToUInt32($image,$at+20)
        }
    }
    function Get-CarteImagePosition([long]$Rva, [int]$Length) {
        foreach ($part in $map) {
            $delta = $Rva - $part.Rva
            if ($delta -ge 0 -and $Length -gt 0 -and $delta+$Length -le $part.Length -and
                $part.File+$delta+$Length -le $image.Length) { return [int]($part.File+$delta) }
        }
        throw 'PE address lies outside the file-backed sections'
    }
    function Get-CarteImportName([long]$Rva) {
        $at = Get-CarteImagePosition $Rva 1
        $len = [Array]::IndexOf($image, [byte]0, $at, [Math]::Min(512, $image.Length-$at)) - $at
        if ($len -le 0) { throw 'Invalid import name' }
        $null = Get-CarteImagePosition $Rva ($len+1)
        $text = [Text.Encoding]::ASCII.GetString($image, $at, $len)
        if ($text -cnotmatch '^[a-zA-Z0-9._-]+$') { throw 'Review the unexpected import name' }
        $text
    }

    $imports = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $dlls = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $start = [BitConverter]::ToUInt32($image, $opt+120)
    $length = [BitConverter]::ToUInt32($image, $opt+124)
    if ($length -lt 40 -or $length -gt 65536) { throw 'Invalid import directory' }
    $table = Get-CarteImagePosition $start $length
    $ended = $false
    $ordinals = 0
    for ($i=0; $i+20 -le $length; $i+=20) {
        $row = $table + $i
        $names = [long][BitConverter]::ToUInt32($image, $row)
        $name = [BitConverter]::ToUInt32($image, $row+12)
        $iat = [long][BitConverter]::ToUInt32($image, $row+16)
        if (!$name -and !$names -and !$iat) { $ended = $true; break }
        if (!$names) { $names = $iat }
        $dll = (Get-CarteImportName $name).ToLowerInvariant()
        if (!$dll.EndsWith('.dll') -or !$dlls.Add($dll) -or !$iat) { throw 'Invalid import descriptor' }
        for ($j=0; $j -le 4096; $j++) {
            $pos = Get-CarteImagePosition ($names+8*$j) 8
            $entry = [BitConverter]::ToUInt64($image, $pos)
            if (!$entry) { break }
            if ($entry -gt [long]::MaxValue) {
                $ordinal = $entry -band 65535
                if ($entry -ne ([uint64]::Parse('9223372036854775808') -bor $ordinal)) { throw 'Invalid ordinal' }
                $symbol = "#$ordinal"
                $ordinals++
            } else {
                if ($entry -gt [uint32]::MaxValue) { throw 'Invalid import pointer' }
                $symbol = Get-CarteImportName ([long]$entry+2)
            }
            if (!$imports.Add("$dll!$symbol")) { throw 'Duplicate import' }
            if ($imports.Count -gt 4096) { throw 'Unexpected import count' }
        }
        if (!$j -or $j -gt 4096) { throw 'Empty or unterminated import table' }
        $null = Get-CarteImagePosition $iat (8*($j+1))
    }
    if (!$ended -or !$imports.Count) { throw 'Missing import table terminator' }

    # Walk RT_MANIFEST (24), CREATEPROCESS_MANIFEST_RESOURCE_ID (1), then
    # every language. The linked binary includes two activation manifests.
    $resources = [BitConverter]::ToUInt32($image, $opt+128)
    $limit = [BitConverter]::ToUInt32($image, $opt+132)
    $base = Get-CarteImagePosition $resources $limit
    function Get-CarteResourceEntries([long]$Offset) {
        if ($Offset+16 -gt $limit) { throw 'Invalid resource directory' }
        $at = $base+$Offset
        $named = [BitConverter]::ToUInt16($image, $at+12)
        $number = [BitConverter]::ToUInt16($image, $at+14)
        if ($number -gt 256 -or $Offset+16+8*($named+$number) -gt $limit) { throw 'Invalid resource entries' }
        for ($k=0; $k -lt $number; $k++) {
            $row = $at+16+8*($named+$k)
            [pscustomobject]@{
                Id = [BitConverter]::ToUInt32($image,$row)
                Value = [BitConverter]::ToUInt32($image,$row+4)
            }
        }
    }
    $node = 0
    foreach ($id in 24, 1) {
        $matchesFound = @(Get-CarteResourceEntries $node | Where-Object { $_.Id -eq $id })
        if ($matchesFound.Count -ne 1 -or $matchesFound[0].Value -le [int]::MaxValue) { throw 'Missing app manifest' }
        $node = $matchesFound[0].Value -band 0x7fffffff
    }
    $languages = @(Get-CarteResourceEntries $node)
    if (!$languages.Count) { throw 'Missing manifest language' }
    foreach ($language in $languages) {
        if ([long]$language.Value+16 -gt $limit) { throw 'Invalid manifest entry' }
        $at = $base+$language.Value
        $manifestRva = [BitConverter]::ToUInt32($image,$at)
        $size = [BitConverter]::ToUInt32($image,$at+4)
        Test-CarteActivation $image (Get-CarteImagePosition $manifestRva $size) $size
    }
    [string[]]$names = @($imports)
    [Array]::Sort($names, [StringComparer]::Ordinal)
    $digest = [Security.Cryptography.SHA256]::Create()
    try { $bytes = $digest.ComputeHash([Text.Encoding]::ASCII.GetBytes($names -join [char]10)) }
    finally { $digest.Dispose() }
    [pscustomobject]@{
        Name = $item.Name; Entries = $names; Dlls = $dlls.Count; Ordinals = $ordinals
        Languages = $languages.Count; Digest = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
}

function Get-CarteWindowsSdkSymbols([string]$Path) {
    # Microsoft.Windows.SDK.CPP.x64 10.0.19041.5, SHA-512 from the NuGet catalog.
    # Read only COFF import records. Do not extract, link, or load any archive member.
    $sha = 'LJTC2ZTv0sfGKqHlAWs/YCfmbvgtsMxVuwtB7thksWBLMcY1FUHGxPUZAJ/WwKM/M5wTRJT2KGp/cKa9cDtK+A=='
    $item = Get-Item -LiteralPath $Path
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -ne 50822784) { throw 'Expected Microsoft.Windows.SDK.CPP.x64 10.0.19041.5 (.nupkg)' }
    $known = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $libraries = 'advapi32|bcrypt|comdlg32|crypt32|d3d12|dcomp|dwmapi|dwrite|dxgi|gdi32|imm32|kernel32|ncrypt|ole32|oleaut32|shell32|synchronization|ucrt|user32|winhttp|ws2_32'
    $archive = [IO.File]::OpenRead($item.FullName)
    $zip = $null
    try {
        $digest = [Security.Cryptography.SHA512]::Create()
        try { $actual = [Convert]::ToBase64String($digest.ComputeHash($archive)) }
        finally { $digest.Dispose() }
        if ($actual -cne $sha) { throw 'Unexpected Windows SDK SHA-512' }
        $archive.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($archive, [IO.Compression.ZipArchiveMode]::Read, $true)
        $count = 0
        foreach ($member in $zip.Entries) {
            if ($member.FullName -notmatch "^c/(um|ucrt)/x64/($libraries)\.lib$") { continue }
            $count++
            $stream = $member.Open()
            $buffer = [IO.MemoryStream]::new()
            try { $stream.CopyTo($buffer); $data = $buffer.ToArray() }
            finally { $stream.Dispose(); $buffer.Dispose() }
            if ([Text.Encoding]::ASCII.GetString($data, 0, 7) -cne '!<arch>') { throw 'Invalid SDK archive member' }
            $at = 8
            while ($at+60 -le $data.Length) {
                $length = [int][Text.Encoding]::ASCII.GetString($data, $at+48, 10).Trim()
                $obj = $at+60
                $at = $obj+$length+($length%2)
                # Short IMPORT_OBJECT_HEADER, signature 0000 FFFF, version 0, AMD64.
                if ($length -le 20 -or [BitConverter]::ToUInt32($data, $obj) -ne 4294901760 -or
                    [BitConverter]::ToUInt16($data, $obj+4) -ne 0 -or
                    [BitConverter]::ToUInt16($data, $obj+6) -ne 0x8664) { continue }
                $parts = [Text.Encoding]::ASCII.GetString($data, $obj+20, $length-20).Split([char]0)
                $dll = $parts[1].ToLowerInvariant()
                $kind = ([BitConverter]::ToUInt16($data, $obj+18) -shr 2) -band 7
                if ($kind -eq 0) { $symbol = '#' + [BitConverter]::ToUInt16($data, $obj+16) }
                elseif ($kind -eq 1) { $symbol = $parts[0] }
                else { continue } # Do not silently accept decorated aliases as exact exports.
                $null = $known.Add("$dll!$symbol")
            }
        }
        if ($count -ne 21) { throw 'Unexpected SDK library set' }
    }
    finally {
        if ($zip) { $zip.Dispose() }
        $archive.Dispose()
    }
    return ,$known
}

$folder = Get-Item -LiteralPath $Directory
if (!$folder.PSIsContainer -or $folder.PSProvider.Name -ne 'FileSystem') { throw 'Expected a release directory' }
if ($SdkArchive) { $sdkSymbols = Get-CarteWindowsSdkSymbols $SdkArchive }
$pairDigest = $null
foreach ($file in 'CarteLink.exe', 'CarteLink-CLI.exe') {
    $subsystem = if ($file -eq 'CarteLink.exe') { 2 } else { 3 }
    $result = Get-CarteWindowsImage (Join-Path $folder.FullName $file) $subsystem
    if ($SdkArchive) {
        $missing = @($result.Entries | Where-Object { !$sdkSymbols.Contains($_) })
        if ($missing.Count) {
            throw "$file has $($missing.Count) imports outside the reviewed Windows 10 SDK libraries, including $($missing[0])"
        }
        Write-Host "Verified $file against Windows SDK 10.0.19041.5"
    }
    if ($result.Digest -cnotin $reviewed) {
        throw "Unreviewed imports for $file (SHA-256 $($result.Digest)). Check with -SdkArchive and review before changing the baseline."
    }
    if ($pairDigest -and $pairDigest -cne $result.Digest) {
        throw 'Both programs must be built with the same reviewed Windows import table.'
    }
    $pairDigest = $result.Digest
    Write-Host "OK $file | AMD64 PE32+ | $($result.Entries.Count) imports ($($result.Ordinals) ordinals), $($result.Dlls) DLLs | $($result.Languages) manifests"
}
Write-Host 'Windows 10 22H2 static preflight passed. Runtime and GPU support require an actual Windows 10 test.'
