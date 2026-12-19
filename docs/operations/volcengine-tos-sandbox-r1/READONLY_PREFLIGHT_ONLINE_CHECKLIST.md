# 火山引擎 TOS 真实沙箱只读预检在线清单

状态：

```text
REAL TOS SANDBOX:          NOT RUN
REAL PROVIDER QUALIFICATION: NOT VERIFIED
PRODUCTION ADMISSION:      OBJECT_STORAGE_REQUIRED
```

本清单只用于未来的**获授权在线只读预检**。离线准备阶段不读取真实凭据、
不访问云资源、不执行写入或删除探针。没有书面沙箱授权和明确目标前，不得
运行下面的在线命令。

## 1. 目标与账号

在开始前由授权人员在本机填写并核对，以下值不得写入仓库、截图或公开日志：

| 项目 | 要求 |
|---|---|
| 沙箱账号 | 专用、非生产、已按火山引擎要求完成实名/产品开通的合成测试账号；不复制生产账号或客户数据 |
| 授权引用 | 本轮书面沙箱授权引用，保存在 `TOS_READONLY_AUTHORIZATION_REF` |
| Region | `cn-beijing`、`cn-guangzhou` 或 `cn-shanghai` 中的一个；必须与 Bucket 实际 Location 一致 |
| Bucket | 普通对象存储 FNS 桶（`Bucket.Type=fns`，不得是 HNS）；私有、已开启 Versioning；名称仅留在本机 |
| 前缀 | 严格为 `tos-sandbox-r1/<run-id>/`；`<run-id>` 只含 ASCII 字母、数字、`.`、`_`、`-`，首字符为字母或数字；运行前为空且无 Delete Marker |
| 角色 | 三个彼此不同的逻辑身份：`qualification`、`web`、`worker` |
| 模式 | 真实预检必须为 `SANDBOX`；仓库内 Go 桥固定拒绝 `SANDBOX`，仅用于离线回环验证 |

目标摘要由应用规范化算法计算，不得手工改写：

```text
sha256(JSON.stringify({
  providerKind: "VOLCENGINE_TOS",
  accountId,
  region,
  bucket,
  prefix
})) 的前 16 位小写十六进制
```

本机可以在已设置非敏感目标变量后计算摘要，输出仅写入当前进程变量，不写入
仓库：

```powershell
node -e "const {createHash}=require('node:crypto');const t={providerKind:'VOLCENGINE_TOS',accountId:process.env.TOS_READONLY_ACCOUNT_ID,region:process.env.TOS_READONLY_REGION,bucket:process.env.TOS_READONLY_BUCKET,prefix:process.env.TOS_READONLY_PREFIX};process.stdout.write(createHash('sha256').update(JSON.stringify(t),'utf8').digest('hex').slice(0,16)+'\n')"
```

## 2. 最小权限

只读预检实际调用只发生在 `qualification` 客户端；`web` 和 `worker` 只做
本地目标绑定校验，不发起云端读取。不要为了本轮只读预检授予任何写入、
删除或桶配置修改权限。

| 逻辑身份 | 本轮需要 | 必须拒绝 |
|---|---|---|
| `qualification` | `HeadBucket`、`GetBucketInfo`、`GetBucketVersioning`、`GetBucketAcl`、`GetBucketPolicy`、对专用前缀的完整 `ListObjectVersions` | `PutObject`、`DeleteObject`、`Put/DeleteBucketPolicy`、`PutBucketVersioning`、`PutBucketAcl`、生命周期/CORS/复制等配置写入 |
| `web` | 仅 `getTarget()` 本地绑定；本轮不调用 TOS API | 桶策略、ACL、版本控制修改和任何对象删除；完整沙箱写入能力不得提前用于本轮 |
| `worker` | 仅 `getTarget()` 本地绑定；本轮不调用 TOS API | 同上；不得获得 `ListObjectVersions`、`PutObject` 或删除权限 |

`ListObjectVersions` 的资源范围和前缀条件以实际 IAM 策略校验为准；不要将
账号级或整桶通配权限授予 `qualification`。精确 IAM Action 名称须在火山引擎
控制台策略生成器/实际策略中确认，本清单不臆造未核验的 Action 字符串。

“阻止公开访问”四个开关目前没有公开、可核验的官方只读 API/SDK。不要为它
编造权限或把控制台截图伪装成 API 输出；`getPublicAccessBlock` 继续 fail
closed。

## 3. 本机注入方式

### 3.1 非敏感目标配置

只在当前独立的 Windows PowerShell 会话设置，关闭会话后即清除：

```powershell
$env:TOS_READONLY_AUTHORIZATION_REF = "<explicit-sandbox-approval-ref>"
$env:TOS_READONLY_ACCOUNT_ID = "<sandbox-account-id>"
$env:TOS_READONLY_REGION = "<cn-beijing-or-other-authorized-region>"
$env:TOS_READONLY_BUCKET = "<sandbox-fns-bucket>"
$env:TOS_READONLY_PREFIX = "tos-sandbox-r1/<run-id>/"
$env:TOS_READONLY_AUTHORIZATION_TARGET_DIGEST = "<computed-16-char-digest>"
```

### 3.2 凭据

- 不把 AccessKey、SecretKey 或 STS Token 写入 `.env`、仓库、命令行参数、
  截图、日志或 shell 历史。
- 由经独立审核、保存在仓库之外的**本机包装器**从 Windows Credential
  Manager 或等价的本机密钥存储读取三组身份凭据，仅在当前进程内存中构造
  `qualification`、`web`、`worker` 三个 `SANDBOX` 客户端。
- 包装器为三个客户端实现 `TosReadonlySandboxClient` 只读接口，并核对每个
  `getTarget()` 的 `providerKind=VOLCENGINE_TOS`、`environment=SANDBOX`、
  角色、账号、Region、Bucket 和前缀与目标完全一致。
- 包装器在启动 CLI 前把客户端注入当前 Node 进程：

```javascript
globalThis.__TOS_READONLY_PREFLIGHT_CLIENTS__ = {
  qualification,
  web,
  worker,
};
```

- 包装器必须只暴露本清单第 4 节的读操作，固定官方 TOS HTTPS Endpoint，
  禁止代理、重定向、自动重试和任何写入/删除方法。
- 仓库内 `tools/tos-go-qualification` 与
  `createTosGoReadonlySandboxClients` 固定为 `OFFLINE_REPLICA`，在连接前拒绝
  `SANDBOX`。它是离线参考适配器和验证夹具，不是在线凭据加载器，不得通过
  修改它来绕过此边界。

### 3.3 获取授权后的在线执行

先确认上述配置和目标绑定已人工复核，且本轮明确获准真实只读访问。在
仓库根目录下，用仓库外的本机包装器作为 Node 预加载注入，再运行 CLI：

```powershell
pnpm --filter @elevator/web exec node --import tsx --import "file:///C:/<approved-local-dir>/tos-readonly-clients.mjs" scripts/provider-qualification/tos-readonly-preflight-cli.ts --online
```

不要在本轮离线准备阶段执行此命令。没有注入包装器时，`--online` 必须返回：

```json
{"provider":"VOLCENGINE_TOS","status":"NOT_RUN","mode":"SANDBOX","reason":"READONLY_CLIENTS_NOT_INJECTED","networkCalls":0,"realSandbox":"NOT_RUN","productionAdmission":"OBJECT_STORAGE_REQUIRED"}
```

## 4. 在线只读检查与通过条件

按以下顺序核对，任何一项不满足都不得继续写入型沙箱步骤：

| 顺序 | 操作 | 通过条件 |
|---:|---|---|
| 1 | `HeadBucket` | HTTP 200 |
| 2 | `GetBucketInfo` | HTTP 200；`Type=fns`；`Location` 与本轮 Region 完全一致 |
| 3 | `GetBucketVersioning` | `Enabled` |
| 4 | `GetBucketAcl` | HTTP 200；`grants` 非空；每条 `permission` 属于官方六种枚举；无 `AllUsers`/`AuthenticatedUsers` 公开组授权，无未知 grant |
| 5 | `GetBucketPolicy` | 无策略只接受 `HTTP 404 + NoSuchBucketPolicy + policy=null`；有策略时 Principal 必须是官方格式，且不存在无边界 `Allow`；其他 404、403、畸形或未知条件均失败 |
| 6 | `getPublicAccessBlock` | 只有 `status=AVAILABLE`、`httpStatus=200`、`source=OFFICIAL_READ_API` 且四项均为 `true` 才通过；目前没有公开官方读回 API，预期保持 `UNKNOWN`/失败 |
| 7 | `ListObjectVersions` | HTTP 200；`isComplete=true`；只返回 `tos-sandbox-r1/<run-id>/` 前缀内条目；0 个对象版本、0 个 Delete Marker |

此外必须核对：

- `cloudOperationCount=7`，`mutationCalls=0`；
- 实际网络请求只有 `HEAD`/`GET`，没有 `PUT`、`DELETE`、`POST`、`PATCH`；
- 输出只含摘要和受控原因码，不含 AccessKey、SecretKey、STS Token、
  完整账号、Bucket、前缀或原始 Bucket Policy；
- `sandboxState.realSandbox=NOT_RUN` 与
  `productionAdmission=OBJECT_STORAGE_REQUIRED` 在未获授权前保持原样。

由于第 6 项没有已公开官方读回 API，真实预检即使其余六项通过，也必须保持
`FAIL`/`PUBLIC_ACCESS_STATE_UNKNOWN`，不能改标 `PASS`。

## 5. 必须由控制台或人工补充取证的结果

以下证据只能作为人工复核附件保留在本机受控位置，不能替代代码中的
`OFFICIAL_READ_API` 字段：

1. 沙箱账号实名主体、产品开通状态、IAM 子用户/角色配置和授权有效期。
2. Bucket 控制台显示的 Region、Bucket 类型（FNS）、Versioning 状态、
   ACL、Bucket Policy 及专用前缀为空。
3. “阻止公开访问”四个生效项（`blockPublicAcls`、`ignorePublicAcls`、
   `blockPublicPolicy`、`restrictPublicBuckets`）的控制台只读截图或导出；
   这是人工补充证据，不能让 `getPublicAccessBlock` 变成
   `OFFICIAL_READ_API`。
4. `qualification` 实际 IAM 策略及其拒绝项（脱敏，不含账号 ID/凭据）；
   `web`、`worker` 本轮未调用云的确认。
5. 供应商支持工单中关于“阻止公开访问暂无公开只读 API/SDK”的答复引用。
6. 如控制台提供操作审计/访问日志，由授权人员按本轮时间窗口导出脱敏摘要，
   并与 CLI 的摘要/状态码核对；日志不得包含请求头、签名 URL 或凭据。

## 6. 离线预检命令

在无真实凭据的环境中，先运行以下离线门禁：

```powershell
cd tools/tos-go-qualification
go mod verify
go vet ./...
go test ./...

cd ../..
pnpm --filter @elevator/web qualify:tos:go
pnpm --filter @elevator/web qualify:tos:sandbox
pnpm --filter @elevator/web exec vitest run tests/tos-readonly-preflight.test.ts
pnpm --filter @elevator/web qualify:tos:readonly-preflight
```

默认只读预检命令必须返回 `NOT_RUN`、`networkCalls=0`、
`realSandbox=NOT_RUN`、`productionAdmission=OBJECT_STORAGE_REQUIRED`。Go
跨进程套件中的 `createTosGoReadonlySandboxClients` 仅访问 `127.0.0.1` 回环
替身，并验证真实 Go SDK 适配器在 `getPublicAccessBlock` 缺失时 fail closed。

## 7. 清理与交付

```powershell
Remove-Item Env:TOS_READONLY_* -ErrorAction SilentlyContinue
```

交付时仅保留脱敏摘要、CLI JSON、状态码、耗时和人工证据清单。不得把原始
账号、Bucket、前缀、AccessKey、SecretKey、STS Token、请求头、签名 URL、
客户数据或完整配置写入仓库。实际未获准执行时，最终状态必须写明
`REAL TOS NOT RUN`。
