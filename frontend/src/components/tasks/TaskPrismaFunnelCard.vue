<script setup lang="ts">
/**
 * 界面 5-2 左列第三舱：交互式 PRISMA 2020 筛选流向卡。
 *
 * 横向 4 张等高微晶卡 + 蓝→紫→翠绿渐变发光矢量箭头（useId 渐变隔离），
 * 保留 open-screening 与 inspector-screening-count 契约。
 */
import { computed, useId } from "vue";
import { ArrowRight } from "lucide-vue-next";

import type { ReviewReport } from "@/api/types";

const props = defineProps<{
  taskId: string;
  report?: ReviewReport | null;
  screeningStats: { pending: number; included: number; total: number } | null;
}>();

const arrowGradId = `${useId()}-prisma-arrow`;

const identifiedCount = computed<number | null>(() => {
  const stats = props.report?.stats;
  if (stats && typeof stats.identified_total === "number") return stats.identified_total;
  if (props.screeningStats && props.screeningStats.total > 0) return props.screeningStats.total;
  return null;
});

const screenedCount = computed<number | null>(() => {
  const stats = props.report?.stats;
  if (stats && typeof stats.title_abstract_screened === "number") return stats.title_abstract_screened;
  if (props.screeningStats && props.screeningStats.total > 0) return props.screeningStats.total;
  return null;
});

const eligibilityCount = computed<number | null>(() => {
  const stats = props.report?.stats;
  if (stats && typeof stats.fulltext_screened === "number") return stats.fulltext_screened;
  if (props.screeningStats && props.screeningStats.included > 0) return props.screeningStats.included;
  return props.report?.bibliography?.length ?? null;
});

const includedCount = computed<number | null>(() => {
  const stats = props.report?.stats;
  if (stats && typeof stats.included === "number") return stats.included;
  if (props.report?.bibliography?.length) return props.report.bibliography.length;
  if (props.screeningStats && props.screeningStats.included > 0) return props.screeningStats.included;
  return null;
});

const stages = computed(() => [
  {
    key: "identified",
    title: "检索识别",
    desc: "多数据库检索识别",
    countText: identifiedCount.value !== null ? `n = ${identifiedCount.value.toLocaleString()}` : "待检索",
    isFinal: false,
  },
  {
    key: "screened",
    title: "去重初筛",
    desc: "标题与摘要初筛",
    countText: screenedCount.value !== null ? `n = ${screenedCount.value.toLocaleString()}` : "待初筛",
    isFinal: false,
  },
  {
    key: "eligible",
    title: "全文评估",
    desc: "评估全文合规性",
    countText: eligibilityCount.value !== null ? `n = ${eligibilityCount.value.toLocaleString()}` : "待评估",
    isFinal: false,
  },
  {
    key: "included",
    title: "最终纳入",
    desc: "纳入综述证据合成",
    countText: includedCount.value !== null ? `n = ${includedCount.value.toLocaleString()}` : "待纳入",
    isFinal: true,
  },
]);
</script>

<template>
  <section
    data-test="task-prisma-funnel"
    class="vp-glass-tray vp-command-hub-surface rounded-[20px] p-3.5 sm:px-4"
  >
    <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-[14px] font-semibold tracking-tight text-foreground">
          交互式 PRISMA 2020 筛选流向
        </h2>
        <p class="text-[11.5px] text-muted-foreground">
          PRISMA 2020 流程图 · 系统综述筛选漏斗
        </p>
      </div>

      <RouterLink
        :to="{ name: 'task-screening', params: { taskId } }"
        data-test="open-screening"
        class="inline-flex items-center gap-1.5 rounded-[10px] border border-slate-200/90 bg-white/92 px-3 py-1.5 text-xs font-semibold text-foreground shadow-2xs transition-colors hover:bg-white tabular-nums dark:border-white/14 dark:bg-white/[0.06] dark:hover:bg-white/12"
      >
        <span>进入初筛工作台</span>
        <span
          v-if="screeningStats && screeningStats.total > 0"
          data-test="inspector-screening-count"
          class="text-[10.5px] font-medium text-muted-foreground tabular-nums"
        >
          ({{ screeningStats.pending }}/{{ screeningStats.included }})
        </span>
        <ArrowRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_34px_minmax(0,1fr)_34px_minmax(0,1fr)_34px_minmax(0,1fr)] sm:items-stretch">
      <template v-for="(stage, idx) in stages" :key="stage.key">
        <div
          :class="[
            'flex flex-col justify-between rounded-[14px] border px-3 py-2.5',
            stage.isFinal
              ? 'vp-prisma-final-card'
              : 'border-slate-200/85 bg-white/88 dark:border-white/10 dark:bg-white/[0.045]',
          ]"
        >
          <div>
            <p class="text-[12.5px] font-semibold text-foreground">{{ stage.title }}</p>
            <p class="mt-0.5 text-[11px] text-muted-foreground">{{ stage.desc }}</p>
          </div>
          <p
            class="mt-1.5 text-[11.5px] font-semibold tabular-nums"
            :class="stage.isFinal ? 'text-emerald-700 dark:text-emerald-300' : 'text-foreground/90'"
          >
            {{ stage.countText }}
          </p>
        </div>

        <div
          v-if="idx < stages.length - 1"
          class="hidden items-center justify-center sm:flex"
          aria-hidden="true"
        >
          <svg
            width="34"
            height="16"
            viewBox="0 0 34 16"
            fill="none"
            class="overflow-visible drop-shadow-[0_0_5px_rgba(56,189,248,0.42)]"
          >
            <defs>
              <linearGradient
                :id="`${arrowGradId}-${idx}`"
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="8"
                x2="32"
                y2="8"
              >
                <stop offset="0%" stop-color="#38BDF8" />
                <stop offset="52%" stop-color="#818CF8" />
                <stop offset="100%" stop-color="#10B981" />
              </linearGradient>
            </defs>
            <path
              d="M1 8H30"
              :stroke="`url(#${arrowGradId}-${idx})`"
              stroke-width="2"
              stroke-linecap="round"
            />
            <path
              d="M25 3.5L30.5 8L25 12.5"
              :stroke="`url(#${arrowGradId}-${idx})`"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      </template>
    </div>
  </section>
</template>
