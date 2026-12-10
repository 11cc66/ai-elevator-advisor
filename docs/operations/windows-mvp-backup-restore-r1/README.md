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

先拒绝 symlink、Junction 或 Reparse Point：

```powershell
$sourceRoot = Get-Item -LiteralPath $sourceStorage
if (
  -not $sourceRoot.PSIsContainer -or
  ($sourceRoot.Attributes -band [IO.FileAttributes]::ReparsePoint)
) {
  throw 'SOURCE_STORAGE_IDENTITY_INVALID'
}

$storageBackup = Join-Path $evidenceRoot 'private-storage'
if (Test-Path -LiteralPath $storageBackup) {
  throw 'STORAGE_BACKUP_ALREADY_EXISTS'
}
Copy-Item -LiteralPath $sourceStorage `
  -Destination $storageBackup -Recurse
```

生成相对路径、大小和 SHA-256 清单：

```powershell
$files = Get-ChildItem -LiteralPath $storageBackup -Recurse -File
$manifest = foreach ($file in $files) {
  [pscustomobject]@{
    Path = $file.FullName.Substring(
      $storageBackup.Length
    ).TrimStart('\', '/').Replace('\', '/')
    Length = $file.Length
    Sha256 = (Get-FileHash `
      -LiteralPath $file.FullName -Algorithm SHA256).Hash
  }
}
$manifest |
  ConvertTo-Json -Depth 4 |
  Set-Content -LiteralPath `
    (Join-Path $evidenceRoot 'storage-manifest.json') `
    -Encoding UTF8
```

## 5. 新建恢复集群

不得覆盖源实例：

```powershell
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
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

```powershell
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

Copy-Item -LiteralPath $storageBackup `
  -Destination $restoreStorage -Recurse

$restoreEnd = Get-Date
($restoreEnd - $restoreStart).TotalSeconds
```

`--single-transaction --exit-on-error` 保证数据库恢复失败时不会留下部分
Schema。文件目录只在数据库恢复成功后复制到新的空目录。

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

