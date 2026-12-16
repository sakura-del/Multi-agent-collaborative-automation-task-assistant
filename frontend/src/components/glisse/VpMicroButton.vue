<script lang="ts">
/** 微晶按钮视觉变体 */
export type VpMicroButtonVariant =
  | "surface"
  | "ghost"
  | "amber"
  | "danger-subtle"
  | "primary";

/** 微晶按钮尺寸 */
export type VpMicroButtonSize = "xs" | "sm" | "md";

const VARIANT_CLASS_MAP: Record<VpMicroButtonVariant, string> = {
  surface:
    "border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-control-bg)] text-[var(--vp-glisse-text-primary)] shadow-xs hover:bg-[var(--vp-glisse-control-hover-bg)]",
  ghost:
    "border border-transparent bg-transparent text-[var(--vp-glisse-text-secondary)] hover:bg-[var(--vp-glisse-recessed-bg)] hover:text-[var(--vp-glisse-text-primary)]",
  amber:
    "border border-amber-500/30 bg-[#FEF6E6] text-[#8A4B08] shadow-xs hover:bg-[#FDECC8] dark:border-amber-400/28 dark:bg-[#2A2218] dark:text-[#F6D08A] dark:hover:bg-[#352A1D]",
  "danger-subtle":
    "border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-control-bg)] text-[var(--vp-glisse-text-secondary)] hover:border-rose-500/40 hover:bg-rose-500/[0.08] hover:text-rose-700 dark:hover:border-rose-400/40 dark:hover:bg-rose-400/12 dark:hover:text-rose-300",
  primary:
    "border border-transparent text-white [background-image:var(--vp-glisse-cta-bg)] [box-shadow:var(--vp-glisse-cta-shadow)] hover:brightness-105",
};

const SIZE_CLASS_MAP: Record<VpMicroButtonSize, string> = {
  xs: "h-6 px-2 text-[11px] gap-1",
  sm: "h-7 px-2.5 text-[11.5px] gap-1.5",
  md: "h-8 px-3.5 text-[12.5px] gap-1.5",
};
</script>

<script setup lang="ts">
import { computed, useSlots } from "vue";
import { Loader2 } from "lucide-vue-next";

import { cn } from "@/lib/utils";

/**
 * 克制极简微晶胶囊按钮。
 *
 * 默认使用冰白/深海 `#192840` 微晶表面；仅 `variant="primary"`
 * 套用 `--vp-glisse-cta-bg` 低饱和深海蓝渐变，严禁霓虹荧光绿外发光。
 */
const props = withDefaults(
  defineProps<{
    /** 按钮变体 */
    variant?: VpMicroButtonVariant;
    /** 按钮尺寸 */
    size?: VpMicroButtonSize;
    /** 原生 button type */
    type?: "button" | "submit" | "reset";
    /** 是否处于加载中（自动锁定点击并展示旋转微标） */
    loading?: boolean;
    /** 是否禁用 */
    disabled?: boolean;
    /** 是否处于选中激活态 */
    active?: boolean;
    /** 是否在右上角展示琥珀提示小圆点 */
    dot?: boolean;
  }>(),
  {
    variant: "surface",
    size: "sm",
    type: "button",
    loading: false,
    disabled: false,
    active: false,
    dot: false,
  },
);

const slots = useSlots();
const isDisabled = computed(() => props.disabled || props.loading);

const buttonClasses = computed(() =>
  cn(
    "relative inline-flex shrink-0 items-center justify-center rounded-full font-medium whitespace-nowrap tabular-nums transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
    VARIANT_CLASS_MAP[props.variant],
    SIZE_CLASS_MAP[props.size],
    props.active &&
      props.variant !== "primary" &&
      "border-[var(--vp-glisse-focus-ring)] bg-[var(--vp-glisse-focus-fill)] text-[var(--vp-glisse-text-primary)]",
    isDisabled.value
      ? "cursor-not-allowed opacity-50"
      : "cursor-pointer active:scale-[0.98] motion-reduce:active:scale-100",
  ),
);
</script>

<template>
  <button
    :type="props.type"
    :disabled="isDisabled"
    :aria-busy="props.loading ? 'true' : undefined"
    :aria-pressed="props.active ? 'true' : undefined"
    :class="buttonClasses"
  >
    <Loader2
      v-if="props.loading"
      :size="13"
      class="shrink-0 animate-spin motion-reduce:animate-none"
      aria-hidden="true"
    />
    <span v-else-if="slots.icon" class="inline-flex shrink-0 items-center">
      <slot name="icon" />
    </span>

    <span v-if="slots.default" class="inline-flex items-center">
      <slot />
    </span>

    <span v-if="slots.trailing" class="inline-flex shrink-0 items-center">
      <slot name="trailing" />
    </span>

    <span
      v-if="props.dot"
      class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-amber-500 ring-2 ring-[var(--vp-glisse-control-bg)] dark:bg-amber-400"
      aria-hidden="true"
    />
  </button>
</template>
