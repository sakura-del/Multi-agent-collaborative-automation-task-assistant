<script lang="ts">
/** 状态微胶囊语义色调（低饱和科研色系） */
export type VpStatusBadgeTone =
  | "neutral"
  | "verified"
  | "amber"
  | "danger"
  | "focus";

const TONE_CLASS_MAP: Record<VpStatusBadgeTone, string> = {
  neutral:
    "border-slate-200/85 bg-slate-900/[0.04] text-slate-600 dark:border-white/[0.11] dark:bg-white/[0.06] dark:text-slate-300",
  verified:
    "border-teal-600/25 bg-teal-500/[0.09] text-[#2F6861] dark:border-teal-400/28 dark:bg-teal-400/[0.12] dark:text-[#86C7BE]",
  amber:
    "border-amber-600/25 bg-amber-500/[0.09] text-[#8A4B08] dark:border-amber-400/28 dark:bg-amber-400/[0.12] dark:text-[#F6D08A]",
  danger:
    "border-rose-600/25 bg-rose-500/[0.08] text-rose-700 dark:border-rose-400/28 dark:bg-rose-400/[0.12] dark:text-rose-300",
  focus:
    "border-sky-600/25 bg-sky-500/[0.09] text-sky-700 dark:border-sky-400/28 dark:bg-sky-400/[0.12] dark:text-sky-300",
};

const DOT_TONE_MAP: Record<VpStatusBadgeTone, string> = {
  neutral: "bg-slate-400 dark:bg-slate-500",
  verified: "bg-[#4A7C76] dark:bg-[#6FA8A0]",
  amber: "bg-amber-600/85 dark:bg-amber-400/85",
  danger: "bg-rose-500/85 dark:bg-rose-400/85",
  focus: "bg-sky-500 dark:bg-sky-400",
};
</script>

<script setup lang="ts">
import { cn } from "@/lib/utils";

/**
 * `w-fit` 低饱和学术状态微胶囊。
 *
 * 严禁高饱和刺眼荧光底色，默认启用等宽数字 `tabular-nums`。
 */
const props = withDefaults(
  defineProps<{
    /** 语义色调 */
    tone?: VpStatusBadgeTone;
    /** 是否展示前置状态圆点 */
    dot?: boolean;
    /** 是否采用等宽代码字体 */
    mono?: boolean;
  }>(),
  {
    tone: "neutral",
    dot: false,
    mono: false,
  },
);
</script>

<template>
  <span
    :data-tone="props.tone"
    :class="
      cn(
        'inline-flex w-fit shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums',
        TONE_CLASS_MAP[props.tone],
        props.mono && 'font-mono',
      )
    "
  >
    <span
      v-if="props.dot"
      class="size-1.5 shrink-0 rounded-full"
      :class="DOT_TONE_MAP[props.tone]"
      aria-hidden="true"
    />
    <slot />
  </span>
</template>
