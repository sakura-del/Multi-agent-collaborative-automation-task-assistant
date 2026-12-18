<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useIntersectionObserver } from "@vueuse/core";
import { Check, Clock3, HelpCircle, Layers, X } from "lucide-vue-next";
import { Motion } from "motion-v";

import type { AppLocale } from "@/i18n";
import LandingSourceLogo from "./LandingSourceLogo.vue";
import {
  DEMO_PRISMA_COUNTS,
  DEMO_SCREENING_PAPERS,
  getLandingDemoData,
  type DemoScreeningPaper,
  type DemoSourcePillId,
  type DemoVerdict,
} from "./landing-demo-data";
import { LANDING_SPRING, useLandingMotion } from "./useLandingMotion";

const { t, locale } = useI18n();
const demoData = computed(() => getLandingDemoData(locale.value as AppLocale));

const SOURCE_TO_PAPER_SOURCE: Record<DemoSourcePillId, DemoScreeningPaper["source"] | null> = {
  arxiv: "arXiv",
  pubmed: "PubMed",
  openalex: "OpenAlex",
  "semantic-scholar": "Semantic Scholar",
  cnki: null,
};

const BRANCH_GEOMETRY = [
  { d: "M 0 24 C 32 24, 38 116, 72 116", dur: "2.6s", begin: "0s" },
  { d: "M 0 85 C 32 85, 38 116, 72 116", dur: "2.3s", begin: "0.6s" },
  { d: "M 0 147 C 32 147, 38 116, 72 116", dur: "2.8s", begin: "1.1s" },
  { d: "M 0 208 C 32 208, 38 116, 72 116", dur: "2.5s", begin: "1.6s" },
] as const;

const sourceParticlePaths = computed(() =>
  demoData.value.sourcePills.map((pill, idx) => ({
    id: pill.id,
    ...BRANCH_GEOMETRY[idx % BRANCH_GEOMETRY.length],
  })),
);

const { reduced, skipEntranceMotion } = useLandingMotion();

const funnelCardEl = ref<HTMLElement | null>(null);
const verdicts = ref<Record<string, DemoVerdict>>(
  Object.fromEntries(DEMO_SCREENING_PAPERS.map((paper) => [paper.id, paper.initialVerdict])),
);

const deckPage = ref<0 | 1>(0);
const showAllPapers = ref(false);
const hoveredSource = ref<DemoSourcePillId | null>(null);
const pinnedSource = ref<DemoSourcePillId | null>(null);

watch(
  () => locale.value,
  () => {
    const validIds = new Set(demoData.value.sourcePills.map((p) => p.id));
    if (pinnedSource.value && !validIds.has(pinnedSource.value)) {
      pinnedSource.value = null;
    }
    if (hoveredSource.value && !validIds.has(hoveredSource.value)) {
      hoveredSource.value = null;
    }
  },
);

const activeSourceId = computed<DemoSourcePillId | null>(() => hoveredSource.value ?? pinnedSource.value);

const includedCount = computed(() => {
  const inDemo = Object.values(verdicts.value).filter((v) => v === "include").length;
  return DEMO_PRISMA_COUNTS.baseIncludedOffset + inDemo;
});

// ===== 漏斗首次进入视口 650ms 机械减速滚数动画（未进视口与 reduced-motion 下直出真实终值，避免出现 0 篇） =====
const rollProgress = ref(1);
const hasUserTouchedVerdict = ref(false);
let rollStarted = false;
let rollFrame: number | null = null;

function stopRollImmediate() {
  if (rollFrame !== null && typeof window !== "undefined") {
    cancelAnimationFrame(rollFrame);
    rollFrame = null;
  }
  rollProgress.value = 1;
}

function startFunnelRoll() {
  if (rollStarted || hasUserTouchedVerdict.value) return;
  rollStarted = true;
  if (skipEntranceMotion.value || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    rollProgress.value = 1;
    return;
  }
  const duration = 650;
  const startTs = performance.now();
  rollProgress.value = 0;
  const tick = (now: number) => {
    const t = Math.min(1, (now - startTs) / duration);
    // easeOutExpo 机械减速收尾
    const eased = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
    rollProgress.value = eased;
    if (t < 1 && !hasUserTouchedVerdict.value) {
      rollFrame = requestAnimationFrame(tick);
    } else {
      rollProgress.value = 1;
      rollFrame = null;
    }
  };
  rollFrame = requestAnimationFrame(tick);
}

if (typeof window !== "undefined" && typeof window.IntersectionObserver === "function") {
  useIntersectionObserver(
    funnelCardEl,
    ([entry]) => {
      if (entry?.isIntersecting) {
        startFunnelRoll();
      }
    },
    { threshold: 0.2 },
  );
} else {
  rollProgress.value = 1;
}

const displaySearched = computed(() =>
  Math.round(DEMO_PRISMA_COUNTS.searched * (reduced.value ? 1 : rollProgress.value)),
);
const displayDeduped = computed(() =>
  Math.round(DEMO_PRISMA_COUNTS.deduped * (reduced.value ? 1 : rollProgress.value)),
);
const displayScreened = computed(() =>
  Math.round(DEMO_PRISMA_COUNTS.screened * (reduced.value ? 1 : rollProgress.value)),
);
const displayIncluded = computed(() => {
  if (reduced.value || hasUserTouchedVerdict.value || rollProgress.value >= 1) {
    return includedCount.value;
  }
  return Math.round(includedCount.value * rollProgress.value);
});

const includedRatioPct = computed(() =>
  Math.min(100, Math.round((includedCount.value / DEMO_PRISMA_COUNTS.screened) * 100)),
);

const visiblePapers = computed<DemoScreeningPaper[]>(() => {
  const papers = demoData.value.screeningPapers;
  if (showAllPapers.value) {
    return papers;
  }
  const byId = new Map(papers.map((paper) => [paper.id, paper]));
  const ids = deckPage.value === 0 ? ["p1", "p3"] : ["p2", "p4"];
  return ids.map((id) => byId.get(id)).filter((item): item is DemoScreeningPaper => Boolean(item));
});

const deckTransitionKey = computed(() => (showAllPapers.value ? "all" : `page-${deckPage.value}`));

const counterPulse = ref(false);
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

function setVerdict(paperId: string, next: DemoVerdict) {
  hasUserTouchedVerdict.value = true;
  stopRollImmediate();
  verdicts.value = { ...verdicts.value, [paperId]: next };
  if (reduced.value) return;
  if (pulseTimer !== null) {
    clearTimeout(pulseTimer);
  }
  counterPulse.value = true;
  pulseTimer = setTimeout(() => {
    counterPulse.value = false;
    pulseTimer = null;
  }, 200);
}

function toggleSourcePin(id: DemoSourcePillId) {
  if (pinnedSource.value === id) {
    pinnedSource.value = null;
    return;
  }
  pinnedSource.value = id;
  if (!showAllPapers.value) {
    if (id === "pubmed" || id === "semantic-scholar") {
      deckPage.value = 1;
    } else if (id === "arxiv" || id === "openalex") {
      deckPage.value = 0;
    }
  }
}

function isPaperHighlighted(paper: DemoScreeningPaper): boolean {
  if (!activeSourceId.value) return false;
  const target = SOURCE_TO_PAPER_SOURCE[activeSourceId.value];
  return target !== null && paper.source === target;
}

function toggleDeckPage() {
  deckPage.value = deckPage.value === 0 ? 1 : 0;
}

function toggleShowAll() {
  showAllPapers.value = !showAllPapers.value;
}

function verdictBadgeText(verdict: DemoVerdict, score: number): string {
  if (verdict === "include") return t("public.landing.prisma.badgeInclude", { score });
  if (verdict === "maybe") return t("public.landing.prisma.badgeMaybe", { score });
  return t("public.landing.prisma.badgeExclude", { score });
}

function applyTourStep() {
  showAllPapers.value = false;
  deckPage.value = 0;
  pinnedSource.value = "openalex";
  setVerdict("p3", "include");
}

function resetTourHighlight() {
  pinnedSource.value = null;
}

defineExpose({
  applyTourStep,
  resetTourHighlight,
});

onBeforeUnmount(() => {
  stopRollImmediate();
  if (pulseTimer !== null) {
    clearTimeout(pulseTimer);
    pulseTimer = null;
  }
});
</script>

<template>
  <section
    id="stage-prisma"
    data-test="stage-prisma"
    aria-labelledby="stage-prisma-heading"
    class="relative z-10 scroll-mt-20"
  >
    <!-- 章节眉标（双语学术副标） -->
    <div class="mb-6">
      <p class="font-mono text-[10px] font-semibold tracking-[0.16em] text-[#0F4C3A]/75 uppercase dark:text-[#8A8F98]">
        {{ t("public.landing.prisma.eyebrow") }}
      </p>
      <div class="mt-1 flex flex-wrap items-center gap-2.5">
        <h2
          id="stage-prisma-heading"
          class="font-display text-xl font-semibold tracking-tight text-[#111827] tabular-nums sm:text-2xl dark:text-[#F7F8F8]"
        >
          {{ t("public.landing.prisma.title") }}
        </h2>
        <span
          class="inline-flex items-center rounded-full border border-[#10B981]/30 bg-[#EBFBF5] px-2.5 py-0.5 text-xs font-semibold text-[#0F4C3A] dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/12 dark:text-[#A5C0FF]"
        >
          {{ t("public.landing.prisma.heading") }}
        </span>
      </div>
    </div>

    <!-- 桌面端等高平衡架构：左四源流光粒子汇入竖向白瓷漏斗 + 右双卡叠露队列 -->
    <div class="grid gap-6 lg:grid-cols-[0.98fr_1.02fr] lg:items-center">
      <!-- 左区：四源可交互胶囊（含 14px 迷你品牌图标）+ 文献流光粒子 SVG + 竖向精装白瓷漏斗卡 -->
      <Motion
        as="div"
        :initial="skipEntranceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }"
        :while-in-view="{ opacity: 1, y: 0 }"
        :in-view-options="{ once: true, amount: 0.15 }"
        :transition="skipEntranceMotion ? { duration: 0 } : LANDING_SPRING"
        class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-0"
      >
        <!-- 四枚可交互数据源胶囊 -->
        <ul
          :aria-label="t('public.landing.prisma.sourcesAria')"
          class="flex list-none flex-wrap gap-2 pl-0 sm:flex-col sm:flex-nowrap sm:gap-3"
        >
          <li v-for="pill in demoData.sourcePills" :key="pill.id">
            <button
              type="button"
              :data-test="`prisma-source-pill-${pill.id}`"
              :aria-pressed="pinnedSource === pill.id"
              class="inline-flex w-full min-w-[118px] cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-[transform,border-color,background-color,box-shadow] duration-200 ease-out motion-reduce:transition-none"
              :class="
                activeSourceId === pill.id
                  ? 'border-[#10B981] bg-[#EBFBF5] font-semibold text-[#0F4C3A] shadow-[0_0_20px_rgba(16,185,129,0.28)] sm:-translate-x-0.5 dark:border-[#6E95FF]/60 dark:bg-[#171E2E] dark:text-[#F7F8F8] dark:shadow-[0_0_22px_rgba(91,138,245,0.28)]'
                  : 'border-[#E5E7EB]/90 bg-white text-[#374151] shadow-[0_6px_18px_-8px_rgba(15,76,58,0.12)] hover:border-[#10B981]/50 hover:text-[#0F4C3A] dark:border-white/[0.09] dark:bg-[#0E1013] dark:text-[#B4BAC5] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
              "
              @mouseenter="hoveredSource = pill.id"
              @mouseleave="hoveredSource = null"
              @click="toggleSourcePin(pill.id)"
            >
              <LandingSourceLogo
                :brand="pill.id"
                variant="icon"
                class="text-[#0F4C3A] dark:text-[#C9CFD9]"
              />
              <span>{{ pill.label }}</span>
            </button>
          </li>
        </ul>

        <!-- 桌面端四源分支光丝 + 流动文献光粒 SVG -->
        <div class="pointer-events-none hidden h-[232px] w-[76px] shrink-0 sm:block" aria-hidden="true">
          <svg viewBox="0 0 76 232" fill="none" class="h-full w-full overflow-visible">
            <g v-for="branch in sourceParticlePaths" :key="branch.id">
              <path
                v-if="activeSourceId === branch.id"
                :d="branch.d"
                class="stroke-[#10B981]/25 dark:stroke-[#6E95FF]/25"
                stroke-width="7"
                stroke-linecap="round"
              />
              <path
                :d="branch.d"
                :class="
                  activeSourceId === branch.id
                    ? 'stroke-[#10B981] dark:stroke-[#6E95FF]'
                    : 'stroke-[#10B981]/45 dark:stroke-white/[0.18]'
                "
                :stroke-width="activeSourceId === branch.id ? 2.25 : 1.5"
                stroke-linecap="round"
              />
              <circle
                v-if="!reduced"
                :r="activeSourceId === branch.id ? 3.2 : 2.3"
                class="fill-[#10B981] dark:fill-[#93B4FF]"
                :fill-opacity="activeSourceId === branch.id ? 1 : 0.78"
              >
                <animateMotion
                  :dur="activeSourceId === branch.id ? '1.35s' : branch.dur"
                  :begin="branch.begin"
                  repeatCount="indefinite"
                  :path="branch.d"
                />
              </circle>
            </g>
            <circle cx="70" cy="116" r="8.5" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/22" />
            <circle cx="70" cy="116" r="4" class="fill-[#10B981] dark:fill-[#6E95FF]" />
          </svg>
        </div>

        <!-- 竖向精装白瓷漏斗卡（深色为 Linear 曜石黑仪表盘卡片 + 顶缘高光边） -->
        <div
          ref="funnelCardEl"
          data-test="prisma-funnel-card"
          class="flex-1 rounded-2xl border border-[#E5E7EB]/90 bg-white p-5 shadow-[0_14px_34px_-14px_rgba(15,76,58,0.12),0_2px_6px_-1px_rgba(17,24,39,0.04)] dark:border-white/[0.09] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_48px_-20px_rgba(0,0,0,0.85)]"
        >
          <div class="space-y-2">
            <!-- 阶梯 1：多库检索 -->
            <div class="flex items-center justify-between rounded-xl border border-[#E5E7EB]/80 bg-[#FAF9F6] px-3.5 py-2 dark:border-white/[0.06] dark:bg-[#14171C]">
              <span class="text-xs text-[#4B5563] dark:text-[#8A8F98]">{{ t("public.landing.prisma.stepSearched") }}</span>
              <span class="font-mono text-sm font-semibold text-[#111827] tabular-nums dark:text-[#F7F8F8]">
                {{ displaySearched.toLocaleString(locale === "en" ? "en-US" : "zh-CN") }} <span class="font-sans text-[11px] font-normal text-[#6B7280] dark:text-[#717784]">{{ t("public.landing.prisma.unitPapers") }}</span>
              </span>
            </div>

            <div class="flex justify-center" aria-hidden="true">
              <svg viewBox="0 0 12 18" fill="none" class="h-[18px] w-3 overflow-visible">
                <line
                  x1="6"
                  y1="1"
                  x2="6"
                  y2="17"
                  stroke-width="1.2"
                  stroke-linecap="round"
                  class="stroke-[#0F4C3A]/22 dark:stroke-white/[0.16]"
                />
                <circle cx="6" cy="9" r="2.2" class="fill-[#0F4C3A]/45 dark:fill-white/[0.34]" />
              </svg>
            </div>

            <!-- 阶梯 2：自动去重 -->
            <div class="mx-1.5 flex items-center justify-between rounded-xl border border-[#E5E7EB]/80 bg-[#FAF9F6] px-3.5 py-2 dark:border-white/[0.06] dark:bg-[#14171C]">
              <span class="text-xs text-[#4B5563] dark:text-[#8A8F98]">{{ t("public.landing.prisma.stepDeduped") }}</span>
              <span class="font-mono text-sm font-semibold text-[#111827] tabular-nums dark:text-[#F7F8F8]">
                {{ displayDeduped }} <span class="font-sans text-[11px] font-normal text-[#6B7280] dark:text-[#717784]">{{ t("public.landing.prisma.unitPapers") }}</span>
              </span>
            </div>

            <div class="flex justify-center" aria-hidden="true">
              <svg viewBox="0 0 12 18" fill="none" class="h-[18px] w-3 overflow-visible">
                <line
                  x1="6"
                  y1="1"
                  x2="6"
                  y2="17"
                  stroke-width="1.2"
                  stroke-linecap="round"
                  class="stroke-[#0F4C3A]/28 dark:stroke-white/[0.2]"
                />
                <circle cx="6" cy="9" r="2.2" class="fill-[#0F4C3A]/55 dark:fill-white/[0.42]" />
              </svg>
            </div>

            <!-- 阶梯 3：标题/摘要初筛 -->
            <div class="mx-3 flex items-center justify-between rounded-xl border border-[#E5E7EB]/80 bg-[#FAF9F6] px-3.5 py-2 dark:border-white/[0.06] dark:bg-[#14171C]">
              <span class="text-xs text-[#4B5563] dark:text-[#8A8F98]">{{ t("public.landing.prisma.stepScreened") }}</span>
              <span class="font-mono text-sm font-semibold text-[#111827] tabular-nums dark:text-[#F7F8F8]">
                {{ displayScreened }} <span class="font-sans text-[11px] font-normal text-[#6B7280] dark:text-[#717784]">{{ t("public.landing.prisma.unitPapers") }}</span>
              </span>
            </div>

            <div class="flex justify-center" aria-hidden="true">
              <svg viewBox="0 0 12 18" fill="none" class="h-[18px] w-3 overflow-visible">
                <line
                  x1="6"
                  y1="1"
                  x2="6"
                  y2="17"
                  stroke-width="1.2"
                  stroke-linecap="round"
                  class="stroke-[#10B981]/50 dark:stroke-[#6E95FF]/50"
                />
                <circle cx="6" cy="9" r="4.8" class="fill-[#10B981]/18 dark:fill-[#6E95FF]/22" />
                <circle cx="6" cy="9" r="2.5" class="fill-[#10B981] dark:fill-[#7AA2FF]" />
              </svg>
            </div>

            <!-- 阶梯 4：最终纳入高亮脉冲胶囊（克制语义绿，如原版 veripaper.me） -->
            <div class="mx-4 flex justify-center">
              <span
                data-test="prisma-included-counter"
                class="inline-flex w-full items-center justify-center rounded-xl border border-[#10B981]/40 bg-[#EBFBF5] px-3 py-2 font-mono text-sm font-semibold text-[#0F4C3A] shadow-[0_6px_18px_-8px_rgba(16,185,129,0.4)] tabular-nums transition-transform duration-200 ease-out motion-reduce:transition-none dark:border-emerald-400/25 dark:bg-emerald-500/12 dark:text-emerald-300 dark:shadow-none"
                :class="counterPulse ? 'scale-105' : 'scale-100'"
              >
                {{ t("public.landing.prisma.includedCounter", { n: displayIncluded }) }}
              </span>
            </div>
          </div>

          <!-- 底部四段转化收敛比例光条 -->
          <div class="mt-4 border-t border-[#E5E7EB]/80 pt-3 dark:border-white/[0.07]">
            <div class="flex items-center justify-between text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
              <span>{{ activeSourceId === "cnki" ? t("public.landing.prisma.cnkiFootNote") : t("public.landing.prisma.convergenceRate") }}</span>
              <span class="font-mono font-semibold text-[#0F4C3A] tabular-nums dark:text-[#93B4FF]">{{ includedRatioPct }}%</span>
            </div>
            <div class="mt-1.5 grid grid-cols-4 gap-1" aria-hidden="true">
              <span class="h-1.5 rounded-full bg-[#0F4C3A]/15 dark:bg-white/[0.1]" />
              <span class="h-1.5 rounded-full bg-[#0F4C3A]/30 dark:bg-white/[0.2]" />
              <span class="h-1.5 rounded-full bg-[#10B981]/55 dark:bg-[#6E95FF]/55" />
              <span class="h-1.5 rounded-full bg-[#0F4C3A] transition-opacity duration-200 dark:bg-[#6E95FF]" />
            </div>
          </div>
        </div>
      </Motion>

      <!-- 右区：桌面聚焦 2 张错位主卡 + 180ms 纸张洗牌过渡 + 叠卡纸边 + 一键翻页/展开全部 4 篇 -->
      <Motion
        as="div"
        :initial="skipEntranceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }"
        :while-in-view="{ opacity: 1, y: 0 }"
        :in-view-options="{ once: true, amount: 0.15 }"
        :transition="skipEntranceMotion ? { duration: 0 } : { ...LANDING_SPRING, delay: 0.08 }"
        class="lg:pr-3"
      >
        <div class="relative">
          <Transition name="vp-deck-shuffle" mode="out-in">
            <ul :key="deckTransitionKey" class="relative z-10 list-none space-y-3.5 pl-0">
              <li
                v-for="(paper, idx) in visiblePapers"
                :key="paper.id"
                :data-test="`demo-paper-${paper.id}`"
                class="rounded-2xl border bg-white p-4 shadow-[0_20px_44px_-14px_rgba(15,76,58,0.14),0_4px_12px_-2px_rgba(17,24,39,0.05)] transition-[transform,border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none dark:bg-[#121418] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_18px_42px_-16px_rgba(0,0,0,0.85)]"
                :class="[
                  idx % 2 === 1 ? 'lg:translate-x-3' : '',
                  isPaperHighlighted(paper)
                    ? 'border-[#10B981] ring-2 ring-[#10B981]/20 dark:border-[#6E95FF]/65 dark:ring-[#6E95FF]/20'
                    : 'border-[#0F4C3A]/15 dark:border-white/[0.09]',
                ]"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span
                    class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums"
                    :class="
                      verdicts[paper.id] === 'include'
                        ? 'bg-[#EBFBF5] text-[#0F4C3A] dark:border dark:border-emerald-400/25 dark:bg-emerald-500/12 dark:text-emerald-300'
                        : verdicts[paper.id] === 'maybe'
                          ? 'bg-[#FEF3C7] text-[#92400E] dark:border dark:border-amber-400/25 dark:bg-amber-500/12 dark:text-amber-300'
                          : 'bg-[#FFF1F2] text-[#BE123C] dark:border dark:border-rose-400/25 dark:bg-rose-500/12 dark:text-rose-300'
                    "
                  >
                    <Check v-if="verdicts[paper.id] === 'include'" :size="11" aria-hidden="true" />
                    <Clock3 v-else-if="verdicts[paper.id] === 'maybe'" :size="11" aria-hidden="true" />
                    <X v-else :size="11" aria-hidden="true" />
                    {{ verdictBadgeText(verdicts[paper.id], paper.score) }}
                  </span>

                  <span class="text-[11px] text-[#6B7280] tabular-nums dark:text-[#8A8F98]">
                    {{ paper.year }} · {{ paper.venue }} · {{ paper.source }}
                  </span>
                </div>

                <p class="mt-2 text-sm leading-snug font-semibold text-[#111827] dark:text-[#F7F8F8]">
                  {{ paper.title }}
                </p>

                <p class="mt-1 text-xs leading-relaxed text-[#4B5563] dark:text-[#9CA3AF]">
                  <span class="font-medium text-[#0F4C3A] dark:text-[#7AA2FF]">{{ t("public.landing.prisma.reasonPrefix") }}</span>{{ paper.reason }}
                </p>

                <div
                  class="mt-3 flex flex-wrap items-center gap-1.5"
                  role="group"
                  :aria-label="t('public.landing.prisma.decisionAria', { title: paper.title })"
                >
                  <button
                    type="button"
                    :data-test="`demo-verdict-${paper.id}-include`"
                    :aria-pressed="verdicts[paper.id] === 'include'"
                    class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                    :class="
                      verdicts[paper.id] === 'include'
                        ? 'border-[#0F4C3A] bg-[#0F4C3A] text-white dark:border-emerald-400/50 dark:bg-emerald-400 dark:font-semibold dark:text-[#052016]'
                        : 'border-[#E5E7EB] bg-white text-[#4B5563] hover:border-[#0F4C3A]/40 hover:text-[#0F4C3A] dark:border-white/[0.1] dark:bg-white/[0.03] dark:text-[#8A8F98] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
                    "
                    @click="setVerdict(paper.id, 'include')"
                  >
                    <Check :size="12" aria-hidden="true" />
                    {{ t("public.landing.prisma.include") }}
                  </button>

                  <button
                    type="button"
                    :data-test="`demo-verdict-${paper.id}-maybe`"
                    :aria-pressed="verdicts[paper.id] === 'maybe'"
                    class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                    :class="
                      verdicts[paper.id] === 'maybe'
                        ? 'border-[#D97706]/40 bg-[#FEF3C7] text-[#92400E] dark:border-amber-400/35 dark:bg-amber-500/18 dark:text-amber-200'
                        : 'border-[#E5E7EB] bg-white text-[#4B5563] hover:border-[#D97706]/40 hover:text-[#92400E] dark:border-white/[0.1] dark:bg-white/[0.03] dark:text-[#8A8F98] dark:hover:border-amber-400/35 dark:hover:text-amber-200'
                    "
                    @click="setVerdict(paper.id, 'maybe')"
                  >
                    <HelpCircle :size="12" aria-hidden="true" />
                    {{ t("public.landing.prisma.maybe") }}
                  </button>

                  <button
                    type="button"
                    :data-test="`demo-verdict-${paper.id}-exclude`"
                    :aria-pressed="verdicts[paper.id] === 'exclude'"
                    class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                    :class="
                      verdicts[paper.id] === 'exclude'
                        ? 'border-[#E11D48]/30 bg-[#FFF1F2] text-[#BE123C] dark:border-rose-400/35 dark:bg-rose-500/18 dark:text-rose-200'
                        : 'border-[#E5E7EB] bg-white text-[#4B5563] hover:border-[#E11D48]/30 hover:text-[#BE123C] dark:border-white/[0.1] dark:bg-white/[0.03] dark:text-[#8A8F98] dark:hover:border-rose-400/35 dark:hover:text-rose-200'
                    "
                    @click="setVerdict(paper.id, 'exclude')"
                  >
                    <X :size="12" aria-hidden="true" />
                    {{ t("public.landing.prisma.exclude") }}
                  </button>
                </div>
              </li>
            </ul>
          </Transition>

          <!-- 叠卡纸边装饰层 -->
          <div
            v-if="!showAllPapers"
            aria-hidden="true"
            class="pointer-events-none relative mx-4 -mt-1.5 hidden lg:block"
          >
            <div class="h-2.5 translate-x-3 rounded-b-2xl border-x border-b border-[#0F4C3A]/12 bg-white/80 shadow-xs dark:border-white/[0.07] dark:bg-[#0E1013]/90" />
            <div class="mx-4 h-2 translate-x-3 rounded-b-xl border-x border-b border-[#0F4C3A]/8 bg-white/55 dark:border-white/[0.04] dark:bg-[#0B0D10]/70" />
          </div>
        </div>

        <!-- 队列翻页与全量展开控制条 -->
        <div class="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs">
          <button
            v-if="!showAllPapers"
            type="button"
            data-test="prisma-deck-next"
            class="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#E5E7EB] bg-white px-3.5 py-1.5 font-medium text-[#374151] shadow-2xs transition-colors hover:border-[#0F4C3A]/35 hover:text-[#0F4C3A] dark:border-white/[0.1] dark:bg-[#121418] dark:text-[#B4BAC5] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]"
            @click="toggleDeckPage"
          >
            <!-- 双态页码胶囊点（替代传统翻页右箭头） -->
            <span class="inline-flex items-center gap-1" aria-hidden="true">
              <span
                class="h-1.5 rounded-full transition-[width,background-color] duration-200 motion-reduce:transition-none"
                :class="
                  deckPage === 0
                    ? 'w-3 bg-[#0F4C3A] dark:bg-[#7AA2FF]'
                    : 'w-1.5 bg-[#0F4C3A]/25 dark:bg-white/25'
                "
              />
              <span
                class="h-1.5 rounded-full transition-[width,background-color] duration-200 motion-reduce:transition-none"
                :class="
                  deckPage === 1
                    ? 'w-3 bg-[#0F4C3A] dark:bg-[#7AA2FF]'
                    : 'w-1.5 bg-[#0F4C3A]/25 dark:bg-white/25'
                "
              />
            </span>
            <span>{{ deckPage === 0 ? t("public.landing.prisma.nextBatch") : t("public.landing.prisma.backToFirst") }}</span>
          </button>

          <button
            type="button"
            data-test="prisma-deck-expand"
            :aria-expanded="showAllPapers"
            class="inline-flex items-center gap-1.5 rounded-full border border-[#0F4C3A]/20 bg-[#EBFBF5]/70 px-3 py-1.5 font-medium text-[#0F4C3A] transition-colors hover:bg-[#EBFBF5] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#B4BAC5] dark:hover:border-[#6E95FF]/45 dark:hover:bg-[#5B8AF5]/14 dark:hover:text-[#F7F8F8]"
            @click="toggleShowAll"
          >
            <Layers :size="12" aria-hidden="true" />
            <span>{{ showAllPapers ? t("public.landing.prisma.collapse") : t("public.landing.prisma.expandAll", { n: demoData.screeningPapers.length }) }}</span>
          </button>
        </div>
      </Motion>
    </div>
  </section>
</template>

<style scoped>
.vp-deck-shuffle-enter-active,
.vp-deck-shuffle-leave-active {
  transition:
    opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.vp-deck-shuffle-enter-from {
  opacity: 0;
  transform: translate3d(8px, 4px, 0);
}

.vp-deck-shuffle-leave-to {
  opacity: 0;
  transform: translate3d(-8px, -2px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .vp-deck-shuffle-enter-active,
  .vp-deck-shuffle-leave-active {
    transition: none;
  }
}
</style>
