<script setup lang="ts">
/**
 * PRISMA 微缩三节点文档流向图：
 * 用于已完成综述 Bento 卡片右侧，展示 3 枚带横纹的微缩文档与矢量箭头，末节点高亮标注真实纳入篇数。
 */
defineProps<{
  includedCount: number | null;
  candidateCount?: number | null;
}>();
</script>

<template>
  <div
    data-test="prisma-mini-flow"
    class="hidden shrink-0 flex-col items-center justify-center gap-1.5 rounded-[12px] border border-slate-200/90 bg-slate-50/85 px-3 py-2 sm:flex dark:border-white/12 dark:bg-white/[0.045]"
    aria-hidden="true"
  >
    <svg width="104" height="22" viewBox="0 0 104 22" fill="none" class="overflow-visible">
      <rect
        x="1"
        y="2"
        width="24"
        height="18"
        rx="4"
        class="fill-white/90 stroke-slate-300/95 dark:fill-white/[0.06] dark:stroke-white/25"
        stroke-width="1.25"
      />
      <line
        x1="6"
        y1="8"
        x2="20"
        y2="8"
        class="stroke-slate-300 dark:stroke-white/25"
        stroke-width="1.2"
        stroke-linecap="round"
      />
      <line
        x1="6"
        y1="13"
        x2="16"
        y2="13"
        class="stroke-slate-300 dark:stroke-white/18"
        stroke-width="1.2"
        stroke-linecap="round"
      />
      <path
        d="M28 11H37M37 11L34.2 8.2M37 11L34.2 13.8"
        class="stroke-slate-400 dark:stroke-slate-400"
        stroke-width="1.25"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <rect
        x="40"
        y="2"
        width="24"
        height="18"
        rx="4"
        class="fill-white/90 stroke-slate-300/95 dark:fill-white/[0.06] dark:stroke-white/25"
        stroke-width="1.25"
      />
      <line
        x1="45"
        y1="8"
        x2="59"
        y2="8"
        class="stroke-slate-300 dark:stroke-white/20"
        stroke-width="1.2"
        stroke-linecap="round"
      />
      <line
        x1="45"
        y1="13"
        x2="54"
        y2="13"
        class="stroke-slate-300 dark:stroke-white/15"
        stroke-width="1.2"
        stroke-linecap="round"
      />
      <path
        d="M67 11H76M76 11L73.2 8.2M76 11L73.2 13.8"
        class="stroke-emerald-500 dark:stroke-emerald-400"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <rect
        x="79"
        y="2"
        width="24"
        height="18"
        rx="4"
        class="fill-sky-500/10 stroke-sky-400/70 dark:fill-sky-400/15 dark:stroke-sky-400/60"
        stroke-width="1.25"
      />
      <line
        x1="84"
        y1="8"
        x2="98"
        y2="8"
        class="stroke-sky-500/65 dark:stroke-sky-300/75"
        stroke-width="1.3"
        stroke-linecap="round"
      />
      <line
        x1="84"
        y1="13"
        x2="94"
        y2="13"
        class="stroke-emerald-500/70 dark:stroke-emerald-300/75"
        stroke-width="1.3"
        stroke-linecap="round"
      />
    </svg>
    <span class="text-[10.5px] font-medium text-slate-600 tabular-nums dark:text-slate-300">
      {{
        candidateCount && includedCount !== null
          ? `${candidateCount.toLocaleString()} → 纳入 ${includedCount} 篇`
          : includedCount !== null
            ? `PRISMA → 纳入 ${includedCount} 篇`
            : "PRISMA 2020"
      }}
    </span>
  </div>
</template>
