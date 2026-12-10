# Windows MVP 可复跑启动 R1

## 状态与范围

```text
BASELINE: f65309d91b95f402e8aa9402d8f88ca2991810cd
SCOPE: isolated PostgreSQL / local private storage / synthetic DEMO data
PRODUCTION DEPLOYMENT: NOT AUTHORIZED
SHARED DATABASE: NOT USED
```

本说明把空库初始化、正式运行角色、pg-boss、Web/Worker 启动和两条浏览器
回归串成一条 Windows 可复跑路径。所有账号、项目和 PDF 均为合成
`DEMO_MOCK` 数据。

本轮实际冷启动结果与原始日志见
[`COLD_START_REPORT.md`](COLD_START_REPORT.md)。

## 凭据来源

不要把密码写进命令历史或仓库。使用本机未提交环境文件：

```powershell
$env:WINDOWS_MVP_ENV_FILE = '<absolute path to local .env.local>'
```

该文件至少提供：

```text
BETTER_AUTH_SECRET
DEV_ADMIN_USERNAME
DEV_ADMIN_PASSWORD
DEMO_CUSTOMER_USERNAME
DEMO_CUSTOMER_PASSWORD
DEMO_SALES_USERNAME
DEMO_SALES_PASSWORD
DEMO_SALES_OTHER_USERNAME
DEMO_SALES_OTHER_PASSWORD
SALES_HANDOFF_COMMAND_MODE
SALES_HANDOFF_CLAIM_KEY_ID
SALES_HANDOFF_CLAIM_SECRET_HEX
```

数据库连接使用环境变量占位，示例中不包含真实密码：

```powershell
$env:WINDOWS_MVP_OWNER_DATABASE_URL =
  'postgresql://<dba-login>:<url-encoded-password>@127.0.0.1:55442/<database>?schema=public'
$env:WINDOWS_MVP_WORKER_DATABASE_URL =
  'postgresql://elevator_worker_login_v2:<url-encoded-password>@127.0.0.1:55442/<database>?schema=public'
$env:WINDOWS_MVP_BASE_URL =
  'http://127.0.0.1:3467'
$env:WINDOWS_MVP_QUEUE =
  '<round-specific-system-queue>'
```

`WINDOWS_MVP_ENV_FILE` 中的 `DATABASE_URL` 必须使用
`elevator_web_login_v2`；`MAINTENANCE_DATABASE_URL` 必须使用
`elevator_maintenance_login_v2`。运行器会把两者改写到本轮显式数据库地址。

## 1. 准备全新 PostgreSQL 实例

只对一次性本地实例执行。不得对共享或生产数据库执行角色、ACL、Migration
或初始化 SQL。

```powershell
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
$pgData = '<temporary-cluster-data-directory>'
$pgLog = '<temporary-cluster-log-path>'

& "$pgBin\initdb.exe" `
  -D $pgData `
  -U "<temporary-superuser>" `
  --auth=trust `
  --encoding=UTF8 `
  --no-locale

& "$pgBin\pg_ctl.exe" start `
  -D $pgData `
  -l $pgLog `
  -o '-p 55442' `
  -w

& "$pgBin\pg_isready.exe" -h 127.0.0.1 -p 55442
```

记录并保存：

```sql
SELECT current_database(),
       (SELECT oid FROM pg_database WHERE datname = current_database()),
       (SELECT system_identifier FROM pg_control_system()),
       current_setting('server_version');
```

## 2. 空库顺序

在下述命令中：

- `$psql` 是 PostgreSQL 18 的 `psql.exe`；
- `$db` 是全新隔离数据库名；
- `$ops` 是 `docs/operations/sales-handoff-persistent-binding-r1`。

### 2.1 角色和数据库所有权

```powershell
& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d postgres -X -v ON_ERROR_STOP=1 -f "$ops/02-roles.sql"

& "$pgBin\createdb.exe" -h 127.0.0.1 -p 55442 `
  -U "<temporary-superuser>" -O elevator_owner `
  -E UTF8 -T template0 $db

& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -v ON_ERROR_STOP=1 `
  -c 'ALTER SCHEMA public OWNER TO "elevator_owner";'

& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -v ON_ERROR_STOP=1 `
  -f "$ops/03-login-role-bindings.sql"
```

全新安装直接从 `elevator_owner` 建库，不执行旧库专用的
`02-database-ownership.sql`。不要在迁移前伪造 `_prisma_migrations`。

### 2.2 Migration

临时启用迁移 LOGIN，然后使用该 LOGIN 执行全部 32 个迁移：

```powershell
& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -c 'ALTER ROLE "elevator_migration_login_v2" LOGIN;'

$env:DATABASE_URL =
  "postgresql://elevator_migration_login_v2:<url-encoded-password>@127.0.0.1:55442/${db}?schema=public"

pnpm exec prisma migrate deploy

& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -v ON_ERROR_STOP=1 `
  -v ("expected_database=" + $db) `
  -v expected_migration_count=32 `
  -f "$ops/02b-database-ownership-post-migration.sql"
```

### 2.3 Seed 与隔离 marker

`DATABASE_URL` 仍指向临时迁移 LOGIN：

```powershell
$env:DATABASE_URL =
  "postgresql://elevator_migration_login_v2:<url-encoded-password>@127.0.0.1:55442/${db}?schema=public"
$env:NODE_ENV = 'test'

pnpm --filter @elevator/web db:seed
pnpm --filter @elevator/web db:seed:mvp-roles
pnpm --filter @elevator/web db:seed:permissions
pnpm --filter @elevator/web exec tsx scripts/seed-sales-handoff-review-demo.ts
```

把随机隔离 marker 作为 `system_metadata` 中唯一
`test_database_marker` 写入。marker 必须由操作员先创建，Seed 不得创建
授权自身运行的 marker。

### 2.4 安全对象、Contract 和 Candidate SQL

按以下顺序执行，每一文件使用新连接、`ON_ERROR_STOP=1` 和精确数据库身份：

```text
03-security-support.sql
03-security-functions.sql
04-command-functions.sql
05-context-guards.sql
06-acl-signature-closure.sql
09-formal-runtime-acl.sql
09d-worker-extraction-field-acl-upgrade.sql
09e-field-review-lock-acl-upgrade.sql
09f-document-diff-manual-review-acl.sql
```

Claim key 通过受控数据库步骤写入 `sales_security.actor_hmac_key`。密钥只
从 `WINDOWS_MVP_ENV_FILE` 读取，禁止打印十六进制值。

### 2.5 pg-boss

```powershell
& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -v ON_ERROR_STOP=1 `
  -f "$ops/11a-pgboss-pre-bootstrap-verification.sql"

& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -c 'ALTER ROLE "elevator_pgboss_installer_login_v2" LOGIN;'

$env:PGBOSS_INSTALL_DATABASE_URL =
  "postgresql://elevator_pgboss_installer_login_v2:<url-encoded-password>@127.0.0.1:55442/${db}?schema=public"
$env:PGBOSS_MANAGED_EXTERNALLY = 'true'
$env:WORKER_QUEUE_NAME = $env:WINDOWS_MVP_QUEUE

pnpm --filter @elevator/worker db:bootstrap:pgboss

& $psql -h 127.0.0.1 -p 55442 -U "<temporary-superuser>" `
  -d $db -X -c 'ALTER ROLE "elevator_pgboss_installer_login_v2" NOLOGIN;'
```

重新执行 `09-formal-runtime-acl.sql`，再执行
`11b-pgboss-post-bootstrap-verification.sql`。Require `POPULATED`、pg-boss
owner=`elevator_pgboss_owner` 和 15 分钟 `file-maintenance` schedule。

### 2.6 Contract 与 Candidate SQL

pg-boss 验证完成后，记录并设置
`sales_handoff.contract_evidence_sha256`，执行 `07-contract.sql`。全新库应
存在旧项目唯一索引、不存在 legacy `elevator_app` 时，Contract 才能完成。
随后依次执行：

```text
12 through 37 in numeric order
```

### 2.7 运行身份验证与 DEMO catalog

分别以 Web、Worker、Maintenance、Migration 和临时 pg-boss installer LOGIN
执行 `10-runtime-identity-verification.sql`。完成后把 Migration 和
installer 恢复为 `NOLOGIN`。

使用临时迁移 LOGIN 和本机管理员账号初始化 DEMO catalog：

```powershell
$env:DEMO_CATALOG_ADMIN_USERNAME = $env:DEV_ADMIN_USERNAME
$env:DEMO_CATALOG_INIT_CONFIRM = 'INITIALIZE_DEMO_CATALOG'
pnpm --filter @elevator/web demo:catalog:initialize
```

## 3. 启动并复跑

运行器复用现有数据库、端口、marker、正式运行角色和监听进程预检。启动前
必须满足：

- Owner、Web、Worker 的 host、port、database 完全一致；
- Web 和 Worker 的 marker 相同；
- Worker `current_user=elevator_worker_runtime_v2`；
- Web `current_user=elevator_web_runtime_v2`；
- Web 与 Worker 使用同一个 `WORKER_QUEUE_NAME`；
- Web 与 Worker 使用同一个规范化私有存储根；
- 私有存储根是目录，不是 symlink、Junction 或 Reparse Point；
- Next build 目录是 `.p13-releases/` 下本轮唯一相对目录；
- Playwright 输出目录位于 Web 源码树之外，避免 Next dev 监听 trace 和截图
  写入后触发 Fast Refresh。

运行：

```powershell
$webRoot = '<repository-root>'
$roundEvidence = '<round-evidence-directory>'

& "$webRoot/apps/web/scripts/run-tri-role-external-e2e.ps1" `
  -EnvFile $env:WINDOWS_MVP_ENV_FILE `
  -OwnerDatabaseUrl $env:WINDOWS_MVP_OWNER_DATABASE_URL `
  -WorkerDatabaseUrl $env:WINDOWS_MVP_WORKER_DATABASE_URL `
  -WorkerQueueName $env:WINDOWS_MVP_QUEUE `
  -ExpectedDatabaseName '<isolated-database>' `
  -IsolationMarker '<isolated-marker>' `
  -BaseUrl $env:WINDOWS_MVP_BASE_URL `
  -PrivateStorageRoot "$roundEvidence/private-storage" `
  -ScreenshotDir "$roundEvidence/screenshots" `
  -WebLogDir "$roundEvidence/web" `
  -WorkerLogDir "$roundEvidence/worker" `
  -NextDistDir '.p13-releases/windows-mvp-rerun-r1' `
  -PlaywrightOutputDir "$roundEvidence/playwright-output" `
  -TestFile @(
    'tests/e2e/quote-response-revision.spec.ts',
    'tests/e2e/customer-login-return.spec.ts'
  ) `
  -StartWorker
```

运行器执行顺序：

1. 数据库目标、marker 和正式运行角色预检；
2. Worker 启动并等待 `worker.started`，核对三个队列；
3. Web 启动、health 200、登录页 200 和监听进程归属；
4. 运行完整报价回应/改期/到场/补件/审核业务链；
5. 复用业务链生成的合成项目和发布报价，运行登录回跳与跨项目拒绝。

`quote-response-revision.spec.ts` 会通过现有受控资格命令补齐
`SALES_QUALIFIED`。`customer-login-return.spec.ts` 在没有其他客户项目时会
通过管理员现有项目创建入口生成跨项目隔离夹具。

## 4. 冷启动与失败分类

无需手工打开页面或预热路由。运行器会等待 health 和登录页；Playwright
外部配置给页面断言 30 秒窗口；上传响应监听在文件选择前注册。业务断言
没有删除或跳过。

日志按阶段标记：

```text
RUN_PHASE_START=INFRASTRUCTURE_PRECHECK
RUN_PHASE_START=INFRASTRUCTURE_WORKER_START
RUN_PHASE_START=INFRASTRUCTURE_WEB_START
RUN_PHASE_START=BUSINESS_PLAYWRIGHT
RUN_PHASE_PASS=BUSINESS_PLAYWRIGHT
RUN_FAILURE phase=... error=...
```

`INFRASTRUCTURE_*` 表示目标、进程或就绪检查失败，此时不进入业务断言。
`BUSINESS_PLAYWRIGHT` 表示环境已就绪，失败属于业务或测试断言。

## 5. 清理

默认运行器在结束时停止本轮 Web 和 Worker，不影响其他端口上的演示。
如需保留：

```powershell
-KeepWebRunning -KeepWorkerRunning
```

停止 PostgreSQL 前先停止 Web 和 Worker：

```powershell
& "$pgBin\pg_ctl.exe" stop -D $pgData -m fast -w
```

