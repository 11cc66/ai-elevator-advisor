# Windows MVP 备份恢复步骤

## 状态与边界

```text
SOURCE REVISION: 71715a2018a48be77ab91a61f533bda7c3703245
SCOPE: disposable PostgreSQL + local private storage
PRODUCTION RESTORE: NOT AUTHORIZED
SHARED DATABASE: NOT USED
```

本流程用于一次性合成环境演练。数据库 dump、私有 PDF、凭据和运行配置只
保留在本机受控目录，不提交 Git。仓库只保存步骤和脱敏日志。

## 1. 固定版本与身份

```powershell
$mergeSha = '71715a2018a48be77ab91a61f533bda7c3703245'
$sourcePort = 55442
$restorePort = 55443
$sourceDatabase = '<source-database>'
$restoreDatabase = '<new-empty-database>'
$sourceStorage = '<source-private-storage>'
$restoreStorage = '<new-empty-private-storage>'
$evidenceRoot = '<local-evidence-directory>'
```

恢复前记录：

```sql
SELECT current_database(),
       (SELECT oid FROM pg_database WHERE datname = current_database()),
       (SELECT system_identifier FROM pg_control_system()),
       current_setting('server_version');
```

## 2. 确认源环境已停写

在开始备份前停止源 Web 和 Worker，并等待处理任务离开活动状态：

```sql
SELECT count(*)
FROM public.file_extraction
WHERE status NOT IN ('COMPLETED', 'FAILED');

SELECT count(*)
FROM pgboss.job
WHERE state IN ('created', 'retry', 'active');
```

两个计数都必须为 `0`。确认源 Web 端口无监听、源 Worker 进程不存在后，
才开始备份。数据库与文件备份必须在同一个停写窗口内完成。

## 3. PostgreSQL 备份

```powershell
$dumpPath = Join-Path $evidenceRoot 'source.dump'
$backupStart = Get-Date

& 'C:\Program Files\PostgreSQL\18\bin\pg_dump.exe' `
  -h 127.0.0.1 `
  -p $sourcePort `
  -U '<dba-login>' `
  -Fc `
  -f $dumpPath `
  $sourceDatabase

if ($LASTEXITCODE -ne 0) {
  throw 'PG_DUMP_FAILED'
}
```

记录：

```powershell
Get-Item -LiteralPath $dumpPath |
  Select-Object FullName, Length, LastWriteTime
Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256
```

## 4. 私有存储备份

在读取文件或执行 `Copy-Item` 前，必须从根目录开始逐项检查目录和文件。
检查到 Reparse Point 后立即中止，不把该路径的子项加入遍历队列：

```powershell
function Assert-NoReparsePoints {
  param([string]$RootPath)

  $root = Get-Item -LiteralPath $RootPath -Force
  if (-not $root.PSIsContainer) {
    throw "STORAGE_ROOT_NOT_DIRECTORY:$RootPath"
  }

  $pending = [Collections.Generic.Queue[string]]::new()
  $pending.Enqueue($root.FullName)
  $reparsePaths = [Collections.Generic.List[string]]::new()

  while ($pending.Count -gt 0) {
    $currentPath = $pending.Dequeue()
    $current = Get-Item -LiteralPath $currentPath -Force

    if (
      ($current.Attributes -band
        [IO.FileAttributes]::ReparsePoint) -ne 0
    ) {
      $reparsePaths.Add($current.FullName)
      continue
    }

    if ($current.PSIsContainer) {
      foreach (
        $child in Get-ChildItem `
          -LiteralPath $current.FullName -Force
      ) {
        $pending.Enqueue($child.FullName)
      }
    }
  }

  if ($reparsePaths.Count -gt 0) {
    throw (
      'STORAGE_REPARSE_POINT_REJECTED:' +
      ($reparsePaths -join ',')
    )
  }
}

function Get-StorageManifest {
  param([string]$RootPath)

  foreach (
    $file in Get-ChildItem `
      -LiteralPath $RootPath -Recurse -File -Force
  ) {
    [pscustomobject]@{
      Path = $file.FullName.Substring(
        $RootPath.Length
      ).TrimStart('\', '/').Replace('\', '/')
      Length = $file.Length
      Sha256 = (
        Get-FileHash `
          -LiteralPath $file.FullName -Algorithm SHA256
      ).Hash
    }
  }
}

function Assert-StorageManifestMatches {
  param(
    [object[]]$Expected,
    [object[]]$Actual
  )

  $difference = Compare-Object `
    @($Expected | Sort-Object Path) `
    @($Actual | Sort-Object Path) `
    -Property Path, Length, Sha256
  if ($difference) {
    throw 'RESTORE_STORAGE_MANIFEST_MISMATCH'
  }
}

Assert-NoReparsePoints $sourceStorage
$sourceManifest = @(Get-StorageManifest $sourceStorage)

$storageBackup = Join-Path $evidenceRoot 'private-storage'
if (Test-Path -LiteralPath $storageBackup) {
  throw 'STORAGE_BACKUP_ALREADY_EXISTS'
}
Copy-Item -LiteralPath $sourceStorage `
  -Destination $storageBackup -Recurse

Assert-NoReparsePoints $storageBackup
$backupManifest = @(Get-StorageManifest $storageBackup)
Assert-StorageManifestMatches $sourceManifest $backupManifest
```

把已验证的备份清单写入证据目录：

```powershell
$backupManifest |
  ConvertTo-Json -Depth 4 |
  Set-Content -LiteralPath `
    (Join-Path $evidenceRoot 'storage-manifest.json') `
    -Encoding UTF8
```

源清单在复制前生成；备份清单在复制后生成。两者必须具有完全相同的
相对路径、长度和 SHA-256。只有复制后清单校验通过，才允许删除源停写窗口
或进入恢复步骤。备份 manifest 是之后恢复目录逐项比对的唯一预期来源。

## 5. 新建恢复集群

不得覆盖源实例：

```powershell
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
$psql = Join-Path $pgBin 'psql.exe'
$restoreData = '<new-cluster-data-directory>'
$restorePostgresLog = '<new-cluster-log>'

& "$pgBin\initdb.exe" `
  -D $restoreData `
  -U '<temporary-superuser>' `
  --auth=trust `
  --encoding=UTF8 `
  --no-locale

& "$pgBin\pg_ctl.exe" start `
  -D $restoreData `
  -l $restorePostgresLog `
  -o "-p $restorePort" `
  -w
```

创建源 dump 引用的数据库角色和目标数据库。角色 SQL 使用仓库现有的
`02-roles.sql`、`03-login-role-bindings.sql`。目标数据库以
`elevator_owner` 为 owner，并把 `public` schema owner 设为
`elevator_owner`。

如果源 dump 中有受控函数或对象 owner 为源 DBA 角色 `postgres`，恢复集群
必须存在同名 DBA 角色；该角色可保持 `NOLOGIN`。

## 6. 恢复数据库与文件

在执行 `pg_restore` 前固定并核对 dump、集群与空库身份：

```powershell
$expectedDumpSha256 = '<backup-metadata dump SHA-256>'
$actualDumpSha256 = (
  Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256
).Hash
if ($actualDumpSha256 -ne $expectedDumpSha256) {
  throw "RESTORE_DUMP_HASH_MISMATCH:$actualDumpSha256"
}

$expectedClusterId = '<target pg_control_system system_identifier>'
$expectedDatabaseOid = '<target database OID>'
$expectedRestoreDatabase = $restoreDatabase
$targetContext = & $psql `
  -h 127.0.0.1 -p $restorePort `
  -U '<temporary-superuser>' -d $restoreDatabase `
  -X -A -t -F '|' -c @'
SELECT
  (SELECT system_identifier::text FROM pg_control_system()),
  current_database(),
  (SELECT oid::text FROM pg_database
   WHERE datname = current_database());
'@
if ($LASTEXITCODE -ne 0) {
  throw 'RESTORE_TARGET_CONTEXT_QUERY_FAILED'
}
$contextParts = $targetContext.Trim().Split('|')
if (
  $contextParts.Count -ne 3 -or
  $contextParts[0] -ne $expectedClusterId -or
  $contextParts[1] -ne $expectedRestoreDatabase -or
  $contextParts[2] -ne $expectedDatabaseOid
) {
  throw "RESTORE_TARGET_IDENTITY_MISMATCH:$targetContext"
}

$emptyTableCount = & $psql `
  -h 127.0.0.1 -p $restorePort `
  -U '<temporary-superuser>' -d $restoreDatabase `
  -X -A -t -c @'
SELECT count(*)
FROM pg_tables
WHERE schemaname = 'public';
'@
if ($LASTEXITCODE -ne 0 -or [int]$emptyTableCount -ne 0) {
  throw "RESTORE_TARGET_NOT_EMPTY:$emptyTableCount"
}

if (Test-Path -LiteralPath $restoreStorage) {
  throw 'RESTORE_STORAGE_ALREADY_EXISTS'
}

$savedManifestPath = Join-Path $evidenceRoot 'storage-manifest.json'
if (-not (Test-Path -LiteralPath $savedManifestPath)) {
  throw 'BACKUP_STORAGE_MANIFEST_MISSING'
}
$backupManifest = @(
  Get-Content -Raw -LiteralPath $savedManifestPath |
    ConvertFrom-Json
)

Assert-NoReparsePoints $storageBackup
$currentBackupManifest = @(Get-StorageManifest $storageBackup)
Assert-StorageManifestMatches `
  $backupManifest `
  $currentBackupManifest

$restoreStart = Get-Date

& "$pgBin\pg_restore.exe" `
  -h 127.0.0.1 `
  -p $restorePort `
  -U '<temporary-superuser>' `
  -d $restoreDatabase `
  --exit-on-error `
  --single-transaction `
  $dumpPath

if ($LASTEXITCODE -ne 0) {
  throw 'PG_RESTORE_FAILED'
}

if (Test-Path -LiteralPath $restoreStorage) {
  throw 'RESTORE_STORAGE_ALREADY_EXISTS'
}
New-Item -ItemType Directory -Path $restoreStorage | Out-Null
Assert-NoReparsePoints $restoreStorage

foreach ($child in Get-ChildItem -LiteralPath $storageBackup -Force) {
  Copy-Item -LiteralPath $child.FullName `
    -Destination $restoreStorage -Recurse
}

Assert-NoReparsePoints $restoreStorage
$restoreManifest = @(Get-StorageManifest $restoreStorage)
Assert-StorageManifestMatches $backupManifest $restoreManifest

$restoreEnd = Get-Date
($restoreEnd - $restoreStart).TotalSeconds
```

`--single-transaction --exit-on-error` 保证数据库恢复失败时不会留下部分
Schema。恢复存储目录只在数据库恢复成功后才创建；目录已存在时停止。复制
前、复制后都执行递归 Reparse Point 检查，复制后必须与备份 manifest 的
相对路径、长度和 SHA-256 完全一致。恢复入口在执行 `pg_restore` 前必须先
确认目标存储目录不存在，并使用本地保存的 manifest 重新核对当前备份树；
任一 Reparse Point 或清单差异都在数据库恢复和文件复制之前终止。

## 7. 启动前核对

恢复后必须逐项确认：

- 目标数据库名、OID 和新集群 system identifier；
- `public`/`sales_security`/`sales_command` owner；
- `pgboss` 及其全部表和 sequence owner；
- 正式 Web/Worker/Maintenance 运行角色有效；
- Migration 和 pg-boss installer 均为 `NOLOGIN`；
- `pgboss` queue、15 分钟 `file-maintenance` schedule；
- 源记录中的 `storageKey`、大小和 SHA-256 与恢复目录一致；
- 恢复前后的存储 manifest SHA-256 一致。

运行现有的：

```text
10-runtime-identity-verification.sql
11b-pgboss-post-bootstrap-verification.sql
```

数据库记录与文件目录的交叉核对必须在启动 Web/Worker 前完成。任一路径、
长度、SHA-256、集群身份或空库身份不一致时，停止恢复，不启动恢复版服务。

## 8. 启动恢复版 Web 和 Worker

在全新 worktree 中先安装锁定依赖并生成/构建共享包：

```powershell
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build:packages
```

沿用
[Windows MVP 可复跑启动](../windows-mvp-rerun-r1/README.md)
中的 `run-tri-role-external-e2e.ps1`，但：

- `OwnerDatabaseUrl` 指向恢复集群；
- `WorkerDatabaseUrl` 指向恢复集群；
- `PrivateStorageRoot` 指向恢复目录；
- `ExpectedDatabaseName` 使用恢复库名；
- `IsolationMarker` 使用 dump 中恢复出的 marker；
- `BaseUrl` 和 `NextDistDir` 使用新的端口与目录。

启动前预检必须显示 `owner`、Web 和 Worker 指向同一恢复库。

## 9. 恢复后验收

使用恢复前同一合成项目验证：

1. 普通客户登录，打开原项目；
2. 已发布报价、历史回应和 v2 审核结果可读；
3. 原 PDF 下载响应为 200，下载文件 SHA-256 等于数据库 checksum；
4. 非授权客户/跨项目访问返回 403；
5. 上传一份新的合成 PDF，恢复版 Worker 完成识别；
6. 补件状态和审核记录保持原值。

任何失败都应记录为 `FAIL`，不要用源环境数据替代恢复环境证据。

## 10. 清理

先停止恢复版 Web/Worker，再停止恢复版 PostgreSQL：

```powershell
& "$pgBin\pg_ctl.exe" stop -D $restoreData -m fast -w
```

源 Web/Worker 不应在恢复验收完成前重新开放写入。备份目录、源存储和恢复
存储都保留用于审计，除非另有明确清理授权。

