# Rebuild the committed revision from a clean Git export, using local tools
# and package caches. Compare the portable programs, ZIP and all site assets.
[CmdletBinding()]
param([string]$BloodPath, [string]$ClangPath, [switch]$Keep)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'PowerShell 7 and Windows x64 are required.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$target = Join-Path $root 'target'
$lab = Join-Path $target 'blood-lab'
if (!$BloodPath) { $BloodPath = Join-Path $lab 'sdk\bin\blood.exe' }
if (!$ClangPath) { $ClangPath = Join-Path $lab 'llvm\bin\clang.exe' }
$compiler = (Resolve-Path -LiteralPath $BloodPath).Path
$clang = (Resolve-Path -LiteralPath $ClangPath).Path
$revision = git -C $root rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[0-9a-f]{40,64}$') { throw 'A local Git checkout is required.' }
$release = 'blood\Release'
$products = @('CarteLink.exe','CarteLink-CLI.exe','CarteLink-Windows-x64.zip','SHA256SUMS.txt')
foreach ($name in $products) {
    if (!(Test-Path -LiteralPath (Join-Path $target $release $name) -PathType Leaf)) {
        throw 'First run blood/build.ps1 -Release -Test -Package on this revision.'
    }
}
foreach ($dir in ($target, (Join-Path $target 'site'))) {
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected output path' }
}
function Get-CarteSiteManifest([string]$Path) {
    $items = @(Get-ChildItem -LiteralPath $Path -Recurse -Force)
    if (@($items | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) {
        throw 'Do not follow links in the portable site.'
    }
    foreach ($item in $items) {
        if (!$item.PSIsContainer) { [IO.Path]::GetRelativePath($Path, $item.FullName) }
    }
}

$folder = 'rebuild-' + [Guid]::NewGuid().ToString('N')
$work = Join-Path $target $folder
$archive = Join-Path $work 'source.zip'
$copy = Join-Path $work 'src'
$log = Join-Path $work 'build.log'
$null = New-Item -ItemType Directory -Path $work
$passed = $false
try {
    # Even SVG artwork, dependency locks and notices must survive a fresh
    # checkout with Windows defaults and an export with LF defaults alike.
    $windowsArchive = Join-Path $work 'source-windows.zip'
    git -C $root -c core.autocrlf=true -c core.eol=crlf archive --format=zip "--output=$windowsArchive" $revision
    if ($LASTEXITCODE -ne 0) { throw 'Git archive with Windows line endings failed.' }
    git -C $root -c core.autocrlf=false -c core.eol=lf archive --format=zip "--output=$archive" $revision
    if ($LASTEXITCODE -ne 0) { throw 'Git archive with LF line endings failed.' }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne (Get-FileHash -LiteralPath $windowsArchive).Hash) {
        throw 'Line ending settings changed the exported source. Check .gitattributes for new file formats.'
    }
    Write-Host 'PASS identical source ZIPs with Windows and LF Git settings.'
    Expand-Archive -LiteralPath $archive -DestinationPath $copy
    Push-Location -LiteralPath $copy
    try {
        $build = @('-BloodPath',$compiler,'-ClangPath',$clang,'-Offline','-Release','-Lint','-Test','-Package')
        & pwsh.exe -NoProfile -NoLogo -File blood/build.ps1 @build *> $log
        if ($LASTEXITCODE -ne 0) { throw "Rebuild failed. See $log" }
        & pwsh.exe -NoProfile -NoLogo -File blood/test/portable.ps1
        if ($LASTEXITCODE -ne 0) { throw 'Verification of the rebuilt portable package failed.' }
    } finally { Pop-Location }

    $output = Join-Path $copy 'target'
    $siteA = @(Get-CarteSiteManifest (Join-Path $target 'site'))
    $siteB = @(Get-CarteSiteManifest (Join-Path $output 'site'))
    if (!$siteA.Count -or @(Compare-Object $siteA $siteB -CaseSensitive).Count) { throw 'Website files differ.' }
    $compare = @($products | ForEach-Object { Join-Path $release $_ })
    $compare += @($siteA | ForEach-Object { Join-Path 'site' $_ })
    foreach ($file in $compare) {
        $a = (Get-FileHash -LiteralPath (Join-Path $target $file) -Algorithm SHA256).Hash
        $b = (Get-FileHash -LiteralPath (Join-Path $output $file) -Algorithm SHA256).Hash
        if ($a -cne $b) { throw "SHA-256 mismatch for $file at $revision" }
    }
    Write-Host "PASS $revision matches the programs, ZIP, checksums and $($siteA.Count) local site files."
    $passed = $true
} finally {
    if (!$passed -or $Keep) { Write-Host "Kept isolated build in $work" }
    else {
        $full = (Resolve-Path -LiteralPath $work).Path
        $safe = (Resolve-Path -LiteralPath $target).Path
        if ((Split-Path -Parent $full) -ne $safe -or (Split-Path -Leaf $full) -notmatch '^rebuild-[0-9a-f]{32}$' -or
            (Get-Item -LiteralPath $full).Attributes -band [IO.FileAttributes]::ReparsePoint -or
            @(Get-ChildItem -LiteralPath $full -Recurse -Force -Attributes ReparsePoint).Count) {
            throw 'Unexpected directory, cleanup skipped.'
        }
        Remove-Item -LiteralPath $full -Recurse -Force
    }
}
