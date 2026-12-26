"use client";

export const ONBOARDING_FADE_OUT_MS = 180;
/** 淡出后若导航未完成（同路径/被中断/超时），最多等这么久就恢复页面可见与可点击。 */
export const ONBOARDING_FADE_RECOVERY_MS = 1500;

export interface OnboardingRouterLike {
  push: (href: string) => void;
  refresh?: () => void;
}

export function prefersReducedMotion(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function onboardingRootElement(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  return document.querySelector<HTMLElement>(
    '[data-onboarding-root="true"]',
  );
}

export function beginOnboardingFadeOut(): boolean {
  const root = onboardingRootElement();
  if (!root || prefersReducedMotion()) {
    return false;
  }
  root.classList.add("onboarding-route-fade-out");
  return true;
}

export function clearOnboardingFadeOut(): void {
  onboardingRootElement()?.classList.remove(
    "onboarding-route-fade-out",
  );
}

/**
 * 导航未完成时的恢复：去掉淡出态并重放一次淡入，
 * 避免页面停留在透明且不可点击的状态。
 */
export function restoreOnboardingVisibility(): void {
  const root = onboardingRootElement();
  if (!root || !root.classList.contains("onboarding-route-fade-out")) {
    return;
  }
  root.classList.remove("onboarding-route-fade-out");
  root.classList.remove("onboarding-route-fade");
  void root.offsetWidth;
  root.classList.add("onboarding-route-fade");
}

export function scheduleOnboardingFadeRecovery(): void {
  if (typeof window === "undefined") {
    return;
  }
  window.setTimeout(() => {
    restoreOnboardingVisibility();
  }, ONBOARDING_FADE_RECOVERY_MS);
}

/**
 * 客户引导流程内的客户端导航：先做 180ms 淡出再 push；
 * 减少动态效果时直接切换（不等待、不加动画）。
 */
export async function navigateWithOnboardingFade(
  router: OnboardingRouterLike,
  href: string,
  options?: { refresh?: boolean },
): Promise<void> {
  if (beginOnboardingFadeOut()) {
    await new Promise((resolve) => {
      window.setTimeout(resolve, ONBOARDING_FADE_OUT_MS);
    });
  }
  router.push(href);
  if (options?.refresh) {
    router.refresh?.();
  }
  scheduleOnboardingFadeRecovery();
}
