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

迁移位于 `prisma/migrations/20261221120000_product_model_configuration/migration.sql`，严格 forward-only，按仓库顺序最后一个应用。

1. 为 `product_model` 增加可空列 `configurationCode VARCHAR(120)`。
2. 仅把已有行回填为明确身份标记 `LEGACY-DEFAULT`，不推测、不补齐任何工程参数（载重、速度、层/站、井道、底坑、顶层、价格等保持原值）。
3. 设为 `NOT NULL` 并增加非空 CHECK；删除旧唯一索引，创建“品牌 + 型号 + 配置标识”唯一索引。
4. 不更新 `product_specification`、`product_price`、`audit_log`、`selection_run` 或 `selection_recommendation`。

旧数据继续可读：

- 旧产品保留原产品 ID、规格版本与内容、价格版本与内容、来源和历史项目价格口径；旧行显示为 `LEGACY-DEFAULT` 配置。
- 旧审核记录保持原样；再次审核同一配置时，新审计记录 `reviewedConfigurationCode`、`reviewedCandidateVersion`（`spec-{规格版本}:price-{价格版本}`）、`reviewedSpecificationVersion` 和 `reviewedPriceVersion`。
- 历史选型快照保持原 JSON 内容（不含 `configurationCode` 字段）；页面与选型依据对缺失该字段的历史快照继续按原结果展示。
- 历史项目价继续只用于展示；在升级后的新选型中仍返回 `budgetAssessment=UNKNOWN`、`totalPriceStatus=UNKNOWN`，不参与预算内/超预算或推荐排序。

## 审核与选型绑定

- 每次通用编辑都会生成新的规格版本，提交价格时同时生成新的价格版本；已审核配置编辑后审核失效并回到 `UNVERIFIED`，退出客户目录和后续新选型，只有专用审核接口可恢复 `VERIFIED`。
- 审核请求必须携带审核页实际展示的候选版本（`spec-{规格版本}:price-{价格版本}`）；服务端在审核事务锁定产品行后核对版本，版本缺失或变化返回 `409`，不改变状态、不写入成功审计。
- 编辑一条配置只影响该配置的规格/价格版本和审核状态；同品牌同型号的其他配置保持原状态与绑定。
- 新选型的 `selection_recommendation` 记录 `productId` 与 `specVersion`；`inputSnapshot.products[]` 额外记录 `configurationCode`，选型结果和客户目录均展示“型号 + 配置标识”。

## 本机验收与证据

隔离验收分两套：

1. 全新隔离库（36 条迁移）：用 390px Playwright 用例 `catalog-model-configuration-r1.spec.ts` 走通同型号两条配置建档、重复登记 409、两条配置审核、客户目录区分、编辑一条仅使该条审核失效、复审恢复和新选型绑定正确配置。
2. 含旧数据的隔离升级库：基线 35 条迁移实例准备旧产品（规格/价格 v2、历史项目价、旧审核审计、旧选型快照与推荐）后，原库仅应用第 36 条迁移，再运行应用级核对脚本，确认旧记录字段与 JSON 快照不变、未补工程参数、重复登记被拒、编辑仅失效被编辑配置、新选型正确绑定配置，且 Web 运行角色可读取新列但不能更新 `configurationCode`。

## 试用步骤

1. 管理员在“产品目录”新建公开候选，填写相同的厂商、品牌、型号，分别使用不同配置标识（如 `LEGACY-DEFAULT`、`B-8STOP-630`）登记规格、来源和价格口径。
2. 对两条配置分别进入审核页并通过；客户登录后打开 `/catalog`，确认两条配置分别可见且显示配置标识。
3. 回到管理员详情页编辑其中一条配置的规格或价格并保存：该条变为待审核并从客户目录隐藏，另一条保持可见。
4. 重新审核被修改的配置后恢复可见；在客户项目确认需求并生成初步选型，核对结果卡片显示对应配置标识，历史选型与旧审核记录保持不变。
