<script lang="ts">
/** 列表行卡片语义标签 */
export type VpListRowCardTag = "li" | "div" | "article";
</script>

<script setup lang="ts">
import { computed, useSlots } from "vue";

import { cn } from "@/lib/utils";

/**
 * 零模糊岛内流式条目卡片。
 *
 * 严禁携带任何 backdrop-blur 或 .vp-glass-* 类名；操作区 `#actions`
 * 固定水平单行紧凑排列，支持键盘焦点左翼指示、选中态与乐观回滚危险闪烁态。
 */
const props = withDefaults(
  defineProps<{
    /** 根节点语义标签 */
    as?: VpListRowCardTag;
    /** 当前键盘/鼠标焦点态（输出 data-focused="true" 与冰蓝左翼） */
    focused?: boolean;
    /** 选中态 */
    selected?: boolean;
    /** 乐观更新回滚失败时的瞬时危险闪烁提示 */
    flashDanger?: boolean;
    /** 是否启用整卡悬停提亮交互 */
    interactive?: boolean;
  }>(),
  {
    as: "div",
    focused: false,
    selected: false,
    flashDanger: false,
    interactive: false,
  },
);

const slots = useSlots();

const cardClasses = computed(() =>
  cn(
    "rounded-[var(--vp-glisse-radius-card)] border px-4 py-3 transition-colors duration-150 motion-reduce:transition-none",
    props.flashDanger
      ? "border-destructive/50 bg-destructive/5 ring-1 ring-inset ring-destructive/60"
      : props.focused
        ? "border-[var(--vp-glisse-focus-ring)] border-l-[2.5px] border-l-sky-500 bg-[var(--vp-glisse-focus-fill)] dark:border-l-sky-400"
        : props.selected
          ? "border-sky-500/45 bg-[var(--vp-glisse-focus-fill)]"
          : "border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-subcard-bg)]",
    props.interactive &&
      !props.flashDanger &&
      !props.focused &&
      "cursor-pointer hover:bg-[var(--vp-glisse-subcard-hover-bg)]",
  ),
);
</script>

<template>
  <component
    :is="props.as"
    :data-focused="props.focused ? 'true' : undefined"
    :data-selected="props.selected ? 'true' : undefined"
    :class="cardClasses"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 flex-1 items-start gap-2.5">
        <div v-if="slots.leading" class="mt-0.5 shrink-0">
          <slot name="leading" />
        </div>

        <div class="min-w-0 flex-1 space-y-1">
          <div
            v-if="slots.title || slots.badges"
            class="flex flex-wrap items-center gap-1.5"
          >
            <div v-if="slots.title" class="min-w-0 flex-1">
              <slot name="title" />
            </div>
            <div v-if="slots.badges" class="flex shrink-0 flex-wrap items-center gap-1.5">
              <slot name="badges" />
            </div>
          </div>

          <div
            v-if="slots.meta"
            class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--vp-glisse-text-muted)] tabular-nums"
          >
            <slot name="meta" />
          </div>

          <div v-if="slots.default" class="text-[12.5px] leading-relaxed text-[var(--vp-glisse-text-secondary)]">
            <slot />
          </div>
        </div>
      </div>

      <div
        v-if="slots.actions"
        data-vp-row-actions="true"
        class="flex shrink-0 flex-wrap items-center gap-1.5"
      >
        <slot name="actions" />
      </div>
    </div>

    <div
      v-if="slots.drawer"
      class="mt-2.5 rounded-[var(--vp-glisse-radius-control)] border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-recessed-bg)] p-3"
    >
      <slot name="drawer" />
    </div>
  </component>
</template>
