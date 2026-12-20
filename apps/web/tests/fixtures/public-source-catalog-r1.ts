import type { ProductCreateInput } from "@elevator/contracts";

export interface PublicSourceCatalogFixture {
  key: string;
  label: string;
  sourceUrl: string;
  sourceDate: string;
  reviewNote: string;
  create: ProductCreateInput;
}

const qzAnnouncementUrl =
  "http://www.ccgp.gov.cn/cggg/dfgg/zbgg/202405/t20240510_22061044.htm";
const qzQuotationUrl =
  "https://zcy-gov-open-doc.oss-cn-north-2-gov-1.aliyuncs.com/1024FPA/undefined/330899/1000501148/20245/9b7597fc-1794-48fe-a186-0116c736e229.pdf";
const qzTenderUrl =
  "https://zcy-gov-open-doc.oss-cn-north-2-gov-1.aliyuncs.com/1023FP/330899/1000501148/20244/7e75134a-5ef3-4202-895c-c303e2162b81.doc";
const xioProductUrl =
  "https://www.xiolift.com/products/productsinfo1/1/1.html";

export const PUBLIC_SOURCE_CATALOG_R1: PublicSourceCatalogFixture[] = [
  {
    key: "xio-xmodel3-mrl-630kg-65",
    label: "西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5（公开中标项目）",
    sourceUrl: qzAnnouncementUrl,
    sourceDate: "2024-05-10",
    reviewNote:
      "已核对政府采购中标公告、2024-05-09报价文件和招标文件：型号、630kg、1.0m/s、6/5/5、无机房无障碍及设备/安装分项价格均有公开来源；最大行程、井道和底坑/顶层参数未公开，保持待核实；公开中标价仅作该项目、地区与费用口径参考，不当作通用报价。",
    create: {
      manufacturerName: "杭州西奥电梯有限公司",
      brandName: "西奥",
      modelCode: "Xmodel 3(MRL)-630KG-1.0m/s-6/5/5",
      name: "西奥 Xmodel 3（MRL）无机房无障碍加装电梯",
      description:
        "公开中标资料：西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5 无机房无障碍加装电梯。采购文件列明6/5/5（层/站/门口径）、630kg、1.0m/s、无机房无障碍；报价文件列明设备费510,000元/台、安装费60,000元/台；中标公告列明14台总价7,980,000元。最大行程、井道净宽/净深、底坑深度、顶层高度未在该产品公开资料中逐项给出（招标文件仅要求顶层约4550mm、基坑深度现场确定），标为待核实。公开中标价仅属该项目、地区与费用口径，不直接作为通用报价。",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        `公开资料（公开中标项目，非通用报价）：中标公告2024-05-10 ${qzAnnouncementUrl}；` +
        `报价文件2024-05-09 ${qzQuotationUrl}；招标文件 ${qzTenderUrl}；` +
        `西奥产品页 ${xioProductUrl}`,
      specification: {
        capacityKg: 630,
        speedMps: 1,
        maxFloors: 6,
        maxStops: 5,
        machineRoomType: "MRL",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference:
          "2024年度衢州市本级保障性住房加装电梯采购项目报价文件（2024-05-09）明确列示“无机房无障碍电梯 西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5”；招标文件要求无机房无障碍加装电梯。仅证明电梯设备配置，不等于楼栋入口到电梯、电梯到家门全程无台阶。",
      },
      price: {
        minimumAmount: 570_000,
        maximumAmount: 570_000,
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "浙江省衢州市",
        validityStatus: "VALID",
        sourceReference:
          "公开中标价（非通用报价）：2024年度衢州市本级保障性住房加装电梯采购项目；地区：浙江省衢州市；2024-05-09报价文件：设备费510,000元/台+安装费60,000元/台=570,000元/台，14台合计7,980,000元，其他费用已包含；项目为交钥匙工程，含设计、钢结构井道、土建、安装、验收等；仅该项目公开价，不直接作为通用报价，也不代表广州当前报价。",
      },
    },
  },
  {
    key: "kone-monospace-dx",
    label: "通力 KONE MonoSpace DX",
    sourceUrl:
      "https://www.kone.cn/en/new-buildings/elevators/monospace.aspx",
    sourceDate: "页面未标注发布日期（本机核对 2026-12-20）",
    reviewNote:
      "已核对KONE中国官网产品页：无机房、适用于新建及既有建筑、最高速度3.0m/s、最大行程48层/120m、最大载重2500kg有公开来源；最大停靠站、尺寸、轮椅配置及价格未公开，保持待核实。",
    create: {
      manufacturerName: "通力电梯有限公司",
      brandName: "KONE 通力",
      modelCode: "KONE MonoSpace DX",
      name: "通力 KONE MonoSpace DX 无机房乘客电梯",
      description:
        "官方产品页公开：无机房（MRL）乘客电梯，适用于新建及既有建筑；速度最高3.0m/s，最大行程48层/120m，最大载重2500kg，更高速度或行程需咨询。最大停靠站数、井道净宽/净深、底坑、顶层高度、轮椅配置和价格未公开，标为待核实；旧楼加装具体配置需项目复核。",
      applicableScenarios: [
        "OLD_BUILDING_ADDITION",
        "NEW_BUILDING_INSTALLATION",
      ],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        "公开资料：KONE中国官网《KONE MONOSPACE DX》产品页（页面未标注发布日期；本机核对2026-12-20）https://www.kone.cn/en/new-buildings/elevators/monospace.aspx",
      specification: {
        capacityKg: 2500,
        speedMps: 3,
        maxFloors: 48,
        maxTravelM: 120,
        machineRoomType: "MRL",
      },
    },
  },
  {
    key: "hitachi-lge-e",
    label: "日立加装专用型 LGE-E 电梯",
    sourceUrl:
      "https://www.hitachi-helc.com/businesses/renewal/oldbuilding/",
    sourceDate: "页面未标注发布日期（版权2009-2026；本机核对 2026-12-20）",
    reviewNote:
      "已核对日立电梯（中国）官网旧楼加装页和LGE-E加装专用型说明；页面未公开额定载重、速度、层/站、最大行程、井道尺寸、底坑、顶层、轮椅配置和价格，审核通过仅确认来源与记录可信，不视为工程适配或明确匹配。",
    create: {
      manufacturerName: "日立电梯（中国）有限公司",
      brandName: "日立电梯",
      modelCode: "LGE-E",
      name: "日立加装专用型 LGE-E 电梯",
      description:
        "官方旧楼加装页面公开：日立加装专用型LGE-E，适用于旧楼加装；方案形式包含无机房、小机房、观光型，支持直平台式、侧平台式、天井平台式等入户方案。页面未公开额定载重、速度、最大层/站、最大行程、井道尺寸、底坑、顶层、轮椅配置和价格，标为待核实。",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        "公开资料：日立电梯（中国）官网《旧楼加装》（页面未标注发布日期；版权2009-2026；本机核对2026-12-20）https://www.hitachi-helc.com/businesses/renewal/oldbuilding/",
      specification: {
        machineRoomType: "UNKNOWN",
      },
    },
  },
  {
    key: "canny-klw",
    label: "康力 KLW 无机房乘客电梯",
    sourceUrl:
      "https://www.canny-elevator.com/product/show-487.html",
    sourceDate: "页面未标注发布日期（本机核对 2026-12-20）",
    reviewNote:
      "已核对康力官网KLW产品页：无机房定位和住宅/商务楼定位有公开来源；额定载重、速度、层/站、最大行程、尺寸、轮椅配置和价格未公开，保持待核实。官网未明确旧楼加装适用性，按可核实范围仅记录为新楼安装场景。",
    create: {
      manufacturerName: "康力电梯股份有限公司",
      brandName: "康力电梯",
      modelCode: "KLW",
      name: "康力 KLW 无机房乘客电梯",
      description:
        "官方产品页公开：KLW无机房乘客电梯，面向中高档住宅及商务楼，采用永磁同步无齿轮曳引机、无机房设计；页面未公开额定载重、速度、最大层/站、最大行程、井道尺寸、底坑、顶层、轮椅配置及价格，标为待核实。官网未明确旧楼加装适用性。",
      applicableScenarios: ["NEW_BUILDING_INSTALLATION"],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        "公开资料：康力电梯官网《KLW 无机房乘客电梯》产品页（页面未标注发布日期；本机核对2026-12-20）https://www.canny-elevator.com/product/show-487.html",
      specification: {
        machineRoomType: "MRL",
      },
    },
  },
  {
    key: "canny-klks",
    label: "康力 KLKS 新凌燕乘客电梯",
    sourceUrl:
      "https://www.canny-elevator.com/product/show-486.html",
    sourceDate: "页面未标注发布日期（本机核对 2026-12-20）",
    reviewNote:
      "已核对康力官网KLKS产品页：小机房（MR）定位、住宅/写字楼定位有公开来源；数值规格、尺寸、轮椅配置及价格未公开，保持待核实。官网未明确旧楼加装适用性，按官网定位记录为新楼安装场景。",
    create: {
      manufacturerName: "康力电梯股份有限公司",
      brandName: "康力电梯",
      modelCode: "KLKS",
      name: "康力 KLKS 新凌燕小机房乘客电梯",
      description:
        "官方产品页公开：KLKS“新凌燕”小机房乘客电梯，面向住宅、写字楼，采用永磁同步无齿轮曳引机等；页面未公开额定载重、速度、最大层/站、最大行程、井道尺寸、底坑、顶层、轮椅配置及价格，标为待核实。官网未明确旧楼加装适用性。",
      applicableScenarios: ["NEW_BUILDING_INSTALLATION"],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        "公开资料：康力电梯官网《KLKS“新凌燕”乘客电梯》产品页（页面未标注发布日期；本机核对2026-12-20）https://www.canny-elevator.com/product/show-486.html",
      specification: {
        machineRoomType: "MR",
      },
    },
  },
];
