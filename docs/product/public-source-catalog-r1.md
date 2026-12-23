# 公开产品资料候选目录 R1

## 范围与边界

本轮打通最小闭环：公开产品资料登记 → 人工审核 → 候选目录 → 项目选型依据。

- 仅使用公开网页、政府采购公告和公开附件作为来源；没有联系厂家获取正式报价或技术授权。
- 公开展示不代表厂家授权、工程适配或正式报价。公开中标价只保留原项目、地区和费用口径。
- 未公开参数和价格必须留空并显示“待核实”，不得用推测值补齐。
- 不接入 TOS、真实客户数据或付费外部服务，不改变既有迁移、ACL 和演示目录。

## 公开来源清单

| 来源 | 型号 / 场景 | 已记录可核实信息 | 保持“待核实” |
|---|---|---|---|
| [中国政府采购网中标公告（2024-05-10）](http://www.ccgp.gov.cn/cggg/dfgg/zbgg/202405/t20240510_22061044.htm)、[报价文件（2024-05-09）](https://zcy-gov-open-doc.oss-cn-north-2-gov-1.aliyuncs.com/1024FPA/undefined/330899/1000501148/20245/9b7597fc-1794-48fe-a186-0116c736e229.pdf)、[招标文件](https://zcy-gov-open-doc.oss-cn-north-2-gov-1.aliyuncs.com/1023FP/330899/1000501148/20244/7e75134a-5ef3-4202-895c-c303e2162b81.doc)、[西奥产品页](https://www.xiolift.com/products/productsinfo1/1/1.html) | 西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5，旧楼加装 | 报价文件第 3 页《（1）开标一览表》：一、设备费第 1 项 510,000 元/台，二、安装费第 1 项 60,000 元/台，三、其他费用第 1 项已包含，投标报价 7,980,000 元；招标文件第三章二、采购项目内容第 1 项为交钥匙工程，费用范围含设计、图审、钢结构、基坑、土建、制造、运输、安装、调试、验收等 | 最大行程、井道净宽/净深、底坑、顶层；该 570,000 元/台为浙江省衢州市历史项目整项公开价，不参与其他当前项目的预算判断 |
| [通力中国官网 KONE MonoSpace DX](https://www.kone.cn/en/new-buildings/elevators/monospace.aspx) | KONE MonoSpace DX，新建及既有建筑（含旧楼加装） | 官网规格说明写明 “Machine room-less elevator for new and existing buildings”；官网公布的 3.0 m/s、48F/120 m、2500 kg、同组最多 6 台均为系列/型号上限 | 单一配置的载重、速度、层/站、行程、井道尺寸、底坑、顶层、轮椅配置、价格；不得用系列上限替代单一配置规格 |
| [日立电梯（中国）官网旧楼加装页](https://www.hitachi-helc.com/businesses/renewal/oldbuilding/) | 日立加装专用型 LGE-E，旧楼加装 | 旧楼加装专用型及无机房/小机房/观光、直平台/侧平台/天井平台入户形式 | 载重、速度、层/站、最大行程、井道尺寸、底坑、顶层、轮椅配置、价格；作为关键参数缺失反例 |
| [康力官网 KLW](https://www.canny-elevator.com/product/show-487.html) | 康力 KLW 无机房乘客电梯，新楼安装 | 无机房定位、住宅及商务楼定位 | 数值规格、尺寸、轮椅配置、价格；官网未明确旧楼加装适用性，未归入旧楼加装场景 |
| [康力官网 KLKS](https://www.canny-elevator.com/product/show-486.html) | 康力 KLKS 小机房乘客电梯，新楼安装 | 小机房（MR）定位、住宅/写字楼定位 | 数值规格、尺寸、轮椅配置、价格；官网未明确旧楼加装适用性，未归入旧楼加装场景 |

## 本机试用步骤

1. 用管理员账号登录，打开“产品目录”，进入“登记公开资料候选”。
2. 填写厂商、品牌、型号、公开来源链接、来源日期、页码/表项、适用场景和可核实参数；未公开项留空。价格需选择“历史项目公开价”或“当前可比报价”，并保留费用口径、地区与项目范围。
3. 保存后候选固定为待审核；在详情页核对来源、参数、价格口径和缺失项，填写审核说明并选择“通过审核”或退回。
4. 未通过审核的候选不会出现在客户产品目录。修改已审核候选的来源、场景、规格或价格并保存后，审核自动失效并退回待审核；必须再次通过专用人工审核才能恢复可见性。
5. 用客户账号创建或打开广州旧楼加装项目，确认实际楼层、停靠站、层高、预算和轮椅通行需求。
6. 生成初步选型后打开项目页，查看“选型依据”“关键规格未知”和“总预算暂不可判断”分组。历史项目价格保留金额、地区、日期和费用口径展示，但预算判断为 `UNKNOWN`，不进入首推/备选或预算内/超预算结论。

## 审核与价格结构

- 通用创建只允许 `DEMO_MOCK` 或 `UNVERIFIED`；直接提交 `VERIFIED`/`EXPIRED` 返回 409。
- 通用更新不能把公开候选写成 `VERIFIED`，也不能把 `DEMO_MOCK` 改成审核状态；公开候选编辑保存为 `UNVERIFIED`，并在同事务写入更新审计。只有专用审核接口可以在同一事务更新状态并写入 `catalog.product.reviewed` 审计。
- 审核页展示由最新规格版本和价格版本组成的候选版本（如 `spec-2:price-2`），审核请求必须携带该版本。服务端在审核事务先锁定产品行，再核对当前版本；缺少版本或版本变化返回 409、提示刷新后重新核对，不改变状态，也不写入审核成功审计。审核成功时在 `catalog.product.reviewed` 审计中记录 `reviewedCandidateVersion`、`reviewedSpecificationVersion` 和 `reviewedPriceVersion`。
- 历史项目价继续使用既有 `priceScope` 字段，以 `HISTORICAL_PROJECT_*` 与 `EQUIPMENT_ONLY`、`INSTALLATION_ONLY`、`WHOLE_ITEM`、`UNKNOWN` 区分；不依赖文案关键词，也不需要迁移。
- 选型引擎对历史项目价返回 `budgetAssessment=UNKNOWN`、`totalPriceStatus=UNKNOWN`、`worthComparing=false`；当前可比整项价与 `DEMO_MOCK` 价格仍按原规则参与预算对照。

`product_model` 的唯一约束已由后续迁移扩展为“品牌 + 型号 + 配置标识”，同型号多配置的规则、迁移兼容和审核绑定见 `docs/product/catalog-model-configuration-r1.md`。候选登记和审核继续复用现有 `CATALOG_MANAGE` 权限，没有新增独立审核人角色。
