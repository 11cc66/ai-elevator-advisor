# 双 PDF 差异报告人工核对 R1

## 范围

人工核对记录只服务于双 PDF 差异报告，用于记录某个差异字段的人工判断
和备注。它不修改原始识别字段、客户字段确认历史、工程字段状态、需求、
选型或销售交接。

工程字段仍显示“工程字段，待专业核实”。人工核对状态不构成专业确认，
也不是正式审核结论。

## 数据绑定

每条记录绑定：

- 当前项目；
- 基准识别版本 `baselineExtractionId`；
- 对照识别版本 `comparisonExtractionId`；
- 字段键 `fieldKey`；
- 操作者；
- 追加式修订序号；
- `REVIEWED` 或 `FOLLOW_UP_REQUIRED`；
- 可选备注和创建时间。

记录按精确提取版本组合读取。更换任一侧识别版本后，页面读取的是新组合，
不会继承旧组合的人工核对记录。基准与对照顺序是组合身份的一部分。

## API 与权限

```text
POST /api/projects/{projectId}/files/diff/reviews
```

页面读取继续要求项目级 `file.read`。提交人工核对同时要求项目级
`file.read` 和 `file.confirm`，并校验同源请求。现有 CUSTOMER 项目角色
具备这两个权限；账号撤权后请求返回 403。

请求体：

```json
{
  "baselineExtractionId": "...",
  "comparisonExtractionId": "...",
  "fieldKey": "budgetMax",
  "reviewStatus": "REVIEWED",
  "note": "可选备注",
  "expectedRevision": 0
}
```

服务端在事务内重新校验两侧 `Project -> File -> FileVersion -> FileExtraction`
归属链、PDF 类型、完成状态和字段存在性。使用事务级 advisory lock 和
`expectedRevision` 防止并发覆盖，并将业务记录与 `AuditLog` 在同一事务提交。

## 数据库

Forward migration：

```text
prisma/migrations/20261207193000_document_diff_manual_review/migration.sql
```

表 `document_diff_manual_review` 为追加式台账：

- 项目、两侧识别版本、字段键和修订序号唯一；
- 数据库触发器重新校验两侧项目归属和字段存在性；
- UPDATE、DELETE、TRUNCATE 返回 `42501`；
- 跨项目组合插入返回 `23514`。

正式最小权限 ACL 候选：

```text
docs/operations/sales-handoff-persistent-binding-r1/09f-document-diff-manual-review-acl.sql
```

安装顺序：

1. 应用 Prisma forward migration。
2. 执行 `09f` ACL 候选。
3. 验证 Web 仅有 `SELECT/INSERT`，Worker 和 Maintenance 无表权限。
4. 最后切换或重启应用。

CSV 导出直接调用原始差异服务，不读取人工核对台账。因此台账表尚未安装或
Web 尚无台账 `SELECT` 时，原有完整 CSV 导出仍必须工作。页面的人工核对记录
由独立加载步骤读取，只有完成 migration 和 ACL 后再切换页面应用。

当前只允许在隔离数据库执行。共享数据库、正式 ACL、部署和切换需另行授权。

## 页面

差异页每个字段显示：

- 当前人工核对状态；
- 操作者、时间和修订号；
- 备注；
- 只读“查看核对历史”入口；
- 有 `file.confirm` 权限时的保存表单。

打印视图隐藏编辑表单，保留已经保存的人工核对状态和备注。CSV 导出内容保持
原有 14 行完整差异清单，不将人工核对台账并入客户数据。

## 人工核对状态筛选

差异页在原有字段差异状态和搜索之外，提供四个人工核对状态：

- 全部；
- 未核对；
- 需继续核对；
- 已核对。

每个字段只按当前项目、当前有序基准/对照识别版本组合和字段键取最新修订。
没有台账记录的字段归入“未核对”。各状态数量以该版本对的完整字段集合计算，
不受当前差异状态、搜索或人工筛选本身影响。

人工状态与现有差异状态、字段名/字段键搜索按交集叠加。筛选参数使用
`review=ALL|UNREVIEWED|FOLLOW_UP_REQUIRED|REVIEWED`，并与 `view`、`q`
一起刷新恢复，也会通过来源页和历史页的返回链接恢复。

保存人工核对后，服务端重新读取最新修订，列表和四个状态数量随页面刷新同步
更新。仅具 `file.read` 的用户可以筛选和查看；保存仍要求
`file.read + file.confirm`。

## 核对历史

字段的历史页：

```text
/projects/{projectId}/files/diff/history
  ?baseline={baselineExtractionId}
  &comparison={comparisonExtractionId}
  &field={fieldKey}
```

- 只要求项目级 `file.read`，不要求 `file.confirm`，页面完全只读。
- 服务端重新通过原始差异服务校验项目、两侧识别版本和字段归属。
- 查询同时限定项目、两侧识别版本和字段键。
- 按 `revision` 倒序分页，每页默认 10 条，支持 1–50 条。
- 每条记录展示状态、备注、操作人和时间。
- 切换任一识别版本后只显示新组合的历史；无记录时显示明确空状态。
- 跨项目版本组合返回 404；撤权后页面拒绝访问。
