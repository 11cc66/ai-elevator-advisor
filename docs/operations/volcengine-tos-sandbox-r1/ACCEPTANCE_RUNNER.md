# TOS 沙箱验收工具 R1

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
并原样返回拒绝状态；runner 只把它作为权限探针，不获得生产删除能力。

## 必需配置

以下值仅从本机安全环境提供，不写入仓库或日志：

```text
TOS_SANDBOX_AUTHORIZATION_REF
TOS_SANDBOX_ACCOUNT_ID
TOS_SANDBOX_REGION
TOS_SANDBOX_BUCKET
TOS_SANDBOX_PREFIX=tos-sandbox-r1/<run-id>/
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

## 在线预检

`runTosSandboxAcceptance` 在写任何对象前必须确认：

- 授权引用、账号、Region、Bucket 和专用前缀均非空。
- 前缀以 `tos-sandbox-r1/` 开始且不含 `..`。
- Qualification 客户端 `HeadBucket` 返回 200。
- Bucket Versioning 为 `Enabled`。
- Bucket ACL 为私有。

任一失败时 `writeCount=0`。

## 用例

1. 同一新键并发 `If-None-Match: *`。
   - 记录成功数、409/412、Error Code。
   - Qualification Reader 采集 Versions/DeleteMarkers。
   - 仅当成功数 1、对象版本数 1、DeleteMarker 0 时 PASS。

2. 首次写入成功但客户端丢失响应。
   - 原写入和重试均使用同一持久化 operation identity 和对象键。
   - 重试预期 409/412。
   - 唯一版本、精确回读 VersionId、长度和 SHA-256 一致只记为
     `fieldMatch=true`。
   - 只有本地包装器的 `confirmOperationOwnership` 从服务端持久化操作身份
     独立关联原操作、对象键、服务端版本和同次精确回读时，才记录
     `PROVEN_IN_SANDBOX`。409/412、重试响应或字段匹配不得用于归属证明。
   - 缺少显式关联或关联字段不一致时保持 `UNKNOWN` / `NOT_VERIFIED`。

3. 相同 PDF 两版本。
   - 同一对象键顺序写入两次。
   - 两次指定 VersionId GET，分别比较同次响应 `x-tos-version-id`、长度、
     SHA-256。

权限证据分别记录期望、实际、HTTP 状态和 TOS Error Code：

- Web：条件 Put 允许，精确版本 Get 允许，Versions 发现允许，Delete 必须拒绝。
- Worker：指定版本 Get 允许，Put、Delete 和 Versions 发现必须拒绝。
- Web 与 Worker 任一允许项被拒绝、任一拒绝项被允许，或返回其他状态，
  对应项即 FAIL。

## 证据与脱敏

runner 输出不保存原始对象内容、AccessKey、SecretKey、STS Token 或签名 URL。
授权引用、账号、Bucket、Request ID、Version ID 和 operation identity 仅保存
带域分隔的 SHA-256 截断摘要。需要保留以下原始分类：

- 条件写冲突 HTTP 409/412。
- TOS Error Code，例如 `PreconditionFailed`。
- Versions 与 DeleteMarkers 的完整计数。
- 每次允许/拒绝检查的状态和 Error Code。
- 精确回读的应用侧大小与 SHA-256。

## 真实沙箱状态

当前没有明确授权沙箱，R1 真实状态为：

```text
NOT RUN
```

生产仍返回 `OBJECT_STORAGE_REQUIRED`。
