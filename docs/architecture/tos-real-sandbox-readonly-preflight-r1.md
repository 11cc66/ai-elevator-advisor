# 火山引擎 TOS 真实沙箱准入与只读预检 R3

日期：2026-12-12

## 0. 结论

```text
BASE:                               f9e6dfad6ae1841434f77534fef1c113beb9b3b2
R1 HEAD:                            4e82b80c089618d7aaf1749b78745a86fff4e82a
R2 HEAD:                            c65b4625659d999c5659d7c80354b6c2c5e6b529
STARTUP SCANNER TEXT DIFFERENCES:   55
NEWLINE-ONLY DIFFERENCES:           55
CONTENT DIFFERENCES:                0
OFFLINE READ-ONLY PREFLIGHT:        PASS
TARGET CONFIG/CLIENT SNAPSHOT:      FROZEN BEFORE FIRST AWAIT
PUBLIC ACCESS BLOCK READBACK:       NO DISCLOSED OFFICIAL API/SDK
REAL TOS SANDBOX:                   NOT RUN
REAL PROVIDER QUALIFICATION:        NOT VERIFIED
PRODUCTION OBJECT STORAGE:          OBJECT_STORAGE_REQUIRED
```

本轮没有访问真实 TOS、加载真实凭据、创建云资源或执行删除探针。只读预检
入口可由未来明确授权的本机客户端包装器注入；当前验收仅使用假凭据与本地
回环替身。

## 1. 基线与启动扫描

### 1.1 Git

```text
Target branch: codex/latest-local-sync-20261128
Expected base: f9e6dfad6ae1841434f77534fef1c113beb9b3b2
Merge parents: 5a39e1375195bb229c6e2adb0865087d69494976
               8aaa7f8c3400d759081758bb6c7de43bef87eb52
Worktree at start: clean
```

`pnpm security:startup` 的基线输出为：

```text
worktreeStatus=PASS
headStatus=PASS
headVsWorktree=DIFFERENT
differences=55
worktreeFindings=[]
headFindings=[]
unknowns=[]
```

扫描器报告的是 HEAD blob 与 Windows 检出文件之间的原始换行字节差异。
逐文件检查只做了 `CRLF -> LF` 与 `CR -> LF` 换行归一化，没有修改 Unicode、
空白或其他字节：

```text
Files compared:        55
Newline-only:          55
Content differences:   0
Raw-identical:          0
```

逐项结果保存在本轮本机证据目录的
`newline-normalized-diff.json` 与 `newline-normalized-diff.log`。
`git ls-files --eol` 全量输出保存在 `git-ls-files-eol.txt`。原始扫描规则未
修改，未增加路径排除，也未把 `UNKNOWN` 改成 `PASS`。

## 2. 官方证据矩阵

状态含义：

| 状态 | 含义 |
|---|---|
| `VERIFIED` | 官方文档明确支持已确认的单项事实 |
| `PENDING` | 仍需账号控制台、工单或真实沙箱确认 |
| `NOT RUN` | 本轮明确未执行 |
| `NOT VERIFIED` | 当前证据不足，不能视为通过 |

### 2.1 中国大陆个人账户

| 项目 | 当前结论 | 来源 |
|---|---|---|
| 中国大陆个人实名方式 | 支持抖音/微信扫脸、当前设备扫脸、银行卡认证 | 官方文档 |
| 海外个人实名 | 当前不支持海外个人使用火山引擎；应使用企业认证或海外站 | 官方文档 |
| 个人主体账号数量 | 一个个人主体最多实名认证 3 个账号 | 官方文档 |
| 实名变更 | 个人账号可升级企业主体；企业不能降为个人；实名认证后不可解绑 | 官方文档 |
| 个人账号能否购买并使用大部分云服务 | 官方说明购买或使用大部分云服务前须实名认证 | 官方文档 |
| 特定个人账号能否开通 TOS | 未在 TOS 文档中找到个人专属禁止条款，但仍须用实际账号核对产品开通、配额和 IAM | `PENDING` |
| 个人账号能否创建所需 IAM 用户/STS | 官方 IAM 文档说明可按用户、Bucket、前缀授权，但未证明具体账号的 IAM/STS 配额 | `PENDING` |
| 个人账号能否获得 TOS 技术支持 | 未找到只允许企业客户的明确限制 | `PENDING` |

官方来源：

- [实名认证基本介绍](https://docs.volcengine.com/docs/zh/account-related/basic-introduction.md)
- [IAM 权限管理概述](https://docs.volcengine.com/docs/zh/torch-object-storage/overview-of-rights-management.md)
- [IAM 典型策略示例](https://docs.volcengine.com/docs/zh/torch-object-storage/iam-policy-examples.md)

### 2.2 地域、Bucket 与版本控制

| 项目 | 当前结论 | 来源 |
|---|---|---|
| 中国大陆候选地域 | 北京 `cn-beijing`、广州 `cn-guangzhou`、上海 `cn-shanghai` | 官方文档 |
| 公共外网 Endpoint | 对应 `tos-<region>.volces.com`；以控制台实际域名为准 | 官方文档 |
| 固定 IP / hosts | 官方明确不建议；TOS 域名解析地址可能变化 | 官方文档 |
| Bucket 默认访问 | Bucket 和 Object 默认私有 | 官方文档 |
| Bucket 类型 | `GetBucketInfo.Type` 明确返回 `fns`（扁平桶）或 `hns`（分层桶） | 官方文档 |
| Bucket ACL | `GetBucketACL` 返回 `Grants`；`AllUsers`、`AuthenticatedUsers` 属于公开组授权 | 官方文档 |
| Bucket Policy | `GetBucketPolicy` 返回桶策略；`Allow + Principal=*` 且无边界条件属于公开访问 | 官方文档 |
| Policy Principal | `Allow` 必填；官方格式为字符串数组，元素为 `*` 或账号 ID（可带 `/IAMUserName`） | 官方文档 |
| Policy 缺失 | 只有 `HTTP 404 + NoSuchBucketPolicy + policy=null` 可表示无桶策略 | 官方文档 |
| ACL Permission | 只允许 `READ`、`READ_NON_LIST`、`WRITE`、`READ_ACP`、`WRITE_ACP`、`FULL_CONTROL` | 官方文档 |
| 版本控制 | 创建时或创建后开启；开启后不可关闭，只能暂停 | 官方文档 |
| 版本控制费用 | 开启动作本身不额外计费；历史版本占用存储，历史版本下载/恢复产生请求、流量等费用 | 官方文档 |
| 版本 ID | 开启状态生成唯一版本 ID；暂停后的新上传版本 ID 可为 `null` | 官方文档 |
| Delete Marker | 开启状态未指定版本删除会插入 Delete Marker；指定版本删除会删除该版本 | 官方文档 |
| 分层桶 | 官方说明分层桶暂不支持 `ListObjectVersions`，沙箱必须使用普通对象存储 Bucket | 官方文档 |

官方来源：

- [地域与访问域名](https://docs.volcengine.com/docs/zh/torch-object-storage/regions-and-endpoints.md)
- [开启和暂停版本控制](https://docs.volcengine.com/docs/zh/torch-object-storage/enabling-and-suspending-versioning.md)
- [版本控制概述](https://docs.volcengine.com/docs/zh/torch-object-storage/overview-2.md)
- [DeleteObject](https://docs.volcengine.com/docs/zh/torch-object-storage/delete-object.md)
- [ListObjectVersions](https://docs.volcengine.com/docs/zh/torch-object-storage/list-object-versions.md)
- [GetBucketInfo](https://docs.volcengine.com/docs/zh/torch-object-storage/get-bucket-info.md)
- [GetBucketACL](https://docs.volcengine.com/docs/zh/torch-object-storage/get-bucket-acl.md)
- [GetBucketPolicy](https://docs.volcengine.com/docs/zh/torch-object-storage/get-bucket-policy.md)
- [桶策略模板及参数说明](https://docs.volcengine.com/docs/zh/torch-object-storage/bucket-policy-templates-and-parameters.md)
- [阻止公开访问](https://docs.volcengine.com/docs/zh/torch-object-storage/prevent-public-access.md)

### 2.3 最小权限目标

官方 `ListObjectVersions` 要求 Bucket 读权限，`GetBucketPolicy` 要求桶所有者
或获得 `GetBucketPolicy` 权限的 IAM 子用户；IAM 示例支持资源级
`trn:tos:::<bucket>` 与 `trn:tos:::<bucket>/<prefix>*`，并提供
`tos:ListBucket` 前缀条件和 `tos:PutObject`、`tos:DeleteObject` 等动作。

本轮只读预检把实际调用限定为：

```text
qualification:
  HeadBucket
  GetBucketInfo
  GetBucketVersioning
  GetBucketAcl
  GetBucketPolicy
  PublicAccessBlockReadEvidence
  ListObjectVersions

web:
  local target binding only

worker:
  local target binding only
```

未来完整验收的目标权限如下，精确 IAM Action 名称仍须用实际策略验证：

| 逻辑身份 | 允许 | 必须拒绝 | 状态 |
|---|---|---|---|
| Qualification Reader/Admin | Bucket 存在性/类型/地域、版本控制、ACL、桶策略、阻止公开访问只读证据、专用前缀完整版本清单 | 改动桶策略、版本控制、ACL、删除业务对象 | 精确 Action 名称 `PENDING`，真实权限 `NOT VERIFIED` |
| Web Publisher | 专用前缀条件 PutObject、受控发现、精确 VersionId 读回 | DeleteObject、删除版本、生命周期、桶策略、版本控制配置 | `NOT VERIFIED` |
| Worker Reader | 仅指定 VersionId 的 Get/Head | Put、Delete、LIST 发现、桶策略和配置修改 | `NOT VERIFIED` |
| 临时删除探针 | 只对本次已证明归属的合成对象执行独立授权删除尝试 | 任何历史/业务对象 | 单独授权项，本轮 `NOT RUN` |

官方尚不足以证明 `GetObjectVersion`、Delete Marker 条件写、并发
`If-None-Match: *` winner/loser 语义或个人账号 IAM 配额。这些全部保持
`NOT VERIFIED`，不得从 SDK 示例或客户端回显推断。

官方文档说明了阻止公开访问的四个配置项及其作用，但本轮未取得公开、稳定的
对应读取 API。因此预检把 `getPublicAccessBlock` 定义为独立只读证据接口：
只有来源明确为 `OFFICIAL_READ_API` 且四个阻断项均可读时才能 PASS；权限拒绝、
字段缺失或来源不明一律失败。真实包装器在找到可核验的官方读取入口前，真实
沙箱不得通过该门禁。

## 3. 工单证据

最新私人工单结论已记录：

```text
当前官方文档未公开对应的只读 API 或 SDK 方法
账号级阻止公开访问最终状态:        NO PUBLIC READBACK METHOD
桶级阻止公开访问最终状态:          NO PUBLIC READBACK METHOD
```

公开依据：
[阻止公开访问](https://docs.volcengine.com/docs/zh/torch-object-storage/prevent-public-access.md)。

核对受控本机工单材料时，当前可见原文为咨询正文，不包含可公开引用的供应商
字段表。工单原文、工单编号、账号 ID、控制台截图、凭据和其他可识别信息均不
写入公开仓库。

项目为四项状态暂用以下内部字段名：

```text
blockPublicAcls
ignorePublicAcls
blockPublicPolicy
restrictPublicBuckets
```

这些名称仅用于项目代码、测试和文档内部对齐，不是已确认的火山引擎 TOS
响应字段名。供应商官方字段名仍为 `PENDING OFFICIAL CONFIRMATION`。

工单附件只引用官方文档。最新结论按 `PRIVATE_SUPPORT_RESPONSE` 记录，不能
升级为 `OFFICIAL_READ_API` 证据。

因此，`getPublicAccessBlock` 继续保持 independent fail-closed 契约：

- 只有实际返回明确 `OFFICIAL_READ_API` 来源和四项可读结果时才可能通过。
- Bucket ACL、Bucket Policy、控制台截图、工单文字或人工口头确认均不能替代
  四项配置及其最终生效状态的官方只读证据。
- 证据缺失、权限拒绝、来源不符或最终状态无法确定时，整体只读预检保持
  `FAIL`，真实沙箱保持 `NOT RUN`。

历史技术问题草案
`docs/architecture/wp-2a-volcengine-tos-official-support-inquiry-draft-r1.md`
仍保持其自身的历史状态：

```text
DRAFT ONLY
NOT SUBMITTED
NO PROVIDER RESPONSE
```

上述历史状态不覆盖本文件 §3 新增的最新私人工单结论。工单原文和附件元数据
只在受控本机证据位置保留；公开仓库不保存原文、账号 ID、截图或凭据。

现有离线回归已经覆盖“ACL 和桶策略均通过，但四项开关证据缺失”的组合：

- `apps/web/tests/tos-readonly-preflight.test.ts` 的默认夹具为私有 ACL 和
  `HTTP 404 + NoSuchBucketPolicy + policy=null`。
- `PUBLIC_ACCESS_STATE_UNKNOWN` 矩阵项只把 `publicAccessBlock` 改为
  `UNKNOWN`。
- 参数化测试断言整体 `status=FAIL`、包含
  `PUBLIC_ACCESS_STATE_UNKNOWN`，且 `mutationCalls=0`。

因此本批不重复新增同类测试，仅复跑现有定向用例确认门禁未变化。

## 4. 独立只读预检入口

文件：

```text
apps/web/scripts/provider-qualification/tos-readonly-preflight.ts
apps/web/scripts/provider-qualification/tos-readonly-preflight-cli.ts
apps/web/scripts/provider-qualification/tos-sandbox-target.ts
apps/web/tests/tos-readonly-preflight.test.ts
```

纯目标类型与摘要算法已从现有 #61/#62 验收契约抽到
`tos-sandbox-target.ts`，并由原验收模块原位重导出，避免两份摘要实现漂移。

默认命令：

```powershell
pnpm --filter @elevator/web qualify:tos:readonly-preflight
```

输出固定为：

```text
status=NOT_RUN
networkCalls=0
realSandbox=NOT_RUN
productionAdmission=OBJECT_STORAGE_REQUIRED
```

未来在线入口：

```powershell
pnpm --filter @elevator/web exec tsx scripts/provider-qualification/tos-readonly-preflight-cli.ts --online
```

没有明确授权的本机客户端包装器注入时，返回
`READONLY_CLIENTS_NOT_INJECTED`、`networkCalls=0`、退出码 2。CLI 本身不读取
任何云凭据，也不会自动加载 SDK。

### 4.1 非敏感目标配置

```text
TOS_READONLY_AUTHORIZATION_REF
TOS_READONLY_AUTHORIZATION_TARGET_DIGEST
TOS_READONLY_ACCOUNT_ID
TOS_READONLY_REGION
TOS_READONLY_BUCKET
TOS_READONLY_PREFIX=tos-sandbox-r1/<run-id>/
```

`AUTHORIZATION_TARGET_DIGEST` 必须等于账号、Region、Bucket、前缀按现有
#61/#62 规范化算法计算的 16 位摘要。专用前缀必须严格符合
`tos-sandbox-r1/<run-id>/`：

- 共享根 `tos-sandbox-r1/`、空 run-id `tos-sandbox-r1//` 拒绝。
- `<run-id>` 只允许 1–63 位 ASCII 字母、数字、`.`、`_`、`-`，首字符必须为
  字母或数字。
- 禁止额外路径层级、`..`、反斜杠、双斜杠、控制字符和超长路径。

配置缺失、摘要错误或前缀畸形时，预检在调用任何客户端前停止。

### 4.2 调用前门禁

函数进入后、第一次 `await` 前先冻结一份运行快照，固定授权配置、三个角色
客户端引用、目标摘要和后续读取参数。异步等待期间调用方修改原配置对象或
替换角色客户端，不会影响本次运行。

预检先读取快照中的 Qualification、Web、Worker 三个客户端目标，并逐项核对：

```text
providerKind = VOLCENGINE_TOS
role = qualification | web | worker
environment = SANDBOX (online) | OFFLINE_REPLICA (offline)
accountId
region
bucket
prefix
```

同一实例复用于多个角色、目标不可读取、字段缺失或类型错误、账户/Region/
Bucket/前缀不匹配时，`HeadBucket`、版本控制、ACL、版本清单及所有写入入口
调用数均为 0。

目标绑定通过后，只读检查依次执行：

1. `HeadBucket` 返回 HTTP 200。
2. `GetBucketInfo.Type` 明确为 `fns`，Location 与本轮 Region 一致。
3. Bucket Versioning 明确为 `Enabled`。
4. ACL 至少包含一条有效授权；每条 Permission 必须属于官方六种枚举，且
   `AllUsers`/`AuthenticatedUsers` 公开组授权数量为 0。缺失、null、畸形或
   无法识别的权限一律保持 `UNKNOWN`。
5. 桶策略不存在时，只接受 `HTTP 404 + NoSuchBucketPolicy + policy=null`。
   `NoSuchBucket`、裸 404、其他原因码或矛盾 payload 保持 `UNKNOWN`。
6. `Allow` 的 Principal 必须为官方字符串数组，元素只能为 `*` 或合法账号
   ID/IAM 用户；缺失、null、空数组、对象、单字符串或无法识别的主体保持
   `UNKNOWN`。可证明的公开 Principal 仍直接拒绝；带条件的通配 Principal
   也保持 `UNKNOWN`。
7. 阻止公开访问的四个配置项均有 `OFFICIAL_READ_API` 只读证据且全部开启。
8. 专用前缀的 `ListObjectVersions` 完整、仅含授权前缀，且当前为空。

分层桶、Bucket 类型/Region 不明、ACL 或桶策略权限拒绝、证据缺失、ACL 或
策略公开、阻止公开访问状态未知、清单分页不完整、返回跨前缀对象、已有对象
或 Delete Marker 时均失败。私有 ACL 与公开桶策略组合也必须失败。

### 4.3 脱敏

输出只保留授权引用、账号、Bucket 与前缀的带域分隔 SHA-256 截断摘要；
Region、状态码、Bucket 类型、公开授权数量、策略语句数量、四个公开访问阻断
布尔值、版本/Delete Marker 计数和受控原因码可保留。完整桶策略、Principals、
Resource、账号 ID 和 Bucket 名不输出。输出不包含：

```text
AccessKey / SecretKey / STS Token
Authorization / Cookie / Session
完整账号 ID 或 Bucket 名
完整专用前缀
签名 URL
客户文件正文
```

`credentialsLoaded=false` 是模块级契约：只读预检不读取环境中的真实云凭据；
未来真实客户端由单独审核、仅在本机运行的包装器注入。

## 5. 预检通过后的独立沙箱步骤

以下步骤本轮均为 `NOT RUN`。每一步必须在明确授权的一次性账号、地域、
普通私有 Bucket、专用前缀和操作窗口内执行。

### S0. 目标与环境冻结

- 记录授权引用、账号摘要、Region、Bucket 摘要、前缀摘要、策略版本和授权
  有效期。
- 记录 TOS SDK 版本与二进制/依赖摘要；Node SDK 与 Go 工具只使用已审核版本。
- 记录 Qualification、Web、Worker 三个逻辑身份，确认彼此不同。
- 运行只读预检；只有固定快照下的 `status=PASS`、`mutationCalls=0`、
  `bucketType.observed=fns`、`publicAccess.observed=PRIVATE` 才进入 S1。

### S1. 单次条件 PutObject

- 在空专用前缀生成唯一对象键和合成 PDF。
- 发送 `If-None-Match: *`。
- 只接受 PutObject 的完整成功响应；记录 HTTP 状态、Request ID 和
  `x-tos-version-id`。
- 版本 ID 必须非空、格式有效且不是字面量 `null`。
- 成功后完整读取版本清单、精确 GET，应用侧独立计算长度和 SHA-256。
- 收到成功响应不自动等于原操作归属已证明。

### S2. 并发条件创建

- 两个独立连接同时向同一新键发送 `If-None-Match: *`。
- 必须观察到服务端请求重叠。
- 记录成功数、失败 HTTP 状态和 TOS Error Code。
- 成功 Put 返回的 VersionId 必须等于完整清单中该键唯一对象版本。
- 清单必须无额外对象版本、无 Delete Marker、分页完整。
- 409/412 只表示冲突，不证明失败请求或重试的归属。

### S3. 精确版本读取

- 使用明确授权的 Qualification 身份顺序生成两个同内容不同 VersionId 的合成
  版本。
- 每次写入都必须收到有效完成响应和版本 ID。
- 分别指定 VersionId GET；同一次 GET 的 `x-tos-version-id`、Request ID、
  原始字节必须绑定。
- 实际 VersionId 与期望不同时优先返回版本不匹配；不得以同字节或同 SHA-256
  升级为同一版本。
- 字节完全一致时，应用侧长度与 SHA-256 仍必须独立通过。

### S4. 成功响应丢失

- 首次 PUT 和重试显式复用同一逻辑 operation identity；每次传输使用独立
  attempt identity。
- 本地 mock 或获准的沙箱代理必须独立记录首次请求到达、服务端写入、版本创建、
  写入 Request ID、VersionId 和响应丢弃事件。
- 完整版本清单必须只有一个对象版本、无 Delete Marker。
- 精确回读必须返回同一 VersionId、长度和 SHA-256。
- 缺少独立服务端/持久化操作关联、清单不完整、版本不明或证据冲突时保持
  `COMMIT_UNKNOWN`。
- 409/412、相同内容、客户端参数回显和单个布尔值均不能证明归属。

### S5. Delete Marker 行为

- 仅使用 Qualification 测试身份和本轮新建合成对象。
- 在真实执行任何 DELETE 前，单独确认授权允许 Delete Marker 用例。
- 未指定版本 DELETE 后，检查完整清单中的 Delete Marker、历史版本和当前版本
  指针。
- 再对已有 Delete Marker 的键测试条件 PutObject；记录实际 HTTP 状态、错误码
  和是否创建新版本。
- 必须证明历史对象不被覆盖、条件失败不改变 current pointer。

### S6. Web 与 Worker 最小权限

- Web 测试条件 Put、受控发现和精确读取允许；Delete、删除版本、生命周期、
  桶策略及版本控制配置必须拒绝。
- Worker 测试指定 VersionId Get/Head 允许；Put、LIST 发现和 Delete 必须拒绝。
- 403 必须带可核对的 TOS Error Code 和 Request ID 摘要。
- 权限结论按“投递/请求成功”“消费者/客户端收到”“业务处理成功”分别记录。

### S7. 真实删除探针

真实删除探针是 S5 之外的单独授权项。只有以下条件全部满足才可调用：

```text
本轮条件 Put 已获服务端成功确认
原始 Put Request ID 与独立关联记录一致
指定 VersionId 精确回读通过
完整版本清单仅有该合成对象一个版本
清单无 Delete Marker
删除探针授权为精确 true
```

任一证据缺失或冲突，Web 和 Worker 两类删除探针调用必须为 0。本轮没有提供
真实删除实现，也没有执行删除调用。

## 6. 费用核对清单

官方计费文档说明 TOS 按存储容量、流量、请求次数等计费项分别计费，支持
按量后付费与资源包；最终价格以控制台和定价页为准。

| 项目 | 本轮核对 | 一次授权前需确认 |
|---|---|---|
| 版本控制开启 | 官方说明开启本身不额外计费 | 账号是否受产品白名单/配额限制 |
| 历史版本存储 | 历史版本继续产生存储容量费用 | 2–3 个合成 PDF 版本的容量和保留窗口 |
| 条件 Put、GET、HEAD、LIST | 均属 API 请求，产生请求次数费用 | 预计请求数、重试数和单价 |
| 公网流量 | 公网读取产生流出流量费用 | 运行机器所在网络、是否使用公网 Endpoint |
| 失败/冲突请求 | 需以实际账单确认是否计费 | 409/412、403 和响应丢失重试是否计费 |
| 跨区域/加速/图片处理 | 与 MVP 单次 PutObject 无关 | 明确不启用复制、CDN、加速器、图片处理 |
| 暂停版本控制 | 开启后只能暂停，不能关闭 | 沙箱结束策略、历史版本清理方式与费用 |
| 资源包/余额 | 资源包不能跨账号，部分计费项不覆盖 | 付费主体、币种、余额告警和费用上限 |
| 欠费 | 欠费可能暂停服务并继续累积存储费用 | 低余额提醒、停止条件和负责人 |
| 删除/清理 | 删除指定版本本身也是 API 请求 | 清理授权、删除上限和费用归属 |

官方来源：

- [TOS 计量项和计费项](https://docs.volcengine.com/docs/zh/torch-object-storage/Billingoverview-2.md)
- [TOS 计费常见问题](https://docs.volcengine.com/docs/zh/torch-object-storage/billing-faqs.md)
- [版本控制计费说明](https://docs.volcengine.com/docs/zh/torch-object-storage/overview-2.md)
- [TOS 定价详情](https://www.volcengine.com/pricing?product=TOS&tab=1)

## 7. 下一次一次性授权需要核对

```text
账号主体:       中国大陆个人实名账号
账号引用:       <authorization-ref>
Region:        cn-beijing | cn-guangzhou | cn-shanghai
Endpoint:      控制台实际外网域名，不使用固定 IP/hosts
Bucket:        普通对象存储 Bucket，私有，Versioning=Enabled
Bucket 类型:   非分层桶（ListObjectVersions 要求）
专用前缀:      tos-sandbox-r1/<run-id>/，运行前为空
授权对象:      qualification / web / worker 三个独立逻辑身份
写入范围:      仅专用前缀内、20 MiB 内合成 PDF
读取范围:      仅本轮生成的精确 VersionId
权限:          按 §2.3 的允许/拒绝矩阵，不授予超级用户或桶 Owner
只读访问核查:  BucketInfo/ACL/Policy/阻止公开访问证据均可读取且状态明确
公开访问:      ACL 无公开组授权、Policy 无公开 Allow、四个阻断项全部开启
删除:          默认全禁；Delete Marker 和真实删除探针分别书面授权
费用:          明确付费主体、余额、告警、预算上限和清理责任人
日志:          请求 ID/VersionId 只保存摘要；不保存凭据和原始文件
终止条件:      任一目标不匹配、凭据不可撤销、费用超限或清单不完整
```

以下事项尚不能宣布通过：

```text
中国大陆个人账号对 TOS 的实际产品准入
个人账号 IAM/STS 配额与最小权限实际拒绝
Versioning 开启时 If-None-Match: * 的服务端原子 winner/loser 语义
Delete Marker 下的条件写入语义
响应丢失后的独立服务端归属证明
真实 Provider 指定版本读取
真实删除探针
```

## 8. 交付状态

本轮代码仅位于离线资格工具、共享纯目标契约、测试与文档；未接入生产 Web/
Worker 存储工厂，未修改 Schema、Migration、数据库、正式 ACL 或部署。生产
继续返回 `OBJECT_STORAGE_REQUIRED`。

## 9. 本轮验证

| 检查 | 结果 |
|---|---|
| `pnpm db:generate` | `PASS` |
| `pnpm build:packages` | `PASS` |
| `pnpm typecheck` | `PASS`，8 个工作区 |
| 三项 TOS 离线测试 | `PASS`，3 文件 / 99 测试 |
| Web 全量单测（仓库 CI 合成环境） | `PASS`，84 文件 / 937 测试 |
| 目标快照定向回归 | `PASS`，1 项 |
| 专用前缀边界矩阵 | `PASS`，5 项 |
| Bucket 类型/ACL/Policy/公开状态矩阵 | `PASS`，9 项 |
| Policy 404 缺失证据矩阵 | `PASS`，5 项 |
| Policy Principal 格式矩阵 | `PASS`，8 项 |
| ACL Permission 枚举矩阵 | `PASS`，10 项 |
| `pnpm security:startup` | `PASS`，`unknowns=[]`，新增脚本无 finding |
| 默认只读预检 CLI | `NOT_RUN`，`networkCalls=0`，退出码 0 |
| `--online` 未注入客户端 | `NOT_RUN`，`networkCalls=0`，退出码 2 |
| `git diff --check` | `PASS` |
| Go 跨进程套件 | 本机 `NOT RUN`：当前 PATH 无 `go`；须由远端 CI 复核 |

Go 套件不能把“未安装工具链”报告为通过。远端 CI 的 `Set up Go`、`go mod
verify`、`go vet`、`go test` 和 `qualify:tos:go` 步骤作为最终证据。
