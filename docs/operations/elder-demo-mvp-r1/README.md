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

## 5. 真实 AI（DeepSeek）顾问

项目顾问默认使用 Mock AI；真实模型只在**本机非生产环境**且显式配置时启用（`NODE_ENV=development` 或隔离预览 runner 的 `NODE_ENV=test`；`production` 一律拒绝）：

```text
DEEPSEEK_PREVIEW_API_KEY=<只放本机进程环境，不写仓库/日志>
DEEPSEEK_ADVISOR_MODEL=deepseek-chat
DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING=true   # 或 DEEPSEEK_ADVISOR_DEMO_PROJECT_ID=<项目ID,逗号分隔>
# 可选：DEEPSEEK_ADVISOR_ENDPOINT=<仅本机联调/回环替身地址>
```

启用后，同一句 `住宅旧楼加装，预算 35–36 万。` 会发给 DeepSeek 做结构化需求整理：模型只返回严格 JSON（`patch` / `clears` / `clarifications` / `assistantMessage`），应用侧校验字段白名单与取值范围，追问由应用按缺失或冲突字段拼接；网络失败、超时、限流或结构不合格时回退 Mock，并在 Web 日志记录 `advisor.deepseek.diagnostic`（只含模型名、状态、耗时、失败阶段，不含 Key、请求头或客户原文）。

**本轮状态**：本机未提供 `DEEPSEEK_PREVIEW_API_KEY`，真实 DeepSeek 调用 **NOT RUN**；390px 走查使用 Mock provider（`E2E_EXPECT_ADVISOR_PROVIDER=MOCK`）。配置 Key 后按第 6 节命令以 `E2E_EXPECT_ADVISOR_PROVIDER=REAL_PROVIDER` 重跑，才可计为真实 AI 通过。

**回环替身验证（非真实云端）**：用本机 127.0.0.1:3641 的 DeepSeek 兼容替身 + `DEEPSEEK_ADVISOR_ENDPOINT` 覆盖，按 `E2E_EXPECT_ADVISOR_PROVIDER=REAL_PROVIDER` 重跑同一 390px 用例通过（1 passed，6.0m；项目 `bf6451b8-7f4d-4c3c-985f-2be1ae7d9e6b`）。数据库可见助手消息 provider 为 `REAL_PROVIDER`，字段 provenance 为 `REAL_PROVIDER`，`advisor.deepseek.diagnostic` 全部 `PASSED`。该结果只证明代码接入路径可用，不等同于真实 DeepSeek 调用；验证后实例已恢复 Mock 配置。

## 6. 复跑验收

在独立工作树 `apps/web` 下（需设置 `E2E_DATABASE_OWNER_URL`、`E2E_EXTERNAL_BASE_URL`、`E2E_ADMIN_*`、`E2E_SALES_*`、`E2E_CUSTOMER_PASSWORD`、`TRI_ROLE_*`、`E2E_SCREENSHOT_DIR`、`PLAYWRIGHT_OUTPUT_DIR` 等环境变量，取值来自 `instance.local.json`）：

```powershell
pnpm exec playwright test --config playwright.external.config.ts tests/e2e-external/elder-demo-mvp-walkthrough-r1.spec.ts
```

覆盖：AI 对话（预算范围 → 楼层/停站 → 层高/外装）→ 合成现场照片（无字段提示、不自动编造）→ 合成补充 PDF（确认普通字段、专业字段待核实、生成需求草稿、`DOCUMENT_CONFIRMED` 来源）→ 选型对比 → 提交销售交接 → 销售提出勘察预约 → 客户确认 → 到场登记 / 待补清单 / 客户补充资料 / 资料审核 → 报价草稿 / 审核 / 发布 → 客户确认报价 → 合同准备草稿与清单核对 → 独立复核 → 合同准备核对单打印。

定向单测：`pnpm exec vitest run tests/advisor-deepseek.test.ts tests/advisor-mock-provider.test.ts tests/advisor-service.test.ts`。

## 7. 本轮实跑记录

- 390px 全链路：`1 passed (3.0m)`，截图 13 张位于实例目录 `screenshots\elder-demo-walkthrough\`。
- 回环 DeepSeek 路径 390px 全链路：`1 passed (6.0m)`，截图在 `screenshots\elder-demo-walkthrough-deepseek-loopback\`。
- 走查项目：`07d45f89-7f6c-4a92-9497-62a7f417261f`（交接 `6a5279e8-…`、报价版本 `4fcc36cb-…`、客户确认 `ae0716df-…`、复核提交 `db13b90e-…`）。
- 合同准备核对单：状态 `USABLE`，报价 v1，总额 `¥520,000.00`，4 项清单全部已核对，内部复核 `APPROVED`。
- 定向单测与 Web `typecheck`：见 PR 描述。
