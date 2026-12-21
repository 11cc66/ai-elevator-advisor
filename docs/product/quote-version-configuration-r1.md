# 报价版本采用配置 R1

## 目标与边界

负责销售可从报价绑定的选型快照中，为某一报价版本显式选择最多一条配置。默认不指定配置，旧版和无配置快照业务流程保持可用。

- 不自动采用首推、不按型号名称猜配、不从实时产品目录补齐。
- 选项沿用选型快照既有候选分组；`excludedCandidates`（含尺寸冲突）与 `unmetCandidates`（明确不满足需求）不可选，其余分组可选。
- 客户端只提交 `selectedProductId`；品牌、型号、配置标识、规格版本均由服务端从报价绑定快照派生并写入该报价版本。
- 新建首版的“本版采用配置”默认未指定（`NULL`）。从已发布版本创建修订草稿时，同一事务内继承来源版本的已保存配置字段；旧来源版本未指定配置时仍保持未指定。
- 修订表单保留显式更换或清除入口；选择“不指定配置”后保存的新版本清除配置绑定，历史版本保持原样。
- 金额继续由销售填写的费用明细核算；历史项目价只作来源参考，不进入报价金额。

## 数据模型与迁移

`quotation_draft_version` 新增以下可空列，旧版本全部保持 `NULL`（未指定配置）：

- `selectedProductId VARCHAR(128)`
- `selectedSpecificationVersion INTEGER`
- `selectedBrand VARCHAR(120)`
- `selectedModelCode VARCHAR(100)`
- `selectedConfigurationCode VARCHAR(120)`

向前迁移：`prisma/migrations/20261222100000_quote_selected_configuration/migration.sql`。

- 五列要么全部为空，要么候选 ID、规格版本、品牌、型号非空；配置标识允许为空（兼容缺少 `configurationCode` 的旧快照）。
- 更新 `quotation_draft_version_guard`，把新增配置绑定列纳入不可变校验，旧版本内容不可改写。
- 不修改现有表级/列级 ACL；Web 仍只通过既有受控销售命令访问报价表，未新增角色权限。

受控命令更新位于：

- `43-sales-quote-selected-configuration-candidate.sql`
- `44-sales-quote-selected-configuration-verification.sql`

`app_sales_save_quote_draft_v1` 新增可选 `p_selected_product_id` 参数；原 7 参数签名被移除，执行权限仍仅授予 `elevator_web_runtime_v2`，`PUBLIC`、Worker、Maintenance 无执行权限。其余读取/审核列表/客户发布读取函数仅扩展现有 JSON 回执，不新增权限。

修订配置继承由 `quotation_draft_version_inherit_selected_configuration` 触发器在 `QUOTE_REVISION_CREATE` 插入报价版本的同一事务内完成，触发器函数已撤销 `PUBLIC` 执行权限。该触发器只处理修订创建，不覆盖后续 `QUOTE_DRAFT_SAVE` 中的显式更换或清除。

## 保存、幂等与版本绑定

`QUOTE_DRAFT_SAVE` 在现有服务端事务内依次校验：

1. 项目、交接、负责销售权限与有效需求/选型解析；
2. 报价绑定的 `selectionRunId`、`projectId`、`requirementId`；
3. 所选候选位于绑定快照的可选候选分组（不在排除或明确不满足分组）；
4. 候选存在可核验的 `specificationVersion`，并与输入快照对应产品一致；
5. 从候选快照派生品牌、型号、配置标识与规格版本。

显式选择的保存参数和幂等载荷在原有五段规范载荷后追加 `selectedProductId`；无配置请求继续使用升级前的五段规范载荷，`requestPayload` 也保持不含 `selectedProductId` 的旧格式，因此升级前已完成的无配置保存可按原请求 ID 与同一业务载荷安全重放。

- 相同请求重复提交返回原版本（`replayed=true`），不新增版本；
- 复用同一请求 ID 改选配置时，由现有 Claim 校验返回 `REQUEST_ID_REUSED` 并拒绝（无 Claim 回执时由版本级幂等校验返回 `IDEMPOTENCY_KEY_REUSED`），不新增版本；
- 升级前已完成的无配置请求在迁移 37、SQL 43、SQL 44 后以原请求 ID 和同一业务载荷重试，返回原版本并标记 `replayed=true`；同一请求 ID 改选配置仍会因幂等载荷不一致被拒绝；
- 跨项目或不存在的候选返回 `409 QUOTE_SELECTION_OPTION_NOT_FOUND`；
- 尺寸冲突、明确不满足需求或缺少可核验规格版本返回 `409 QUOTE_SELECTION_OPTION_INVALID`。

每次配置变化都随报价保存生成新的 `quotation_draft_version`，旧版本保留原选择；审核、手动发布和修订只按版本记录读取，不回写历史版本。

## 展示与发布规则

- 销售报价表单展示可选/不可选候选；当前版本显示「本版采用配置」，不指定时显示未指定提示。
- 审核员在待审核版本详情页看到「本版采用配置」；旧版本缺字段时显示未指定配置。
- 客户项目页和打印页只从当前已发布且已审核的报价版本读取配置展示；审核通过但未手动发布时，客户仍只看到上一已发布版本的配置。
- 旧打印链接失效、独立审核、手动发布、修订与历史绑定规则保持不变。

## 隔离验证

- 全新隔离库（37 条迁移 + SQL 43/44）：390px E2E `quote-version-configuration-r1.spec.ts` 覆盖同型号 A/B：
  - 报价采用 A 并发布 → 客户看到 A；
  - 客户请求调整 → 销售修订改为 B → 审核通过未发布时客户仍看到 A；
  - 手动发布后客户与打印页看到 B，旧 A 打印链接失效；
  - 报价采用 A 并发布 → 客户请求调整 → 创建修订草稿自动继承 A → 销售只改安装费并保存新版本 → 审核页与手动发布后的客户页仍显示 A，历史版本金额和配置不变；
  - 无配置的已发布报价创建修订草稿后仍保持未指定；
  - 目录后续编辑不改变已保存版本的派生字段；
  - 跨项目候选与不可选候选被拒绝且不新增版本；
  - 历史项目价配置 C 不改变销售填写的 ¥510,000.00 与数据库金额；
  - 不指定配置的新版本保持旧流程兼容。
- 含旧报价的隔离升级库（36 → 37 条迁移）：旧报价草稿、版本、明细、需求、选型运行和交接记录全部不变，旧版本五个新字段保持 `NULL`；旧版本绑定列被不可变触发器保护，约束生效。
- 含升级前真实无配置保存回执的隔离库（36 → 37 条迁移 + SQL 43/44）：以原请求 ID 和同一业务载荷重试返回原版本及 `replayed=true`，不新增版本；同一请求 ID 改选配置被拒绝。
- 既有 `quote-adjustment-revision-r1.spec.ts` 继续通过，验证原审核、修订与手动发布流程未回退。
