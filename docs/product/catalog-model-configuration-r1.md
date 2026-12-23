# 同型号多配置目录 R1

## 范围与边界

本轮在现有产品目录和选型流程上增加“同品牌、同型号、不同配置”的最小支持：

- 沿用稳定产品 ID（`product_model.id`），同型号不同配置各自拥有独立产品行、规格版本、价格版本和审核记录。
- 新增不可变的配置标识 `configurationCode`，唯一约束从“品牌 + 型号”扩展为“品牌 + 型号 + 配置标识”。
- 仅使用合成数据验证；不接真实客户数据、真实 TOS、DeepSeek 或付费服务，不部署、不合并。
- 不扩大 ACL：`elevator_web_runtime_v2` 继续通过既有表级 `SELECT/INSERT` 读写 `product_model`，列级 `UPDATE` 清单不包含 `configurationCode`，因此运行角色不能事后改写配置标识。

## 配置标识与唯一约束

- 配置标识为必填非空字符串（去除首尾空白后长度 1–120），例如 `B-8STOP-630`。管理员在登记表单中填写品牌、型号和配置标识。
- 创建接口按“厂商 + 品牌 + 型号 + 配置标识”定位已有配置；重复登记返回 `409 CATALOG_CONFIGURATION_DUPLICATE`，提示修改配置标识或直接编辑已有配置，不覆盖已有名称、规格或价格。
- 数据库唯一索引 `product_model_brandId_modelCode_configurationCode_key` 作为并发与绕过应用预检的最终兜底；`configurationCode` 带非空 CHECK 约束。
- 编辑已存在配置时，`configurationCode` 保持不变；通用更新只写入名称、描述、场景、来源和审核状态，并追加规格/价格新版本。

## 向前迁移与旧数据

迁移位于 `prisma/migrations/20261221120000_product_model_configuration/migration.sql`，严格 forward-only，按仓库顺序最后一个应用。整个迁移文件位于显式 `BEGIN; ... COMMIT;` 事务内。

1. 为 `product_model` 增加可空列 `configurationCode VARCHAR(120)`。
2. 仅把已有行回填为明确身份标记 `LEGACY-DEFAULT`，不推测、不补齐任何工程参数（载重、速度、层/站、井道、底坑、顶层、价格等保持原值）。
3. 设为 `NOT NULL` 并增加非空 CHECK；先创建“品牌 + 型号 + 配置标识”新唯一索引，创建成功后再删除旧“品牌 + 型号”唯一索引。
4. 不更新 `product_specification`、`product_price`、`audit_log`、`selection_run` 或 `selection_recommendation`。

旧数据继续可读：

- 旧产品保留原产品 ID、规格版本与内容、价格版本与内容、来源和历史项目价格口径；旧行显示为 `LEGACY-DEFAULT` 配置。
- 旧审核记录保持原样；再次审核同一配置时，新审计记录 `reviewedConfigurationCode`、`reviewedCandidateVersion`（`spec-{规格版本}:price-{价格版本}`）、`reviewedSpecificationVersion` 和 `reviewedPriceVersion`。
- 历史选型快照保持原 JSON 内容（不含 `configurationCode` 字段）；页面与选型依据对缺失该字段的历史快照继续按原结果展示。
- 历史项目价继续只用于展示；在升级后的新选型中仍返回 `budgetAssessment=UNKNOWN`、`totalPriceStatus=UNKNOWN`，不参与预算内/超预算或推荐排序。

## 迁移事务、失败恢复与校验和

- 先建新唯一索引再删旧索引，配合显式事务：如果新索引创建失败（例如索引名冲突、磁盘或锁问题），整个迁移回滚，旧唯一索引仍在，不会留下 `configurationCode` 列、部分回填或新的 CHECK 约束，原产品与历史记录仍可按旧结构读取。
- 不要修改已成功应用到任何非一次性数据库的迁移文件；修改迁移文本会改变 Prisma 记录的校验和。若某个一次性测试库已用旧校验和记录了第 36 条迁移，应弃置并重建该隔离库，不得把该库用于重跑或升级验收。
- `prisma migrate deploy` 在迁移执行失败时会在 `_prisma_migrations` 留下未完成记录（`finished_at` 为空、`rolled_back_at` 为空），后续部署会拒绝继续（P3009）。安全恢复顺序：
  1. 显式事务内首个 DDL 错误发生后，Prisma CLI 可能只显示后续的 `current transaction is aborted` 提示；应以 PostgreSQL 服务端日志中的首个 `ERROR` 定位根因，再结合 `_prisma_migrations` 的失败记录判断回滚状态。
  2. 先核对数据库确实处于回滚后的旧结构：旧唯一索引存在、`configurationCode` 列不存在、无部分回填、原记录可读。
  3. 诊断并移除导致失败的原因（例如清理同名对象、释放锁或修复磁盘空间），不要手工修改或删除 `_prisma_migrations`。
  4. 确认回滚状态后执行 `pnpm exec prisma migrate resolve --rolled-back 20261221120000_product_model_configuration`。
  5. 重新执行 `pnpm exec prisma migrate deploy`，成功后核对迁移记录、新唯一索引、旧索引已删除及旧数据快照。

## 上线切换顺序

1. 暂停旧版应用的目录写入入口（管理员新建、编辑、审核公开候选及演示目录初始化），保留只读访问；旧版写入不会提供 `configurationCode`，窗口内也可能与新版本语义不一致。
2. 备份目标库并确认无其他迁移/写入进程，记录迁移前产品 ID、规格/价格版本、审核与选型快照核对值。
3. 使用迁移身份执行第 36 条迁移（`prisma migrate deploy`），确认 `migrate status` 无待应用项、`configurationCode` 列与三列唯一索引存在、旧两列唯一索引已删除。
4. 切换到包含同型号多配置支持的新版 Web/Worker 后，再恢复目录写入；验证旧产品显示 `LEGACY-DEFAULT`、新配置重复登记被拒、客户目录与选型显示配置标识。
5. 若迁移失败，保持旧版应用停写并停在该步骤，按上一节核对回滚状态与失败记录后再决定是否修复重试；不要提前切换新版应用。

## 审核与选型绑定

- 每次通用编辑都会生成新的规格版本，提交价格时同时生成新的价格版本；已审核配置编辑后审核失效并回到 `UNVERIFIED`，退出客户目录和后续新选型，只有专用审核接口可恢复 `VERIFIED`。
- 审核请求必须携带审核页实际展示的候选版本（`spec-{规格版本}:price-{价格版本}`）；服务端在审核事务锁定产品行后核对版本，版本缺失或变化返回 `409`，不改变状态、不写入成功审计。
- 编辑一条配置只影响该配置的规格/价格版本和审核状态；同品牌同型号的其他配置保持原状态与绑定。
- 新选型的 `selection_recommendation` 记录 `productId` 与 `specVersion`；`inputSnapshot.products[]` 额外记录 `configurationCode`，选型结果和客户目录均展示“型号 + 配置标识”。

## 本机验收与证据

隔离验收分两套：

1. 全新隔离库（36 条迁移）：用 390px Playwright 用例 `catalog-model-configuration-r1.spec.ts` 走通同型号两条配置建档、重复登记 409、两条配置审核、客户目录区分、编辑一条仅使该条审核失效、复审恢复和新选型绑定正确配置。
2. 含旧数据的隔离升级库：基线 35 条迁移实例准备旧产品（规格/价格 v2、历史项目价、旧审核审计、旧选型快照与推荐）后，原库仅应用第 36 条迁移，再运行应用级核对脚本，确认旧记录字段与 JSON 快照不变、未补工程参数、重复登记被拒、编辑仅失效被编辑配置、新选型正确绑定配置，且 Web 运行角色可读取新列但不能更新 `configurationCode`。
3. 迁移事务与失败恢复（两套一次性隔离库）：
   - 正常升级库：确认新唯一索引先创建、旧索引再删除，旧产品 ID、规格/价格版本、审核记录与历史选型快照不变，重复配置被新唯一约束拒绝。
   - 人为失败库：通过同名对象阻止新索引创建，确认事务回滚后旧唯一索引仍在、`configurationCode` 列和 CHECK 不存在、无部分回填、原记录可读；移除阻塞对象并执行 `migrate resolve --rolled-back` 后重试 `migrate deploy` 成功。

## 试用步骤

1. 管理员在“产品目录”新建公开候选，填写相同的厂商、品牌、型号，分别使用不同配置标识（如 `LEGACY-DEFAULT`、`B-8STOP-630`）登记规格、来源和价格口径。
2. 对两条配置分别进入审核页并通过；客户登录后打开 `/catalog`，确认两条配置分别可见且显示配置标识。
3. 回到管理员详情页编辑其中一条配置的规格或价格并保存：该条变为待审核并从客户目录隐藏，另一条保持可见。
4. 重新审核被修改的配置后恢复可见；在客户项目确认需求并生成初步选型，核对结果卡片显示对应配置标识，历史选型与旧审核记录保持不变。
