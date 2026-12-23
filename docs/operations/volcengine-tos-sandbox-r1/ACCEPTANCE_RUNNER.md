# TOS 沙箱验收工具 R3

## 一键离线验收

```powershell
pnpm --filter @elevator/web qualify:tos:sandbox
```

该命令使用注入式 SDK 替身，不读取云凭据、不创建资源、不发起网络请求。

## 在线入口

```powershell
pnpm --filter @elevator/web exec tsx scripts/provider-qualification/tos-sandbox-cli.ts --online
```

没有经明确授权的本地 SDK 客户端注入时，入口返回：

```json
{"status":"NOT_RUN","reason":"AUTHORIZED_SDK_CLIENTS_NOT_INJECTED","networkCalls":0}
```

`@volcengine/tos-sdk@2.9.1` 的 `tos-crc64-js` 依赖包含仓库供应链策略未批准的
build script，因此未加入生产或开发依赖图。在线阶段必须使用另行审核的本机
SDK 客户端包装器分别注入 Qualification、Web、Worker 三个 `TosSandboxClient`
实例至 `globalThis.__TOS_SANDBOX_CLIENTS__`；本工具和生产工厂均不会自动加载
或批准该脚本。入口按以下退出码区分结果：

```text
PASS   -> 0
FAIL   -> 1
UNKNOWN / NOT RUN -> 2
```

`pnpm exec` 会把底层非零结果再归一为自身失败码。需要保留脚本实际
`NOT_RUN=2` 证据时，在 `apps/web` 中直接执行
`.\\node_modules\\.bin\\tsx.cmd scripts/provider-qualification/tos-sandbox-cli.ts --online`。

包装器的 `probeDestructivePermissionDenied` 必须调用对应的 Provider 删除尝试
并原样返回拒绝状态；只有本次新建的合成对象通过操作身份、版本清单和精确回读
确认归属，且显式启用删除探针授权后才调用。探针入参必须包含已核验目标摘要、
账号、Region、Bucket、前缀、对象键和 VersionId。runner 不获得生产删除能力。

## 必需配置

以下值仅从本机安全环境提供，不写入仓库或日志：

```text
TOS_SANDBOX_AUTHORIZATION_REF
TOS_SANDBOX_AUTHORIZATION_TARGET_DIGEST
TOS_SANDBOX_ACCOUNT_ID
TOS_SANDBOX_REGION
TOS_SANDBOX_BUCKET
TOS_SANDBOX_PREFIX=tos-sandbox-r1/<run-id>/
TOS_SANDBOX_DESTRUCTIVE_PROBE_AUTHORIZED=false
```

本机 SDK 包装器还须从安全来源取得：

```text
TOS_QUALIFICATION_ACCESS_KEY_ID
TOS_QUALIFICATION_ACCESS_KEY_SECRET
TOS_WEB_ACCESS_KEY_ID
TOS_WEB_ACCESS_KEY_SECRET
TOS_WORKER_ACCESS_KEY_ID
TOS_WORKER_ACCESS_KEY_SECRET
```

可选 STS Token 使用对应 `STS_TOKEN` 变量。任何凭据、签名 URL、真实文件或
原始对象内容都不得写入证据。

只有本轮书面授权明确允许真实删除探针时，才可把
`TOS_SANDBOX_DESTRUCTIVE_PROBE_AUTHORIZED` 设置为精确字符串 `true`。

## 在线预检

在进入本轮写入、并发、响应丢失和 Delete Marker 验收前，先执行独立只读
预检：

```powershell
pnpm --filter @elevator/web qualify:tos:readonly-preflight
```

未来获准在线执行时使用：

```powershell
pnpm --filter @elevator/web exec tsx scripts/provider-qualification/tos-readonly-preflight-cli.ts --online
```

默认和未注入授权客户端的在线入口均返回 `NOT_RUN`、`networkCalls=0`，且
不读取真实凭据。目标绑定、版本控制、私有配置、专用前缀和证据边界见
`docs/architecture/tos-real-sandbox-readonly-preflight-r1.md`。
未来获准在线执行时的目标、最小权限、本机凭据注入和控制台补充取证清单见
`docs/operations/volcengine-tos-sandbox-r1/READONLY_PREFLIGHT_ONLINE_CHECKLIST.md`。
仓库内 Go 桥通过 `createTosGoReadonlySandboxClients` 提供
`OFFLINE_REPLICA` 只读预检适配；它不加载凭据，继续拒绝 `SANDBOX`。

`runTosSandboxAcceptance` 在写任何对象前必须确认：

- 授权引用、授权目标摘要、账号、Region、Bucket 和专用前缀均非空。
- `TOS_SANDBOX_AUTHORIZATION_TARGET_DIGEST` 与账号、Region、Bucket、前缀的
  规范化摘要一致。
- 前缀以 `tos-sandbox-r1/` 开始且不含 `..`。
- Qualification、Web、Worker 三个实例彼此不同，且各自 `getTarget()` 返回
  对应角色、`OFFLINE_REPLICA` 或 `SANDBOX` 环境、同一账号、Region、Bucket
  和本轮前缀。
- Qualification 客户端 `HeadBucket` 返回 200。
- `GetBucketInfo.Type=fns` 且 Location 与授权 Region 一致。
- Bucket Versioning 为 `Enabled`。
- Bucket ACL 的 Permission 属于官方六种枚举，且无
  `AllUsers`/`AuthenticatedUsers` 公开组授权。
- Bucket Policy 缺失只接受 `HTTP 404 + NoSuchBucketPolicy + policy=null`。
- `Allow` 的 Principal 使用官方字符串数组；公开 Principal 拒绝，缺失、
  null、对象、单字符串、空数组或未知主体保持 `UNKNOWN`。
- 阻止公开访问四个配置项具有 `OFFICIAL_READ_API` 只读证据且全部开启。
- 专用前缀严格符合 `tos-sandbox-r1/<run-id>/`、完整、无历史对象。

目标绑定失败发生在 `HeadBucket`、写入和权限探针前。任一失败时写入与探针调用
均为 0。

## 用例

1. 同一新键并发 `If-None-Match: *`。
   - 记录成功数、409/412、Error Code。
   - Qualification Reader 采集 Versions/DeleteMarkers。
   - 成功 Put 返回的 VersionId 必须等于完整版本清单中唯一对象版本。
   - 仅当成功数 1、对象版本数 1、VersionId 相等、DeleteMarker 0 时 PASS。

2. 首次写入成功但客户端丢失响应。
   - 原写入和重试均使用同一持久化 operation identity 和对象键。
   - 重试预期 409/412。
   - 唯一版本、精确回读 VersionId、长度和 SHA-256 一致只记为
     `fieldMatch=true`。
   - 本地包装器通过 `readServerOperationAssociation` 返回服务端对象元数据或
     持久化操作存储中的独立证据。
   - 证据必须同时包含原操作、对象键、写入 Request ID/Version ID、同次精确
     回读 Request ID/Version ID、大小和 SHA-256。回调复述输入或单个布尔值
     不构成证据。
   - 只有真实 `SANDBOX` 环境完整匹配时才记录 `PROVEN_IN_SANDBOX`；
     `OFFLINE_REPLICA` 即使流程匹配也保持 `NOT_VERIFIED`。
   - 缺少显式关联或关联字段不一致时保持 `UNKNOWN` / `NOT_VERIFIED`。
   - 同键版本清单必须声明 `isComplete=true` 并记录对象版本数与 Delete Marker
     数。清单 403、分页不完整、存在 Delete Marker 或多版本时保持 `UNKNOWN`
     并记录实际原因与计数，不能升级归属。

3. 相同 PDF 两版本。
   - 使用本轮明确授权的 Qualification 身份，在同一对象键顺序写入两次。
   - 两次写入都必须返回有效完成响应和 VersionId。
   - 两次指定 VersionId GET，分别比较同次响应 `x-tos-version-id`、长度、
     SHA-256。

权限证据分别记录期望、实际、HTTP 状态和 TOS Error Code：

- Web：条件 Put 允许，精确版本 Get 允许，Versions 发现允许，Delete 必须拒绝。
- Worker：指定版本 Get 允许，Put、Delete 和 Versions 发现必须拒绝。
- Web 与 Worker 任一允许项被拒绝、任一拒绝项被允许，或返回其他状态，
  对应项即 FAIL。
- Delete 探针调用前必须同时满足：条件 Put 获得 200 和 VersionId；原 Put
  Request ID 与关联记录一致；指定版本精确回读通过；`isComplete=true` 的完整
  清单仅含该键一个对象版本且无 Delete Marker；显式删除探针授权已开启。
- 上述任一证据缺失、冲突或清单读取失败时，Web 与 Worker 两类 Delete 探针
  调用均为 0。

## 证据与脱敏

runner 输出不保存原始对象内容、AccessKey、SecretKey、STS Token 或签名 URL。
授权引用、账号、Bucket、Request ID、Version ID 和 operation identity 仅保存
带域分隔的 SHA-256 截断摘要。需要保留以下原始分类：

- 条件写冲突 HTTP 409/412。
- TOS Error Code，例如 `PreconditionFailed`。
- Versions 与 DeleteMarkers 的完整计数。
- 三个客户端各自绑定后的目标摘要和匹配结论。
- 每次允许/拒绝检查的状态和 Error Code。
- 精确回读的应用侧大小与 SHA-256。

## 真实沙箱状态

当前没有明确授权沙箱，R1 真实状态为：

```text
NOT RUN
```

生产仍返回 `OBJECT_STORAGE_REQUIRED`。
