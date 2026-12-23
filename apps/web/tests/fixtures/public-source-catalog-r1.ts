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
      "已复核原件：中标公告（2024-05-10，项目QCGZ2024008）；报价文件第3页《（1）开标一览表》一、设备费第1项列示510,000元/台（14台合计7,140,000元），二、安装费第1项列示60,000元/台（14台合计840,000元），三、其他费用第1项列示已包含，投标报价合计7,980,000元；招标文件第三章二、采购项目内容第1项为本项目交钥匙工程，费用范围包括设计、图审、钢结构、基坑、土建、制造、运输、安装、调试、验收等。型号、630kg、1.0m/s、6/5/5、无机房无障碍均有原件依据；最大行程、井道尺寸、底坑、顶层未公开，保持待核实。该价为衢州历史项目价，不参与当前项目预算判断。",
    create: {
      manufacturerName: "杭州西奥电梯有限公司",
      brandName: "西奥",
      modelCode: "Xmodel 3(MRL)-630KG-1.0m/s-6/5/5",
      configurationCode: "630KG-1.0MPS-6F-5S-MRL",
      name: "西奥 Xmodel 3（MRL）无机房无障碍加装电梯",
      description:
        "公开中标项目（项目编号QCGZ2024008，地区浙江省衢州市，公告日期2024-05-10）。报价文件第3页《（1）开标一览表》：一、设备费第1项“无机房无障碍电梯 西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5”14台，单价510,000元/台、合计7,140,000元；二、安装费第1项14台，单价60,000元/台、合计840,000元；三、其他费用第1项“已包含”；投标报价合计7,980,000元（2024-05-09）。招标文件第三章“采购内容及要求”二、采购项目内容第1项：本项目为交钥匙工程，费用范围包括设计、图审、供电电缆、基础预埋件、基坑加固、钢结构工程、连廊装饰、电梯制造、运输、安装、调试、试运行、检验验收、培训、基坑开挖回填、路面及管线迁移等全部费用。最大行程、井道净宽/净深、底坑深度、顶层高度未在该产品公开资料中逐项给出（招标文件仅要求顶层约4550mm、基坑深度现场确定），标为待核实。该570,000元/台为衢州历史项目整项公开价，不参与其他当前项目的预算判断。",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        `公开资料（公开中标项目，非通用报价）：中标公告2024-05-10 ${qzAnnouncementUrl}（QCGZ2024008）；` +
        `报价文件2024-05-09 ${qzQuotationUrl}；招标文件 ${qzTenderUrl}；` +
        `西奥产品页 ${xioProductUrl}；费用页码/表项见价格来源。`,
      specification: {
        capacityKg: 630,
        speedMps: 1,
        maxFloors: 6,
        maxStops: 5,
        machineRoomType: "MRL",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference:
          "报价文件第3页《（1）开标一览表》一、设备费第1项列示“无机房无障碍电梯 西奥 Xmodel 3（MRL）630KG-1.0m/s-6/5/5”；招标文件第三章一、采购清单列明采购630KG无机房无障碍加装电梯14台。仅证明电梯设备配置，不等于楼栋入口到电梯、电梯到家门全程无台阶。",
      },
      price: {
        minimumAmount: 570_000,
        maximumAmount: 570_000,
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "浙江省衢州市",
        validityStatus: "VALID",
        sourceReference:
          `历史项目公开价（不参与当前项目预算判断）：2024年度衢州市本级保障性住房加装电梯采购项目（QCGZ2024008），浙江省衢州市；来源日期2024-05-09。报价文件第3页《（1）开标一览表》：一、设备费第1项510,000元/台（14台合计7,140,000元）；二、安装费第1项60,000元/台（14台合计840,000元）；三、其他费用第1项已包含；投标报价7,980,000元。招标文件第三章二、采购项目内容第1项：交钥匙工程，含设计、图审、钢结构、基坑、土建、制造、运输、安装、调试、验收等全部费用。原件：${qzQuotationUrl}`,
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
      "已核对KONE中国官网 MonoSpace DX 页：产品规格说明写有“Machine room-less elevator for new and existing buildings”，支持新建及既有/旧楼场景；规格栏公开的是系列/型号上限：速度3.0 m/s、最大行程48F/120 m、最大载重2500 kg、同一组最多6台，并不是某一单一配置的额定规格。最大停靠站、井道尺寸、底坑、顶层、轮椅配置及价格未公开；单一配置参数保持待核实，不得用系列上限替代。",
    create: {
      manufacturerName: "通力电梯有限公司",
      brandName: "KONE 通力",
      modelCode: "KONE MonoSpace DX",
      configurationCode: "SERIES-RANGE-2500KG-3.0MPS",
      name: "通力 KONE MonoSpace DX 无机房乘客电梯",
      description:
        "KONE中国官网 MonoSpace DX 产品页：面向住宅及商业建筑的无机房乘客电梯，规格说明写明“Machine room-less elevator for new and existing buildings”（新建及既有建筑）。官网规格栏列示的是系列/型号上限：Speed 3.0 m/s、Max travel 48F/120 m、Max load 2500 kg、Max elevators in group 6，页面同时提示更高速度或行程需联系销售；这些数字不是某一单一配置的额定规格，不能据此判断具体项目适配。单一配置的额定载重、额定速度、最大楼层、最大停靠站、最大行程、井道净宽/净深、底坑、顶层、轮椅配置和价格均未公开，标为待核实。",
      applicableScenarios: [
        "OLD_BUILDING_ADDITION",
        "NEW_BUILDING_INSTALLATION",
      ],
      verificationStatus: "UNVERIFIED",
      sourceReference:
        "公开资料：KONE中国官网《KONE MONOSPACE DX》产品页（页面未标注发布日期；本机核对2026-12-20）https://www.kone.cn/en/new-buildings/elevators/monospace.aspx；规格栏为系列公开上限，非单一配置规格。",
      specification: {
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
      configurationCode: "LGE-E-ADDITION",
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
      configurationCode: "KLW-MRL-PASSENGER",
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
      configurationCode: "KLKS-MR-XINLINGYAN",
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
