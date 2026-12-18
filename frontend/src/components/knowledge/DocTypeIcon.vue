<script setup lang="ts">
import { computed } from "vue";

/**
 * 带折角的彩色文档类型微徽标，用于知识库 Bento 卡片与列表视图。
 */
const props = withDefaults(
  defineProps<{
    type?: string | null;
    size?: "sm" | "lg";
  }>(),
  {
    type: "",
    size: "lg",
  },
);

interface TypeTheme {
  short: string;
  body: string;
  fold: string;
  text: string;
}

const THEME_MAP: Record<string, TypeTheme> = {
  pdf: {
    short: "PDF",
    body: "fill-rose-500/14 stroke-rose-500/35 dark:fill-rose-400/15 dark:stroke-rose-400/35",
    fold: "fill-rose-500/25 dark:fill-rose-400/25",
    text: "text-rose-600 dark:text-rose-300",
  },
  html: {
    short: "HTML",
    body: "fill-sky-500/14 stroke-sky-500/35 dark:fill-sky-400/15 dark:stroke-sky-400/35",
    fold: "fill-sky-500/25 dark:fill-sky-400/25",
    text: "text-sky-600 dark:text-sky-300",
  },
  docx: {
    short: "DOC",
    body: "fill-indigo-500/14 stroke-indigo-500/35 dark:fill-indigo-400/15 dark:stroke-indigo-400/35",
    fold: "fill-indigo-500/25 dark:fill-indigo-400/25",
    text: "text-indigo-600 dark:text-indigo-300",
  },
  md: {
    short: "MD",
    body: "fill-violet-500/14 stroke-violet-500/35 dark:fill-violet-400/15 dark:stroke-violet-400/35",
    fold: "fill-violet-500/25 dark:fill-violet-400/25",
    text: "text-violet-600 dark:text-violet-300",
  },
  markdown: {
    short: "MD",
    body: "fill-violet-500/14 stroke-violet-500/35 dark:fill-violet-400/15 dark:stroke-violet-400/35",
    fold: "fill-violet-500/25 dark:fill-violet-400/25",
    text: "text-violet-600 dark:text-violet-300",
  },
};

const DEFAULT_THEME: TypeTheme = {
  short: "TXT",
  body: "fill-muted stroke-border-strong dark:fill-muted/70 dark:stroke-white/15",
  fold: "fill-muted-foreground/20",
  text: "text-muted-foreground",
};

const theme = computed<TypeTheme>(() => {
  const key = (props.type ?? "").trim().toLowerCase();
  if (key in THEME_MAP) return THEME_MAP[key];
  if (key) {
    return { ...DEFAULT_THEME, short: key.slice(0, 4).toUpperCase() };
  }
  return DEFAULT_THEME;
});
</script>

<template>
  <span
    class="relative inline-flex shrink-0 items-center justify-center select-none"
    :class="size === 'lg' ? 'h-10 w-9' : 'h-7 w-6'"
    aria-hidden="true"
  >
    <svg
      viewBox="0 0 36 42"
      fill="none"
      class="size-full"
    >
      <path
        d="M5 1.5H23.2L34.5 12.8V36.5C34.5 38.9853 32.4853 41 30 41H6C3.51472 41 1.5 38.9853 1.5 36.5V5C1.5 3.067 3.067 1.5 5 1.5Z"
        stroke-width="1.25"
        :class="theme.body"
      />
      <path
        d="M23 1.5V9.5C23 11.433 24.567 13 26.5 13H34.5L23 1.5Z"
        :class="theme.fold"
      />
    </svg>
    <span
      class="absolute inset-x-0 font-mono font-semibold tracking-tight text-center"
      :class="[
        theme.text,
        size === 'lg' ? 'bottom-2 text-[9px] leading-none' : 'bottom-1.5 text-[7px] leading-none',
      ]"
    >
      {{ theme.short }}
    </span>
  </span>
</template>
