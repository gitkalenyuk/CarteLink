[CmdletBinding()]
param([string]$Source, [string]$Sdk)
$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $Source) { $Source = Join-Path $root 'target\blood\Release' }
if (-not $Sdk) { $Sdk = Join-Path $root 'target\blood-lab\sdk' }
$Source = (Resolve-Path -LiteralPath $Source).Path
$work = Join-Path $root 'target\blood\packages'
$site = Join-Path $root 'target\site'
$draft = Join-Path $work ([Guid]::NewGuid().ToString('N'))
$licenses = Join-Path $draft 'licenses'
$zip = Join-Path $Source 'CarteLink-Windows-x64.zip'
$null = New-Item $draft,$licenses -ItemType Directory -Force
try {
    foreach ($exe in @('CarteLink.exe','CarteLink-CLI.exe')) {
        $path = Join-Path $Source $exe
        if ((Get-Item -LiteralPath $path).VersionInfo.ProductVersion -ne '4.0.0-alpha.1') { throw "Missing or unexpected version in $exe" }
        Copy-Item -LiteralPath $path -Destination $draft
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'packaging\START-HERE.txt'),(Join-Path $PSScriptRoot 'docs\clients.md') -Destination $draft
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $licenses 'CarteLink.txt')
    Copy-Item -LiteralPath (Join-Path $Sdk 'LICENSE') -Destination (Join-Path $licenses 'Blood.txt')
    Copy-Item -LiteralPath (Join-Path $Sdk 'THIRD-PARTY-NOTICES.md'),(Join-Path $Sdk 'UNICODE-LICENSE.txt') -Destination $licenses
    $temporary = Join-Path $draft 'out.zip'
    $files = Get-ChildItem -LiteralPath $draft -Force | Select-Object -ExpandProperty FullName
    Compress-Archive -LiteralPath $files -DestinationPath $temporary -CompressionLevel Optimal
    $archive = [System.IO.Compression.ZipFile]::OpenRead($temporary)
    try {
        $names = $archive.Entries | Select-Object -ExpandProperty FullName
        foreach ($required in @('CarteLink.exe','CarteLink-CLI.exe','START-HERE.txt','clients.md')) {
            if ($names -notcontains $required) { throw "Missing archive entry $required" }
        }
        if ($names -match '\.(json|dat|bak|log|toml|yaml|env)$') { throw 'Refusing to package profile data.' }
    } finally { $archive.Dispose() }
    Copy-Item -LiteralPath $temporary -Destination $zip -Force
    $sums = foreach ($item in @('CarteLink.exe','CarteLink-CLI.exe','CarteLink-Windows-x64.zip')) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $Source $item) -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $item"
    }
    $sums | Set-Content -LiteralPath (Join-Path $Source 'SHA256SUMS.txt') -Encoding ascii

    # Private offline preview. The public docs/ tree never embeds a draft binary.
    $null = New-Item (Join-Path $site 'assets') -ItemType Directory -Force
    foreach ($dir in @('brand','icons','site','screens','fonts')) {
        $from = Join-Path $root "docs\assets\$dir"
        $to = Join-Path $site "assets\$dir"
        $null = New-Item $to -ItemType Directory -Force
        Get-ChildItem -LiteralPath $from -File | Copy-Item -Destination $to -Force
    }
    Copy-Item -LiteralPath (Join-Path $root 'docs\favicon.ico'),$zip,(Join-Path $Source 'SHA256SUMS.txt') -Destination $site -Force
    $html = Get-Content -LiteralPath (Join-Path $root 'docs\index.html') -Raw
    $html.Replace('<html lang="uk">','<html lang="uk" data-bundle>') | Set-Content -LiteralPath (Join-Path $site 'index.html') -Encoding utf8NoBOM
    Write-Host "Portable ZIP $zip"
    Write-Host "Offline site $site\index.html"
} finally {
    $abs = (Resolve-Path -LiteralPath $draft).Path
    if ((Split-Path -Parent $abs) -eq (Resolve-Path -LiteralPath $work).Path -and (Split-Path -Leaf $abs) -match '^[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $abs -Force -Recurse
    }
}
