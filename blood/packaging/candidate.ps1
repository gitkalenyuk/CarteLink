#Requires -Version 7.2
# Read-only checks on the two build outputs. No extraction, publishing, or
# execution of downloaded binaries. The release zips remain byte-for-byte intact.
[CmdletBinding()]
param(
    [string]$WindowsDirectory,
    [string]$MacDirectory,
    [ValidateSet('arm64','universal')][string]$MacTarget = 'arm64',
    [switch]$WindowsOnly,
    [switch]$CheckOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$WindowsDirectory) { $WindowsDirectory = Join-Path $root 'target/blood/Release' }
. (Join-Path $PSScriptRoot 'apple-image.ps1')
$MacTarget = $MacTarget.ToLowerInvariant()
$universal = $MacTarget -ceq 'universal'
if (!$MacDirectory) {
    $MacDirectory = if ($universal) { Join-Path $root 'target/macos/Universal' } else { Join-Path $root 'target/macos/Release' }
}
$utf8 = [Text.UTF8Encoding]::new($false,$true)
$windowsZip = 'CarteLink-Windows-x64.zip'
$macZip = "CarteLink-macOS-$MacTarget.zip"
$windowsBins = @('CarteLink.exe','CarteLink-CLI.exe')
$licenses = @('Blood.txt','CarteLink.txt','THIRD-PARTY-NOTICES.md','UNICODE-LICENSE.txt')

function Get-CartePackageVersion([string]$File) {
    $text = [IO.File]::ReadAllText((Join-Path $root $File))
    if ($text -cnotmatch '(?m)^\s*version:\s*"(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)"\s*$') { throw "Missing version in $File" }
    return $Matches[1]
}
$version = Get-CartePackageVersion 'blood/package.blood'
if ($version -cne (Get-CartePackageVersion 'blood/macos/package.blood')) { throw 'Platform versions differ.' }

function Get-CartePackageBytes([string]$Folder, [string]$Name, [long]$MaxLength = 128MB) {
    $item = Get-Item -LiteralPath (Join-Path $Folder $Name) -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -lt 1 -or $item.Length -gt $MaxLength) { throw "Expected a regular bounded file for $Name." }
    return ,([IO.File]::ReadAllBytes($item.FullName))
}

function Get-CarteDigest([byte[]]$Data) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Data)).ToLowerInvariant()
}

function Get-CarteExpectedHashes([string]$Folder, [string[]]$Names) {
    $file = Get-CartePackageBytes $Folder 'SHA256SUMS.txt' 4096
    $sums = @{}
    foreach ($line in ($utf8.GetString($file).TrimEnd() -split '\r?\n')) {
        if ($line -cnotmatch '^([a-f0-9]{64})  ([a-zA-Z0-9._-]+)$' -or
            $Matches[2] -cnotin $Names -or $sums.ContainsKey($Matches[2])) { throw 'Unexpected checksum entry.' }
        $sums.Add($Matches[2], $Matches[1])
    }
    if ($sums.Count -ne $Names.Count) { throw 'Missing checksums.' }
    return $sums
}

function Test-CarteArchive([byte[]]$Bytes, [string[]]$Files, [hashtable]$Bound, [bool]$Apple) {
    $allowed = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $metadata = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($path in $Files) {
        $null = $allowed.Add($path)
        $parent = ''
        foreach ($part in $path.Split('/')) {
            if ($Apple) {
                # ditto --sequesterRsrc can include AppleDouble sidecars.
                $null = $metadata.Add('__MACOSX/' + $parent + '._' + $part)
                $null = $metadata.Add('__MACOSX/' + $parent)
            }
            $parent += $part + '/'
            if ($parent -cne ($path + '/')) { $null = $allowed.Add($parent) }
        }
    }
    $stream = [IO.MemoryStream]::new($Bytes,$false)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read)
        try {
            $total = 0L
            foreach ($entry in $zip.Entries) {
                $name = $entry.FullName
                if (!$seen.Add($name) -or (!$allowed.Contains($name) -and !$metadata.Contains($name))) {
                    throw 'Unexpected or duplicate entry in a candidate package.'
                }
                $mode = ($entry.ExternalAttributes -shr 16) -band 0xffff
                $kind = $mode -band 0xf000
                if ($name.EndsWith('/')) {
                    if ($entry.Length -ne 0 -or $kind -notin @(0,0x4000)) { throw 'Unexpected directory metadata.' }
                    continue
                }
                $total += $entry.Length
                if ($kind -notin @(0,0x8000) -or $entry.Length -lt 1 -or $entry.Length -gt 96MB -or $total -gt 192MB) {
                    throw 'Unexpected file type or size in package.'
                }
                $inputFile = $entry.Open()
                try {
                    $bytesRead = [byte[]]::new($entry.Length)
                    $offset = 0
                    while ($offset -lt $entry.Length) {
                        $n = $inputFile.Read($bytesRead, $offset, $bytesRead.Length - $offset)
                        if ($n -lt 1) { throw 'Truncated ZIP entry.' }
                        $offset += $n
                    }
                    if ($inputFile.ReadByte() -ne -1) { throw 'Incorrect ZIP entry size.' }
                } finally { $inputFile.Dispose() }
                if ($Bound.ContainsKey($name) -and (Get-CarteDigest $bytesRead) -cne $Bound[$name]) {
                    throw "Archive does not match the selected build for $name."
                }
                if ($name -ceq 'CarteLink.app/Contents/MacOS/CarteLink') {
                    if (($mode -band 0x40) -eq 0) { throw 'Expected an executable Apple Silicon or Intel Mach-O.' }
                    Test-CarteAppleProgram $bytesRead $MacTarget
                }
                if ($metadata.Contains($name) -and ($bytesRead.Length -lt 26 -or
                    [BitConverter]::ToUInt32($bytesRead,0) -ne 0x07160500)) { throw 'Invalid AppleDouble sidecar.' }
            }
            foreach ($path in $Files) { if (!$seen.Contains($path)) { throw "Missing required archive file $path." } }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
}

$winHashes = Get-CarteExpectedHashes $WindowsDirectory ($windowsBins + $windowsZip)
foreach ($bin in $windowsBins) {
    $data = Get-CartePackageBytes $WindowsDirectory $bin
    if ((Get-CarteDigest $data) -cne $winHashes[$bin]) { throw "Checksum mismatch for $bin." }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo((Get-Item -LiteralPath (Join-Path $WindowsDirectory $bin)).FullName)
    if ($info.ProductVersion -cne $version) { throw "Incorrect version in $bin." }
}
$win = Get-CartePackageBytes $WindowsDirectory $windowsZip
if ((Get-CarteDigest $win) -cne $winHashes[$windowsZip]) { throw 'Checksum mismatch for the Windows ZIP.' }
$winFiles = $windowsBins + @('START-HERE.txt','clients.md','usage.md','gitlab.md','providers.md','parity.md','signin.md','engine.md')
$winFiles += @($licenses | ForEach-Object { 'licenses/' + $_ })
$winHashes['START-HERE.txt'] = Get-CarteDigest (Get-CartePackageBytes $root 'blood/packaging/START-HERE.txt')
Test-CarteArchive $win $winFiles $winHashes $false
Write-Host "PASS Windows $version, two native programs and $($winFiles.Count) archive entries."
if ($WindowsOnly) { return }

$macHashes = Get-CarteExpectedHashes $MacDirectory @($macZip)
$mac = Get-CartePackageBytes $MacDirectory $macZip
if ((Get-CarteDigest $mac) -cne $macHashes[$macZip]) { throw 'Checksum mismatch for the macOS ZIP.' }
$contents = 'CarteLink.app/Contents/'
$macFiles = @('MacOS/CarteLink','_CodeSignature/CodeResources','Resources/CarteLink.icns')
$macFiles += @($licenses | ForEach-Object { 'Resources/licenses/' + $_ })
$bindings = @{
    'Info.plist' = 'blood/macos/Info.plist'
    'Resources/START-HERE.txt' = 'blood/macos/START-HERE.txt'
    'Resources/clients.md' = 'blood/macos/clients/README.md'
    'Resources/gitlab.md' = 'blood/docs/gitlab.md'
}
foreach ($image in 'portal','account','backup','ready') { $bindings["Resources/assets/$image.png"] = "preview/assets/$image.png" }
foreach ($path in $bindings.Keys) {
    $asset = Get-CartePackageBytes $root $bindings[$path]
    if ($universal -and $path -ceq 'Resources/START-HERE.txt') {
        # The universal package's first line is updated by build.sh before signing.
        $asset = $utf8.GetBytes($utf8.GetString($asset).Replace('для Mac з Apple Silicon','для Mac з Apple Silicon або Intel'))
    }
    $macHashes[$contents + $path] = Get-CarteDigest $asset
    $macFiles += $path
}
Test-CarteArchive $mac @($macFiles | ForEach-Object { $contents + $_ }) $macHashes $true
Write-Host "PASS macOS $version, $MacTarget executable and $($macFiles.Count) required bundle files."
if ($CheckOnly) { return }

$commit = git -C $root rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $commit -cnotmatch '^[a-f0-9]{40,64}$' -or
    ($env:GITHUB_ACTIONS -eq 'true' -and $env:GITHUB_SHA -cne $commit)) { throw 'Unexpected checkout revision.' }
$relative = 'target/candidate/review-' + [guid]::NewGuid().ToString('N')
$output = Join-Path $root $relative
$null = New-Item -ItemType Directory -Path $output
[IO.File]::WriteAllBytes((Join-Path $output $windowsZip),$win)
[IO.File]::WriteAllBytes((Join-Path $output $macZip),$mac)
$sums = "$($winHashes[$windowsZip])  $windowsZip`n$($macHashes[$macZip])  $macZip`n"
[IO.File]::WriteAllText((Join-Path $output 'SHA256SUMS.txt'),$sums,$utf8)
$manifest = [ordered]@{
    product = 'CarteLink'
    version = $version
    source = $commit
    published = $false
    macTarget = $MacTarget
    files = @(
        [ordered]@{ name = $windowsZip; bytes = $win.Length; sha256 = $winHashes[$windowsZip]; signing = 'unsigned' },
        [ordered]@{ name = $macZip; bytes = $mac.Length; sha256 = $macHashes[$macZip]; signing = 'ad-hoc'; notarized = $false }
    )
} | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $output 'candidate.json'),"$manifest`n",$utf8)
[PSCustomObject]@{ Path = $relative; Version = $version; Commit = $commit }
