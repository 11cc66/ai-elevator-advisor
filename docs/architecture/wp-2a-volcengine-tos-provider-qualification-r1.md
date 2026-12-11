# 火山引擎 TOS Provider 资格验证 R1

日期：2026-12-12

## 0. 结论

```text
OFFLINE CONTRACT: PASS
PERSONAL ACCOUNT / TOS ENTITLEMENT: PROVIDER CONFIRMATION REQUIRED
VERSIONED CONDITIONAL CREATE: NOT VERIFIED
CONCURRENT WINNER / LOSER SEMANTICS: NOT VERIFIED
DELETE-MARKER CONDITIONAL BEHAVIOR: NOT VERIFIED
MINIMUM IAM ENFORCEMENT: NOT VERIFIED
REAL TOS SANDBOX: NOT RUN
PRODUCTION ADMISSION: PROHIBITED
```

未发现仓库内存在火山引擎正式工单答复原文。既有文件仅为工单问题草案，
不构成 Provider 回复。本轮没有使用任何凭据、访问控制台或创建云资源。

## 1. 证据层级

| 层级 | 本轮结果 |
|---|---|
| 官方文档 | 已核对账号实名、TOS Put/Get/Head/ListObjectVersions、版本控制、Delete Marker 和 IAM 文档 |
| 工单答复 | 未发现正式答复；`NOT VERIFIED` |
| Node SDK | `@volcengine/tos-sdk@2.9.1` 类型和实现已检查 |
| 离线验证 | PASS，7 项 |
| 真实沙箱 | `NOT RUN` |

## 2. 官方文档事实

| 能力 | 官方结论 | 状态 |
|---|---|---|
| 中国大陆个人实名 | 抖音/微信/设备扫脸或银行卡认证 | `VERIFIED` |
| 个人账号直接开通 TOS | 未在 TOS 文档中找到企业专属限制，也未找到个人 TOS 准入的逐项确认 | `PROVIDER CONFIRMATION REQUIRED` |
| PutObject `if-none-match: *` | 同名对象存在时失败，普通文档说明 412 | `VERIFIED` |
| CompleteMultipartUpload 条件 | 文档列出条件头 | `VERIFIED` |
| Versioning | 可开启/暂停，开启后不可关闭 | `VERIFIED` |
| 唯一 VersionId | 开启 Versioning 后写入返回 `x-tos-version-id` | `VERIFIED` |
| Get/Head 指定版本 | 接受 `versionId`；响应可含 `x-tos-version-id` | `VERIFIED` |
| Delete Marker | 文档定义 DeleteMarker，ListObjectVersions 可返回 | `VERIFIED` |
| Versioning + 条件创建组合 | 无原子 winner 或 delete-marker 组合语义 | `NOT VERIFIED` |
| SHA-256 | 未找到原生整对象 SHA-256 响应校验；有 MD5/CRC64 | `NOT VERIFIED` |
| IAM 最小权限 | Get/Put/Delete 和 Bucket/Prefix 策略有文档 | `VERIFIED` at API level |
| 个人账号 IAM/STS 实际限制 | 无沙箱证据 | `NOT VERIFIED` |

官方来源：

- https://docs.volcengine.com/docs/zh/account-related/basic-introduction.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/put-object.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/get-object.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/head-object.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/list-object-versions.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/enabling-and-suspending-versioning.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/using-versioning.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/delete-object.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/overview-of-rights-management.md
- https://docs.volcengine.com/docs/zh/torch-object-storage/iam-policy-examples.md

## 3. Node SDK 2.9.1

已检查 npm 包 `@volcengine/tos-sdk@2.9.1`：

- `TosResponse.headers` 暴露原始响应头，可从同一次 GetObject 读取
  `x-tos-version-id` 并原样映射到 `servedVersion.providerVersionId`。
- `GetObjectV2Output` 本身不声明 `x-tos-version-id`，必须从同一响应的
  `TosResponse.headers` 获取，不能补一次 HeadObject 冒充同一次读取证据。
- `HeadObjectOutput` 声明 `x-tos-version-id`，但只作为辅助发现，不可替代
  GetObject 返回字节所属版本。
- `GetObjectV2Input` 支持 `versionId` 和 `ifNoneMatch`。
- `PutObjectInput` 只有一等的 `ifMatch`，没有一等的 `ifNoneMatch`；只能在通用
  `headers` 中传原始 `If-None-Match`。
- `CompleteMultipartUploadInput` 只有 `forbidOverwrite` 类型字段，没有一等的
  `ifNoneMatch`；原始条件头通过通用 headers 传，SDK 类型不提供完整证明。
- `ListObjectVersions` 返回 Versions 和 DeleteMarkers，均含 VersionId。
- SDK 错误类型可读取 statusCode、Code、RequestId，但并发 409/412/TOS Error
  Code 的官方 winner/loser 语义仍未证明。

## 4. 离线契约

独立脚本：

```text
apps/web/scripts/provider-qualification/tos-qualification.ts
apps/web/scripts/provider-qualification/tos-response-contract.ts
```

生产 Web/Worker 工厂不会导入该脚本。默认无网络；`--online` 在没有授权沙箱时
也只返回 `NOT_VERIFIED`。

离线测试：

- 原始 `x-tos-version-id` → `servedVersion`
- 缺失版本头 → `OBJECT_STORAGE_PROTOCOL_ERROR`
- 同字节不同版本 → `OBJECT_STORAGE_SERVED_VERSION_MISMATCH`
- Provider scope / object key 不一致 → served-version mismatch
- VERSION-A 的真实字节损坏 → checksum mismatch
- 409/412 → 条件冲突，`ownershipProven=false`
- 成功响应缺版本头 → protocol error
- 其他失败 → UNKNOWN，不认领版本
- 应用独立计算长度和 SHA-256

## 5. 真实沙箱矩阵

| ID | 场景 | 当前状态 |
|---|---|---|
| TOS-S01 | Versioning 私有桶，同一新键两路 `If-None-Match: *` 并发写入 | `NOT VERIFIED` |
| TOS-S02 | 核对成功数、失败 409/412、全部 Versions 和 DeleteMarkers | `NOT VERIFIED` |
| TOS-S03 | 现有键重复条件写入 | `NOT VERIFIED` |
| TOS-S04 | 当前版本为 Delete Marker 时条件写入 | `NOT VERIFIED` |
| TOS-S05 | Publisher 删除版本/生成 Delete Marker/改桶策略必须 Denied | `NOT VERIFIED` |
| TOS-S06 | 首次成功但响应丢失；同操作重试不产生第二版本 | `NOT VERIFIED` |
| TOS-S07 | 412 不用于认领；持久化操作身份 + 精确回读唯一认领 | `NOT VERIFIED` |
| TOS-S08 | 冲突或归属不明保持 UNKNOWN | `NOT VERIFIED` |
| TOS-S09 | 同内容不同 VersionId 夹具，分别指定 Id 读取 | `NOT VERIFIED` |
| TOS-S10 | 缺失、错版本、跨 scope 指定读取均拒绝 | `NOT VERIFIED` |
| TOS-S11 | Web 仅有条件写/发现/精确回读；Worker 仅有指定版本读 | `NOT VERIFIED` |
| TOS-S12 | 真实 Provider-native SHA-256 能力（若存在） | `NOT VERIFIED` |

`TOS-S02` 的 Versions/DeleteMarkers 清单必须由独立 Qualification Reader
身份或 Web 的受控发现权限采集，不能由 Publisher 的成功响应推断。
`TOS-S08` 记录 `writeAcknowledged`，但离线工具不提供真实操作归属证明。
`ownershipProven` 在离线证据中固定为 `false`，真实归属统一保持
`NOT VERIFIED`。只有未来授权沙箱中的原请求、对象键、操作身份和精确回读
证据全部闭环后，才可由沙箱验收单独记录；409/412 不得用于归属证明。

MVP 主验证只使用 20 MiB 内单次 PutObject。Multipart 条件完成与
Provider-native SHA-256 是独立缺口，不能阻塞单次 PutObject 测试，也不能被
其成功结果掩盖。应用侧 SHA-256 对精确回读字节始终必测。

## 6. 最小沙箱清单

- 一个经明确授权的中国大陆个人实名账号，Region 候选
  `cn-beijing`。
- 一个私有、开启 Versioning 的 Bucket，仅使用合成 PDF。
- 独立 Web Publisher IAM 用户：条件写、发现、精确回读；无 Delete、版本删除、
  生命周期、桶策略和版本控制配置。
- 独立 Worker Reader IAM 用户：仅指定版本 Get/Head；不包含发现、写和删除。
- 版本清单由隔离 Qualification Reader 或 Web 的受控发现权限采集，不授予
  Worker。
- 独立临时 Qualification Admin，最短有效期，测试后撤销。
- 明确费用上限、低余额保护、证据留存和资源清理窗口。
- 保存请求 ID、VersionId、HTTP 状态、TOS Error Code、操作身份和响应头；
  不保存 AccessKey、SecretKey、Session Token、签名 URL、真实资料。

## 7. 剩余阻塞

1. 个人实名账号对 TOS 的逐项产品准入。
2. Versioning 开启时 `If-None-Match: *` 的服务端原子行为。
3. 并发 loser 的准确 409/412 与 Error Code。
4. Delete Marker 下的条件写入语义。
5. Multipart 条件完成与普通 Put 是否等价。
6. 响应丢失后，如何在不依赖 412 的情况下唯一认领第一次成功版本。
7. Web/Worker 最小 IAM 与临时凭据的实际拒绝行为。
8. 是否存在可用的原生 SHA-256 整对象校验。

在这些问题由授权沙箱闭环前，生产题述能力保持
`OBJECT_STORAGE_REQUIRED`，不得声明 TOS 已接入或已生产就绪。
