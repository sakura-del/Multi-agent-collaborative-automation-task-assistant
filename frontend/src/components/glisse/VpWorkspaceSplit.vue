<script lang="ts">
/**
 * 1440×900 桌面首屏黄金比例分栏枚举。
 * 映射为完整静态 Tailwind v4 grid-cols 类名，避免动态字符串拼接被裁剪。
 */
export type VpSplitRatio =
  | "65:35"
  | "64:36"
  | "63:37"
  | "58:42"
  | "55:45"
  | "54:46"
  | "44:56"
  | "24:76";

const RATIO_GRID_MAP: Record<VpSplitRatio, string> = {
  "65:35": "xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]",
  "64:36": "xl:grid-cols-[minmax(0,64fr)_minmax(0,36fr)]",
  "63:37": "xl:grid-cols-[minmax(0,63fr)_minmax(0,37fr)]",
  "58:42": "xl:grid-cols-[minmax(0,58fr)_minmax(0,42fr)]",
  "55:45": "xl:grid-cols-[minmax(0,55fr)_minmax(0,45fr)]",
  "54:46": "xl:grid-cols-[minmax(0,54fr)_minmax(0,46fr)]",
  "44:56": "xl:grid-cols-[minmax(0,44fr)_minmax(0,56fr)]",
  "24:76": "xl:grid-cols-[minmax(0,24fr)_minmax(0,76fr)]",
};
</script>

<script setup lang="ts">
import { computed, useSlots } from "vue";

import { cn } from "@/lib/utils";

/**
 * Glisse v2.2 首屏双岛 0 误差齐平骨架容器。
 *
 * 在 `xl` 桌面视口锁定 `calc(100vh - 156px)`（min 640px / max 732px），
 * 使 1440×900 视口下左右双岛顶底 0px 误差齐平且底边严格留在底部 38px AI 胶囊上方；
 * `<1280px` 视口自动降级为自然纵向堆叠。
 */
const props = withDefaults(
  defineProps<{
    /** 左右双岛比例，默认 64:36 */
    ratio?: VpSplitRatio;
    /** 是否在 xl 桌面视口锁定首屏高度以对齐左右双岛底边 */
    lockViewport?: boolean;
    /** 是否切换为单栏居中/通栏容器模式 */
    singleColumn?: boolean;
  }>(),
  {
    ratio: "64:36",
    lockViewport: true,
    singleColumn: false,
  },
);

const slots = useSlots();

const rootClass = computed(() =>
  cn(
    "flex w-full min-w-0 flex-col gap-3.5",
    props.lockViewport &&
      "xl:h-[calc(100vh-156px)] xl:min-h-[640px] xl:max-h-[732px]",
  ),
);

const splitGridClass = computed(() =>
  cn(
    "grid min-h-0 flex-1 grid-cols-1 items-stretch gap-3.5",
    RATIO_GRID_MAP[props.ratio],
  ),
);
</script>

<template>
  <div data-vp-workspace-split="true" :class="rootClass">
    <div v-if="slots.command" class="shrink-0">
      <slot name="command" />
    </div>

    <div v-if="slots.banner" class="shrink-0">
      <slot name="banner" />
    </div>

    <div
      v-if="slots.kpis"
      class="grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4"
    >
      <slot name="kpis" />
    </div>

    <div v-if="props.singleColumn" class="flex min-h-0 flex-1 flex-col">
      <slot />
    </div>

    <div v-else :class="splitGridClass">
      <slot name="left" />
      <slot name="right" />
    </div>
  </div>
</template>
