import Link from "next/link";
import { notFound } from "next/navigation";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireAdminPermission } from "@/modules/auth/page-session";
import {
  catalogMachineRoomLabel,
  catalogPriceScopeLabel,
  catalogSourceLines,
  catalogStatusLabel,
  catalogWheelchairLabel,
  formatCatalogMoney,
} from "@/modules/mvp/catalog-presentation";
import { getCatalogProduct } from "@/modules/mvp/store";
import { getScenarioPresentation } from "@/modules/workbench/presentation";

import { ProductEditForm } from "./product-edit-form";
import { ProductReviewForm } from "./product-review-form";
import { PublicSourceEditForm } from "./public-source-edit-form";

export const dynamic = "force-dynamic";

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  await requireAdminPermission(PERMISSIONS.CATALOG_MANAGE);
  const { productId } = await params;
  const product = await getCatalogProduct(productId);
  if (!product) notFound();
  const isDemo = product.verificationStatus === "DEMO_MOCK";
  const sources = catalogSourceLines(product);
  return (
    <div
      className="space-y-6"
      data-product-id={product.productId}
      data-product-verification-status={product.verificationStatus}
    >
      <Link className="text-sm text-cyan-800" href="/admin/products">← 返回产品目录</Link>
      <header>
        <p className="text-sm text-slate-500">
          {product.manufacturer} / {product.brand} / {product.modelCode} / 配置{" "}
          {product.configurationCode}
        </p>
        <h1 className="mt-2 text-3xl font-semibold">
          {isDemo ? "编辑 DEMO 产品" : "公开资料候选与人工审核"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          当前状态：{catalogStatusLabel(product.verificationStatus)}
          （{product.verificationStatus}）
        </p>
        {!isDemo ? (
          <div className="mt-2 space-y-1 text-xs text-slate-500">
            <p>
              审核页面候选版本：
              <code
                className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-slate-700"
                data-public-candidate-version={
                  product.candidateVersion
                }
              >
                {product.candidateVersion}
              </code>
            </p>
            <p>
              规格版本 v{product.specificationVersion} · 价格版本{" "}
              {product.priceVersion !== null
                ? `v${product.priceVersion}`
                : "无"}
            </p>
          </div>
        ) : null}
      </header>
      {isDemo ? (
        <ProductEditForm product={{
          productId: product.productId,
          configurationCode: product.configurationCode,
          name: product.name,
          applicableScenarios: product.applicableScenarios,
          verificationStatus: product.verificationStatus,
          sourceReferences: product.sourceReferences,
          specification: product.specification,
          price: product.price ? {
            minimumAmount: product.price.minimumAmount,
            maximumAmount: product.price.maximumAmount,
            validityStatus: product.price.validityStatus,
          } : undefined,
        }} />
      ) : (
        <>
          <section
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5"
            data-public-candidate-price-scope={
              product.price?.priceScope ?? "NONE"
            }
            data-public-candidate-configuration-code={
              product.configurationCode
            }
            data-public-candidate-status={
              product.verificationStatus
            }
            data-public-candidate-summary
          >
            <div>
              <h2 className="text-xl font-semibold">{product.name}</h2>
              <p className="mt-2 text-sm text-slate-600">
                适用场景：
                {product.applicableScenarios
                  .map((item) => getScenarioPresentation(item).label)
                  .join("、")}
              </p>
            </div>
            {product.description ? (
              <div data-public-candidate-description>
                <p className="text-xs font-semibold text-slate-500">
                  公开资料说明
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
                  {product.description}
                </p>
              </div>
            ) : null}
            <div>
              <p className="text-xs font-semibold text-slate-500">
                公开来源（链接、日期、型号与适用条件）
              </p>
              <ul className="mt-1 space-y-1 text-sm leading-6 text-slate-700">
                {sources.length > 0 ? sources.map((source) => (
                  <li className="break-all" key={source}>{source}</li>
                )) : (
                  <li className="text-amber-800">来源待核实</li>
                )}
              </ul>
            </div>
            <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-slate-500">载重</dt><dd>{product.specification.capacityKg ?? "待核实"} kg</dd></div>
              <div><dt className="text-xs text-slate-500">速度</dt><dd>{product.specification.speedMps ?? "待核实"} m/s</dd></div>
              <div><dt className="text-xs text-slate-500">最大楼层 / 最大停靠站</dt><dd>{product.specification.maxFloors ?? "待核实"} 层 / {product.specification.maxStops ?? "待核实"} 站</dd></div>
              <div><dt className="text-xs text-slate-500">最大行程</dt><dd>{product.specification.maxTravelM ?? "待核实"} m</dd></div>
              <div><dt className="text-xs text-slate-500">井道净宽 / 净深</dt><dd>{product.specification.shaftWidthMm ?? "待核实"} mm / {product.specification.shaftDepthMm ?? "待核实"} mm</dd></div>
              <div><dt className="text-xs text-slate-500">底坑 / 顶层</dt><dd>{product.specification.pitDepthMm ?? "待核实"} mm / {product.specification.overheadMm ?? "待核实"} mm</dd></div>
              <div><dt className="text-xs text-slate-500">机房类型</dt><dd>{catalogMachineRoomLabel(product.specification.machineRoomType)}</dd></div>
              <div><dt className="text-xs text-slate-500">轮椅通行</dt><dd>{catalogWheelchairLabel(product.specification)}</dd></div>
            </dl>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="text-xs font-semibold text-slate-500">公开价格参考</p>
              {product.price ? (
                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  <div><dt className="text-xs text-slate-500">设备价</dt><dd>{formatCatalogMoney(product.price.equipmentPriceAmount, product.price.currency)}</dd></div>
                  <div><dt className="text-xs text-slate-500">安装费</dt><dd>{formatCatalogMoney(product.price.installationFeeAmount, product.price.currency)}</dd></div>
                  <div><dt className="text-xs text-slate-500">整项价格</dt><dd>{formatCatalogMoney(product.price.wholeItemPriceAmount, product.price.currency)}</dd></div>
                  <div><dt className="text-xs text-slate-500">价格口径 / 地区</dt><dd>{catalogPriceScopeLabel(product.price.priceScope)} / {product.price.region ?? "待核实"}</dd></div>
                  <div className="min-w-0 sm:col-span-2"><dt className="text-xs text-slate-500">价格来源说明</dt><dd className="break-all">{product.price.sourceReference ?? "待核实"}</dd></div>
                </dl>
              ) : (
                <p className="mt-1 text-amber-900">价格：待核实</p>
              )}
              <p className="mt-2 text-xs leading-5 text-slate-500">
                历史项目公开价不参与当前预算判断；公开中标价保留项目、地区和费用口径，不直接视为通用报价；缺失参数和价格不得猜测。
              </p>
            </div>
          </section>
          <details
            className="rounded-2xl border border-slate-200 bg-white p-5"
            data-public-source-edit-section
          >
            <summary className="cursor-pointer text-lg font-semibold">
              修改公开候选资料（保存后退出已审核状态）
            </summary>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              修改来源、适用场景、规格或价格后保存，候选会退回待审核，自动退出客户目录与新的选型；必须重新通过人工审核后才能恢复可见性。
            </p>
            <div className="mt-4">
              <PublicSourceEditForm
                initial={{
                  productId: product.productId,
                  manufacturer: product.manufacturer,
                  brand: product.brand,
                  modelCode: product.modelCode,
                  configurationCode: product.configurationCode,
                  name: product.name,
                  description: product.description,
                  applicableScenarios: product.applicableScenarios,
                  sourceReference: product.sourceReference,
                  specification: product.specification,
                  price: product.price,
                }}
              />
            </div>
          </details>
          <ProductReviewForm
            candidateVersion={product.candidateVersion}
            productId={product.productId}
          />
        </>
      )}
    </div>
  );
}
