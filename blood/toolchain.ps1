# Local SDK install for the build. Does not change the user PATH or registry.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'Windows x64 and PowerShell 7 are required.'
}
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$lab = Join-Path $root 'target\blood-lab'
$download = Join-Path $lab 'downloads'
$null = New-Item -ItemType Directory -Force -Path $download

function Get-CarteArchive([string]$Url, [string]$File, [string]$Digest) {
    $archive = Join-Path $download $File
    if ((Test-Path -LiteralPath $archive) -and (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -eq $Digest) {
        return $archive
    }
    $partial = Join-Path $download "$File.part"
    Write-Host "Downloading $File"
    & curl.exe --fail --location --silent --show-error --retry 3 --proto '=https' --proto-redir '=https' --output $partial $Url
    if ($LASTEXITCODE -ne 0) { throw "Download failed for $File" }
    if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Digest) { throw "SHA-256 mismatch for $File" }
    Move-Item -LiteralPath $partial -Destination $archive -Force
    return $archive
}

$blood = Join-Path $lab 'sdk\bin\blood.exe'
if (-not (Test-Path -LiteralPath $blood -PathType Leaf)) {
    $zip = Get-CarteArchive 'https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-windows-x86_64.zip' 'blood-0.0.26-windows-x86_64.zip' '99ce754484151e748bb0a02d67c5e2889c25ba56f1b1a805a28bc4d96d3f3cbb'
    $stage = Join-Path $download ('sdk-' + [Guid]::NewGuid().ToString('N'))
    Expand-Archive -LiteralPath $zip -DestinationPath $stage
    $binary = Get-ChildItem -LiteralPath $stage -Recurse -File -Filter 'blood.exe' | Where-Object { $_.Directory.Name -eq 'bin' } | Select-Object -First 1
    if (-not $binary) { throw 'Unexpected Blood SDK layout' }
    $sdk = Join-Path $lab 'sdk'
    $null = New-Item -ItemType Directory -Force -Path $sdk
    Get-ChildItem -LiteralPath $binary.Directory.Parent.FullName -Force | Copy-Item -Destination $sdk -Recurse -Force
}
$llvm = Join-Path $lab 'llvm'
if (-not (Test-Path -LiteralPath (Join-Path $llvm 'bin\clang.exe')) -or -not (Test-Path -LiteralPath (Join-Path $llvm 'bin\llvm-rc.exe')) -or
    -not (Test-Path -LiteralPath (Join-Path $llvm 'bin\llvm-lipo.exe'))) {
    $llvmBase = 'clang+llvm-22.1.8-x86_64-pc-windows-msvc'
    $archive = Get-CarteArchive 'https://github.com/llvm/llvm-project/releases/download/llvmorg-22.1.8/clang%2Bllvm-22.1.8-x86_64-pc-windows-msvc.tar.xz' "$llvmBase.tar.xz" 'd96c2cc1736f4eb7fa43cb9bbdf56d93551a9ae0a9aadb9c99c3c3b2b712a234'
    $null = New-Item -ItemType Directory -Force -Path $llvm
    $members = @('lib/clang','include/llvm/Config','bin/clang.exe','bin/lld.exe','bin/lld-link.exe','bin/llvm-rc.exe','bin/llvm-lib.exe','bin/llvm-ar.exe','bin/llvm-lipo.exe','bin/*.dll') |
        ForEach-Object { "$llvmBase/$_" }
    & tar.exe -xf $archive --strip-components 1 -C $llvm @members
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract LLVM. Use the Windows tar.exe with xz support.' }
}
& $blood --version
if ($LASTEXITCODE -ne 0) { throw 'Could not run Blood.' }
& (Join-Path $llvm 'bin\clang.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'Could not run Clang.' }
Write-Host 'Local tools ready. The Windows SDK and Microsoft x64 C++ build tools must also be installed.'
