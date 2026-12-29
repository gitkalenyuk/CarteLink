#Requires -Version 7.2
# Test only the archive reader against genuine LLVM output. A tiny IR fixture
# needs no Apple SDK. It is never executed, put into a ZIP or used by the app.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
. (Join-Path $root 'blood/packaging/apple-image.ps1')
$tools = Join-Path $root 'target/blood-lab/llvm/bin'
foreach ($name in 'clang.exe','lld.exe','llvm-lipo.exe') {
    if (!(Test-Path -LiteralPath (Join-Path $tools $name) -PathType Leaf)) { throw "Run blood/toolchain.ps1 first. Missing $name." }
}
$parent = (Resolve-Path -LiteralPath (Join-Path $root 'target')).Path
$work = Join-Path $parent ('mach-layout-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$artifacts = @()
try {
    foreach ($arch in 'arm64','x86_64') {
        $path = Join-Path $work "$arch.fixture"
        $artifacts += "$path.o",$path
        'define i32 @main() { ret i32 0 }' |
            & "$tools/clang.exe" -x ir -target "$arch-apple-macos15.0" -c -O0 -Wno-override-module - -o "$path.o"
        if ($LASTEXITCODE) { throw "Could not produce $arch layout fixture." }
        & "$tools/lld.exe" -flavor darwin -arch $arch -platform_version macos 15.0 15.0 -adhoc_codesign -e _main "$path.o" -o $path
        if ($LASTEXITCODE) { throw "Could not link $arch layout fixture." }
    }
    $arm = Join-Path $work 'arm64.fixture'
    $intel = Join-Path $work 'x86_64.fixture'
    $fat = Join-Path $work 'universal.fixture'
    $artifacts += $fat
    & "$tools/llvm-lipo.exe" -create $arm $intel -output $fat
    if ($LASTEXITCODE) { throw 'Could not combine layout fixtures.' }
    & "$tools/llvm-lipo.exe" $fat -verify_arch arm64 x86_64
    if ($LASTEXITCODE) { throw 'Layout fixture is missing an architecture.' }
    Test-CarteAppleProgram ([IO.File]::ReadAllBytes($arm)) 'arm64'
    Test-CarteAppleProgram ([IO.File]::ReadAllBytes($fat)) 'universal'
    Write-Host 'PASS the candidate reader accepted LLVM arm64 and universal test images.'
} finally {
    $dir = Get-Item -LiteralPath $work -Force
    if ($dir.Parent.FullName -ne $parent -or $dir.Name -cnotmatch '^mach-layout-[0-9a-f]{32}$' -or
        ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected layout test path.' }
    foreach ($file in $artifacts) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -Force }
    }
    if (!(Get-ChildItem -LiteralPath $work -Force)) { Remove-Item -LiteralPath $work }
}
