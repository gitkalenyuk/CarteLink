# Local, reviewable Pages archive. No upload or deployment.
[CmdletBinding()]
param([switch]$Release, [switch]$Offline, [switch]$SkipBrowser)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Use PowerShell 7 or newer.' }
if ($Release -and $Offline) { throw 'Release links require access to GitHub. Omit -Offline or -Release.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$oldBrowser = $env:PREVIEW_BROWSER
Push-Location -LiteralPath $root
try {
    # Keep one argument as an array when splatting to the native Node process.
    $options = @(if ($Release) { '--release' })
    $source = & node blood/packaging/pages.mjs @options
    if ($LASTEXITCODE -or $source -cnotmatch '^target/pages/build-[a-zA-Z0-9_-]+/site$') { throw 'Site preparation failed.' }
    $site = (Resolve-Path -LiteralPath $source).Path
    $work = Split-Path -Parent $site
    & node blood/test/pages.mjs $source | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE) { throw 'Site verification failed.' }
    if (!$SkipBrowser) {
        & ./blood/test/browser/install.ps1 -Offline:$Offline | ForEach-Object { Write-Host $_ }
        $browsers = @($oldBrowser)
        if ($IsWindows) {
            $browsers += Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
            $browsers += Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft\Edge\Application\msedge.exe'
        }
        $found = @($browsers | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Sort-Object -Unique)
        if (!$found.Count) { throw 'Set PREVIEW_BROWSER to a compatible Chromium executable.' }
        foreach ($browser in $found) {
            $env:PREVIEW_BROWSER = $browser
            & node blood/test/site.cjs $source | ForEach-Object { Write-Host $_ }
            if ($LASTEXITCODE) { throw "Browser check failed with $browser" }
        }
        if ($env:GITHUB_ACTIONS -eq 'true' -and $IsWindows -and $found.Count -lt 2) { throw 'Expected both Chrome and Edge in CI.' }
    }
    & node blood/test/pages.mjs $source | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE) { throw 'Site changed after preparation.' }
    $manifest = Get-Content -LiteralPath (Join-Path $work 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
    $zip = Join-Path $work 'CarteLink-site.zip'
    $archive = [IO.Compression.ZipFile]::Open($zip,[IO.Compression.ZipArchiveMode]::Create)
    try {
        $names = [string[]]$manifest.files.Keys
        [Array]::Sort($names,[StringComparer]::Ordinal)
        foreach ($name in $names) {
            if ($name -notmatch '^(?:\.nojekyll|[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*\.[a-zA-Z0-9]+)$') { throw 'Unexpected public filename' }
            $data = [IO.File]::ReadAllBytes((Join-Path $site $name))
            if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($data)) -ne $manifest.files[$name]) {
                throw "Unexpected change to $name"
            }
            $entry = $archive.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $stream = $entry.Open()
            try { $stream.Write($data) } finally { $stream.Dispose() }
        }
    } finally { $archive.Dispose() }
    $sum = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    "$sum  CarteLink-site.zip" | Set-Content -Encoding ascii -LiteralPath (Join-Path $work 'SHA256SUMS.txt')
    Write-Host "Verified $($names.Count) site files in $zip"
    [pscustomobject]@{ Path = $source; Zip = $zip; Hash = $sum }
} finally {
    $env:PREVIEW_BROWSER = $oldBrowser
    Pop-Location
}
