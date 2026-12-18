<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { useIntersectionObserver } from "@vueuse/core";
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Quote,
  ShieldCheck,
  X,
} from "lucide-vue-next";
import { Motion } from "motion-v";

import { trackEvent } from "@/api/growth";
import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import { Button } from "@/components/ui/button";
import type { AppLocale } from "@/i18n";
import { toastInfo } from "@/lib/toast";
import { decorateCitationMarkers } from "@/utils/citation-quality";

import {
  getLandingDemoData,
  type DemoCslStyle,
} from "./landing-demo-data";
import { LANDING_SPRING, useLandingMotion } from "./useLandingMotion";

const { t, locale } = useI18n();
const demoData = computed(() => getLandingDemoData(locale.value as AppLocale));
const demoCitations = computed(() => demoData.value.citations);
const demoCslOptions = computed(() => demoData.value.cslOptions);
const demoFullReport = computed(() => demoData.value.fullReport);

const props = withDefaults(
  defineProps<{
    activeCitationIndex?: number;
    expanded?: boolean;
    cslStyle?: DemoCslStyle;
  }>(),
  {
    activeCitationIndex: 1,
    expanded: false,
    cslStyle: undefined,
  },
);

const emit = defineEmits<{
  (event: "update:activeCitationIndex", value: number): void;
  (event: "update:expanded", value: boolean): void;
  (event: "update:cslStyle", value: DemoCslStyle): void;
  (event: "start"): void;
}>();

const route = useRoute();
const { reduced, skipEntranceMotion } = useLandingMotion();

const stageEl = ref<HTMLElement | null>(null);
const gridEl = ref<HTMLElement | null>(null);
const paperEl = ref<HTMLElement | null>(null);
const verifierCardEl = ref<HTMLElement | null>(null);

const localCsl = ref<DemoCslStyle>(
  props.cslStyle ?? (locale.value === "en" ? "apa" : "gbt7714"),
);
const selectedCsl = computed<DemoCslStyle>({
  get: () => props.cslStyle ?? localCsl.value,
  set: (value: DemoCslStyle) => {
    localCsl.value = value;
    emit("update:cslStyle", value);
  },
});

watch(
  () => locale.value,
  (nextLocale) => {
    selectedCsl.value = nextLocale === "en" ? "apa" : "gbt7714";
  },
);

const exportNotice = ref(false);
const copied = ref(false);
const quotePulseKey = ref(0);
const arcSweepOffset = ref(0);

// 实时 DOM 坐标追踪光弧几何状态
const arcReady = ref(false);
const arcBox = ref({ w: 1120, h: 640 });
const arcCoords = ref({ x1: 620, y1: 240, x2: 675, y2: 72 });
const arcPath = ref("M 620 240 C 655 240, 645 72, 675 72");

let sweepFrame: number | null = null;
let recalcFrame: number | null = null;
let expandRecalcTimer: ReturnType<typeof setTimeout> | null = null;
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let resizeObserver: ResizeObserver | null = null;
let demoTracked = false;

const activeCitationIndex = computed({
  get: () => props.activeCitationIndex,
  set: (value: number) => emit("update:activeCitationIndex", value),
});

const isExpanded = computed({
  get: () => props.expanded,
  set: (value: boolean) => emit("update:expanded", value),
});

const activeCitation = computed(
  () => demoCitations.value.find((item) => item.index === activeCitationIndex.value) ?? demoCitations.value[0],
);

const currentCslLabel = computed(
  () => demoCslOptions.value.find((item) => item.value === selectedCsl.value)?.label ?? "GB/T 7714-2025",
);

const verificationCounts = computed(() => demoFullReport.value.verification);
const verificationTotal = computed(() => {
  const v = verificationCounts.value;
  return v.verified + v.partial + v.dubious + v.unverified;
});
const verificationTitle = computed(() => {
  const v = verificationCounts.value;
  return t("public.landing.manuscript.verificationTitle", {
    total: verificationTotal.value,
    verified: v.verified,
    partial: v.partial,
    dubious: v.dubious,
    unverified: v.unverified,
  });
});
// 示范稿只展示 2 条节选题录，需显式区分「引文条数」与「PRISMA 纳入文献篇数」两种口径（Issue #213）
const referencesScopeNote = computed(() =>
  t("public.landing.manuscript.referencesScopeNote", {
    shown: demoCitations.value.length,
    total: verificationTotal.value,
    verified: verificationCounts.value.verified,
    partial: verificationCounts.value.partial,
    included: demoFullReport.value.includedCount,
  }),
);

const previewSections = computed(() => demoFullReport.value.sections.slice(0, 2));
const hiddenSections = computed(() => demoFullReport.value.sections.slice(2));
const collapsedTeaser = computed(() => hiddenSections.value[0]?.paragraphs[0] ?? "");

const REPORT_CITATION_RE = /(?<!E)\[(\d+)\]/g;

function renderReportParagraph(paragraph: string): string {
  const current = activeCitationIndex.value;
  const withMarkers = paragraph.replace(REPORT_CITATION_RE, (match, rawIndex: string) => {
    const idx = Number(rawIndex);
    const isActive = idx === current;
    const stateClass = isActive
      ? "bg-[#0F4C3A] text-white shadow-[0_0_14px_rgba(16,185,129,0.5)] dark:bg-[#5B8AF5] dark:text-[#08090A] dark:shadow-[0_0_14px_rgba(110,149,255,0.5)]"
      : "bg-[#EBFBF5] text-[#0F4C3A] hover:bg-[#10B981]/20 dark:bg-[#5B8AF5]/16 dark:text-[#A5C0FF] dark:hover:bg-[#5B8AF5]/28";
    return `<button type="button" class="citation-marker mx-0.5 inline-flex cursor-pointer items-center rounded px-1 py-0.2 align-baseline font-sans text-xs font-semibold transition-colors ${stateClass}" data-cite="${rawIndex}" aria-pressed="${isActive}">${match}</button>`;
  });
  return decorateCitationMarkers(withMarkers);
}

function selectCitation(index: number) {
  if (!Number.isFinite(index) || index <= 0) return;
  activeCitationIndex.value = index;
}

function onReportParagraphClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const marker = target?.closest<HTMLElement>("[data-cite]");
  if (!marker) return;
  selectCitation(Number(marker.dataset.cite));
}

function onReportParagraphHover(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const marker = target?.closest<HTMLElement>("[data-cite]");
  if (!marker) return;
  selectCitation(Number(marker.dataset.cite));
}

/** 实时读取当前正文角标与右侧原文浮卡 DOM 坐标，精准计算跨栏贝塞尔牵引光弧 */
function recalculateArc() {
  const grid = gridEl.value;
  const paper = paperEl.value;
  const card = verifierCardEl.value;
  if (!grid || !paper || !card) return;

  const gridRect = grid.getBoundingClientRect();
  if (gridRect.width < 880 || gridRect.height <= 0) {
    arcReady.value = false;
    return;
  }

  // 优先定位正文中可见的 button[data-cite]，折叠态找不到时回退到底部快捷角标
  const inlineCandidates = Array.from(
    paper.querySelectorAll<HTMLElement>(`button[data-cite="${activeCitationIndex.value}"]`),
  ).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });

  const fallbackMarker = paper.querySelector<HTMLElement>(
    `[data-test="citation-marker-${activeCitationIndex.value}"]`,
  );
  const startEl = inlineCandidates[0] ?? fallbackMarker;
  if (!startEl) {
    arcReady.value = false;
    return;
  }

  const startRect = startEl.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  if (startRect.width <= 0 || cardRect.width <= 0) {
    arcReady.value = false;
    return;
  }

  const x1 = Math.round(startRect.right - gridRect.left + 4);
  const y1 = Math.round(startRect.top - gridRect.top + startRect.height * 0.5);
  const x2 = Math.round(cardRect.left - gridRect.left + 2);
  const y2 = Math.round(cardRect.top - gridRect.top + Math.min(72, cardRect.height * 0.28));

  const dx = Math.max(48, Math.abs(x2 - x1));
  const c1x = Math.round(x1 + dx * 0.52);
  const c2x = Math.round(x2 - dx * 0.42);

  arcBox.value = { w: Math.round(gridRect.width), h: Math.round(gridRect.height) };
  arcCoords.value = { x1, y1, x2, y2 };
  arcPath.value = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
  arcReady.value = true;
}

function scheduleRecalculateArc() {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    recalculateArc();
    return;
  }
  if (recalcFrame !== null) return;
  recalcFrame = requestAnimationFrame(() => {
    recalcFrame = null;
    recalculateArc();
  });
}

async function copyCitationText() {
  const text = activeCitation.value.formatted[selectedCsl.value];
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  } catch {
    // 忽略无剪贴板权限环境异常，仍给出视觉反馈
  }
  copied.value = true;
  if (copyTimer !== null) {
    clearTimeout(copyTimer);
  }
  copyTimer = setTimeout(() => {
    copied.value = false;
    copyTimer = null;
  }, 1800);
}

function triggerExportHint() {
  exportNotice.value = true;
  toastInfo(t("public.landing.manuscript.exportToast"));
}

function trackDemoViewOnce() {
  if (demoTracked) return;
  demoTracked = true;
  trackEvent("demo_view");
}

/** 切换激活角标时刷新光弧起点并触发一次 260ms 流光扫掠与荧光重刷 */
watch(activeCitationIndex, () => {
  void nextTick(() => {
    recalculateArc();
  });
  if (reduced.value || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    arcSweepOffset.value = 0;
    return;
  }
  quotePulseKey.value += 1;
  if (sweepFrame !== null) {
    cancelAnimationFrame(sweepFrame);
  }
  arcSweepOffset.value = 1;
  sweepFrame = requestAnimationFrame(() => {
    arcSweepOffset.value = 0;
    sweepFrame = null;
  });
});

watch(isExpanded, () => {
  void nextTick(() => {
    recalculateArc();
  });
  if (expandRecalcTimer !== null) {
    clearTimeout(expandRecalcTimer);
  }
  expandRecalcTimer = setTimeout(() => {
    recalculateArc();
    expandRecalcTimer = null;
  }, 260);
});

onMounted(() => {
  if (route.hash === "#stage-manuscript") {
    isExpanded.value = true;
    trackDemoViewOnce();
  }
  void nextTick(() => {
    recalculateArc();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("scroll", scheduleRecalculateArc, { passive: true });
    window.addEventListener("resize", scheduleRecalculateArc, { passive: true });
    if (typeof window.ResizeObserver === "function" && gridEl.value) {
      resizeObserver = new ResizeObserver(() => {
        scheduleRecalculateArc();
      });
      resizeObserver.observe(gridEl.value);
    }
  }
});

if (typeof window !== "undefined" && typeof window.IntersectionObserver === "function") {
  useIntersectionObserver(
    stageEl,
    ([entry]) => {
      if (entry?.isIntersecting) {
        trackDemoViewOnce();
        scheduleRecalculateArc();
      }
    },
    { threshold: 0.15 },
  );
}

watch(
  () => route.hash,
  (hash) => {
    if (hash === "#stage-manuscript") {
      isExpanded.value = true;
      trackDemoViewOnce();
    }
  },
);

onBeforeUnmount(() => {
  if (sweepFrame !== null && typeof window !== "undefined") {
    cancelAnimationFrame(sweepFrame);
    sweepFrame = null;
  }
  if (recalcFrame !== null && typeof window !== "undefined") {
    cancelAnimationFrame(recalcFrame);
    recalcFrame = null;
  }
  if (expandRecalcTimer !== null) {
    clearTimeout(expandRecalcTimer);
    expandRecalcTimer = null;
  }
  if (copyTimer !== null) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("scroll", scheduleRecalculateArc);
    window.removeEventListener("resize", scheduleRecalculateArc);
  }
});
</script>

<template>
  <section
    id="stage-manuscript"
    ref="stageEl"
    data-test="stage-manuscript"
    aria-labelledby="stage-manuscript-heading"
    class="relative z-10 scroll-mt-20"
  >
    <!-- 章节眉标（双语学术副标） -->
    <div class="mb-6">
      <p class="font-mono text-[10px] font-semibold tracking-[0.16em] text-[#0F4C3A]/75 uppercase dark:text-[#8A8F98]">
        {{ t("public.landing.manuscript.eyebrow") }}
      </p>
      <div class="mt-1 flex flex-wrap items-center gap-2.5">
        <h2
          id="stage-manuscript-heading"
          class="font-display text-xl font-semibold tracking-tight text-[#111827] tabular-nums sm:text-2xl dark:text-[#F7F8F8]"
        >
          {{ t("public.landing.manuscript.title") }}
        </h2>
        <span
          class="inline-flex items-center rounded-full border border-[#10B981]/30 bg-[#EBFBF5] px-2.5 py-0.5 text-xs font-semibold text-[#0F4C3A] dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/12 dark:text-[#A5C0FF]"
        >
          {{ t("public.landing.manuscript.heading") }}
        </span>
      </div>
    </div>

    <!-- 双栏错层架构 + 跨栏实时 DOM 坐标追踪光弧 -->
    <Motion
      as="div"
      :initial="skipEntranceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }"
      :while-in-view="{ opacity: 1, y: 0 }"
      :in-view-options="{ once: true, amount: 0.12 }"
      :transition="skipEntranceMotion ? { duration: 0 } : LANDING_SPRING"
    >
      <div
        ref="gridEl"
        class="relative grid gap-6 lg:grid-cols-[1.38fr_1fr] lg:items-start"
      >
        <!-- 顶层跨栏实时 DOM 坐标贝塞尔牵引光弧（浅色翠绿 / 深色冷靛蓝光纤） -->
        <svg
          v-if="arcReady"
          data-test="manuscript-live-arc"
          aria-hidden="true"
          :viewBox="`0 0 ${arcBox.w} ${arcBox.h}`"
          fill="none"
          class="pointer-events-none absolute inset-0 z-20 hidden h-full w-full overflow-visible lg:block"
        >
          <path
            :d="arcPath"
            class="stroke-[#10B981]/18 dark:stroke-[#6E95FF]/22"
            stroke-width="7"
            stroke-linecap="round"
          />
          <path
            :d="arcPath"
            class="stroke-[#10B981] transition-[stroke-dashoffset] duration-250 ease-out motion-reduce:transition-none dark:stroke-[#6E95FF]"
            stroke-width="2"
            stroke-linecap="round"
            pathLength="1"
            stroke-dasharray="1"
            :stroke-dashoffset="reduced ? 0 : arcSweepOffset"
          />
          <circle :cx="arcCoords.x1" :cy="arcCoords.y1" r="6.5" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/22" />
          <circle :cx="arcCoords.x1" :cy="arcCoords.y1" r="3.2" class="fill-[#10B981] dark:fill-[#6E95FF]" />
          <circle :cx="arcCoords.x2" :cy="arcCoords.y2" r="6.5" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/22" />
          <circle :cx="arcCoords.x2" :cy="arcCoords.y2" r="3.5" class="fill-[#0F4C3A] dark:fill-[#A5C0FF]" />
        </svg>

        <!-- 左栏：学术期刊稿纸风 RAG 综述稿纸卡（深色为 Linear 曜石黑文档卡） -->
        <article
          ref="paperEl"
          data-test="demo-panel-report"
          class="relative z-10 rounded-2xl border border-[#E5E7EB]/90 bg-white p-5 shadow-[0_14px_34px_-14px_rgba(15,76,58,0.12),0_2px_6px_-1px_rgba(17,24,39,0.04)] sm:p-7 lg:pr-10 dark:border-white/[0.09] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_50px_-20px_rgba(0,0,0,0.88)]"
        >
          <!-- 学术期刊双细线刊头印记 -->
          <div class="mb-4 border-b-2 border-double border-[#0F4C3A]/20 pb-2.5 dark:border-white/[0.12]">
            <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tracking-[0.14em] text-[#6B7280] uppercase dark:text-[#8A8F98]">
              <span>{{ t("public.landing.manuscript.headerBadge") }}</span>
              <span class="tabular-nums">{{ t("public.landing.manuscript.headerPageDuration", { duration: demoFullReport.durationText }) }}</span>
            </div>
          </div>

          <!-- 任务元数据小字 -->
          <div class="flex flex-wrap items-center gap-2 text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
            <span class="inline-flex items-center gap-1 rounded-md bg-[#EBFBF5] px-2 py-0.5 font-semibold text-[#0F4C3A] dark:border dark:border-[#6E95FF]/28 dark:bg-[#5B8AF5]/12 dark:text-[#A5C0FF]">
              <FileText :size="11" aria-hidden="true" />
              {{ t("public.landing.manuscript.demoSnapshotBadge") }}
            </span>
            <span class="font-mono">{{ t("public.landing.manuscript.taskIdPrefix", { id: demoFullReport.taskId }) }}</span>
            <span>·</span>
            <span>{{ demoFullReport.model }}</span>
          </div>

          <!-- 综述主标题 -->
          <h3
            data-test="demo-report-title"
            class="mt-3 font-display text-lg leading-snug font-semibold text-[#111827] sm:text-xl dark:text-[#F7F8F8]"
          >
            {{ demoFullReport.title }}
          </h3>

          <!-- 四态核验统计四宫格 -->
          <div class="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div class="rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] px-3 py-2 dark:border-white/[0.06] dark:bg-[#14171C]">
              <p class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">{{ t("public.landing.manuscript.statSearched") }}</p>
              <p class="mt-0.5 font-mono text-sm font-semibold text-[#111827] tabular-nums dark:text-[#F7F8F8]">
                {{ t("public.landing.manuscript.statSearchedVal", { n: demoFullReport.searchedCount }) }}
              </p>
            </div>
            <div class="rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] px-3 py-2 dark:border-white/[0.06] dark:bg-[#14171C]">
              <p class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">{{ t("public.landing.manuscript.statIncluded") }}</p>
              <p class="mt-0.5 font-mono text-sm font-semibold text-[#0F4C3A] tabular-nums dark:text-[#93B4FF]">
                {{ t("public.landing.manuscript.statIncludedVal", { n: demoFullReport.includedCount }) }}
              </p>
            </div>
            <div
              class="rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] px-3 py-2 dark:border-white/[0.06] dark:bg-[#14171C]"
              :title="verificationTitle"
            >
              <p class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">{{ t("public.landing.manuscript.statVerified") }}</p>
              <p class="mt-0.5 font-mono text-sm font-semibold text-[#0F4C3A] tabular-nums dark:text-emerald-300">
                {{ t("public.landing.manuscript.statVerifiedVal", { v: verificationCounts.verified, t: verificationTotal }) }}
              </p>
            </div>
            <div
              class="rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] px-3 py-2 dark:border-white/[0.06] dark:bg-[#14171C]"
              :title="verificationTitle"
            >
              <p class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">{{ t("public.landing.manuscript.statPartial") }}</p>
              <p class="mt-0.5 font-mono text-sm font-semibold text-[#111827] tabular-nums dark:text-[#F7F8F8]">
                {{ t("public.landing.manuscript.statPartialVal", { p: verificationCounts.partial, d: verificationCounts.dubious }) }}
              </p>
            </div>
          </div>

          <!-- 综述正文：前 2 节默认常显 -->
          <div
            class="md-body mt-5 font-display"
            @click="onReportParagraphClick"
            @mouseover="onReportParagraphHover"
          >
            <template v-for="section in previewSections" :key="section.heading">
              <h2>{{ section.heading }}</h2>
              <p
                v-for="(para, idx) in section.paragraphs"
                :key="idx"
                v-html="renderReportParagraph(para)"
              />
            </template>
          </div>

          <!-- 折叠态：底部渐隐截断与原地展开胶囊按钮 -->
          <div v-if="!isExpanded" class="relative mt-2">
            <div
              aria-hidden="true"
              class="pointer-events-none max-h-20 overflow-hidden font-display text-sm leading-7 text-[#4B5563]/65 select-none dark:text-[#8A8F98]/55"
            >
              <p class="font-semibold text-[#111827]/70 dark:text-[#F7F8F8]/65">
                {{ hiddenSections[0]?.heading }}
              </p>
              <p>{{ collapsedTeaser }}</p>
            </div>

            <div
              class="absolute inset-x-0 bottom-0 flex h-24 items-end justify-center bg-gradient-to-t from-white via-white/95 to-transparent pb-1 dark:from-[#0E1013] dark:via-[#0E1013]/95"
            >
              <button
                type="button"
                data-test="manuscript-expand-toggle"
                :aria-expanded="isExpanded"
                class="group/exp inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-[#0F4C3A]/25 bg-white px-4 text-xs font-semibold text-[#0F4C3A] shadow-[0_6px_18px_-8px_rgba(15,76,58,0.28)] transition-colors hover:bg-[#EBFBF5] dark:border-white/[0.14] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_-8px_rgba(0,0,0,0.85)] dark:hover:border-white/[0.24] dark:hover:bg-[#1B1F27]"
                @click="isExpanded = true"
              >
                <span>{{ t("public.landing.manuscript.expandFull") }}</span>
                <svg
                  viewBox="0 0 12 12"
                  fill="none"
                  class="size-3 shrink-0 opacity-75 transition-transform duration-200 group-hover/exp:translate-y-0.5 group-hover/exp:opacity-100 motion-reduce:transition-none"
                  aria-hidden="true"
                >
                  <path
                    d="M2.5 3.5L6 6.75L9.5 3.5M2.5 7L6 10.25L9.5 7"
                    stroke="currentColor"
                    stroke-width="1.35"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
            </div>
          </div>

          <!-- 展开态：基于 0fr ↔ 1fr 连续平滑拉长展示第 2、3 节正文与节选题录 -->
          <AnimatedCollapse :open="isExpanded">
            <div data-test="manuscript-expanded-body" class="mt-2">
              <div
                class="md-body font-display"
                @click="onReportParagraphClick"
                @mouseover="onReportParagraphHover"
              >
                <template v-for="section in hiddenSections" :key="section.heading">
                  <h2>{{ section.heading }}</h2>
                  <p
                    v-for="(para, idx) in section.paragraphs"
                    :key="idx"
                    v-html="renderReportParagraph(para)"
                  />
                </template>
              </div>

              <!-- 页内节选题录清单 -->
              <div class="mt-6 border-t border-[#E5E7EB]/90 pt-5 dark:border-white/[0.08]">
                <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h4
                    data-test="demo-references-heading"
                    class="text-sm font-semibold text-[#111827] dark:text-[#F7F8F8]"
                  >
                    {{ t("public.landing.manuscript.refsHeading", { csl: currentCslLabel }) }}
                  </h4>
                  <span class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
                    {{ t("public.landing.manuscript.refsCslHint") }}
                  </span>
                </div>
                <p
                  data-test="demo-references-scope"
                  class="mb-3 rounded-lg border border-[#E5E7EB]/80 bg-[#FAF9F6] px-3 py-2 text-[11px] leading-relaxed text-[#6B7280] dark:border-white/[0.06] dark:bg-[#14171C] dark:text-[#8A8F98]"
                >
                  {{ referencesScopeNote }}
                </p>
                <ol class="list-none space-y-2.5 pl-0 text-xs">
                  <li
                    v-for="item in demoCitations"
                    :key="item.index"
                    class="rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] p-3 dark:border-white/[0.06] dark:bg-[#14171C]"
                  >
                    <p class="font-mono text-[11px] leading-relaxed break-words text-[#374151] dark:text-[#D5DBE5]">
                      {{ item.formatted[selectedCsl] }}
                    </p>
                    <p class="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#0F4C3A] dark:text-emerald-300">
                      <CheckCircle2 :size="12" aria-hidden="true" />
                      {{ item.source }} · DOI {{ item.doi }}
                    </p>
                  </li>
                </ol>
              </div>

              <div class="mt-5 flex justify-center">
                <button
                  type="button"
                  data-test="manuscript-expand-toggle"
                  :aria-expanded="isExpanded"
                  class="group/exp inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-[#0F4C3A]/25 bg-white px-4 text-xs font-semibold text-[#0F4C3A] transition-colors hover:bg-[#EBFBF5] dark:border-white/[0.14] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:hover:border-white/[0.24] dark:hover:bg-[#1B1F27]"
                  @click="isExpanded = false"
                >
                  <span>{{ t("public.landing.manuscript.collapseFull") }}</span>
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    class="size-3 shrink-0 rotate-180 opacity-75 transition-transform duration-200 group-hover/exp:-translate-y-0.5 group-hover/exp:opacity-100 motion-reduce:transition-none"
                    aria-hidden="true"
                  >
                    <path
                      d="M2.5 3.5L6 6.75L9.5 3.5M2.5 7L6 10.25L9.5 7"
                      stroke="currentColor"
                      stroke-width="1.35"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </div>
          </AnimatedCollapse>

          <!-- 底部快捷句级角标联动栏（折叠态也能一键切换验证 [1] / [2]） -->
          <div class="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E7EB]/80 pt-3.5 text-xs dark:border-white/[0.07]">
            <span class="text-[#6B7280] dark:text-[#8A8F98]">
              {{ t("public.landing.manuscript.quickMarkers") }}
            </span>
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-test="citation-marker-1"
                :aria-pressed="activeCitationIndex === 1"
                class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                :class="
                  activeCitationIndex === 1
                    ? 'border-[#0F4C3A] bg-[#0F4C3A] text-white dark:border-[#6E95FF]/60 dark:bg-[#5B8AF5] dark:font-semibold dark:text-[#08090A]'
                    : 'border-[#E5E7EB] bg-[#FAF9F6] text-[#374151] hover:border-[#0F4C3A]/40 hover:text-[#0F4C3A] dark:border-white/[0.09] dark:bg-[#14171C] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
                "
                @click="selectCitation(1)"
                @mouseenter="selectCitation(1)"
              >
                <span class="font-semibold">[1]</span>
                <span>{{ t("public.landing.manuscript.quickMarker1") }}</span>
              </button>

              <button
                type="button"
                data-test="citation-marker-2"
                :aria-pressed="activeCitationIndex === 2"
                class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                :class="
                  activeCitationIndex === 2
                    ? 'border-[#0F4C3A] bg-[#0F4C3A] text-white dark:border-[#6E95FF]/60 dark:bg-[#5B8AF5] dark:font-semibold dark:text-[#08090A]'
                    : 'border-[#E5E7EB] bg-[#FAF9F6] text-[#374151] hover:border-[#0F4C3A]/40 hover:text-[#0F4C3A] dark:border-white/[0.09] dark:bg-[#14171C] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
                "
                @click="selectCitation(2)"
                @mouseenter="selectCitation(2)"
              >
                <span class="font-semibold">[2]</span>
                <span>{{ t("public.landing.manuscript.quickMarker2") }}</span>
              </button>
            </div>
          </div>
        </article>

        <!-- 右栏：破出稿纸边缘叠放的双浮卡（sticky 随正文阅读伴随） -->
        <aside
          data-test="citation-verifier-panel"
          :aria-label="t('public.landing.manuscript.verifierAsideAria')"
          class="relative z-10 space-y-4 lg:sticky lg:top-20 lg:-ml-5"
        >
          <!-- 上浮卡：原文证据与核验详情 -->
          <div
            ref="verifierCardEl"
            data-test="demo-page-verifier"
            class="rounded-2xl border border-[#0F4C3A]/15 bg-white p-5 shadow-[0_20px_44px_-14px_rgba(15,76,58,0.16),0_4px_12px_-2px_rgba(17,24,39,0.06)] dark:border-white/[0.11] dark:bg-[#14171C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_26px_54px_-18px_rgba(0,0,0,0.9)]"
          >
            <div class="flex items-start justify-between gap-2 border-b border-[#E5E7EB]/90 pb-3 dark:border-white/[0.08]">
              <div class="min-w-0">
                <p class="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F4C3A] dark:text-[#93B4FF]">
                  <ShieldCheck :size="14" aria-hidden="true" />
                  {{ t("public.landing.manuscript.evidencePanelTitle") }}
                </p>
                <p class="mt-0.5 font-mono text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
                  {{ activeCitation.locator }}
                </p>
              </div>
              <span class="shrink-0 rounded-full bg-[#EBFBF5] px-2 py-0.5 text-xs font-semibold text-[#0F4C3A] tabular-nums dark:border dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/16 dark:text-[#A5C0FF]">
                [{{ activeCitation.index }}]
              </span>
            </div>

            <div class="mt-3.5 space-y-3 text-xs">
              <div>
                <p class="leading-snug font-semibold text-[#111827] dark:text-[#F7F8F8]">
                  {{ activeCitation.title }}
                </p>
                <p class="mt-1 text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
                  {{ activeCitation.authors }} · {{ activeCitation.venue }} ({{ activeCitation.year }})
                </p>
                <p class="mt-1 font-mono text-[10.5px] text-[#0F4C3A] dark:text-[#8FAFFF]">
                  DOI: {{ activeCitation.doi }}
                </p>
              </div>

              <!-- 原文支撑句高亮卡（浅色暖黄荧光 / 深色冷靛蓝微光框） -->
              <div class="rounded-xl border border-[#FDE68A] bg-[#FEF9C3]/45 p-3 dark:border-[#6E95FF]/24 dark:bg-[#5B8AF5]/8">
                <p class="flex items-center gap-1 text-[11px] font-semibold text-[#92400E] dark:text-[#A5C0FF]">
                  <Quote :size="11" aria-hidden="true" />
                  {{ t("public.landing.manuscript.supportPassageTitle") }}
                </p>
                <p class="mt-1.5 leading-relaxed text-[#111827] dark:text-[#F7F8F8]">
                  <mark
                    :key="`cit-hl-${activeCitation.index}-${quotePulseKey}`"
                    class="vp-cite-hl rounded px-0.5 py-0.5 text-[#111827] dark:text-[#F7F8F8]"
                    :class="!reduced ? 'vp-cite-hl-animate' : ''"
                  >{{ activeCitation.quote }}</mark>
                </p>
              </div>

              <div class="flex items-center justify-between gap-2 pt-0.5">
                <span class="inline-flex items-center gap-1 rounded-full bg-[#EBFBF5] px-2.5 py-1 text-[11px] font-semibold text-[#0F4C3A] dark:border dark:border-emerald-400/25 dark:bg-emerald-500/12 dark:text-emerald-300">
                  <CheckCircle2 :size="12" class="text-[#10B981] dark:text-emerald-400" aria-hidden="true" />
                  {{ activeCitation.source }}
                </span>
              </div>
            </div>
          </div>

          <!-- 下浮卡：CSL 1.0 实时格式切换、一键复制与模板导出卡 -->
          <div
            class="rounded-2xl border border-[#0F4C3A]/15 bg-white p-5 shadow-[0_20px_44px_-14px_rgba(15,76,58,0.14),0_4px_12px_-2px_rgba(17,24,39,0.05)] dark:border-white/[0.11] dark:bg-[#14171C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_26px_54px_-18px_rgba(0,0,0,0.9)]"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs font-semibold text-[#111827] dark:text-[#F7F8F8]">
                {{ t("public.landing.manuscript.refHeaderPrefix", { csl: currentCslLabel }) }}
              </p>
              <button
                type="button"
                data-test="demo-csl-copy"
                class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                :class="
                  copied
                    ? 'border-[#10B981]/50 bg-[#EBFBF5] text-[#0F4C3A] dark:border-emerald-400/35 dark:bg-emerald-500/14 dark:text-emerald-300'
                    : 'border-[#E5E7EB] bg-[#FAF9F6] text-[#4B5563] hover:border-[#0F4C3A]/35 hover:text-[#0F4C3A] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
                "
                @click="copyCitationText"
              >
                <Check v-if="copied" :size="11" class="text-[#10B981] dark:text-emerald-400" aria-hidden="true" />
                <Copy v-else :size="11" aria-hidden="true" />
                <span>{{ copied ? t("public.landing.manuscript.copiedCitation") : t("public.landing.manuscript.copyCitation") }}</span>
              </button>
            </div>

            <!-- 4 枚实时格式切换胶囊 -->
            <div
              class="mt-3 flex flex-wrap items-center gap-1.5"
              role="group"
              :aria-label="t('public.landing.manuscript.cslSwitchAria')"
            >
              <button
                v-for="opt in demoCslOptions"
                :key="opt.value"
                type="button"
                :data-test="`demo-csl-pill-${opt.value}`"
                :aria-pressed="selectedCsl === opt.value"
                class="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors"
                :class="
                  selectedCsl === opt.value
                    ? 'border-[#0F4C3A] bg-[#0F4C3A] text-white dark:border-white/80 dark:bg-[#F7F8F8] dark:font-semibold dark:text-[#08090A]'
                    : 'border-[#E5E7EB] bg-[#FAF9F6] text-[#4B5563] hover:border-[#0F4C3A]/35 hover:text-[#0F4C3A] dark:border-white/[0.09] dark:bg-white/[0.04] dark:text-[#8A8F98] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
                "
                @click="selectedCsl = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>

            <!-- 实时渲染结果 -->
            <p
              data-test="demo-csl-output"
              class="mt-3 rounded-xl border border-[#E5E7EB]/90 bg-[#FAF9F6] p-3 font-mono text-[11px] leading-relaxed break-words text-[#374151] dark:border-white/[0.07] dark:bg-[#0B0D11] dark:text-[#D5DBE5]"
            >
              {{ activeCitation.formatted[selectedCsl] }}
            </p>

            <!-- 模板导出预览触发器 -->
            <div class="mt-3.5 flex items-center justify-between gap-2">
              <button
                type="button"
                data-test="demo-export-docx"
                class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#0F4C3A]/25 bg-white px-3 text-xs font-medium text-[#0F4C3A] transition-colors hover:bg-[#0F4C3A] hover:text-white dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-[#E5E7EB] dark:hover:border-white/80 dark:hover:bg-[#F7F8F8] dark:hover:text-[#08090A]"
                @click="triggerExportHint"
              >
                <Download :size="13" aria-hidden="true" />
                {{ t("public.landing.manuscript.exportDocx") }}
              </button>
              <span class="text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
                {{ t("public.landing.manuscript.exportDesc") }}
              </span>
            </div>

            <div
              v-if="exportNotice"
              data-test="demo-export-notice"
              class="mt-3 flex items-start justify-between gap-2 rounded-xl border border-[#0F4C3A]/25 bg-[#EBFBF5]/80 px-3 py-2.5 text-xs text-[#0F4C3A] dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/12 dark:text-[#D5E2FF]"
            >
              <div class="min-w-0 leading-relaxed">
                <p>
                  {{ t("public.landing.manuscript.exportNoticePrefix") }}<strong>{{ currentCslLabel }}</strong>{{ t("public.landing.manuscript.exportNoticeSuffix") }}
                </p>
                <button
                  type="button"
                  class="group/link mt-1 inline-flex cursor-pointer items-center gap-1 font-semibold"
                  @click="emit('start')"
                >
                  <span class="relative">
                    {{ t("public.landing.manuscript.exportNoticeCta") }}
                    <span
                      aria-hidden="true"
                      class="absolute inset-x-0 -bottom-0.5 h-px origin-left scale-x-0 bg-current transition-transform duration-200 ease-out group-hover/link:scale-x-100 motion-reduce:transition-none"
                    />
                  </span>
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    class="size-3 shrink-0 transition-transform duration-200 ease-out group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5 motion-reduce:transition-none"
                    aria-hidden="true"
                  >
                    <path
                      d="M3.25 8.75L8.75 3.25M4.5 3.25H8.75V7.5"
                      stroke="currentColor"
                      stroke-width="1.35"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                :aria-label="t('public.landing.manuscript.exportNoticeCloseAria')"
                data-test="demo-export-notice-close"
                class="shrink-0 text-[#0F4C3A] hover:bg-[#0F4C3A]/10 dark:text-[#D5E2FF] dark:hover:bg-white/[0.08]"
                @click="exportNotice = false"
              >
                <X :size="14" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </Motion>
  </section>
</template>

<style>
.vp-cite-hl {
  background-color: transparent;
  background-image: linear-gradient(120deg, rgba(254, 240, 138, 0.72) 0%, rgba(254, 240, 138, 0.72) 100%);
  background-repeat: no-repeat;
  background-position: 0 55%;
  background-size: 100% 90%;
}

.dark .vp-cite-hl {
  background-image: linear-gradient(120deg, rgba(91, 138, 245, 0.28) 0%, rgba(91, 138, 245, 0.28) 100%);
}

.vp-cite-hl-animate {
  animation: vp-cite-sweep 420ms cubic-bezier(0.16, 1, 0.3, 1) both;
}

@keyframes vp-cite-sweep {
  from {
    background-size: 0% 90%;
  }
  to {
    background-size: 100% 90%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vp-cite-hl-animate {
    animation: none;
    background-size: 100% 90%;
  }
}
</style>
