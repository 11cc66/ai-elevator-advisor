import Link from "next/link";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireAdminPermission } from "@/modules/auth/page-session";
import {
  catalogPriceScopeLabel,
  catalogPriceSummary,
  catalogStatusLabel,
} from "@/modules/mvp/catalog-presentation";
import { listCatalogProducts } from "@/modules/mvp/store";

import { ProductForm } from "./product-form";
import { SeedDemoButton } from "./seed-demo-button";

export const dynamic = "force-dynamic";

export default async function ProductsAdminPage() {
  await requireAdminPermission(PERMISSIONS.CATALOG_MANAGE);
  const products = await listCatalogProducts();
  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-medium text-cyan-800">管理后台</p>
        <h1 className="mt-1 text-3xl font-semibold">电梯产品目录</h1>
        <p className="mt-2 text-slate-600">
          支持 DEMO_MOCK 演示产品与公开资料候选；公开资料须经人工审核后才能进入候选目录。
        </p>
        <Link
          className="admin-button mt-4 inline-flex"
          href="/admin/products/public-source"
        >
          登记公开资料候选
        </Link>
      </header>
      {process.env.NODE_ENV === "test" ? <SeedDemoButton /> : null}
      <ProductForm />
      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        {products.length === 0 ? (
          <p className="p-6 text-slate-500">目录为空，可先新增 DEMO_MOCK 产品。</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr><th className="px-4 py-3">厂商 / 品牌</th><th className="px-4 py-3">型号 / 配置</th><th className="px-4 py-3">载重 / 速度</th><th className="px-4 py-3">层 / 站</th><th className="px-4 py-3">价格</th><th className="px-4 py-3">审核状态</th></tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <tr className="border-t border-slate-100" key={product.specificationId}>
                  <td className="px-4 py-3">{product.manufacturer} / {product.brand}</td>
                  <td className="px-4 py-3">
                    <a className="text-cyan-800" href={`/admin/products/${product.productId}`}>{product.modelCode}</a>
                    <div className="text-xs text-slate-500">配置 {product.configurationCode}</div>
                  </td>
                  <td className="px-4 py-3">{product.specification.capacityKg ?? "待核实"} kg · {product.specification.speedMps ?? "待核实"} m/s</td>
                  <td className="px-4 py-3">{product.specification.maxFloors ?? "待核实"} / {product.specification.maxStops ?? "待核实"}</td>
                  <td className="px-4 py-3">
                    <div>{catalogPriceSummary(product.price)}</div>
                    {product.price ? (
                      <div className="text-xs text-slate-500">{catalogPriceScopeLabel(product.price.priceScope)}</div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3"><span className="demo-badge">{catalogStatusLabel(product.verificationStatus)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
