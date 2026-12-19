# TOS 官方 Go SDK 本地跨进程适配 R1

日期：2026-12-12

## 范围与状态

- 基线：`5a39e1375195bb229c6e2adb0865087d69494976`
- 分支：`codex/tos-go-cross-process-adapter-r1-20261212`
- 实现类型：离线资格验证工具与测试适配
- 本地 Go SDK 回环验证：`OFFLINE PASS`
- 真实 TOS 沙箱：`NOT RUN`
- 真实 Provider 资格：`NOT VERIFIED`
- 生产对象存储门禁：继续返回 `OBJECT_STORAGE_REQUIRED`

本实现不接入生产 Web、Worker 或共享存储工厂，不创建常驻 HTTP
服务，不开放监听端口，不访问 TOS，不加载真实云凭据，也不执行真实删除
探针。R2 进一步将 Node 与 Go 两端都固定为
`OFFLINE_REPLICA`；`SANDBOX` 或其他模式会在连接前被拒绝。

## 依赖固定

- Go SDK：`github.com/volcengine/ve-tos-golang-sdk/v2`
- 版本：`v2.9.12`
- 官方 tag commit：
  `2b5edf3e6804d9f4a8491298cadc21fa4890f4b9`
- Module sum：
  `h1:I34ibwkGNBvisC7eRIK/hJcup42wQUvBx/W8R/73k74=`
- Go 工具模块：
  `tools/tos-go-qualification/go.mod`
- Go 锁定文件：
  `tools/tos-go-qualification/go.sum`

## 进程与协议

Node/TypeScript 通过固定 Go 可执行文件的 stdin/stdout 发送 NDJSON。
协议版本为 `1`。

请求包含：

- `protocolVersion`
- `requestId`
- `operation`
- `role`
- `target`
- `endpoint`
- `input`
- `timeoutMs`

响应必须携带同一 `protocolVersion` 和 `requestId`。每个请求独立分配
UUID；响应必须精确匹配一个等待中的请求。未知、重复、畸形、半包后退出
和超时响应均使子进程 Fail Closed，并清理所有等待请求。

固定上限：

| 项目 | 上限 |
|---|---:|
| 单次文件正文 | 20 MiB |
| NDJSON 帧 | 29 MiB（含 Base64 编码开销） |
| Node 总并发 | 4 |
| Node 文件正文并发 | 2 |
| Node 请求等待队列 | 16 |
| Node 正文等待队列 | 4 |
| Go 并发 | 8 |
| Go 活动及等待请求 | 16 |
| Go 累计待处理线帧 | 64 MiB |
| 版本清单分页 | 100 |
| stderr | 64 KiB |
| 默认请求超时 | 30 秒 |
| 非 GET 响应正文 | 1 MiB |

Base64 将 20 MiB 正文扩展至约 26.7 MiB；29 MiB 帧上限保留 JSON、
标识和协议字段空间，同时拒绝超限输入。GET 返回正文在 Node 侧重新计算
长度和 SHA-256，不使用进程声明值替代。

## 子进程安全

- 可执行路径必须是绝对路径、普通非链接文件。
- 启动前核对 SHA-256。
- 使用 `spawn(binaryPath, [], { shell: false })`，不拼接命令。
- 环境变量采用明确允许列表，只传入 Windows 运行目录、临时目录、
  `NODE_ENV=test` 和三组逻辑身份的假 TOS 配置。
- 不继承用户 Session、Cookie、云凭据或无关环境变量。
- 父进程退出、协议错误或超时时终止子进程。
- `close()` 幂等并支持并发调用；通过 `exit`、`close`、`exitCode` 和
  `signalCode` 共同确认进程终结。
- JSON 响应必须是普通对象；`null`、数组和非法字段类型均拒绝。
- 每个操作对 `result` 的必要字段做运行时类型校验，不能以 TypeScript
  类型断言替代。
- stdout 数据块先完成全部帧的结构/操作结果校验，再兑现任何请求
  Promise。同一数据块出现非法结果或重复 requestId 时，整批待处理请求
  一并受控拒绝。
- stderr 只计数，不落日志，避免凭据或请求内容泄露。

协议故障入口只接受 `OFFLINE_REPLICA`，用于测试坏 JSON、重复响应、
异常退出、半包退出和超时；它不能访问网络或改变资格结果。

## 目标与身份绑定

`qualification`、`web`、`worker` 是三个独立逻辑身份。每个身份必须绑定
相同且已核验的账号、地域、Bucket、授权前缀和离线 endpoint。Node 在
调用前重新计算目标摘要；Go 进程再使用该角色专属环境变量核对请求。
任一层不匹配均在外部 Adapter 调用前拒绝。

删除权限探针在离线环境返回明确标记为本地的 `SYNTHETIC_OFFLINE_DENIED`，
不发起 DELETE 请求，不将本地拒绝冒充云端 IAM 拒绝。真实删除探针在
非离线环境直接拒绝。

`readServerOperationAssociation` 的 HeadObject 调用在任何网络操作前校验
对象键、版本 ID、操作身份和精确读取 Request ID。HeadObject 响应中的
版本和 Request ID 头同样经过冲突检查。

## 传输保护

`boundaryTransport` 保留以下约束：

- `Proxy = nil`，不读取环境代理。
- 每次 RoundTrip 只允许固定 endpoint origin。
- 3xx 响应在传输层直接返回 `REDIRECT_BLOCKED`，不跟随重定向。
- 上传声明长度和实际读取均限制为 20 MiB。
- GET 声明长度和实际读取均限制为 20 MiB；异常响应同样受限。
- 超限时关闭请求或响应流，不向调用方交付成功结果。
- TOS SDK 自动重试次数固定为 `0`，CRC 自动计算关闭。
- 非 GET 成功或异常响应正文限制为 1 MiB；GET 正文仍限制为 20 MiB。
- 不信任调用方提供任意 endpoint、代理或任意请求头。
- PutObject 只接受条件写所需的 `If-None-Match: *`。

## `TosSandboxClient` 适配

离线适配器实现现有 PR #61 接口：

- `getTarget`
- `headBucket`
- `getBucketVersioning`
- `getBucketAcl`
- `putObject`
- `putObjectWithResponseLoss`
- `getObjectV2`
- `listObjectVersions`
- `readServerOperationAssociation`
- `probeDestructivePermissionDenied`

读取结果保留同一次 GET 的 `x-tos-version-id`、`x-tos-request-id` 和
原始字节。版本、大小、SHA-256 和对象键继续交给现有
`mapTosGetObjectResponse` 契约核对。

响应丢失不再根据操作名称返回成功。结果区分为：

- `REQUEST_NOT_SENT`
- `SERVER_REJECTED`
- `SUCCESS_RESPONSE`
- `RESPONSE_LOST_CONFIRMED`
- `COMMIT_UNKNOWN`

只有最后一次 PutObject 产生传输错误，并且随后 HeadObject 独立观察到
本逻辑操作身份、本次 PUT 独立 attemptIdentity、对象键、服务端写入
Request ID、VersionId、响应丢弃标记及同一版本响应头时，Node 才会接受
`RESPONSE_LOST_CONFIRMED`。正常 200、409/412、相同内容、客户端回显和
未确认提交均不能冒充响应丢失。同键、同 operationIdentity 的历史丢弃
记录不能确认后续未写入或发生其他传输错误的尝试。

即使离线模拟证据完整，归属状态仍保持 `UNKNOWN / NOT_VERIFIED`。

## 只读预检适配

`createTosGoReadonlySandboxClients` 在现有 Go 进程和三个角色客户端之上
提供只读外观 `TosGoReadonlySandboxClient`，实现
`TosReadonlySandboxClient` 接口，供
`runTosReadonlyPreflight` 直接消费。新增或扩展的只读操作如下：

- `getBucketInfo`：映射 SDK 的 `Bucket.Type`（仅 `fns`/`hns`）和
  `Bucket.Location`；未知值保持 `null`，由预检 Fail Closed。
- `getBucketAcl`：保留旧验收使用的 `isPrivate`，同时返回完整 `grants`
  映射，供预检核对公开组授权和未知授权。
- `getBucketPolicy`：读取原始策略文本；仅由预检按
  `HTTP 404 + NoSuchBucketPolicy + policy=null` 判定无策略。
- `getPublicAccessBlock`：当前 Go SDK 未提供公开访问阻断的官方只读 API，
  因此不向回环 mock 或云发起请求，固定返回
  `UNKNOWN / NO_DISCLOSED_OFFICIAL_READ_API`；不得伪造 `OFFICIAL_READ_API`。

该适配继续只支持 `OFFLINE_REPLICA`。Node 和 Go 两端都在连接前拒绝
`SANDBOX`，所以它只用于离线跨进程回归和接口复用核对，不是在线凭据加载
器。真实沙箱只读预检、最小权限、本机凭据注入和控制台补充取证清单见
`docs/operations/volcengine-tos-sandbox-r1/READONLY_PREFLIGHT_ONLINE_CHECKLIST.md`。
真实 TOS 状态保持 `NOT RUN`，生产继续返回 `OBJECT_STORAGE_REQUIRED`。

## 响应头完整性

传输层在调用实际操作前对响应头按大小写不敏感名称聚合。相同名称的
重复值只允许完全一致；版本号和 Request ID 同时拆分 Node/代理可能合并的
逗号值。出现冲突时返回 `HEADER_CONFLICT`，不会：

- 将 PutObject 判定为 `ACKNOWLEDGED`；
- 为 GET 形成实际读取版本证明；
- 让 HeadObject 关联继续执行；
- 用 `values[0]` 丢弃冲突证据。

合法单一版本值保持原字符串。

## 可复跑命令

本机设置固定 Go 工具链后执行：

```powershell
$env:TOS_GO_EXECUTABLE = "<absolute-path-to-go.exe>"
pnpm --filter @elevator/web qualify:tos:go
```

测试会在临时目录构建 Go 二进制，计算 SHA-256，启动真实 TOS Go SDK
客户端和 Node 子进程，使用 `127.0.0.1` 随机端口回环 mock，结束后删除
临时构建目录。编译产物不会进入仓库。

跨进程与 20 MiB 用例使用独立的
`apps/web/vitest.tos-go.config.ts`，CI 在普通单测前单独执行，避免文件
传输与既有扫描器单测互相争用时序；普通单测的断言和超时配置不变。

Go 模块验证：

```powershell
cd tools/tos-go-qualification
go mod verify
go vet ./...
go test ./...
govulncheck -show verbose ./...
```

## 离线验收矩阵

R2 跨进程集成测试覆盖：

| 场景 | 结果 |
|---|---|
| 现有 PR #61 完整验收流程 | PASS |
| 两路条件写服务端重叠，单一成功版本 | PASS |
| 412 冲突不证明归属 | PASS |
| 响应丢失、操作身份复用、唯一版本与精确回读 | PASS；离线归属 NOT_VERIFIED |
| 同内容不同 VersionId 分别读取 | PASS |
| 错误 VersionId 返回 404 | PASS |
| 分页、额外版本、Delete Marker、不完整清单 | PASS |
| `qualification` / `web` / `worker` 权限模拟 | PASS |
| 20 MiB 正常上传和下载 | PASS |
| 声明超限、无长度实际超限、提前断流 | PASS |
| 重定向阻断，无第二次请求 | PASS |
| 错误 endpoint、目标摘要、二进制哈希 | PASS |
| Node 与 Go 独立拒绝 SANDBOX | PASS |
| 关联 HeadObject 的非法对象键/空版本在调用前拒绝 | PASS |
| 正常成功、409/412、未确认提交不能冒充响应丢失 | PASS |
| 独立 mock 记录响应丢失写入、VersionId 和 Request ID | PASS |
| PUT、GET、HEAD、错误响应头冲突 | PASS |
| 畸形 JSON、重复响应 | PASS |
| `null` 响应、数组响应、`result:null`、非法结果结构 | PASS |
| 同一 stdout 批次非法结果与合法结果同时存在时整批拒绝 | PASS |
| 响应丢失绑定本次 PUT attemptIdentity，历史证据保持 UNKNOWN | PASS |
| 子进程退出、半包、超时及等待请求清理 | PASS |
| 信号终止后重复/并发 `close()` | PASS |
| Node 正文编码延后到正文槽位获取之后 | PASS |
| Node 与 Go 的请求/正文排队上限 | PASS |
| 删除探针零网络 DELETE | PASS |

全部离线测试只能标记为本地适配验证，不代表真实 TOS API、TLS、签名、
IAM、版本控制或并发语义已经通过。

## 剩余真实沙箱准入条件

进入真实沙箱前仍需：

1. 提供明确授权的独立账号、地域、私有桶、已开启版本控制和专用前缀。
2. 将本机安全来源中的三组最小权限身份注入隔离进程。
3. 验证真实 condition Put 的 409/412、成功 VersionId 和完整清单。
4. 验证指定版本 GET 的同次响应版本头、Request ID、长度和 SHA-256。
5. 获得独立可追溯的服务端操作关联证据，关闭响应丢失归属。
6. 由授权人员单独批准删除权限探针和一次性合成对象。

