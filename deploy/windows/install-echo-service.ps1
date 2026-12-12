<#
.SYNOPSIS
  Registers Echo Master as a Windows Scheduled Task running at user logon.
#>
param(
  [string]$EchoRepo = (Resolve-Path "$PSScriptRoot\..\..").Path,
  [string]$EchoHome = "$env:USERPROFILE\.echo",
  [ValidateRange(1, 65535)]
  [int]$Port = 3773
)

$ErrorActionPreference = "Stop"
$NodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$EchoRepo = (Resolve-Path -LiteralPath $EchoRepo).Path
$Server = Join-Path $EchoRepo ".build\t3code\apps\server\dist\bin.mjs"
$EnvironmentSetup = Join-Path $EchoRepo "deploy\windows\echo-service-env.cjs"

if (-not (Test-Path -LiteralPath $Server -PathType Leaf)) {
  throw "Built server not found at $Server. Run 'npm run overlay:apply' and 'node scripts/run-in-build.ts --filter t3 build' first."
}
if (-not (Test-Path -LiteralPath $EnvironmentSetup -PathType Leaf)) {
  throw "Missing service environment setup at $EnvironmentSetup."
}

New-Item -ItemType Directory -Force -Path $EchoHome | Out-Null
$EchoHome = (Resolve-Path -LiteralPath $EchoHome).Path
$T3BaseDir = Join-Path $EchoHome "t3"

$Action = New-ScheduledTaskAction `
  -Execute $NodePath `
  -Argument "--require `"$EnvironmentSetup`" `"$Server`" serve --host 127.0.0.1 --port $Port --base-dir `"$T3BaseDir`"" `
  -WorkingDirectory $EchoHome

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)
$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName "EchoMasterServer" `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Echo Master Server (T3 Code + Echo Overlay)" `
  -Force | Out-Null

Write-Host "Registered scheduled task 'EchoMasterServer' on 127.0.0.1:$Port (ECHO_HOME=$EchoHome)."
