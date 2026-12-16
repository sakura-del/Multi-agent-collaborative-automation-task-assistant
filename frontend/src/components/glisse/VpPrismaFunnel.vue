<script lang="ts">
/** PRISMA 2020 漏斗单级数据 */
export interface VpPrismaStep {
  /** 阶段唯一标识 */
  id: string;
  /** 阶段名称 */
  label: string;
  /** 本级文献数量 */
  count: number;
  /** 可选副说明 */
  subtitle?: string;
  /** 级间或本级剔除数量提示（如 "-18 排除"） */
  lossLabel?: string;
  /** 是否为第 4 级最终纳入终态卡 */
  isFinal?: boolean;
}

/** 漏斗排列方向 */
export type VpPrismaFunnelOrientation = "horizontal" | "vertical";

const LEFT_ACCENT_PALETTE = [
  "border-l-[2.5px] border-l-slate-400/70 dark:border-l-slate-400/50",
  "border-l-[2.5px] border-l-sky-500/75 dark:border-l-sky-400/65",
  "border-l-[2.5px] border-l-cyan-600/70 dark:border-l-cyan-400/60",
] as const;
</script>

<script setup lang="ts">
import { useId } from "vue";

import { cn } from "@/lib/utils";

/**
 * PRISMA 2020 四级递进漏斗母组件。
 *
 * 强制每个级间箭头 `<svg>` 的 `<linearGradient>` 使用 `useId()` 生成唯一 ID
 * 并显式声明 `gradientUnits="userSpaceOnUse"` 与精确像素坐标，彻底杜绝
 * objectBoundingBox 在垂直/水平细长路径下退化导致矢量箭头隐形。
 */
const props = withDefaults(
  defineProps<{
    /** 漏斗阶段列表 */
    steps: readonly VpPrismaStep[];
    /** 排列方向（horizontal | vertical） */
    orientation?: VpPrismaFunnelOrientation;
    /** 数量单位（默认 "篇"） */
    unit?: string;
  }>(),
  {
    orientation: "horizontal",
    unit: "篇",
  },
);

const gradBaseId = useId();

function arrowGradientId(index: number): string {
  return `${gradBaseId}-prisma-arrow-${index}`;
}

function stepAccentClass(index: number): string {
  return LEFT_ACCENT_PALETTE[index % LEFT_ACCENT_PALETTE.length] ?? LEFT_ACCENT_PALETTE[0];
}
</script>

<template>
  <div
    :data-orientation="props.orientation"
    :class="
      props.orientation === 'horizontal'
        ? 'flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-1.5'
        : 'flex flex-col gap-1'
    "
  >
    <template v-for="(step, idx) in props.steps" :key="step.id">
      <div
        :data-test="`vp-prisma-step-${step.id}`"
        :class="
          cn(
            'rounded-[13px] border px-3 py-2.5 tabular-nums transition-colors duration-150 motion-reduce:transition-none',
            props.orientation === 'horizontal' && 'min-w-0 flex-1',
            step.isFinal
              ? 'vp-prisma-final-card border-l-[2.5px] border-l-emerald-500/80'
              : ['border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-subcard-bg)]', stepAccentClass(idx)],
          )
        "
      >
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p
              class="truncate text-[12px] font-semibold"
              :class="
                step.isFinal
                  ? 'text-emerald-800 dark:text-emerald-200'
                  : 'text-[var(--vp-glisse-text-primary)]'
              "
            >
              {{ step.label }}
            </p>
            <p
              v-if="step.subtitle"
              class="mt-0.5 truncate text-[11px] text-[var(--vp-glisse-text-muted)]"
            >
              {{ step.subtitle }}
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-1.5">
            <span
              v-if="step.lossLabel"
              class="rounded-full bg-[var(--vp-glisse-recessed-bg)] px-1.5 py-0.5 text-[10px] text-[var(--vp-glisse-text-muted)]"
            >
              {{ step.lossLabel }}
            </span>
            <span
              class="text-[13px] font-bold"
              :class="
                step.isFinal
                  ? 'text-emerald-800 dark:text-emerald-200'
                  : 'text-[var(--vp-glisse-text-primary)]'
              "
            >
              {{ step.count }}
              <span class="text-[10.5px] font-normal text-[var(--vp-glisse-text-muted)]">
                {{ props.unit }}
              </span>
            </span>
          </div>
        </div>
      </div>

      <!-- 级间矢量渐变箭头：强制 userSpaceOnUse + 唯一梯度 ID -->
      <div
        v-if="idx < props.steps.length - 1"
        class="flex shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        <svg
          v-if="props.orientation === 'horizontal'"
          width="28"
          height="16"
          viewBox="0 0 28 16"
          fill="none"
          class="hidden lg:block"
        >
          <defs>
            <linearGradient
              :id="arrowGradientId(idx)"
              gradientUnits="userSpaceOnUse"
              x1="1"
              y1="8"
              x2="27"
              y2="8"
            >
              <stop offset="0%" stop-color="#94A3B8" stop-opacity="0.45" />
              <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.85" />
            </linearGradient>
          </defs>
          <path
            d="M2 8H24M24 8L19 3.5M24 8L19 12.5"
            :stroke="`url(#${arrowGradientId(idx)})`"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>

        <svg
          width="20"
          height="16"
          viewBox="0 0 20 16"
          fill="none"
          :class="props.orientation === 'horizontal' ? 'lg:hidden' : ''"
        >
          <defs>
            <linearGradient
              :id="
                props.orientation === 'horizontal'
                  ? `${arrowGradientId(idx)}-v`
                  : arrowGradientId(idx)
              "
              gradientUnits="userSpaceOnUse"
              x1="10"
              y1="1"
              x2="10"
              y2="15"
            >
              <stop offset="0%" stop-color="#94A3B8" stop-opacity="0.45" />
              <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.85" />
            </linearGradient>
          </defs>
          <path
            d="M10 1.5V13.5M10 13.5L5.5 9M10 13.5L14.5 9"
            :stroke="`url(#${
              props.orientation === 'horizontal'
                ? `${arrowGradientId(idx)}-v`
                : arrowGradientId(idx)
            })`"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </div>
    </template>
  </div>
</template>
