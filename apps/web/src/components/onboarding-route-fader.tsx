"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import {
  ONBOARDING_FADE_OUT_MS,
  beginOnboardingFadeOut,
  clearOnboardingFadeOut,
  onboardingRootElement,
  prefersReducedMotion,
  scheduleOnboardingFadeRecovery,
} from "./onboarding-transition";

/**
 * 客户引导流程（/projects/**）内部的普通链接导航：
 * 先 180ms 淡出，再交给 Next 路由；减少动态效果时不做任何拦截。
 * 后台页面与其它路径不受影响。
 */
export function OnboardingRouteFader() {
  const router = useRouter();
  const pathname = usePathname() ?? "";

  useEffect(() => {
    clearOnboardingFadeOut();
  }, [pathname]);

  useEffect(() => {
    if (!pathname.startsWith("/projects")) {
      return;
    }
    function handleClick(event: MouseEvent): void {
      if (event.defaultPrevented || event.button !== 0) {
        return;
      }
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      const anchor =
        target instanceof Element
          ? target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (!anchor) {
        return;
      }
      if (anchor.target && anchor.target !== "_self") {
        return;
      }
      if (anchor.hasAttribute("download")) {
        return;
      }
      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#")) {
        return;
      }
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) {
        return;
      }
      if (!url.pathname.startsWith("/projects")) {
        return;
      }
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search &&
        url.hash.length > 0
      ) {
        // 同页锚点（如 #sales-handoff）保持原生行为，不做整页淡出。
        return;
      }
      if (url.pathname === window.location.pathname) {
        // 同一路径只改查询参数（如「清除筛选」/筛选跳转）：不做整页淡出，
        // 交给 Next 路由直接更新，避免 usePathname 不变时停在淡出态。
        return;
      }
      const root = onboardingRootElement();
      if (!root) {
        return;
      }
      if (root.classList.contains("onboarding-route-fade-out")) {
        event.preventDefault();
        return;
      }
      if (prefersReducedMotion()) {
        return;
      }
      event.preventDefault();
      if (!beginOnboardingFadeOut()) {
        router.push(`${url.pathname}${url.search}${url.hash}`);
        return;
      }
      const destination = `${url.pathname}${url.search}${url.hash}`;
      window.setTimeout(() => {
        router.push(destination);
        scheduleOnboardingFadeRecovery();
      }, ONBOARDING_FADE_OUT_MS);
    }
    document.addEventListener("click", handleClick, true);
    return () => {
      document.removeEventListener("click", handleClick, true);
    };
  }, [pathname, router]);

  return null;
}
