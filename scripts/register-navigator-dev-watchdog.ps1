[CmdletBinding()]
param([switch]$Apply)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
# Keep the CJK workspace name as code points so Windows PowerShell 5.1
# cannot reinterpret this script through the active ANSI code page.
$navigatorWorkspace = "D:\Navigator\Production\" + `
  ([char]0x8FD0) + ([char]0x4EF7) + ([char]0x9879) + ([char]0x76EE)
$python = Join-Path $navigatorWorkspace "Database\.runtime\python\python.exe"
$pythonw = Join-Path $navigatorWorkspace "Database\.runtime\python\pythonw.exe"
if (Test-Path -LiteralPath $pythonw) { $watchdogPython = $pythonw } else { $watchdogPython = $python }
$watchdog = Join-Path $root "scripts\navigator-dev-watchdog.py"
$taskName = "MiloginDevNavigator8798"
$user = "$env:COMPUTERNAME\$env:USERNAME"

foreach ($path in @($python, $watchdogPython, $watchdog)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing path: $path" }
}

$action = New-ScheduledTaskAction -Execute $watchdogPython -Argument ('"{0}"' -f $watchdog) -WorkingDirectory $root
$logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$logon.Delay = "PT40S"
$repeat = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

if (-not $Apply) {
  [pscustomobject]@{ TaskName = $taskName; Action = "$watchdogPython `"$watchdog`""; User = $user; Triggers = "logon + every 5 minutes" } | Format-List
  Write-Output "Preview only. Re-run with -Apply to register."
  exit 0
}

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logon, $repeat) -Settings $settings -Principal $principal -Description "Keep Navigator development 8798 and PostgreSQL 55433 healthy." -Force | Out-Null
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State, @{Name="User";Expression={$_.Principal.UserId}}, @{Name="LogonType";Expression={$_.Principal.LogonType}} | Format-Table -AutoSize
