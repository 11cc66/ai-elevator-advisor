# 广州旧楼加装 · 前辈演示版 MVP（Windows 本机）

一页操作说明。演示只使用合成数据（`DEMO_MOCK`）、Windows 本机隔离实例，不接真实对象存储、不部署云端、不使用真实客户数据。

## 1. 本机入口与账号

- Web：<http://127.0.0.1:3630>（隔离实例 Web；PostgreSQL `55770`，实例目录 `%LOCALAPPDATA%\ai-elevator-advisor\old-building-mvp-preview-elder-demo-20261224`）
- 账号：实例目录内 `instance.local.json` 的 `accounts`（`admin` / `customer` / `sales` / `otherSales` / `reviewer`），密码只保存在本机，不写入仓库与日志。
- 隔离实例已完成 42 条 Prisma 迁移与受控 SQL `60 → 61 → 62`，默认冒烟通过（`old-building-mvp-preview-smoke.spec.ts` 1/1）。

## 2. 两个预置合成项目

| 用途 | 项目 | 入口 | 当前状态 |
|---|---|---|---|
| 从开头体验 | `DEMO_MOCK 广州旧楼加装·前辈演示（从头体验）` | <http://127.0.0.1:3630/projects/0642de30-d417-4b98-82b4-c8cdc16345b2/advisor> | 空项目，点「开始需求对话」即从第一条消息开始 |
| 已走通备用 | `DEMO_MOCK 前辈演示走查 MY0LA082` | <http://127.0.0.1:3630/projects/07d45f89-7f6c-4a92-9497-62a7f417261f> | 已走完全链路，含复核通过的合同准备核对单（v1 ¥520,000.00） |

- 「从头体验」项目归 `instance.local.json` 的 `accounts.customer` 账号；「已走通备用」项目由验收脚本创建的合成账号持有，账号与密码见实例目录内本机文件 `demo-walkthrough-accounts.local.json`（不写入仓库）。
- 三套合成角色（客户 / 负责销售 / 审核员）均可在 390px 窗口各自登录查看同一项目。

## 3. 最短点击路径（从头体验）

1. 客户登录 → 上面「从头体验」项目 → 「开始需求对话」→ 发送 `住宅旧楼加装，预算 35–36 万。`（应见预算 350000 / 360000，助手追问楼层，不重复问预算）。
2. 继续发送 `建筑 8 层，实际停 7 站。` → `层高 3 米，外装不允许。` → 结构化需求显示 `missingFields = []`。
3. 项目资料 → 上传资料（可用任意合成 PDF/图片）：识别后逐项「信息正确，确认」/「修改后确认」，普通字段生成需求草稿；专业字段（井道宽度等）显示「待专业人员核实」，只能提交修正建议。
4. 顾问页「保存修改」→「确认需求」→「生成初步方案」→ 项目页看方案对比（`首选方案` / `备选方案` / `预算外对照`，并显示「可比较，待现场测量」）。
5. 项目页「填写销售交接」→「提交销售交接」；管理员在后台分配负责销售与审核员（本演示由验收脚本完成）。
6. 销售登录 → `/admin/sales` → 交接卡片「勘察预约」填写时间 →「提出勘察预约」；客户在项目页「确认时间」→「提交确认」。
7. 销售 `/admin/sales` →「登记现场到场」填到场时间 / 待补资料 / 下一步 →「保存到场进展」；添加待补项 → 客户项目页「上传补充资料」→ 销售「登记已收到」→「提交资料完整性审核」→ 审核员 `/admin/survey-document-reviews`「确认资料齐全」。
8. 销售 `/admin/sales` →「打开报价草稿」→ 填写报价范围与费用 →「保存为新版本」→「提交内部审核」；审核员 `/admin/quote-reviews`「查看并发起审核」→「审核通过」；销售报价页「确认发布给客户」。
9. 客户项目页 →「确认此版报价，进入合同准备」；销售 `/admin/sales` →「创建合同准备草稿」→ 逐项「标记已核对」（可填内部说明）→「提交内部复核」；审核员 `/admin/contract-preparation-reviews` 通过。
10. 销售报价页「查看合同准备核对单」→ 核对单显示「可用于合同准备」→「打印 / 保存为 PDF」（应用内打印会先重新核对权限与状态）。

## 4. 演示边界（现场可说明）

- 所有页面与数据均标记 `DEMO_MOCK`，只用于初步沟通，不替代现场勘察、专业审核或正式报价。
- 选型对比中的「可比较，待现场测量」与专业字段「待专业人员核实」表示未知尺寸、工程参数与安装可行性结论不会被自动填入或自动判定。
- 界面、金额与配置都来自已保存版本快照；客户看不到草稿、审核中内容与内部说明。
- 本轮未接入真实对象存储（TOS 保持 NOT RUN）、未部署、未合并到 main。
- 现场照片在 Windows 本机由 WinRT OCR 读取图片里的文字（不依据文件名）：可读的楼栋标识/楼层导视会被解析为普通资料字段（如 建筑用途、楼层数量、层高），需客户确认或修正后才进入需求；模糊照片识别为 0 字段并提示人工补充。工程尺寸（井道、底坑、顶层等）不会从照片自动填入，仍需现场勘察与专业核实。OCR 只在**现有 Windows 本机隔离演示模式**（win32 + `FILE_ACCESS_MODE=test` + 受控测试库标记，非 production）启用；普通 Worker 配置不启动 OCR，仍只读取图片元数据。

## 5. 真实 AI（DeepSeek）顾问

项目顾问默认使用 Mock AI；真实模型只在**本机非生产环境**且显式配置时启用（`NODE_ENV=development` 或隔离预览 runner 的 `NODE_ENV=test`；`production` 一律拒绝）：

```text
DEEPSEEK_PREVIEW_API_KEY=<只放本机进程环境，不写仓库/日志>
DEEPSEEK_ADVISOR_MODEL=deepseek-chat
DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING=true   # 或 DEEPSEEK_ADVISOR_DEMO_PROJECT_ID=<项目ID,逗号分隔>
# 官方端点（默认 https://api.deepseek.com/chat/completions）无需设置 ENDPOINT。
# 本机回环替身：必须显式开启并使用独立占位凭据（不得复用官方 Key）：
#   DEEPSEEK_ADVISOR_ALLOW_LOOPBACK=true
#   DEEPSEEK_ADVISOR_LOOPBACK_API_KEY=<占位凭据>
#   DEEPSEEK_ADVISOR_ENDPOINT=http://127.0.0.1:<端口>/chat/completions
```

端点守卫：只允许官方 HTTPS 地址，或显式开启的本机回环地址（`127.0.0.1` / `localhost` / `[::1]`，http）。其他地址（含其它域名、内网 IP、官方域名的伪造子域）在发请求前直接拒绝并回退 Mock；回环请求只使用 `DEEPSEEK_ADVISOR_LOOPBACK_API_KEY`，不读取或发送官方 `DEEPSEEK_PREVIEW_API_KEY`。

启用后，同一句 `住宅旧楼加装，预算 35–36 万。` 会发给 DeepSeek 做结构化需求整理：模型只返回严格 JSON（`patch` / `clears` / `clarifications` / `assistantMessage`），应用侧校验字段白名单与取值范围，追问由应用按缺失或冲突字段拼接；网络失败、超时、限流或结构不合格时回退 Mock，并在 Web 日志记录 `advisor.deepseek.diagnostic`（只含模型名、状态、耗时、失败阶段，不含 Key、请求头或客户原文）。

对话消息会标注本次回复的来源（`data-advisor-provider-source`）：

| 来源标识 | 页面文案 | 含义 |
|---|---|---|
| `MOCK` | Mock AI · 未启用真实模型 | 未配置/未启用真实模型，确定性演示回复 |
| `MOCK_FALLBACK` | Mock AI · 回退 | 已启用真实模型但调用失败/超时/结构不合格，回退 Mock |
| `DEEPSEEK_LOOPBACK` | 本机回环替身 | 请求发往显式开启的本机回环端点，非官方云端 |
| `DEEPSEEK_OFFICIAL` | 真实模型 · DeepSeek 官方 API | 请求发往官方 `https://api.deepseek.com/chat/completions` 且结构校验通过 |

验收脚本通过 `E2E_EXPECT_ADVISOR_PROVIDER`（`MOCK`/`REAL_PROVIDER`）与 `E2E_EXPECT_ADVISOR_PROVIDER_SOURCE` 同时断言消息记录（`structuredPayload.providerSource`）与页面徽标。

**本轮状态**：本机未提供 `DEEPSEEK_PREVIEW_API_KEY`，真实 DeepSeek 官方调用 **NOT RUN**；390px 走查使用 Mock provider（`E2E_EXPECT_ADVISOR_PROVIDER=MOCK`、`E2E_EXPECT_ADVISOR_PROVIDER_SOURCE=MOCK`）。

**官方验收要求**：配置官方 `DEEPSEEK_PREVIEW_API_KEY`（不设置 `DEEPSEEK_ADVISOR_ENDPOINT`）后，以 `E2E_EXPECT_ADVISOR_PROVIDER=REAL_PROVIDER` **且 `E2E_EXPECT_ADVISOR_PROVIDER_SOURCE=DEEPSEEK_OFFICIAL`** 重跑第 6 节命令，同时核对响应与页面徽标为官方 API、且没有任何回退，才可计为真实 AI 通过。

**回环替身验证（非真实云端）**：用本机 127.0.0.1:3641 的 DeepSeek 兼容替身 + `DEEPSEEK_ADVISOR_ENDPOINT` 覆盖，按 `E2E_EXPECT_ADVISOR_PROVIDER=REAL_PROVIDER` 重跑同一 390px 用例通过（1 passed，6.0m；项目 `bf6451b8-7f4d-4c3c-985f-2be1ae7d9e6b`）。数据库可见助手消息 provider 为 `REAL_PROVIDER`，字段 provenance 为 `REAL_PROVIDER`，`advisor.deepseek.diagnostic` 全部 `PASSED`。该结果只证明代码接入路径可用，不等同于真实 DeepSeek 调用；验证后实例已恢复 Mock 配置。

## 6. 复跑验收

在独立工作树 `apps/web` 下（需设置 `E2E_DATABASE_OWNER_URL`、`E2E_EXTERNAL_BASE_URL`、`E2E_ADMIN_*`、`E2E_SALES_*`、`E2E_CUSTOMER_PASSWORD`、`TRI_ROLE_*`、`E2E_SCREENSHOT_DIR`、`PLAYWRIGHT_OUTPUT_DIR` 等环境变量，取值来自 `instance.local.json`）：

```powershell
pnpm exec playwright test --config playwright.external.config.ts tests/e2e-external/elder-demo-mvp-walkthrough-r1.spec.ts
```

覆盖：AI 对话（预算范围 → 楼层/停站 → 层高/外装）→ 合成现场照片（无字段提示、不自动编造）→ 合成补充 PDF（确认普通字段、专业字段待核实、生成需求草稿、`DOCUMENT_CONFIRMED` 来源）→ 选型对比 → 提交销售交接 → 销售提出勘察预约 → 客户确认 → 到场登记 / 待补清单 / 客户补充资料 / 资料审核 → 报价草稿 / 审核 / 发布 → 客户确认报价 → 合同准备草稿与清单核对 → 独立复核 → 合同准备核对单打印。

照片 OCR 正向用例（新）：

```powershell
pnpm exec playwright test --config playwright.external.config.ts tests/e2e-external/elder-demo-photo-ocr-r1.spec.ts
```

它上传一张由 `tests/support/create-synthetic-signage-photo.ps1` 生成、含清晰楼栋标识/楼层导视文字的合成照片，核对本机 OCR 提取 建筑用途/楼层数量/层高（普通资料）、来源原文与 `image:ocr:line:N` 坐标、受控下载原图、确认两项并纠正层高（3.0 → 3.2）后生成需求草稿（`DOCUMENT_CONFIRMED`）、补齐预算/外装后确认需求并生成选型，最后核对选型快照 `confirmedFields`（含 3.2 层高、不含 `shaftWidthMm`）；并保留模糊照片 0 字段验收。

定向单测：`pnpm exec vitest run tests/advisor-deepseek.test.ts tests/advisor-mock-provider.test.ts tests/advisor-service.test.ts`。

## 7. 本轮实跑记录

- 390px 全链路：`1 passed (1.7m)`（加入来源徽标断言后重跑），截图在实例目录 `screenshots\elder-demo-walkthrough\`。
- 照片 OCR 正向验收：`1 passed (42.2s)`，截图 3 张在 `screenshots\elder-demo-photo-ocr\`（OCR 字段页、选型快照、模糊照片 0 字段）。
- 照片 OCR 正向验收（回环替身配置）：`1 passed (42.0s)`，`provider=REAL_PROVIDER`、`providerSource=DEEPSEEK_LOOPBACK`，页面徽标“本机回环替身”；截图在 `screenshots\elder-demo-photo-ocr-loopback\`。验证后实例已移除 DeepSeek 环境变量并重启恢复 Mock。
- 回环 DeepSeek 路径 390px 全链路：`1 passed (6.0m)`（首次，早于来源徽标改动）。
- 走查项目：`07d45f89-7f6c-4a92-9497-62a7f417261f`（交接 `6a5279e8-…`、报价版本 `4fcc36cb-…`、客户确认 `ae0716df-…`、复核提交 `db13b90e-…`）。
- 合同准备核对单：状态 `USABLE`，报价 v1，总额 `¥520,000.00`，4 项清单全部已核对，内部复核 `APPROVED`。
- 定向单测与 Web `typecheck`：见 PR 描述。

## 8. 客户引导页与过渡设计（本轮）

- 新隔离实例：Web <http://127.0.0.1:3640>（PostgreSQL `55780`，实例目录 `%LOCALAPPDATA%\ai-elevator-advisor\old-building-mvp-preview-onboarding-20261224`，账号见该目录 `instance.local.json`）。3630 演示实例保持不变。
- 登录后 `/projects` 显示欢迎页（「欢迎使用电梯选型顾问」），主按钮「开始旧楼加装选型」→ `/projects/new?guided=1`（第 1 步 · 建立项目）→ `/projects/{id}/advisor?guided=1`（「一起了解这栋楼」，第 2 步）→ 顾问对话「告诉我楼栋的情况」→ 需求齐全后「第 3 步 · 核对需求」→ 确认需求 → 生成初步方案 → 项目页方案对比。
- 已填信息保留：引导页把已记录内容汇总为一行摘要，详细表单默认折叠，点「查看或修改详细资料」展开；已填内容在换步与刷新后保持不变，不重复追问已填预算。
- 过渡规则（仅 `/projects/**` 客户流程，`/admin/**` 不受影响）：路由切换淡入 220ms + 点击链接先淡出 180ms；引导换步（新消息、步骤标题、摘要变化）仅变化区域淡入 200ms，不重挂输入框、不丢焦点与已填内容；背景保持稳定，无位移/缩放/滑动；`prefers-reduced-motion: reduce` 时全部 `animation: none` 且客户端导航不做淡出等待。
- 实跑（3640 实例）：`elder-demo-onboarding-transition-r1.spec.ts` `2 passed (21.6s)`（390px 全流程 + 桌面 1280 + 减少动态效果）；`customer-first-use-guangzhou.spec.ts` `1 passed`（引导路径）；`elder-demo-mvp-walkthrough-r1.spec.ts` `1 passed (2.0m)`（非引导流程）。截图 `screenshots\onboarding-transition\`（01–10），连续跳转录屏 `screenshots\onboarding-transition\video\page@5b908aa522cc677d4dea8c5f1e21932e.webm`。
- 动画恢复（补测）：同一路径只改查询参数（如 `/projects?q=…` 点「清除筛选」）不做整页淡出，交给 Next 直接更新；跨路径淡出后若导航未完成（挂起/中断），1.5s 内自动恢复可见与可点击并重放淡入。`elder-demo-onboarding-animation-recovery-r1.spec.ts` `2 passed (15.9s)`（筛选清除 + 挂起导航恢复）。

## 9. 行业试用：预约确认与独立勘察闭环（本轮）

- 预约确认：客户项目页的「确认时间」一次点击即提交 `CONFIRM`（原两步改为一步）；「请求改期」放到可展开区域，提交前可填改期说明。旧两步断言已同步更新。
- 独立勘察闭环（新增，受控 SQL 63/64 + Prisma 迁移 43）：
  - 销售在 `/admin/sales` 的已确认预约下方「派工给勘察人员」（选择账号 + 可选派工说明）→ `POST /api/admin/sales/{handoffId}/survey-dispatch`（`SURVEY_DISPATCH_ASSIGN`，要求 `sales.manage` 且是当前负责销售；同时授予该用户项目范围 `SURVEYOR` 角色）。
  - 勘察人员登录后从 `/admin/survey-tasks`（「我的勘察任务」）看到派给自己的待办，打开任务页上传现场照片/图纸（复用现有私有上传与识别接口），填写实际到场时间、勘察单位、实测数据、待补资料、下一步安排与内部备注，提交 → `POST /api/survey-tasks/{dispatchId}/report`（`SURVEY_FIELD_REPORT_SUBMIT`，要求 `survey.execute` 且是该任务勘察员）。
  - 独立审核员（项目范围 `SURVEY_REVIEWER`）在 `/admin/survey-field-reviews` 查看待审现场记录，可「通过」或「退回补充」（退回需填意见）→ `POST /api/admin/survey-field-reviews/{reportId}`（`SURVEY_FIELD_REPORT_REVIEW`，要求 `survey.review`；不能审核自己提交的记录）。
  - 客户项目页新增「现场勘察」状态块（`#field-survey`，`data-field-survey-progress`）：已安排勘察 → 待资料审核 → 需补资料（带审核意见）→ 资料已核对；销售工作台工单卡片显示「当前处理：勘察人员 X（状态）」。
  - 新账号：预览脚本新增演示勘察员账号（`instance.local.json` 的 `accounts.surveyor`），派工时自动加入项目；未授权账号读取附件或提交任务返回 403。
- 实跑（隔离实例 3720 / PostgreSQL 55860，43 条迁移 + SQL 63/64）：
  - `industry-pilot-field-survey-r1.spec.ts`（390px）：`1 passed (14.1s)`；`--headed` 可见 Chrome 复跑 `1 passed (18.4s)`。覆盖：单次点击确认、派工、勘察员待办与上传（1x1 合成 PNG）、实测数据、提交、客户「待资料审核」、审核员退回 → 客户「需补资料」、勘察员补录 v2 → 审核通过 → 客户「资料已核对」、未授权下载 403 / 未授权提交 403。
  - 回归：`sales-appointment-and-workbench-r1`、`first-survey-document-closure`、`elder-demo-mvp-walkthrough-r1`：`3 passed (2.3m)`。
  - Web 单测 1287 passed；仅 `catalog-configuration-migration.test.ts` 因本机 CRLF 检出导致的行尾断言失败（未改动该文件）。`typecheck`、`git diff --check` 通过。
- 边界：现场记录只作勘察进度与资料完整性审核，不生成工程结论或正式报价；「勘察后选型」「报价确认」「已签合同归档」待下一阶段接入；真实 DeepSeek 官方验收仍为 NOT RUN（本机无 Key）。