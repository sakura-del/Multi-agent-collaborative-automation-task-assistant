<script setup lang="ts">
import { computed, useId } from "vue";

import docChartUrl from "@/assets/glass/pipeline-doc-chart.webp";
import docTextUrl from "@/assets/glass/pipeline-doc-text.webp";

export type FiberVariant = "braid-a" | "parallel" | "braid-b" | "tail";

const props = withDefaults(
  defineProps<{
    variant?: FiberVariant;
    stageIndex?: number;
  }>(),
  {
    variant: "braid-a",
    stageIndex: 0,
  },
);

interface FiberStrand {
  d: string;
  start: string;
  end: string;
}

interface FiberPreset {
  viewBox: string;
  docUrl: string | null;
  strands: [FiberStrand, FiberStrand, FiberStrand];
}

const PRESETS: Record<FiberVariant, FiberPreset> = {
  "braid-a": {
    viewBox: "0 0 52 56",
    docUrl: docTextUrl,
    strands: [
      { d: "M 0 17 C 17 17, 35 39, 52 39", start: "#10B981", end: "#34D399" },
      { d: "M 0 28 C 17 24, 35 32, 52 28", start: "#0EA5E9", end: "#38BDF8" },
      { d: "M 0 39 C 17 39, 35 17, 52 17", start: "#6366F1", end: "#818CF8" },
    ],
  },
  parallel: {
    viewBox: "0 0 52 56",
    docUrl: docChartUrl,
    strands: [
      { d: "M 0 19 L 52 19", start: "#38BDF8", end: "#60A5FA" },
      { d: "M 0 28 L 52 28", start: "#06B6D4", end: "#22D3EE" },
      { d: "M 0 37 L 52 37", start: "#34D399", end: "#10B981" },
    ],
  },
  "braid-b": {
    viewBox: "0 0 52 56",
    docUrl: docTextUrl,
    strands: [
      { d: "M 0 18 C 18 18, 34 38, 52 36", start: "#3B82F6", end: "#60A5FA" },
      { d: "M 0 28 C 18 32, 34 24, 52 28", start: "#0EA5E9", end: "#38BDF8" },
      { d: "M 0 38 C 18 38, 34 18, 52 20", start: "#8B5CF6", end: "#A78BFA" },
    ],
  },
  tail: {
    viewBox: "0 0 14 56",
    docUrl: null,
    strands: [
      { d: "M 0 21 L 14 21", start: "#38BDF8", end: "#34D399" },
      { d: "M 0 28 L 14 28", start: "#0EA5E9", end: "#10B981" },
      { d: "M 0 35 L 14 35", start: "#6366F1", end: "#34D399" },
    ],
  },
};

const uid = useId();
const strandGradIds = [0, 1, 2].map((idx) => `${uid}-strand-${idx}`);
const preset = computed(() => PRESETS[props.variant]);
const isTail = computed(() => props.variant === "tail");
</script>

<template>
  <!-- 三明治结构：底层常驻 3 股光纤 -> 中层呼吸微缩玻璃页 -> 顶层错相流光脉冲 -->
  <div
    class="relative flex h-14 shrink-0 items-center justify-center select-none"
    :class="isTail ? 'w-[14px]' : 'w-[44px] xl:w-[52px]'"
    aria-hidden="true"
  >
    <svg
      :viewBox="preset.viewBox"
      preserveAspectRatio="none"
      class="pointer-events-none absolute inset-0 z-0 size-full"
    >
      <defs>
        <linearGradient
          v-for="(strand, idx) in preset.strands"
          :id="strandGradIds[idx]"
          :key="strandGradIds[idx]"
          x1="0%"
          y1="50%"
          x2="100%"
          y2="50%"
        >
          <stop offset="0%" :stop-color="strand.start" />
          <stop offset="100%" :stop-color="strand.end" />
        </linearGradient>
      </defs>

      <path
        v-for="(strand, idx) in preset.strands"
        :key="`strand-${idx}`"
        data-test="fiber-strand"
        :d="strand.d"
        fill="none"
        :stroke="`url(#${strandGradIds[idx]})`"
        stroke-width="1.5"
        stroke-opacity="0.34"
        stroke-linecap="round"
      />
    </svg>

    <img
      v-if="preset.docUrl"
      :src="preset.docUrl"
      width="36"
      height="40"
      alt=""
      class="vp-fiber-doc-float relative z-10 h-9 w-8 object-contain drop-shadow-[0_4px_10px_rgba(30,64,175,0.12)] select-none xl:h-10 xl:w-9 dark:brightness-90 dark:contrast-105"
      :style="{ '--doc-delay': `${stageIndex * 0.45}s` }"
    />

    <svg
      :viewBox="preset.viewBox"
      preserveAspectRatio="none"
      class="pointer-events-none absolute inset-0 z-20 size-full"
    >
      <path
        v-for="(strand, idx) in preset.strands"
        :key="`pulse-${idx}`"
        data-test="fiber-pulse"
        class="vp-fiber-pulse"
        :d="strand.d"
        fill="none"
        :stroke="`url(#${strandGradIds[idx]})`"
        pathLength="58"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-dasharray="13 45"
        :style="{ '--pulse-delay': `${(stageIndex * 0.35 - idx * 0.7).toFixed(2)}s` }"
      />
    </svg>
  </div>
</template>
