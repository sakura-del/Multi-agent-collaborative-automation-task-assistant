<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  Check,
  ChevronDown,
  Github,
  Monitor,
  Moon,
  Pause,
  Play,
  Sparkles,
  Sun,
  X,
} from "lucide-vue-next";

import LandingHeroPreview from "@/components/landing/LandingHeroPreview.vue";
import LandingScrollRibbon from "@/components/landing/LandingScrollRibbon.vue";
import LandingSourceLogo from "@/components/landing/LandingSourceLogo.vue";
import LandingStageManuscript from "@/components/landing/LandingStageManuscript.vue";
import LandingStageMatrix from "@/components/landing/LandingStageMatrix.vue";
import LandingStagePrisma from "@/components/landing/LandingStagePrisma.vue";
import {
  DEMO_TOPIC_PRESETS,
  TRUST_SOURCES,
  type DemoCslStyle,
} from "@/components/landing/landing-demo-data";
import { useLandingMotion } from "@/components/landing/useLandingMotion";
import { trackEvent } from "@/api/growth";
import { useTheme, type ThemeMode } from "@/composables/useTheme";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_HREF } from "@/config/site";
import { APP_VERSION_LABEL } from "@/lib/app-version";
import { useAuthStore } from "@/stores/auth";

type SectionAnchorId = "stage-prisma" | "stage-matrix" | "stage-manuscript";

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void | Promise<void>) => ViewTransitionLike;
};

const GITHUB_REPO_URL =
  "https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant";

const router = useRouter();
const { mode, isDark, setTheme } = useTheme();
const { reduced, smoothScrollTo } = useLandingMotion();

// Issue #78 #5：已登录用户访问落地页时不再展示「登录/注册」，直接给工作台入口。
const auth = useAuthStore();
const isAuthenticated = computed(() => auth.authenticated);

const isScrolled = ref(false);
const themeMenuOpen = ref(false);
const themeSwitchPulse = ref(false);
const themeMenuWrap = ref<HTMLElement | null>(null);
const themeModeTrigger = ref<HTMLButtonElement | null>(null);

const pageRootRef = ref<HTMLElement | null>(null);
const cursorGlowRef = ref<HTMLElement | null>(null);
const bottomCtaRef = ref<HTMLElement | null>(null);
const narrativeCanvasRef = ref<HTMLElement | null>(null);
const prismaStageRef = ref<InstanceType<typeof LandingStagePrisma> | null>(null);
const matrixStageRef = ref<InstanceType<typeof LandingStageMatrix> | null>(null);
const topicInputRef = ref<HTMLInputElement | null>(null);

const activeSection = ref<SectionAnchorId | null>(null);
const activeCitationIndex = ref<number>(1);
const manuscriptExpanded = ref(false);
const manuscriptCsl = ref<DemoCslStyle>("gbt7714");
const topicDraft = ref("");

// ===== 10 秒微交互溯源导览模式（手动触发，用户一碰即交权） =====
const tourActive = ref(false);
const tourStepIndex = ref(0);
let tourTimer: ReturnType<typeof setTimeout> | null = null;

const TOUR_STEPS: { label: string; run: () => void }[] = [
  {
    label: "1/4 · PRISMA 多源光粒汇流与实时纳入联动",
    run: () => {
      activeSection.value = "stage-prisma";
      smoothScrollTo("stage-prisma");
      prismaStageRef.value?.applyTourStep();
    },
  },
  {
    label: "2/4 · 矩阵破框定位 18.6% → 1.2% 原文切片",
    run: () => {
      activeSection.value = "stage-matrix";
      smoothScrollTo("stage-matrix");
      matrixStageRef.value?.focusRow("m1", "finding");
    },
  },
  {
    label: "3/4 · 原地展开成稿并从正文 [1] 发射追踪光弧",
    run: () => {
      activeSection.value = "stage-manuscript";
      manuscriptExpanded.value = true;
      activeCitationIndex.value = 1;
      manuscriptCsl.value = "gbt7714";
      smoothScrollTo("stage-manuscript");
    },
  },
  {
    label: "4/4 · 切换角标 [2] 并实时重排 APA 7th 题录",
    run: () => {
      activeSection.value = "stage-manuscript";
      manuscriptExpanded.value = true;
      activeCitationIndex.value = 2;
      manuscriptCsl.value = "apa";
    },
  },
];

const currentTourStep = computed(() => TOUR_STEPS[tourStepIndex.value] ?? TOUR_STEPS[0]);

function clearTourTimer() {
  if (tourTimer !== null) {
    clearTimeout(tourTimer);
    tourTimer = null;
  }
}

function detachTourInterruptListeners() {
  if (typeof window === "undefined") return;
  window.removeEventListener("wheel", onTourUserInterrupt);
  window.removeEventListener("touchstart", onTourUserInterrupt);
  window.removeEventListener("pointerdown", onTourPointerInterrupt);
  window.removeEventListener("keydown", onTourKeyInterrupt);
}

function stopTour() {
  if (!tourActive.value && tourTimer === null) return;
  tourActive.value = false;
  clearTourTimer();
  detachTourInterruptListeners();
  prismaStageRef.value?.resetTourHighlight();
}

function onTourUserInterrupt() {
  stopTour();
}

function onTourPointerInterrupt(event: Event) {
  const target = event.target as HTMLElement | null;
  if (
    target?.closest('[data-test="landing-tour-toggle"]') ||
    target?.closest('[data-test="landing-tour-pill"]')
  ) {
    return;
  }
  stopTour();
}

function onTourKeyInterrupt(event: KeyboardEvent) {
  if (event.key === "Escape") {
    stopTour();
  }
}

function runTourStep(index: number) {
  if (!tourActive.value) return;
  if (index >= TOUR_STEPS.length) {
    stopTour();
    return;
  }
  tourStepIndex.value = index;
  TOUR_STEPS[index]?.run();
  clearTourTimer();
  tourTimer = setTimeout(() => {
    runTourStep(index + 1);
  }, 2600);
}

function toggleTour() {
  if (tourActive.value) {
    stopTour();
    return;
  }
  tourActive.value = true;
  if (typeof window !== "undefined") {
    window.addEventListener("wheel", onTourUserInterrupt, { passive: true });
    window.addEventListener("touchstart", onTourUserInterrupt, { passive: true });
    window.addEventListener("pointerdown", onTourPointerInterrupt);
    window.addEventListener("keydown", onTourKeyInterrupt);
  }
  runTourStep(0);
}

// ===== 单一三态主题菜单（浅色 / 深色 / 跟随系统） =====
const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

const themeModeLabel = computed(() => {
  if (mode.value === "system") return "跟随系统";
  return mode.value === "dark" ? "深色" : "浅色";
});

let themePulseTimer: ReturnType<typeof setTimeout> | null = null;
let activeThemeAnim: Animation | null = null;

function clearThemeTransitionState() {
  if (activeThemeAnim) {
    try {
      activeThemeAnim.cancel();
    } catch {
      // 忽略已销毁动画句柄
    }
    activeThemeAnim = null;
  }
  if (typeof document !== "undefined") {
    document.documentElement.removeAttribute("data-vp-theme-transition");
  }
}

function resolveTargetDark(next: ThemeMode): boolean {
  if (next === "dark") return true;
  if (next === "light") return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

function triggerThemeSwitchPulse() {
  if (reduced.value) return;
  if (themePulseTimer !== null) clearTimeout(themePulseTimer);
  themeSwitchPulse.value = true;
  themePulseTimer = setTimeout(() => {
    themeSwitchPulse.value = false;
    themePulseTimer = null;
  }, 460);
}

/**
 * 开关灯光圈波纹（Circular Lamp Reveal）：
 * - 开灯（深→浅）：从主题按钮圆心向全屏绽放暖白灯光（new 层 0 → maxR）
 * - 关灯（浅→深）：暖白灯光从全屏向主题按钮圆心收拢熄灭（old 层 maxR → 0），露出曜石黑夜幕
 * - 动画结束或卸载时立即 cancel WAAPI 句柄，防止 fill: "both" 残留污染下一次切换的旧帧快照
 * - 不支持 View Transitions API 或 prefers-reduced-motion 时直接同步切换，零卡顿、零副作用
 */
function selectThemeMode(next: ThemeMode) {
  const wasDark = isDark.value;
  const willBeDark = resolveTargetDark(next);

  const commit = () => {
    setTheme(next);
    themeMenuOpen.value = false;
  };

  const doc = typeof document !== "undefined" ? (document as DocumentWithViewTransition) : null;
  const canAnimate =
    Boolean(doc?.startViewTransition) &&
    typeof window !== "undefined" &&
    !reduced.value &&
    wasDark !== willBeDark;

  if (!canAnimate || !doc?.startViewTransition) {
    commit();
    themeModeTrigger.value?.focus({ preventScroll: true });
    return;
  }

  clearThemeTransitionState();

  const triggerRect = themeModeTrigger.value?.getBoundingClientRect();
  const cx = triggerRect ? triggerRect.left + triggerRect.width * 0.5 : window.innerWidth - 160;
  const cy = triggerRect ? triggerRect.top + triggerRect.height * 0.5 : 28;
  const endRadius = Math.hypot(
    Math.max(cx, window.innerWidth - cx),
    Math.max(cy, window.innerHeight - cy),
  );

  const direction = willBeDark ? "to-dark" : "to-light";
  doc.documentElement.setAttribute("data-vp-theme-transition", direction);
  triggerThemeSwitchPulse();

  try {
    const transition = doc.startViewTransition(async () => {
      commit();
      await nextTick();
    });

    void transition.ready
      .then(() => {
        const startCircle = `circle(0px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
        const fullCircle = `circle(${endRadius.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
        if (willBeDark) {
          // 关灯：旧的亮屏像光线收回台灯一样缩回按钮圆心，底下露出曜石黑
          activeThemeAnim = doc.documentElement.animate(
            { clipPath: [fullCircle, startCircle] },
            {
              duration: 480,
              easing: "cubic-bezier(0.32, 0.04, 0.2, 1)",
              pseudoElement: "::view-transition-old(root)",
              fill: "both",
            },
          );
        } else {
          // 开灯：暖白新画布从按钮圆心向外一圈照亮全屏
          activeThemeAnim = doc.documentElement.animate(
            { clipPath: [startCircle, fullCircle] },
            {
              duration: 520,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)",
              fill: "both",
            },
          );
        }
      })
      .catch(() => {
        clearThemeTransitionState();
      });

    void transition.finished.finally(() => {
      clearThemeTransitionState();
      themeModeTrigger.value?.focus({ preventScroll: true });
    });
  } catch {
    clearThemeTransitionState();
    commit();
    themeModeTrigger.value?.focus({ preventScroll: true });
  }
}

watch(themeMenuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const activeBtn = themeMenuWrap.value?.querySelector<HTMLButtonElement>(
      `[data-test="landing-theme-mode-${mode.value}"]`,
    );
    activeBtn?.focus?.({ preventScroll: true });
  });
});

function onListboxKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = Array.from(
    themeMenuWrap.value?.querySelectorAll<HTMLButtonElement>('[data-test^="landing-theme-mode-"]') ?? [],
  );
  if (!buttons.length) return;
  const activeEl = document.activeElement as HTMLElement | null;
  const currentIdx = buttons.findIndex((btn) => btn === activeEl);
  let nextIdx = -1;
  if (event.key === "ArrowDown") {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
  } else if (event.key === "ArrowUp") {
    nextIdx = currentIdx < 0 ? buttons.length - 1 : (currentIdx - 1 + buttons.length) % buttons.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = buttons.length - 1;
  }
  if (nextIdx >= 0) {
    event.preventDefault();
    buttons[nextIdx]?.focus?.({ preventScroll: true });
  }
}

function onDocumentPointerDown(event: Event) {
  if (!themeMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && themeMenuWrap.value?.contains(target)) return;
  themeMenuOpen.value = false;
}

function onThemeMenuKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    themeMenuOpen.value = false;
    themeModeTrigger.value?.focus({ preventScroll: true });
  }
}

// ===== 显影点阵微光（方案 A）：单 rAF 阻尼跟随鼠标，只更新 CSS 变量零重渲染 =====
let glowRafId: number | null = null;
let pointerInsidePage = false;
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

function stopCursorGlowLoop() {
  if (glowRafId !== null && typeof window !== "undefined") {
    cancelAnimationFrame(glowRafId);
    glowRafId = null;
  }
}

function applyCursorGlowVars(x: number, y: number, opacity: number) {
  const el = cursorGlowRef.value;
  if (!el) return;
  el.style.setProperty("--vp-mx", `${x.toFixed(1)}px`);
  el.style.setProperty("--vp-my", `${y.toFixed(1)}px`);
  el.style.setProperty("--vp-mo", opacity.toFixed(3));
}

function tickCursorGlow() {
  glowRafId = null;
  if (!cursorGlowRef.value || reduced.value) {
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
  if (glowRafId !== null || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    return;
  }
  glowRafId = requestAnimationFrame(tickCursorGlow);
}

function syncCursorTargetFromClient(clientX: number, clientY: number) {
  const root = pageRootRef.value;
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

function onPagePointerMove(event: PointerEvent) {
  if (event.pointerType && event.pointerType !== "mouse") return;
  if (!supportsFineHoverPointer()) return;
  pointerInsidePage = true;
  lastClientX = event.clientX;
  lastClientY = event.clientY;
  syncCursorTargetFromClient(lastClientX, lastClientY);
  cursorTargetOpacity = 1;
  scheduleCursorGlowTick();
}

function onPagePointerLeave() {
  pointerInsidePage = false;
  cursorTargetOpacity = 0;
  scheduleCursorGlowTick();
}

// 底部深松石绿收尾卡内翡翠极光跟随（仅更新卡片自身 CSS 变量）
function onBottomCtaPointerMove(event: PointerEvent) {
  if (event.pointerType && event.pointerType !== "mouse") return;
  if (!supportsFineHoverPointer()) return;
  const el = bottomCtaRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  el.style.setProperty("--cta-mx", `${(event.clientX - rect.left).toFixed(1)}px`);
  el.style.setProperty("--cta-my", `${(event.clientY - rect.top).toFixed(1)}px`);
  el.style.setProperty("--cta-mo", "1");
}

function onBottomCtaPointerLeave() {
  const el = bottomCtaRef.value;
  if (!el) return;
  el.style.setProperty("--cta-mo", "0");
}

function onWindowScroll() {
  if (typeof window === "undefined") return;
  isScrolled.value = window.scrollY > 12;
  // 页面滚动时若鼠标仍停留在纸面内，同步更新相对纸面坐标，让点阵微光自然贴合指针位置
  if (pointerInsidePage && supportsFineHoverPointer()) {
    syncCursorTargetFromClient(lastClientX, lastClientY);
    scheduleCursorGlowTick();
  }
}

// ===== 顶栏 Scrollspy 章节感知 =====
let scrollspyObserver: IntersectionObserver | null = null;

onMounted(() => {
  trackEvent("landing_view");
  onWindowScroll();
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onThemeMenuKeydown);
    window.addEventListener("scroll", onWindowScroll, { passive: true });
  }
  if (typeof window !== "undefined" && typeof window.IntersectionObserver === "function") {
    const ids: SectionAnchorId[] = ["stage-prisma", "stage-matrix", "stage-manuscript"];
    const visibleMap = new Map<SectionAnchorId, number>();
    scrollspyObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id as SectionAnchorId;
          if (entry.isIntersecting) {
            visibleMap.set(id, entry.intersectionRatio);
          } else {
            visibleMap.delete(id);
          }
        }
        let bestId: SectionAnchorId | null = null;
        let bestRatio = 0;
        for (const [id, ratio] of visibleMap.entries()) {
          if (ratio >= bestRatio) {
            bestRatio = ratio;
            bestId = id;
          }
        }
        if (bestId) {
          activeSection.value = bestId;
        } else if (window.scrollY < 320) {
          activeSection.value = null;
        }
      },
      { rootMargin: "-25% 0px -45% 0px", threshold: [0.1, 0.35, 0.6] },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) scrollspyObserver.observe(el);
    }
  }
});

onBeforeUnmount(() => {
  stopTour();
  stopCursorGlowLoop();
  if (themePulseTimer !== null) {
    clearTimeout(themePulseTimer);
    themePulseTimer = null;
  }
  clearThemeTransitionState();
  if (scrollspyObserver) {
    scrollspyObserver.disconnect();
    scrollspyObserver = null;
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onThemeMenuKeydown);
    window.removeEventListener("scroll", onWindowScroll);
  }
});

function goRegister(prefillTopic?: string) {
  const cleaned = prefillTopic?.trim();
  void router.push({
    name: "register",
    query: cleaned ? { topic: cleaned } : undefined,
  });
}

function jumpToSection(id: SectionAnchorId) {
  stopTour();
  activeSection.value = id;
  smoothScrollTo(id);
}

function jumpToManuscript(expandFull = false) {
  stopTour();
  activeSection.value = "stage-manuscript";
  if (expandFull) {
    manuscriptExpanded.value = true;
  }
  smoothScrollTo("stage-manuscript");
}

function onHeroInspect(citationIndex: number) {
  stopTour();
  activeCitationIndex.value = citationIndex;
  if (citationIndex === 2) {
    manuscriptExpanded.value = true;
  }
  activeSection.value = "stage-manuscript";
  smoothScrollTo("stage-manuscript");
}

function applyTopicPreset(topic: string) {
  topicDraft.value = topic;
  void nextTick(() => {
    topicInputRef.value?.focus();
  });
}

function onBottomCtaSubmit() {
  goRegister(topicDraft.value);
}
</script>

<template>
  <!-- 根容器使用 overflow-x-clip：裁剪破框微倾卡片在极窄屏的横向溢出，同时不破坏 sticky 定位 -->
  <div
    ref="pageRootRef"
    class="vp-paper-grid relative min-h-dvh overflow-x-clip bg-[#FAF9F6] text-[#111827] dark:bg-[#08090A] dark:text-[#F7F8F8]"
    @pointermove="onPagePointerMove"
    @pointerleave="onPagePointerLeave"
  >
    <!-- 显影点阵微光层（z-0，天然藏于所有 z-10 实体卡片背后，浅色翠绿微点 / 深色冷银靛蓝微点） -->
    <div
      ref="cursorGlowRef"
      data-test="landing-cursor-spotlight"
      aria-hidden="true"
      class="vp-cursor-spotlight pointer-events-none absolute inset-0 z-0"
    />

    <!-- 首屏中心极克制聚光晕（浅色松石微光 / 深色 Linear 顶部冷银靛蓝天光） -->
    <div
      aria-hidden="true"
      class="vp-hero-spotlight pointer-events-none absolute inset-x-0 top-0 z-0 h-[560px]"
    />

    <!-- 顶部极简学术导航栏（页顶零底线融入画布，滚动后平滑浮现底线与微影） -->
    <header
      class="sticky top-0 z-30 border-b backdrop-blur-md transition-[border-color,background-color,box-shadow] duration-200 motion-reduce:transition-none"
      :class="
        isScrolled
          ? 'border-[#E5E7EB]/90 bg-[#FAF9F6]/92 shadow-[0_8px_24px_-16px_rgba(15,76,58,0.16)] dark:border-white/[0.08] dark:bg-[#08090A]/85 dark:shadow-[0_12px_32px_-16px_rgba(0,0,0,0.85)]'
          : 'border-transparent bg-[#FAF9F6]/75 dark:bg-[#08090A]/70'
      "
    >
      <div class="mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
        <RouterLink
          to="/"
          data-test="landing-brand"
          class="flex shrink-0 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#0F4C3A] sm:gap-2.5 dark:focus-visible:ring-[#6E95FF]"
        >
          <img src="/logo.svg" alt="" aria-hidden="true" class="size-6 sm:size-7" />
          <span class="text-sm font-semibold tracking-tight text-[#111827] dark:text-[#F7F8F8]">
            VeriPaper
          </span>
        </RouterLink>

        <!-- 与下方 01 / 02 / 03 严格 1:1 对应的三段式导航 -->
        <nav
          aria-label="产品特性快速预览"
          class="hidden h-full items-center gap-7 text-xs font-medium text-[#4B5563] md:flex dark:text-[#8A8F98]"
        >
          <button
            type="button"
            data-test="landing-nav-prisma"
            class="relative inline-flex h-full cursor-pointer items-center transition-colors hover:text-[#0F4C3A] dark:hover:text-[#F7F8F8]"
            :class="activeSection === 'stage-prisma' ? 'font-semibold text-[#0F4C3A] dark:text-[#F7F8F8]' : ''"
            @click="jumpToSection('stage-prisma')"
          >
            <span>PRISMA 筛选</span>
            <span
              aria-hidden="true"
              class="absolute inset-x-0 bottom-0 h-0.5 origin-center rounded-full bg-[#10B981] transition-[transform,opacity] duration-200 motion-reduce:transition-none dark:bg-[#6E95FF]"
              :class="activeSection === 'stage-prisma' ? 'scale-x-100 opacity-100' : 'scale-x-0 opacity-0'"
            />
          </button>

          <button
            type="button"
            data-test="landing-nav-matrix"
            class="relative inline-flex h-full cursor-pointer items-center transition-colors hover:text-[#0F4C3A] dark:hover:text-[#F7F8F8]"
            :class="activeSection === 'stage-matrix' ? 'font-semibold text-[#0F4C3A] dark:text-[#F7F8F8]' : ''"
            @click="jumpToSection('stage-matrix')"
          >
            <span>结构化矩阵提取</span>
            <span
              aria-hidden="true"
              class="absolute inset-x-0 bottom-0 h-0.5 origin-center rounded-full bg-[#10B981] transition-[transform,opacity] duration-200 motion-reduce:transition-none dark:bg-[#6E95FF]"
              :class="activeSection === 'stage-matrix' ? 'scale-x-100 opacity-100' : 'scale-x-0 opacity-0'"
            />
          </button>

          <button
            type="button"
            data-test="landing-nav-manuscript"
            class="relative inline-flex h-full cursor-pointer items-center transition-colors hover:text-[#0F4C3A] dark:hover:text-[#F7F8F8]"
            :class="activeSection === 'stage-manuscript' ? 'font-semibold text-[#0F4C3A] dark:text-[#F7F8F8]' : ''"
            @click="jumpToManuscript(false)"
          >
            <span>可溯源综述与导出</span>
            <span
              aria-hidden="true"
              class="absolute inset-x-0 bottom-0 h-0.5 origin-center rounded-full bg-[#10B981] transition-[transform,opacity] duration-200 motion-reduce:transition-none dark:bg-[#6E95FF]"
              :class="activeSection === 'stage-manuscript' ? 'scale-x-100 opacity-100' : 'scale-x-0 opacity-0'"
            />
          </button>
        </nav>

        <div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <a
            :href="GITHUB_REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-test="landing-github"
            aria-label="GitHub 开源仓库"
            title="GitHub 开源仓库"
            class="inline-flex size-8 items-center justify-center rounded-md text-[#4B5563] transition-colors hover:bg-black/5 hover:text-[#111827] dark:text-[#8A8F98] dark:hover:bg-white/[0.06] dark:hover:text-[#F7F8F8]"
          >
            <Github :size="15" aria-hidden="true" />
          </a>

          <!-- 单一三态主题模式选择胶囊：浅色 / 深色 / 跟随系统 -->
          <div ref="themeMenuWrap" class="relative">
            <button
              ref="themeModeTrigger"
              type="button"
              data-test="landing-theme-mode-select"
              aria-haspopup="listbox"
              :aria-expanded="themeMenuOpen"
              :aria-label="`主题模式：${themeModeLabel}`"
              :title="`主题模式：${themeModeLabel}`"
              class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[#E5E7EB] bg-white/85 px-2 text-[11px] font-medium text-[#4B5563] transition-[border-color,color,box-shadow] duration-200 hover:border-[#0F4C3A]/30 hover:text-[#111827] dark:border-white/[0.1] dark:bg-[#14171C] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]"
              :class="themeSwitchPulse ? 'ring-2 ring-[#10B981]/45 dark:ring-[#6E95FF]/55' : ''"
              @click="themeMenuOpen = !themeMenuOpen"
            >
              <Monitor v-if="mode === 'system'" :size="13" aria-hidden="true" />
              <Moon v-else-if="mode === 'dark'" :size="13" aria-hidden="true" />
              <Sun v-else :size="13" aria-hidden="true" />
              <span class="hidden sm:inline">{{ themeModeLabel }}</span>
              <ChevronDown :size="11" aria-hidden="true" />
            </button>

            <Transition name="vp-fade-micro">
              <ul
                v-if="themeMenuOpen"
                key="landing-theme-menu"
                role="listbox"
                aria-label="选择主题模式"
                class="absolute right-0 top-full z-40 mt-1.5 w-32 rounded-lg border border-[#E5E7EB] bg-white p-1 text-[#111827] shadow-raised dark:border-white/[0.12] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_20px_40px_-12px_rgba(0,0,0,0.85)]"
                @keydown="onListboxKeydown"
              >
                <li
                  v-for="option in THEME_OPTIONS"
                  :key="option.value"
                  role="option"
                  :aria-selected="mode === option.value"
                >
                  <button
                    type="button"
                    :data-test="`landing-theme-mode-${option.value}`"
                    class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors"
                    :class="
                      mode === option.value
                        ? 'bg-[#0F4C3A]/10 font-medium text-[#0F4C3A] dark:bg-white/[0.09] dark:text-[#F7F8F8]'
                        : 'text-[#111827] hover:bg-black/5 dark:text-[#B4BAC5] dark:hover:bg-white/[0.06] dark:hover:text-[#F7F8F8]'
                    "
                    @click="selectThemeMode(option.value)"
                  >
                    <span>{{ option.label }}</span>
                    <Check v-if="mode === option.value" :size="12" aria-hidden="true" />
                  </button>
                </li>
              </ul>
            </Transition>
          </div>

          <template v-if="isAuthenticated">
            <RouterLink
              :to="{ name: 'tasks' }"
              data-test="landing-dashboard"
              class="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md bg-[#0F4C3A] px-3 text-xs font-medium text-white transition-colors hover:bg-[#135D47] sm:px-3.5 dark:rounded-full dark:bg-[#F7F8F8] dark:font-semibold dark:text-[#08090A] dark:hover:bg-white"
            >
              进入工作台
            </RouterLink>
          </template>
          <template v-else>
            <RouterLink
              :to="{ name: 'login' }"
              data-test="landing-login"
              class="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium text-[#374151] transition-colors hover:bg-black/5 hover:text-[#111827] sm:px-3 dark:text-[#8A8F98] dark:hover:bg-white/[0.06] dark:hover:text-[#F7F8F8]"
            >
              登录
            </RouterLink>

            <RouterLink
              :to="{ name: 'register' }"
              data-test="landing-register"
              class="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md bg-[#0F4C3A] px-3 text-xs font-medium text-white transition-colors hover:bg-[#135D47] active:scale-[0.98] sm:px-3.5 dark:rounded-full dark:bg-[#F7F8F8] dark:font-semibold dark:text-[#08090A] dark:hover:bg-white"
            >
              免费开始
            </RouterLink>
          </template>
        </div>
      </div>
    </header>

    <main class="relative z-10 mx-auto max-w-[1160px] px-4 pt-12 pb-16 sm:px-6 sm:pt-16 sm:pb-24">
      <!-- ==================== 首屏 + 三合一叙事画布（统一容器，确保 S 形丝带从首屏原文卡底边严丝合缝接出） ==================== -->
      <div ref="narrativeCanvasRef" class="relative">
        <LandingScrollRibbon :container-el="narrativeCanvasRef" />

        <!-- ==================== HERO 四段式 ==================== -->
        <section class="relative z-10 mx-auto max-w-4xl text-center">
        <!-- 1. Eyebrow Badge（禁用外层 flex-wrap，避免窄屏下绿点孤立独占首行，Issue #63） -->
        <p
          data-test="landing-eyebrow"
          class="inline-flex max-w-full items-center gap-2 rounded-2xl border border-[#E5E7EB] bg-white/95 px-3.5 py-1.5 text-left text-xs leading-snug font-medium text-[#374151] shadow-2xs sm:rounded-full sm:py-1 sm:text-center dark:border-white/[0.1] dark:bg-[#121418] dark:text-[#B4BAC5] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
        >
          <span
            data-test="landing-eyebrow-dot"
            class="size-1.5 shrink-0 rounded-full bg-[#0F4C3A] dark:bg-[#6E95FF]"
            aria-hidden="true"
          />
          <span data-test="landing-eyebrow-text" class="min-w-0">
            arXiv · PubMed · OpenAlex · Semantic Scholar · GB/T 7714-2025
          </span>
        </p>

        <!-- 2. 主标题（思源宋体，桌面端单行张力、窄屏自然双行不拆孤字，注意逗号后无空白） -->
        <h1
          data-test="landing-title"
          class="mt-6 font-display text-4xl leading-[1.24] font-semibold tracking-tight text-[#111827] sm:text-5xl sm:leading-[1.22] dark:text-[#F7F8F8]"
        >
          <span class="inline-block whitespace-nowrap">每一句综述，</span><span class="inline-block whitespace-nowrap text-[#0F4C3A] dark:text-[#7AA2FF]">皆有出处<sup
            data-test="landing-title-cite"
            aria-hidden="true"
            class="ml-1 inline-flex -translate-y-3 items-center rounded-md bg-[#10B981]/15 px-1.5 py-0.5 font-sans text-base font-semibold text-[#0F4C3A] shadow-[0_0_16px_rgba(16,185,129,0.28)] sm:text-lg dark:border dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/16 dark:text-[#A5C0FF] dark:shadow-[0_0_20px_rgba(91,138,245,0.32)]"
          >[1]</sup></span>
        </h1>

        <!-- 3. 副标题（保持 max-w-3xl text-balance 防孤立折行，W6） -->
        <p
          class="mx-auto mt-5 max-w-3xl text-balance text-sm leading-7 text-[#4B5563] sm:text-base sm:leading-7 dark:text-[#8A8F98]"
        >
          面向严肃学术研究的文献综述工作台。从多库检索、PRISMA 初筛到结构化矩阵提取，每一处引用均锚定原文。
        </p>

        <!-- 4. 双主行动按钮 + 10 秒溯源导览轻胶囊（Linear 极简去箭头主 CTA + 迷你滚轮微动引导） -->
        <div class="mt-7 flex flex-wrap items-center justify-center gap-3">
          <RouterLink
            :to="{ name: 'register' }"
            data-test="landing-cta-primary"
            class="vp-cta-sheen group relative inline-flex h-10 items-center justify-center overflow-hidden rounded-lg bg-[#0F4C3A] px-6 text-sm font-medium text-white shadow-xs transition-[background-color,transform,box-shadow] duration-200 hover:-translate-y-px hover:bg-[#135D47] hover:shadow-[0_10px_24px_-10px_rgba(15,76,58,0.55)] active:scale-[0.98] motion-reduce:transition-none dark:rounded-full dark:bg-[#F7F8F8] dark:px-6 dark:font-semibold dark:text-[#08090A] dark:shadow-[0_1px_0_rgba(255,255,255,0.5),0_12px_28px_-10px_rgba(255,255,255,0.26)] dark:hover:bg-white"
          >
            <span>开始免费综述</span>
          </RouterLink>

          <button
            type="button"
            data-test="landing-cta-scroll-demo"
            class="group inline-flex h-10 cursor-pointer items-center gap-2.5 rounded-lg border border-[#E5E7EB] bg-white px-5 text-sm font-medium text-[#111827] transition-colors hover:border-[#0F4C3A]/35 hover:bg-[#F8F9FA] active:scale-[0.98] dark:rounded-full dark:border-white/[0.1] dark:bg-[#121418] dark:text-[#E5E7EB] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] dark:hover:border-white/[0.2] dark:hover:bg-[#181B21]"
            @click="jumpToSection('stage-prisma')"
          >
            <!-- 迷你鼠标滚轮微动指示器（同轴 SVG 严丝合缝居中，消除奇偶亚像素偏移） -->
            <svg
              viewBox="0 0 12 18"
              fill="none"
              class="h-[18px] w-3 shrink-0"
              aria-hidden="true"
            >
              <rect
                x="1.5"
                y="1"
                width="9"
                height="16"
                rx="4.5"
                stroke-width="1.25"
                class="stroke-[#0F4C3A]/45 transition-colors group-hover:stroke-[#0F4C3A] dark:stroke-white/35 dark:group-hover:stroke-white/75"
              />
              <line
                x1="6"
                y1="4.5"
                x2="6"
                y2="8"
                stroke-width="1.6"
                stroke-linecap="round"
                class="vp-scroll-wheel-dot stroke-[#0F4C3A] dark:stroke-[#93B4FF]"
              />
            </svg>
            <span>向下滑动逐层溯源</span>
          </button>

          <button
            type="button"
            data-test="landing-tour-toggle"
            :aria-pressed="tourActive"
            class="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border px-4 text-xs font-semibold transition-colors active:scale-[0.98]"
            :class="
              tourActive
                ? 'border-[#10B981] bg-[#EBFBF5] text-[#0F4C3A] dark:border-[#6E95FF]/55 dark:bg-[#5B8AF5]/18 dark:text-[#A5C0FF]'
                : 'border-[#0F4C3A]/20 bg-white/90 text-[#0F4C3A] hover:border-[#10B981]/50 hover:bg-[#EBFBF5]/70 dark:border-white/[0.1] dark:bg-transparent dark:text-[#B4BAC5] dark:hover:border-[#6E95FF]/45 dark:hover:bg-[#5B8AF5]/10 dark:hover:text-[#F7F8F8]'
            "
            @click="toggleTour"
          >
            <Pause v-if="tourActive" :size="13" aria-hidden="true" />
            <Play v-else :size="13" aria-hidden="true" />
            <span>{{ tourActive ? "暂停导览" : "10秒溯源导览" }}</span>
          </button>
        </div>

        <p class="mt-3.5 text-xs text-[#6B7280] dark:text-[#717784]">
          新号每月赠 3 篇免费体验 · 支持自带 API Key · 全文引文防幻觉核验
        </p>

        <!-- 首屏第一眼破局：2° 微倾溯源三联浮卡（支持 [1]/[2] 试切 + 荧光擦亮 + 微视差） -->
        <LandingHeroPreview @inspect="onHeroInspect" />
        </section>

        <!-- ==================== 三合一滚动生长主舞台 ==================== -->
        <div class="relative z-10 mt-16 space-y-20 sm:mt-24 sm:space-y-24">
          <LandingStagePrisma ref="prismaStageRef" />
          <LandingStageMatrix ref="matrixStageRef" />
          <LandingStageManuscript
            v-model:active-citation-index="activeCitationIndex"
            v-model:expanded="manuscriptExpanded"
            v-model:csl-style="manuscriptCsl"
            @start="goRegister()"
          />
        </div>
      </div>

      <!-- ==================== 压轴收尾：浅色深松石绿精装横幅 / 深色 Linear 暗夜曜石精密卡 ==================== -->
      <section
        ref="bottomCtaRef"
        data-test="landing-bottom-cta"
        aria-label="用我的研究课题生成同款综述"
        class="relative mt-20 overflow-hidden rounded-3xl bg-[#0F4C3A] p-6 text-white shadow-[0_24px_56px_-18px_rgba(15,76,58,0.42)] sm:p-8 dark:border dark:border-white/[0.11] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_28px_64px_-20px_rgba(0,0,0,0.9)]"
        @pointermove="onBottomCtaPointerMove"
        @pointerleave="onBottomCtaPointerLeave"
      >
        <!-- 卡内鼠标跟随微光（浅色翡翠极光 / 深色 Linear 冷靛蓝金属反光） -->
        <div
          data-test="landing-cta-aurora"
          aria-hidden="true"
          class="vp-cta-aurora pointer-events-none absolute inset-0 z-0"
        />

        <!-- 极淡拓扑曲线暗纹（浅色翠绿 / 深色冷靛蓝银丝） -->
        <svg
          aria-hidden="true"
          viewBox="0 0 960 240"
          fill="none"
          class="pointer-events-none absolute inset-0 h-full w-full opacity-[0.14] dark:opacity-[0.22]"
          preserveAspectRatio="none"
        >
          <path
            d="M -20 205 C 180 85, 360 220, 580 95 C 740 15, 860 125, 990 45"
            class="stroke-[#34D399] dark:stroke-[#6E95FF]"
            stroke-width="2"
          />
          <path
            d="M -20 150 C 210 35, 420 190, 640 55 C 790 -15, 880 95, 990 18"
            class="stroke-[#10B981] dark:stroke-white/35"
            stroke-width="1.2"
          />
          <circle cx="580" cy="95" r="4" class="fill-[#34D399] dark:fill-[#93B4FF]" />
          <circle cx="810" cy="56" r="3" class="fill-[#34D399] dark:fill-white/70" />
        </svg>

        <form
          class="relative z-10 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between"
          @submit.prevent="onBottomCtaSubmit"
        >
          <div class="min-w-0 flex-1">
            <h2 class="font-display text-xl font-semibold tracking-tight text-white sm:text-2xl dark:text-[#F7F8F8]">
              用我的研究课题生成同款综述
            </h2>
            <p class="mt-1.5 text-xs leading-relaxed text-emerald-100/85 sm:text-sm dark:text-[#8A8F98]">
              支持中英文核心学术库一键检索与 PRISMA 智能筛选，为每句综述提供原文溯源支持
            </p>
            <div class="mt-4 flex max-w-2xl items-center">
              <label for="landing-topic-draft" class="sr-only">输入你的研究课题</label>
              <input
                id="landing-topic-draft"
                ref="topicInputRef"
                v-model="topicDraft"
                data-test="landing-topic-input"
                type="text"
                placeholder="输入你的研究课题（如：检索增强生成 RAG 的引文忠实度）"
                class="h-11 w-full rounded-xl border border-white/25 bg-[#FAF9F6] px-4 text-sm text-[#111827] placeholder:text-[#6B7280] shadow-xs outline-none transition-colors focus:border-[#34D399] focus:bg-white dark:border-white/[0.12] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:placeholder:text-[#717784] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] dark:focus:border-[#6E95FF]/70 dark:focus:bg-[#181C23]"
              />
            </div>

            <!-- 3 枚一键填入示例课题微胶囊 -->
            <div class="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
              <span class="inline-flex items-center gap-1 text-emerald-100/80 dark:text-[#8A8F98]">
                <Sparkles :size="11" aria-hidden="true" />
                试试示例：
              </span>
              <button
                v-for="(preset, idx) in DEMO_TOPIC_PRESETS"
                :key="preset.shortLabel"
                type="button"
                :data-test="`landing-topic-preset-${idx}`"
                class="cursor-pointer rounded-full border border-white/25 bg-white/10 px-2.5 py-0.5 font-medium text-emerald-50 transition-colors hover:border-white/50 hover:bg-white/20 dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#B4BAC5] dark:hover:border-white/[0.24] dark:hover:bg-white/[0.09] dark:hover:text-[#F7F8F8]"
                @click="applyTopicPreset(preset.topic)"
              >
                {{ preset.shortLabel }}
              </button>
            </div>
          </div>

          <button
            type="submit"
            data-test="landing-bottom-cta-submit"
            class="vp-cta-sheen group relative inline-flex h-11 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-xl bg-white px-7 text-sm font-semibold text-[#0F4C3A] shadow-sm transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-[#EBFBF5] active:scale-[0.98] motion-reduce:transition-none dark:rounded-full dark:bg-[#F7F8F8] dark:text-[#08090A] dark:shadow-[0_1px_0_rgba(255,255,255,0.5),0_12px_28px_-10px_rgba(255,255,255,0.22)] dark:hover:bg-white"
          >
            <span>免费生成同款综述</span>
          </button>
        </form>
      </section>

      <!-- ==================== 学术信任条（浅色单色松石墨绿 / 深色 Linear 高级冷银白 Logo 墙） ==================== -->
      <section
        data-test="landing-trust-bar"
        aria-label="聚合数据源与引文标准"
        class="mt-16 border-y border-[#E5E7EB]/90 py-7 dark:border-white/[0.08]"
      >
        <div class="flex flex-col gap-5 lg:flex-row lg:items-center lg:gap-5">
          <div class="shrink-0 lg:border-r lg:border-[#E5E7EB] lg:pr-5 dark:lg:border-white/[0.08]">
            <p class="text-[13px] font-semibold tracking-tight text-[#111827] dark:text-[#F7F8F8]">
              信任文献数据源与检索标准
            </p>
            <p class="mt-0.5 font-mono text-[10.5px] font-medium tracking-wide text-[#4B5563] dark:text-[#8A8F98]">
              Trusted Academic Sources
            </p>
          </div>

          <ul class="flex flex-1 list-none flex-wrap items-center justify-start gap-x-4 gap-y-3.5 pl-0 lg:flex-nowrap lg:justify-between">
            <li
              v-for="source in TRUST_SOURCES"
              :key="source.id"
              :title="source.label"
              class="inline-flex items-center text-[#0F4C3A] transition-[transform,color] duration-200 ease-out hover:-translate-y-0.5 motion-reduce:transition-none dark:text-[#C9CFD9] dark:hover:text-white"
            >
              <LandingSourceLogo :brand="source.id" variant="full" />
            </li>
          </ul>
        </div>
      </section>

      <!-- ==================== 检索数据源与中文文献说明（Issue #61 P1-7） ==================== -->
      <section
        data-test="landing-sources-faq"
        aria-label="支持的文献数据库与中文文献方案"
        class="mt-10 grid gap-4 md:grid-cols-2"
      >
        <div class="rounded-2xl border border-[#E5E7EB]/90 bg-white p-5 shadow-[0_12px_32px_-12px_rgba(15,76,58,0.08)] dark:border-white/[0.08] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <p class="text-[11px] font-semibold tracking-wider text-[#0F4C3A] uppercase dark:text-[#7AA2FF]">
            ONLINE DATABASES
          </p>
          <h2 class="mt-1 text-base font-semibold text-[#111827] dark:text-[#F7F8F8]">
            当前支持直连检索哪些学术库？
          </h2>
          <p class="mt-2 text-xs leading-6 text-[#4B5563] dark:text-[#8A8F98]">
            系统当前直接对接 <strong class="text-[#111827] dark:text-[#E5E7EB]">arXiv</strong>（计算机/物理/交叉学科预印本）、<strong class="text-[#111827] dark:text-[#E5E7EB]">PubMed</strong>（生物医学核心库）、<strong class="text-[#111827] dark:text-[#E5E7EB]">OpenAlex</strong>（全球开放学术索引，收录部分中文期刊元数据）与 <strong class="text-[#111827] dark:text-[#E5E7EB]">Semantic Scholar</strong>，并由 Crossref + OpenAlex 自动完成 DOI 引文核验。
          </p>
        </div>

        <div class="rounded-2xl border border-[#E5E7EB]/90 bg-white p-5 shadow-[0_12px_32px_-12px_rgba(15,76,58,0.08)] dark:border-white/[0.08] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <p class="text-[11px] font-semibold tracking-wider text-[#0F4C3A] uppercase dark:text-[#7AA2FF]">
            CNKI &amp; CHINESE LITERATURE
          </p>
          <h2 class="mt-1 text-base font-semibold text-[#111827] dark:text-[#F7F8F8]">
            能否检索知网 / 万方等中文文献？
          </h2>
          <p class="mt-2 text-xs leading-6 text-[#4B5563] dark:text-[#8A8F98]">
            已支持自带 <strong class="text-[#111827] dark:text-[#E5E7EB]">万方 App Key（BYOK）</strong>直连检索中文期刊、学位与会议论文；知网（CNKI）/ 维普等还支持导出 <strong class="text-[#111827] dark:text-[#E5E7EB]">BibTeX / RIS / NoteExpress (.net)</strong>（自动识别 GB18030 / UTF-8）导入个人引用库，或上传 <strong class="text-[#111827] dark:text-[#E5E7EB]">中文 PDF 全文</strong>至知识库，同样支持句级溯源与 GB/T 7714-2025 导出。
          </p>
        </div>
      </section>
    </main>

    <!-- 极简页脚 -->
    <footer class="relative z-10 border-t border-[#E5E7EB]/80 py-6 dark:border-white/[0.08]">
      <div class="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-3 px-4 text-xs text-[#6B7280] sm:px-6 dark:text-[#8A8F98]">
        <div class="flex items-center gap-2">
          <img src="/logo.svg" alt="" aria-hidden="true" class="size-5" />
          <span>VeriPaper · 证据驱动的文献综述工作台</span>
        </div>
        <div class="flex flex-wrap items-center gap-4">
          <RouterLink
            to="/#stage-manuscript"
            data-test="landing-footer-demo"
            class="hover:text-[#111827] dark:hover:text-[#F7F8F8]"
            @click="jumpToManuscript(true)"
          >
            示例报告
          </RouterLink>
          <RouterLink
            to="/privacy"
            data-test="landing-footer-privacy"
            class="hover:text-[#111827] dark:hover:text-[#F7F8F8]"
          >
            隐私政策
          </RouterLink>
          <RouterLink
            to="/terms"
            data-test="landing-footer-terms"
            class="hover:text-[#111827] dark:hover:text-[#F7F8F8]"
          >
            用户协议
          </RouterLink>
          <a
            :href="SUPPORT_EMAIL_HREF"
            data-test="landing-footer-support"
            class="hover:text-[#111827] dark:hover:text-[#F7F8F8]"
            :aria-label="`联系支持邮箱 ${SUPPORT_EMAIL}`"
          >
            联系支持
          </a>
          <a
            :href="GITHUB_REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 hover:text-[#111827] dark:hover:text-[#F7F8F8]"
          >
            <Github :size="13" aria-hidden="true" />
            <span>GitHub</span>
          </a>
          <RouterLink :to="{ name: 'login' }" class="hover:text-[#111827] dark:hover:text-[#F7F8F8]">
            登录账号
          </RouterLink>
          <RouterLink :to="{ name: 'register' }" class="hover:text-[#111827] dark:hover:text-[#F7F8F8]">
            免费注册
          </RouterLink>
          <span
            data-test="landing-footer-version"
            class="tabular-nums opacity-70"
            title="构建版本 · 提交 SHA"
          >
            {{ APP_VERSION_LABEL }}
          </span>
        </div>
      </div>
    </footer>

    <!-- 10 秒溯源导览底部浮空控制胶囊（仅运行中展示，滚动或点击页面即交还控制权） -->
    <Transition name="vp-fade-micro">
      <div
        v-if="tourActive"
        data-test="landing-tour-pill"
        role="status"
        aria-live="polite"
        class="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-full border border-[#10B981]/35 bg-white/95 px-4 py-2 text-xs text-[#111827] shadow-[0_18px_42px_-12px_rgba(15,76,58,0.28)] backdrop-blur-sm dark:border-white/[0.14] dark:bg-[#14171C]/95 dark:text-[#F7F8F8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_20px_48px_-12px_rgba(0,0,0,0.9)]"
      >
        <span class="inline-flex size-2 shrink-0 rounded-full bg-[#10B981] dark:bg-[#6E95FF]" aria-hidden="true" />
        <div class="min-w-0">
          <p class="truncate font-semibold text-[#0F4C3A] dark:text-[#F7F8F8]">
            {{ currentTourStep.label }}
          </p>
          <div class="mt-1 flex items-center gap-1" aria-hidden="true">
            <span
              v-for="(_, idx) in TOUR_STEPS"
              :key="idx"
              class="h-1 w-6 rounded-full transition-colors"
              :class="idx <= tourStepIndex ? 'bg-[#10B981] dark:bg-[#6E95FF]' : 'bg-[#E5E7EB] dark:bg-white/[0.12]'"
            />
            <span class="ml-1.5 hidden text-[10px] text-[#6B7280] sm:inline dark:text-[#8A8F98]">
              滚轮或点击任意处即刻接管
            </span>
          </div>
        </div>
        <button
          type="button"
          data-test="landing-tour-stop"
          aria-label="结束溯源导览"
          class="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[#6B7280] transition-colors hover:bg-black/5 hover:text-[#111827] dark:text-[#8A8F98] dark:hover:bg-white/[0.08] dark:hover:text-[#F7F8F8]"
          @click="stopTour"
        >
          <X :size="13" aria-hidden="true" />
        </button>
      </div>
    </Transition>
  </div>
</template>

<style>
.vp-paper-grid {
  background-image: radial-gradient(rgba(15, 76, 58, 0.085) 1px, transparent 1px);
  background-size: 24px 24px;
}

.dark .vp-paper-grid {
  background-image: radial-gradient(rgba(255, 255, 255, 0.055) 1px, transparent 1px);
}

/* 方案 A：显影点阵微光（浅色翠绿点阵 / 深色 Linear 冷银白+靛蓝精密微点阵） */
.vp-cursor-spotlight::before,
.vp-cursor-spotlight::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: var(--vp-mo, 0);
}

.vp-cursor-spotlight::before {
  background-image: radial-gradient(rgba(16, 185, 129, 0.52) 1.35px, transparent 1.35px);
  background-size: 24px 24px;
  -webkit-mask-image: radial-gradient(
    310px circle at var(--vp-mx, -999px) var(--vp-my, -999px),
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 0.48) 46%,
    transparent 100%
  );
  mask-image: radial-gradient(
    310px circle at var(--vp-mx, -999px) var(--vp-my, -999px),
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 0.48) 46%,
    transparent 100%
  );
}

.vp-cursor-spotlight::after {
  background: radial-gradient(
    340px circle at var(--vp-mx, -999px) var(--vp-my, -999px),
    rgba(16, 185, 129, 0.075) 0%,
    rgba(16, 185, 129, 0.025) 45%,
    transparent 74%
  );
}

.dark .vp-cursor-spotlight::before {
  background-image: radial-gradient(rgba(186, 208, 255, 0.56) 1.3px, transparent 1.3px);
}

.dark .vp-cursor-spotlight::after {
  background: radial-gradient(
    360px circle at var(--vp-mx, -999px) var(--vp-my, -999px),
    rgba(110, 149, 255, 0.13) 0%,
    rgba(255, 255, 255, 0.032) 44%,
    transparent 74%
  );
}

/* 底部收尾卡内跟随微光（浅色翡翠极光 / 深色 Linear 靛蓝金属反光） */
.vp-cta-aurora {
  opacity: var(--cta-mo, 0);
  background: radial-gradient(
    320px circle at var(--cta-mx, 50%) var(--cta-my, 50%),
    rgba(52, 211, 153, 0.25) 0%,
    rgba(16, 185, 129, 0.09) 46%,
    transparent 72%
  );
  transition: opacity 260ms ease-out;
}

.dark .vp-cta-aurora {
  background: radial-gradient(
    340px circle at var(--cta-mx, 50%) var(--cta-my, 50%),
    rgba(110, 149, 255, 0.22) 0%,
    rgba(255, 255, 255, 0.055) 44%,
    transparent 72%
  );
}

.vp-hero-spotlight {
  background: radial-gradient(
    ellipse 64% 58% at 50% 18%,
    rgba(16, 185, 129, 0.075) 0%,
    rgba(15, 76, 58, 0.03) 45%,
    transparent 76%
  );
}

.dark .vp-hero-spotlight {
  background: radial-gradient(
    ellipse 68% 54% at 50% 4%,
    rgba(110, 149, 255, 0.105) 0%,
    rgba(255, 255, 255, 0.035) 38%,
    transparent 74%
  );
}

.vp-cta-sheen::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(
    112deg,
    transparent 20%,
    rgba(255, 255, 255, 0.24) 48%,
    transparent 72%
  );
  transform: translate3d(-125%, 0, 0);
  pointer-events: none;
}

.vp-cta-sheen:hover::after {
  transform: translate3d(125%, 0, 0);
  transition: transform 560ms cubic-bezier(0.22, 1, 0.36, 1);
}

@media (prefers-reduced-motion: reduce), (hover: none) {
  .vp-cursor-spotlight,
  .vp-cta-aurora {
    display: none;
  }
}

/* 迷你鼠标滚轮光点柔和向下呼吸动画 */
.vp-scroll-wheel-dot {
  animation: vp-wheel-bob 2.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@keyframes vp-wheel-bob {
  0%,
  100% {
    transform: translateY(0);
    opacity: 0.95;
  }
  55% {
    transform: translateY(5px);
    opacity: 0.35;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vp-cta-sheen::after {
    display: none;
  }
  .vp-scroll-wheel-dot {
    animation: none;
    transform: translateY(2px);
  }
}

/* 开关灯光圈波纹（Circular Lamp Reveal）：仅在落地页主动触发主题切换期间挂到 html，零副作用 */
html[data-vp-theme-transition] *,
html[data-vp-theme-transition] *::before,
html[data-vp-theme-transition] *::after {
  transition-duration: 0s !important;
}

html[data-vp-theme-transition]::view-transition-old(root),
html[data-vp-theme-transition]::view-transition-new(root) {
  animation: none;
  mix-blend-mode: normal;
}

html[data-vp-theme-transition="to-light"]::view-transition-old(root) {
  z-index: 1;
}

html[data-vp-theme-transition="to-light"]::view-transition-new(root) {
  z-index: 9999;
}

html[data-vp-theme-transition="to-dark"]::view-transition-new(root) {
  z-index: 1;
}

html[data-vp-theme-transition="to-dark"]::view-transition-old(root) {
  z-index: 9999;
}
</style>
