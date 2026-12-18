$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$ready = 'http://127.0.0.1:55847/health/ready'
$stateFile = Join-Path $env:ProgramData 'MiloginCenter\online-process.json'
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
$pgData = Join-Path $env:ProgramData 'MiloginCenter\postgres-data'

function Test-CenterReady {
  try {
    $response = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 $ready
    return $response.ok -eq $true
  } catch { return $false }
}

function Clear-StaleProcessRecord {
  if (-not (Test-Path -LiteralPath $stateFile)) { return }
  try {
    $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    $recordPid = [int]$state.pid
  } catch {
    $recordPid = 0
  }
  if ($recordPid -le 0) { return }

  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$recordPid" -ErrorAction SilentlyContinue
  if (-not $process -or -not $process.CommandLine) { return }
  if ($process.CommandLine -match 'dist-server[\\/]online\.js') { return }

  $stale = "$stateFile.stale-$(Get-Date -Format yyyyMMddHHmmss)"
  Move-Item -LiteralPath $stateFile -Destination $stale
  Write-Host "[center] moved stale process record to $stale"
}

function Get-CenterProcess {
  $candidates = @()
  if (Test-Path -LiteralPath $stateFile) {
    try {
      $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
      if ([int]$state.pid -gt 0) { $candidates += [int]$state.pid }
    } catch { }
  }
  $listener = Get-NetTCPConnection -State Listen -LocalPort 55847 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { $candidates += [int]$listener.OwningProcess }

  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$candidate" -ErrorAction SilentlyContinue
    if ($process -and $process.CommandLine -match 'dist-server[\\/]online\.js') { return $process }
  }
  return $null
}

function Stop-UnhealthyCenter {
  $process = Get-CenterProcess
  if (-not $process) { return }
  Write-Host "[center] stopping unhealthy center pid=$($process.ProcessId)"
  Stop-Process -Id $process.ProcessId -Force
  if (Test-Path -LiteralPath $stateFile) {
    $stale = "$stateFile.stale-$(Get-Date -Format yyyyMMddHHmmss)"
    Move-Item -LiteralPath $stateFile -Destination $stale
  }
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if (-not (Get-NetTCPConnection -State Listen -LocalPort 55847 -ErrorAction SilentlyContinue)) { return }
    Start-Sleep -Milliseconds 500
  }
  throw 'center process did not stop'
}

function Stop-UnhealthyCenterDatabase {
  $pidFile = Join-Path $pgData 'postmaster.pid'
  if (-not (Test-Path -LiteralPath $pidFile)) { return }
  $postmasterPid = 0
  try { $postmasterPid = [int](Get-Content -LiteralPath $pidFile -TotalCount 1) } catch { return }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$postmasterPid" -ErrorAction SilentlyContinue
  if (-not $process -or $process.CommandLine -notmatch 'MiloginCenter[\\/]postgres-data') { return }

  Write-Host "[center] recycling unresponsive center database pid=$postmasterPid"
  & (Join-Path $pgBin 'pg_ctl.exe') stop -D $pgData -m immediate -w -t 20 | Out-Null
  if (-not (Get-Process -Id $postmasterPid -ErrorAction SilentlyContinue)) { return }
  & taskkill /PID $postmasterPid /T /F | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'center database process did not stop' }
}

for ($attempt = 0; $attempt -lt 3; $attempt++) {
  if (Test-CenterReady) {
    Write-Host '[center] already ready'
    exit 0
  }
  if ($attempt -lt 2) { Start-Sleep -Seconds 3 }
}

Clear-StaleProcessRecord

if (-not (Test-CenterReady)) {
  Stop-UnhealthyCenter
}

Push-Location $root
try {
  Write-Host '[center] not ready; starting center database...'
  if (-not (Test-Path (Join-Path $root 'dist-server\online.js'))) {
    Write-Host '[center] server build missing; building...'
    & npm run crm:pg:build
    if ($LASTEXITCODE -ne 0) { throw 'server build failed' }
  }
  & node scripts/center-postgres.mjs start
  if ($LASTEXITCODE -ne 0) {
    Stop-UnhealthyCenterDatabase
    & node scripts/center-postgres.mjs start
    if ($LASTEXITCODE -ne 0) { throw 'center database failed to start' }
  }

  Write-Host '[center] starting center service...'
  & npm run crm:production:start
  if ($LASTEXITCODE -ne 0) { throw 'center service failed to start' }

  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if (Test-CenterReady) {
      Write-Host '[center] ready'
      exit 0
    }
    Start-Sleep -Milliseconds 1000
  }
  throw 'center did not become ready'
} catch {
  Write-Host "[center] $_" -ForegroundColor Red
  Write-Host '[center] check C:\ProgramData\MiloginCenter\online.log and postgres.log'
  exit 1
} finally {
  Pop-Location
}
