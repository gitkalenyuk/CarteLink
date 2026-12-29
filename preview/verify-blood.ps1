# Run in a child pwsh process. Uses only local tools and writes build outputs to target/.
# No installation, user settings or real CarteLink account files are needed.
[CmdletBinding()]
param([switch]$Detect, [switch]$NativeUI)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$lab = Join-Path $root 'target\blood-lab'
$compiler = Join-Path $lab 'sdk\bin\blood.exe'
$llvm = Join-Path $lab 'llvm\bin'
$probe = Join-Path $lab 'cartelink_probe.exe'
$null = New-Item -ItemType Directory -Force $lab
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    $compiler = (Get-Command blood.exe -CommandType Application -ErrorAction Stop).Source
}
function Invoke-BloodVerificationStep {
    & $compiler @args
    if ($LASTEXITCODE -ne 0) { throw "Blood failed ($LASTEXITCODE) $args" }
}
Push-Location (Join-Path $PSScriptRoot 'blood-check')
$prior = @{}
foreach ($key in @('BLOOD_CC','BLOOD_HOME','BLOOD_CPU','BLOOD_CACHE','BLOOD_CACHE_DIR','BLOOD_PKG_CACHE','PATH')) {
    $prior[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
}
try {
    if (Test-Path -LiteralPath (Join-Path $llvm 'clang.exe')) {
        $env:BLOOD_CC = Join-Path $llvm 'clang.exe'
        $env:PATH = $llvm + ';' + $env:PATH
    }
    $env:BLOOD_HOME = Join-Path $lab 'home'
    $env:BLOOD_CACHE = Join-Path ([System.IO.Path]::GetTempPath()) 'cartelink-blood-0.0.26'
    $env:BLOOD_CACHE_DIR = $env:BLOOD_CACHE
    $env:BLOOD_CPU = 'generic'
    $version = & $compiler --version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^blood 0\.0\.26\b') {
        throw 'This experiment targets Blood 0.0.26. Recheck changes before using a different pre-alpha.'
    }
    Write-Output $version
    Invoke-BloodVerificationStep check
    Invoke-BloodVerificationStep lint
    Invoke-BloodVerificationStep test --engine vm
    Invoke-BloodVerificationStep test --engine native
    Invoke-BloodVerificationStep build --release --offline -o $probe
    $result = & $probe
    if ($LASTEXITCODE -ne 0 -or $result -notmatch 'перевірку пройдено') { throw 'Windows binary failed' }
    Write-Output $result
    & node (Join-Path $PSScriptRoot 'qa\compare.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Rust/Blood comparison failed' }
    & node (Join-Path $PSScriptRoot 'qa\stream.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Local SSE test failed' }
    if ($NativeUI) {
        Set-Location -LiteralPath (Join-Path $PSScriptRoot 'native-check')
        $env:BLOOD_PKG_CACHE = Join-Path $env:BLOOD_CACHE 'packages'
        $uiOut = Join-Path $lab 'frames'
        $null = New-Item -ItemType Directory -Force $uiOut
        $demo = Join-Path $PSScriptRoot 'CarteLink-Demo.exe'
        # First use can download the official packages pinned in package.lock.
        Invoke-BloodVerificationStep pkg fetch
        Invoke-BloodVerificationStep check --frozen --offline
        Invoke-BloodVerificationStep lint --frozen
        Invoke-BloodVerificationStep test --frozen --offline --engine native
        Invoke-BloodVerificationStep build --release --frozen --offline -o $demo
        # Mark the compiled GUI sample as a Windows app so it opens without a console.
        $locator = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
        if (Test-Path -LiteralPath $locator) {
            $editBin = & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\editbin.exe' | Select-Object -First 1
            if ($editBin) {
                $env:PATH = (Split-Path $editBin) + ';' + $env:PATH
                & $editBin /NOLOGO /SUBSYSTEM:WINDOWS $demo
                if ($LASTEXITCODE -ne 0) { throw 'Cannot set Windows GUI subsystem' }
            }
        }
        $render = Start-Process -FilePath $demo -WorkingDirectory $uiOut -ArgumentList '--check' -WindowStyle Hidden -PassThru
        if (-not $render.WaitForExit(30000)) { $render.Kill(); throw 'Offscreen check timed out' }
        if ($render.ExitCode -ne 0) { throw "Offscreen check failed ($($render.ExitCode))" }
        foreach ($name in @('sample-light.png','sample-dark.png')) {
            $png = [IO.File]::ReadAllBytes((Join-Path $uiOut $name))
            if ($png.Length -lt 10000 -or [BitConverter]::ToString($png,0,8) -ne '89-50-4E-47-0D-0A-1A-0A') { throw "Invalid frame $name" }
            Write-Output "$name $($png.Length) bytes"
        }
    }
} finally {
    Pop-Location
    foreach ($key in $prior.Keys) { [Environment]::SetEnvironmentVariable($key, $prior[$key], 'Process') }
}
if ($Detect) {
    & (Join-Path $PSScriptRoot 'detect.ps1')
    & node (Join-Path $PSScriptRoot 'qa\pack.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not pack the offline prototype' }
}
