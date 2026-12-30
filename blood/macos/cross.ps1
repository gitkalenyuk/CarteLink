# Windows-side compiler verification. This produces relocatable objects,
# not a linked .app. The latter is verified by build.sh on an Apple SDK host.
[CmdletBinding()]
param(
    [switch]$Bootstrap,
    [switch]$Offline,
    [switch]$Keep,
    [switch]$Journey,
    [switch]$Intel,
    [string]$BloodPath,
    [string]$ClangPath
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $PSVersionTable.PSVersion.Major -lt 7) { throw 'Use PowerShell 7 on Windows x64.' }
if ($Bootstrap -and ($Offline -or $BloodPath -or $ClangPath)) { throw 'Select bootstrap, or use installed tools.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$lab = Join-Path $root 'target\blood-lab'
if ($Bootstrap) { & (Join-Path $root 'blood\toolchain.ps1') }
if (!$BloodPath) { $BloodPath = Join-Path $lab 'sdk\bin\blood.exe' }
if (!$ClangPath) { $ClangPath = Join-Path $lab 'llvm\bin\clang.exe' }
$blood = (Resolve-Path -LiteralPath $BloodPath).Path
$clang = (Resolve-Path -LiteralPath $ClangPath).Path
$base = Join-Path $root 'target\macos'
$null = New-Item -ItemType Directory -Force -Path $base
$base = (Resolve-Path -LiteralPath $base).Path
$work = Join-Path $base ('cross-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$source = Join-Path $work 'src'
$objects = Join-Path $work 'objects'
$null = New-Item -ItemType Directory -Path $objects
$before = @{}
foreach ($key in @('BLOOD_CC','BLOOD_CPU','BLOOD_HOME','BLOOD_CACHE','BLOOD_CACHE_DIR','BLOOD_PKG_CACHE','PATH','GIT_TERMINAL_PROMPT')) {
    $before[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
}
Push-Location -LiteralPath $root
try {
    $env:BLOOD_CC = $clang
    $env:BLOOD_CPU = 'generic'
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:PATH = (Split-Path -Parent $clang) + ';' + (Split-Path -Parent $blood) + ';' + $env:PATH
    if (!$env:BLOOD_HOME) { $env:BLOOD_HOME = Join-Path $lab 'home' }
    if (!$env:BLOOD_CACHE) { $env:BLOOD_CACHE = Join-Path ([IO.Path]::GetTempPath()) 'cartelink-blood-0.0.26' }
    if (!$env:BLOOD_CACHE_DIR) { $env:BLOOD_CACHE_DIR = $env:BLOOD_CACHE }
    if (!$env:BLOOD_PKG_CACHE) { $env:BLOOD_PKG_CACHE = Join-Path $env:BLOOD_CACHE 'packages' }
    $version = & $blood --version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch 'blood 0\.0\.26\b') { throw 'Expected Blood 0.0.26.' }
    $target = if ($Intel) { 'macos-x64' } else { 'macos-arm64' }
    $platform = if ($Intel) { 'x86_64-apple-macos15.0' } else { 'arm64-apple-macos15.0' }
    $irTarget = if ($Intel) { 'x86_64-apple-darwin' } else { 'aarch64-apple-darwin' }
    $cpu = if ($Intel) { 16777223 } else { 16777228 }
    $subtype = if ($Intel) { 3 } else { 0 }
    $assembly = @('blood/macos/stage.mjs', $source)
    if ($Intel) { $assembly += '--intel' }
    & node.exe @assembly
    if ($LASTEXITCODE -ne 0) { throw 'Could not assemble Apple sources.' }
    if ($Journey) {
        Copy-Item -LiteralPath blood/desktop/test/journey.blood -Destination (Join-Path $source 'main.blood') -Force
        Copy-Item -LiteralPath blood/desktop/test/journey_controls.blood,blood/macos/desktop/test/journey_macos.blood -Destination $source
    }
    Set-Location -LiteralPath $source
    if (!$Offline) {
        $lock = (Get-FileHash -LiteralPath 'package.lock').Hash
        & $blood pkg fetch
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath 'package.lock').Hash -ne $lock) { throw 'Unexpected change to the Mac dependency lock.' }
    }
    & $blood build --emit ir --target $target --frozen --offline -o apple.ir
    if ($LASTEXITCODE -ne 0) { throw "Blood could not emit $target code." }
    $shards = @(Get-ChildItem -LiteralPath 'apple.ir' -File -Filter '*.ll')
    if (!$shards.Count) { throw 'No generated IR modules.' }
    # A header-only compile probe on the exact packages selected by Blood.
    # No Apple SDK, object code or extra application source is involved.
    $probe = @'
#include "mac/ui_abi.h"
#include "desktop_abi.h"
#include "darwin/keychain_darwin.h"
_Static_assert(sizeof(void*) == 8 && sizeof(long) == 8 && sizeof(_Float16) == 2, "Darwin LP64");
typedef int32_t SelectOne(const uint8_t *, uint64_t, const uint8_t *, uint64_t, const uint8_t *, uint64_t,
                          const uint8_t *, uint64_t, uint32_t, uint64_t *, uint64_t *);
typedef int32_t ReadKey(const uint8_t *, uint64_t, const uint8_t *, uint64_t, uint8_t *, uint64_t, uint64_t *);
_Static_assert(__builtin_types_compatible_p(typeof(blood_ui_desktop_open_files), SelectOne), "Picker ABI");
_Static_assert(__builtin_types_compatible_p(typeof(blood_ui_desktop_cred_get), ReadKey), "Keychain ABI");
'@
    $headerFlags = @("--target=$platform", '-std=c23', '-fobjc-arc', '-ffreestanding', '-Werror',
                     '-x', 'objective-c', '-Iapple.ir/native/p0000', '-Iapple.ir/native/p0001',
                     '-Xclang', '-ast-dump', '-fsyntax-only', '-')
    $checks = @($probe | & $clang @headerFlags | Select-String -Pattern '\bStaticAssertDecl\b').Count
    if ($LASTEXITCODE -ne 0 -or $checks -lt 149) { throw "Apple UI ABI probe failed for $platform ($checks checks)." }
    Write-Host "PASS $checks $target static checks in UI, picker and Keychain headers."
    $size = 0L
    foreach ($file in $shards) {
        if (-not (Get-Content -LiteralPath $file.FullName -TotalCount 6 | Select-String -Quiet -SimpleMatch ('target triple = "' + $irTarget + '"'))) {
            throw "Incorrect target in $($file.Name)"
        }
        $dest = Join-Path $objects ($file.BaseName + '.o')
        & $clang "--target=$platform" -Wno-override-module -c -O0 -x ir $file.FullName -o $dest
        if ($LASTEXITCODE -ne 0) { throw "Clang failed on $($file.Name)" }
        $image = [IO.File]::ReadAllBytes($dest)
        if ($image.Length -lt 32 -or [BitConverter]::ToUInt32($image,0) -ne 4277009103 -or
            [BitConverter]::ToUInt32($image,4) -ne $cpu -or [BitConverter]::ToUInt32($image,8) -ne $subtype -or
            [BitConverter]::ToUInt32($image,12) -ne 1) {
            throw "Invalid $target MH_OBJECT file $dest"
        }
        $size += $image.Length
    }
    $report = [ordered]@{
        platform = $platform
        target = if ($Journey) { 'journey-test' } else { 'application' }
        compiler = $version
        files = @(Get-ChildItem -File -Filter '*.blood' | Where-Object Name -ne 'package.blood').Count
        modules = $shards.Count
        staticUiChecks = $checks
        objectBytes = $size
        format = 'Mach-O MH_OBJECT'
        linked = $false
        executed = $false
    }
    $stem = if ($Journey) { 'cross-journey' } else { 'cross' }
    $name = if ($Intel) { "$stem-intel.json" } else { "$stem.json" }
    $report | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath (Join-Path $base $name)
    Write-Host "PASS $($shards.Count) $target Mach-O objects. macOS linking and execution require a Mac."
} finally {
    Pop-Location
    foreach ($key in $before.Keys) { [Environment]::SetEnvironmentVariable($key,$before[$key],'Process') }
    if ($Keep) { Write-Host "Kept $work" }
    else {
        $actual = (Resolve-Path -LiteralPath $work).Path
        if ((Split-Path -Parent $actual) -eq $base -and (Split-Path -Leaf $actual) -match '^cross-[a-f0-9]{32}$' -and
            -not ((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $actual -Recurse -Force
        }
    }
}
