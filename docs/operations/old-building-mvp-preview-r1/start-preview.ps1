param(
  [ValidateSet("Start", "Stop", "Status", "Cleanup")]
  [string]$Action = "Start",

  [int]$DatabasePort = 55680,
  [int]$WebPort = 3550,
  [string]$InstanceRoot = "",
  [string]$PostgresBin = "C:\Program Files\PostgreSQL\18\bin",
  [string]$TaskkillPath = "",
  [switch]$Acceptance
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$databasePortExplicit = $PSBoundParameters.ContainsKey("DatabasePort")
$webPortExplicit = $PSBoundParameters.ContainsKey("WebPort")
$markerCreator = "old-building-mvp-preview-r1/start-preview.ps1"
$legacyMarkerLine = "instance-created-by=$markerCreator"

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

function Get-ListeningProcessIds {
  param([int]$Port)
  $connections = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
  if ($connections.Count -eq 0) {
    return @()
  }
  return @($connections | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
}

function Normalize-FullPath {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [string]$Label = "path"
  )
  if ([string]::IsNullOrWhiteSpace($Path)) {
    throw "PATH_REQUIRED:$Label"
  }
  $candidate = $Path.Trim()
  if ($candidate.StartsWith("\\") -or $candidate.StartsWith("//")) {
    throw "UNC_OR_DEVICE_PATH_FORBIDDEN:$Label"
  }
  try {
    $full = [IO.Path]::GetFullPath($candidate)
  } catch {
    throw "PATH_INVALID:$Label"
  }
  $root = [IO.Path]::GetPathRoot($full)
  if ([string]::IsNullOrWhiteSpace($root)) {
    throw "PATH_HAS_NO_ROOT:$Label"
  }
  if ($root.StartsWith("\\")) {
    throw "UNC_PATH_FORBIDDEN:$Label"
  }
  if ($full.Length -gt $root.Length) {
    $full = $full.TrimEnd([char[]]@('\', '/'))
  }
  return $full
}

function Test-NormalizedPathEqual {
  param(
    [Parameter(Mandatory = $true)][string]$Left,
    [Parameter(Mandatory = $true)][string]$Right
  )
  return [string]::Equals(
    (Normalize-FullPath $Left "left-path"),
    (Normalize-FullPath $Right "right-path"),
    [StringComparison]::OrdinalIgnoreCase
  )
}

function Assert-PathWithin {
  param(
    [Parameter(Mandatory = $true)][string]$Candidate,
    [Parameter(Mandatory = $true)][string]$Root,
    [string]$Label = "path"
  )
  $candidateFull = Normalize-FullPath $Candidate "$Label-candidate"
  $rootFull = Normalize-FullPath $Root "$Label-root"
  $rootPrefix = $rootFull.TrimEnd([char[]]@('\', '/')) + [IO.Path]::DirectorySeparatorChar
  if (
    -not [string]::Equals($candidateFull, $rootFull, [StringComparison]::OrdinalIgnoreCase) -and
    -not $candidateFull.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)
  ) {
    throw "PATH_OUTSIDE_INSTANCE:$Label"
  }
  return $candidateFull
}

function Assert-NoReparsePoints {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$MustExist
  )
  $fullPath = Normalize-FullPath $Path "reparse-check"
  $root = [IO.Path]::GetPathRoot($fullPath)
  $current = $root
  $relative = $fullPath.Substring($root.Length)
  $segments = $relative.Split(
    [char[]]@('\', '/'),
    [StringSplitOptions]::RemoveEmptyEntries
  )
  foreach ($segment in $segments) {
    $current = [IO.Path]::Combine($current, $segment)
    if (Test-Path -LiteralPath $current) {
      $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "REPARSE_POINT_FORBIDDEN:$current"
      }
    } elseif ($MustExist) {
      throw "PATH_NOT_FOUND:$current"
    } else {
      break
    }
  }
  return $fullPath
}

function Assert-InstanceRootPath {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$MustExist
  )
  $fullPath = Assert-NoReparsePoints -Path $Path -MustExist:$MustExist
  $root = [IO.Path]::GetPathRoot($fullPath)
  if (
    [string]::IsNullOrWhiteSpace($root) -or
    [string]::Equals($fullPath, $root, [StringComparison]::OrdinalIgnoreCase)
  ) {
    throw "INSTANCE_ROOT_IS_DRIVE_ROOT"
  }
  $leaf = Split-Path -Leaf $fullPath
  if ($leaf -notmatch "^old-building-mvp-preview") {
    throw "INSTANCE_ROOT_NAME_NOT_ALLOWED:$fullPath"
  }
  return $fullPath
}

function Assert-TreeHasNoReparsePoints {
  param([Parameter(Mandatory = $true)][string]$Root)
  $rootNorm = Assert-NoReparsePoints -Path $Root -MustExist
  $pending = New-Object System.Collections.Stack
  $pending.Push($rootNorm)
  while ($pending.Count -gt 0) {
    $currentDir = [string]$pending.Pop()
    $items = @(Get-ChildItem -LiteralPath $currentDir -Force -ErrorAction Stop)
    foreach ($item in $items) {
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "REPARSE_POINT_FORBIDDEN:$($item.FullName)"
      }
      if ($item.PSIsContainer) {
        $pending.Push($item.FullName)
      }
    }
  }
  return $rootNorm
}

function Assert-RegularFile {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $fullPath = Assert-NoReparsePoints -Path $Path -MustExist
  $item = Get-Item -LiteralPath $fullPath -Force -ErrorAction Stop
  if ($item.PSIsContainer) {
    throw "EXPECTED_REGULAR_FILE:$Label"
  }
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "REPARSE_POINT_FORBIDDEN:$Label"
  }
  return $fullPath
}

function Read-JsonFileStrict {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $fullPath = Assert-RegularFile -Path $Path -Label $Label
  try {
    return Get-Content -LiteralPath $fullPath -Raw -Encoding UTF8 -ErrorAction Stop |
      ConvertFrom-Json -ErrorAction Stop
  } catch {
    throw "JSON_INVALID:$Label"
  }
}

function Get-CommandFingerprint {
  param([string]$CommandLine)
  if ([string]::IsNullOrWhiteSpace($CommandLine)) {
    throw "PROCESS_COMMAND_LINE_UNAVAILABLE"
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes($CommandLine.Trim())
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  return (($hash | ForEach-Object { $_.ToString("x2") }) -join "")
}

function Get-ProcessSnapshot {
  param([int]$ProcessId)
  if ($ProcessId -le 0) {
    return $null
  }
  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if ($null -eq $process) {
    return $null
  }
  $cim = Get-CimInstance Win32_Process `
    -Filter "ProcessId = $ProcessId" `
    -ErrorAction SilentlyContinue
  if ($null -eq $cim) {
    return $null
  }
  $commandLine = [string]$cim.CommandLine
  if ([string]::IsNullOrWhiteSpace($commandLine)) {
    throw "PROCESS_COMMAND_LINE_UNAVAILABLE:pid=$ProcessId"
  }
  $startFileTimeUtc = [int64]0
  try {
    $startFileTimeUtc = [int64]$process.StartTime.ToUniversalTime().ToFileTimeUtc()
  } catch {
    throw "PROCESS_START_TIME_UNAVAILABLE:pid=$ProcessId"
  }
  return [pscustomobject]@{
    pid = $ProcessId
    parentPid = [int]$cim.ParentProcessId
    name = [string]$cim.Name
    commandLine = $commandLine
    startFileTimeUtc = $startFileTimeUtc
    commandFingerprint = (Get-CommandFingerprint $commandLine)
  }
}

function Get-ProcessTreeSnapshots {
  param([int]$RootProcessId)
  $rootSnapshot = Get-ProcessSnapshot -ProcessId $RootProcessId
  if ($null -eq $rootSnapshot) {
    return @()
  }
  $allProcesses = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $childrenByParent = @{}
  foreach ($process in $allProcesses) {
    $parentId = [int]$process.ParentProcessId
    if (-not $childrenByParent.ContainsKey($parentId)) {
      $childrenByParent[$parentId] = New-Object System.Collections.ArrayList
    }
    [void]$childrenByParent[$parentId].Add([int]$process.ProcessId)
  }
  $result = New-Object System.Collections.ArrayList
  $queue = New-Object System.Collections.Queue
  $seen = @{}
  $queue.Enqueue($RootProcessId)
  $seen[$RootProcessId] = $true
  while ($queue.Count -gt 0) {
    $currentId = [int]$queue.Dequeue()
    $snapshot = if ($currentId -eq $RootProcessId) {
      $rootSnapshot
    } else {
      Get-ProcessSnapshot -ProcessId $currentId
    }
    if ($null -ne $snapshot) {
      [void]$result.Add($snapshot)
    }
    if ($childrenByParent.ContainsKey($currentId)) {
      foreach ($childId in $childrenByParent[$currentId]) {
        if (-not $seen.ContainsKey($childId)) {
          $seen[$childId] = $true
          $queue.Enqueue([int]$childId)
        }
      }
    }
  }
  return @($result)
}

function Test-RecordedProcessStillRunning {
  param(
    [int]$ProcessId,
    [int64]$StartFileTimeUtc
  )
  if ($ProcessId -le 0 -or $StartFileTimeUtc -le 0) {
    return $false
  }
  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if ($null -eq $process) {
    return $false
  }
  try {
    return ([int64]$process.StartTime.ToUniversalTime().ToFileTimeUtc() -eq $StartFileTimeUtc)
  } catch {
    return $false
  }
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
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$DataDir,
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$LogPath
  )
  $state = Get-PostgresRuntimeState -Root $Root -DataDir $DataDir -Port $Port
  if ($state.Running) {
    return $state
  }
  $existingListeners = @(Get-ListeningProcessIds -Port $Port)
  if ($existingListeners.Count -gt 0) {
    throw "DATABASE_PORT_OCCUPIED_BY_OTHER_PROCESS:$Port"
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
  $verified = Get-PostgresRuntimeState -Root $Root -DataDir $DataDir -Port $Port
  if (-not $verified.Running) {
    throw "POSTGRESQL_START_IDENTITY_UNVERIFIED:$Port"
  }
  return $verified
}

function Stop-IsolatedPostgres {
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$DataDir,
    [Parameter(Mandatory = $true)][int]$Port,
    [object]$ExpectedState = $null
  )
  $state = Get-PostgresRuntimeState -Root $Root -DataDir $DataDir -Port $Port
  if (-not $state.Running) {
    return
  }
  if (
    $null -ne $ExpectedState -and
    $ExpectedState.Running -and
    (
      [int]$ExpectedState.Pid -ne [int]$state.Pid -or
      [int64]$ExpectedState.StartFileTimeUtc -ne [int64]$state.StartFileTimeUtc
    )
  ) {
    throw "POSTGRES_STATE_CHANGED_BEFORE_STOP:$Port"
  }
  $stopLog = Join-Path $Root "logs\postgres-stop.log"
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = @(& $pgCtl stop -D $DataDir -m fast 2>&1)
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  $output | Set-Content -LiteralPath $stopLog -Encoding utf8
  if ($exitCode -ne 0) {
    throw "POSTGRESQL_STOP_FAILED:exit=$exitCode"
  }
  for ($attempt = 0; $attempt -lt 80; $attempt++) {
    $remainingListeners = @(Get-ListeningProcessIds -Port $Port)
    $pidFile = Join-Path $DataDir "postmaster.pid"
    $stillRunning = Test-RecordedProcessStillRunning `
      -ProcessId ([int]$state.Pid) `
      -StartFileTimeUtc ([int64]$state.StartFileTimeUtc)
    if (
      $remainingListeners.Count -eq 0 -and
      -not $stillRunning -and
      -not (Test-Path -LiteralPath $pidFile)
    ) {
      return
    }
    Start-Sleep -Milliseconds 250
  }
  throw "POSTGRESQL_STOP_FAILED:process_or_port_still_present"
}

function Get-PostgresRuntimeState {
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$DataDir,
    [Parameter(Mandatory = $true)][int]$Port
  )
  $rootNorm = Assert-NoReparsePoints -Path $Root -MustExist
  $dataDirNorm = Assert-PathWithin -Candidate $DataDir -Root $rootNorm -Label "postgres-data-directory"
  if (Test-Path -LiteralPath $dataDirNorm) {
    Assert-NoReparsePoints -Path $dataDirNorm -MustExist | Out-Null
  }
  $listenerIds = @(Get-ListeningProcessIds -Port $Port)
  $pidPath = Join-Path $dataDirNorm "postmaster.pid"
  $pidFileExists = Test-Path -LiteralPath $pidPath -PathType Leaf
  if ($listenerIds.Count -eq 0) {
    if ($pidFileExists) {
      throw "POSTGRES_PID_FILE_WITHOUT_LISTENER:$Port"
    }
    return [pscustomobject]@{
      Running = $false
      DataDir = $dataDirNorm
      Port = $Port
      Pid = 0
      StartFileTimeUtc = [int64]0
      CommandFingerprint = $null
    }
  }
  if ($listenerIds.Count -ne 1) {
    throw "POSTGRES_PORT_MULTIPLE_OWNERS:$Port"
  }
  if (-not $pidFileExists) {
    throw "POSTGRES_PID_FILE_MISSING:$Port"
  }
  Assert-NoReparsePoints -Path $pidPath -MustExist | Out-Null
  $lines = @(Get-Content -LiteralPath $pidPath -ErrorAction Stop)
  if ($lines.Count -lt 5) {
    throw "POSTGRES_PID_FILE_INVALID:$Port"
  }
  $postmasterPid = 0
  if (
    -not [int]::TryParse(([string]$lines[0]).Trim(), [ref]$postmasterPid) -or
    $postmasterPid -le 0
  ) {
    throw "POSTGRES_PID_FILE_INVALID_PID:$Port"
  }
  $recordedPort = 0
  if (
    -not [int]::TryParse(([string]$lines[3]).Trim(), [ref]$recordedPort) -or
    $recordedPort -ne $Port
  ) {
    throw "POSTGRES_PID_FILE_PORT_MISMATCH:$Port"
  }
  $recordedDataDir = ""
  try {
    $recordedDataDir = Normalize-FullPath (([string]$lines[1]).Trim().Trim('"')) "postgres-pid-data-dir"
  } catch {
    throw "POSTGRES_PID_FILE_DATA_DIRECTORY_INVALID:$Port"
  }
  if (-not (Test-NormalizedPathEqual $recordedDataDir $dataDirNorm)) {
    throw "POSTGRES_DATA_DIRECTORY_MISMATCH:$Port"
  }
  if ([int]$listenerIds[0] -ne $postmasterPid) {
    throw "POSTGRES_LISTENER_OWNERSHIP_MISMATCH:$Port"
  }
  $snapshot = Get-ProcessSnapshot -ProcessId $postmasterPid
  if ($null -eq $snapshot) {
    throw "POSTGRES_PROCESS_NOT_FOUND:$postmasterPid"
  }
  if ($snapshot.name -notmatch "^postgres(\.exe)?$") {
    throw "POSTGRES_PROCESS_NAME_MISMATCH:$postmasterPid"
  }
  $dataDirArgument = [Regex]::Match(
    $snapshot.commandLine,
    '(?i)(?:^|\s)-D\s+(?:"([^"]+)"|(\S+))'
  )
  if (-not $dataDirArgument.Success) {
    throw "POSTGRES_PROCESS_DATA_DIRECTORY_MISMATCH:$postmasterPid"
  }
  $argvDataDir = if ($dataDirArgument.Groups[1].Success) {
    $dataDirArgument.Groups[1].Value
  } else {
    $dataDirArgument.Groups[2].Value
  }
  try {
    $argvDataDirNorm = Normalize-FullPath $argvDataDir "postgres-process-data-dir"
  } catch {
    throw "POSTGRES_PROCESS_DATA_DIRECTORY_MISMATCH:$postmasterPid"
  }
  if (-not (Test-NormalizedPathEqual $argvDataDirNorm $dataDirNorm)) {
    throw "POSTGRES_PROCESS_DATA_DIRECTORY_MISMATCH:$postmasterPid"
  }
  if ($snapshot.commandLine -notmatch ("(?i)(?:^|\s)-p\s+`"?" + $Port + "`"?(?:\s|$)")) {
    throw "POSTGRES_PROCESS_PORT_MISMATCH:$postmasterPid"
  }
  return [pscustomobject]@{
    Running = $true
    DataDir = $dataDirNorm
    Port = $Port
    Pid = $postmasterPid
    StartFileTimeUtc = [int64]$snapshot.startFileTimeUtc
    CommandFingerprint = $snapshot.commandFingerprint
  }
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

function Write-InstanceMarker {
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$InstanceId,
    [Parameter(Mandatory = $true)][string]$Database,
    [Parameter(Mandatory = $true)][string]$Marker,
    [Parameter(Mandatory = $true)][int]$DatabasePort,
    [Parameter(Mandatory = $true)][int]$WebPort
  )
  $markerData = [ordered]@{
    schemaVersion = 2
    creator = $markerCreator
    instanceId = $InstanceId
    instanceRoot = (Normalize-FullPath $Root "instance-root")
    database = $Database
    marker = $Marker
    databasePort = $DatabasePort
    webPort = $WebPort
  }
  $markerPath = Join-Path (Normalize-FullPath $Root "instance-root") ".old-building-mvp-preview-instance"
  $markerData |
    ConvertTo-Json -Depth 4 |
    Set-Content -LiteralPath $markerPath -Encoding utf8
}

function Save-InstanceData {
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][object]$InstanceData
  )
  $instancePath = Join-Path (Normalize-FullPath $Root "instance-root") "instance.local.json"
  $InstanceData |
    ConvertTo-Json -Depth 8 |
    Set-Content -LiteralPath $instancePath -Encoding utf8
}

function Get-InstanceIdentity {
  param(
    [Parameter(Mandatory = $true)][string]$Root,
    [switch]$AllowLegacyMarkerUpgrade
  )
  $rootNorm = Assert-InstanceRootPath -Path $Root -MustExist
  $rootItem = Get-Item -LiteralPath $rootNorm -Force -ErrorAction Stop
  if (-not $rootItem.PSIsContainer) {
    throw "INSTANCE_ROOT_NOT_DIRECTORY:$rootNorm"
  }
  $markerPath = Join-Path $rootNorm ".old-building-mvp-preview-instance"
  if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) {
    throw "INSTANCE_MARKER_MISSING:$rootNorm"
  }
  Assert-NoReparsePoints -Path $markerPath -MustExist | Out-Null
  $markerRaw = (Get-Content -LiteralPath $markerPath -Raw -Encoding UTF8 -ErrorAction Stop).Trim()
  $instancePath = Join-Path $rootNorm "instance.local.json"
  if (-not (Test-Path -LiteralPath $instancePath -PathType Leaf)) {
    throw "INSTANCE_RECORD_MISSING:$rootNorm"
  }
  $instance = Read-JsonFileStrict -Path $instancePath -Label "instance-record"

  $markerData = $null
  $legacyMarker = $false
  if ($markerRaw.StartsWith("{")) {
    try {
      $markerData = $markerRaw | ConvertFrom-Json -ErrorAction Stop
    } catch {
      throw "INSTANCE_MARKER_INVALID_JSON"
    }
  } elseif ($markerRaw -ceq $legacyMarkerLine) {
    if (-not $AllowLegacyMarkerUpgrade) {
      throw "INSTANCE_MARKER_LEGACY_UNUPGRADED"
    }
    $legacyMarker = $true
  } else {
    throw "INSTANCE_MARKER_INVALID"
  }

  $requiredFields = @(
    "instanceRoot",
    "database",
    "marker",
    "databasePort",
    "webPort",
    "baseUrl",
    "ownerDatabaseUrl",
    "webDatabaseUrl",
    "workerDatabaseUrl",
    "maintenanceDatabaseUrl",
    "workerQueueName",
    "privateStorageRoot",
    "webLogDir",
    "workerLogDir",
    "runnerEnvFile"
  )
  foreach ($field in $requiredFields) {
    $value = $instance.$field
    if ($null -eq $value -or [string]::IsNullOrWhiteSpace([string]$value)) {
      throw "INSTANCE_RECORD_FIELD_MISSING:$field"
    }
  }
  $storedRoot = Normalize-FullPath ([string]$instance.instanceRoot) "instance-record-root"
  if (-not (Test-NormalizedPathEqual $storedRoot $rootNorm)) {
    throw "INSTANCE_ROOT_MISMATCH"
  }
  if ([string]$instance.host -ne "127.0.0.1") {
    throw "INSTANCE_HOST_MISMATCH"
  }
  $databasePortValue = 0
  if (-not [int]::TryParse([string]$instance.databasePort, [ref]$databasePortValue)) {
    throw "INSTANCE_DATABASE_PORT_INVALID"
  }
  $webPortValue = 0
  if (-not [int]::TryParse([string]$instance.webPort, [ref]$webPortValue)) {
    throw "INSTANCE_WEB_PORT_INVALID"
  }
  Assert-PortsAllowed -DbPort $databasePortValue -HttpPort $webPortValue
  $databaseName = [string]$instance.database
  if ($databaseName -notmatch "^elevator_mvp_preview_[a-z0-9]+$") {
    throw "INSTANCE_DATABASE_NAME_INVALID"
  }
  if ($databaseName -in @("elevator_advisor", "elevator_advisor_test")) {
    throw "INSTANCE_DATABASE_NAME_PROTECTED"
  }
  $markerValue = [string]$instance.marker
  if ($markerValue -notmatch "^MVP_PREVIEW_R1_[0-9A-F]{32}$") {
    throw "INSTANCE_MARKER_VALUE_INVALID"
  }
  $workerQueueName = [string]$instance.workerQueueName
  if ($workerQueueName -notmatch "^gz-mvp-preview-[a-z0-9]+$") {
    throw "INSTANCE_WORKER_QUEUE_INVALID"
  }
  $baseUrl = [string]$instance.baseUrl
  if (-not [string]::Equals(
      $baseUrl,
      "http://127.0.0.1:$webPortValue",
      [StringComparison]::OrdinalIgnoreCase
    )) {
    throw "INSTANCE_BASE_URL_MISMATCH"
  }

  $expectedPaths = @{
    privateStorageRoot = (Join-Path $rootNorm "private-storage")
    webLogDir = (Join-Path $rootNorm "web")
    workerLogDir = (Join-Path $rootNorm "worker")
    runnerEnvFile = (Join-Path $rootNorm "runner-env.local")
  }
  foreach ($key in $expectedPaths.Keys) {
    $actual = [string]$instance.$key
    if (-not (Test-NormalizedPathEqual $actual $expectedPaths[$key])) {
      throw "INSTANCE_PATH_MISMATCH:$key"
    }
    $within = Assert-PathWithin -Candidate $actual -Root $rootNorm -Label $key
    if ($key -eq "runnerEnvFile") {
      if (-not (Test-Path -LiteralPath $within -PathType Leaf)) {
        throw "INSTANCE_FILE_MISSING:$key"
      }
      Assert-RegularFile -Path $within -Label $key | Out-Null
    } else {
      if (-not (Test-Path -LiteralPath $within -PathType Container)) {
        throw "INSTANCE_DIRECTORY_MISSING:$key"
      }
      Assert-NoReparsePoints -Path $within -MustExist | Out-Null
    }
  }
  $logsDirNorm = Join-Path $rootNorm "logs"
  if (-not (Test-Path -LiteralPath $logsDirNorm -PathType Container)) {
    throw "INSTANCE_DIRECTORY_MISSING:logs"
  }
  Assert-NoReparsePoints -Path $logsDirNorm -MustExist | Out-Null
  $pgDataDir = Join-Path $rootNorm "pg-cluster\data"
  if (Test-Path -LiteralPath $pgDataDir) {
    Assert-NoReparsePoints -Path $pgDataDir -MustExist | Out-Null
  }

  $expectedDatabaseRoles = @{
    ownerDatabaseUrl = "elevator_migration_login_v2"
    webDatabaseUrl = "elevator_web_login_v2"
    workerDatabaseUrl = "elevator_worker_login_v2"
    maintenanceDatabaseUrl = "elevator_maintenance_login_v2"
  }
  foreach ($urlField in @(
    "ownerDatabaseUrl",
    "webDatabaseUrl",
    "workerDatabaseUrl",
    "maintenanceDatabaseUrl"
  )) {
    try {
      $uri = [Uri]([string]$instance.$urlField)
    } catch {
      throw "INSTANCE_DATABASE_URL_INVALID:$urlField"
    }
    $uriDatabase = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/"))
    if (
      $uri.Scheme -ne "postgresql" -or
      $uri.Host -ne "127.0.0.1" -or
      $uri.Port -ne $databasePortValue -or
      $uriDatabase -ne $databaseName
    ) {
      throw "INSTANCE_DATABASE_URL_MISMATCH:$urlField"
    }
    $uriUser = ""
    $userInfo = [string]$uri.UserInfo
    if (-not [string]::IsNullOrEmpty($userInfo)) {
      $separatorIndex = $userInfo.IndexOf(":")
      $uriUser = if ($separatorIndex -ge 0) {
        $userInfo.Substring(0, $separatorIndex)
      } else {
        $userInfo
      }
      $uriUser = [Uri]::UnescapeDataString($uriUser)
    }
    if (-not [string]::Equals(
        $uriUser,
        [string]$expectedDatabaseRoles[$urlField],
        [StringComparison]::Ordinal
      )) {
      throw "INSTANCE_DATABASE_URL_ROLE_MISMATCH:$urlField"
    }
  }

  if (-not $legacyMarker) {
    if (
      [int]$markerData.schemaVersion -ne 2 -or
      [string]$markerData.creator -ne $markerCreator -or
      [string]::IsNullOrWhiteSpace([string]$instance.instanceId) -or
      [string]$markerData.instanceId -ne [string]$instance.instanceId
    ) {
      throw "INSTANCE_MARKER_IDENTITY_INVALID"
    }
    if (-not (Test-NormalizedPathEqual ([string]$markerData.instanceRoot) $rootNorm)) {
      throw "INSTANCE_MARKER_ROOT_MISMATCH"
    }
    if (
      [string]$markerData.database -ne $databaseName -or
      [string]$markerData.marker -ne $markerValue -or
      [int]$markerData.databasePort -ne $databasePortValue -or
      [int]$markerData.webPort -ne $webPortValue
    ) {
      throw "INSTANCE_MARKER_RECORD_MISMATCH"
    }
    if ([int]$instance.schemaVersion -ne 2) {
      throw "INSTANCE_RECORD_SCHEMA_INVALID"
    }
  } elseif (
    $null -ne $instance.schemaVersion -and
    [string]$instance.schemaVersion -notin @("", "0")
  ) {
    throw "INSTANCE_LEGACY_MARKER_RECORD_MISMATCH"
  }

  return [pscustomobject]@{
    Root = $rootNorm
    InstanceFile = $instancePath
    MarkerFile = $markerPath
    ProcessFile = (Join-Path $rootNorm "preview-process.local.json")
    LogsDir = $logsDirNorm
    PgDataDir = $pgDataDir
    InstanceData = $instance
    MarkerData = $markerData
    LegacyMarker = $legacyMarker
    DatabasePort = $databasePortValue
    WebPort = $webPortValue
    BaseUrl = $baseUrl
  }
}

function Upgrade-LegacyInstanceIdentity {
  param([Parameter(Mandatory = $true)][object]$Identity)
  if (-not $Identity.LegacyMarker) {
    return $Identity
  }
  $instanceId = [string]$Identity.InstanceData.instanceId
  if ([string]::IsNullOrWhiteSpace($instanceId)) {
    $instanceId = [guid]::NewGuid().ToString("N")
  }
  $Identity.InstanceData |
    Add-Member -MemberType NoteProperty -Name schemaVersion -Value 2 -Force
  $Identity.InstanceData |
    Add-Member -MemberType NoteProperty -Name instanceId -Value $instanceId -Force
  Save-InstanceData -Root $Identity.Root -InstanceData $Identity.InstanceData
  Write-InstanceMarker `
    -Root $Identity.Root `
    -InstanceId $instanceId `
    -Database ([string]$Identity.InstanceData.database) `
    -Marker ([string]$Identity.InstanceData.marker) `
    -DatabasePort ([int]$Identity.DatabasePort) `
    -WebPort ([int]$Identity.WebPort)
  return Get-InstanceIdentity -Root $Identity.Root
}

function Get-LegacyProcessRecord {
  param([Parameter(Mandatory = $true)][object]$Identity)
  if (-not (Test-Path -LiteralPath $Identity.ProcessFile -PathType Leaf)) {
    return $null
  }
  $record = Read-JsonFileStrict -Path $Identity.ProcessFile -Label "preview-process-record"
  if (
    $null -eq $record.schemaVersion -or
    [string]$record.schemaVersion -in @("", "0")
  ) {
    return $record
  }
  return $null
}

function Get-RecordedProcessIds {
  param([Parameter(Mandatory = $true)][object]$Record)
  $result = New-Object System.Collections.ArrayList
  foreach ($field in @("webLauncherPid", "webListenerPid", "workerLauncherPid")) {
    $processId = 0
    if (
      $null -ne $Record.$field -and
      [int]::TryParse([string]$Record.$field, [ref]$processId) -and
      $processId -gt 0 -and
      -not $result.Contains($processId)
    ) {
      [void]$result.Add($processId)
    }
  }
  return @($result)
}

function Assert-LegacyProcessRecordIsStale {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][object]$Record
  )
  $live = @()
  foreach ($processId in @(Get-RecordedProcessIds -Record $Record)) {
    if ($null -ne (Get-Process -Id $processId -ErrorAction SilentlyContinue)) {
      $live += $processId
    }
  }
  if ($live.Count -gt 0) {
    throw ("LEGACY_PROCESS_RECORD_HAS_RUNNING_PID:" + ($live -join ","))
  }
  $listeners = @(Get-ListeningProcessIds -Port ([int]$Identity.WebPort))
  if ($listeners.Count -gt 0) {
    throw ("LEGACY_PROCESS_RECORD_PORT_OCCUPIED:" + ($listeners -join ","))
  }
}

function Archive-ProcessFile {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [string]$Prefix = "preview-process-stopped"
  )
  if (-not (Test-Path -LiteralPath $Identity.ProcessFile -PathType Leaf)) {
    return
  }
  Assert-RegularFile -Path $Identity.ProcessFile -Label "preview-process-record" | Out-Null
  $archivePath = Join-Path `
    $Identity.LogsDir `
    ($Prefix + "-" + (Get-Date -Format "yyyyMMdd-HHmmssfff") + ".json")
  Copy-Item -LiteralPath $Identity.ProcessFile -Destination $archivePath -Force
  Remove-Item -LiteralPath $Identity.ProcessFile
}

function Read-KeyValueLog {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $fullPath = Assert-RegularFile -Path $Path -Label $Label
  $values = @{}
  foreach ($line in Get-Content -LiteralPath $fullPath -Encoding UTF8 -ErrorAction Stop) {
    if ($line -match "^([^=]+)=(.*)$") {
      $values[$matches[1]] = $matches[2]
    }
  }
  return $values
}

function Assert-WebLogContract {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][object]$WebLog,
    [Parameter(Mandatory = $true)][int]$ExpectedLauncherPid,
    [Parameter(Mandatory = $true)][int]$ExpectedListenerPid
  )
  $data = $Identity.InstanceData
  foreach ($required in @(
    "baseUrl",
    "bindHost",
    "launcherPid",
    "listenerPid",
    "listenerOwnedByLauncher",
    "databaseRole",
    "workerQueueName",
    "privateStorageRoot",
    "p13ReleaseDir",
    "loginReady"
  )) {
    if (-not $WebLog.ContainsKey($required)) {
      throw "WEB_LOG_FIELD_MISSING:$required"
    }
  }
  if (-not [string]::Equals(
      [string]$WebLog["baseUrl"],
      [string]$Identity.BaseUrl,
      [StringComparison]::OrdinalIgnoreCase
    )) {
    throw "WEB_LOG_BASE_URL_MISMATCH"
  }
  if ([string]$WebLog["bindHost"] -ne "127.0.0.1") {
    throw "WEB_LOG_BIND_HOST_MISMATCH"
  }
  $launcherPid = 0
  $listenerPid = 0
  if (-not [int]::TryParse([string]$WebLog["launcherPid"], [ref]$launcherPid)) {
    throw "WEB_LAUNCHER_PID_INVALID"
  }
  if (-not [int]::TryParse([string]$WebLog["listenerPid"], [ref]$listenerPid)) {
    throw "WEB_LISTENER_PID_INVALID"
  }
  if ($launcherPid -ne $ExpectedLauncherPid) {
    throw "WEB_LOG_LAUNCHER_PID_MISMATCH"
  }
  if ($listenerPid -ne $ExpectedListenerPid) {
    throw "WEB_LOG_LISTENER_PID_MISMATCH"
  }
  if ([string]$WebLog["listenerOwnedByLauncher"] -ne "true") {
    throw "WEB_LOG_LISTENER_OWNERSHIP_UNPROVEN"
  }
  if ([string]$WebLog["databaseRole"] -ne "elevator_web_runtime_v2") {
    throw "WEB_LOG_DATABASE_ROLE_MISMATCH"
  }
  if ([string]$WebLog["workerQueueName"] -ne [string]$data.workerQueueName) {
    throw "WEB_LOG_QUEUE_MISMATCH"
  }
  if (-not (Test-NormalizedPathEqual ([string]$WebLog["privateStorageRoot"]) ([string]$data.privateStorageRoot))) {
    throw "WEB_LOG_STORAGE_ROOT_MISMATCH"
  }
  $releasePrefix = ".p13-releases/old-building-mvp-preview-" + [string]$data.webPort + "-"
  if (-not ([string]$WebLog["p13ReleaseDir"]).StartsWith($releasePrefix, [StringComparison]::Ordinal)) {
    throw "WEB_LOG_RELEASE_DIR_MISMATCH"
  }
  if ([string]$WebLog["loginReady"] -ne "true") {
    throw "WEB_LOG_NOT_READY"
  }
  return [pscustomobject]@{
    LauncherPid = $launcherPid
    ListenerPid = $listenerPid
  }
}

function Assert-WorkerLogContract {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][object]$WorkerLog,
    [Parameter(Mandatory = $true)][int]$ExpectedLauncherPid
  )
  $data = $Identity.InstanceData
  foreach ($required in @(
    "launcherPid",
    "databaseRole",
    "workerQueueName",
    "privateStorageRoot",
    "workerReady"
  )) {
    if (-not $WorkerLog.ContainsKey($required)) {
      throw "WORKER_LOG_FIELD_MISSING:$required"
    }
  }
  $launcherPid = 0
  if (-not [int]::TryParse([string]$WorkerLog["launcherPid"], [ref]$launcherPid)) {
    throw "WORKER_LAUNCHER_PID_INVALID"
  }
  if ($launcherPid -ne $ExpectedLauncherPid) {
    throw "WORKER_LOG_LAUNCHER_PID_MISMATCH"
  }
  if ([string]$WorkerLog["databaseRole"] -ne "elevator_worker_runtime_v2") {
    throw "WORKER_LOG_DATABASE_ROLE_MISMATCH"
  }
  if ([string]$WorkerLog["workerQueueName"] -ne [string]$data.workerQueueName) {
    throw "WORKER_LOG_QUEUE_MISMATCH"
  }
  if (-not (Test-NormalizedPathEqual ([string]$WorkerLog["privateStorageRoot"]) ([string]$data.privateStorageRoot))) {
    throw "WORKER_LOG_STORAGE_ROOT_MISMATCH"
  }
  if ([string]$WorkerLog["workerReady"] -ne "true") {
    throw "WORKER_LOG_NOT_READY"
  }
  return $launcherPid
}

function Test-InstanceLogContract {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][object]$ProcessRecord
  )
  $schemaVersion = 0
  if (-not [int]::TryParse([string]$ProcessRecord.schemaVersion, [ref]$schemaVersion)) {
    throw "PROCESS_RECORD_SCHEMA_INVALID"
  }
  $webLogPath = $null
  $workerLogPath = $null
  if ($schemaVersion -eq 2) {
    $webLogPath = Join-Path $Identity.Root "web\web-instance.log"
    $workerLogPath = Join-Path $Identity.Root "worker\worker-instance.log"
  } elseif ($schemaVersion -eq 3) {
    $startupId = [string]$ProcessRecord.startupId
    if ($startupId -notmatch "^[a-f0-9]{32}$") {
      throw "PROCESS_RECORD_STARTUP_ID_INVALID"
    }
    $expectedWebLogDir = Join-Path ([string]$Identity.InstanceData.webLogDir) $startupId
    $expectedWorkerLogDir = Join-Path ([string]$Identity.InstanceData.workerLogDir) $startupId
    if (-not (Test-NormalizedPathEqual ([string]$ProcessRecord.webLogDir) $expectedWebLogDir)) {
      throw "PROCESS_RECORD_WEB_LOG_DIR_MISMATCH"
    }
    if (-not (Test-NormalizedPathEqual ([string]$ProcessRecord.workerLogDir) $expectedWorkerLogDir)) {
      throw "PROCESS_RECORD_WORKER_LOG_DIR_MISMATCH"
    }
    $webLogDirNorm = Assert-PathWithin `
      -Candidate $expectedWebLogDir `
      -Root $Identity.Root `
      -Label "startup-web-log-dir"
    $workerLogDirNorm = Assert-PathWithin `
      -Candidate $expectedWorkerLogDir `
      -Root $Identity.Root `
      -Label "startup-worker-log-dir"
    Assert-NoReparsePoints -Path $webLogDirNorm -MustExist | Out-Null
    Assert-NoReparsePoints -Path $workerLogDirNorm -MustExist | Out-Null
    $webLogPath = Join-Path $webLogDirNorm "web-instance.log"
    $workerLogPath = Join-Path $workerLogDirNorm "worker-instance.log"
  } else {
    throw "PROCESS_RECORD_SCHEMA_INVALID"
  }
  $webLog = Read-KeyValueLog -Path $webLogPath -Label "web-instance-log"
  $workerLog = Read-KeyValueLog -Path $workerLogPath -Label "worker-instance-log"
  $null = Assert-WebLogContract `
    -Identity $Identity `
    -WebLog $webLog `
    -ExpectedLauncherPid ([int]$ProcessRecord.webLauncherPid) `
    -ExpectedListenerPid ([int]$ProcessRecord.webListenerPid)
  $null = Assert-WorkerLogContract `
    -Identity $Identity `
    -WorkerLog $workerLog `
    -ExpectedLauncherPid ([int]$ProcessRecord.workerLauncherPid)
  return [pscustomobject]@{
    Web = $webLog
    Worker = $workerLog
  }
}

function Assert-ProcessRecordEntry {
  param(
    [Parameter(Mandatory = $true)][object]$Entry,
    [Parameter(Mandatory = $true)][string]$Group,
    [Parameter(Mandatory = $true)][string[]]$AllowedRoles
  )
  foreach ($field in @(
    "role",
    "pid",
    "parentPid",
    "name",
    "startFileTimeUtc",
    "commandFingerprint"
  )) {
    if ($null -eq $Entry.$field -or [string]::IsNullOrWhiteSpace([string]$Entry.$field)) {
      throw "PROCESS_RECORD_FIELD_MISSING:$Group.$field"
    }
  }
  if ([string]$Entry.role -notin $AllowedRoles) {
    throw "PROCESS_RECORD_ROLE_INVALID:$Group"
  }
  $processId = 0
  if (-not [int]::TryParse([string]$Entry.pid, [ref]$processId) -or $processId -le 0) {
    throw "PROCESS_RECORD_PID_INVALID:$Group"
  }
  $parentPid = 0
  if (-not [int]::TryParse([string]$Entry.parentPid, [ref]$parentPid) -or $parentPid -lt 0) {
    throw "PROCESS_RECORD_PARENT_PID_INVALID:$Group"
  }
  $startFileTime = [int64]0
  if (-not [int64]::TryParse([string]$Entry.startFileTimeUtc, [ref]$startFileTime) -or $startFileTime -le 0) {
    throw "PROCESS_RECORD_START_TIME_INVALID:$Group"
  }
  if ([string]$Entry.commandFingerprint -notmatch "^[0-9a-f]{64}$") {
    throw "PROCESS_RECORD_FINGERPRINT_INVALID:$Group"
  }
}

function Assert-ProcessSnapshotMatchesRecord {
  param(
    [Parameter(Mandatory = $true)][object]$Snapshot,
    [Parameter(Mandatory = $true)][object]$Entry,
    [Parameter(Mandatory = $true)][string]$Group
  )
  if ([int64]$Snapshot.startFileTimeUtc -ne [int64]$Entry.startFileTimeUtc) {
    throw "PROCESS_PID_REUSED_OR_START_TIME_MISMATCH:${Group}:pid=$($Entry.pid)"
  }
  if ([string]$Snapshot.commandFingerprint -ne [string]$Entry.commandFingerprint) {
    throw "PROCESS_COMMAND_IDENTITY_MISMATCH:${Group}:pid=$($Entry.pid)"
  }
  if ([int]$Snapshot.parentPid -ne [int]$Entry.parentPid) {
    throw "PROCESS_PARENT_PID_MISMATCH:${Group}:pid=$($Entry.pid)"
  }
}

function Assert-ProcessTreeLineage {
  param(
    [Parameter(Mandatory = $true)][object[]]$Entries,
    [Parameter(Mandatory = $true)][int]$RootPid,
    [Parameter(Mandatory = $true)][string]$Group
  )
  $entriesByPid = @{}
  foreach ($entry in $Entries) {
    $entriesByPid[[int]$entry.pid] = $entry
  }
  foreach ($entry in $Entries) {
    if ([int]$entry.pid -eq $RootPid) {
      continue
    }
    $currentPid = [int]$entry.pid
    $steps = 0
    while ($currentPid -ne $RootPid) {
      if ($steps -gt $Entries.Count -or -not $entriesByPid.ContainsKey($currentPid)) {
        throw "PROCESS_TREE_LINEAGE_INVALID:${Group}:pid=$($entry.pid)"
      }
      $currentPid = [int]$entriesByPid[$currentPid].parentPid
      $steps++
    }
  }
}

function Test-ProcessRecordObject {
  param(
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][object]$Record
  )
  $record = $Record
  $data = $Identity.InstanceData
  $schemaVersion = 0
  if (-not [int]::TryParse([string]$record.schemaVersion, [ref]$schemaVersion)) {
    throw "PROCESS_RECORD_SCHEMA_INVALID"
  }
  if ($schemaVersion -notin @(2, 3)) {
    throw "PROCESS_RECORD_SCHEMA_INVALID"
  }
  if ($schemaVersion -eq 3) {
    if ([string]$record.startupId -notmatch "^[a-f0-9]{32}$") {
      throw "PROCESS_RECORD_STARTUP_ID_INVALID"
    }
    if (
      [string]::IsNullOrWhiteSpace([string]$record.webLogDir) -or
      [string]::IsNullOrWhiteSpace([string]$record.workerLogDir)
    ) {
      throw "PROCESS_RECORD_LOG_DIR_MISSING"
    }
  }
  if ([string]$record.instanceId -ne [string]$data.instanceId) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:instanceId"
  }
  if ([string]$record.marker -ne [string]$data.marker) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:marker"
  }
  if (-not (Test-NormalizedPathEqual ([string]$record.instanceRoot) $Identity.Root)) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:instanceRoot"
  }
  if ([string]$record.database -ne [string]$data.database) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:database"
  }
  if ([int]$record.databasePort -ne [int]$Identity.DatabasePort) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:databasePort"
  }
  if ([int]$record.webPort -ne [int]$Identity.WebPort) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:webPort"
  }
  if ([string]$record.workerQueueName -ne [string]$data.workerQueueName) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:workerQueueName"
  }
  if (-not [string]::Equals(
      [string]$record.baseUrl,
      [string]$Identity.BaseUrl,
      [StringComparison]::OrdinalIgnoreCase
    )) {
    throw "PROCESS_RECORD_INSTANCE_MISMATCH:baseUrl"
  }

  $webLauncherPid = 0
  $webListenerPid = 0
  $workerLauncherPid = 0
  if (-not [int]::TryParse([string]$record.webLauncherPid, [ref]$webLauncherPid)) { throw "PROCESS_RECORD_PID_INVALID:webLauncherPid" }
  if (-not [int]::TryParse([string]$record.webListenerPid, [ref]$webListenerPid)) { throw "PROCESS_RECORD_PID_INVALID:webListenerPid" }
  if (-not [int]::TryParse([string]$record.workerLauncherPid, [ref]$workerLauncherPid)) { throw "PROCESS_RECORD_PID_INVALID:workerLauncherPid" }
  if ($webLauncherPid -le 0 -or $webListenerPid -le 0 -or $workerLauncherPid -le 0) {
    throw "PROCESS_RECORD_PID_INVALID"
  }
  $webEntries = @($record.webProcesses)
  $workerEntries = @($record.workerProcesses)
  if ($webEntries.Count -lt 2) { throw "PROCESS_RECORD_WEB_ENTRIES_MISSING" }
  if ($workerEntries.Count -lt 1) { throw "PROCESS_RECORD_WORKER_ENTRIES_MISSING" }
  foreach ($entry in $webEntries) {
    Assert-ProcessRecordEntry -Entry $entry -Group "web" -AllowedRoles @("web-launcher", "web-listener", "web-descendant")
  }
  foreach ($entry in $workerEntries) {
    Assert-ProcessRecordEntry -Entry $entry -Group "worker" -AllowedRoles @("worker-launcher", "worker-descendant")
  }
  if (@($webEntries | Where-Object { $_.role -eq "web-launcher" }).Count -ne 1) {
    throw "PROCESS_RECORD_WEB_LAUNCHER_INVALID"
  }
  if (@($webEntries | Where-Object { $_.role -eq "web-listener" }).Count -ne 1) {
    throw "PROCESS_RECORD_WEB_LISTENER_INVALID"
  }
  if (@($workerEntries | Where-Object { $_.role -eq "worker-launcher" }).Count -ne 1) {
    throw "PROCESS_RECORD_WORKER_LAUNCHER_INVALID"
  }
  $allEntryPids = @($webEntries + $workerEntries | ForEach-Object { [int]$_.pid })
  if (@($allEntryPids | Group-Object | Where-Object { $_.Count -gt 1 }).Count -gt 0) {
    throw "PROCESS_RECORD_DUPLICATE_PID"
  }
  $webLauncherEntry = @($webEntries | Where-Object { $_.role -eq "web-launcher" -and [int]$_.pid -eq $webLauncherPid }) | Select-Object -First 1
  $webListenerEntry = @($webEntries | Where-Object { $_.role -eq "web-listener" -and [int]$_.pid -eq $webListenerPid }) | Select-Object -First 1
  $workerLauncherEntry = @($workerEntries | Where-Object { $_.role -eq "worker-launcher" -and [int]$_.pid -eq $workerLauncherPid }) | Select-Object -First 1
  if ($null -eq $webLauncherEntry) { throw "PROCESS_RECORD_WEB_LAUNCHER_MISSING" }
  if ($null -eq $webListenerEntry) { throw "PROCESS_RECORD_WEB_LISTENER_MISSING" }
  if ($null -eq $workerLauncherEntry) { throw "PROCESS_RECORD_WORKER_LAUNCHER_MISSING" }
  $workerEntryPids = @($record.workerEntryPids)
  if ($workerEntryPids.Count -eq 0) { throw "PROCESS_RECORD_WORKER_ENTRY_MISSING" }
  foreach ($entryPid in $workerEntryPids) {
    $parsedEntryPid = 0
    if (-not [int]::TryParse([string]$entryPid, [ref]$parsedEntryPid)) {
      throw "PROCESS_RECORD_WORKER_ENTRY_INVALID"
    }
    if (@($workerEntries | Where-Object { [int]$_.pid -eq $parsedEntryPid }).Count -eq 0) {
      throw "PROCESS_RECORD_WORKER_ENTRY_INVALID"
    }
  }
  Assert-ProcessTreeLineage -Entries $webEntries -RootPid $webLauncherPid -Group "web"
  Assert-ProcessTreeLineage -Entries $workerEntries -RootPid $workerLauncherPid -Group "worker"
  $logs = Test-InstanceLogContract -Identity $Identity -ProcessRecord $record

  $liveWeb = @()
  $reusedPids = @()
  foreach ($entry in $webEntries) {
    $snapshot = Get-ProcessSnapshot -ProcessId ([int]$entry.pid)
    if ($null -eq $snapshot) { continue }
    if ([int64]$snapshot.startFileTimeUtc -ne [int64]$entry.startFileTimeUtc) {
      $reusedPids += ("web:$($entry.pid)")
      continue
    }
    Assert-ProcessSnapshotMatchesRecord -Snapshot $snapshot -Entry $entry -Group "web"
    $liveWeb += [pscustomobject]@{ Entry = $entry; Snapshot = $snapshot }
  }
  $liveWorker = @()
  foreach ($entry in $workerEntries) {
    $snapshot = Get-ProcessSnapshot -ProcessId ([int]$entry.pid)
    if ($null -eq $snapshot) { continue }
    if ([int64]$snapshot.startFileTimeUtc -ne [int64]$entry.startFileTimeUtc) {
      $reusedPids += ("worker:$($entry.pid)")
      continue
    }
    Assert-ProcessSnapshotMatchesRecord -Snapshot $snapshot -Entry $entry -Group "worker"
    $liveWorker += [pscustomobject]@{ Entry = $entry; Snapshot = $snapshot }
  }

  $liveCount = $liveWeb.Count + $liveWorker.Count
  if ($liveCount -gt 0 -and $reusedPids.Count -gt 0) {
    throw ("PROCESS_PID_REUSED_OR_START_TIME_MISMATCH:active-instance:" + ($reusedPids -join ","))
  }
  if ($liveCount -gt 0) {
    $liveClassifiedPids = @($liveWeb + $liveWorker | ForEach-Object { [int]$_.Entry.pid })
    $requiredWebPids = @($webLauncherPid, $webListenerPid)
    foreach ($requiredPid in $requiredWebPids) {
      if ($liveClassifiedPids -notcontains $requiredPid) {
        throw "PROCESS_RECORD_REQUIRED_PROCESS_MISSING:web:pid=$requiredPid"
      }
    }
    if ($liveClassifiedPids -notcontains $workerLauncherPid) {
      throw "PROCESS_RECORD_REQUIRED_PROCESS_MISSING:worker-launcher:pid=$workerLauncherPid"
    }
    foreach ($entryPid in $workerEntryPids) {
      if ($liveClassifiedPids -notcontains [int]$entryPid) {
        throw "PROCESS_RECORD_REQUIRED_PROCESS_MISSING:worker-entry:pid=$entryPid"
      }
    }
  }

  $liveWebLauncher = @($liveWeb | Where-Object { $_.Entry.role -eq "web-launcher" }) | Select-Object -First 1
  if ($null -ne $liveWebLauncher) {
    $webLauncherCommand = $liveWebLauncher.Snapshot.commandLine
    if (
      $webLauncherCommand -notmatch "(?i)@elevator/web" -or
      $webLauncherCommand -notmatch "(?i)next" -or
      $webLauncherCommand -notmatch ("(?i)(?:^|\s)-p\s+`"?$($Identity.WebPort)`"?(?:\s|$)")
    ) {
      throw "WEB_LAUNCHER_COMMAND_IDENTITY_MISMATCH"
    }
  }
  $liveWebListener = @($liveWeb | Where-Object { $_.Entry.role -eq "web-listener" }) | Select-Object -First 1
  if ($null -ne $liveWebListener) {
    if ($liveWebListener.Snapshot.commandLine -notmatch "(?i)next") {
      throw "WEB_LISTENER_COMMAND_IDENTITY_MISMATCH"
    }
  }
  $liveWorkerLauncher = @($liveWorker | Where-Object { $_.Entry.role -eq "worker-launcher" }) | Select-Object -First 1
  if ($null -ne $liveWorkerLauncher) {
    if (
      $liveWorkerLauncher.Snapshot.commandLine -notmatch "(?i)@elevator/worker" -or
      $liveWorkerLauncher.Snapshot.commandLine -notmatch "(?i)test-worker-entry\.ts"
    ) {
      throw "WORKER_LAUNCHER_COMMAND_IDENTITY_MISMATCH"
    }
  }
  foreach ($entryPid in $workerEntryPids) {
    $workerEntryLive = @($liveWorker | Where-Object { [int]$_.Entry.pid -eq [int]$entryPid }) | Select-Object -First 1
    if ($null -ne $workerEntryLive -and $workerEntryLive.Snapshot.commandLine -notmatch "(?i)test-worker-entry\.ts") {
      throw "WORKER_ENTRY_COMMAND_IDENTITY_MISMATCH"
    }
  }

  $webPortListenerIds = @(Get-ListeningProcessIds -Port ([int]$Identity.WebPort))
  $webListenerRunning = $false
  if ($webPortListenerIds.Count -gt 0) {
    if (
      $webPortListenerIds.Count -ne 1 -or
      [int]$webPortListenerIds[0] -ne [int]$record.webListenerPid
    ) {
      throw "WEB_PORT_OWNED_BY_OTHER_PROCESS:port=$($Identity.WebPort)"
    }
    if ($null -eq $liveWebListener) {
      throw "WEB_LISTENER_NOT_RUNNING_WHILE_PORT_OWNED"
    }
    $webListenerRunning = $true
  } elseif ($null -ne $liveWebListener) {
    throw "WEB_LISTENER_NOT_LISTENING:port=$($Identity.WebPort)"
  }

  return [pscustomobject]@{
    Record = $record
    WebEntries = $webEntries
    WorkerEntries = $workerEntries
    LiveWeb = $liveWeb
    LiveWorker = $liveWorker
    LiveCount = ($liveWeb.Count + $liveWorker.Count)
    WebListenerRunning = $webListenerRunning
    WebPortListenerIds = $webPortListenerIds
    Logs = $logs
  }
}

function Get-ValidatedProcessRecord {
  param([Parameter(Mandatory = $true)][object]$Identity)
  if (-not (Test-Path -LiteralPath $Identity.ProcessFile -PathType Leaf)) {
    return $null
  }
  $record = Read-JsonFileStrict -Path $Identity.ProcessFile -Label "preview-process-record"
  return Test-ProcessRecordObject -Identity $Identity -Record $record
}

function Get-RequiredProcessIdentityRecord {
  param([Parameter(Mandatory = $true)][object]$Identity)
  if (-not (Test-Path -LiteralPath $Identity.ProcessFile -PathType Leaf)) {
    throw "PROCESS_RECORD_MISSING"
  }
  $record = $null
  try {
    $record = Read-JsonFileStrict -Path $Identity.ProcessFile -Label "preview-process-record"
  } catch {
    throw "PROCESS_RECORD_INVALID"
  }
  if ($null -eq $record) {
    throw "PROCESS_RECORD_INVALID"
  }
  return Test-ProcessRecordObject -Identity $Identity -Record $record
}

function Get-ValidatedLifecyclePlan {
  param([Parameter(Mandatory = $true)][object]$Identity)
  $processValidation = Get-RequiredProcessIdentityRecord -Identity $Identity
  $pgState = Get-PostgresRuntimeState `
    -Root $Identity.Root `
    -DataDir $Identity.PgDataDir `
    -Port $Identity.DatabasePort
  return [pscustomobject]@{
    Identity = $Identity
    Process = $processValidation
    Postgres = $pgState
  }
}

function Stop-VerifiedPreviewProcesses {
  param(
    [Parameter(Mandatory = $true)][object]$Plan
  )
  $processValidation = $Plan.Process
  if ($null -eq $processValidation) {
    throw "PROCESS_RECORD_MISSING"
  }
  $liveEntries = @($processValidation.LiveWeb) + @($processValidation.LiveWorker)
  if ($liveEntries.Count -eq 0) {
    $remainingPorts = @(Get-ListeningProcessIds -Port $Plan.Identity.WebPort)
    if ($remainingPorts.Count -gt 0) {
      throw "WEB_PORT_OWNED_BY_OTHER_PROCESS:port=$($Plan.Identity.WebPort)"
    }
    return
  }

  foreach ($item in $liveEntries) {
    $current = Get-ProcessSnapshot -ProcessId ([int]$item.Entry.pid)
    if ($null -eq $current) { continue }
    $group = if (@($processValidation.LiveWeb | Where-Object { [int]$_.Entry.pid -eq [int]$item.Entry.pid }).Count -gt 0) { "web" } else { "worker" }
    Assert-ProcessSnapshotMatchesRecord -Snapshot $current -Entry $item.Entry -Group $group
  }
  $listenerIds = @(Get-ListeningProcessIds -Port $Plan.Identity.WebPort)
  if ($listenerIds.Count -gt 0) {
    if (
      $listenerIds.Count -ne 1 -or
      [int]$listenerIds[0] -ne [int]$processValidation.Record.webListenerPid
    ) {
      throw "WEB_PORT_OWNED_BY_OTHER_PROCESS:port=$($Plan.Identity.WebPort)"
    }
  }

  $resolvedTaskkill = if ([string]::IsNullOrWhiteSpace($TaskkillPath)) {
    Join-Path $env:SystemRoot "System32\taskkill.exe"
  } else {
    Normalize-FullPath $TaskkillPath "taskkill-path"
  }
  if (-not (Test-Path -LiteralPath $resolvedTaskkill -PathType Leaf)) {
    throw "TASKKILL_NOT_FOUND:$resolvedTaskkill"
  }

  $orderedEntries = @()
  $orderedEntries += @($processValidation.LiveWeb | Where-Object { $_.Entry.role -eq "web-launcher" })
  $orderedEntries += @($processValidation.LiveWorker | Where-Object { $_.Entry.role -eq "worker-launcher" })
  $orderedEntries += @($processValidation.LiveWeb | Where-Object { $_.Entry.role -ne "web-launcher" })
  $orderedEntries += @($processValidation.LiveWorker | Where-Object { $_.Entry.role -ne "worker-launcher" })
  $attempted = @{}
  $stopLog = Join-Path $Plan.Identity.LogsDir "process-stop.log"
  foreach ($item in $orderedEntries) {
    $processId = [int]$item.Entry.pid
    if ($attempted.ContainsKey($processId)) { continue }
    $current = Get-ProcessSnapshot -ProcessId $processId
    if ($null -eq $current) { continue }
    $group = if (@($processValidation.LiveWeb | Where-Object { [int]$_.Entry.pid -eq $processId }).Count -gt 0) { "web" } else { "worker" }
    Assert-ProcessSnapshotMatchesRecord -Snapshot $current -Entry $item.Entry -Group $group
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      $output = @(& $resolvedTaskkill /PID $processId /T /F 2>&1)
      $exitCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $previousErrorAction
    }
    $attempted[$processId] = $true
    $line = "[{0}] taskkill role={1} pid={2} exit={3}" -f (Get-Date).ToUniversalTime().ToString("o"), $item.Entry.role, $processId, $exitCode
    Add-Content -LiteralPath $stopLog -Value $line -Encoding utf8
    Write-Step ("STOP_PROCESS_ATTEMPT role=" + $item.Entry.role + " pid=" + $processId + " exit=" + $exitCode)
    if (
      $exitCode -ne 0 -and
      (Test-RecordedProcessStillRunning `
        -ProcessId $processId `
        -StartFileTimeUtc ([int64]$item.Entry.startFileTimeUtc))
    ) {
      throw "PREVIEW_PROCESS_STOP_FAILED:taskkill_exit=${exitCode}:role=$($item.Entry.role):pid=$processId"
    }
  }

  $deadline = (Get-Date).AddSeconds(20)
  while ($true) {
    $remaining = @()
    foreach ($item in $liveEntries) {
      if (Test-RecordedProcessStillRunning -ProcessId ([int]$item.Entry.pid) -StartFileTimeUtc ([int64]$item.Entry.startFileTimeUtc)) {
        $remaining += ("$($item.Entry.role):$($item.Entry.pid)")
      }
    }
    if ($remaining.Count -eq 0) { break }
    if ((Get-Date) -ge $deadline) {
      throw ("PREVIEW_PROCESS_STOP_FAILED:remaining=" + ($remaining -join ","))
    }
    Start-Sleep -Milliseconds 300
  }
  $remainingPorts = @(Get-ListeningProcessIds -Port $Plan.Identity.WebPort)
  if ($remainingPorts.Count -gt 0) {
    throw ("WEB_PORT_STILL_IN_USE:" + ($remainingPorts -join ","))
  }
}

function Record-LifecycleFailure {
  param(
    [object]$Identity,
    [string]$Message
  )
  if ($null -eq $Identity) { return }
  try {
    $logsDir = Assert-NoReparsePoints -Path $Identity.LogsDir -MustExist
    $line = "[{0}] {1}" -f (Get-Date).ToUniversalTime().ToString("o"), $Message
    Add-Content -LiteralPath (Join-Path $logsDir "lifecycle-failures.log") -Value $line -Encoding utf8
  } catch {
    # Preserve the primary failure; do not mutate untrusted paths.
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
  $validatedRoot = Assert-InstanceRootPath -Path $InstanceRoot
  if (-not (Test-NormalizedPathEqual $validatedRoot $InstanceRoot)) {
    $InstanceRoot = $validatedRoot
  }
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
  $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $pnpm = Get-Command pnpm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node -or -not $pnpm) {
    throw "PREVIEW_NODE_OR_PNPM_NOT_FOUND: Open a shell with the existing Node 24 and pnpm.cmd available, then rerun Start."
  }
  $nodeMajor = & $node.Source -p "Number(process.versions.node.split('.')[0])"
  if ($LASTEXITCODE -ne 0 -or ($nodeMajor -as [int]) -lt 24) {
    throw "PREVIEW_NODE_VERSION_UNSUPPORTED: Use Node 24 or newer."
  }
  $requiredShims = @(
    (Join-Path $repoRoot "node_modules\.bin\prisma.cmd"),
    (Join-Path $webRoot "node_modules\.bin\tsx.cmd"),
    (Join-Path $webRoot "node_modules\.bin\next.cmd"),
    (Join-Path $webRoot "node_modules\.bin\playwright.cmd")
  )
  foreach ($shim in $requiredShims) {
    if (-not (Test-Path -LiteralPath $shim -PathType Leaf)) {
      throw "PREVIEW_DEPENDENCIES_MISSING:$shim. Run pnpm install --frozen-lockfile in this worktree, then rerun Start."
    }
  }
  & $psql --version
  if ($LASTEXITCODE -ne 0) {
    throw "PREVIEW_PSQL_NOT_RUNNABLE: Check the PostgreSQL bin path supplied to the preview launcher."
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
  $suffix = [guid]::NewGuid().ToString("N").Substring(0, 8)
  $instanceId = [guid]::NewGuid().ToString("N")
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
  $surveyorUsername = "mvp_preview_surveyor_$suffix"
  $surveyorPassword = [guid]::NewGuid().ToString("N")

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
  $null = Start-IsolatedPostgres `
    -Root $InstanceRoot `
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
      "expected_migration_count=48"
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
  $env:DEMO_SURVEYOR_USERNAME = $surveyorUsername
  $env:DEMO_SURVEYOR_PASSWORD = $surveyorPassword
  $env:DEMO_SURVEYOR_NAME = "DEMO_MOCK Preview Surveyor"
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
    "40-sales-quote-adjustment-revision-verification.sql",
    "41-customer-quote-pending-list-candidate.sql",
    "42-customer-quote-pending-list-verification.sql",
    "43-sales-quote-selected-configuration-candidate.sql",
    "44-sales-quote-selected-configuration-verification.sql",
    "45-customer-quote-adjustment-note-candidate.sql",
    "46-customer-quote-adjustment-note-verification.sql",
    "47-sales-quote-customer-facing-note-save-candidate.sql",
    "48-sales-quote-customer-facing-note-read-candidate.sql",
    "49-sales-quote-customer-facing-note-verification.sql",
    "50-customer-quote-confirmation-candidate.sql",
    "51-sales-contract-preparation-draft-candidate.sql",
    "52-quote-confirmation-contract-preparation-verification.sql",
    "53-sales-contract-preparation-item-followup-candidate.sql",
    "54-sales-contract-preparation-item-followup-verification.sql",
    "55-contract-preparation-internal-review-candidate.sql",
    "56-contract-preparation-internal-review-verification.sql",
    "57-sales-handoff-reassignment-candidate.sql",
    "58-sales-handoff-reassignment-verification.sql",
    "59-contract-preparation-review-sheet-read-candidate.sql",
    "60-contract-preparation-review-sheet-read-verification.sql",
    "61-survey-attendance-current-assignee-read-candidate.sql",
    "62-survey-attendance-current-assignee-read-verification.sql",
    "63-survey-field-dispatch-candidate.sql",
    "64-survey-field-dispatch-verification.sql",
    "65-survey-selection-and-recheck-candidate.sql",
    "66-survey-selection-and-recheck-verification.sql",
    "67-survey-report-history-and-versioned-review.sql",
    "68-survey-report-submit-stable-receipt.sql",
    "69-customer-quote-bound-budget-candidate.sql",
    "70-customer-quote-bound-budget-verification.sql",
    "71-customer-quote-pending-confirmation-candidate.sql",
    "72-customer-quote-pending-confirmation-verification.sql",
    "73-surveyor-qualification-candidate.sql",
    "74-surveyor-qualification-verification.sql",
    "75-fulfillment-runtime.sql",
    "76-fulfillment-attachment-runtime.sql"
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
    "DEMO_SURVEYOR_USERNAME=$surveyorUsername",
    "DEMO_SURVEYOR_PASSWORD=$surveyorPassword",
    "SALES_HANDOFF_COMMAND_MODE=required",
    "SALES_HANDOFF_CLAIM_KEY_ID=$claimKeyId",
    "SALES_HANDOFF_CLAIM_SECRET_HEX=$claimSecretHex",
    "PGBOSS_MANAGED_EXTERNALLY=true",
    "WORKER_QUEUE_NAME=$workerQueueName",
    "LOG_LEVEL=info",
    "NEXT_TELEMETRY_DISABLED=1"
  ) | Set-Content -LiteralPath $runnerEnvPath -Encoding ascii

  $instanceData = @{
    schemaVersion = 2
    instanceId = $instanceId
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
      surveyor = @{
        role = "SURVEYOR_ON_DISPATCH"
        username = $surveyorUsername
        password = $surveyorPassword
      }
    }
    createdAt = (Get-Date).ToUniversalTime().ToString("o")
  }
  Save-InstanceData -Root $InstanceRoot -InstanceData $instanceData
  Write-InstanceMarker `
    -Root $InstanceRoot `
    -InstanceId $instanceId `
    -Database $databaseName `
    -Marker $marker `
    -DatabasePort $DatabasePort `
    -WebPort $WebPort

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
    "tests/e2e-external/quote-adjustment-note-r1.spec.ts",
    "tests/e2e-external/quote-customer-facing-note-r1.spec.ts",
    "tests/e2e-external/quote-confirmation-contract-preparation-r1.spec.ts",
    "tests/e2e-external/sales-handoff-reassignment-version-r1.spec.ts",
    "tests/e2e-external/project-list-quote-pending-r1.spec.ts",
    "tests/e2e-external/old-building-mvp-preview-smoke.spec.ts"
  )
}

function Get-ProcessRecordDataFromLogs {
  param(
    [Parameter(Mandatory = $true)][object]$InstanceData,
    [Parameter(Mandatory = $true)][object]$Identity,
    [Parameter(Mandatory = $true)][bool]$RunAcceptance,
    [Parameter(Mandatory = $true)][string]$RunnerLog,
    [Parameter(Mandatory = $true)][string]$StartupId,
    [Parameter(Mandatory = $true)][string]$WebLogDir,
    [Parameter(Mandatory = $true)][string]$WorkerLogDir
  )
  if ($StartupId -notmatch "^[a-f0-9]{32}$") {
    throw "STARTUP_ID_INVALID"
  }
  $expectedWebLogDir = Join-Path ([string]$InstanceData.webLogDir) $StartupId
  $expectedWorkerLogDir = Join-Path ([string]$InstanceData.workerLogDir) $StartupId
  if (-not (Test-NormalizedPathEqual $WebLogDir $expectedWebLogDir)) {
    throw "STARTUP_WEB_LOG_DIR_MISMATCH"
  }
  if (-not (Test-NormalizedPathEqual $WorkerLogDir $expectedWorkerLogDir)) {
    throw "STARTUP_WORKER_LOG_DIR_MISMATCH"
  }
  $webLogDirNorm = Assert-PathWithin `
    -Candidate $WebLogDir `
    -Root $Identity.Root `
    -Label "startup-web-log-dir"
  $workerLogDirNorm = Assert-PathWithin `
    -Candidate $WorkerLogDir `
    -Root $Identity.Root `
    -Label "startup-worker-log-dir"
  Assert-NoReparsePoints -Path $webLogDirNorm -MustExist | Out-Null
  Assert-NoReparsePoints -Path $workerLogDirNorm -MustExist | Out-Null
  $webInstanceLog = Join-Path $webLogDirNorm "web-instance.log"
  $workerInstanceLog = Join-Path $workerLogDirNorm "worker-instance.log"
  $webLog = Read-KeyValueLog -Path $webInstanceLog -Label "web-instance-log"
  $workerLog = Read-KeyValueLog -Path $workerInstanceLog -Label "worker-instance-log"
  if (-not $webLog.ContainsKey("launcherPid")) {
    throw "WEB_LOG_FIELD_MISSING:launcherPid"
  }
  if (-not $webLog.ContainsKey("listenerPid")) {
    throw "WEB_LOG_FIELD_MISSING:listenerPid"
  }
  if (-not $workerLog.ContainsKey("launcherPid")) {
    throw "WORKER_LOG_FIELD_MISSING:launcherPid"
  }
  $webLauncherPid = 0
  $webListenerPid = 0
  $workerLauncherPid = 0
  if (-not [int]::TryParse([string]$webLog["launcherPid"], [ref]$webLauncherPid)) {
    throw "WEB_LAUNCHER_PID_INVALID"
  }
  if (-not [int]::TryParse([string]$webLog["listenerPid"], [ref]$webListenerPid)) {
    throw "WEB_LISTENER_PID_INVALID"
  }
  if (-not [int]::TryParse([string]$workerLog["launcherPid"], [ref]$workerLauncherPid)) {
    throw "WORKER_LAUNCHER_PID_INVALID"
  }
  $preliminaryRecord = [pscustomobject]@{
    schemaVersion = 3
    startupId = $StartupId
    webLogDir = $webLogDirNorm
    workerLogDir = $workerLogDirNorm
    webLauncherPid = $webLauncherPid
    webListenerPid = $webListenerPid
    workerLauncherPid = $workerLauncherPid
  }
  $null = Test-InstanceLogContract -Identity $Identity -ProcessRecord $preliminaryRecord
  $webLauncherSnapshot = Get-ProcessSnapshot -ProcessId $webLauncherPid
  if ($null -eq $webLauncherSnapshot) {
    throw "WEB_LAUNCHER_NOT_RUNNING"
  }
  $webTree = @(Get-ProcessTreeSnapshots -RootProcessId $webLauncherPid)
  $webListenerSnapshot = @($webTree | Where-Object { [int]$_.pid -eq $webListenerPid }) | Select-Object -First 1
  if ($null -eq $webListenerSnapshot -or $webListenerPid -eq $webLauncherPid) {
    throw "WEB_LISTENER_NOT_OWNED_BY_LAUNCHER"
  }
  $listenerOwners = @(Get-ListeningProcessIds -Port ([int]$InstanceData.webPort))
  if (
    $listenerOwners.Count -ne 1 -or
    [int]$listenerOwners[0] -ne $webListenerPid
  ) {
    throw "WEB_LISTENER_PORT_OWNERSHIP_MISMATCH"
  }
  if (
    $webLauncherSnapshot.commandLine -notmatch "(?i)@elevator/web" -or
    $webLauncherSnapshot.commandLine -notmatch "(?i)next" -or
    $webLauncherSnapshot.commandLine -notmatch ("(?i)(?:^|\s)-p\s+`"?$($InstanceData.webPort)`"?(?:\s|$)")
  ) {
    throw "WEB_LAUNCHER_COMMAND_IDENTITY_MISMATCH"
  }
  if ($webListenerSnapshot.commandLine -notmatch "(?i)next") {
    throw "WEB_LISTENER_COMMAND_IDENTITY_MISMATCH"
  }
  $workerLauncherSnapshot = Get-ProcessSnapshot -ProcessId $workerLauncherPid
  if ($null -eq $workerLauncherSnapshot) {
    throw "WORKER_LAUNCHER_NOT_RUNNING"
  }
  if (
    $workerLauncherSnapshot.commandLine -notmatch "(?i)@elevator/worker" -or
    $workerLauncherSnapshot.commandLine -notmatch "(?i)test-worker-entry\.ts"
  ) {
    throw "WORKER_LAUNCHER_COMMAND_IDENTITY_MISMATCH"
  }
  $workerTree = @(Get-ProcessTreeSnapshots -RootProcessId $workerLauncherPid)
  $workerEntrySnapshots = @(
    $workerTree | Where-Object {
      $_.commandLine -match "(?i)tests[\\/]test-worker-entry\.ts"
    }
  )
  if ($workerEntrySnapshots.Count -eq 0) {
    throw "WORKER_PROCESS_IDENTITY_MISMATCH"
  }
  if (-not (Test-WebHealth -BaseUrl ([string]$InstanceData.baseUrl))) {
    throw "PREVIEW_WEB_HEALTH_FAILED"
  }

  $webProcesses = @()
  foreach ($snapshot in $webTree) {
    $role = if ([int]$snapshot.pid -eq $webLauncherPid) {
      "web-launcher"
    } elseif ([int]$snapshot.pid -eq $webListenerPid) {
      "web-listener"
    } else {
      "web-descendant"
    }
    $webProcesses += [ordered]@{
      role = $role
      pid = [int]$snapshot.pid
      parentPid = [int]$snapshot.parentPid
      name = [string]$snapshot.name
      startFileTimeUtc = [string]$snapshot.startFileTimeUtc
      commandFingerprint = [string]$snapshot.commandFingerprint
    }
  }
  $workerProcesses = @()
  foreach ($snapshot in $workerTree) {
    $role = if ([int]$snapshot.pid -eq $workerLauncherPid) {
      "worker-launcher"
    } else {
      "worker-descendant"
    }
    $workerProcesses += [ordered]@{
      role = $role
      pid = [int]$snapshot.pid
      parentPid = [int]$snapshot.parentPid
      name = [string]$snapshot.name
      startFileTimeUtc = [string]$snapshot.startFileTimeUtc
      commandFingerprint = [string]$snapshot.commandFingerprint
    }
  }
  return [ordered]@{
    schemaVersion = 3
    startupId = $StartupId
    webLogDir = $webLogDirNorm
    workerLogDir = $workerLogDirNorm
    instanceId = [string]$InstanceData.instanceId
    marker = [string]$InstanceData.marker
    instanceRoot = $Identity.Root
    database = [string]$InstanceData.database
    databasePort = [int]$InstanceData.databasePort
    webPort = [int]$InstanceData.webPort
    workerQueueName = [string]$InstanceData.workerQueueName
    baseUrl = [string]$InstanceData.baseUrl
    webLauncherPid = $webLauncherPid
    webListenerPid = $webListenerPid
    workerLauncherPid = $workerLauncherPid
    workerEntryPids = @($workerEntrySnapshots | ForEach-Object { [int]$_.pid })
    webProcesses = @($webProcesses)
    workerProcesses = @($workerProcesses)
    acceptance = $RunAcceptance
    startedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    runnerLog = $RunnerLog
  }
}

function Start-PreviewRunner {
  param(
    [object]$InstanceData,
    [object]$Identity,
    [bool]$RunAcceptance
  )
  $webLogBase = [string]$InstanceData.webLogDir
  $workerLogBase = [string]$InstanceData.workerLogDir
  New-Item -ItemType Directory -Path $webLogBase -Force | Out-Null
  New-Item -ItemType Directory -Path $workerLogBase -Force | Out-Null
  $startupId = [guid]::NewGuid().ToString("N")
  $attemptWebLogDir = Join-Path $webLogBase $startupId
  $attemptWorkerLogDir = Join-Path $workerLogBase $startupId
  if (
    (Test-Path -LiteralPath $attemptWebLogDir) -or
    (Test-Path -LiteralPath $attemptWorkerLogDir)
  ) {
    throw "STARTUP_LOG_DIR_COLLISION:$startupId"
  }
  New-Item -ItemType Directory -Path $attemptWebLogDir -Force | Out-Null
  New-Item -ItemType Directory -Path $attemptWorkerLogDir -Force | Out-Null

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
    ("  -WebLogDir " + (Quote-PsLiteral $attemptWebLogDir) + " ``"),
    ("  -WorkerLogDir " + (Quote-PsLiteral $attemptWorkerLogDir) + " ``"),
    ("  -ReleaseOutputDir " + (Quote-PsLiteral (".p13-releases/old-building-mvp-preview-" + [string]$InstanceData.webPort + "-" + $runStamp)) + " ``"),
    ("  -PlaywrightOutputDir " + (Quote-PsLiteral (Join-Path $Identity.Root ("playwright-" + $runStamp))) + " ``"),
    ("  -TestFile " + $testArrayExpression + " ``"),
    "  -StartWorker -KeepWebRunning -KeepWorkerRunning",
    "exit $LASTEXITCODE"
  )
  $launchScript = Join-Path $Identity.Root "launch-runner.local.ps1"
  $launchLines | Set-Content -LiteralPath $launchScript -Encoding utf8

  $runnerLog = Join-Path $Identity.LogsDir ("runner-" + $runStamp + "-" + $startupId.Substring(0, 8) + ".log")
  $savedEnv = @{}
  $envKeys = @(
    "MALWARE_SCANNER_ENGINE",
    "MALWARE_SCANNER_COMMAND",
    "MALWARE_SCANNER_ARGS_JSON",
    "MALWARE_SCANNER_HIT_EXIT_CODES",
    "MALWARE_SCANNER_TIMEOUT_MS",
    "E2E_QUOTE_REVIEWER_USERNAME",
    "E2E_QUOTE_REVIEWER_PASSWORD",
    "E2E_SURVEYOR_USERNAME",
    "E2E_SURVEYOR_PASSWORD",
    "E2E_POSTGRES_BIN",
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
  $env:E2E_SURVEYOR_USERNAME = [string]$InstanceData.accounts.surveyor.username
  $env:E2E_SURVEYOR_PASSWORD = [string]$InstanceData.accounts.surveyor.password
  $env:E2E_POSTGRES_BIN = $pgBin
  Remove-Item Env:FORCE_COLOR -ErrorAction SilentlyContinue
  Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue

  if (Test-Path -LiteralPath $Identity.ProcessFile -PathType Leaf) {
    $previousRecord = Get-ValidatedProcessRecord -Identity $Identity
    if ($null -eq $previousRecord -or $previousRecord.LiveCount -ne 0) {
      throw "PREVIOUS_PROCESS_RECORD_NOT_STOPPED"
    }
    Archive-ProcessFile -Identity $Identity -Prefix "preview-process-previous"
  }

  $exitCode = 1
  $currentAttemptRecordPersisted = $false
  $currentAttemptStartupId = $null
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
    $sourcePlaywrightLog = Join-Path $attemptWebLogDir "playwright.log"
    if (Test-Path -LiteralPath $sourcePlaywrightLog) {
      Copy-Item -LiteralPath $sourcePlaywrightLog -Destination $runnerLog -Force
    }
    Write-Step ("RUNNER_EXIT_CODE=" + $exitCode + " log=" + $runnerLog)
  } finally {
    foreach ($key in $envKeys) {
      [Environment]::SetEnvironmentVariable($key, $savedEnv[$key], "Process")
    }
    if (Test-Path -LiteralPath $launchScript) {
      Remove-Item -LiteralPath $launchScript
    }
  }

  $primaryFailure = if ($exitCode -ne 0) {
    "PREVIEW_RUNNER_FAILED:exit=$exitCode log=$runnerLog"
  } else {
    $null
  }
  $captureFailure = $null
  try {
    $processData = Get-ProcessRecordDataFromLogs `
      -InstanceData $InstanceData `
      -Identity $Identity `
      -RunAcceptance $RunAcceptance `
      -RunnerLog $runnerLog `
      -StartupId $startupId `
      -WebLogDir $attemptWebLogDir `
      -WorkerLogDir $attemptWorkerLogDir
    $processData |
      ConvertTo-Json -Depth 8 |
      Set-Content -LiteralPath $Identity.ProcessFile -Encoding utf8
    $currentAttemptRecordPersisted = $true
    $currentAttemptStartupId = $startupId
    $validatedAttemptRecord = Get-ValidatedProcessRecord -Identity $Identity
    if (
      $null -eq $validatedAttemptRecord -or
      [int]$validatedAttemptRecord.Record.schemaVersion -ne 3 -or
      [string]$validatedAttemptRecord.Record.startupId -ne $currentAttemptStartupId
    ) {
      throw "PROCESS_RECORD_STARTUP_MISMATCH"
    }
  } catch {
    $captureFailure = $_.Exception.Message
  }
  if ($null -eq $primaryFailure -and $null -ne $captureFailure) {
    $primaryFailure = $captureFailure
  }
  if ($null -eq $primaryFailure) {
    return
  }

  $rollbackFailure = $null
  try {
    if (-not $currentAttemptRecordPersisted) {
      throw "PROCESS_RECORD_MISSING"
    }
    $rollbackValidation = Get-RequiredProcessIdentityRecord -Identity $Identity
    if (
      $null -eq $rollbackValidation.Record -or
      [int]$rollbackValidation.Record.schemaVersion -ne 3 -or
      [string]$rollbackValidation.Record.startupId -ne [string]$currentAttemptStartupId
    ) {
      throw "PROCESS_RECORD_STARTUP_MISMATCH"
    }
    Stop-VerifiedPreviewProcesses -Plan ([pscustomobject]@{
      Identity = $Identity
      Process = $rollbackValidation
      Postgres = $null
    })
  } catch {
    $rollbackFailure = $_.Exception.Message
    Record-LifecycleFailure -Identity $Identity -Message ("START_ROLLBACK_FAILED:" + $rollbackFailure)
  }
  if ($null -ne $rollbackFailure) {
    throw ("PREVIEW_START_FAILED_AND_ROLLBACK_INCOMPLETE:" + $primaryFailure + ":" + $rollbackFailure)
  }
  throw $primaryFailure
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
  Write-Output ("ACCOUNTS_FILE=" + (Join-Path ([string]$InstanceData.instanceRoot) "instance.local.json"))
  Write-Output ("WEB_LOG_DIR=" + [string]$InstanceData.webLogDir)
  Write-Output ("WORKER_LOG_DIR=" + [string]$InstanceData.workerLogDir)
  Write-Output ("STOP_COMMAND=powershell -NoProfile -ExecutionPolicy Bypass -File `"" + $PSCommandPath + "`" -Action Stop -InstanceRoot `"" + [string]$InstanceData.instanceRoot + "`"")
  Write-Output ("CLEANUP_COMMAND=powershell -NoProfile -ExecutionPolicy Bypass -File `"" + $PSCommandPath + "`" -Action Cleanup -InstanceRoot `"" + [string]$InstanceData.instanceRoot + "`"")
}

function Show-Status {
  $statusInstanceFile = Join-Path $InstanceRoot "instance.local.json"
  if (-not (Test-Path -LiteralPath $InstanceRoot -PathType Container) -or -not (Test-Path -LiteralPath $statusInstanceFile -PathType Leaf)) {
    Write-Output "INSTANCE_READY=false"
    Write-Output ("INSTANCE_ROOT=" + $InstanceRoot)
    return
  }
  $identity = Get-InstanceIdentity -Root $InstanceRoot -AllowLegacyMarkerUpgrade
  if ($databasePortExplicit -and $DatabasePort -ne $identity.DatabasePort) {
    throw "INSTANCE_DATABASE_PORT_MISMATCH"
  }
  if ($webPortExplicit -and $WebPort -ne $identity.WebPort) {
    throw "INSTANCE_WEB_PORT_MISMATCH"
  }
  $instanceData = $identity.InstanceData
  $processValidation = $null
  if (Test-Path -LiteralPath $identity.ProcessFile -PathType Leaf) {
    $legacyRecord = if ($identity.LegacyMarker) {
      Get-LegacyProcessRecord -Identity $identity
    } else {
      $null
    }
    if ($null -ne $legacyRecord) {
      Assert-LegacyProcessRecordIsStale -Identity $identity -Record $legacyRecord
    } else {
      $processValidation = Get-ValidatedProcessRecord -Identity $identity
    }
  } else {
    $processValidation = $null
    $webListeners = @(Get-ListeningProcessIds -Port $identity.WebPort)
    if ($webListeners.Count -gt 0) {
      throw "PROCESS_RECORD_MISSING:web_port=$($identity.WebPort)"
    }
  }
  $pgState = Get-PostgresRuntimeState `
    -Root $identity.Root `
    -DataDir $identity.PgDataDir `
    -Port $identity.DatabasePort
  $webReady = $false
  if (
    $null -ne $processValidation -and
    $processValidation.WebListenerRunning
  ) {
    $webReady = Test-WebHealth -BaseUrl $identity.BaseUrl
  }
  Write-Output "INSTANCE_READY=true"
  Write-Output ("BASE_URL=" + [string]$instanceData.baseUrl)
  Write-Output ("DATABASE=" + [string]$instanceData.database)
  Write-Output ("MARKER=" + [string]$instanceData.marker)
  Write-Output ("DATABASE_PORT=" + [string]$instanceData.databasePort)
  Write-Output ("WEB_PORT=" + [string]$instanceData.webPort)
  Write-Output ("POSTGRES_READY=" + $pgState.Running)
  Write-Output ("POSTGRES_PID=" + [string]$pgState.Pid)
  Write-Output ("WEB_READY=" + $webReady)
  Write-Output ("MARKER_FORMAT=" + $(if ($identity.LegacyMarker) { "LEGACY" } else { "STRUCTURED" }))
  Write-Output ("ACCOUNTS_FILE=" + $identity.InstanceFile)
  Write-Output ("PROCESS_RECORD_PRESENT=" + (Test-Path -LiteralPath $identity.ProcessFile -PathType Leaf))
  if ($null -ne $processValidation) {
    Write-Output ("WEB_LAUNCHER_PID=" + [string]$processValidation.Record.webLauncherPid)
    Write-Output ("WEB_LISTENER_PID=" + [string]$processValidation.Record.webListenerPid)
    Write-Output ("WORKER_LAUNCHER_PID=" + [string]$processValidation.Record.workerLauncherPid)
    Write-Output ("INSTANCE_PROCESSES_LIVE=" + [string]$processValidation.LiveCount)
  } else {
    Write-Output "INSTANCE_PROCESSES_LIVE=UNKNOWN"
  }
}

if ($Action -eq "Start") {
  $existingInstance =
    Test-Path -LiteralPath (Join-Path $InstanceRoot "instance.local.json") -PathType Leaf
  if ($existingInstance) {
    $identity = Get-InstanceIdentity -Root $InstanceRoot -AllowLegacyMarkerUpgrade
    if ($databasePortExplicit -and $DatabasePort -ne $identity.DatabasePort) {
      throw "INSTANCE_DATABASE_PORT_MISMATCH"
    }
    if ($webPortExplicit -and $WebPort -ne $identity.WebPort) {
      throw "INSTANCE_WEB_PORT_MISMATCH"
    }
    $DatabasePort = $identity.DatabasePort
    $WebPort = $identity.WebPort
    Assert-PortsAllowed -DbPort $DatabasePort -HttpPort $WebPort
    if ($Acceptance) {
      throw "ACCEPTANCE_REQUIRES_FRESH_INSTANCE:run -Action Cleanup first"
    }
    $wasLegacyMarker = [bool]$identity.LegacyMarker
    if ($identity.LegacyMarker) {
      $identity = Upgrade-LegacyInstanceIdentity -Identity $identity
      Write-Step "LEGACY_INSTANCE_MARKER_UPGRADED"
    }
    $instanceData = $identity.InstanceData
    $processValidation = $null
    if (Test-Path -LiteralPath $identity.ProcessFile -PathType Leaf) {
      $legacyRecord = if ($wasLegacyMarker) {
        Get-LegacyProcessRecord -Identity $identity
      } else {
        $null
      }
      if ($null -ne $legacyRecord) {
        Assert-LegacyProcessRecordIsStale -Identity $identity -Record $legacyRecord
        Archive-ProcessFile -Identity $identity -Prefix "preview-process-legacy"
        Write-Step "LEGACY_PROCESS_RECORD_ARCHIVED"
      } else {
        $processValidation = Get-ValidatedProcessRecord -Identity $identity
      }
    }
    $pgState = Get-PostgresRuntimeState `
      -Root $identity.Root `
      -DataDir $identity.PgDataDir `
      -Port $identity.DatabasePort
    if (
      $null -ne $processValidation -and
      $processValidation.WebListenerRunning -and
      (Test-WebHealth -BaseUrl $identity.BaseUrl)
    ) {
      Write-Step "PREVIEW_ALREADY_RUNNING"
      Write-PreviewSummary -InstanceData $instanceData
      return
    }
    if ($null -ne $processValidation -and $processValidation.LiveCount -gt 0) {
      throw "INSTANCE_PROCESSES_STILL_RUNNING"
    }
    $webListeners = @(Get-ListeningProcessIds -Port $identity.WebPort)
    if ($webListeners.Count -gt 0) {
      throw "WEB_PORT_OWNED_BY_OTHER_PROCESS:port=$($identity.WebPort)"
    }
    if (-not $pgState.Running) {
      $pgState = Start-IsolatedPostgres `
        -Root $identity.Root `
        -DataDir $identity.PgDataDir `
        -Port $identity.DatabasePort `
        -LogPath (Join-Path $identity.Root "postgresql-$($identity.DatabasePort).log")
    }
    if (-not $pgState.Running) {
      throw "POSTGRESQL_IDENTITY_UNVERIFIED:port=$($identity.DatabasePort)"
    }
    Start-PreviewRunner `
      -InstanceData $instanceData `
      -Identity $identity `
      -RunAcceptance $false
    Write-PreviewSummary -InstanceData $instanceData
    return
  }

  Assert-PortsAllowed -DbPort $DatabasePort -HttpPort $WebPort
  Initialize-IsolatedInstance
  $identity = Get-InstanceIdentity -Root $InstanceRoot
  $instanceData = $identity.InstanceData
  $pgState = Get-PostgresRuntimeState `
    -Root $identity.Root `
    -DataDir $identity.PgDataDir `
    -Port $identity.DatabasePort
  if (-not $pgState.Running) {
    throw "POSTGRESQL_IDENTITY_UNVERIFIED_AFTER_INIT"
  }
  Start-PreviewRunner `
    -InstanceData $instanceData `
    -Identity $identity `
    -RunAcceptance ([bool]$Acceptance)
  Write-PreviewSummary -InstanceData $instanceData
  return
}

if ($Action -eq "Status") {
  Show-Status
  return
}

if ($Action -eq "Stop" -or $Action -eq "Cleanup") {
  if (-not (Test-Path -LiteralPath $InstanceRoot -PathType Container)) {
    Write-Output "INSTANCE_EXISTS=false"
    return
  }
  $lifecycleIdentity = $null
  try {
    $identity = Get-InstanceIdentity -Root $InstanceRoot
    $lifecycleIdentity = $identity
    if ($databasePortExplicit -and $DatabasePort -ne $identity.DatabasePort) {
      throw "INSTANCE_DATABASE_PORT_MISMATCH"
    }
    if ($webPortExplicit -and $WebPort -ne $identity.WebPort) {
      throw "INSTANCE_WEB_PORT_MISMATCH"
    }
    $DatabasePort = $identity.DatabasePort
    $WebPort = $identity.WebPort
    Assert-PortsAllowed -DbPort $DatabasePort -HttpPort $WebPort

    # All identity, listener, process and PostgreSQL checks complete before any stop/delete mutation.
    $plan = Get-ValidatedLifecyclePlan -Identity $identity
    Stop-VerifiedPreviewProcesses -Plan $plan
    $postProcessStop = Get-RequiredProcessIdentityRecord -Identity $identity
    if ($postProcessStop.LiveCount -ne 0) {
      throw "PREVIEW_PROCESSES_NOT_EXITED"
    }

    $pgBeforeStop = Get-PostgresRuntimeState `
      -Root $identity.Root `
      -DataDir $identity.PgDataDir `
      -Port $identity.DatabasePort
    if ($pgBeforeStop.Running -ne $plan.Postgres.Running) {
      throw "POSTGRES_STATE_CHANGED_BEFORE_STOP"
    }
    if (
      $pgBeforeStop.Running -and
      (
        [int]$pgBeforeStop.Pid -ne [int]$plan.Postgres.Pid -or
        [int64]$pgBeforeStop.StartFileTimeUtc -ne [int64]$plan.Postgres.StartFileTimeUtc
      )
    ) {
      throw "POSTGRES_STATE_CHANGED_BEFORE_STOP"
    }
    if ($pgBeforeStop.Running) {
      Stop-IsolatedPostgres `
        -Root $identity.Root `
        -DataDir $identity.PgDataDir `
        -Port $identity.DatabasePort `
        -ExpectedState $pgBeforeStop
    }

    if ($Action -eq "Stop") {
      Write-Output "PREVIEW_STOPPED=true"
      Write-Output ("INSTANCE_ROOT=" + $identity.Root)
      return
    }

    $cleanupIdentity = Get-InstanceIdentity -Root $InstanceRoot
    $remainingWebPorts = @(Get-ListeningProcessIds -Port $cleanupIdentity.WebPort)
    if ($remainingWebPorts.Count -gt 0) {
      throw ("WEB_PORT_STILL_IN_USE:" + ($remainingWebPorts -join ","))
    }
    $remainingDbPorts = @(Get-ListeningProcessIds -Port $cleanupIdentity.DatabasePort)
    if ($remainingDbPorts.Count -gt 0) {
      throw ("DATABASE_PORT_STILL_IN_USE:" + ($remainingDbPorts -join ","))
    }
    $cleanupProcess = Get-RequiredProcessIdentityRecord -Identity $cleanupIdentity
    if ($cleanupProcess.LiveCount -ne 0) {
      throw "PREVIEW_PROCESSES_NOT_EXITED"
    }
    $resolvedRoot = Assert-InstanceRootPath -Path $cleanupIdentity.Root -MustExist
    if (-not (Test-Path -LiteralPath $cleanupIdentity.MarkerFile -PathType Leaf)) {
      throw "REFUSING_CLEANUP_WITHOUT_MARKER"
    }
    $markerFileFull = Assert-RegularFile -Path $cleanupIdentity.MarkerFile -Label "instance-marker"
    $markerContent = [IO.File]::ReadAllText($markerFileFull, [Text.Encoding]::UTF8)
    $null = Assert-TreeHasNoReparsePoints -Root $resolvedRoot
    $rootOfRoot = [IO.Path]::GetPathRoot($resolvedRoot)
    if ($resolvedRoot -eq $rootOfRoot) {
      throw "REFUSING_CLEANUP_ROOT_PATH"
    }
    $topLevelItems = @(Get-ChildItem -LiteralPath $resolvedRoot -Force -ErrorAction Stop)
    foreach ($item in $topLevelItems) {
      if (Test-NormalizedPathEqual $item.FullName $markerFileFull) {
        continue
      }
      $childFull = Assert-PathWithin `
        -Candidate $item.FullName `
        -Root $resolvedRoot `
        -Label "cleanup-child"
      Assert-NoReparsePoints -Path $childFull -MustExist | Out-Null
      Remove-Item -LiteralPath $childFull -Recurse -Force
    }
    if (-not (Test-Path -LiteralPath $markerFileFull -PathType Leaf)) {
      throw "REFUSING_CLEANUP_WITHOUT_MARKER"
    }
    $markerAfter = [IO.File]::ReadAllText(
      (Assert-RegularFile -Path $markerFileFull -Label "instance-marker"),
      [Text.Encoding]::UTF8
    )
    if ($markerAfter -cne $markerContent) {
      throw "INSTANCE_MARKER_CHANGED_BEFORE_CLEANUP"
    }
    Assert-NoReparsePoints -Path $markerFileFull -MustExist | Out-Null
    Remove-Item -LiteralPath $markerFileFull -Force
    $remainingItems = @(Get-ChildItem -LiteralPath $resolvedRoot -Force -ErrorAction SilentlyContinue)
    if ($remainingItems.Count -gt 0) {
      throw "CLEANUP_INCOMPLETE"
    }
    Remove-Item -LiteralPath $resolvedRoot -Force
    if (Test-Path -LiteralPath $resolvedRoot) {
      throw "CLEANUP_INCOMPLETE"
    }
    Write-Output "PREVIEW_CLEANED=true"
    Write-Output ("REMOVED_INSTANCE_ROOT=" + $resolvedRoot)
  } catch {
    Record-LifecycleFailure -Identity $lifecycleIdentity -Message $_.Exception.Message
    throw
  }
}
