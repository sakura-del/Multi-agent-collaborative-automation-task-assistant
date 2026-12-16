<script lang="ts">
/** 玻璃大岛语义标签类型 */
export type VpGlassIslandTag = "section" | "aside" | "div";
/** 玻璃大岛主体内边距规格 */
export type VpGlassIslandPadding = "default" | "compact" | "flush";

const BODY_PADDING_MAP: Record<VpGlassIslandPadding, string> = {
  default: "p-4",
  compact: "p-3",
  flush: "p-0",
};
</script>

<script setup lang="ts">
import { computed, useSlots } from "vue";

import { cn } from "@/lib/utils";

/**
 * 顶层单层毛玻璃 Bento 大岛（Backdrop Root）。
 *
 * 与 `VpCommandBar` 共同构成唯二允许挂 `.vp-glass-tray vp-command-hub-surface`
 * 的页面级毛玻璃容器；支持独立纵向滚动主体、`flush` 贴边吸顶表头与固定底栏。
 */
const props = withDefaults(
  defineProps<{
    /** 语义标签（section | aside | div） */
    as?: VpGlassIslandTag;
    /** 岛头标题 */
    title?: string;
    /** 岛头副标题 */
    subtitle?: string;
    /** 主体区内边距（flush 为 p-0，供矩阵表贴边吸顶滚动） */
    padding?: VpGlassIslandPadding;
    /** 主体区是否启用内部纵向滚动 */
    scrollBody?: boolean;
    /** 主体区追加样式类名 */
    bodyClass?: string;
  }>(),
  {
    as: "section",
    title: undefined,
    subtitle: undefined,
    padding: "default",
    scrollBody: true,
    bodyClass: undefined,
  },
);

const slots = useSlots();

const hasHeader = computed(
  () =>
    Boolean(
      props.title ||
        props.subtitle ||
        slots["header-leading"] ||
        slots["header-extra"],
    ),
);

const bodyClasses = computed(() =>
  cn(
    "min-h-0 flex-1",
    props.scrollBody ? "overflow-y-auto" : "overflow-hidden",
    BODY_PADDING_MAP[props.padding],
    props.bodyClass,
  ),
);
</script>

<template>
  <component
    :is="props.as"
    data-vp-island="true"
    class="vp-glass-tray vp-command-hub-surface flex min-h-0 flex-col overflow-hidden rounded-[22px]"
  >
    <header
      v-if="hasHeader"
      class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--vp-glisse-hairline)] px-4 py-3"
    >
      <div class="flex min-w-0 items-center gap-2">
        <div
          v-if="slots['header-leading']"
          class="flex shrink-0 items-center"
        >
          <slot name="header-leading" />
        </div>
        <div class="min-w-0">
          <h2
            v-if="props.title"
            class="truncate text-[13.5px] font-semibold tracking-tight text-[var(--vp-glisse-text-primary)]"
          >
            {{ props.title }}
          </h2>
          <p
            v-if="props.subtitle"
            class="mt-0.5 truncate text-[11.5px] text-[var(--vp-glisse-text-muted)]"
          >
            {{ props.subtitle }}
          </p>
        </div>
      </div>

      <div
        v-if="slots['header-extra']"
        class="flex shrink-0 items-center gap-1.5"
      >
        <slot name="header-extra" />
      </div>
    </header>

    <div
      v-if="slots.subheader"
      class="shrink-0 border-b border-[var(--vp-glisse-hairline)]"
    >
      <slot name="subheader" />
    </div>

    <div data-vp-island-body="true" :class="bodyClasses">
      <slot />
    </div>

    <footer
      v-if="slots.footer"
      class="shrink-0 border-t border-[var(--vp-glisse-hairline)] px-4 py-2.5"
    >
      <slot name="footer" />
    </footer>
  </component>
</template>
