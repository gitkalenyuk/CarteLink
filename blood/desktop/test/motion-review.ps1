# Called by render.ps1 -Motion. Inspect only images from the fresh native run.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$Source,
    [Parameter(Mandatory)] [string]$OutputPath
)
$ErrorActionPreference = 'Stop'
foreach ($theme in 'light','dark') {
    foreach ($event in 'connecting','success','error') {
        $name = "$theme-$event"
        $frames = foreach ($index in (@(0..25) + 'reduced')) {
            $file = Join-Path $Source "$name-$index.png"
            [pscustomobject]@{ File = $file; Hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash }
        }
        if ($frames[0].Hash -ne $frames[25].Hash -or $frames[0].Hash -ne $frames[26].Hash) {
            throw "$name differs between rest, settled and reduced motion."
        }
        $unique = ($frames[0..24].Hash | Sort-Object -Unique).Count
        if ($unique -ne 25) { throw "$name has $unique distinct frames including rest, expected 25." }
        Write-Host "$name passed. 24 distinct active frames, unchanged rest and reduced motion."
    }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'motion.html') -Destination (Join-Path $OutputPath 'index.html') -Force
