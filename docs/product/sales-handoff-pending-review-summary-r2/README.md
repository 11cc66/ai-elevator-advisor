# 销售交接“待核对事项”摘要设计与最小验证 R2.1

## 文档信息

- 基线与远端目标：`c235c22cc37fe51003eeececa106d8739f9824cc`
- 目标分支：`codex/latest-local-sync-20261128`
- 验收工作树：`codex/mvp-acceptance-c235c22-20261208`
- 状态：`R2.1 CANDIDATE / SNAPSHOT SEALING VERIFIED / FORMAL IMPLEMENTATION NOT AUTHORIZED`
- 本轮数据边界：合成数据、隔离数据库、只读共享数据库

本文记录已确认的关系、候选约束、并发协议和一次性 PostgreSQL 最小验证结果，不构成正式 Migration、ACL、Contract、部署或共享数据库授权。

## 1. 结论

现有销售交接路径不能持久、准确地绑定以下三项：

1. 客户选定的基准识别版本；
2. 客户选定的对照识别版本；
3. 该版本对上被共享的人工核对修订。

因此本轮交付 R2 设计和最小数据库候选，不修改运行代码。候选 PR 只包含设计、候选约束、可重跑验收脚本和原始日志，供复核后再决定是否实施。

现有 `SalesHandoff` 只持久化项目、需求版本和选型运行：

```text
projectId
boundRequirementId
requirementProjectId
boundSelectionRunId
selectionRunProjectId
selectionRunRequirementId
createPayload
```

`createPayload` 只有：

```json
{
  "operation": "SALES_HANDOFF_CREATE",
  "projectId": "...",
  "requirementId": "...",
  "selectionRunId": "...",
  "summary": "...",
  "budgetConcern": "..."
}
```

其中没有基准识别版本、对照识别版本、人工核对字段或修订号。

## 2. 现有代码证据

| 证据 | 当前事实 |
|---|---|
| `prisma/schema.prisma:1202` | `SalesHandoff` 没有 `baselineExtractionId`、`comparisonExtractionId` 或核对修订关系。 |
| `prisma/schema.prisma:1008` | `BuildingRequirement` 只绑定项目、版本和业务字段，没有 PDF 版本对。 |
| `prisma/schema.prisma:1154` | `SelectionRun` 绑定项目、需求和规则输出，没有 PDF 版本对或人工核对修订。 |
| `prisma/schema.prisma:846` | `DocumentDiffManualReview` 有项目、两侧识别版本、字段键和 revision，但它不是交接记录的一部分。 |
| `apps/web/src/modules/mvp/store.ts:1097` | 未签名兼容写入路径只解析需求与 SelectionRun，然后创建交接。 |
| `docs/operations/sales-handoff-persistent-binding-r1/04-command-functions.sql:8` | 受控解析函数只选择当前需求和最新唯一 SelectionRun，不读取识别版本对。 |
| `docs/operations/sales-handoff-persistent-binding-r1/12-sales-assignment-command-candidate.sql:1590` | 受控创建命令构造的 `createPayload` 同样没有核对快照。 |
| `apps/web/src/modules/files/document-diff-manual-review-service.ts:80` | 人工核对读取以项目、基准识别版本和对照识别版本为键。 |
| `apps/web/src/modules/files/document-diff-manual-review-service.ts:250` | 人工核对写入按字段追加 revision，并绑定精确版本对。 |

需求字段中的 `_documentExtractionId` 和 `_documentReviewFingerprint` 只能说明普通业务字段来自哪一个文档及确认状态，不能证明客户在交接时选择了哪两份 PDF，也不能保存双侧版本对上的最新人工核对修订。

项目“最新 PDF”、`DocumentDiffManualReview` 的“最新记录”或相同字段名都不是交接绑定。用这些信号回推会在以下场景产生错误：

- 同一项目有多组版本对；
- 交接后客户继续核对；
- 新旧需求版本同时保留；
- 两侧都有同名但来源不同的字段；
- 人工核对备注后来变化；
- 历史交接没有快照。

## 3. 最小持久化候选

采用不可变快照，分为快照头和快照项。两张表是当前最小结构，因为：

- 快照头可在没有待核对事项时仍明确绑定版本对；
- 快照项可逐项固定人工核对 revision；
- 只存在于 JSON 的关系无法提供精确外键、唯一约束、不可变性和安全 DTO。

### 3.1 `sales_handoff_review_snapshot`

建议字段：

```text
id
handoffId
projectId
shareMode
baselineExtractionId
comparisonExtractionId
snapshotDigest
creationTransactionId
createdAt
```

关键约束：

```text
UNIQUE(handoffId)

NOT_SHARED:
  baselineExtractionId IS NULL
  comparisonExtractionId IS NULL
  snapshotDigest IS NULL

BOUND_PAIR:
  baselineExtractionId IS NOT NULL
  comparisonExtractionId IS NOT NULL
  baselineExtractionId <> comparisonExtractionId
  snapshotDigest 为 64 位小写 SHA-256 十六进制

creationTransactionId:
  默认 txid_current()，不可更新，不进入任何客户或销售响应

FOREIGN KEY(handoffId, projectId)
  -> sales_handoff(id, projectId)
```

`snapshotDigest` 的规范化输入只包含：

```text
projectId
baselineExtractionId
comparisonExtractionId
fieldKey
manualReviewId
revision
reviewStatus
```

不包含 `note`、PDF 原文、存储键、下载地址、审核意见或完整差异 DTO。

### 3.2 `sales_handoff_review_snapshot_item`

建议字段：

```text
id
snapshotId
handoffId
projectId
baselineExtractionId
comparisonExtractionId
manualReviewId
fieldKey
fieldLabelSnapshot
reviewRevision
reviewStatus
createdAt
```

关键约束：

```text
UNIQUE(snapshotId, fieldKey)
CHECK(reviewStatus = 'FOLLOW_UP_REQUIRED')
复合外键(snapshotId, handoffId, projectId,
         baselineExtractionId, comparisonExtractionId)
  -> snapshot 中同一精确版本对
复合外键(manualReviewId, projectId,
         baselineExtractionId, comparisonExtractionId,
         fieldKey, reviewRevision, reviewStatus)
  -> document_diff_manual_review 中同一精确修订
```

`fieldLabelSnapshot` 由服务端从当前版本对的已加载字段确定，只用于显示；字段键仍以 `fieldKey` 为准。若两侧字段标签不同，应使用既有差异页相同的确定性展示规则，并保留 `fieldKey` 供复核。

两张表均应禁止普通 `UPDATE`、`DELETE` 和 `TRUNCATE`。快照项只允许在受控创建事务内插入。

### 3.3 同项目 PDF 链约束

`baselineExtractionId` 与 `comparisonExtractionId` 到项目的归属不是单列外键可以表达的多跳关系，因此快照头 INSERT Trigger 必须逐侧验证：

```text
FileExtraction.id = extraction ID
FileExtraction.status = COMPLETED
FileVersion.id = FileExtraction.fileVersionId
FileVersion.detectedMimeType = application/pdf
File.id = FileVersion.fileId
File.projectId = snapshot.projectId
```

两侧都必须满足。该检查只证明快照可以引用此版本对，不向销售授予文件读取能力。

### 3.4 快照封存

快照头创建时由数据库写入 `creationTransactionId = txid_current()`。快照项 INSERT Trigger 只有在：

```text
父快照存在
shareMode = BOUND_PAIR
父快照 creationTransactionId = txid_current()
```

时才允许插入。

因此：

- 受控创建事务可在同一事务内写快照头和任意数量明细。
- 事务提交后，快照自动封存；新事务即使引用真实的同项目、同有序版本对、同字段且状态为 `FOLLOW_UP_REQUIRED` 的 revision，也会收到 `42501`。
- 明确共享但零事项的 `SNAPSHOT_EMPTY` 同样在提交时封存，之后不能晚到追加。
- 不需要为封口更新快照头，因此快照头仍保持完全不可变。
- 创建事务任一步失败时，交接、快照头和已插入明细全部回滚。

`creationTransactionId` 只用于数据库封存判定，不返回给客户或销售，也不参与业务 DTO。

## 4. 创建时的准确语义

客户提交交接时必须显式提供：

```text
shareMode
baselineExtractionId
comparisonExtractionId
reviewSnapshotDigest
```

不共享路径写入 `NOT_SHARED`，沿用现有交接所需权限。没有 PDF 或客户明确不共享时允许继续，不需要 `file.read`。

共享路径写入 `BOUND_PAIR`，同时要求当前项目 `file.read` 和 `sales.handoff.create`。明确共享但没有 `FOLLOW_UP_REQUIRED` 字段时，仍写快照头，显示为 `SNAPSHOT_EMPTY`。

`reviewSnapshotDigest` 来自交接前预览，不信任浏览器提交的 field、status 或 revision 数组。

受控创建事务按以下顺序执行：

1. 验证签名 Claim 和 `sales.handoff.create`。
2. `BOUND_PAIR` 时验证创建者仍有当前项目 `file.read`；`NOT_SHARED` 不要求该权限。
3. 锁定 Project，并重新解析当前已确认需求和唯一完成 SelectionRun。
4. `BOUND_PAIR` 时取得该有序版本对的排他 advisory lock。
5. 验证两个 extraction 均属于当前项目、均为 `COMPLETED` PDF，且版本不同。
6. 对每个字段取该精确版本对下 `revision DESC` 的最新人工核对记录。
7. 只保留最新状态为 `FOLLOW_UP_REQUIRED` 的字段。
8. 用与预览相同的规范化规则重算摘要，并与 `reviewSnapshotDigest` 比较。
9. 写入 `SalesHandoff`、快照头和快照项。
10. 在同一事务写入审计并终结 Claim。

摘要不一致时返回明确冲突，例如：

```text
SALES_HANDOFF_REVIEW_SNAPSHOT_STALE
```

该冲突不得创建交接、快照或成功审计。

相同 Claim 请求重放返回原 `handoffId` 和原快照回执。同一需求与 SelectionRun 若已有交接但摘要不同，继续返回明确的上下文冲突，不能静默替换。

### 4.1 测试回执模型

隔离验收不实现真实签名 Claim，只模拟真实入口需要满足的回执语义。回执键和内容必须核对：

```text
requestId
actorUserId
projectId
operationType = SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE
payloadDigest
response
```

规范化载荷摘要覆盖：

```text
actorUserId
projectId
requirementId
selectionRunId
shareMode
baselineExtractionId
comparisonExtractionId
previewDigest
```

处理顺序：

1. 在读取回执前检查当前 `sales.handoff.create`；共享路径同时检查当前 `file.read`。
2. 若同 requestId 已存在，核对操作人、项目、命令类型和规范化载荷摘要。
3. 任一不一致返回 `REQUEST_REUSE_MISMATCH`，不返回历史 handoffId 或 snapshotId。
4. 完全一致才返回原回执，即使人工核对台账已有新 revision。
5. 当前权限已撤销时先返回 `FORBIDDEN`，不进入历史回执返回。

该模型的证据仅属于“测试回执”。真实签名 Claim 的签名验证、Claim 表、防篡改和 Web 入口尚未实施，不能把这里的通过结果外推为 Claim 已验收。

## 5. 并发与锁顺序

人工核对写入和共享快照提交使用同一规范化锁顺序：

```text
1. Project 行锁
2. 有序版本对 advisory lock
3. 字段 advisory lock
```

版本对键必须按客户选定方向编码：

```text
projectId
baselineExtractionId
comparisonExtractionId
```

不能把两侧 ID 排序后合并，因为 `A -> B` 与 `B -> A` 是不同选择。

规则：

- 人工核对写入：Project 行锁 → 版本对锁 → 字段锁 → 读取最新 revision → 插入 revision。
- 共享快照提交：Project 行锁 → 版本对锁 → 读取所有字段最新 revision、重算摘要并插入交接/快照。
- 快照头与全部明细必须在同一个受控创建事务中完成；事务中的 `creationTransactionId` 相同，提交后自动封存。
- 交接快照持有版本对排他锁时不再取得字段锁；新核对写入必须等待该版本对锁。
- 预览不持久化，不替代提交校验。预览后若有新 revision 提交，交接提交在取得锁后重算摘要并返回 `SNAPSHOT_STALE`。
- `NOT_SHARED` 只沿用现有 Project 锁，不取得版本对或字段锁。

Web 不应为了取得 Project 行锁而获得 `project` 表 UPDATE 权限。涉及 Project 行锁的核对写入和交接快照提交必须通过受控 Definer 命令执行。

## 6. 读取与权限

### 6.1 客户预览

客户在提交交接前通过受控读取步骤获得：

```text
baselineExtractionId
comparisonExtractionId
snapshotDigest
items: [{ fieldKey, fieldLabel, reviewStatus }]
```

要求：

```text
project.read
file.read
sales.handoff.create
项目属于当前客户
```

预览只读，不持久化；只有创建交接成功后才形成不可变快照。

### 6.2 销售读取

销售通过现有交接卡或销售报告读取快照摘要。读取时必须重新检查实时关系和现有授权：

```text
sales.manage
assignedToId = 当前用户
```

管理员只读仍沿用现有 `project.manage` 分支。

销售不需要也不得因此获得 `file.read`。共享快照的读取 DTO 只允许：

```text
fieldLabel
reviewStatus = FOLLOW_UP_REQUIRED
```

不得返回：

```text
version pair
snapshotDigest
note
PDF 原文
fileVersionId
storageKey
下载链接
完整差异页权限
内部审核意见
```

### 6.3 数据库 ACL

优先复用受控 Definer 命令模式：

- Web 只获得预览、创建和交接读取函数的 `EXECUTE`；
- Web 不获得快照表直接 `INSERT`、`UPDATE`、`DELETE` 或 `TRUNCATE`；
- Worker 和 Maintenance 不获得快照表访问；
- 不新增 `file.read` 给 SALES；
- 不通过扩展通用 `user_role` 写权限实现读取。

## 7. 历史与空状态

界面必须区分：

| 状态 | 显示 |
|---|---|
| `LEGACY_NO_SNAPSHOT` | “此历史交接未记录待核对事项；不能根据当前 PDF 或最新核对记录补推。” |
| `NOT_SHARED` | “本次交接未选择共享版本对。” |
| `SNAPSHOT_EMPTY` | “本次交接绑定的版本对没有‘需继续核对’事项。” |
| `SNAPSHOT_ITEMS` | 仅列出绑定字段名称和“需继续核对”状态。 |

历史交接不回填。不得查询：

- 项目最新 PDF；
- 当前最新人工核对；
- 相同字段名的任意记录；
- 当前需求字段来源；

来为历史交接生成看似准确的摘要。

交接后新增 revision 不修改既有快照。若字段后来从 `FOLLOW_UP_REQUIRED` 变为 `REVIEWED`，旧交接仍保留当时的 revision 和状态；新交接才读取新的最新状态。

若交接已因需求换版变为历史上下文，快照仍可作为该历史卡片的一部分显示，但必须标注为历史交接，不能与当前版本对混合。

## 8. 接口与页面切片

建议的最小垂直切片：

1. 在差异页增加只读“将随销售交接共享的待核对事项”预览。
2. 从预览进入现有客户交接提交，携带精确版本对和摘要。
3. 扩展受控创建命令，同事务保存交接和快照。
4. 扩展受控交接 context/list 返回的安全摘要 DTO。
5. 在销售交接卡和销售报告中显示字段名与“需继续核对”。
6. 对无快照的历史交接显示明确提示。

不得把销售摘要链接到完整差异页，也不得为销售自动补充文件读取权限。

## 9. 验收矩阵

### 9.1 应用与权限

| ID | 场景 | 预期 |
|---|---|---|
| APP-01 | 客户预览两个已完成 PDF 的版本对 | 只看到字段名和状态，不返回备注/原文 |
| APP-02 | 已分配销售打开交接卡 | 看到绑定快照的字段名与“需继续核对” |
| APP-03 | 销售没有 `file.read` | 摘要可见，直接差异页仍拒绝 |
| APP-04 | 同项目未分配销售访问 | 交接和摘要均不可见 |
| APP-05 | 跨项目销售访问 | 不返回交接、快照或字段信息 |
| APP-06 | 销售账号撤销售权限后的读取重放 | 403/受控拒绝，不返回历史快照 |
| APP-07 | 客户提交交接前撤 `file.read` | 预览和创建均拒绝 |
| APP-08 | 客户篡改字段名、状态或 revision | 服务端忽略或摘要不匹配拒绝 |

### 9.2 版本隔离与不可变

| ID | 场景 | 预期 |
|---|---|---|
| DB-01 | 同项目存在两对识别版本 | 每对记录独立，不混入 |
| DB-02 | 同一字段在版本对 A 有记录，版本对 B 没有 | 对应快照只使用各自版本对 |
| DB-03 | 交接后新增人工核对 revision | 既有快照不变 |
| DB-04 | 交接后把字段改为 `REVIEWED` | 既有快照仍保留原 revision/状态 |
| DB-05 | 历史交接没有快照 | 不回推、不回填 |
| DB-06 | 快照为空 | 保留快照头，明确显示本次无事项 |
| DB-07 | 修改/删除/TRUNCATE 快照 | 数据库拒绝 |
| DB-08 | 子项 revision 与快照头版本对不一致 | 复合外键拒绝 |
| DB-09 | 提交后向已有非空快照追加合法 revision | `42501`，快照不变 |
| DB-10 | 提交后向 SNAPSHOT_EMPTY 追加后来产生的合法 revision | `42501`，仍为空快照 |
| DB-11 | 同一创建事务写多个明细 | 正常提交，全部属于同一 `creationTransactionId` |
| DB-12 | 创建事务中一个明细失败 | 交接、快照头、已插入明细整体回滚 |

### 9.3 幂等、并发和回滚

| ID | 场景 | 预期 |
|---|---|---|
| TX-01 | 同一 Claim 同载荷重放 | 同一 handoffId，不新增快照/审计 |
| TX-02 | 同需求与 SelectionRun、不同摘要 | 明确冲突，不覆盖旧交接 |
| TX-03 | 预览后人工核对改变 | 摘要过期冲突 |
| TX-04 | 快照写入失败 | 交接和成功审计一并回滚 |
| TX-05 | 审计写入失败 | 交接与快照一并回滚 |
| TX-06 | 并发创建同一上下文 | 唯一约束保证只产生一个交接 |
| TX-07 | 跨项目 extraction ID | 拒绝且不泄露项目信息 |
| TX-08 | 成功回执后台账增加 revision | 完全相同的成功请求仍返回原快照 |
| TX-09 | 同 requestId 但操作人、项目、命令或载荷不同 | `REQUEST_REUSE_MISMATCH`，不返回原标识 |
| TX-10 | 撤权后重放成功请求 | `FORBIDDEN`，不返回原标识 |

### 9.4 E2E

使用广州旧楼加装合成项目：

1. 上传基准、对照两份 PDF；
2. 在 `budgetMax` 标记 `FOLLOW_UP_REQUIRED`；
3. 在交接前预览 `budgetMax / 需继续核对`；
4. 确认需求、生成 `DEMO_MOCK` 选型并提交交接；
5. 管理员分配销售；
6. 已分配销售在交接卡看到 `预算上限 / 需继续核对`；
7. 同项目另一销售不可见；
8. 跨项目访问不可见；
9. 新增另一版本对的人工核对，当前交接摘要不变；
10. 后续把 `budgetMax` 改为 `REVIEWED`，原交接仍保留原快照；
11. 客户和销售只看到允许字段，不见备注、原文、下载链接或完整差异页。

## 10. 实施顺序与失败处置

若设计获批，建议顺序：

1. 新增 Prisma Schema 和 forward Migration；
2. 在一次性 PostgreSQL 验证约束、不可变 Trigger、复合外键和零事项状态；
3. 安装预览/创建/读取函数和最小 ACL，验证 Web 无直接表写权限；
4. 更新 Zod contract、应用创建和读取路径；
5. 更新客户预览、销售卡片和销售报告；
6. 跑数据库、定向、typecheck 和隔离 Playwright；
7. 旧交接保持只读，不回填；
8. 失败时保留原交接读取和销售跟进能力，隐藏摘要区，不以当前数据猜测回退。

## 11. 一次性 PostgreSQL 最小验证

验证脚本：[`verify.ps1`](verify.ps1)

候选约束：[`candidate.sql`](candidate.sql)

### 11.1 已实测

```text
PASS  NOT_SHARED 无需 file.read，按现有 sales.handoff.create 创建
PASS  BOUND_PAIR 缺少 file.read 被拒绝
PASS  BOUND_PAIR 明确共享但零事项创建 SNAPSHOT_EMPTY
PASS  历史交接无快照读取为 LEGACY_NO_SNAPSHOT
PASS  快照头 handoff/project 复合外键
PASS  快照头拒绝跨项目 PDF extraction
PASS  明细拒绝跨项目 manual review
PASS  明细拒绝反向有序版本对
PASS  明细拒绝不同 fieldKey
PASS  明细拒绝不存在的 revision
PASS  明细拒绝 REVIEWED revision 伪装为 FOLLOW_UP_REQUIRED
PASS  快照 UPDATE、明细 DELETE、两张表 TRUNCATE 均被拒绝
PASS  同一创建事务正常写入两个快照明细
PASS  快照提交后向非空快照追加合法 FOLLOW_UP_REQUIRED revision 被 42501 拒绝
PASS  SNAPSHOT_EMPTY 提交后出现合法 revision 仍不能晚到追加
PASS  创建事务中明细失败时交接、快照头和已插入明细整体回滚
PASS  sales_handoff 同需求/选型唯一约束保持
PASS  测试回执保存并校验操作人、项目、命令类型和规范化载荷摘要
PASS  成功回执后台账新增 revision，完全相同的成功请求仍返回原 handoff/snapshot
PASS  同 requestId 但上下文不同返回 REQUEST_REUSE_MISMATCH，且不返回原标识
PASS  撤权后重放返回 FORBIDDEN，且不返回原 handoff/snapshot 标识
PASS  已分配销售读取只得到 fieldLabel + reviewStatus
PASS  未分配销售读取被拒绝
PASS  管理员沿用 project.manage 只读
PASS  实时重新分配后读取权限随当前 assignedToId 变化
PASS  撤销售权限后读取拒绝，恢复后重新允许
PASS  同一成功请求撤权时不返回历史结果
PASS  同一成功请求重新授权后返回原 handoff/snapshot
PASS  不同共享版本对返回 CONTEXT_EXISTS，不改写原快照
PASS  不同摘要返回 SNAPSHOT_STALE，不改写原快照
PASS  双连接：后到交接提交等待先到核对事务，提交后返回 SNAPSHOT_STALE
PASS  过期首次提交没有创建 handoff、snapshot 或 item
PASS  重新预览后可创建零事项快照
PASS  一次性数据库在验证完成后删除
```

并发原始日志显示：

```text
连接 B：siteConditions revision 2 / REVIEWED 已插入，持有 Project、版本对、字段锁并休眠
连接 A：同一版本对的交接快照提交等待约 4.7 秒
连接 B：COMMIT
连接 A：SNAPSHOT_STALE
```

这里的回执是隔离测试模型，不是正式签名 Claim。验证覆盖回执键、规范化载荷、当前权限复核和重放行为；Ed25519 签名、Claim 表、Claim consume/finalize 和真实 Web 入口仍未接线。

原始证据：

- [`SHA256SUMS.txt`](SHA256SUMS.txt)
- [`evidence/summary.json`](evidence/summary.json)
- [`evidence/verification-setup.log`](evidence/verification-setup.log)
- [`evidence/candidate-install.log`](evidence/candidate-install.log)
- [`evidence/verification-functions.log`](evidence/verification-functions.log)
- [`evidence/constraints.log`](evidence/constraints.log)
- [`evidence/replay.log`](evidence/replay.log)
- [`evidence/concurrency-preview.log`](evidence/concurrency-preview.log)
- [`evidence/concurrency-review.stdout.log`](evidence/concurrency-review.stdout.log)
- [`evidence/concurrency-review.stderr.log`](evidence/concurrency-review.stderr.log)
- [`evidence/concurrency-submit.log`](evidence/concurrency-submit.log)
- [`evidence/concurrency.log`](evidence/concurrency.log)
- [`evidence/concurrency-assert.log`](evidence/concurrency-assert.log)
- [`evidence/catalog.log`](evidence/catalog.log)
- [`evidence/database-create.log`](evidence/database-create.log)
- [`evidence/database-drop.log`](evidence/database-drop.log)

### 11.2 尚未实测

```text
NOT VERIFIED  在完整 Prisma 迁移后的真实 schema 安装 candidate.sql
NOT VERIFIED  正式 Web/Worker/Maintenance ACL 和 EXECUTE 集合
NOT VERIFIED  真实 Web 页面、Claim 签名和客户/销售浏览器流程
NOT VERIFIED  正式 Migration、Contract 或共享数据库升级
NOT VERIFIED  历史生产数据数量和分布
```

最小验证只证明候选关系、Trigger/FK/CHECK、快照封存、锁顺序语义、测试回执的拒绝/恢复和读取 DTO 行为，不证明完整应用或真实 Claim 已实现。

## 12. 已固定的设计决定

1. 采用 header + item 两张不可变快照表，不把关系放入 `createPayload`。
2. 没有 PDF 或客户明确不共享时，写入 `NOT_SHARED`，沿用现有交接权限。
3. 共享路径同时要求当前项目 `file.read` 和 `sales.handoff.create`。
4. 销售只读取 `fieldLabel` 与 `reviewStatus`，不授予 `file.read`。
5. 历史无快照不回填，统一显示 `LEGACY_NO_SNAPSHOT`。
6. 明确共享且零事项写快照头，响应状态为 `SNAPSHOT_EMPTY`。
7. 快照头与明细必须在同一创建事务写入，提交后通过数据库事务标识自动封存。
8. 回执必须核对操作人、项目、命令类型和规范化载荷摘要；权限检查先于历史结果返回。

## 13. 本轮状态

```text
R2.1 DESIGN: COMPLETE
SNAPSHOT SEALING: VERIFIED IN MINIMAL DB
ISOLATED CANDIDATE SQL: VERIFIED
CONCURRENCY PROTOCOL: VERIFIED IN MINIMAL DB
REPLAY/REAUTHORIZATION: VERIFIED IN MINIMAL DB
TEST RECEIPT MODEL: VERIFIED / NOT A SIGNED CLAIM
RUNTIME IMPLEMENTATION: NOT AUTHORIZED
NEW MIGRATION: NOT CREATED
ACL CHANGE: NOT EXECUTED
SHARED DATABASE: READ-ONLY / NOT MODIFIED
FORMAL CONTRACT/DEPLOYMENT: NOT EXECUTED
```
