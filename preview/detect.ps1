# Rebuild the local snapshot of visible applications. No program is launched.
# Only allow-listed executable paths and extension manifests are checked for existence.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$probe = Join-Path $root 'target\blood-lab\cartelink_probe.exe'
if (-not (Test-Path -LiteralPath $probe -PathType Leaf)) { throw 'Build the probe with verify-blood.ps1 first.' }

$commands = [ordered]@{
  'codex-cli' = 'codex'; 'claude-code' = 'claude'; opencode = 'opencode'
  'gemini-cli' = 'gemini'; 'qwen-code' = 'qwen'; aider = 'aider'
  crush = 'crush'; goose = 'goose'; cursor = 'cursor'; windsurf = 'windsurf'
  zed = 'zed'; 'open-webui' = 'open-webui'
}
$installPaths = [ordered]@{
  cursor = 'Cursor\Cursor.exe'
  windsurf = 'Windsurf\Windsurf.exe'
  zed = 'Zed\Zed.exe'
  'cherry-studio' = 'Cherry Studio\Cherry Studio.exe'
  chatbox = 'Chatbox\Chatbox.exe'
  opencode = 'OpenCode\OpenCode.exe'
}
$extensions = [ordered]@{
  cline = 'saoudrizwan.claude-dev'; 'roo-code' = 'rooveterinaryinc.roo-cline'
  'kilo-code' = 'kilocode.kilo-code'; 'continue' = 'continue.continue'
  'copilot-vscode' = 'github.copilot'
}
$rows = [System.Collections.Generic.List[string]]::new()
function Add-ClientFileCandidate([string]$Id,[string]$FileName) {
    if ($FileName -and $FileName -notmatch '[\r\n\t]') { $rows.Add($Id + [char]9 + $FileName) }
}
foreach ($id in $commands.Keys) {
    $cmd = Get-Command -Name $commands[$id] -CommandType Application,ExternalScript -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -match '\.(exe|cmd|ps1|bat)$' } | Select-Object -First 1
    if ($cmd) { Add-ClientFileCandidate $id $cmd.Source }
}
foreach ($id in $installPaths.Keys) {
    foreach ($where in @("$env:LOCALAPPDATA\Programs", $env:ProgramFiles)) {
        Add-ClientFileCandidate $id (Join-Path $where $installPaths[$id])
    }
}
foreach ($id in $extensions.Keys) {
    $prefix = $extensions[$id]
    $base = Join-Path $env:USERPROFILE '.vscode\extensions'
    $candidate = Get-ChildItem -LiteralPath $base -Directory -Filter "$prefix-*" -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match ('^' + [regex]::Escape($prefix) + '-[0-9]') } |
        Select-Object -First 1
    if ($candidate) { Add-ClientFileCandidate $id (Join-Path $candidate.FullName 'package.json') }
}
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ids = @($rows | & $probe --detect)
if ($LASTEXITCODE -ne 0) { throw 'Local detection failed. Kept the previous snapshot.' }
$allow = @($commands.Keys) + @($installPaths.Keys) + @($extensions.Keys)
$found = @($ids | Where-Object { $allow -contains $_ } | Select-Object -Unique)
$payload = 'window.foundClients = ' + (ConvertTo-Json -InputObject $found -Compress) + ';'
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'detected.js'), $payload + [char]10, $OutputEncoding)
Write-Output ("Detected (" + $found.Count + ") " + ($found -join ', '))
