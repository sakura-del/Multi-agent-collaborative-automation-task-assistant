import { computed } from "vue";
import { useReducedMotion } from "motion-v";

/** 落地页入场浮起弹簧参数（柔和阻尼，避免过度晃动）。 */
export const LANDING_SPRING = {
  type: "spring" as const,
  stiffness: 220,
  damping: 26,
  mass: 0.9,
};

/**
 * 落地页动效安全封装：
 * 在 SSR、Vitest happy-dom（无真实视口交叉触发）或 `prefers-reduced-motion: reduce`
 * 下自动直出终态，避免内容隐藏或违背无障碍降级要求。
 */
export function useLandingMotion() {
  const reduced = useReducedMotion();
  const hasIntersectionObserver =
    typeof window !== "undefined" && typeof window.IntersectionObserver === "function";

  /** 在 reduced-motion 或无 IntersectionObserver 环境下禁用入场位移隐藏，直出终态 */
  const skipEntranceMotion = computed(() => Boolean(reduced.value) || !hasIntersectionObserver);

  function smoothScrollTo(elementId: string) {
    if (typeof document === "undefined") return;
    const el = document.getElementById(elementId);
    if (!el) return;
    el.scrollIntoView({
      behavior: reduced.value ? "auto" : "smooth",
      block: "start",
    });
  }

  return {
    reduced,
    skipEntranceMotion,
    smoothScrollTo,
  };
}
