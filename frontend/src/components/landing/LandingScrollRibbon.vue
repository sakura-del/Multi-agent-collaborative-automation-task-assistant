<script setup lang="ts">
/**
 * 贯穿首屏原文卡至三幕舞台的实测卡片接榫 S 形流光丝带：
 * 1. 使用 ResizeObserver 实时测量真实卡片 DOM 边界，按 1:1 像素坐标系将每段光纤严丝合缝连接：
 *    首屏微倾原文卡底边 → 01 漏斗卡顶边 / 底边 → 02 提取矩阵顶边 / 底边 → 03 综述稿纸顶边收口，
 *    彻底消除凭空断头线；
 * 2. 使用 useScroll + useSpring + useMotionValueEvent 同步到普通 Vue ref<number>，
 *    严禁直接将 MotionValue 绑定至原生 SVG 属性；
 * 3. 在非 reduced-motion 下，依据 SVGPathElement.getPointAtLength 驱动领航光珠沿实测管道推进。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from "vue";
import { useMotionValueEvent, useScroll, useSpring } from "motion-v";

import { useLandingMotion } from "./useLandingMotion";

const props = defineProps<{
  containerEl: HTMLElement | null;
}>();

interface RibbonPoint {
  x: number;
  y: number;
}

const { reduced } = useLandingMotion();
const targetRef = toRef(props, "containerEl");
const mainPathEl = ref<SVGPathElement | null>(null);

const box = ref({ width: 1120, height: 2400 });
const anchorPoints = ref<RibbonPoint[]>([
  { x: 760, y: 540 },
  { x: 390, y: 720 },
  { x: 390, y: 1020 },
  { x: 560, y: 1240 },
  { x: 560, y: 1620 },
  { x: 340, y: 1860 },
]);
const pathData = ref(
  "M 760 540 C 760 638, 390 634, 390 720 L 390 1020 C 390 1138, 560 1122, 560 1240 L 560 1620 C 560 1748, 340 1732, 340 1860",
);

const pathProgress = ref(0.16);
const tipPoint = ref<RibbonPoint>({ x: 760, y: 540 });

const { scrollYProgress } = useScroll(() => ({
  target: targetRef.value,
  offset: ["start 12%", "end 88%"],
}));

const smoothProgress = useSpring(scrollYProgress, {
  stiffness: 115,
  damping: 24,
  mass: 0.55,
});

function updateTip(progress: number) {
  const path = mainPathEl.value;
  if (!path || typeof path.getTotalLength !== "function" || typeof path.getPointAtLength !== "function") {
    const last = anchorPoints.value[anchorPoints.value.length - 1] ?? { x: 340, y: 1860 };
    tipPoint.value = last;
    return;
  }
  const total = path.getTotalLength();
  if (!Number.isFinite(total) || total <= 0) return;
  const pt = path.getPointAtLength(total * progress);
  tipPoint.value = { x: pt.x, y: pt.y };
}

useMotionValueEvent(smoothProgress, "change", (latest) => {
  if (reduced.value) {
    pathProgress.value = 1;
    updateTip(1);
    return;
  }
  const clamped = Math.min(1, Math.max(0.12, Number.isFinite(latest) ? latest : 0.16));
  pathProgress.value = clamped;
  updateTip(clamped);
});

const effectiveProgress = computed(() => (reduced.value ? 1 : pathProgress.value));

function buildPathFromDom() {
  const container = targetRef.value;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  const width = Math.max(320, Math.round(rect.width));
  const height = Math.max(1200, Math.round(container.scrollHeight || rect.height));
  box.value = { width, height };

  const measureBox = (selector: string) => {
    const el = container.querySelector<HTMLElement>(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      left: r.left - rect.left,
      right: r.right - rect.left,
      top: r.top - rect.top,
      bottom: r.bottom - rect.top,
      width: r.width,
      height: r.height,
      centerX: r.left - rect.left + r.width * 0.5,
    };
  };

  const heroBox = measureBox('[data-test="hero-source-card"]');
  const funnelBox = measureBox('[data-test="prisma-funnel-card"]');
  const matrixBox = measureBox('[data-test="matrix-table-card"]') ?? measureBox("#stage-matrix");
  const reportBox = measureBox('[data-test="demo-panel-report"]') ?? measureBox("#stage-manuscript");

  // 起点 S0：补偿微倾 2° 卡片外接框高度差，严丝合缝嵌入首屏微倾原文卡底边背面（悬停微浮也不脱节）
  const s0: RibbonPoint = heroBox
    ? { x: Math.round(heroBox.left + heroBox.width * 0.48), y: Math.round(heroBox.bottom - 10) }
    : { x: Math.round(width * 0.68), y: Math.round(height * 0.2) };

  // 01 漏斗卡顶边注入 & 底边流出
  const p1In: RibbonPoint = funnelBox
    ? { x: Math.round(funnelBox.centerX), y: Math.round(funnelBox.top) }
    : { x: Math.round(width * 0.35), y: Math.round(s0.y + 170) };
  const p1Out: RibbonPoint = funnelBox
    ? { x: Math.round(funnelBox.centerX), y: Math.round(funnelBox.bottom) }
    : { x: p1In.x, y: p1In.y + 290 };

  // 02 提取矩阵顶边注入 & 底边流出
  const p2In: RibbonPoint = matrixBox
    ? { x: Math.round(matrixBox.centerX), y: Math.round(matrixBox.top) }
    : { x: Math.round(width * 0.5), y: p1Out.y + 180 };
  const p2Out: RibbonPoint = matrixBox
    ? { x: Math.round(matrixBox.centerX), y: Math.round(matrixBox.bottom) }
    : { x: p2In.x, y: p2In.y + 380 };

  // 03 综述稿纸顶边精准收口（不再拖出悬空尾巴）
  const p3In: RibbonPoint = reportBox
    ? { x: Math.round(reportBox.centerX), y: Math.round(reportBox.top) }
    : { x: Math.round(width * 0.32), y: p2Out.y + 180 };

  // 实体卡片边缘接榫微光锚点（全部落在真实卡片外沿，零悬空）
  anchorPoints.value = [s0, p1In, p1Out, p2In, p2Out, p3In];

  const dy01 = Math.max(48, p1In.y - s0.y);
  const dy12 = Math.max(48, p2In.y - p1Out.y);
  const dy23 = Math.max(48, p3In.y - p2Out.y);

  // 每段采用垂直切线进出（C x1 y1+0.55dy, x2 y2-0.48dy, x2 y2），自然绕开各章左侧眉标并垂直扎入卡片边缘
  pathData.value = [
    `M ${s0.x} ${s0.y}`,
    `C ${s0.x} ${Math.round(s0.y + dy01 * 0.56)}, ${p1In.x} ${Math.round(p1In.y - dy01 * 0.46)}, ${p1In.x} ${p1In.y}`,
    `L ${p1Out.x} ${p1Out.y}`,
    `C ${p1Out.x} ${Math.round(p1Out.y + dy12 * 0.54)}, ${p2In.x} ${Math.round(p2In.y - dy12 * 0.48)}, ${p2In.x} ${p2In.y}`,
    `L ${p2Out.x} ${p2Out.y}`,
    `C ${p2Out.x} ${Math.round(p2Out.y + dy23 * 0.56)}, ${p3In.x} ${Math.round(p3In.y - dy23 * 0.46)}, ${p3In.x} ${p3In.y}`,
  ].join(" ");

  void nextTick(() => {
    updateTip(effectiveProgress.value);
  });
}

let resizeObserver: ResizeObserver | null = null;
let recalcTimer: ReturnType<typeof setTimeout> | null = null;

function observeContainer(el: HTMLElement | null) {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (!el) return;
  buildPathFromDom();
  if (typeof window !== "undefined" && typeof window.ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      buildPathFromDom();
    });
    resizeObserver.observe(el);
  }
}

watch(
  targetRef,
  (el) => {
    observeContainer(el);
  },
  { immediate: true },
);

onMounted(() => {
  buildPathFromDom();
  // 首屏微倾卡入场弹簧落定后再校准一次实测接榫锚点，避免入场位移残差
  recalcTimer = setTimeout(() => {
    buildPathFromDom();
    recalcTimer = null;
  }, 650);
  if (typeof window !== "undefined") {
    window.addEventListener("resize", buildPathFromDom, { passive: true });
  }
});

onBeforeUnmount(() => {
  if (recalcTimer !== null) {
    clearTimeout(recalcTimer);
    recalcTimer = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("resize", buildPathFromDom);
  }
});
</script>

<template>
  <div
    data-test="landing-scroll-ribbon"
    aria-hidden="true"
    class="vp-ribbon-wrap pointer-events-none absolute inset-0 z-0 hidden overflow-hidden lg:block"
  >
    <svg
      :viewBox="`0 0 ${box.width} ${box.height}`"
      fill="none"
      class="h-full w-full"
    >
      <defs>
        <linearGradient id="vp-ribbon-grad" x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" style="stop-color: var(--vp-ribbon-start)" />
          <stop offset="50%" style="stop-color: var(--vp-ribbon-mid)" />
          <stop offset="100%" style="stop-color: var(--vp-ribbon-end)" />
        </linearGradient>
      </defs>

      <!-- 底层常驻极淡导轨（完整勾勒实体卡片间的连接拓扑） -->
      <path
        :d="pathData"
        class="stroke-[#0F4C3A]/14 dark:stroke-white/[0.09]"
        stroke-width="1.75"
        stroke-linecap="round"
      />

      <!-- 随滚动生长的柔和外晕（浅色翠绿 / 深色冷靛蓝光纤） -->
      <path
        :d="pathData"
        class="stroke-[#10B981]/16 dark:stroke-[#6E95FF]/16"
        stroke-width="12"
        stroke-linecap="round"
        pathLength="1"
        stroke-dasharray="1"
        :stroke-dashoffset="1 - effectiveProgress"
      />

      <!-- 随滚动生长的主流光丝带 -->
      <path
        ref="mainPathEl"
        :d="pathData"
        stroke="url(#vp-ribbon-grad)"
        stroke-width="2.5"
        stroke-linecap="round"
        pathLength="1"
        stroke-dasharray="1"
        :stroke-dashoffset="1 - effectiveProgress"
      />

      <!-- 实体卡片边缘接榫微光节点（全部贴附于卡片边界，1:1 像素正圆不变形） -->
      <g v-for="(pt, idx) in anchorPoints" :key="idx">
        <circle :cx="pt.x" :cy="pt.y" r="8" class="fill-[#10B981]/14 dark:fill-[#6E95FF]/18" />
        <circle :cx="pt.x" :cy="pt.y" r="3.8" class="fill-[#10B981] dark:fill-[#7AA2FF]" />
      </g>

      <!-- 丝带生长前端领航能量光珠 -->
      <g v-if="!reduced">
        <circle :cx="tipPoint.x" :cy="tipPoint.y" r="12" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/24" />
        <circle
          :cx="tipPoint.x"
          :cy="tipPoint.y"
          r="5"
          class="fill-[#34D399] stroke-white stroke-[1.5] dark:fill-[#B8D0FF] dark:stroke-[#08090A]"
        />
      </g>
    </svg>
  </div>
</template>

<style>
.vp-ribbon-wrap {
  --vp-ribbon-start: #34d399;
  --vp-ribbon-mid: #10b981;
  --vp-ribbon-end: #0f4c3a;
}

.dark .vp-ribbon-wrap {
  --vp-ribbon-start: #b8d0ff;
  --vp-ribbon-mid: #6e95ff;
  --vp-ribbon-end: #4c75f2;
}
</style>
