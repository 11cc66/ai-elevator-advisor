param(
  [Parameter(Mandatory = $true)]
  [string]$EnvFile,

  [Parameter(Mandatory = $true)]
  [string]$OwnerDatabaseUrl,

  [Parameter(Mandatory = $true)]
  [string]$ExpectedDatabaseName,

  [Parameter(Mandatory = $true)]
  [string]$IsolationMarker,

  [string]$WebDatabaseOverrideUrl = "",

  [string]$BaseUrl = "http://localhost:3434",

  [string]$ScreenshotDir = "test-results/tri-role-integration",

  [string]$WebLogDir = "test-results/tri-role-integration/web",

  [string]$ForbiddenDatabaseNames =
    "elevator_advisor,elevator_advisor_test",

  [string]$TestFile = "tests/e2e/tri-role-integration.spec.ts",

  [switch]$KeepWebRunning
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($TestFile)) {
  throw "TEST_FILE_REQUIRED"
}
$resolvedEnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$webRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
if (
  $OwnerDatabaseUrl -notmatch
  '^postgres(?:ql)?://(?:[^@/]+@)?(?<host>[^:/]+):(?<port>\d+)/(?<database>[^?]+)'
) {
  throw "OwnerDatabaseUrl must contain an explicit host, port and database"
}
$targetHost = $Matches.host
$targetPort = $Matches.port
$targetDatabase = [Uri]::UnescapeDataString($Matches.database)
function New-DatabaseUrlForTarget(
  [string]$TemplateUrl,
  [string]$TargetHost,
  [string]$TargetPort,
  [string]$TargetDatabase
) {
  $template = [Uri]$TemplateUrl
  return "postgresql://$($template.UserInfo)@${TargetHost}:${TargetPort}/${TargetDatabase}?schema=public"
}

function Resolve-LoopbackBaseUrl([string]$Value) {
  if (
    $Value -notmatch
    '^http://(?<host>localhost|127\.0\.0\.1|\[::1\]):(?<port>\d{1,5})/?$'
  ) {
    throw "BASE_URL_MUST_BE_LOOPBACK_WITH_EXPLICIT_PORT"
  }
  $hostValue = $Matches.host
  $portValue = [int]$Matches.port
  if ($portValue -lt 1 -or $portValue -gt 65535) {
    throw "BASE_URL_PORT_INVALID"
  }
  return [pscustomobject]@{
    Url = "http://${hostValue}:${portValue}"
    BindHost = if ($hostValue -eq "[::1]") { "::1" } else { $hostValue }
    Port = $portValue
  }
}

function Test-ProcessDescendant(
  [int]$RootProcessId,
  [int]$TargetProcessId
) {
  if ($RootProcessId -eq $TargetProcessId) {
    return $true
  }
  $processes = Get-CimInstance Win32_Process
  $parents = @{}
  foreach ($process in $processes) {
    $parents[[int]$process.ProcessId] = [int]$process.ParentProcessId
  }
  $current = $TargetProcessId
  for ($depth = 0; $depth -lt 32; $depth++) {
    if (-not $parents.ContainsKey($current)) {
      return $false
    }
    $current = [int]$parents[$current]
    if ($current -eq $RootProcessId) {
      return $true
    }
    if ($current -le 0) {
      return $false
    }
  }
  return $false
}

$baseTarget = Resolve-LoopbackBaseUrl $BaseUrl
$normalizedBaseUrl = $baseTarget.Url
$bindHost = $baseTarget.BindHost
$port = $baseTarget.Port

Get-Content -LiteralPath $resolvedEnvFile | ForEach-Object {
  if ($_ -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
    Set-Item -Path ("Env:" + $matches[1]) -Value $matches[2]
  }
}

foreach ($name in @(
  "DATABASE_URL",
  "MAINTENANCE_DATABASE_URL",
  "PGBOSS_INSTALL_DATABASE_URL",
  "DEMO_CUSTOMER_USERNAME",
  "DEMO_CUSTOMER_PASSWORD",
  "DEV_ADMIN_USERNAME",
  "DEV_ADMIN_PASSWORD",
  "DEMO_SALES_USERNAME",
  "DEMO_SALES_PASSWORD",
  "DEMO_SALES_OTHER_USERNAME",
  "DEMO_SALES_OTHER_PASSWORD"
)) {
  if (-not (Get-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue)) {
    throw "Missing $name in $resolvedEnvFile"
  }
}

$webTargetDatabaseUrl = if (
  [string]::IsNullOrWhiteSpace($WebDatabaseOverrideUrl)
) {
  New-DatabaseUrlForTarget `
    $env:DATABASE_URL `
    $targetHost `
    $targetPort `
    $targetDatabase
} else {
  $WebDatabaseOverrideUrl
}
$maintenanceDatabaseUrl = New-DatabaseUrlForTarget `
  $env:MAINTENANCE_DATABASE_URL `
  $targetHost `
  $targetPort `
  $targetDatabase
$pgBossDatabaseUrl = New-DatabaseUrlForTarget `
  $env:PGBOSS_INSTALL_DATABASE_URL `
  $targetHost `
  $targetPort `
  $targetDatabase
$webTargetUri = [Uri]$webTargetDatabaseUrl
$preflightTargetLine = (
  "tri_role_preflight_targets=" +
  "owner:${targetHost}:${targetPort}/${targetDatabase}" +
  ";web:$($webTargetUri.Host):$($webTargetUri.Port)$($webTargetUri.AbsolutePath)"
)

$resolvedScreenshotDir = if ([IO.Path]::IsPathRooted($ScreenshotDir)) {
  $ScreenshotDir
} else {
  Join-Path $webRoot $ScreenshotDir
}
$resolvedWebLogDir = if ([IO.Path]::IsPathRooted($WebLogDir)) {
  $WebLogDir
} else {
  Join-Path $webRoot $WebLogDir
}
New-Item -ItemType Directory -Path $resolvedScreenshotDir -Force |
  Out-Null
New-Item -ItemType Directory -Path $resolvedWebLogDir -Force |
  Out-Null
$nextEnvPath = Join-Path $webRoot "next-env.d.ts"
$nextEnvSnapshot = [IO.File]::ReadAllBytes($nextEnvPath)

Push-Location $webRoot
$serverProcess = $null
$testExitCode = 0
try {
  $env:TRI_ROLE_OWNER_DATABASE_URL = $OwnerDatabaseUrl
  $env:TRI_ROLE_WEB_DATABASE_URL = $webTargetDatabaseUrl
  $env:TRI_ROLE_EXPECTED_DATABASE_NAME = $ExpectedDatabaseName
  $env:TRI_ROLE_ISOLATION_MARKER = $IsolationMarker
  $env:TRI_ROLE_FORBIDDEN_DATABASES = $ForbiddenDatabaseNames

  $preflightLog = Join-Path $resolvedWebLogDir "preflight.log"
  $preflightOutput = @($preflightTargetLine) + @(
    & pnpm exec tsx scripts/test-db/verify-tri-role-target.ts 2>&1
  )
  $preflightExitCode = $LASTEXITCODE
  $preflightOutput | Tee-Object -FilePath $preflightLog
  if ($preflightExitCode -ne 0) {
    throw "TRI_ROLE_TARGET_PREFLIGHT_FAILED"
  }

  $env:DATABASE_URL = $webTargetDatabaseUrl
  $env:MAINTENANCE_DATABASE_URL = $maintenanceDatabaseUrl
  $env:PGBOSS_INSTALL_DATABASE_URL = $pgBossDatabaseUrl
  $env:APP_BASE_URL = $normalizedBaseUrl
  $env:BETTER_AUTH_URL = $normalizedBaseUrl
  $env:PRIVATE_STORAGE_ROOT = Join-Path $resolvedScreenshotDir "private-storage"
  $env:NODE_ENV = "test"
  $env:P13_NEXT_DIST_DIR = ".p13-releases/tri-role-$port"
  $env:NEXT_TELEMETRY_DISABLED = "1"
  Remove-Item Env:TZ -ErrorAction SilentlyContinue

  $occupied = Get-NetTCPConnection `
    -State Listen `
    -LocalPort $port `
    -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($occupied) {
    throw "BASE_URL_PORT_IN_USE"
  }
  $webOutputLog = Join-Path $resolvedWebLogDir "web-$port.stdout.log"
  $webErrorLog = Join-Path $resolvedWebLogDir "web-$port.stderr.log"
  $serverProcess = Start-Process `
    -FilePath (Get-Command pnpm).Source `
    -ArgumentList @(
      "--filter",
      "@elevator/web",
      "exec",
      "next",
      "dev",
      "-H",
      $bindHost,
      "-p",
      [string]$port
    ) `
    -WorkingDirectory $webRoot `
    -RedirectStandardOutput $webOutputLog `
    -RedirectStandardError $webErrorLog `
    -WindowStyle Hidden `
    -PassThru

  $healthUrl = "$normalizedBaseUrl/api/health"
  $ready = $false
  $listenerProcessId = 0
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    Start-Sleep -Milliseconds 500
    if ($serverProcess.HasExited) {
      throw "DEDICATED_WEB_EXITED_DURING_STARTUP"
    }
    $listener = Get-NetTCPConnection `
      -State Listen `
      -LocalPort $port `
      -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if (-not $listener) {
      continue
    }
    $listenerProcessId = [int]$listener.OwningProcess
    if (
      -not (Test-ProcessDescendant `
        $serverProcess.Id `
        $listenerProcessId)
    ) {
      throw "DEDICATED_WEB_LISTENER_OWNER_MISMATCH"
    }
    try {
      $health = Invoke-WebRequest `
        -UseBasicParsing `
        -Uri $healthUrl `
        -TimeoutSec 2
      if ($health.StatusCode -eq 200) {
        $ready = $true
        break
      }
    } catch {
      # Health is only a readiness probe after target identity verification.
    }
  }
  if (-not $ready) {
    throw "DEDICATED_WEB_START_TIMEOUT"
  }
  $instanceLog = Join-Path $resolvedWebLogDir "web-instance.log"
  @(
    "baseUrl=$normalizedBaseUrl"
    "bindHost=$bindHost"
    "launcherPid=$($serverProcess.Id)"
    "listenerPid=$listenerProcessId"
    "listenerOwnedByLauncher=true"
  ) | Tee-Object -FilePath $instanceLog

  $env:E2E_EXTERNAL_BASE_URL = $normalizedBaseUrl
  $env:E2E_CUSTOMER_USERNAME = $env:DEMO_CUSTOMER_USERNAME
  $env:E2E_CUSTOMER_PASSWORD = $env:DEMO_CUSTOMER_PASSWORD
  $env:E2E_ADMIN_USERNAME = $env:DEV_ADMIN_USERNAME
  $env:E2E_ADMIN_PASSWORD = $env:DEV_ADMIN_PASSWORD
  $env:E2E_SALES_USERNAME = $env:DEMO_SALES_USERNAME
  $env:E2E_SALES_PASSWORD = $env:DEMO_SALES_PASSWORD
  $env:E2E_SALES_OTHER_USERNAME = $env:DEMO_SALES_OTHER_USERNAME
  $env:E2E_SALES_OTHER_PASSWORD = $env:DEMO_SALES_OTHER_PASSWORD
  $env:E2E_DATABASE_OWNER_URL = $OwnerDatabaseUrl
  $env:E2E_SCREENSHOT_DIR = $resolvedScreenshotDir
  $env:TZ = "UTC"

  $playwrightLog = Join-Path $resolvedWebLogDir "playwright.log"
  $playwrightOutput = & pnpm exec playwright test `
    --config playwright.external.config.ts `
    $TestFile 2>&1
  $testExitCode = $LASTEXITCODE
  $playwrightOutput | Tee-Object -FilePath $playwrightLog
} finally {
  [IO.File]::WriteAllBytes($nextEnvPath, $nextEnvSnapshot)
  if (
    -not $KeepWebRunning -and
    $serverProcess -and
    -not $serverProcess.HasExited
  ) {
    taskkill.exe /PID $serverProcess.Id /T /F | Out-Null
  }
  Pop-Location
}
[Environment]::Exit($testExitCode)
