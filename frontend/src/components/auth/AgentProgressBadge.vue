<script setup lang="ts">
import { computed, useId } from "vue";
import { Bot, FileText, Quote, Scale } from "lucide-vue-next";

export type AgentBadgeKind = "claim" | "citation" | "bias" | "synthesis";

const props = withDefaults(
  defineProps<{
    kind: AgentBadgeKind;
    percent: number;
    iconUrl?: string;
    vectorIcon?: boolean;
    size?: number;
    disableInnerBlur?: boolean;
  }>(),
  {
    iconUrl: "",
    vectorIcon: false,
    size: 46,
    disableInnerBlur: false,
  },
);

const RADIUS = 20;
const CENTER = 24;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

interface BadgePreset {
  startDeg: number;
  gradStart: string;
  gradEnd: string;
  trackStroke: string;
  dotFill: string;
  dotGlow: string;
  innerRingClass: string;
  vectorDiscClass: string;
  hasWarningTriangle?: boolean;
}

const PRESETS: Record<AgentBadgeKind, BadgePreset> = {
  claim: {
    startDeg: -225,
    gradStart: "#10B981",
    gradEnd: "#34D399",
    trackStroke: "#10B981",
    dotFill: "#6EE7B7",
    dotGlow: "drop-shadow(0 0 5px rgba(52, 211, 153, 0.9))",
    innerRingClass: "border-emerald-400/25 bg-emerald-500/14",
    vectorDiscClass: "border-emerald-400/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300",
  },
  citation: {
    startDeg: -140,
    gradStart: "#0EA5E9",
    gradEnd: "#38BDF8",
    trackStroke: "#38BDF8",
    dotFill: "#7DD3FC",
    dotGlow: "drop-shadow(0 0 5px rgba(56, 189, 248, 0.9))",
    innerRingClass: "border-sky-400/25 bg-sky-500/14",
    vectorDiscClass: "border-sky-400/30 bg-sky-500/15 text-sky-600 dark:text-sky-300",
  },
  bias: {
    startDeg: -215,
    gradStart: "#D97706",
    gradEnd: "#FBBF24",
    trackStroke: "#F59E0B",
    dotFill: "#FDE68A",
    dotGlow: "drop-shadow(0 0 5px rgba(251, 191, 36, 0.85))",
    innerRingClass: "border-amber-400/25 bg-amber-500/14",
    vectorDiscClass: "border-amber-400/30 bg-amber-500/15 text-amber-600 dark:text-amber-300",
    hasWarningTriangle: true,
  },
  synthesis: {
    startDeg: -35,
    gradStart: "#7C3AED",
    gradEnd: "#A78BFA",
    trackStroke: "#A78BFA",
    dotFill: "#DDD6FE",
    dotGlow: "drop-shadow(0 0 5px rgba(167, 139, 250, 0.9))",
    innerRingClass: "border-violet-400/25 bg-violet-500/14",
    vectorDiscClass: "border-violet-400/30 bg-violet-500/15 text-violet-600 dark:text-violet-300",
  },
};

const uid = useId();
const arcGradId = `${uid}-arc-grad`;
const warnGradId = `${uid}-warn-grad`;

const preset = computed(() => PRESETS[props.kind]);
const clampedPercent = computed(() => Math.max(0, Math.min(100, props.percent)));
const arcLength = computed(() => CIRCUMFERENCE * (clampedPercent.value / 100));

const endCoord = computed(() => {
  const sweepDeg = (clampedPercent.value / 100) * 360;
  const endRad = ((preset.value.startDeg + sweepDeg) * Math.PI) / 180;
  return {
    x: Number((CENTER + RADIUS * Math.cos(endRad)).toFixed(2)),
    y: Number((CENTER + RADIUS * Math.sin(endRad)).toFixed(2)),
  };
});
</script>

<template>
  <div
    class="relative inline-flex shrink-0 items-center justify-center select-none"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <!-- 外环：精准 SVG 开口进度圆弧 + 发光端点圆珠 / 琥珀右下角警告三角 -->
    <svg viewBox="0 0 48 48" class="size-full overflow-visible">
      <defs>
        <linearGradient :id="arcGradId" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" :stop-color="preset.gradStart" />
          <stop offset="100%" :stop-color="preset.gradEnd" />
        </linearGradient>
        <linearGradient v-if="preset.hasWarningTriangle" :id="warnGradId" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FDE047" />
          <stop offset="100%" stop-color="#F59E0B" />
        </linearGradient>
      </defs>

      <!-- 底轨细环（低透明度，绝不封死） -->
      <circle
        :cx="CENTER"
        :cy="CENTER"
        :r="RADIUS"
        fill="none"
        :stroke="preset.trackStroke"
        stroke-opacity="0.16"
        stroke-width="2"
      />

      <!-- 真实百分比开口进度弧 -->
      <circle
        data-test="agent-progress-arc"
        :cx="CENTER"
        :cy="CENTER"
        :r="RADIUS"
        fill="none"
        :stroke="`url(#${arcGradId})`"
        stroke-width="2.4"
        stroke-linecap="round"
        :stroke-dasharray="`${arcLength.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`"
        :transform="`rotate(${preset.startDeg} ${CENTER} ${CENTER})`"
      />

      <!-- 右下角小警告三角（偏倚检测 45% 专用）或弧线末端发光圆珠 -->
      <g
        v-if="preset.hasWarningTriangle"
        data-test="agent-warning-triangle"
        style="filter: drop-shadow(0 0 4px rgba(245, 158, 11, 0.75))"
      >
        <path
          d="M38.2 31.6L43.5 40.8C43.9 41.5 43.4 42.4 42.6 42.4H32C31.2 42.4 30.7 41.5 31.1 40.8L36.4 31.6C36.8 30.9 37.8 30.9 38.2 31.6Z"
          :fill="`url(#${warnGradId})`"
        />
        <path d="M37.3 34.7V37.9" stroke="#451A03" stroke-width="1.35" stroke-linecap="round" />
        <circle cx="37.3" cy="40.1" r="0.8" fill="#451A03" />
      </g>
      <circle
        v-else
        data-test="agent-arc-dot"
        :cx="endCoord.x"
        :cy="endCoord.y"
        r="2.8"
        :fill="preset.dotFill"
        :style="{ filter: preset.dotGlow }"
      />
    </svg>

    <!-- 通透柔光玻璃内芯（vectorIcon 模式下渲染柔和果冻实心圆底 + 纯矢量 clear SVG，否则渲染 3D webp） -->
    <span
      v-if="vectorIcon"
      class="pointer-events-none absolute inset-0 m-auto flex size-[26px] items-center justify-center rounded-full border"
      :class="preset.vectorDiscClass"
    >
      <Bot v-if="kind === 'claim'" class="size-[14px] stroke-[2]" />
      <Quote v-else-if="kind === 'citation'" class="size-[13px] stroke-[2]" />
      <Scale v-else-if="kind === 'bias'" class="size-[14px] stroke-[2]" />
      <FileText v-else class="size-[14px] stroke-[2]" />
    </span>
    <span
      v-else
      class="pointer-events-none absolute inset-0 m-auto flex size-[32px] items-center justify-center rounded-full border"
      :class="[
        disableInnerBlur ? 'bg-white/88 dark:bg-[#131E30]/92' : 'backdrop-blur-xs',
        preset.innerRingClass,
      ]"
    >
      <img
        :src="iconUrl"
        width="22"
        height="22"
        alt=""
        aria-hidden="true"
        class="size-[22px] object-contain select-none"
      />
    </span>
  </div>
</template>
