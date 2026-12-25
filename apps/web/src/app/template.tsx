"use client";

import { usePathname } from "next/navigation";

/**
 * 路由模板：每次导航都会重新挂载，用于客户引导流程的淡入。
 * 只包裹 /projects/**（客户引导/项目页面），后台与其它页面保持原样。
 */
export default function RouteTemplate({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const onboarding = pathname === "/projects" || pathname.startsWith("/projects/");
  const customer =
    onboarding ||
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/catalog" ||
    pathname.startsWith("/catalog/") ||
    pathname.startsWith("/reports/customer/");
  return (
    <div
      className={[
        customer ? "customer-shell" : "",
        onboarding ? "onboarding-route-fade" : "",
      ].filter(Boolean).join(" ") || undefined}
      data-customer-shell={customer ? "true" : undefined}
      data-onboarding-root={onboarding ? "true" : undefined}
      data-route-template="true"
    >
      {children}
    </div>
  );
}
