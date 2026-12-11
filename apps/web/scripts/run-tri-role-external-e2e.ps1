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

  [string]$WorkerDatabaseUrl = "",

  [string]$WorkerQueueName = "",

  [string]$PrivateStorageRoot = "",

  [string]$BaseUrl = "http://localhost:3434",

  [string]$ScreenshotDir = "test-results/tri-role-integration",

  [string]$WebLogDir = "test-results/tri-role-integration/web",

  [string]$WorkerLogDir = "",

  [Alias("NextDistDir")]
  [string]$ReleaseOutputDir = "",

  [string]$PlaywrightOutputDir = "",

  [string]$ForbiddenDatabaseNames =
    "elevator_advisor,elevator_advisor_test",

  [string[]]$TestFile = @(
    "tests/e2e/tri-role-integration.spec.ts"
  ),

  [switch]$StartWorker,

  [switch]$KeepWebRunning,

  [switch]$KeepWorkerRunning
)

$ErrorActionPreference = "Stop"
if (
  $null -eq $TestFile -or
  $TestFile.Count -eq 0 -or
  @($TestFile | Where-Object {
    [string]::IsNullOrWhiteSpace($_)
  }).Count -gt 0
) {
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

function Resolve-DatabaseTarget(
  [string]$Value,
  [string]$FieldName
) {
  if (
    $Value -notmatch
    '^postgres(?:ql)?://(?:[^@/]+@)?(?<host>[^:/]+):(?<port>\d+)/(?<database>[^?]+)'
  ) {
    throw "$FieldName must contain an explicit host, port and database"
  }
  return [pscustomobject]@{
    Host = $Matches.host
    Port = $Matches.port
    Database = [Uri]::UnescapeDataString($Matches.database)
  }
}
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

if ($StartWorker) {
  if ([string]::IsNullOrWhiteSpace($WorkerDatabaseUrl)) {
    throw "WORKER_DATABASE_URL_REQUIRED_WHEN_STARTING_WORKER"
  }
  if ([string]::IsNullOrWhiteSpace($WorkerQueueName)) {
    throw "WORKER_QUEUE_NAME_REQUIRED_WHEN_STARTING_WORKER"
  }
}
$effectiveWorkerQueueName = if (
  [string]::IsNullOrWhiteSpace($WorkerQueueName)
) {
  $env:WORKER_QUEUE_NAME
} else {
  $WorkerQueueName
}

$workerTarget = $null
if (-not [string]::IsNullOrWhiteSpace($WorkerDatabaseUrl)) {
  $workerTarget = Resolve-DatabaseTarget `
    $WorkerDatabaseUrl `
    "WorkerDatabaseUrl"
  if (
    $workerTarget.Host -ne $targetHost -or
    $workerTarget.Port -ne $targetPort -or
    $workerTarget.Database -ne $targetDatabase
  ) {
    throw "WORKER_OWNER_DATABASE_MISMATCH"
  }
}

if (
  $StartWorker -and
  [string]::IsNullOrWhiteSpace($effectiveWorkerQueueName)
) {
  throw "WORKER_QUEUE_NAME_REQUIRED"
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
$workerTargetLine = if ($workerTarget -eq $null) {
  ";worker:disabled"
} else {
  ";worker:$($workerTarget.Host):$($workerTarget.Port)/$($workerTarget.Database)"
}
$preflightTargetLine = (
  "tri_role_preflight_targets=" +
  "owner:${targetHost}:${targetPort}/${targetDatabase}" +
  ";web:$($webTargetUri.Host):$($webTargetUri.Port)$($webTargetUri.AbsolutePath)" +
  $workerTargetLine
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
$resolvedWorkerLogDir = if (
  [string]::IsNullOrWhiteSpace($WorkerLogDir)
) {
  Join-Path $resolvedWebLogDir "worker"
} elseif ([IO.Path]::IsPathRooted($WorkerLogDir)) {
  $WorkerLogDir
} else {
  Join-Path $webRoot $WorkerLogDir
}
$resolvedPrivateStorageRoot = if (
  [string]::IsNullOrWhiteSpace($PrivateStorageRoot)
) {
  Join-Path $resolvedScreenshotDir "private-storage"
} elseif ([IO.Path]::IsPathRooted($PrivateStorageRoot)) {
  $PrivateStorageRoot
} else {
  Join-Path $webRoot $PrivateStorageRoot
}
New-Item -ItemType Directory -Path $resolvedScreenshotDir -Force |
  Out-Null
New-Item -ItemType Directory -Path $resolvedWebLogDir -Force |
  Out-Null
New-Item -ItemType Directory -Path $resolvedWorkerLogDir -Force |
  Out-Null
New-Item -ItemType Directory -Path $resolvedPrivateStorageRoot -Force |
  Out-Null
$privateStorageItem = Get-Item -LiteralPath $resolvedPrivateStorageRoot
if (-not $privateStorageItem.PSIsContainer) {
  throw "PRIVATE_STORAGE_ROOT_NOT_DIRECTORY"
}
if (
  ($privateStorageItem.Attributes -band
    [IO.FileAttributes]::ReparsePoint) -ne 0
) {
  throw "PRIVATE_STORAGE_ROOT_REPARSE_POINT"
}
$resolvedPrivateStorageRoot = $privateStorageItem.FullName

$effectiveReleaseOutputDir = if (
  [string]::IsNullOrWhiteSpace($ReleaseOutputDir)
) {
  ".p13-releases/tri-role-$port"
} else {
  $ReleaseOutputDir
}
if (
  $effectiveReleaseOutputDir -notmatch
  '^\.p13-releases/[A-Za-z0-9._-]+$'
) {
  throw "NEXT_DIST_DIR_MUST_BE_RELATIVE_UNDER_P13_RELEASES"
}

$resolvedPlaywrightOutputDir = if (
  [string]::IsNullOrWhiteSpace($PlaywrightOutputDir)
) {
  Join-Path `
    ([IO.Path]::GetTempPath()) `
    "elevator-playwright-external-$port-$PID"
} elseif ([IO.Path]::IsPathRooted($PlaywrightOutputDir)) {
  $PlaywrightOutputDir
} else {
  Join-Path $webRoot $PlaywrightOutputDir
}
$resolvedPlaywrightOutputDir = [IO.Path]::GetFullPath(
  $resolvedPlaywrightOutputDir
)
$webRootPrefix =
  $webRoot.TrimEnd('\', '/') +
  [IO.Path]::DirectorySeparatorChar
if (
  $resolvedPlaywrightOutputDir.StartsWith(
    $webRootPrefix,
    [StringComparison]::OrdinalIgnoreCase
  )
) {
  throw "PLAYWRIGHT_OUTPUT_DIR_MUST_BE_OUTSIDE_WEB_ROOT"
}
New-Item `
  -ItemType Directory `
  -Path $resolvedPlaywrightOutputDir `
  -Force | Out-Null
$appEnvTypesPath = Join-Path $webRoot "next-env.d.ts"
$appEnvTypesSnapshot = [IO.File]::ReadAllBytes($appEnvTypesPath)

Push-Location $webRoot
$serverProcess = $null
$workerProcess = $null
$testExitCode = 0
$currentPhase = "INFRASTRUCTURE_PRECHECK"
try {
  "RUN_PHASE_START=$currentPhase"
  $env:TRI_ROLE_OWNER_DATABASE_URL = $OwnerDatabaseUrl
  $env:TRI_ROLE_WEB_DATABASE_URL = $webTargetDatabaseUrl
  if ($workerTarget -ne $null) {
    $env:TRI_ROLE_WORKER_DATABASE_URL = $WorkerDatabaseUrl
  } else {
    Remove-Item Env:TRI_ROLE_WORKER_DATABASE_URL -ErrorAction SilentlyContinue
  }
  $env:TRI_ROLE_EXPECTED_WEB_ROLE = "elevator_web_runtime_v2"
  if ($StartWorker) {
    $env:TRI_ROLE_EXPECTED_WORKER_ROLE =
      "elevator_worker_runtime_v2"
  } else {
    Remove-Item Env:TRI_ROLE_EXPECTED_WORKER_ROLE -ErrorAction SilentlyContinue
  }
  $env:TRI_ROLE_EXPECTED_DATABASE_NAME = $ExpectedDatabaseName
  $env:TRI_ROLE_ISOLATION_MARKER = $IsolationMarker
  $env:TRI_ROLE_FORBIDDEN_DATABASES = $ForbiddenDatabaseNames

  $preflightLog = Join-Path $resolvedWebLogDir "preflight.log"
  $preflightOutput = @(
    $preflightTargetLine
    "worker_queue=$effectiveWorkerQueueName"
    "private_storage_root=$resolvedPrivateStorageRoot"
    "p13_release_dir=$effectiveReleaseOutputDir"
    "playwright_output_dir=$resolvedPlaywrightOutputDir"
  ) + @(
    pnpm.cmd exec tsx scripts/test-db/verify-tri-role-target.ts 2>&1
  )
  $preflightExitCode = $LASTEXITCODE
  $preflightOutput | Tee-Object -FilePath $preflightLog
  if ($preflightExitCode -ne 0) {
    throw "TRI_ROLE_TARGET_PREFLIGHT_FAILED"
  }

  if ($StartWorker) {
    $currentPhase = "INFRASTRUCTURE_WORKER_START"
    "RUN_PHASE_START=$currentPhase"
    $env:DATABASE_URL = $WorkerDatabaseUrl
    $env:MAINTENANCE_DATABASE_URL = $maintenanceDatabaseUrl
    $env:PGBOSS_INSTALL_DATABASE_URL = $pgBossDatabaseUrl
    $env:PRIVATE_STORAGE_ROOT = $resolvedPrivateStorageRoot
    $env:FILE_ACCESS_MODE = "test"
    $env:TEST_DATABASE_NAME = $ExpectedDatabaseName
    $env:TEST_DATABASE_ROLE = "elevator_worker_runtime_v2"
    $env:TEST_DATABASE_MARKER = $IsolationMarker
    $env:PGBOSS_MANAGED_EXTERNALLY = "true"
    $env:WORKER_QUEUE_NAME = $effectiveWorkerQueueName
    $env:LOG_LEVEL = "info"
    $env:NODE_ENV = "test"

    $workerOutputLog =
      Join-Path $resolvedWorkerLogDir "worker.stdout.log"
    $workerErrorLog =
      Join-Path $resolvedWorkerLogDir "worker.stderr.log"
    $workerProcess = Start-Process `
      -FilePath "pnpm.cmd" `
      -ArgumentList @(
        "--filter",
        "@elevator/worker",
        "exec",
        "tsx",
        "tests/test-worker-entry.ts"
      ) `
      -WorkingDirectory $webRoot `
      -RedirectStandardOutput $workerOutputLog `
      -RedirectStandardError $workerErrorLog `
      -WindowStyle Hidden `
      -PassThru

    $workerReady = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
      Start-Sleep -Milliseconds 500
      if ($workerProcess.HasExited) {
        throw "DEDICATED_WORKER_EXITED_DURING_STARTUP"
      }
      $workerLogText =
        Get-Content -Raw -LiteralPath $workerOutputLog `
          -ErrorAction SilentlyContinue
      if (
        $workerLogText -match '"event":"worker.started"' -and
        $workerLogText -match [Regex]::Escape(
          '"' + $effectiveWorkerQueueName + '"'
        ) -and
        $workerLogText -match '"file-recognition"' -and
        $workerLogText -match '"file-maintenance"'
      ) {
        $workerReady = $true
        break
      }
    }
    if (-not $workerReady) {
      throw "DEDICATED_WORKER_START_TIMEOUT"
    }
    @(
      "launcherPid=$($workerProcess.Id)"
      "databaseRole=elevator_worker_runtime_v2"
      "workerQueueName=$effectiveWorkerQueueName"
      "privateStorageRoot=$resolvedPrivateStorageRoot"
      "workerReady=true"
    ) | Tee-Object -FilePath (
      Join-Path $resolvedWorkerLogDir "worker-instance.log"
    )
  }

  $currentPhase = "INFRASTRUCTURE_WEB_START"
  "RUN_PHASE_START=$currentPhase"
  $env:DATABASE_URL = $webTargetDatabaseUrl
  $env:MAINTENANCE_DATABASE_URL = $maintenanceDatabaseUrl
  $env:PGBOSS_INSTALL_DATABASE_URL = $pgBossDatabaseUrl
  $env:APP_BASE_URL = $normalizedBaseUrl
  $env:BETTER_AUTH_URL = $normalizedBaseUrl
  $env:PRIVATE_STORAGE_ROOT = $resolvedPrivateStorageRoot
  $env:FILE_ACCESS_MODE = "test"
  $env:TEST_DATABASE_NAME = $ExpectedDatabaseName
  $env:TEST_DATABASE_ROLE = "elevator_web_runtime_v2"
  $env:TEST_DATABASE_MARKER = $IsolationMarker
  $env:NODE_ENV = "test"
  $env:P13_NEXT_DIST_DIR = $effectiveReleaseOutputDir
  $env:NEXT_TELEMETRY_DISABLED = "1"
  if (-not [string]::IsNullOrWhiteSpace($effectiveWorkerQueueName)) {
    $env:WORKER_QUEUE_NAME = $effectiveWorkerQueueName
  }
  $env:PLAYWRIGHT_OUTPUT_DIR = $resolvedPlaywrightOutputDir
  $env:PLAYWRIGHT_EXPECT_TIMEOUT_MS = "30000"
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
    -FilePath "pnpm.cmd" `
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
  $loginReady = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    try {
      $loginPage = Invoke-WebRequest `
        -UseBasicParsing `
        -Uri "$normalizedBaseUrl/login" `
        -TimeoutSec 5
      if ($loginPage.StatusCode -eq 200) {
        $loginReady = $true
        break
      }
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  if (-not $loginReady) {
    throw "DEDICATED_WEB_LOGIN_NOT_READY"
  }
  $instanceLog = Join-Path $resolvedWebLogDir "web-instance.log"
  @(
    "baseUrl=$normalizedBaseUrl"
    "bindHost=$bindHost"
    "launcherPid=$($serverProcess.Id)"
    "listenerPid=$listenerProcessId"
    "listenerOwnedByLauncher=true"
    "databaseRole=elevator_web_runtime_v2"
    "workerQueueName=$effectiveWorkerQueueName"
    "privateStorageRoot=$resolvedPrivateStorageRoot"
    "p13ReleaseDir=$effectiveReleaseOutputDir"
    "loginReady=true"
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
  $env:E2E_PRIVATE_STORAGE_ROOT = $resolvedPrivateStorageRoot
  $env:TZ = "UTC"

  $currentPhase = "BUSINESS_PLAYWRIGHT"
  "RUN_PHASE_START=$currentPhase"
  $playwrightLog = Join-Path $resolvedWebLogDir "playwright.log"
  $playwrightOutputs = @()
  foreach ($testPath in $TestFile) {
    "PLAYWRIGHT_TEST_START=$testPath"
    $testOutput = pnpm.cmd exec playwright test `
      --config playwright.external.config.ts $testPath 2>&1
    $testExitCode = $LASTEXITCODE
    $playwrightOutputs += @(
      "PLAYWRIGHT_TEST_FILE=$testPath"
      $testOutput
      "PLAYWRIGHT_TEST_EXIT=${testPath}:$testExitCode"
    )
    if ($testExitCode -ne 0) {
      break
    }
  }
  $playwrightOutputs | Tee-Object -FilePath $playwrightLog
  if ($testExitCode -eq 0) {
    "RUN_PHASE_PASS=$currentPhase"
  } else {
    "RUN_FAILURE phase=$currentPhase exitCode=$testExitCode"
  }
} catch {
  $failure =
    "RUN_FAILURE phase=$currentPhase " +
    "error=$($_.Exception.Message)"
  $failure | Tee-Object -FilePath (
    Join-Path $resolvedWebLogDir "run-failure.log"
  )
  throw
} finally {
  [IO.File]::WriteAllBytes($appEnvTypesPath, $appEnvTypesSnapshot)
  if (
    $StartWorker -and
    -not $KeepWorkerRunning -and
    $workerProcess -and
    -not $workerProcess.HasExited
  ) {
    taskkill.exe /PID $workerProcess.Id /T /F | Out-Null
  }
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
