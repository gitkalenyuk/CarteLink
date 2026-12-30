# Verify the unsigned archive and EXE resources without launching the GUI.
[CmdletBinding()]
param([string]$Source,[switch]$CheckGuides)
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
    $expected = @('CarteLink.exe','CarteLink-CLI.exe','START-HERE.txt','usage.md','clients.md','providers.md','parity.md','gitlab.md','signin.md','engine.md',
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

# Read the PE32+ import directory instead of matching arbitrary resource text.
function Get-CarteNativeImports([byte[]]$Image, [int]$Pe) {
    $headers = $Pe + 24
    $sections = $headers + [BitConverter]::ToUInt16($Image, $Pe+20)
    $count = [BitConverter]::ToUInt16($Image, $Pe+6)
    if ($count -gt 96 -or $sections + $count * 40 -gt $Image.Length) { throw 'Invalid section count' }
    $map = for ($j=0; $j -lt $count; $j++) {
        $at = $sections + 40*$j
        [pscustomobject]@{
            Rva = [BitConverter]::ToUInt32($Image, $at+12)
            Length = [BitConverter]::ToUInt32($Image, $at+16)
            Offset = [BitConverter]::ToUInt32($Image, $at+20)
        }
    }
    function ConvertFrom-CarteRva([uint32]$Rva) {
        foreach ($part in $map) {
            if ($Rva -ge $part.Rva -and $Rva - $part.Rva -lt $part.Length) {
                $offset = $part.Offset + ($Rva - $part.Rva)
                if ($offset -lt $Image.Length) { return [int]$offset }
            }
        }
        throw 'Invalid PE offset'
    }
    $directory = ConvertFrom-CarteRva ([BitConverter]::ToUInt32($Image,$headers + 120))
    $length = [BitConverter]::ToUInt32($Image,$headers + 124)
    if ($length -lt 40 -or $length -gt 65536 -or $directory + $length -gt $Image.Length) { throw 'Invalid imports' }
    for ($i=0; $i+20 -le $length; $i+=20) {
        $nameRva = [BitConverter]::ToUInt32($Image,$directory + $i + 12)
        if (!$nameRva) { return }
        $pos = ConvertFrom-CarteRva $nameRva
        $stop = [Array]::IndexOf($Image,[byte]0,$pos)
        if ($stop -le $pos -or $stop-$pos -gt 250) { throw 'Invalid DLL name' }
        [Text.Encoding]::ASCII.GetString($Image,$pos,$stop-$pos)
    }
    throw 'Missing end of import directory'
}

function Test-CartePortableImage([string]$Path, [bool]$Console) {
    $item = Get-Item -LiteralPath $Path
    if ($item.VersionInfo.ProductVersion -ne '4.0.0-alpha.10') { throw 'Invalid version resource' }
    $image = [IO.File]::ReadAllBytes($Path)
    $pe = [BitConverter]::ToInt32($image,0x3c)
    if ([BitConverter]::ToInt32($image,$pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($image,$pe+4) -ne 0x8664 -or
        [BitConverter]::ToUInt16($image,$pe+24) -ne 0x20b) { throw 'Expected PE32+ for Windows x64' }
    $subsystem = [BitConverter]::ToUInt16($image, $pe+24+68)
    if ($subsystem -ne (2 + [int]$Console)) { throw 'Wrong subsystem' }
    $imports = @(Get-CarteNativeImports $image $pe)
    $extra = @($imports | Where-Object {
        $_ -notmatch '^(api-ms-win-(?:crt|core)-[a-z0-9-]+|KERNEL32|ADVAPI32|USER32|CRYPT32|SHELL32|COMDLG32|WINHTTP|WS2_32|ncrypt|ole32|d3d12|dxgi|DWrite|dcomp|dwmapi|IMM32|OLEAUT32|GDI32)\.dll$'
    })
    if ($extra.Count) { throw "Unexpected runtime dependencies in $Path ($($extra -join ', '))" }
    if ($imports -notcontains 'WINHTTP.dll' -or $imports -notcontains 'CRYPT32.dll') {
        throw 'Missing native networking or data protection library'
    }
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
    if ($CheckGuides) {
        & node (Join-Path $PSScriptRoot 'offline-help.mjs') --windows $bin --sources
        if ($LASTEXITCODE) { throw 'Offline guide verification failed.' }
    }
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
        if ($catalog.Count -lt 100 -or @($catalog.id | Sort-Object -Unique).Count -ne $catalog.Count) { throw 'Incomplete catalog' }
        if (!(Test-Path -LiteralPath (Join-Path $profileDir 'profile.dat'))) { throw 'Isolated profile missing' }
    } finally { $child.Dispose() }
    Write-Host "PASS portable Windows x64 • 3 checksums • $($expected.Count) entries • manifest, icons and native imports • $($catalog.Count) API options • isolated CLI in Unicode path"
} finally {
    $absolute = (Resolve-Path -LiteralPath $folder).Path
    if ((Split-Path -Parent $absolute) -eq (Resolve-Path -LiteralPath $target).Path -and (Split-Path -Leaf $absolute) -match '^portable-check-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $absolute -Recurse -Force
    }
}
