<#
.SYNOPSIS
  Registers Echo Master as a Windows Scheduled Task running at user logon.
#>
param(
  [string]$EchoRepo = (Resolve-Path "$PSScriptRoot\..\..").Path,
  [string]$EchoHome = "$env:USERPROFILE\.echo",
  [int]$Port = 3773
)

$ErrorActionPreference = "Stop"
$VpPath = Join-Path $env:LOCALAPPDATA "vite-plus\bin\vp.exe"
if (-not (Test-Path $VpPath)) {
  throw "Vite+ (vp.exe) not found at $VpPath. Install from https://vite.plus first."
}

$BuildDir = Join-Path $EchoRepo ".build\t3code"
if (-not (Test-Path $BuildDir)) {
  throw "Build directory not found at $BuildDir. Run 'node scripts/overlay.ts apply' first."
}

New-Item -ItemType Directory -Force -Path $EchoHome | Out-Null
$T3BaseDir = Join-Path $EchoHome "t3"

$Action = New-ScheduledTaskAction `
  -Execute $VpPath `
  -Argument "run --filter t3 start -- --host 127.0.0.1 --port $Port --base-dir `"$T3BaseDir`" --no-browser" `
  -WorkingDirectory $BuildDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName "EchoMasterServer" `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Echo Master Server (T3 Code + Echo Overlay)" `
  -Force | Out-Null

Write-Host "Registered scheduled task 'EchoMasterServer' on 127.0.0.1:$Port (ECHO_HOME=$EchoHome)."
