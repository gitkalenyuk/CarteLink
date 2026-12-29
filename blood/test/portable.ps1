# Verify the unsigned archive and EXE resources without launching the GUI.
[CmdletBinding()]
param([string]$Source)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $Source) { $Source = Join-Path $root 'target\blood\Release' }
$Source = (Resolve-Path -LiteralPath $Source).Path
$target = Join-Path $root 'target'
$folder = Join-Path $target ('portable-check-' + [Guid]::NewGuid().ToString('N'))
$products = @('CarteLink.exe','CarteLink-CLI.exe','CarteLink-Windows-x64.zip')
$hashes = @{}
foreach ($line in (Get-Content -LiteralPath (Join-Path $Source 'SHA256SUMS.txt'))) {
    if ($line -notmatch '^([0-9a-f]{64})  (.+)$') { throw 'Malformed checksum entry' }
    $digest = $Matches[1]
    $file = $Matches[2]
    if ($file -notin $products -or $hashes.ContainsKey($file)) { throw 'Unexpected checksum entry' }
    if ((Get-FileHash -LiteralPath (Join-Path $Source $file)).Hash -ne $digest) { throw "Checksum mismatch in $file" }
    $hashes[$file] = $digest
}
if ($hashes.Count -ne 3) { throw 'Incomplete checksums' }
$zip = Join-Path $Source $products[2]
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    $expected = @('CarteLink.exe','CarteLink-CLI.exe','START-HERE.txt','usage.md','clients.md','providers.md','signin.md','engine.md',
        'licenses/Blood.txt','licenses/CarteLink.txt','licenses/THIRD-PARTY-NOTICES.md','licenses/UNICODE-LICENSE.txt')
    $diff = @(Compare-Object -ReferenceObject $expected -DifferenceObject @($archive.Entries.FullName) -CaseSensitive)
    if ($diff.Count -ne 0) { throw "Unexpected content in archive $($diff.InputObject -join ', ')" }
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName -notmatch '^[^/]+\.md$') { continue }
        $reader = [IO.StreamReader]::new($entry.Open(), [Text.Encoding]::UTF8)
        try { $body = $reader.ReadToEnd() } finally { $reader.Dispose() }
        foreach ($link in [regex]::Matches($body,'\]\((?!https?://|#|mailto:)([^#\)]+)')) {
            if ($link.Groups[1].Value -cnotin $expected) { throw "Broken local link in $($entry.FullName)" }
        }
    }
} finally { $archive.Dispose() }

function Test-CartePortableImage([string]$Path, [bool]$Console) {
    $item = Get-Item -LiteralPath $Path
    if ($item.VersionInfo.ProductVersion -ne '4.0.0-alpha.1') { throw 'Invalid version resource' }
    $image = [IO.File]::ReadAllBytes($Path)
    $pe = [BitConverter]::ToInt32($image,0x3c)
    if ([BitConverter]::ToInt32($image,$pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($image,$pe+4) -ne 0x8664 -or
        [BitConverter]::ToUInt16($image,$pe+24) -ne 0x20b) { throw 'Expected PE32+ for Windows x64' }
    $subsystem = [BitConverter]::ToUInt16($image, $pe+24+68)
    if ($subsystem -ne (2 + [int]$Console)) { throw 'Wrong subsystem' }
    $text = [Text.Encoding]::Latin1.GetString($image)
    if (!$text.Contains('level="asInvoker"') -or !$text.Contains('PerMonitorV2')) { throw 'Missing application manifest' }
    if (!$text.Contains('CryptProtectData') -or !$text.Contains('WinHttpOpen')) { throw 'Missing native imports' }
    if (-not $Console) {
        if (!$text.Contains('Shell_NotifyIconW') -or !$text.Contains('GetOpenFileNameW')) { throw 'Missing shell imports' }
        foreach ($asset in @('portal','ready','backup','account')) {
            $png = [IO.File]::ReadAllBytes((Join-Path $root "preview\assets\$asset.png"))
            if (!$text.Contains([Text.Encoding]::Latin1.GetString($png))) { throw "Missing application art $asset" }
        }
    }
}

$null = New-Item -Path $folder -ItemType Directory
try {
    $bin = Join-Path $folder 'Збірка з пробілами'
    [IO.Compression.ZipFile]::ExtractToDirectory($zip,$bin)
    foreach ($name in $products[0..1]) {
        $path = Join-Path $bin $name
        if ((Get-FileHash -LiteralPath $path).Hash -ne $hashes[$name]) { throw "ZIP mismatch in $name" }
        Test-CartePortableImage $path ($name -eq 'CarteLink-CLI.exe')
    }
    $user = Join-Path $folder 'Користувач'
    $profileDir = Join-Path $folder 'Профіль'
    $null = [IO.Directory]::CreateDirectory($user)
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $bin 'CarteLink-CLI.exe'))
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.WorkingDirectory = $folder
    $start.Environment.Clear()
    foreach ($name in @('SystemRoot','windir','ComSpec','TEMP','TMP','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE')) {
        $start.Environment[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    $start.Environment['PATH'] = Join-Path $env:SystemRoot 'System32'
    foreach ($name in @('USERPROFILE','APPDATA','LOCALAPPDATA','CARTELINK_CLIENT_HOME','HOME')) {
        $start.Environment[$name] = $user
    }
    $start.Environment['CARTELINK_HOME'] = $profileDir
    $start.ArgumentList.Add('catalog')
    $child = [Diagnostics.Process]::Start($start)
    try {
        $data = $child.StandardOutput.ReadToEndAsync()
        if (!$child.WaitForExit(15000)) { $child.Kill(); throw 'Portable CLI timeout' }
        if ($child.ExitCode -ne 0) { throw 'Portable CLI failed' }
        $reply = $data.GetAwaiter().GetResult() | ConvertFrom-Json
        if (!$reply.ok -or $reply.snapshot.running -or $reply.snapshot.accounts.Count -ne 0) { throw 'Unexpected fresh profile state' }
        $catalog = $reply.snapshot.presets
        if ($catalog.Count -lt 80 -or @($catalog.id | Sort-Object -Unique).Count -ne $catalog.Count) { throw 'Incomplete catalog' }
        if (!(Test-Path -LiteralPath (Join-Path $profileDir 'profile.dat'))) { throw 'Isolated profile missing' }
    } finally { $child.Dispose() }
    Write-Host "PASS portable Windows x64 • 3 checksums • $($expected.Count) entries • manifest, icons and native imports • $($catalog.Count) API options • isolated CLI in Unicode path"
} finally {
    $absolute = (Resolve-Path -LiteralPath $folder).Path
    if ((Split-Path -Parent $absolute) -eq (Resolve-Path -LiteralPath $target).Path -and (Split-Path -Leaf $absolute) -match '^portable-check-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $absolute -Recurse -Force
    }
}
