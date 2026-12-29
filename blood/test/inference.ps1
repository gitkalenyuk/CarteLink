# Optional real, local inference. Downloads pinned public test files only when
# explicitly invoked. Nothing from this folder ships in the application ZIP.
[CmdletBinding()]
param([switch]$Offline, [switch]$FetchOnly, [switch]$QueueProof)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'PowerShell 7 and Windows x64 are required.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$lab = Join-Path $root 'target\inference'
$null = New-Item -ItemType Directory -Force -Path $lab
if ((Get-Item -LiteralPath $lab).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected inference directory' }

function Get-CarteTestFile([string]$Url,[string]$Name,[string]$Digest) {
    $file = Join-Path $lab $Name
    if ((Test-Path -LiteralPath $file) -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $Digest) { return $file }
    if ($Offline) { throw "Missing or unexpected fixture $Name" }
    $part = "$file.download"
    Write-Host "Downloading $Name"
    & curl.exe --fail --location --silent --show-error --retry 3 --proto '=https' --proto-redir '=https' --output $part $Url
    if ($LASTEXITCODE -ne 0) { throw "Could not download $Name" }
    if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $Digest) { throw "Unexpected SHA-256 for $Name" }
    Copy-Item -LiteralPath $part -Destination $file -Force
    Remove-Item -LiteralPath $part
    return $file
}

$archive = Get-CarteTestFile 'https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-win-cpu-x64.zip' 'llama-b13368-bin-win-cpu-x64.zip' '6ddc1b22f4d41c191097cb1474e6ccc64d76f006c2b178cb04c61e64cddc103f'
$model = Get-CarteTestFile 'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf' 'Qwen3-0.6B-Q8_0.gguf' '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031'
$tools = Join-Path $lab 'llama-b13368'
Expand-Archive -LiteralPath $archive -DestinationPath $tools -Force
$server = Get-ChildItem -LiteralPath $tools -File -Recurse -Filter 'llama-server.exe' | Select-Object -First 1
if (-not $server) { throw 'llama-server.exe was not found' }
if (-not $FetchOnly) {
    $options = if ($QueueProof) { @('--queues') } else { @() }
    & node.exe (Join-Path $PSScriptRoot 'inference.mjs') $server.FullName $model @options
    if ($LASTEXITCODE -ne 0) { throw 'Local inference failed' }
}
