[CmdletBinding()]
param([switch]$Apply)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$ensure = Join-Path $root "scripts\ensure-center.ps1"
$powershell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$taskName = "MiloginDevCenter55847"

foreach ($path in @($ensure, $powershell)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing path: $path" }
}

$action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $ensure) -WorkingDirectory $root
$logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$logon.Delay = "PT20S"
$repeat = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$env:USERNAME" -LogonType Interactive -RunLevel Limited

if (-not $Apply) {
  [pscustomobject]@{ TaskName = $taskName; Action = "$powershell $ensure"; User = $principal.UserId; Triggers = "logon + every 5 minutes" } | Format-List
  Write-Output "Preview only. Re-run with -Apply to register."
  exit 0
}

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logon, $repeat) -Settings $settings -Principal $principal -Description "Keep the local Milogin development center on 55847 healthy." -Force | Out-Null
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State, @{Name="User";Expression={$_.Principal.UserId}}, @{Name="LogonType";Expression={$_.Principal.LogonType}} | Format-Table -AutoSize
