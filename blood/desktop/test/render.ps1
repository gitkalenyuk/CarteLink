# Windows x64, PowerShell 7. Uses only public example data and headless surfaces.
[CmdletBinding()]
param(
    [switch]$Offline,
    [switch]$Compact,
    [switch]$Profiles,
    [switch]$Instructions,
    [switch]$Blocked,
    [switch]$Quick,
    [switch]$Projects,
    [switch]$Panel,
    [switch]$Motion,
    [switch]$Journey,
    [string]$OutputPath
)
$ErrorActionPreference = 'Stop'
if (@($Motion, $Journey, $Compact, $Profiles, $Instructions, $Blocked, $Quick, $Projects, $Panel).Where({ $_.IsPresent }).Count -gt 1) {
    throw 'Use -Motion, -Journey, -Compact, -Profiles, -Instructions, -Blocked, -Quick, -Projects and -Panel in separate runs.'
}
if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'The renderer requires Windows x64 and PowerShell 7.'
}
$bloodRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$repo = Split-Path -Parent $bloodRoot
$lab = Join-Path $repo 'target\blood-lab'
$stage = Join-Path $repo 'target\desktop-dev'
$work = Join-Path $stage ([Guid]::NewGuid().ToString('N'))
$source = Join-Path $work 'src'
$assets = Join-Path $work 'assets'
$program = Join-Path $work 'screens.exe'
$compiler = Join-Path $lab 'sdk\bin\blood.exe'
$llvm = Join-Path $lab 'llvm\bin'
$clang = Join-Path $llvm 'clang.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf) -or !(Test-Path -LiteralPath $clang -PathType Leaf)) {
    throw 'Run pwsh -File blood/toolchain.ps1 first.'
}
if (!$OutputPath) {
    $folder = if ($Motion) { 'screens-motion' } elseif ($Compact) { 'screens-compact' } elseif ($Profiles) { 'screens-profiles' } elseif ($Instructions) { 'screens-instructions' } elseif ($Blocked) { 'screens-blocked' } elseif ($Quick) { 'screens-quick' } elseif ($Projects) { 'screens-projects' } elseif ($Panel) { 'screens-panel' } else { 'screens' }
    $OutputPath = Join-Path $stage $folder
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$before = @{}
foreach ($key in @('BLOOD_CC','BLOOD_CPU','BLOOD_HOME','BLOOD_CACHE','BLOOD_CACHE_DIR','BLOOD_PKG_CACHE','PATH','GIT_TERMINAL_PROMPT')) {
    $before[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
}
try {
    $env:BLOOD_CC = $clang
    $env:BLOOD_CPU = 'generic'
    $env:PATH = $llvm + ';' + (Split-Path -Parent $compiler) + ';' + $env:PATH
    $env:GIT_TERMINAL_PROMPT = '0'
    if (!$env:BLOOD_HOME) { $env:BLOOD_HOME = Join-Path $lab 'home' }
    if (!$env:BLOOD_CACHE) { $env:BLOOD_CACHE = Join-Path ([IO.Path]::GetTempPath()) 'cartelink-blood-0.0.26' }
    if (!$env:BLOOD_CACHE_DIR) { $env:BLOOD_CACHE_DIR = $env:BLOOD_CACHE }
    if (!$env:BLOOD_PKG_CACHE) { $env:BLOOD_PKG_CACHE = Join-Path $env:BLOOD_CACHE 'packages' }
    $null = New-Item -ItemType Directory -Force -Path $source,$assets,$OutputPath
    foreach ($part in @('shared','core','clients','engine','identity','desktop')) {
        foreach ($file in (Get-ChildItem -LiteralPath (Join-Path $bloodRoot $part) -File -Filter '*.blood')) {
            if ($file.Name -in @('main.blood','package.blood') -or $file.Name -like '*_tests.blood') { continue }
            if (Test-Path -LiteralPath (Join-Path $source $file.Name)) { throw "Duplicate source name $($file.Name)" }
            Copy-Item -LiteralPath $file.FullName -Destination $source
        }
    }
    $entry = if ($Journey) { 'journey.blood' } elseif ($Panel) { 'panel.blood' } else { 'screens.blood' }
    if ($Journey) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'journey_controls.blood'),(Join-Path $PSScriptRoot 'journey_windows.blood') -Destination $source
    }
    Copy-Item -LiteralPath (Join-Path $bloodRoot 'package.blood'),(Join-Path $bloodRoot 'package.lock'),(Join-Path $PSScriptRoot $entry) -Destination $source
    Copy-Item -Path (Join-Path $repo 'preview\assets\*.png') -Destination $assets
    Push-Location -LiteralPath $source
    try {
        if (!$Offline) {
            & $compiler pkg fetch --frozen
            if ($LASTEXITCODE -ne 0) { throw 'Blood package fetch failed.' }
        }
        & $compiler build --dev --frozen --offline -o $program
        if ($LASTEXITCODE -ne 0) { throw 'Blood renderer build failed.' }
    } finally { Pop-Location }
    if ($Journey) {
        & node.exe (Join-Path $PSScriptRoot 'journey.mjs') $program
        if ($LASTEXITCODE -ne 0) { throw "Native journey failed with code $LASTEXITCODE." }
        & node.exe (Join-Path $PSScriptRoot 'journey.mjs') $program --outline
        if ($LASTEXITCODE -ne 0) { throw "CPU layout journey failed with code $LASTEXITCODE." }
        return
    }
    Push-Location -LiteralPath $work
    try {
    if ($Motion) { & $program --motion } elseif ($Compact) { & $program --compact } elseif ($Profiles) { & $program --profiles } elseif ($Instructions) { & $program --instructions } elseif ($Blocked) { & $program --blocked } elseif ($Quick) { & $program --quick } elseif ($Projects) { & $program --projects } elseif ($Panel) { & node.exe (Join-Path $PSScriptRoot 'panel.mjs') $program } else { & $program }
        if ($LASTEXITCODE -ne 0) { throw "Native rendering failed with code $LASTEXITCODE." }
    } finally { Pop-Location }
    $images = Get-ChildItem -LiteralPath $work -File -Filter '*.png'
    $expectedCount = if ($Motion) { 162 } elseif ($Compact) { 354 } elseif ($Profiles) { 18 } elseif ($Instructions -or $Blocked) { 40 } elseif ($Quick) { 48 } elseif ($Projects) { 32 } elseif ($Panel) { 28 } else { 28 }
    if ($images.Count -ne $expectedCount) { throw "Expected $expectedCount images, got $($images.Count)." }
    if ($Motion) { & (Join-Path $PSScriptRoot 'motion-review.ps1') -Source $work -OutputPath $OutputPath }
    foreach ($file in $images) { Copy-Item -LiteralPath $file.FullName -Destination $OutputPath -Force }
    Write-Host "Rendered $expectedCount native UI screenshots in $OutputPath"
} finally {
    foreach ($key in $before.Keys) { [Environment]::SetEnvironmentVariable($key,$before[$key],'Process') }
    if (Test-Path -LiteralPath $work) {
        $full = (Resolve-Path -LiteralPath $work).Path
        $expected = (Resolve-Path -LiteralPath $stage).Path
        if ((Split-Path -Parent $full) -eq $expected -and (Split-Path -Leaf $full) -match '^[0-9a-f]{32}$') {
            # Windows may retain the image briefly after the final worker exits.
            $until = [DateTime]::UtcNow.AddSeconds(12)
            while (Test-Path -LiteralPath $program -PathType Leaf) {
                try { Remove-Item -LiteralPath $program -Force -ErrorAction Stop }
                catch {
                    if ([DateTime]::UtcNow -ge $until) { throw }
                    Start-Sleep -Milliseconds 120
                }
            }
            Remove-Item -LiteralPath $full -Recurse -Force
        }
    }
}
