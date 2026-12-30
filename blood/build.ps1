# Windows x64, PowerShell 7. Nothing is installed globally.
[CmdletBinding()]
param(
    [switch]$Release,
    [switch]$Test,
    [switch]$Lint,
    [switch]$Offline,
    [switch]$Bootstrap,
    [switch]$TestCodex,
    [switch]$TestIdentity,
    [switch]$Package,
    [string]$BloodPath,
    [string]$ClangPath
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'CarteLink requires Windows x64 and PowerShell 7.'
}
if ($Offline -and $Bootstrap) { throw 'Choose either offline or bootstrap mode.' }
if ($Package -and -not $Release) { throw 'Portable packaging requires -Release.' }
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$lab = Join-Path $root 'target\blood-lab'
if ($Bootstrap) { & (Join-Path $PSScriptRoot 'toolchain.ps1') }
function Resolve-CarteTool([string]$Override, [string]$Bundled, [string]$Name) {
    if ($Override) { return (Resolve-Path -LiteralPath $Override).Path }
    if (Test-Path -LiteralPath $Bundled -PathType Leaf) { return $Bundled }
    $tool = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($tool) { return $tool.Source }
    throw "Missing $Name. Install the Windows x64 build tools, then run with -Bootstrap."
}
$compiler = Resolve-CarteTool $BloodPath (Join-Path $lab 'sdk\bin\blood.exe') 'blood.exe'
$clang = Resolve-CarteTool $ClangPath (Join-Path $lab 'llvm\bin\clang.exe') 'clang.exe'
$llvm = Split-Path -Parent $clang
$rc = Resolve-CarteTool '' (Join-Path $llvm 'llvm-rc.exe') 'llvm-rc.exe'
$flavor = if ($Release) { 'Release' } else { 'Debug' }
$out = Join-Path $root "target\blood\$flavor"
$stageRoot = Join-Path $root 'target\blood\work'
$workspace = Join-Path $stageRoot ([Guid]::NewGuid().ToString('N'))
$source = Join-Path $workspace 'src'
$stamp = Join-Path $workspace 'stamp'
$envBefore = @{}
foreach ($key in @('BLOOD_CC','BLOOD_CPU','BLOOD_HOME','BLOOD_CACHE','BLOOD_CACHE_DIR','BLOOD_PKG_CACHE','PATH','CARTELINK_TEST_CODEX','CARTELINK_FIXTURE_EXE','CARTELINK_FIXTURE_PEM','CARTELINK_FIXTURE_SIGNATURE','GIT_TERMINAL_PROMPT')) {
    $envBefore[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}
function Invoke-CarteCompiler {
    & $compiler @args
    if ($LASTEXITCODE -ne 0) { throw "Blood failed with exit code $LASTEXITCODE. Command: $args" }
}
function Set-CarteResources([string]$Program, [bool]$ConsoleMode) {
    $resFile = Join-Path $stamp 'app.res'
    $flags = @('/FO',$resFile)
    if ($ConsoleMode) { $flags += @('/D','CONSOLE_APP') }
    Push-Location -LiteralPath $stamp
    try {
        & $rc @flags 'app.rc'
        if ($LASTEXITCODE -ne 0) { throw "llvm-rc exited with $LASTEXITCODE" }
        & (Join-Path $stamp 'stamp.exe') $Program $resFile
        if ($LASTEXITCODE -ne 0) { throw "Resource embedding failed with $LASTEXITCODE" }
    } finally { Pop-Location }
}
try {
    $null = New-Item -ItemType Directory -Force -Path $source,$stamp,$out
    $env:BLOOD_CC = $clang
    $env:BLOOD_CPU = 'generic'
    $env:PATH = $llvm + ';' + (Split-Path -Parent $compiler) + ';' + $env:PATH
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:CARTELINK_TEST_CODEX = if ($TestCodex) { '1' } else { '0' }
    if (-not $env:BLOOD_HOME) { $env:BLOOD_HOME = Join-Path $lab 'home' }
    if (-not $env:BLOOD_CACHE) { $env:BLOOD_CACHE = Join-Path ([System.IO.Path]::GetTempPath()) 'cartelink-blood-0.0.26' }
    if (-not $env:BLOOD_CACHE_DIR) { $env:BLOOD_CACHE_DIR = $env:BLOOD_CACHE }
    if (-not $env:BLOOD_PKG_CACHE) { $env:BLOOD_PKG_CACHE = Join-Path $env:BLOOD_CACHE 'packages' }
    $version = & $compiler --version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch 'blood 0\.0\.26\b') { throw "Expected Blood 0.0.26, got $version" }
    Write-Host "CarteLink $flavor - $version"
    foreach ($part in @('shared','core','clients','engine','identity','desktop')) {
        $folder = Join-Path $PSScriptRoot $part
        if (-not (Test-Path -LiteralPath $folder)) { continue }
        foreach ($file in (Get-ChildItem -LiteralPath $folder -Filter '*.blood' -File)) {
            if ($file.Name -eq 'package.blood') { continue }
            if (Test-Path -LiteralPath (Join-Path $source $file.Name)) { throw "Duplicate source name: $($file.Name)" }
            Copy-Item -LiteralPath $file.FullName -Destination $source
        }
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.blood'),(Join-Path $PSScriptRoot 'package.lock') -Destination $source
    Copy-Item -Path "$PSScriptRoot\tools\stamp\*.blood","$PSScriptRoot\packaging\*","$root\build\icon.ico","$root\preview\assets\*.png" -Destination $stamp
    $manifestPath = Join-Path $stamp 'app.manifest'
    [IO.File]::WriteAllText($manifestPath,[IO.File]::ReadAllText($manifestPath).Replace("`r`n","`n"))
    Push-Location -LiteralPath $stamp
    try {
        Invoke-CarteCompiler check --offline
        Invoke-CarteCompiler build --offline -o (Join-Path $stamp 'stamp.exe')
    } finally { Pop-Location }
    if ($Test -or $TestCodex) {
        $rsa = [System.Security.Cryptography.RSA]::Create(2048)
        try {
            $env:CARTELINK_FIXTURE_PEM = Join-Path $workspace 'fixture-key.pem'
            [System.IO.File]::WriteAllText($env:CARTELINK_FIXTURE_PEM, $rsa.ExportPkcs8PrivateKeyPem())
            $signature = $rsa.SignData([Text.Encoding]::UTF8.GetBytes('CarteLink service verification'), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
            $env:CARTELINK_FIXTURE_SIGNATURE = [Convert]::ToBase64String($signature).TrimEnd('=').Replace('+','-').Replace('/','_')
        } finally { $rsa.Dispose() }
        $qa = Join-Path $root 'target\blood\qa'
        $mock = Join-Path $workspace 'fixture'
        $null = New-Item -ItemType Directory -Force -Path $qa,$mock
        Copy-Item -Path "$PSScriptRoot\test\codex-fixture\*.blood" -Destination $mock
        $env:CARTELINK_FIXTURE_EXE = Join-Path $qa 'codex-test-fixture.exe'
        Push-Location -LiteralPath $mock
        try {
            Invoke-CarteCompiler check --offline
            Invoke-CarteCompiler build --offline -o $env:CARTELINK_FIXTURE_EXE
        } finally { Pop-Location }
    }
    Push-Location -LiteralPath $source
    try {
        if (-not $Offline) {
            # Blood 0.0.26 requires provenance receipts even during a frozen
            # fetch. Seed the cache first, then verify the checked-in lock.
            $locked = (Get-FileHash -LiteralPath 'package.lock' -Algorithm SHA256).Hash
            Invoke-CarteCompiler pkg fetch
            if ((Get-FileHash -LiteralPath 'package.lock' -Algorithm SHA256).Hash -ne $locked) {
                throw 'Dependency lock changed during fetch. Check the compiler and package sources.'
            }
        }
        Invoke-CarteCompiler check --frozen --offline
        if ($Lint) { Invoke-CarteCompiler lint --frozen }
        if ($Test -or $TestCodex) { Invoke-CarteCompiler test --frozen --offline --engine native }
        if ($TestIdentity) {
            & node.exe (Join-Path $PSScriptRoot 'identity/test/run.mjs') $source $compiler
            if ($LASTEXITCODE) { throw 'Isolated identity test failed' }
            if ($Test) {
                & node.exe (Join-Path $PSScriptRoot 'test/subscription-launch.mjs') $source $compiler $env:CARTELINK_FIXTURE_EXE
                if ($LASTEXITCODE) { throw 'Isolated subscription launcher test failed' }
                & node.exe (Join-Path $PSScriptRoot 'test/agy-launch.mjs') $source $compiler $env:CARTELINK_FIXTURE_EXE
                if ($LASTEXITCODE) { throw 'Isolated Antigravity API session test failed' }
                & node.exe (Join-Path $PSScriptRoot 'test/client-launch.mjs') $source $compiler $env:CARTELINK_FIXTURE_EXE
                if ($LASTEXITCODE) { throw 'Isolated connected client launch test failed' }
            }
        }
        $opt = if ($Release) { '--release' } else { '--dev' }
        $consoleExe = Join-Path $workspace 'CarteLink-CLI.exe'
        $desktopExe = Join-Path $workspace 'CarteLink.exe'
        Invoke-CarteCompiler build $opt --frozen --offline -o $consoleExe
        Set-CarteResources $consoleExe $true
        $manifest = Join-Path $source 'package.blood'
        $original = Get-Content -LiteralPath $manifest -Raw
        $updated = $original.Replace('windows: Link { libs:', 'windows: Link { ld_flags: ["-Wl,/SUBSYSTEM:WINDOWS"], libs:')
        if ($updated -eq $original) { throw 'No Windows linker configuration in package.blood' }
        Set-Content -LiteralPath $manifest -Value $updated -Encoding utf8NoBOM
        Invoke-CarteCompiler build $opt --frozen --offline -o $desktopExe
        Set-CarteResources $desktopExe $false
        & $consoleExe version
        if ($LASTEXITCODE -ne 0) { throw 'The packaged CLI failed its version check.' }
        Copy-Item -LiteralPath $consoleExe,$desktopExe -Destination $out -Force
    } finally { Pop-Location }
    if ($Package) { & (Join-Path $PSScriptRoot 'package.ps1') -Source $out -Sdk (Split-Path -Parent (Split-Path -Parent $compiler)) }
    Write-Host "Built $out\CarteLink.exe"
} finally {
    foreach ($key in $envBefore.Keys) { [Environment]::SetEnvironmentVariable($key, $envBefore[$key], 'Process') }
    if (Test-Path -LiteralPath $workspace) {
        $absolute = (Resolve-Path -LiteralPath $workspace).Path
        $expected = (Resolve-Path -LiteralPath $stageRoot).Path
        if ((Split-Path -Parent $absolute) -eq $expected -and (Split-Path -Leaf $absolute) -match '^[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $absolute -Recurse -Force
        }
    }
}
