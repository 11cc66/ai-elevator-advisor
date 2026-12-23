# 旧楼加装 MVP 本机隔离演示 R1

## 范围

本流程用于在 Windows 本机启动一个完全隔离的旧楼加装 MVP 演示环境，覆盖：

- 独立 PostgreSQL 18 实例（仅监听 `127.0.0.1`，默认端口 `55680`）
- 正式 Web/Worker/Maintenance/PgBoss 角色、登录绑定和 ACL
- Prisma 迁移（42 条）及已验收的受控 SQL 顺序
- 独立专用 Worker 队列与独立 Next.js 构建目录
- 合成管理员、客户、销售、另一销售、项目审核员账号
- 合成演示目录与受控 390px 验收脚本
- 启动、状态、停止和安全清理命令

生产边界不变：不接真实 TOS、不接真实 AI/OCR、不使用真实客户数据、不执行生产部署；生产对象存储继续执行 `OBJECT_STORAGE_REQUIRED`。

## 快速启动

在候选工作树根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1
```

该命令会：

1. 准备独立 PostgreSQL 实例、角色/ACL、迁移、受控 SQL 和合成账号；
2. 通过现有的 `apps/web/scripts/run-tri-role-external-e2e.ps1` 完成三角色预检；
3. 运行 390px 预览冒烟用例；
4. 保留隔离 Web 和 Worker 运行，输出本机预览地址。

默认实例目录：

```text
%LOCALAPPDATA%\ai-elevator-advisor\old-building-mvp-preview
```

默认端口：

- PostgreSQL：`55680`
- Web：`3550`
- Worker 队列：每次初始化生成的 `gz-mvp-preview-<suffix>`

脚本会拒绝共享/既有演示端口，包括 `5432`、`3485`–`3489`、`3499`、`3517`、`3518`、`3520`–`3522`、`55600`、`55602`、`55630`、`55634`。如需其它隔离端口，可显式传入：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1 `
  -DatabasePort 55681 `
  -WebPort 3551 `
  -InstanceRoot "$env:LOCALAPPDATA\ai-elevator-advisor\old-building-mvp-preview-3551"
```

## 完整 390px 验收

首次启动全新实例时加 `-Acceptance`：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1 -Acceptance
```

`-Acceptance` 只允许在未初始化的新实例上执行。需要重跑时，先执行清理或换一个 `-InstanceRoot`。

验收脚本按以下顺序运行：

1. `requirement-missing-basis-guangzhou.spec.ts`
2. `old-building-screening-comparison.spec.ts`
3. `old-building-screening-survey-r1.spec.ts`
4. `old-building-requirement-survey-closure-r1.spec.ts`
5. `admin-first-sales-assignment.spec.ts`
6. `quote-adjustment-revision-r1.spec.ts`
7. `quote-adjustment-stale-response-r1.spec.ts`
8. `old-building-mvp-preview-smoke.spec.ts`

覆盖需求确认与缺失追问、初筛与预算/轮椅对比、销售交接、首次勘察与资料闭环、报价审核与手动发布、客户「需要调整」、修订审核与新版发布、重复/并发修订、跨项目权限拒绝、换版后旧回应写入 `409` 拒绝，以及客户/销售/管理员/审核员 390px 入口可达性。

成功后 Web 和 Worker 保持运行，可直接继续手工试用；验收结束后可用停止命令关闭，或直接继续试用。

## 实际执行顺序

脚本在 `$InstanceRoot\logs` 留下每一步原始日志，实际顺序如下：

1. 端口与目标目录检查；禁止使用共享数据库端口和既有演示端口。
2. `initdb.exe` 初始化独立数据目录；`pg_ctl.exe` 仅监听 `127.0.0.1`。
3. 执行 `02-roles.sql`；创建应用数据库，Owner 为 `elevator_owner`；设置 `public` schema Owner。
4. 执行 `03-login-role-bindings.sql` 和登录角色口令绑定。
5. `pnpm exec prisma validate`、`pnpm exec prisma migrate deploy`（42 条）、`pnpm exec prisma migrate status`。
6. 执行 `02b-database-ownership-post-migration.sql`，核对迁移数为 `42`。
7. 依次执行：
   - `pnpm --filter @elevator/web db:seed`
   - `pnpm --filter @elevator/web db:seed:mvp-roles`
   - `pnpm --filter @elevator/web db:seed:permissions`
   - `pnpm --filter @elevator/web exec tsx scripts/seed-sales-handoff-review-demo.ts`
   - `pnpm --filter @elevator/web demo:catalog:initialize`
8. 写入随机隔离 marker 到 `system_metadata`。
9. 执行安全对象与正式运行时 ACL：
   - `03-security-support.sql`
   - `03-security-functions.sql`
   - `04-command-functions.sql`
   - `05-context-guards.sql`
   - `06-acl-signature-closure.sql`
   - `09-formal-runtime-acl.sql`
10. PgBoss 气泡初始化：
    - `11a-pgboss-pre-bootstrap-verification.sql`
    - 临时打开 `elevator_pgboss_installer_login_v2` 登录窗口
    - `pnpm --filter @elevator/worker db:bootstrap:pgboss`
    - `10-runtime-identity-verification.sql`
    - 关闭 installer 登录窗口
    - 重新执行 `09-formal-runtime-acl.sql`
    - `11b-pgboss-post-bootstrap-verification.sql`
11. 受控合同：`07-contract.sql`。
12. 候选 SQL 严格按以下顺序执行：
    - `12-sales-assignment-command-candidate.sql`
    - `16-sales-quote-command-candidate.sql`
    - `18-customer-quote-publication-candidate.sql`
    - `20-customer-quote-response-candidate.sql`
    - `22-sales-quote-response-followup-candidate.sql`
    - `24-survey-appointment-candidate.sql`
    - `26-survey-attendance-candidate.sql`
    - `28-survey-attendance-checklist-candidate.sql`
    - `30-survey-document-review-candidate.sql`
    - `32-project-reviewer-assignment-candidate.sql`
    - `34-sales-handoff-review-summary-candidate.sql`
    - `36-sales-quote-response-context-identity-fix.sql`
    - `38-customer-quote-adjustment-response-candidate.sql`
    - `39-sales-quote-adjustment-revision-candidate.sql`
    - `40-sales-quote-adjustment-revision-verification.sql`
    - `41-customer-quote-pending-list-candidate.sql`
    - `42-customer-quote-pending-list-verification.sql`
    - `43-sales-quote-selected-configuration-candidate.sql`
    - `44-sales-quote-selected-configuration-verification.sql`
    - `45-customer-quote-adjustment-note-candidate.sql`
    - `46-customer-quote-adjustment-note-verification.sql`
    - `47-sales-quote-customer-facing-note-save-candidate.sql`
    - `48-sales-quote-customer-facing-note-read-candidate.sql`
    - `49-sales-quote-customer-facing-note-verification.sql`
    - `50-customer-quote-confirmation-candidate.sql`
    - `51-sales-contract-preparation-draft-candidate.sql`
    - `52-quote-confirmation-contract-preparation-verification.sql`
    - `53-sales-contract-preparation-item-followup-candidate.sql`
    - `54-sales-contract-preparation-item-followup-verification.sql`
    - `55-contract-preparation-internal-review-candidate.sql`
    - `56-contract-preparation-internal-review-verification.sql`
    - `57-sales-handoff-reassignment-candidate.sql`
    - `58-sales-handoff-reassignment-verification.sql`
    - `59-contract-preparation-review-sheet-read-candidate.sql`
    - `60-contract-preparation-review-sheet-read-verification.sql`
    - `61-survey-attendance-current-assignee-read-candidate.sql`
    - `62-survey-attendance-current-assignee-read-verification.sql`
13. 写入隔离 `sales_security.actor_hmac_key`。
14. 通过现有 `run-tri-role-external-e2e.ps1` 执行三角色目标预检，启动专用 Worker 和 Web，运行选定的 390px 用例。

隔离运行器每次启动使用独立 `.p13-releases/old-building-mvp-preview-<port>-<timestamp>` 构建目录，避免复用开发缓存造成 HMR 重复刷新；同时使用独立私有存储、独立 Playwright 输出和独立日志。上传相关验收在隔离进程内使用测试专用 COMMAND 扫描器，不修改生产扫描门禁或配置文件。

## 合成账号与手工试用

账号和密码只写入本机实例目录下的 `instance.local.json`，不会写入仓库、Git、PR 或普通日志。查看该文件中的 `accounts` 字段：

- 管理员：`SYSTEM_ADMIN`
- 客户：`CUSTOMER_ACCOUNT`
- 销售：等待管理员分配项目
- 另一销售：用于验证未授权销售访问拒绝
- 项目审核员：由管理员在项目审核员面板中分配 `QUOTE_REVIEWER` / `SURVEY_REVIEWER`

销售和审核员在尚未被管理员分配到项目前，访问项目或工作台会按权限边界跳转到 `/admin/forbidden`；这是预期行为，不是账号或预览异常。管理员把销售加入当前项目、把审核员加入项目后，对应账号才能进入该项目工作台/审核入口。

最短手工试用顺序：

1. 客户登录，在 390px 页面新建旧楼加装项目，完成 AI 需求补答、确认需求、生成初步选型并提交销售交接。
2. 管理员登录，在销售工作台完成销售资格与项目销售分配，并在项目页把审核员加入项目。
3. 销售登录，打开项目交接，完成首次跟进、勘察预约/到场、清单项与资料收齐；客户上传合成 PDF；Worker 完成识别；审核员处理资料退回/齐全。
4. 销售保存报价草稿并提交内部审核；审核员独立审核；销售手动发布。
5. 客户在 390px 页面选择「需要调整」；销售处理并创建修订草稿；审核员审核后再由销售手动发布；客户刷新项目查看新版，旧版本与原回应保留历史绑定。

## 状态、停止与清理

查看状态（不输出密码）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1 -Action Status
```

停止 Web、Worker 和隔离 PostgreSQL，保留数据目录：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1 -Action Stop
```

停止并删除本脚本创建的隔离实例目录：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\operations\old-building-mvp-preview-r1\start-preview.ps1 -Action Cleanup
```

`Cleanup` 仅删除包含 `.old-building-mvp-preview-instance` 标记且目录名以 `old-building-mvp-preview` 开头的目录；否则拒绝执行。它不会停止或删除任何共享数据库、既有演示实例或主工作树文件。

自定义实例目录时，在 `Status` / `Stop` / `Cleanup` 命令中传入相同的 `-InstanceRoot`。

### 生命周期身份校验与失败保护

`Start`、`Stop`、`Status` 和 `Cleanup` 在修改进程、数据库或文件前执行同一组身份校验：

- 规范化实例根路径，拒绝驱动器根目录、非法目录名、UNC/设备路径，以及根目录或任一父路径上的重解析点（junction、symlink、mount point）。
- 校验 `.old-building-mvp-preview-instance`、`instance.local.json`、实例 ID、隔离 marker、数据库名、host、端口、四条数据库 URL 对应的登录角色、Worker 队列和私有存储路径；受保护端口始终拒绝。
- Web/Worker 的进程身份只以启动时持久化的 `preview-process.local.json` 为准，校验实例 ID、marker、PID、进程启动时间、命令指纹、父子进程树和 Web 监听归属；实例日志只用于契约诊断，不用于重建或猜测 PID。每次 Start 生成独立 `startupId` 和 `web\<startupId>` / `worker\<startupId>` 日志目录，新进程记录（schema 3）绑定该启动标识；旧 schema 2 记录继续按原固定日志路径只读兼容。PostgreSQL 通过 `postmaster.pid`、实际数据目录、端口监听归属和进程命令行核验。
- 活动实例中，若记录 PID 已被启动时间不同的进程复用，立即拒绝并保留现场；已停止记录中启动时间不同的同号进程视为无关进程，不触碰，也不阻止在全部原记录进程退出且端口空闲后的 Stop/Start/Cleanup。
- 旧的纯文本 marker 和陈旧进程记录只允许在 `Start` 时升级/归档；若旧进程记录中的 PID 仍在运行或端口被占用，立即拒绝，不终止未知进程。
- `Stop`、`Cleanup` 和启动失败回滚都要求持久化进程身份记录存在且完整。记录缺失或损坏时，旧日志只保留作诊断；无法证明实例进程已全部退出时立即拒绝，不停止数据库、不删除目录。
- 启动失败回滚只接受本次 `startupId` 对应且已经落盘的进程身份；上一轮成功日志即使保留，也不会授权本轮回滚。证据不足时保留现场并报错。

失败时命令返回非零退出码并保留实例目录、数据库、marker、进程记录和日志：

- 缺少或篡改 marker、错误目录、父路径或实例树中的重解析点、陈旧或复用 PID、端口被其他进程占用时，不停止进程、不停止数据库、不删除文件。
- `taskkill` 非零退出或仍检测到本实例进程时，立即报 `PREVIEW_PROCESS_STOP_FAILED`，不继续停止 PostgreSQL。
- `pg_ctl stop` 非零退出或端口/进程仍在时，报 `POSTGRESQL_STOP_FAILED`，保留数据目录和进程记录。
- 失败详情写入实例 `logs\lifecycle-failures.log`、`logs\process-stop.log` 或 `logs\postgres-stop.log`（如日志目录仍完整）。

`Stop` 成功后保留 `preview-process.local.json` 作为已核验进程全部退出的证明，同时保留 PostgreSQL 数据目录、marker、实例记录和私有存储；再次执行同一实例的 `Start` 会先归档旧的停止记录，再启动并写入本次进程身份。`Cleanup` 只有在进程身份记录再次验证全部进程已退出、Web/数据库端口全部释放、整棵实例树无重解析点后，才删除实例内容，并把 marker 留到最后删除。

## 常见问题

- 端口被占用：改用未占用的隔离端口，脚本不会复用或清理既有演示端口。
- 上传返回扫描器未配置：必须通过本脚本启动的隔离 runner，脚本会注入测试专用扫描器；不要修改生产配置来绕过。
- `-Acceptance` 报要求全新实例：先执行 `-Action Cleanup`，或为验收指定新的 `-InstanceRoot`。
- 预览退出后日志位置：`$InstanceRoot\logs`（脚本与 runner 日志）、`$InstanceRoot\web\<startupId>\`（Web 实例日志、stdout/stderr 与 Playwright 日志）、`$InstanceRoot\worker\<startupId>\`（Worker 实例日志与 stdout/stderr）；旧 schema 2 实例仍使用 `web\` / `worker\` 根目录。

## 已复用的升级证据

本候选树的改动限于测试夹具、运行脚本和本说明，不包含 Prisma Migration、运行时代码或 ACL 变更。因此继续复用 PR #76 → PR #77 原库升级验收证据（原库应用 `20261218110000_quote_adjustment_revision` 与 SQL `39`/`40`，既有记录、金额、版本绑定、角色权限保持不变，升级前未处理调整请求可继续处理并完成修订发布）。
