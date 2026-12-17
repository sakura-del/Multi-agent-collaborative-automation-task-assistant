import { onBeforeUnmount, type Ref } from "vue";
import { useReducedMotion } from "motion-v";

/**
 * 纸背鼠标阻尼跟随显影点阵微光：
 * - 单 rAF 阻尼平滑更新 `--vp-mx`、`--vp-my`、`--vp-mo` CSS 变量，避免组件重渲染；
 * - 仅响应精细鼠标指针（`(hover: hover) and (pointer: fine)`），在触摸屏与减弱动态效果下自动关闭。
 */
export function useCursorSpotlight(
  containerRef: Ref<HTMLElement | null>,
  glowRef: Ref<HTMLElement | null>,
) {
  const reduced = useReducedMotion();

  let glowRafId: number | null = null;
  let pointerInside = false;
  let hasCursorInit = false;
  let lastClientX = 0;
  let lastClientY = 0;
  let cursorTargetX = -999;
  let cursorTargetY = -999;
  let cursorCurrentX = -999;
  let cursorCurrentY = -999;
  let cursorTargetOpacity = 0;
  let cursorCurrentOpacity = 0;

  function supportsFineHoverPointer(): boolean {
    if (typeof window === "undefined") return false;
    if (reduced.value) return false;
    if (typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  }

  function stop() {
    if (glowRafId !== null && typeof window !== "undefined") {
      cancelAnimationFrame(glowRafId);
      glowRafId = null;
    }
  }

  function applyCursorGlowVars(x: number, y: number, opacity: number) {
    const el = glowRef.value;
    if (!el) return;
    el.style.setProperty("--vp-mx", `${x.toFixed(1)}px`);
    el.style.setProperty("--vp-my", `${y.toFixed(1)}px`);
    el.style.setProperty("--vp-mo", opacity.toFixed(3));
  }

  function tickCursorGlow() {
    glowRafId = null;
    if (!glowRef.value || reduced.value) {
      applyCursorGlowVars(-999, -999, 0);
      return;
    }
    const dx = cursorTargetX - cursorCurrentX;
    const dy = cursorTargetY - cursorCurrentY;
    const dop = cursorTargetOpacity - cursorCurrentOpacity;

    cursorCurrentX += dx * 0.16;
    cursorCurrentY += dy * 0.16;
    cursorCurrentOpacity += dop * 0.14;

    const settled = Math.abs(dx) < 0.35 && Math.abs(dy) < 0.35 && Math.abs(dop) < 0.008;
    if (settled) {
      cursorCurrentX = cursorTargetX;
      cursorCurrentY = cursorTargetY;
      cursorCurrentOpacity = cursorTargetOpacity;
      applyCursorGlowVars(cursorCurrentX, cursorCurrentY, cursorCurrentOpacity);
      return;
    }

    applyCursorGlowVars(cursorCurrentX, cursorCurrentY, cursorCurrentOpacity);
    glowRafId = requestAnimationFrame(tickCursorGlow);
  }

  function scheduleCursorGlowTick() {
    if (
      glowRafId !== null ||
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      return;
    }
    glowRafId = requestAnimationFrame(tickCursorGlow);
  }

  function syncCursorTargetFromClient(clientX: number, clientY: number) {
    const root = containerRef.value;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    cursorTargetX = clientX - rect.left;
    cursorTargetY = clientY - rect.top;
    if (!hasCursorInit) {
      cursorCurrentX = cursorTargetX;
      cursorCurrentY = cursorTargetY;
      hasCursorInit = true;
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerType && event.pointerType !== "mouse") return;
    if (!supportsFineHoverPointer()) return;
    pointerInside = true;
    lastClientX = event.clientX;
    lastClientY = event.clientY;
    syncCursorTargetFromClient(lastClientX, lastClientY);
    cursorTargetOpacity = 1;
    scheduleCursorGlowTick();
  }

  function onPointerLeave() {
    pointerInside = false;
    cursorTargetOpacity = 0;
    scheduleCursorGlowTick();
  }

  function syncOnScroll() {
    if (pointerInside && supportsFineHoverPointer()) {
      syncCursorTargetFromClient(lastClientX, lastClientY);
      scheduleCursorGlowTick();
    }
  }

  onBeforeUnmount(() => {
    stop();
  });

  return {
    onPointerMove,
    onPointerLeave,
    syncOnScroll,
    stop,
    supportsFineHoverPointer,
  };
}
