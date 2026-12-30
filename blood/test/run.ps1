# Run in a child PowerShell 7 process on Windows x64. No interactive UI.
[CmdletBinding()]
param(
    [switch]$Offline,
    [switch]$Bootstrap,
    [switch]$SkipBuild,
    [switch]$Clients,
    [switch]$AllClients,
    [switch]$PinnedClients,
    [switch]$Sdk,
    [switch]$Screens,
    [switch]$Site,
    [switch]$LocalModel,
    [switch]$PublicModels
)
$ErrorActionPreference = 'Stop'
if ($Bootstrap -and $Offline) { throw 'Choose either offline or bootstrap mode.' }
if ($PublicModels -and $Offline) { throw 'Public model catalogs require internet access. Omit -Offline or run the public catalog check separately.' }
if (-not $IsWindows) { throw 'PowerShell 7 and Windows x64 are required.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$clientList = if ($AllClients) { 'codex,opencode,claude,gemini,qwen' } else { 'codex,opencode' }
$checkClients = $AllClients -or $Clients -or $LocalModel -or $PinnedClients
$extra = if ($Offline) { @('-Offline') } else { @() }
$timer = [Diagnostics.Stopwatch]::StartNew()
$envBefore = @{}
foreach ($key in 'PREVIEW_BROWSER','CARTELINK_TEST_CODEX','CARTELINK_TEST_OPENCODE','CARTELINK_TEST_CLAUDE','CARTELINK_CODEX_EXE') {
    $envBefore[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
}

function Invoke-CarteCheck([string]$Label,[string]$Exe,[string[]]$Arguments) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "Checking $Label"
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE" }
    Write-Host "OK $Label ($([math]::Round($clock.Elapsed.TotalSeconds,1)) s)"
}
function Invoke-CarteNode([string]$Label,[string[]]$Arguments) {
    Invoke-CarteCheck $Label 'node.exe' $Arguments
}
function Invoke-CarteScript([string]$Label,[string[]]$Arguments) {
    Invoke-CarteCheck $Label 'pwsh.exe' (@('-NoLogo','-NoProfile','-File') + $Arguments)
}

Push-Location -LiteralPath $root
try {
    if ($PinnedClients -or $AllClients) {
        $group = if ($PinnedClients) { 'All' } else { 'Additional' }
        $tools = & (Join-Path $PSScriptRoot 'client-tools.ps1') -Offline:$Offline -Group $group
    }
    if ($PinnedClients) {
        $env:CARTELINK_TEST_CODEX = $tools.Codex
        $env:CARTELINK_CODEX_EXE = $tools.Codex
        $env:CARTELINK_TEST_OPENCODE = $tools.OpenCode
        $env:CARTELINK_TEST_CLAUDE = $tools.Claude
    }
    if (!$SkipBuild) {
        $build = @('blood/build.ps1','-Release','-Test','-TestIdentity','-Lint','-Package') + $extra
        if ($Bootstrap) { $build += '-Bootstrap' }
        if ($checkClients) { $build += '-TestCodex' }
        Invoke-CarteScript 'Blood and Windows x64' $build
    }
    Invoke-CarteScript 'Windows 10 22H2 API and imports' @('blood/test/windows-compat.ps1')
    Invoke-CarteScript 'portable ZIP' @('blood/test/portable.ps1','-CheckGuides')
    Invoke-CarteScript 'package integrity checks with a synthetic Mac layout' @('blood/test/candidate.ps1')
    if ($PublicModels) { Invoke-CarteNode 'public API catalogs' @('blood/test/public-models.mjs') }
    Invoke-CarteNode 'disposable Mac Keychain policy with synthetic paths' @('blood/test/keychain-boundary.mjs')
    Invoke-CarteNode 'universal archive transfer with synthetic bytes' @('blood/test/universal.mjs')
    Invoke-CarteNode 'profile, grants and rollback' @('blood/test/profile.mjs')
    Invoke-CarteNode 'isolated Codex sign-in' @('blood/test/signin.mjs')
    Invoke-CarteNode 'approved CLI file locations and reset' @('blood/test/subscription-tools.mjs')
    Invoke-CarteNode 'official subscription clients with disposable profiles' @('blood/test/subscriptions.mjs')
    Invoke-CarteNode 'Vertex AI service account' @('blood/test/vertex.mjs')
    Invoke-CarteNode 'GitLab Duo isolated accounts and token replacement' @('blood/test/gitlab.mjs')
    Invoke-CarteNode 'cloud account endpoint shortcuts' @('blood/test/hosted.mjs')
    Invoke-CarteNode 'local diagnostic report and data minimization' @('blood/test/doctor.mjs')
    Invoke-CarteNode 'API instructions and inactive v3 drafts' @('blood/test/prompt-rules.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'disabled API models and v3 list import' @('blood/test/blocked-models.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'quick switching and one completed answer' @('blood/test/quick-switch.mjs','--cli',(Join-Path $root 'target/blood/Release/CarteLink-CLI.exe'))
    Invoke-CarteNode 'shared API-key budgets across accounts and scopes' @('blood/test/api-budget.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'custom model selectors, scoped keys and supported aliases' @('blood/test/aliases.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'account-specific model roles and v3 aliases' @('blood/test/tiers.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'limits for specific accounts and queue keys' @('blood/test/key-limits.mjs')
    Invoke-CarteNode 'automatic priority groups with separate positions' @('blood/test/priority.mjs')
    $queues = @('blood/clients/test/queues.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    if ($AllClients -or $PinnedClients) {
        Invoke-CarteNode 'role aliases from Codex, Claude Code and OpenCode on loopback' @('blood/test/tier-clients.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    }
    if ($PinnedClients) { $queues += @('--clients','codex,opencode') }
    Invoke-CarteNode 'separate account queues for each client and shared quotas' $queues
    Invoke-CarteNode 'weighted shared and independent queues' @('blood/clients/test/queues/weights.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'review client edits, preserve them on undo' @('blood/clients/test/queues/edits.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'opted-in payment fallback in a single queue' @('blood/clients/test/queues/payments.mjs','--cli','target/blood/Release/CarteLink-CLI.exe')
    Invoke-CarteNode 'credential mistakes in visible fields' @('blood/test/private-fields.mjs')
    Invoke-CarteNode 'import from v3' @('blood/clients/test/import-v3.mjs')
    $copilotArgs = @('blood/clients/test/copilot.mjs')
    $kimiArgs = @('blood/clients/test/kimi.mjs')
    if ($PinnedClients -or $AllClients) {
        $copilotArgs += @('--copilot',$tools.Copilot)
        $kimiArgs += @('--kimi',$tools.Kimi)
    }
    Invoke-CarteNode 'GitHub Copilot CLI model and account selection' $copilotArgs
    Invoke-CarteNode 'Kimi Code CLI configuration and undo' $kimiArgs
    Invoke-CarteNode 'gateway' @('blood/engine/test/wire-matrix.mjs')
    Invoke-CarteNode 'large JSON and SSE, cancellation and redirects' @('blood/macos/engine/verify.mjs','--cli',(Join-Path $root 'target/blood/Release/CarteLink-CLI.exe'))
    if ($Sdk) {
        $sdkArgs = @('blood/engine/test/sdk/run.mjs', '--cli', (Join-Path $root 'target/blood/Release/CarteLink-CLI.exe'))
        # A standalone Node runtime and the system npm installation may have different roots.
        $nodeDir = Split-Path -Parent (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $npmCli = Join-Path $nodeDir 'node_modules/npm/bin/npm-cli.js'
        if (!(Test-Path -LiteralPath $npmCli -PathType Leaf)) {
            $npmDir = Split-Path -Parent (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
            $npmCli = Join-Path $npmDir 'node_modules/npm/bin/npm-cli.js'
        }
        if (!(Test-Path -LiteralPath $npmCli -PathType Leaf)) { throw 'Install npm or pass --npm-cli to blood/engine/test/sdk/run.mjs.' }
        $sdkArgs += @('--npm-cli',$npmCli)
        if ($Offline) { $sdkArgs += '--offline' }
        Invoke-CarteNode 'official OpenAI, Anthropic and Google SDKs' $sdkArgs
    }
    Invoke-CarteNode 'provider failures and interrupted streams' @('blood/engine/test/errors.mjs')
    Invoke-CarteNode 'stateful and cross-format requests' @('blood/engine/test/context.mjs')
    Invoke-CarteNode 'provider usage across JSON and SSE' @('blood/engine/test/usage.mjs')
    Invoke-CarteNode 'gateway on one worker' @('blood/engine/test/wire-matrix.mjs','--threads','1')
    if ($checkClients) {
        Invoke-CarteNode 'Codex and OpenCode configuration conflicts' @('blood/clients/test/config-safety.mjs')
        Invoke-CarteNode 'Windows program detection, folder identity and OpenCode settings' @('blood/clients/test/windows-clients.mjs')
        Invoke-CarteNode 'installed clients and fallback' @('blood/clients/test/round-trip.mjs','--clients',$clientList,'--from-v3','--rotation','--backup')
        Invoke-CarteNode 'pinned clients, disabled and revoked access' @('blood/clients/test/scoped-clients.mjs','--clients',$clientList)
        Invoke-CarteNode 'installed clients across wire formats' @('blood/engine/test/cli-matrix.mjs','--clients',$clientList)
        Invoke-CarteNode 'Command Code headers and formats' @('blood/engine/test/cli-matrix.mjs','--clients','codex,opencode','--command-code')
        Invoke-CarteNode 'tool calls across providers' @('blood/engine/test/tool-loop.mjs','--clients','codex,opencode')
        Invoke-CarteNode 'resume long tool conversations through account rotation' @('blood/engine/test/tool-loop.mjs','--dialog','--clients','codex,opencode')
    }
    if ($Screens) {
        Invoke-CarteScript 'native screens' (@('blood/desktop/test/render.ps1') + $extra)
        Invoke-CarteScript 'API instruction editor and review' (@('blood/desktop/test/render.ps1','-Instructions') + $extra)
        Invoke-CarteScript 'disabled API model list and review' (@('blood/desktop/test/render.ps1','-Blocked') + $extra)
        Invoke-CarteScript 'saved choices and quick switching' (@('blood/desktop/test/render.ps1','-Quick') + $extra)
        Invoke-CarteScript 'connected API project review and launch' (@('blood/desktop/test/render.ps1','-Projects') + $extra)
        Invoke-CarteScript 'small API switcher with a temporary Windows profile' (@('blood/desktop/test/render.ps1','-Panel') + $extra)
        Invoke-CarteScript 'daily subscription profiles' (@('blood/desktop/test/render.ps1','-Profiles') + $extra)
        Invoke-CarteScript 'compact native screens' (@('blood/desktop/test/render.ps1','-Compact') + $extra)
        Invoke-CarteScript 'headless wizard, backend, model and undo' (@('blood/desktop/test/render.ps1','-Journey') + $extra)
        Invoke-CarteScript 'native connection, success and error motion' (@('blood/desktop/test/render.ps1','-Motion') + $extra)
        $screenFiles = Get-ChildItem -LiteralPath 'docs/assets/screens' -Filter '*.png' -File
        foreach ($tone in @('light','dark')) {
            foreach ($screen in @('first','subscriptions','profiles','login','preview','project','home','accounts','policy','quick','pool','activity','usage','stats','migration','doctor')) {
                if ($screenFiles.Name -notcontains "$tone-$screen.png") { throw "Missing $tone-$screen.png" }
            }
            $panel = Get-FileHash -LiteralPath "target/desktop-dev/screens-panel/$tone-panel-armed.png"
            if ($panel.Hash -ne (Get-FileHash -LiteralPath "docs/assets/site/$tone-panel.png").Hash) {
                Write-Warning "Review the $tone Windows panel screenshot"
            }
        }
        foreach ($file in $screenFiles) {
            $folder = if ($file.Name -like '*-quick.png') { 'screens-quick' } else { 'screens' }
            $fresh = Join-Path "target/desktop-dev/$folder" $file.Name
            if ($file.Name -like '*-project.png') {
                $fresh = Join-Path 'target/desktop-dev/screens-projects' ($file.Name -replace '-project.png$','-project-client.png')
            }
            if ((Get-FileHash -LiteralPath $fresh).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
                Write-Warning "Review screen changes or system font differences in $fresh"
            }
        }
    }
    if ($Site) {
        Invoke-CarteScript 'local web test tools' (@('blood/test/browser/install.ps1') + $extra)
        $browsers = @($envBefore.PREVIEW_BROWSER, (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
            (Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft\Edge\Application\msedge.exe'))
        $found = @($browsers | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Sort-Object -Unique)
        if ($found.Count -eq 0) { throw 'Set PREVIEW_BROWSER to a compatible Chromium executable' }
        foreach ($browser in $found) {
            $env:PREVIEW_BROWSER = $browser
            Invoke-CarteNode "website and ZIP in $(Split-Path -Leaf $browser)" @('blood/test/site.cjs','--package')
        }
    }
    if ($LocalModel) {
        Invoke-CarteScript 'Qwen3 CPU, Codex CLI and OpenCode' (@('blood/test/inference.ps1') + $extra)
    }
    Write-Host "PASS selected CarteLink checks ($([math]::Round($timer.Elapsed.TotalSeconds,1)) s)"
} finally {
    foreach ($key in $envBefore.Keys) { [Environment]::SetEnvironmentVariable($key,$envBefore[$key],'Process') }
    Pop-Location
}
