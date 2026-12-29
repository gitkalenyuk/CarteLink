# Optional development dependencies for the website tests, installed in target/.
[CmdletBinding()]
param([switch]$Offline)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$qa = Join-Path $root 'target\preview-test'
$null = New-Item -ItemType Directory -Force -Path $qa
if ((Get-Item -LiteralPath $qa).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected QA directory' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json'),(Join-Path $PSScriptRoot 'package-lock.json') -Destination $qa -Force
$extra = if ($Offline) { @('--offline') } else { @() }
$npm = if ($IsWindows) { 'npm.cmd' } else { 'npm' }
& $npm ci --prefix $qa --ignore-scripts --no-audit --no-fund @extra
if ($LASTEXITCODE -ne 0) { throw 'Browser test dependencies could not be installed' }
