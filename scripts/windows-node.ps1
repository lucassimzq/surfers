<#
.SYNOPSIS
  Pair and run surfers-node on a Windows PC so Surfers on your Mac can use it as a remote test sandbox.

.EXAMPLE
  # First time: get a 6-digit code in Surfers (Mac) -> Settings -> Computers -> Pair a server
  powershell -ExecutionPolicy Bypass -File .\scripts\windows-node.ps1 -Pair 849-201 -Name "Windows Test PC"

.EXAMPLE
  # Reconnect later using saved credentials in %USERPROFILE%\.surfers-node\node.json
  powershell -ExecutionPolicy Bypass -File .\scripts\windows-node.ps1

.EXAMPLE
  # Start automatically whenever this Windows user logs in (interactive desktop session, no admin needed)
  powershell -ExecutionPolicy Bypass -File .\scripts\windows-node.ps1 -InstallStartup
#>
[CmdletBinding()]
param(
  [string]$Pair = '',
  [string]$Name = $env:COMPUTERNAME,
  [string]$Relay = 'https://relay.heysurfers.com',
  [string]$Data = (Join-Path $env:USERPROFILE '.surfers-node'),
  [string]$CdpPorts = '9222,9333',
  [switch]$NoShell,
  [switch]$Rebuild,
  [switch]$InstallStartup,
  [switch]$UninstallStartup
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$appDir = Join-Path $repoRoot 'app'
$entry = Join-Path $appDir 'dist\node\main.js'
$taskName = 'SurfersNode'

function Require-Node22 {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Error "Node.js 22+ is required. Install it with: winget install OpenJS.NodeJS.LTS"
  }
  $ver = (& node -v).Trim()
  if ($ver -match '^v(\d+)\.') {
    $major = [int]$Matches[1]
    if ($major -lt 22) {
      Write-Error "Node.js 22+ is required (found $ver). Update with: winget install OpenJS.NodeJS.LTS"
    }
  }
  return $nodeCmd.Source
}

function Ensure-Built {
  if (-not (Test-Path (Join-Path $appDir 'package.json'))) {
    Write-Error "Could not find app\package.json under $repoRoot."
  }
  $needsDeps = -not (Test-Path (Join-Path $appDir 'node_modules\ws'))
  if ($needsDeps) {
    Write-Host "Installing Node packages in app/..."
    Push-Location $appDir
    try {
      & npm ci --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
    } finally {
      Pop-Location
    }
  }
  if ($Rebuild -or -not (Test-Path $entry)) {
    Write-Host "Building surfers-node..."
    Push-Location $appDir
    try {
      & npx tsc -p tsconfig.server.json
      if ($LASTEXITCODE -ne 0) { throw "TypeScript build failed ($LASTEXITCODE)" }
    } finally {
      Pop-Location
    }
  }
}

if ($UninstallStartup) {
  & schtasks /Delete /TN $taskName /F 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) {
    Write-Host "Removed startup task '$taskName'."
  } else {
    Write-Host "Startup task '$taskName' was not installed."
  }
  exit 0
}

$nodeExe = Require-Node22
Ensure-Built

if ($InstallStartup) {
  $nodeJson = Join-Path $Data 'node.json'
  if (-not (Test-Path $nodeJson)) {
    Write-Error "Pair this PC first before installing startup (missing $nodeJson). Run with -Pair <code> first."
  }
  $argsList = "`"$entry`" --data `"$Data`" --relay `"$Relay`" --cdp-ports `"$CdpPorts`""
  if ($NoShell) { $argsList += " --no-shell" }
  $action = New-ScheduledTaskAction -Execute $nodeExe -Argument $argsList -WorkingDirectory $appDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description 'Surfers remote Windows sandbox node (interactive desktop session)' `
    -Force | Out-Null
  Write-Host "Installed startup task '$taskName' for user $env:USERNAME."
  Write-Host "It runs inside your interactive desktop session at logon (not as a service)."
  Write-Host "Start it now with: Start-ScheduledTask -TaskName '$taskName'"
  exit 0
}

$cliArgs = @($entry, '--data', $Data, '--relay', $Relay, '--cdp-ports', $CdpPorts)
if ($Pair) { $cliArgs += @('--pair', $Pair) }
if ($Name) { $cliArgs += @('--name', $Name) }
if ($NoShell) { $cliArgs += '--no-shell' }

Write-Host "Starting surfers-node ($Name) -> $Relay (data: $Data, CDP ports: $CdpPorts)"
Write-Host "Keep this Windows desktop unlocked while agents are driving it. Press Ctrl+C to stop."
& $nodeExe @cliArgs
exit $LASTEXITCODE
