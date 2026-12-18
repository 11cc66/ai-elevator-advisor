param(
  [ValidateSet("Start", "Stop", "Status", "Cleanup")]
  [string]$Action = "Start",

  [int]$DatabasePort = 55680,
  [int]$WebPort = 3550,
  [string]$InstanceRoot = "",
  [string]$PostgresBin = "C:\Program Files\PostgreSQL\18\bin",
  [switch]$Acceptance
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\..\.."))
$webRoot = (Resolve-Path -LiteralPath (Join-Path $repoRoot "apps\web")).Path
$ops = Join-Path $repoRoot "docs\operations\sales-handoff-persistent-binding-r1"
$opsForward = $ops.Replace("\", "/")
$runnerPath = Join-Path $webRoot "scripts\run-tri-role-external-e2e.ps1"

$pgBin = $PostgresBin
$pgCtl = Join-Path $pgBin "pg_ctl.exe"
$initDb = Join-Path $pgBin "initdb.exe"
$createDb = Join-Path $pgBin "createdb.exe"
$pgIsReady = Join-Path $pgBin "pg_isready.exe"
$psql = Join-Path $pgBin "psql.exe"

$protectedPorts = @(
  5432, 3485, 3486, 3487, 3488, 3489,
  3499, 3517, 3518, 3520, 3521, 3522,
  55600, 55602, 55630, 55634
)

if ([string]::IsNullOrWhiteSpace($InstanceRoot)) {
  $localBase = $env:LOCALAPPDATA
  if ([string]::IsNullOrWhiteSpace($localBase)) {
    $localBase = [IO.Path]::GetTempPath()
  }
  $InstanceRoot = Join-Path $localBase "ai-elevator-advisor\old-building-mvp-preview"
}
$InstanceRoot = [IO.Path]::GetFullPath($InstanceRoot)
$logsDir = Join-Path $InstanceRoot "logs"
$instanceFile = Join-Path $InstanceRoot "instance.local.json"
$processFile = Join-Path $InstanceRoot "preview-process.local.json"
$markerFile = Join-Path $InstanceRoot ".old-building-mvp-preview-instance"

function Write-Step {
  param([string]$Message)
  Write-Output ("[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $Message)
}

function Quote-PsLiteral {
  param([string]$Value)
  return "'" + $Value.Replace("'", "''") + "'"
}

function Get-ListeningConnection {
  param([int]$Port)
  return Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
}

function Assert-PortsAllowed {
  param([int]$DbPort, [int]$HttpPort)
  if ($DbPort -eq $HttpPort) {
    throw "DATABASE_AND_WEB_PORTS_MUST_DIFFER"
  }
  foreach ($port in @($DbPort, $HttpPort)) {
    if ($protectedPorts -contains $port) {
      throw "PROTECTED_PORT_SELECTED:$port"
    }
    if ($port -lt 1024 -or $port -gt 65535) {
      throw "PORT_OUT_OF_RANGE:$port"
    }
  }
}

function Invoke-Logged {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string[]]$Arguments,
    [Parameter(Mandatory = $true)][string]$LogPath,
    [string]$WorkingDirectory = $repoRoot
  )
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  Push-Location $WorkingDirectory
  try {
    $output = @(& $FilePath @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
  } finally {
    Pop-Location
    $ErrorActionPreference = $previousErrorAction
  }
  $output | Set-Content -LiteralPath $LogPath -Encoding utf8
  if ($exitCode -ne 0) {
    throw "NATIVE_COMMAND_FAILED:$(Split-Path -Leaf $LogPath):exit=$exitCode"
  }
}

function Invoke-PsqlFile {
  param(
    [Parameter(Mandatory = $true)][string]$Database,
    [Parameter(Mandatory = $true)][string]$File,
    [Parameter(Mandatory = $true)][string]$LogName,
    [string[]]$Variables = @()
  )
  $arguments = @(
    "-h", "127.0.0.1",
    "-p", [string]$DatabasePort,
    "-U", "postgres",
    "-d", $Database,
    "-X",
    "-v", "ON_ERROR_STOP=1"
  )
  foreach ($variable in $Variables) {
    $arguments += @("-v", $variable)
  }
  $arguments += @("-f", $File)
  Invoke-Logged `
    -FilePath $psql `
    -Arguments $arguments `
    -LogPath (Join-Path $logsDir $LogName) `
    -WorkingDirectory $repoRoot
}

function Invoke-PsqlScript {
  param(
    [Parameter(Mandatory = $true)][string]$Database,
    [Parameter(Mandatory = $true)][string]$ScriptText,
    [Parameter(Mandatory = $true)][string]$ScriptName,
    [Parameter(Mandatory = $true)][string]$LogName
  )
  $path = Join-Path $logsDir $ScriptName
  $ScriptText | Set-Content -LiteralPath $path -Encoding utf8
  Invoke-PsqlFile -Database $Database -File $path -LogName $LogName
}

function Invoke-PsqlScalar {
  param(
    [Parameter(Mandatory = $true)][string]$Database,
    [Parameter(Mandatory = $true)][string]$Sql
  )
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = & $psql `
      -h 127.0.0.1 `
      -p $DatabasePort `
      -U postgres `
      -d $Database `
      -X `
      -v ON_ERROR_STOP=1 `
      -t `
      -A `
      -c $Sql 2>&1
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  if ($LASTEXITCODE -ne 0) {
    throw "PSQL_SCALAR_FAILED"
  }
  return ($output -join "`n").Trim()
}

function Test-PostgresReady {
  param([int]$Port)
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $pgIsReady -h 127.0.0.1 -p $Port *> $null
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  return ($exitCode -eq 0)
}

function Start-IsolatedPostgres {
  param([string]$DataDir, [int]$Port, [string]$LogPath)
  if (Test-PostgresReady -Port $Port) {
    return
  }
  Start-Process `
    -FilePath $pgCtl `
    -ArgumentList @(
      "start",
      "-D", $DataDir,
      "-l", $LogPath,
      "-o", "`"-h 127.0.0.1 -p $Port`""
    ) `
    -WindowStyle Hidden | Out-Null
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    if (Test-PostgresReady -Port $Port) {
      $ready = $true
      break
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) {
    throw "POSTGRESQL_START_TIMEOUT:$Port"
  }
}

function Stop-IsolatedPostgres {
  param([string]$DataDir, [int]$Port)
  if (-not (Test-Path -LiteralPath (Join-Path $DataDir "PG_VERSION"))) {
    return
  }
  if (-not (Test-PostgresReady -Port $Port)) {
    return
  }
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $pgCtl stop -D $DataDir -m fast *> $null
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    if (-not (Test-PostgresReady -Port $Port)) {
      return
    }
    Start-Sleep -Milliseconds 250
  }
  throw "POSTGRESQL_STOP_TIMEOUT:$Port"
}

function Test-WebHealth {
  param([string]$BaseUrl)
  try {
    $response = Invoke-WebRequest `
      -UseBasicParsing `
      -Uri "$BaseUrl/api/health" `
      -TimeoutSec 5
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Read-InstanceData {
  if (-not (Test-Path -LiteralPath $instanceFile)) {
    return $null
  }
  return Get-Content -LiteralPath $instanceFile -Raw | ConvertFrom-Json
}

function Get-PostgresPortFromData {
  param([string]$DataDir)
  $pidFile = Join-Path $DataDir "postmaster.pid"
  if (-not (Test-Path -LiteralPath $pidFile)) {
    return 0
  }
  $lines = @(Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue)
  if ($lines.Count -ge 4) {
    $portValue = 0
    if ([int]::TryParse([string]$lines[3], [ref]$portValue)) {
      return $portValue
    }
  }
  return 0
}

function Test-ProcessAlive {
  param([int]$ProcessId)
  if ($ProcessId -le 0) {
    return $false
  }
  return $null -ne (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

function Stop-RecordedProcess {
  param(
    [int]$ProcessId,
    [string]$ExpectedCommandFragment,
    [string]$Label
  )
  if (-not (Test-ProcessAlive -ProcessId $ProcessId)) {
    return
  }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
  $commandLine = if ($null -eq $process) { "" } else { [string]$process.CommandLine }
  if (
    -not [string]::IsNullOrWhiteSpace($ExpectedCommandFragment) -and
    $commandLine -notmatch [Regex]::Escape($ExpectedCommandFragment)
  ) {
    Write-Step "SKIP_PROCESS_MISMATCH:$Label pid=$ProcessId"
    return
  }
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    taskkill.exe /PID $ProcessId /T /F | Out-Null
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  Write-Step "STOPPED_PROCESS:$Label pid=$ProcessId"
}

function Stop-PreviewProcesses {
  param([object]$InstanceData = $null)
  $record = $null
  if (Test-Path -LiteralPath $processFile) {
    try {
      $record = Get-Content -LiteralPath $processFile -Raw | ConvertFrom-Json
    } catch {
      $record = $null
    }
  }
  $webLauncherPid = if ($null -ne $record) { [int]$record.webLauncherPid } else { 0 }
  $workerLauncherPid = if ($null -ne $record) { [int]$record.workerLauncherPid } else { 0 }
  $webLog = Join-Path $InstanceRoot "web\web-instance.log"
  if (Test-Path -LiteralPath $webLog) {
    $webText = Get-Content -LiteralPath $webLog -Raw
    if ($webLauncherPid -le 0) {
      $match = [Regex]::Match($webText, "(?m)^launcherPid=(\d+)\s*$")
      if ($match.Success) { $webLauncherPid = [int]$match.Groups[1].Value }
    }
  }
  $workerLog = Join-Path $InstanceRoot "worker\worker-instance.log"
  if (Test-Path -LiteralPath $workerLog) {
    $workerText = Get-Content -LiteralPath $workerLog -Raw
    if ($workerLauncherPid -le 0) {
      $match = [Regex]::Match($workerText, "(?m)^launcherPid=(\d+)\s*$")
      if ($match.Success) { $workerLauncherPid = [int]$match.Groups[1].Value }
    }
  }
  if ($webLauncherPid -gt 0) {
    Stop-RecordedProcess `
      -ProcessId $webLauncherPid `
      -ExpectedCommandFragment "next" `
      -Label "web"
  }
  if ($workerLauncherPid -gt 0) {
    Stop-RecordedProcess `
      -ProcessId $workerLauncherPid `
      -ExpectedCommandFragment "worker" `
      -Label "worker"
  }
  if ($null -ne $InstanceData) {
    $port = [int]$InstanceData.webPort
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
      $listener = Get-ListeningConnection -Port $port
      if ($null -eq $listener) {
        break
      }
      Start-Sleep -Milliseconds 250
    }
  }
  if (Test-Path -LiteralPath $processFile) {
    Remove-Item -LiteralPath $processFile
  }
}

function Get-InstanceDirectories {
  return @{
    pgCluster = Join-Path $InstanceRoot "pg-cluster"
    pgData = Join-Path $InstanceRoot "pg-cluster\data"
    logs = $logsDir
    web = Join-Path $InstanceRoot "web"
    worker = Join-Path $InstanceRoot "worker"
    privateStorage = Join-Path $InstanceRoot "private-storage"
    screenshots = Join-Path $InstanceRoot "screenshots"
  }
}

function Initialize-IsolatedInstance {
  Write-Step "INITIALIZE_START root=$InstanceRoot dbPort=$DatabasePort webPort=$WebPort"

  foreach ($required in @($initDb, $pgCtl, $createDb, $psql, $pgIsReady)) {
    if (-not (Test-Path -LiteralPath $required)) {
      throw "POSTGRES_BINARY_NOT_FOUND:$required"
    }
  }
  if (-not (Test-Path -LiteralPath $runnerPath)) {
    throw "TRI_ROLE_RUNNER_NOT_FOUND:$runnerPath"
  }
  if (-not (Test-Path -LiteralPath $ops)) {
    throw "OPERATIONS_SQL_DIRECTORY_NOT_FOUND:$ops"
  }

  $existingListeners = @()
  foreach ($port in @($DatabasePort, $WebPort)) {
    $listener = Get-ListeningConnection -Port $port
    if ($null -ne $listener) {
      $existingListeners += $port
    }
  }
  if ($existingListeners.Count -gt 0) {
    throw ("ISOLATED_PORT_IN_USE:" + ($existingListeners -join ","))
  }
  if (Test-Path -LiteralPath $InstanceRoot) {
    $entries = @(Get-ChildItem -LiteralPath $InstanceRoot -Force -ErrorAction SilentlyContinue)
    if ($entries.Count -gt 0) {
      throw "INSTANCE_ROOT_NOT_EMPTY:$InstanceRoot"
    }
  }

  $dirs = Get-InstanceDirectories
  foreach ($dir in @(
    $InstanceRoot,
    $dirs.pgCluster,
    $dirs.logs,
    $dirs.web,
    $dirs.worker,
    $dirs.privateStorage,
    $dirs.screenshots
  )) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  "instance-created-by=old-building-mvp-preview-r1/start-preview.ps1" |
    Set-Content -LiteralPath $markerFile -Encoding ascii

  $suffix = [guid]::NewGuid().ToString("N").Substring(0, 8)
  $databaseName = "elevator_mvp_preview_$suffix"
  $workerQueueName = "gz-mvp-preview-$suffix"
  $marker = "MVP_PREVIEW_R1_" + [guid]::NewGuid().ToString("N").ToUpperInvariant()
  $baseUrl = "http://127.0.0.1:$WebPort"

  $ownerPassword = [guid]::NewGuid().ToString("N")
  $webPassword = [guid]::NewGuid().ToString("N")
  $workerPassword = [guid]::NewGuid().ToString("N")
  $maintenancePassword = [guid]::NewGuid().ToString("N")
  $pgbossPassword = [guid]::NewGuid().ToString("N")
  $betterAuthSecret =
    "old-building-mvp-preview-better-auth-" +
    [guid]::NewGuid().ToString("N")
  $claimKeyId = "old-building-mvp-preview-$suffix"
  $claimSecretHex =
    ([guid]::NewGuid().ToString("N") +
      [guid]::NewGuid().ToString("N")).ToLowerInvariant()
  $contractEvidenceHash = (
    [System.Security.Cryptography.SHA256]::Create().ComputeHash(
      [Text.Encoding]::UTF8.GetBytes("old-building-mvp-preview-contract-$suffix")
    ) |
      ForEach-Object { $_.ToString("x2") }
  ) -join ""

  $adminUsername = "mvp_preview_admin_$suffix"
  $adminPassword = [guid]::NewGuid().ToString("N")
  $customerUsername = "mvp_preview_customer_$suffix"
  $customerPassword = [guid]::NewGuid().ToString("N")
  $salesUsername = "mvp_preview_sales_$suffix"
  $salesPassword = [guid]::NewGuid().ToString("N")
  $otherSalesUsername = "mvp_preview_sales_other_$suffix"
  $otherSalesPassword = [guid]::NewGuid().ToString("N")
  $reviewerUsername = "mvp_preview_reviewer_$suffix"
  $reviewerPassword = [guid]::NewGuid().ToString("N")

  $ownerUrl =
    "postgresql://elevator_migration_login_v2:$ownerPassword@127.0.0.1:$DatabasePort/$databaseName`?schema=public"
  $webUrl =
    "postgresql://elevator_web_login_v2:$webPassword@127.0.0.1:$DatabasePort/$databaseName`?schema=public"
  $workerUrl =
    "postgresql://elevator_worker_login_v2:$workerPassword@127.0.0.1:$DatabasePort/$databaseName`?schema=public"
  $maintenanceUrl =
    "postgresql://elevator_maintenance_login_v2:$maintenancePassword@127.0.0.1:$DatabasePort/$databaseName`?schema=public"

  Write-Step "INITDB"
  Invoke-Logged `
    -FilePath $initDb `
    -Arguments @(
      "-D", $dirs.pgData,
      "-U", "postgres",
      "--auth=trust",
      "--encoding=UTF8",
      "--no-locale"
    ) `
    -LogPath (Join-Path $logsDir "01-initdb.log")

  Write-Step "POSTGRES_START"
  Start-IsolatedPostgres `
    -DataDir $dirs.pgData `
    -Port $DatabasePort `
    -LogPath (Join-Path $InstanceRoot "postgresql-$DatabasePort.log")

  Write-Step "ROLES_AND_DATABASE"
  Invoke-PsqlFile `
    -Database "postgres" `
    -File (Join-Path $ops "02-roles.sql") `
    -LogName "02-roles.log"

  Invoke-Logged `
    -FilePath $createDb `
    -Arguments @(
      "-h", "127.0.0.1",
      "-p", [string]$DatabasePort,
      "-U", "postgres",
      "-O", "elevator_owner",
      "-E", "UTF8",
      "-T", "template0",
      $databaseName
    ) `
    -LogPath (Join-Path $logsDir "03-create-database.log")

  Invoke-PsqlScript `
    -Database $databaseName `
    -ScriptText 'ALTER SCHEMA public OWNER TO "elevator_owner";' `
    -ScriptName "04-schema-owner.sql" `
    -LogName "04-schema-owner.log"

  Invoke-PsqlFile `
    -Database $databaseName `
    -File (Join-Path $ops "03-login-role-bindings.sql") `
    -LogName "05-login-role-bindings.log"

  $rolePasswordsSql = @"
ALTER ROLE "elevator_migration_login_v2" LOGIN PASSWORD '$ownerPassword';
ALTER ROLE "elevator_web_login_v2" PASSWORD '$webPassword';
ALTER ROLE "elevator_worker_login_v2" PASSWORD '$workerPassword';
ALTER ROLE "elevator_maintenance_login_v2" PASSWORD '$maintenancePassword';
"@
  Invoke-PsqlScript `
    -Database "postgres" `
    -ScriptText $rolePasswordsSql `
    -ScriptName "06-role-passwords.sql" `
    -LogName "06-role-passwords.log"

  Write-Step "MIGRATIONS"
  $env:DATABASE_URL = $ownerUrl
  $env:NODE_ENV = "test"
  $env:PGBOSS_MANAGED_EXTERNALLY = "true"
  Invoke-Logged `
    -FilePath "pnpm.cmd" `
    -Arguments @(
      "exec", "prisma", "validate",
      "--schema", "prisma/schema.prisma"
    ) `
    -LogPath (Join-Path $logsDir "07-prisma-validate.log")
  Invoke-Logged `
    -FilePath "pnpm.cmd" `
    -Arguments @(
      "exec", "prisma", "migrate", "deploy",
      "--schema", "prisma/schema.prisma"
    ) `
    -LogPath (Join-Path $logsDir "08-migrate-deploy.log")
  Invoke-Logged `
    -FilePath "pnpm.cmd" `
    -Arguments @(
      "exec", "prisma", "migrate", "status",
      "--schema", "prisma/schema.prisma"
    ) `
    -LogPath (Join-Path $logsDir "09-migrate-status.log")
  Invoke-PsqlFile `
    -Database $databaseName `
    -File (Join-Path $ops "02b-database-ownership-post-migration.sql") `
    -LogName "10-ownership-after-migrations.log" `
    -Variables @(
      "expected_database=$databaseName",
      "expected_migration_count=35"
    )

  Write-Step "SYNTHETIC_SEED"
  $env:DEV_ADMIN_USERNAME = $adminUsername
  $env:DEV_ADMIN_PASSWORD = $adminPassword
  $env:DEV_ADMIN_NAME = "DEMO_MOCK Preview Administrator"
  $env:DEMO_CUSTOMER_USERNAME = $customerUsername
  $env:DEMO_CUSTOMER_PASSWORD = $customerPassword
  $env:DEMO_CUSTOMER_NAME = "DEMO_MOCK Preview Customer"
  $env:DEMO_SALES_USERNAME = $salesUsername
  $env:DEMO_SALES_PASSWORD = $salesPassword
  $env:DEMO_SALES_NAME = "DEMO_MOCK Preview Sales"
  $env:DEMO_SALES_OTHER_USERNAME = $otherSalesUsername
  $env:DEMO_SALES_OTHER_PASSWORD = $otherSalesPassword
  $env:DEMO_SALES_OTHER_NAME = "DEMO_MOCK Preview Other Sales"
  $env:DEMO_QUOTE_REVIEWER_USERNAME = $reviewerUsername
  $env:DEMO_QUOTE_REVIEWER_PASSWORD = $reviewerPassword
  $env:DEMO_QUOTE_REVIEWER_NAME = "DEMO_MOCK Preview Reviewer"
  $env:BETTER_AUTH_SECRET = $betterAuthSecret
  $env:BETTER_AUTH_URL = $baseUrl
  $env:APP_BASE_URL = $baseUrl

  Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
    "--filter", "@elevator/web", "db:seed"
  ) -LogPath (Join-Path $logsDir "11-seed-admin.log")
  Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
    "--filter", "@elevator/web", "db:seed:mvp-roles"
  ) -LogPath (Join-Path $logsDir "12-seed-mvp-roles.log")
  Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
    "--filter", "@elevator/web", "db:seed:permissions"
  ) -LogPath (Join-Path $logsDir "13-seed-permissions.log")
  Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
    "--filter", "@elevator/web", "exec", "tsx",
    "scripts/seed-sales-handoff-review-demo.ts"
  ) -LogPath (Join-Path $logsDir "14-seed-demo-users.log")
  $env:DEMO_CATALOG_ADMIN_USERNAME = $adminUsername
  $env:DEMO_CATALOG_INIT_CONFIRM = "INITIALIZE_DEMO_CATALOG"
  Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
    "--filter", "@elevator/web", "demo:catalog:initialize"
  ) -LogPath (Join-Path $logsDir "15-seed-demo-catalog.log")

  $markerSql = @"
INSERT INTO "system_metadata" ("id", "key", "value", "updated_at")
VALUES ('isolated-marker', 'test_database_marker', to_jsonb('$marker'::text), NOW())
ON CONFLICT ("key") DO UPDATE SET
  "value" = EXCLUDED."value",
  "updated_at" = EXCLUDED."updated_at";
"@
  Invoke-PsqlScript `
    -Database $databaseName `
    -ScriptText $markerSql `
    -ScriptName "16-isolation-marker.sql" `
    -LogName "16-isolation-marker.log"

  Write-Step "SECURITY_AND_CONTROLLED_SQL"
  $securityFiles = @(
    "03-security-support.sql",
    "03-security-functions.sql",
    "04-command-functions.sql",
    "05-context-guards.sql",
    "06-acl-signature-closure.sql",
    "09-formal-runtime-acl.sql"
  )
  $securityCounter = 20
  foreach ($file in $securityFiles) {
    Invoke-PsqlFile `
      -Database $databaseName `
      -File (Join-Path $ops $file) `
      -LogName ("{0:D2}-{1}.log" -f $securityCounter, ($file -replace '\.sql$', ''))
    $securityCounter++
  }

  Invoke-PsqlFile `
    -Database $databaseName `
    -File (Join-Path $ops "11a-pgboss-pre-bootstrap-verification.sql") `
    -LogName "26a-pgboss-pre-bootstrap-verification.log"

  $installerWindowOpen = $false
  try {
    $installerLoginSql = @"
ALTER ROLE "elevator_pgboss_installer_login_v2" LOGIN PASSWORD '$pgbossPassword';
"@
    Invoke-PsqlScript `
      -Database "postgres" `
      -ScriptText $installerLoginSql `
      -ScriptName "26b-pgboss-installer-login.sql" `
      -LogName "26b-pgboss-installer-login.log"
    $installerWindowOpen = $true
    $pgbossInstallerUrl =
      "postgresql://elevator_pgboss_installer_login_v2:$pgbossPassword@127.0.0.1:$DatabasePort/$databaseName`?schema=public"
    $pgbossInstallerPsqlUrl =
      "postgresql://elevator_pgboss_installer_login_v2:$pgbossPassword@127.0.0.1:$DatabasePort/$databaseName"
    $env:PGBOSS_INSTALL_DATABASE_URL = $pgbossInstallerUrl
    $env:WORKER_QUEUE_NAME = $workerQueueName
    Invoke-Logged -FilePath "pnpm.cmd" -Arguments @(
      "--filter", "@elevator/worker", "db:bootstrap:pgboss"
    ) -LogPath (Join-Path $logsDir "26c-pgboss-bootstrap.log")
    Invoke-Logged -FilePath $psql -Arguments @(
      "--dbname", $pgbossInstallerPsqlUrl,
      "-X",
      "-v", "ON_ERROR_STOP=1",
      "-v", "expected_session_role=elevator_pgboss_installer_login_v2",
      "-v", "expected_runtime_role=elevator_pgboss_owner",
      "-f", (Join-Path $ops "10-runtime-identity-verification.sql")
    ) -LogPath (Join-Path $logsDir "26d-pgboss-installer-identity.log")
  } finally {
    if ($installerWindowOpen) {
      $closeInstallerSql = @'
ALTER ROLE "elevator_pgboss_installer_login_v2" NOLOGIN PASSWORD NULL;
'@
      Invoke-PsqlScript `
        -Database "postgres" `
        -ScriptText $closeInstallerSql `
        -ScriptName "26e-pgboss-installer-close.sql" `
        -LogName "26e-pgboss-installer-close.log"
    }
  }

  Invoke-PsqlFile `
    -Database $databaseName `
    -File (Join-Path $ops "09-formal-runtime-acl.sql") `
    -LogName "27-pgboss-post-bootstrap-runtime-acl.log"
  Invoke-PsqlFile `
    -Database $databaseName `
    -File (Join-Path $ops "11b-pgboss-post-bootstrap-verification.sql") `
    -LogName "28-pgboss-post-bootstrap-verification.log"

  $contractWrapper = @"
SET sales_handoff.contract_evidence_sha256 = '$contractEvidenceHash';
\i '$opsForward/07-contract.sql'
"@
  Invoke-PsqlScript `
    -Database $databaseName `
    -ScriptText $contractWrapper `
    -ScriptName "30-contract-wrapper.sql" `
    -LogName "30-contract.log"

  $candidateFiles = @(
    "12-sales-assignment-command-candidate.sql",
    "16-sales-quote-command-candidate.sql",
    "18-customer-quote-publication-candidate.sql",
    "20-customer-quote-response-candidate.sql",
    "22-sales-quote-response-followup-candidate.sql",
    "24-survey-appointment-candidate.sql",
    "26-survey-attendance-candidate.sql",
    "28-survey-attendance-checklist-candidate.sql",
    "30-survey-document-review-candidate.sql",
    "32-project-reviewer-assignment-candidate.sql",
    "34-sales-handoff-review-summary-candidate.sql",
    "36-sales-quote-response-context-identity-fix.sql",
    "38-customer-quote-adjustment-response-candidate.sql",
    "39-sales-quote-adjustment-revision-candidate.sql",
    "40-sales-quote-adjustment-revision-verification.sql"
  )
  $candidateCounter = 31
  foreach ($file in $candidateFiles) {
    Invoke-PsqlFile `
      -Database $databaseName `
      -File (Join-Path $ops $file) `
      -LogName ("{0:D2}-{1}.log" -f $candidateCounter, ($file -replace '\.sql$', ''))
    $candidateCounter++
  }

  $claimKeySql = @"
INSERT INTO sales_security.actor_hmac_key
  (key_id, secret, not_before, not_after)
VALUES
  ('$claimKeyId', decode('$claimSecretHex', 'hex'),
   NOW() - interval '1 hour', NOW() + interval '30 days')
ON CONFLICT (key_id) DO UPDATE SET
  secret = EXCLUDED.secret,
  not_before = EXCLUDED.not_before,
  not_after = EXCLUDED.not_after,
  revoked_at = NULL;
"@
  Invoke-PsqlScript `
    -Database $databaseName `
    -ScriptText $claimKeySql `
    -ScriptName "45-claim-key.sql" `
    -LogName "45-claim-key.log"

  $runnerEnvPath = Join-Path $InstanceRoot "runner-env.local"
  @(
    "DATABASE_URL=$webUrl",
    "MAINTENANCE_DATABASE_URL=$maintenanceUrl",
    "PGBOSS_INSTALL_DATABASE_URL=$maintenanceUrl",
    "BETTER_AUTH_SECRET=$betterAuthSecret",
    "DEV_ADMIN_USERNAME=$adminUsername",
    "DEV_ADMIN_PASSWORD=$adminPassword",
    "DEMO_CUSTOMER_USERNAME=$customerUsername",
    "DEMO_CUSTOMER_PASSWORD=$customerPassword",
    "DEMO_SALES_USERNAME=$salesUsername",
    "DEMO_SALES_PASSWORD=$salesPassword",
    "DEMO_SALES_OTHER_USERNAME=$otherSalesUsername",
    "DEMO_SALES_OTHER_PASSWORD=$otherSalesPassword",
    "DEMO_QUOTE_REVIEWER_USERNAME=$reviewerUsername",
    "DEMO_QUOTE_REVIEWER_PASSWORD=$reviewerPassword",
    "SALES_HANDOFF_COMMAND_MODE=required",
    "SALES_HANDOFF_CLAIM_KEY_ID=$claimKeyId",
    "SALES_HANDOFF_CLAIM_SECRET_HEX=$claimSecretHex",
    "PGBOSS_MANAGED_EXTERNALLY=true",
    "WORKER_QUEUE_NAME=$workerQueueName",
    "LOG_LEVEL=info",
    "NEXT_TELEMETRY_DISABLED=1"
  ) | Set-Content -LiteralPath $runnerEnvPath -Encoding ascii

  $instanceData = @{
    host = "127.0.0.1"
    databasePort = $DatabasePort
    webPort = $WebPort
    database = $databaseName
    marker = $marker
    baseUrl = $baseUrl
    ownerDatabaseUrl = $ownerUrl
    webDatabaseUrl = $webUrl
    workerDatabaseUrl = $workerUrl
    maintenanceDatabaseUrl = $maintenanceUrl
    workerQueueName = $workerQueueName
    runnerEnvFile = $runnerEnvPath
    instanceRoot = $InstanceRoot
    privateStorageRoot = $dirs.privateStorage
    screenshotDir = $dirs.screenshots
    webLogDir = $dirs.web
    workerLogDir = $dirs.worker
    accounts = @{
      admin = @{
        role = "SYSTEM_ADMIN"
        username = $adminUsername
        password = $adminPassword
      }
      customer = @{
        role = "CUSTOMER_ACCOUNT"
        username = $customerUsername
        password = $customerPassword
      }
      sales = @{
        role = "ASSIGNED_SALES"
        username = $salesUsername
        password = $salesPassword
      }
      otherSales = @{
        role = "SALES_NO_PROJECT_ACCESS"
        username = $otherSalesUsername
        password = $otherSalesPassword
      }
      reviewer = @{
        role = "PROJECT_REVIEWER_ASSIGNABLE"
        username = $reviewerUsername
        password = $reviewerPassword
      }
    }
    createdAt = (Get-Date).ToUniversalTime().ToString("o")
  }
  $instanceData |
    ConvertTo-Json -Depth 8 |
    Set-Content -LiteralPath $instanceFile -Encoding utf8

  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:PGBOSS_INSTALL_DATABASE_URL -ErrorAction SilentlyContinue
  Write-Step "INITIALIZE_DONE database=$databaseName marker=$marker"
}

function Get-AcceptanceTestFiles {
  return @(
    "tests/e2e-external/requirement-missing-basis-guangzhou.spec.ts",
    "tests/e2e-external/old-building-screening-comparison.spec.ts",
    "tests/e2e-external/old-building-screening-survey-r1.spec.ts",
    "tests/e2e-external/old-building-requirement-survey-closure-r1.spec.ts",
    "tests/e2e-external/admin-first-sales-assignment.spec.ts",
    "tests/e2e-external/quote-adjustment-revision-r1.spec.ts",
    "tests/e2e-external/quote-adjustment-stale-response-r1.spec.ts",
    "tests/e2e-external/old-building-mvp-preview-smoke.spec.ts"
  )
}

function Start-PreviewRunner {
  param(
    [object]$InstanceData,
    [bool]$RunAcceptance
  )
  $webLogDir = [string]$InstanceData.webLogDir
  $workerLogDir = [string]$InstanceData.workerLogDir
  New-Item -ItemType Directory -Path $webLogDir -Force | Out-Null
  New-Item -ItemType Directory -Path $workerLogDir -Force | Out-Null

  $testFiles = if ($RunAcceptance) {
    @(Get-AcceptanceTestFiles)
  } else {
    @("tests/e2e-external/old-building-mvp-preview-smoke.spec.ts")
  }
  $fileArgs = @()
  foreach ($testFile in $testFiles) {
    $fileArgs += (Quote-PsLiteral $testFile)
  }
  $testArrayExpression = "@(" + ($fileArgs -join ",") + ")"

  $expectedWeb = [string]$InstanceData.webDatabaseUrl
  $expectedWorker = [string]$InstanceData.workerDatabaseUrl
  $runStamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $launchLines = @(
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ErrorActionPreference = "Stop"',
    ("& " + (Quote-PsLiteral $runnerPath) + " ``"),
    ("  -EnvFile " + (Quote-PsLiteral ([string]$InstanceData.runnerEnvFile)) + " ``"),
    ("  -OwnerDatabaseUrl " + (Quote-PsLiteral ([string]$InstanceData.ownerDatabaseUrl)) + " ``"),
    ("  -WebDatabaseOverrideUrl " + (Quote-PsLiteral $expectedWeb) + " ``"),
    ("  -WorkerDatabaseUrl " + (Quote-PsLiteral $expectedWorker) + " ``"),
    ("  -WorkerQueueName " + (Quote-PsLiteral ([string]$InstanceData.workerQueueName)) + " ``"),
    ("  -ExpectedDatabaseName " + (Quote-PsLiteral ([string]$InstanceData.database)) + " ``"),
    ("  -IsolationMarker " + (Quote-PsLiteral ([string]$InstanceData.marker)) + " ``"),
    ("  -BaseUrl " + (Quote-PsLiteral ([string]$InstanceData.baseUrl)) + " ``"),
    ("  -PrivateStorageRoot " + (Quote-PsLiteral ([string]$InstanceData.privateStorageRoot)) + " ``"),
    ("  -ScreenshotDir " + (Quote-PsLiteral ([string]$InstanceData.screenshotDir)) + " ``"),
    ("  -WebLogDir " + (Quote-PsLiteral $webLogDir) + " ``"),
    ("  -WorkerLogDir " + (Quote-PsLiteral $workerLogDir) + " ``"),
    ("  -ReleaseOutputDir " + (Quote-PsLiteral (".p13-releases/old-building-mvp-preview-" + [string]$InstanceData.webPort + "-" + $runStamp)) + " ``"),
    ("  -PlaywrightOutputDir " + (Quote-PsLiteral (Join-Path $InstanceRoot ("playwright-" + $runStamp))) + " ``"),
    ("  -TestFile " + $testArrayExpression + " ``"),
    "  -StartWorker -KeepWebRunning -KeepWorkerRunning",
    "exit $LASTEXITCODE"
  )
  $launchScript = Join-Path $InstanceRoot "launch-runner.local.ps1"
  $launchLines | Set-Content -LiteralPath $launchScript -Encoding utf8

  $runnerLog = Join-Path $logsDir ("runner-" + $runStamp + ".log")
  $savedEnv = @{}
  $envKeys = @(
    "MALWARE_SCANNER_ENGINE",
    "MALWARE_SCANNER_COMMAND",
    "MALWARE_SCANNER_ARGS_JSON",
    "MALWARE_SCANNER_HIT_EXIT_CODES",
    "MALWARE_SCANNER_TIMEOUT_MS",
    "E2E_QUOTE_REVIEWER_USERNAME",
    "E2E_QUOTE_REVIEWER_PASSWORD",
    "FORCE_COLOR",
    "NO_COLOR"
  )
  foreach ($key in $envKeys) {
    $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
  }
  $env:MALWARE_SCANNER_ENGINE = "COMMAND"
  $env:MALWARE_SCANNER_COMMAND = "cmd.exe"
  $env:MALWARE_SCANNER_ARGS_JSON = '["/d","/c","exit","0","{file}"]'
  $env:MALWARE_SCANNER_HIT_EXIT_CODES = "1"
  $env:MALWARE_SCANNER_TIMEOUT_MS = "15000"
  $env:E2E_QUOTE_REVIEWER_USERNAME = [string]$InstanceData.accounts.reviewer.username
  $env:E2E_QUOTE_REVIEWER_PASSWORD = [string]$InstanceData.accounts.reviewer.password
  Remove-Item Env:FORCE_COLOR -ErrorAction SilentlyContinue
  Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue

  try {
    Write-Step ("RUNNER_START acceptance=" + $RunAcceptance + " tests=" + $testFiles.Count)
    $pwshCommand = Get-Command pwsh.exe -ErrorAction SilentlyContinue
    $runnerShell = if ($null -ne $pwshCommand) {
      $pwshCommand.Source
    } else {
      (Get-Command powershell.exe -ErrorAction Stop).Source
    }
    $argumentString =
      '-NoProfile -ExecutionPolicy Bypass -File "' +
      $launchScript.Replace('"', '\"') +
      '"'
    $processStart = New-Object System.Diagnostics.ProcessStartInfo
    $processStart.FileName = $runnerShell
    $processStart.Arguments = $argumentString
    $processStart.WorkingDirectory = $repoRoot
    $processStart.UseShellExecute = $false
    $processStart.CreateNoWindow = $true
    $childProcess = [System.Diagnostics.Process]::Start($processStart)
    $childProcess.WaitForExit()
    $exitCode = $childProcess.ExitCode
    $sourcePlaywrightLog = Join-Path $webLogDir "playwright.log"
    if (Test-Path -LiteralPath $sourcePlaywrightLog) {
      Copy-Item -LiteralPath $sourcePlaywrightLog -Destination $runnerLog -Force
    }
    Write-Step ("RUNNER_EXIT_CODE=" + $exitCode + " log=" + $runnerLog)
    if ($exitCode -ne 0) {
      throw "PREVIEW_RUNNER_FAILED:exit=$exitCode log=$runnerLog"
    }
  } finally {
    foreach ($key in $envKeys) {
      [Environment]::SetEnvironmentVariable($key, $savedEnv[$key], "Process")
    }
    if (Test-Path -LiteralPath $launchScript) {
      Remove-Item -LiteralPath $launchScript
    }
  }

  $webInstanceLog = Join-Path $webLogDir "web-instance.log"
  $workerInstanceLog = Join-Path $workerLogDir "worker-instance.log"
  if (-not (Test-Path -LiteralPath $webInstanceLog)) {
    throw "WEB_INSTANCE_LOG_MISSING:$webInstanceLog"
  }
  if (-not (Test-Path -LiteralPath $workerInstanceLog)) {
    throw "WORKER_INSTANCE_LOG_MISSING:$workerInstanceLog"
  }
  $webText = Get-Content -LiteralPath $webInstanceLog -Raw
  $workerText = Get-Content -LiteralPath $workerInstanceLog -Raw
  $webLauncherMatch = [Regex]::Match($webText, "(?m)^launcherPid=(\d+)\s*$")
  $webListenerMatch = [Regex]::Match($webText, "(?m)^listenerPid=(\d+)\s*$")
  $workerLauncherMatch = [Regex]::Match($workerText, "(?m)^launcherPid=(\d+)\s*$")
  if (-not $webLauncherMatch.Success -or -not $webListenerMatch.Success -or -not $workerLauncherMatch.Success) {
    throw "PREVIEW_PROCESS_ID_NOT_FOUND"
  }
  if (-not (Test-WebHealth -BaseUrl ([string]$InstanceData.baseUrl))) {
    throw "PREVIEW_WEB_HEALTH_FAILED"
  }
  $processData = @{
    baseUrl = [string]$InstanceData.baseUrl
    webLauncherPid = [int]$webLauncherMatch.Groups[1].Value
    webListenerPid = [int]$webListenerMatch.Groups[1].Value
    workerLauncherPid = [int]$workerLauncherMatch.Groups[1].Value
    acceptance = $RunAcceptance
    startedAt = (Get-Date).ToUniversalTime().ToString("o")
    runnerLog = $runnerLog
  }
  $processData |
    ConvertTo-Json -Depth 5 |
    Set-Content -LiteralPath $processFile -Encoding utf8
}

function Write-PreviewSummary {
  param([object]$InstanceData)
  Write-Output "PREVIEW_READY=true"
  Write-Output ("BASE_URL=" + [string]$InstanceData.baseUrl)
  Write-Output ("DATABASE=" + [string]$InstanceData.database)
  Write-Output ("DATABASE_PORT=" + [string]$InstanceData.databasePort)
  Write-Output ("WEB_PORT=" + [string]$InstanceData.webPort)
  Write-Output ("MARKER=" + [string]$InstanceData.marker)
  Write-Output ("WORKER_QUEUE=" + [string]$InstanceData.workerQueueName)
  Write-Output ("INSTANCE_ROOT=" + [string]$InstanceData.instanceRoot)
  Write-Output ("ACCOUNTS_FILE=" + $instanceFile)
  Write-Output ("WEB_LOG_DIR=" + [string]$InstanceData.webLogDir)
  Write-Output ("WORKER_LOG_DIR=" + [string]$InstanceData.workerLogDir)
  Write-Output ("STOP_COMMAND=powershell -NoProfile -ExecutionPolicy Bypass -File `"" + $PSCommandPath + "`" -Action Stop -InstanceRoot `"" + [string]$InstanceData.instanceRoot + "`"")
  Write-Output ("CLEANUP_COMMAND=powershell -NoProfile -ExecutionPolicy Bypass -File `"" + $PSCommandPath + "`" -Action Cleanup -InstanceRoot `"" + [string]$InstanceData.instanceRoot + "`"")
}

function Show-Status {
  if (-not (Test-Path -LiteralPath $instanceFile)) {
    Write-Output "INSTANCE_READY=false"
    Write-Output ("INSTANCE_ROOT=" + $InstanceRoot)
    return
  }
  $instanceData = Read-InstanceData
  $pgReady = Test-PostgresReady -Port ([int]$instanceData.databasePort)
  $webReady = Test-WebHealth -BaseUrl ([string]$instanceData.baseUrl)
  Write-Output "INSTANCE_READY=true"
  Write-Output ("BASE_URL=" + [string]$instanceData.baseUrl)
  Write-Output ("DATABASE=" + [string]$instanceData.database)
  Write-Output ("MARKER=" + [string]$instanceData.marker)
  Write-Output ("DATABASE_PORT=" + [string]$instanceData.databasePort)
  Write-Output ("WEB_PORT=" + [string]$instanceData.webPort)
  Write-Output ("POSTGRES_READY=" + $pgReady)
  Write-Output ("WEB_READY=" + $webReady)
  Write-Output ("ACCOUNTS_FILE=" + $instanceFile)
  if (Test-Path -LiteralPath $processFile) {
    $processData = Get-Content -LiteralPath $processFile -Raw | ConvertFrom-Json
    Write-Output ("WEB_LAUNCHER_PID=" + [string]$processData.webLauncherPid)
    Write-Output ("WORKER_LAUNCHER_PID=" + [string]$processData.workerLauncherPid)
  }
}

if ($Action -eq "Start") {
  Assert-PortsAllowed -DbPort $DatabasePort -HttpPort $WebPort
  $wasFresh = -not (Test-Path -LiteralPath $instanceFile)
  if ($wasFresh) {
    Initialize-IsolatedInstance
  } else {
    if ($Acceptance) {
      throw "ACCEPTANCE_REQUIRES_FRESH_INSTANCE:run -Action Cleanup first"
    }
  }
  $instanceData = Read-InstanceData
  if ([int]$instanceData.databasePort -ne $DatabasePort -or [int]$instanceData.webPort -ne $WebPort) {
    throw "INSTANCE_PORT_MISMATCH"
  }
  if (Test-WebHealth -BaseUrl ([string]$instanceData.baseUrl)) {
    Write-Step "PREVIEW_ALREADY_RUNNING"
    Write-PreviewSummary -InstanceData $instanceData
    return
  }
  Start-IsolatedPostgres `
    -DataDir (Join-Path $InstanceRoot "pg-cluster\data") `
    -Port $DatabasePort `
    -LogPath (Join-Path $InstanceRoot "postgresql-$DatabasePort.log")
  try {
    Start-PreviewRunner -InstanceData $instanceData -RunAcceptance ([bool]$Acceptance)
  } catch {
    Stop-PreviewProcesses -InstanceData $instanceData
    throw
  }
  Write-PreviewSummary -InstanceData $instanceData
  return
}

if ($Action -eq "Status") {
  Show-Status
  return
}

if ($Action -eq "Stop" -or $Action -eq "Cleanup") {
  if (-not (Test-Path -LiteralPath $InstanceRoot)) {
    Write-Output "INSTANCE_EXISTS=false"
    return
  }
  $instanceData = Read-InstanceData
  if ($null -ne $instanceData) {
    Stop-PreviewProcesses -InstanceData $instanceData
    Stop-IsolatedPostgres `
      -DataDir (Join-Path $InstanceRoot "pg-cluster\data") `
      -Port ([int]$instanceData.databasePort)
  } else {
    Stop-PreviewProcesses
    $pgData = Join-Path $InstanceRoot "pg-cluster\data"
    $pgPort = Get-PostgresPortFromData -DataDir $pgData
    if ($pgPort -le 0) {
      $pgPort = $DatabasePort
    }
    Stop-IsolatedPostgres -DataDir $pgData -Port $pgPort
  }
  if ($Action -eq "Stop") {
    Write-Output "PREVIEW_STOPPED=true"
    Write-Output ("INSTANCE_ROOT=" + $InstanceRoot)
    return
  }

  $leaf = Split-Path -Leaf $InstanceRoot
  if ($leaf -notmatch "^old-building-mvp-preview") {
    throw "REFUSING_CLEANUP_OUTSIDE_PREVIEW_ROOT:$InstanceRoot"
  }
  if (-not (Test-Path -LiteralPath $markerFile)) {
    throw "REFUSING_CLEANUP_WITHOUT_MARKER:$InstanceRoot"
  }
  $resolvedRoot = (Resolve-Path -LiteralPath $InstanceRoot).Path
  $rootOfRoot = [IO.Path]::GetPathRoot($resolvedRoot)
  if ($resolvedRoot -eq $rootOfRoot) {
    throw "REFUSING_CLEANUP_ROOT_PATH"
  }
  Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
  Write-Output "PREVIEW_CLEANED=true"
  Write-Output ("REMOVED_INSTANCE_ROOT=" + $resolvedRoot)
}
