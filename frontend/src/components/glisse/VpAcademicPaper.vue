<script lang="ts">
/** 学术纸面内边距规格 */
export type VpAcademicPaperPadding = "sm" | "md" | "lg";

const PAPER_PADDING_MAP: Record<VpAcademicPaperPadding, string> = {
  sm: "p-4",
  md: "p-5",
  lg: "p-6 sm:p-7",
};
</script>

<script setup lang="ts">
import { computed, useSlots } from "vue";

import { cn } from "@/lib/utils";

/**
 * 日白 / 夜 `#1C2534` 深岩板学术纸面母组件。
 *
 * 严格使用 `--vp-glisse-paper-bg` 实底渲染（夜间 `RGB(28, 37, 52)`），
 * 零 `backdrop-filter`，内部不套次级灰底小盒；原生 `<mark>` 自动继承
 * `.vp-glisse-quote-mark` 冰蓝柔光高亮带。
 */
const props = withDefaults(
  defineProps<{
    /** 论文或综述标题 */
    title?: string;
    /** 顶部眉标（如来源期刊、段落编号或检索命中区） */
    eyebrow?: string;
    /** 单栏或双栏学术排版 */
    columns?: 1 | 2;
    /** 是否启用学术衬线字体（默认 true） */
    serif?: boolean;
    /** 纸面内边距规格 */
    padding?: VpAcademicPaperPadding;
  }>(),
  {
    title: undefined,
    eyebrow: undefined,
    columns: 1,
    serif: true,
    padding: "md",
  },
);

const slots = useSlots();

const hasHeader = computed(
  () => Boolean(props.eyebrow || props.title || slots.header),
);

const bodyClasses = computed(() =>
  cn(
    "text-[14px] leading-[1.82] text-[var(--vp-glisse-text-primary)] tabular-nums",
    props.serif && "font-[family-name:var(--font-family-display)]",
    props.columns === 2 && "md:columns-2 md:gap-5 [column-fill:balance]",
  ),
);
</script>

<template>
  <article
    data-vp-academic-paper="true"
    :class="
      cn(
        'vp-academic-paper rounded-[var(--vp-glisse-radius-card)] border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-paper-bg)] text-[var(--vp-glisse-text-primary)]',
        PAPER_PADDING_MAP[props.padding],
      )
    "
  >
    <header
      v-if="hasHeader"
      class="mb-3.5 border-b border-[var(--vp-glisse-hairline)] pb-3"
    >
      <p
        v-if="props.eyebrow"
        class="mb-1 text-[11px] font-medium tracking-wide text-[var(--vp-glisse-text-muted)] uppercase"
      >
        {{ props.eyebrow }}
      </p>
      <h3
        v-if="props.title"
        class="text-[16px] font-semibold leading-snug text-[var(--vp-glisse-text-primary)]"
        :class="props.serif ? 'font-[family-name:var(--font-family-display)]' : ''"
      >
        {{ props.title }}
      </h3>
      <slot name="header" />
    </header>

    <div :class="bodyClasses">
      <slot />
    </div>

    <footer
      v-if="slots.footer"
      class="mt-4 border-t border-[var(--vp-glisse-hairline)] pt-2.5 text-[11.5px] text-[var(--vp-glisse-text-muted)] tabular-nums"
    >
      <slot name="footer" />
    </footer>
  </article>
</template>
