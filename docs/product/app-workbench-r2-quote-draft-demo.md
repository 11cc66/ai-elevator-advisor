# 销售报价草稿 DEMO_MOCK 实施说明

## 范围

本功能把已分配销售从当前有效 SalesHandoff 带入销售内部报价草稿页。
报价草稿绑定：

- `projectId`
- `handoffId`
- 当前已确认 `BuildingRequirement`
- 当前唯一 `COMPLETED` `SelectionRun`

客户页面、客户 API 和客户交接进度均不读取报价草稿。

## 业务规则

- 只有项目范围 `sales.manage` 且 `SalesHandoff.assignedToId` 等于当前销售
  的账号可以读取、保存或提交草稿。
- 需求换版、选型变化、交接历史化、交接关闭或负责人不匹配时，旧草稿不能
  继续保存或提交。
- 每次实质保存产生新版本；旧 `DRAFT` 标记为 `SUPERSEDED` 并保留。
- `INTERNAL_REVIEW_PENDING` 版本不可覆盖。
- 同一请求重放返回原版本和原回执；重复提交不会新建草稿或版本。
- 保存和提交命令在返回历史回执前重新读取当前 SalesHandoff，并重新验证
  项目范围 `sales.manage` 与 `assignedToId`。权限或负责人已撤销时返回
  `FORBIDDEN`，不返回旧 draftId、versionId、version 或 status。
- 金额以人民币分保存。服务端从四类明细重新计算小计、税费和总额：

```text
EQUIPMENT
INSTALLATION
CIVIL_SHAFT
TAX
```

数据库先以 `bigint` 对四类明细求和，完成以下上限检查后才转换为整数列：

```text
subtotalAmountMinor <= 2,000,000,000
taxAmountMinor      <= 1,000,000,000
totalAmountMinor    <= 2,000,000,000
```

超限返回 `INVALID_ARGUMENT`，在消费 Claim 或写入版本/明细前终止。

报价范围、分类明细、金额、版本、操作者和审计在同一事务中保存。

## 数据与命令

Prisma 模型：

- `QuotationDraft`
- `QuotationDraftVersion`
- `QuotationDraftLine`

受控数据库命令：

- `sales_command.app_sales_get_quote_draft_v1`
- `sales_command.app_sales_save_quote_draft_v1`
- `sales_command.app_sales_submit_quote_draft_v1`

Web 运行角色只有上述三个函数的 `EXECUTE`，没有报价表直接
`SELECT`、`INSERT`、`UPDATE` 或 `DELETE`。Worker 和 Maintenance 没有报价
函数或表权限。

## 页面

- 销售工作台仅对当前交接负责人显示“打开报价草稿”。
- 草稿页标记 `DEMO_MOCK · 客户不可见`。
- 页面展示绑定的需求版本、SelectionRun ID、四类费用、服务端核算总额和
  版本历史。
- 提交内部审核后字段锁定，提交按钮显示已提交。

## 验证边界

本批完成隔离 PostgreSQL 18.7、签名 Web/Worker、真实 HTTP 和浏览器验证。
真实价格来源、商务审批人、正式报价发布、价格有效期和客户报价发布仍未
实现；当前结果只能标记为 DEMO_MOCK 内部草稿。
