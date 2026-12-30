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
        if ((Get-Item -LiteralPath $path).VersionInfo.ProductVersion -ne '4.0.0-alpha.10') { throw "Missing or unexpected version in $exe" }
        Copy-Item -LiteralPath $path -Destination $draft
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'packaging\START-HERE.txt'),(Join-Path $PSScriptRoot 'docs\clients.md'),(Join-Path $PSScriptRoot 'docs\usage.md'),(Join-Path $PSScriptRoot 'docs\providers.md'),(Join-Path $PSScriptRoot 'docs\parity.md'),(Join-Path $PSScriptRoot 'docs\gitlab.md') -Destination $draft
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'identity\README.md') -Destination (Join-Path $draft 'signin.md')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'engine\README.md') -Destination (Join-Path $draft 'engine.md')
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $licenses 'CarteLink.txt')
    Copy-Item -LiteralPath (Join-Path $Sdk 'LICENSE') -Destination (Join-Path $licenses 'Blood.txt')
    Copy-Item -LiteralPath (Join-Path $Sdk 'THIRD-PARTY-NOTICES.md'),(Join-Path $Sdk 'UNICODE-LICENSE.txt') -Destination $licenses
    $temporary = Join-Path $draft 'out.zip'
    # Keep local paths, archive member ordering, modification times and checkout
    # line endings from varying between builds of the same version on Windows.
    $files = [string[]]@(Get-ChildItem -LiteralPath $draft -Recurse -File | ForEach-Object {
        [IO.Path]::GetRelativePath($draft,$_.FullName).Replace('\','/')
    })
    [array]::Sort($files,[StringComparer]::Ordinal)
    $date = [DateTimeOffset]::new(2026,12,29,0,0,0,[TimeSpan]::Zero)
    if ($env:SOURCE_DATE_EPOCH -match '^\d+$') {
        $date = [DateTimeOffset]::FromUnixTimeSeconds([long]$env:SOURCE_DATE_EPOCH)
        if ($date.Year -lt 1980 -or $date.Year -gt 2107) { throw 'Date outside ZIP range' }
    }
    $output = [IO.Compression.ZipFile]::Open($temporary,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in $files) {
            $inputPath = Join-Path $draft $name
            $entry = $output.CreateEntry($name,[IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = $date
            $entry.ExternalAttributes = 32
            $stream = $entry.Open()
            try {
                if ($name -match '\.(txt|md|html)$') {
                    $content = [IO.File]::ReadAllText($inputPath).Replace("`r`n","`n")
                    if ($name -in @('signin.md','engine.md')) {
                        $content = $content.Replace('../docs/clients.md','clients.md').Replace('../docs/providers.md','providers.md') -creplace '\[([^\]]+)\]\([A-Za-z0-9_]+_tests\.blood\)', '$1'
                    }
                    if ($name -eq 'providers.md') {
                        $content = $content.Replace('../identity/README.md','signin.md').Replace('[catalog.blood](../core/catalog.blood)','catalog.blood')
                    }
                    if ($name -eq 'parity.md') {
                        $content = $content.Replace('../identity/README.md','signin.md').Replace('../engine/README.md','engine.md')
                        $content = $content -creplace '\[([^\]]+)\]\(\.\./(?:clients|core)/[A-Za-z0-9_]+\.blood\)', '$1'
                        $content = $content.Replace('[Методика перевірки](verification.md)', 'Методика перевірки міститься у вихідному коді в `blood/docs/verification.md`')
                    }
                    $stream.Write([Text.Encoding]::UTF8.GetBytes($content))
                } else {
                    $inputFile = [IO.File]::OpenRead($inputPath)
                    try { $inputFile.CopyTo($stream) } finally { $inputFile.Dispose() }
                }
            } finally { $stream.Dispose() }
        }
    } finally { $output.Dispose() }
    $archive = [System.IO.Compression.ZipFile]::OpenRead($temporary)
    try {
        $names = $archive.Entries | Select-Object -ExpandProperty FullName
        foreach ($required in @('CarteLink.exe','CarteLink-CLI.exe','START-HERE.txt','clients.md','usage.md','providers.md','parity.md','gitlab.md','signin.md','engine.md')) {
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
        foreach ($asset in Get-ChildItem -LiteralPath $from -File) {
            if ($asset.Extension -in @('.html','.js','.css','.txt','.svg')) {
                # git archive and Windows worktrees can use different newlines.
                $text = [IO.File]::ReadAllText($asset.FullName).ReplaceLineEndings([string][char]10)
                [IO.File]::WriteAllText((Join-Path $to $asset.Name),$text,[Text.UTF8Encoding]::new($false))
            } else { Copy-Item -LiteralPath $asset.FullName -Destination $to -Force }
        }
    }
    Copy-Item -LiteralPath (Join-Path $root 'docs\favicon.ico'),$zip,(Join-Path $Source 'SHA256SUMS.txt') -Destination $site -Force
    $html = Get-Content -LiteralPath (Join-Path $root 'docs\index.html') -Raw
    $offline = $html.Replace('<html lang="uk">','<html lang="uk" data-bundle>').ReplaceLineEndings([string][char]10)
    if (!$offline.Contains('<html lang="uk" data-bundle>')) { throw 'Missing local download marker.' }
    [IO.File]::WriteAllText((Join-Path $site 'index.html'),$offline,[Text.UTF8Encoding]::new($false))
    Write-Host "Portable ZIP $zip"
    Write-Host "Offline site $site\index.html"
} finally {
    $abs = (Resolve-Path -LiteralPath $draft).Path
    if ((Split-Path -Parent $abs) -eq (Resolve-Path -LiteralPath $work).Path -and (Split-Path -Leaf $abs) -match '^[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $abs -Force -Recurse
    }
}
