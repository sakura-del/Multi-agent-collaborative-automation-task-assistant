<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { CheckCircle2, FileSearch } from "lucide-vue-next";
import { Motion } from "motion-v";

import { LANDING_SPRING, useLandingMotion } from "./useLandingMotion";

const { t } = useI18n();

const emit = defineEmits<{
  (event: "inspect", citationIndex: number): void;
}>();

interface HeroClaimSlide {
  index: 1 | 2;
  prefix: string;
  metricFrom: string;
  connector: string;
  metricHighlight: string;
  suffix: string;
  locator: string;
  paperTitle: string;
  paperMeta: string;
  verifyBadge: string;
}

const heroSlides = computed<readonly HeroClaimSlide[]>(() => [
  {
    index: 1,
    prefix: t("public.landing.hero.slide1.prefix"),
    metricFrom: t("public.landing.hero.slide1.metricFrom"),
    connector: t("public.landing.hero.slide1.connector"),
    metricHighlight: t("public.landing.hero.slide1.metricHighlight"),
    suffix: t("public.landing.hero.slide1.suffix"),
    locator: t("public.landing.hero.slide1.locator"),
    paperTitle: t("public.landing.hero.slide1.paperTitle"),
    paperMeta: t("public.landing.hero.slide1.paperMeta"),
    verifyBadge: t("public.landing.hero.slide1.verifyBadge"),
  },
  {
    index: 2,
    prefix: t("public.landing.hero.slide2.prefix"),
    metricFrom: t("public.landing.hero.slide2.metricFrom"),
    connector: t("public.landing.hero.slide2.connector"),
    metricHighlight: t("public.landing.hero.slide2.metricHighlight"),
    suffix: t("public.landing.hero.slide2.suffix"),
    locator: t("public.landing.hero.slide2.locator"),
    paperTitle: t("public.landing.hero.slide2.paperTitle"),
    paperMeta: t("public.landing.hero.slide2.paperMeta"),
    verifyBadge: t("public.landing.hero.slide2.verifyBadge"),
  },
]);

const { reduced, skipEntranceMotion } = useLandingMotion();

const activeIndex = ref<1 | 2>(1);
const isHovered = ref(false);
const pulseKey = ref(0);
const parallax = ref({ x: 0, y: 0 });
const badgePop = ref(false);
let popTimer: ReturnType<typeof setTimeout> | null = null;

const currentSlide = computed<HeroClaimSlide>(
  () => heroSlides.value.find((slide) => slide.index === activeIndex.value) ?? heroSlides.value[0],
);

function selectSlide(next: 1 | 2) {
  if (activeIndex.value === next) return;
  activeIndex.value = next;
  triggerPulse();
}

function triggerPulse() {
  if (reduced.value) return;
  pulseKey.value += 1;
  if (popTimer !== null) {
    clearTimeout(popTimer);
  }
  badgePop.value = true;
  popTimer = setTimeout(() => {
    badgePop.value = false;
    popTimer = null;
  }, 240);
}

function onStageMouseEnter() {
  isHovered.value = true;
  triggerPulse();
}

function onStageMouseMove(event: MouseEvent) {
  if (reduced.value) return;
  if (typeof window !== "undefined" && window.matchMedia && !window.matchMedia("(hover: hover)").matches) {
    return;
  }
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const nx = (event.clientX - rect.left) / rect.width - 0.5;
  const ny = (event.clientY - rect.top) / rect.height - 0.5;
  parallax.value = {
    x: Math.max(-1, Math.min(1, nx * 2)) * 3.5,
    y: Math.max(-1, Math.min(1, ny * 2)) * 2.5,
  };
}

function onStageMouseLeave() {
  isHovered.value = false;
  parallax.value = { x: 0, y: 0 };
}

const leftParallaxStyle = computed(() =>
  reduced.value
    ? undefined
    : {
        transform: `translate3d(${(-parallax.value.x).toFixed(2)}px, ${(-parallax.value.y).toFixed(2)}px, 0)`,
      },
);

const rightParallaxStyle = computed(() =>
  reduced.value
    ? undefined
    : {
        transform: `translate3d(${parallax.value.x.toFixed(2)}px, ${parallax.value.y.toFixed(2)}px, 0)`,
      },
);

onBeforeUnmount(() => {
  if (popTimer !== null) {
    clearTimeout(popTimer);
    popTimer = null;
  }
});
</script>

<template>
  <Motion
    as="div"
    data-test="landing-hero-preview"
    :initial="skipEntranceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="skipEntranceMotion ? { duration: 0 } : LANDING_SPRING"
    class="relative mx-auto mt-10 max-w-4xl sm:mt-12"
    @mouseenter="onStageMouseEnter"
    @mousemove="onStageMouseMove"
    @mouseleave="onStageMouseLeave"
  >
    <div class="relative flex flex-col items-stretch justify-center gap-4 lg:flex-row lg:items-center lg:gap-0">
      <!-- 左侧：综述实证句浮卡（浅色白瓷 / 深色 Linear 曜石黑 + 1px 金属顶缘高光） -->
      <div
        class="relative z-10 mx-auto w-full max-w-md transition-transform duration-200 ease-out motion-reduce:transition-none lg:mx-0"
        :style="leftParallaxStyle"
      >
        <div
          data-test="hero-claim-card"
          class="group rounded-2xl border border-[#E5E7EB]/90 bg-white p-5 text-left shadow-[0_14px_34px_-14px_rgba(15,76,58,0.12),0_2px_6px_-1px_rgba(17,24,39,0.04)] transition-[box-shadow,border-color] duration-200 ease-out hover:border-[#0F4C3A]/35 hover:shadow-[0_22px_46px_-14px_rgba(15,76,58,0.18),0_4px_12px_-2px_rgba(17,24,39,0.06)] motion-reduce:transition-none dark:border-white/[0.09] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_48px_-20px_rgba(0,0,0,0.85)] dark:hover:border-white/[0.18]"
        >
          <button
            type="button"
            class="block w-full cursor-pointer text-left outline-none"
            @click="emit('inspect', currentSlide.index)"
          >
            <p class="font-display text-[15px] leading-7 text-[#1F2937] sm:text-base dark:text-[#F7F8F8]">
              “{{ currentSlide.prefix }}<span class="font-mono font-semibold tabular-nums">{{ currentSlide.metricFrom }}</span>{{ currentSlide.connector }}<mark class="inline-block whitespace-nowrap rounded bg-[#EBFBF5] px-1.5 py-0.5 font-mono font-semibold text-[#0F4C3A] tabular-nums transition-colors duration-200 group-hover:bg-[#10B981]/20 dark:bg-[#5B8AF5]/18 dark:text-[#A5C0FF] dark:group-hover:bg-[#5B8AF5]/28">{{ currentSlide.metricHighlight }}<sup class="ml-0.5 text-[11px] text-[#10B981] dark:text-[#93B4FF]">[{{ currentSlide.index }}]</sup></mark>{{ currentSlide.suffix }}”
            </p>
          </button>

          <div class="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E7EB]/70 pt-2.5 text-[11px] text-[#6B7280] dark:border-white/[0.08] dark:text-[#8A8F98]">
            <div class="inline-flex items-center gap-1.5" role="group" :aria-label="t('public.landing.hero.previewSwitchAria')">
              <button
                type="button"
                data-test="hero-claim-switch-1"
                :aria-pressed="activeIndex === 1"
                class="rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold transition-colors"
                :class="
                  activeIndex === 1
                    ? 'bg-[#0F4C3A] text-white dark:bg-[#5B8AF5] dark:text-[#08090A]'
                    : 'bg-[#FAF9F6] text-[#4B5563] hover:bg-[#EBFBF5] hover:text-[#0F4C3A] dark:bg-white/[0.05] dark:text-[#8A8F98] dark:hover:bg-white/[0.1] dark:hover:text-[#F7F8F8]'
                "
                @click="selectSlide(1)"
              >
                [1]
              </button>
              <button
                type="button"
                data-test="hero-claim-switch-2"
                :aria-pressed="activeIndex === 2"
                class="rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold transition-colors"
                :class="
                  activeIndex === 2
                    ? 'bg-[#0F4C3A] text-white dark:bg-[#5B8AF5] dark:text-[#08090A]'
                    : 'bg-[#FAF9F6] text-[#4B5563] hover:bg-[#EBFBF5] hover:text-[#0F4C3A] dark:bg-white/[0.05] dark:text-[#8A8F98] dark:hover:bg-white/[0.1] dark:hover:text-[#F7F8F8]'
                "
                @click="selectSlide(2)"
              >
                [2]
              </button>
              <span class="ml-0.5 hidden items-center gap-1 font-medium text-[#0F4C3A] sm:inline-flex dark:text-[#8FAFFF]">
                <FileSearch :size="12" aria-hidden="true" />
                {{ t("public.landing.hero.sentenceGrounding") }}
              </span>
            </div>

            <button
              type="button"
              class="group/link relative inline-flex cursor-pointer items-center gap-1 py-0.5 font-medium text-[#4B5563] transition-colors hover:text-[#0F4C3A] dark:text-[#B4BAC5] dark:hover:text-[#F7F8F8]"
              @click="emit('inspect', currentSlide.index)"
            >
              <span class="relative">
                {{ t("public.landing.hero.locateFull") }}
                <span
                  aria-hidden="true"
                  class="absolute inset-x-0 -bottom-0.5 h-px origin-left scale-x-0 bg-current transition-transform duration-200 ease-out group-hover/link:scale-x-100 motion-reduce:transition-none"
                />
              </span>
              <svg
                viewBox="0 0 12 12"
                fill="none"
                class="size-3 shrink-0 opacity-75 transition-transform duration-200 ease-out group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5 group-hover/link:opacity-100 motion-reduce:transition-none"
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
        </div>
      </div>

      <!-- 中段：桌面端贝塞尔连接光弧（浅色翠绿 / 深色冷靛蓝光纤） -->
      <div class="vp-hero-arc-wrap pointer-events-none relative z-0 hidden h-24 w-28 shrink-0 items-center lg:flex" aria-hidden="true">
        <svg viewBox="0 0 112 96" fill="none" class="h-full w-full overflow-visible">
          <defs>
            <linearGradient id="vp-hero-arc-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" style="stop-color: var(--vp-arc-start)" />
              <stop offset="55%" style="stop-color: var(--vp-arc-mid)" />
              <stop offset="100%" style="stop-color: var(--vp-arc-end)" />
            </linearGradient>
          </defs>
          <!-- 柔和外晕层 -->
          <path
            d="M -6 36 C 26 36, 36 68, 118 62"
            :stroke-opacity="isHovered ? 0.28 : 0.16"
            stroke-width="10"
            stroke-linecap="round"
            class="stroke-[#10B981] transition-[stroke-opacity] duration-200 motion-reduce:transition-none dark:stroke-[#6E95FF]"
          />
          <!-- 主连接光弧 -->
          <path
            id="vp-hero-arc-path"
            d="M -6 36 C 26 36, 36 68, 118 62"
            stroke="url(#vp-hero-arc-grad)"
            stroke-width="2.25"
            stroke-linecap="round"
          />
          <!-- 脉冲流光小珠（非 reduced-motion 下周期滑行，切换时重播） -->
          <circle
            v-if="!reduced"
            :key="pulseKey"
            r="3.2"
            class="fill-[#34D399] drop-shadow-[0_0_6px_rgba(16,185,129,0.9)] dark:fill-[#B8D0FF] dark:drop-shadow-[0_0_8px_rgba(110,149,255,0.95)]"
          >
            <animateMotion dur="2.2s" repeatCount="indefinite" path="M -6 36 C 26 36, 36 68, 118 62" />
          </circle>
          <!-- 左端与右端锚点圆点 -->
          <circle cx="-6" cy="36" r="4" class="fill-[#10B981] dark:fill-[#6E95FF]" />
          <circle cx="-6" cy="36" r="8" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/22" />
          <circle cx="118" cy="62" r="4" class="fill-[#0F4C3A] dark:fill-[#A5C0FF]" />
          <circle cx="118" cy="62" r="8" class="fill-[#10B981]/20 dark:fill-[#6E95FF]/22" />
        </svg>
      </div>

      <!-- 右侧：微倾 2° 原文切片浮卡 + 右上角破框叠出语义核验胶囊 + 荧光笔擦亮 -->
      <div
        class="relative z-10 mx-auto w-full max-w-sm transition-transform duration-200 ease-out motion-reduce:transition-none lg:mx-0"
        :style="rightParallaxStyle"
      >
        <button
          type="button"
          data-test="hero-source-card"
          class="group relative block w-full cursor-pointer rounded-2xl border border-[#0F4C3A]/15 bg-white p-5 text-left shadow-[0_20px_44px_-14px_rgba(15,76,58,0.16),0_4px_12px_-2px_rgba(17,24,39,0.06)] transition-transform duration-200 ease-out motion-reduce:transition-none lg:translate-y-4 lg:rotate-[2deg] lg:hover:-translate-y-1 lg:hover:rotate-[0.4deg] dark:border-white/[0.12] dark:bg-[#14171C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_26px_54px_-18px_rgba(0,0,0,0.9)]"
          @click="emit('inspect', currentSlide.index)"
        >
          <!-- 右上破框叠出：引文实证核验胶囊（小面积克制语义绿，如 Linear 的 Passed 徽章） -->
          <span
            data-test="hero-verify-badge"
            class="mb-2.5 inline-flex items-center gap-1 rounded-full border border-[#10B981]/35 bg-[#EBFBF5] px-2.5 py-1 text-[11px] font-semibold text-[#0F4C3A] shadow-[0_6px_16px_-6px_rgba(16,185,129,0.45)] tabular-nums transition-transform duration-200 ease-out motion-reduce:transition-none lg:absolute lg:-top-3.5 lg:-right-3 lg:mb-0 dark:border-emerald-400/25 dark:bg-[#101917] dark:text-emerald-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_20px_-6px_rgba(0,0,0,0.8)]"
            :class="badgePop && !reduced ? 'scale-105' : 'scale-100'"
          >
            <CheckCircle2 :size="13" class="text-[#10B981] dark:text-emerald-400" aria-hidden="true" />
            {{ currentSlide.verifyBadge }}
          </span>

          <p class="font-mono text-[11px] font-semibold tracking-tight text-[#4B5563] dark:text-[#8A8F98]">
            {{ currentSlide.locator }}
          </p>

          <p class="mt-2 text-xs leading-relaxed text-[#1F2937] dark:text-[#F7F8F8]">
            <mark
              :key="`hl-${currentSlide.index}-${pulseKey}`"
              class="vp-highlighter rounded px-1 py-0.5 font-medium text-[#111827] dark:text-[#F7F8F8]"
              :class="!reduced ? 'vp-highlighter-animate' : ''"
            >{{ currentSlide.paperTitle }}</mark>
            <span class="mt-1.5 block text-[11px] text-[#6B7280] dark:text-[#8A8F98]">
              {{ currentSlide.paperMeta }}
            </span>
          </p>
        </button>
      </div>
    </div>
  </Motion>
</template>

<style>
.vp-hero-arc-wrap {
  --vp-arc-start: #34d399;
  --vp-arc-mid: #10b981;
  --vp-arc-end: #0f4c3a;
}

.dark .vp-hero-arc-wrap {
  --vp-arc-start: #a5c0ff;
  --vp-arc-mid: #6e95ff;
  --vp-arc-end: #4c75f2;
}

.vp-highlighter {
  background-color: transparent;
  background-image: linear-gradient(120deg, rgba(254, 240, 138, 0.72) 0%, rgba(254, 240, 138, 0.72) 100%);
  background-repeat: no-repeat;
  background-position: 0 55%;
  background-size: 100% 88%;
}

.dark .vp-highlighter {
  background-image: linear-gradient(120deg, rgba(91, 138, 245, 0.28) 0%, rgba(91, 138, 245, 0.28) 100%);
}

.vp-highlighter-animate {
  animation: vp-marker-sweep 420ms cubic-bezier(0.16, 1, 0.3, 1) both;
}

@keyframes vp-marker-sweep {
  from {
    background-size: 0% 88%;
  }
  to {
    background-size: 100% 88%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vp-highlighter-animate {
    animation: none;
    background-size: 100% 88%;
  }
}
</style>
