param(
  [string]$PsqlPath = 'C:\Program Files\PostgreSQL\18\bin\psql.exe',
  [string]$HostName = '127.0.0.1',
  [int]$Port = 5432,
  [string]$AdminUser = 'postgres',
  [string]$AdminDatabase = 'elevator_advisor_p13_validation',
  [string]$EvidenceDirectory = (Join-Path $PSScriptRoot 'evidence'),
  [switch]$KeepDatabase
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $PsqlPath)) {
  throw "psql not found: $PsqlPath"
}
if ([string]::IsNullOrWhiteSpace($env:PGPASSWORD)) {
  throw 'PGPASSWORD must be supplied through the local process environment.'
}

$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$databaseName = "elevator_sales_handoff_review_r2_$suffix"
$evidenceRoot = [System.IO.Path]::GetFullPath($EvidenceDirectory)
New-Item -ItemType Directory -Force -Path $evidenceRoot | Out-Null

$summaryPath = Join-Path $evidenceRoot 'summary.json'
$startedAt = [DateTimeOffset]::UtcNow
$createdDatabase = $false
$testsPassed = $false

function Write-NormalizedLog {
  param(
    [AllowEmptyCollection()]
    [object[]]$Lines,
    [string]$Path
  )

  $normalized = @(
    $Lines |
      ForEach-Object {
        ([string]$_).TrimEnd()
      }
  )
  $normalized | Set-Content -Encoding utf8 $Path
  $normalized
}

function Invoke-PsqlFile {
  param(
    [string]$Database,
    [string]$SqlFile,
    [string]$LogFile
  )

  $output = & $PsqlPath `
    -w -X `
    -h $HostName -p $Port -U $AdminUser -d $Database `
    -v ON_ERROR_STOP=1 `
    -f $SqlFile 2>&1
  $exitCode = $LASTEXITCODE
  Write-NormalizedLog -Lines $output -Path $LogFile
  if ($exitCode -ne 0) {
    throw "psql failed with exit $exitCode for $SqlFile"
  }
}

function Invoke-PsqlCommand {
  param(
    [string]$Database,
    [string]$Sql,
    [string]$LogFile
  )

  $output = & $PsqlPath `
    -w -X `
    -h $HostName -p $Port -U $AdminUser -d $Database `
    -v ON_ERROR_STOP=1 `
    -c $Sql 2>&1
  $exitCode = $LASTEXITCODE
  Write-NormalizedLog -Lines $output -Path $LogFile
  if ($exitCode -ne 0) {
    throw "psql failed with exit $exitCode"
  }
}

try {
  Invoke-PsqlCommand `
    -Database $AdminDatabase `
    -Sql "CREATE DATABASE `"$databaseName`";" `
    -LogFile (Join-Path $evidenceRoot 'database-create.log')
  $createdDatabase = $true

  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-setup.sql') `
    -LogFile (Join-Path $evidenceRoot 'verification-setup.log')
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'candidate.sql') `
    -LogFile (Join-Path $evidenceRoot 'candidate-install.log')
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-functions.sql') `
    -LogFile (Join-Path $evidenceRoot 'verification-functions.log')
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-constraints.sql') `
    -LogFile (Join-Path $evidenceRoot 'constraints.log')
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-replay.sql') `
    -LogFile (Join-Path $evidenceRoot 'replay.log')
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-concurrency-preview.sql') `
    -LogFile (Join-Path $evidenceRoot 'concurrency-preview.log')

  $reviewStdout = Join-Path $evidenceRoot 'concurrency-review.stdout.log'
  $reviewStderr = Join-Path $evidenceRoot 'concurrency-review.stderr.log'
  $submitLog = Join-Path $evidenceRoot 'concurrency-submit.log'
  $reviewProcess = Start-Process `
    -FilePath $PsqlPath `
    -ArgumentList @(
      '-w', '-X',
      '-h', $HostName,
      '-p', $Port,
      '-U', $AdminUser,
      '-d', $databaseName,
      '-v', 'ON_ERROR_STOP=1',
      '-f', (Join-Path $PSScriptRoot 'verification-concurrency-review.sql')
    ) `
    -WindowStyle Hidden `
    -PassThru `
    -RedirectStandardOutput $reviewStdout `
    -RedirectStandardError $reviewStderr

  Start-Sleep -Milliseconds 1500
  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-concurrency-submit.sql') `
    -LogFile $submitLog
  $reviewProcess.WaitForExit()
  $reviewProcess.Refresh()
  if ($reviewProcess.ExitCode -ne 0) {
    throw "concurrent review process failed with exit $($reviewProcess.ExitCode)"
  }

  Write-NormalizedLog `
    -Lines (Get-Content -LiteralPath $reviewStdout) `
    -Path $reviewStdout | Out-Null
  Write-NormalizedLog `
    -Lines (Get-Content -LiteralPath $reviewStderr) `
    -Path $reviewStderr | Out-Null

  $combinedConcurrency = Join-Path $evidenceRoot 'concurrency.log'
  Write-NormalizedLog -Path $combinedConcurrency -Lines @(
    '=== Connection B: review transaction ==='
    (Get-Content -LiteralPath $reviewStdout)
    (Get-Content -LiteralPath $reviewStderr)
    '=== Connection A: handoff snapshot submit ==='
    (Get-Content -LiteralPath $submitLog)
  ) | Out-Null

  Invoke-PsqlFile `
    -Database $databaseName `
    -SqlFile (Join-Path $PSScriptRoot 'verification-concurrency-assert.sql') `
    -LogFile (Join-Path $evidenceRoot 'concurrency-assert.log')

  Invoke-PsqlCommand `
    -Database $databaseName `
    -Sql @'
SELECT
  conrelid::regclass::text AS relation,
  conname,
  contype,
  pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid IN (
  'public.sales_handoff_review_snapshot'::regclass,
  'public.sales_handoff_review_snapshot_item'::regclass
)
ORDER BY relation, conname;

SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'sales_handoff_review_snapshot',
    'sales_handoff_review_snapshot_item',
    'document_diff_manual_review'
  )
ORDER BY tablename, indexname;

SELECT
  relation.relname AS event_object_table,
  trigger.tgname AS trigger_name,
  pg_get_triggerdef(trigger.oid) AS definition
FROM pg_trigger AS trigger
JOIN pg_class AS relation
  ON relation.oid = trigger.tgrelid
JOIN pg_namespace AS namespace
  ON namespace.oid = relation.relnamespace
WHERE namespace.nspname = 'public'
  AND relation.relname IN (
    'sales_handoff_review_snapshot',
    'sales_handoff_review_snapshot_item'
  )
  AND NOT trigger.tgisinternal
ORDER BY relation.relname, trigger.tgname;
'@ `
    -LogFile (Join-Path $evidenceRoot 'catalog.log')

  $testsPassed = $true
}
finally {
  if ($createdDatabase -and -not $KeepDatabase) {
    try {
      Invoke-PsqlCommand `
        -Database $AdminDatabase `
        -Sql "DROP DATABASE `"$databaseName`";" `
        -LogFile (Join-Path $evidenceRoot 'database-drop.log')
    }
    catch {
      $testsPassed = $false
      throw
    }
  }

  $summary = [ordered]@{
    result = if ($testsPassed) { 'PASS' } else { 'FAIL' }
    baseline = 'c235c22cc37fe51003eeececa106d8739f9824cc'
    database = $databaseName
    databaseRetained = [bool]$KeepDatabase
    startedAt = $startedAt.ToString('o')
    completedAt = [DateTimeOffset]::UtcNow.ToString('o')
    evidence = @(
      'verification-setup.log',
      'candidate-install.log',
      'verification-functions.log',
      'constraints.log',
      'replay.log',
      'concurrency-preview.log',
      'concurrency-review.stdout.log',
      'concurrency-review.stderr.log',
      'concurrency-submit.log',
      'concurrency.log',
      'concurrency-assert.log',
      'catalog.log',
      'database-create.log',
      'database-drop.log'
    )
  }
  $summary | ConvertTo-Json -Depth 5 |
    Set-Content -Encoding utf8 $summaryPath
}

if (-not $testsPassed) {
  throw 'R2 minimal verification failed.'
}

Write-Output "R2_MINIMAL_VERIFICATION_PASS database=$databaseName"
