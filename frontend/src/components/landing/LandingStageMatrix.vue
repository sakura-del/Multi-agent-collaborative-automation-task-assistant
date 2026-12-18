<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Quote, Search, Star } from "lucide-vue-next";
import { Motion } from "motion-v";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import type { AppLocale } from "@/i18n";

import LandingSourceLogo, { type AcademicBrandId } from "./LandingSourceLogo.vue";
import { getLandingDemoData, type DemoMatrixRow } from "./landing-demo-data";
import { LANDING_SPRING, useLandingMotion } from "./useLandingMotion";

const { t, locale } = useI18n();
const matrixRows = computed(() => getLandingDemoData(locale.value as AppLocale).matrixRows);

function sourceToBrand(source: DemoMatrixRow["source"]): AcademicBrandId {
  if (source === "arXiv") return "arxiv";
  if (source === "PubMed") return "pubmed";
  if (source === "OpenAlex") return "openalex";
  return "semantic-scholar";
}

type MatrixFieldKey = "method" | "sample" | "finding" | "limitation";

const fieldMeta = computed<{ key: MatrixFieldKey; label: string }[]>(() => [
  { key: "method", label: t("public.landing.matrix.fieldMethod") },
  { key: "sample", label: t("public.landing.matrix.fieldSample") },
  { key: "finding", label: t("public.landing.matrix.fieldFinding") },
  { key: "limitation", label: t("public.landing.matrix.fieldLimitation") },
]);

const HOVER_DEBOUNCE_MS = 90;

const { reduced, skipEntranceMotion } = useLandingMotion();

// 默认激活第 2 行，滚入视口即呈现 16px 破框高亮放大效果
const activeRowId = ref<string>("m2");
const activeField = ref<MatrixFieldKey>("finding");
const quoteFlashKey = ref(0);
let hoverTimer: ReturnType<typeof setTimeout> | null = null;

const activeRow = computed<DemoMatrixRow>(
  () => matrixRows.value.find((row) => row.id === activeRowId.value) ?? matrixRows.value[1],
);

const activeFieldMeta = computed(
  () => fieldMeta.value.find((item) => item.key === activeField.value) ?? fieldMeta.value[2],
);

const activeQuote = computed(() => activeRow.value[activeField.value]);

function clearHoverTimer() {
  if (hoverTimer !== null) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}

function activateRow(rowId: string, field: MatrixFieldKey = "finding") {
  clearHoverTimer();
  const changed = activeRowId.value !== rowId || activeField.value !== field;
  activeRowId.value = rowId;
  activeField.value = field;
  if (changed && !reduced.value) {
    quoteFlashKey.value += 1;
  }
}

function onRowMouseEnter(rowId: string) {
  clearHoverTimer();
  if (activeRowId.value === rowId) return;
  hoverTimer = setTimeout(() => {
    activateRow(rowId, "finding");
  }, HOVER_DEBOUNCE_MS);
}

function onRowMouseLeave() {
  clearHoverTimer();
}

function inspectCell(rowId: string, field: MatrixFieldKey) {
  activateRow(rowId, field);
}

function onRowKeydown(event: KeyboardEvent, rowId: string) {
  if (event.target !== event.currentTarget) return;
  event.preventDefault();
  activateRow(rowId);
}

/** 供 10 秒溯源导览调用：平滑切至目标行与维度 */
function focusRow(rowId: string, field: MatrixFieldKey = "finding") {
  activateRow(rowId, field);
}

defineExpose({
  focusRow,
});

onBeforeUnmount(() => {
  clearHoverTimer();
});
</script>

<template>
  <section
    id="stage-matrix"
    data-test="stage-matrix"
    aria-labelledby="stage-matrix-heading"
    class="relative z-10 scroll-mt-20"
  >
    <!-- 章节眉标（双语学术副标） -->
    <div class="mb-6">
      <p class="font-mono text-[10px] font-semibold tracking-[0.16em] text-[#0F4C3A]/75 uppercase dark:text-[#8A8F98]">
        {{ t("public.landing.matrix.eyebrow") }}
      </p>
      <div class="mt-1 flex flex-wrap items-center gap-2.5">
        <h2
          id="stage-matrix-heading"
          class="font-display text-xl font-semibold tracking-tight text-[#111827] tabular-nums sm:text-2xl dark:text-[#F7F8F8]"
        >
          {{ t("public.landing.matrix.title") }}
        </h2>
        <span
          class="inline-flex items-center rounded-full border border-[#10B981]/30 bg-[#EBFBF5] px-2.5 py-0.5 text-xs font-semibold text-[#0F4C3A] dark:border-[#6E95FF]/30 dark:bg-[#5B8AF5]/12 dark:text-[#A5C0FF]"
        >
          {{ t("public.landing.matrix.heading") }}
        </span>
      </div>
    </div>

    <!-- 浅色深松石绿表头 + 纯白悬浮矩阵 / 深色 Linear 曜石黑表格 + 金属细边 -->
    <Motion
      as="div"
      data-test="matrix-table-card"
      :initial="skipEntranceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }"
      :while-in-view="{ opacity: 1, y: 0 }"
      :in-view-options="{ once: true, amount: 0.15 }"
      :transition="skipEntranceMotion ? { duration: 0 } : LANDING_SPRING"
      class="rounded-2xl border border-[#0F4C3A]/15 bg-white shadow-[0_14px_36px_-14px_rgba(15,76,58,0.12),0_2px_6px_-1px_rgba(17,24,39,0.04)] dark:border-white/[0.09] dark:bg-[#0E1013] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_50px_-20px_rgba(0,0,0,0.85)]"
    >
      <!-- 桌面端 5 列表头 -->
      <div
        aria-hidden="true"
        class="hidden bg-[#0F4C3A] px-4 py-3 text-xs font-semibold tracking-wide text-white md:grid md:grid-cols-[1.15fr_1.15fr_1.05fr_1.25fr_0.95fr] md:gap-4 md:rounded-t-2xl dark:border-b dark:border-white/[0.08] dark:bg-[#14171C] dark:text-[#8A8F98]"
      >
        <span>{{ t("public.landing.matrix.colSource") }}</span>
        <span>{{ t("public.landing.matrix.colMethod") }}</span>
        <span>{{ t("public.landing.matrix.colSample") }}</span>
        <span>{{ t("public.landing.matrix.colFinding") }}</span>
        <span>{{ t("public.landing.matrix.colEvidence") }}</span>
      </div>

      <!-- 矩阵数据行 -->
      <div class="divide-y divide-[#E5E7EB]/70 dark:divide-white/[0.07]">
        <div
          v-for="row in matrixRows"
          :key="row.id"
          :data-test="`matrix-row-${row.id}`"
          tabindex="0"
          role="button"
          :aria-expanded="activeRowId === row.id"
          class="cursor-pointer transition-[transform,box-shadow,background-color,border-color] duration-200 ease-out motion-reduce:transition-none"
          :class="
            activeRowId === row.id
              ? 'relative z-10 rounded-2xl border border-[#10B981]/45 bg-[#EBFBF5] p-4 shadow-[0_22px_48px_-14px_rgba(15,76,58,0.18),0_4px_12px_-2px_rgba(17,24,39,0.06)] lg:-mx-4 lg:scale-[1.012] lg:px-6 lg:py-4 dark:border-[#6E95FF]/42 dark:bg-[#131823] dark:shadow-[inset_0_1px_0_rgba(165,192,255,0.2),0_24px_54px_-16px_rgba(0,0,0,0.92)]'
              : 'bg-white px-4 py-3.5 first:rounded-t-2xl last:rounded-b-2xl hover:bg-[#FAF9F6] md:first:rounded-t-none dark:bg-[#0E1013] dark:hover:bg-[#14171C]'
          "
          @mouseenter="onRowMouseEnter(row.id)"
          @mouseleave="onRowMouseLeave"
          @click="activateRow(row.id)"
          @keydown.enter="onRowKeydown($event, row.id)"
          @keydown.space="onRowKeydown($event, row.id)"
        >
          <div class="grid gap-3 md:grid-cols-[1.15fr_1.15fr_1.05fr_1.25fr_0.95fr] md:items-start md:gap-4">
            <!-- 列 1：文献来源 -->
            <div class="min-w-0">
              <p class="text-xs font-semibold text-[#111827] dark:text-[#F7F8F8]">
                {{ row.authorYear }}
              </p>
              <p class="mt-0.5 text-[11px] leading-snug text-[#4B5563] dark:text-[#8A8F98]">
                {{ row.title }}
              </p>
              <span
                class="mt-1.5 inline-flex items-center gap-1 rounded border border-[#E5E7EB] bg-white/85 px-1.5 py-0.5 text-[10px] font-medium text-[#4B5563] tabular-nums dark:border-white/[0.09] dark:bg-white/[0.04] dark:text-[#B4BAC5]"
              >
                <LandingSourceLogo
                  :brand="sourceToBrand(row.source)"
                  variant="icon"
                  class="text-[#0F4C3A] dark:text-[#C9CFD9]"
                />
                <span>{{ row.source }} · {{ row.year }}</span>
              </span>
            </div>

            <!-- 列 2：研究方法 -->
            <button
              type="button"
              :data-test="`matrix-cell-${row.id}-method`"
              class="rounded-lg p-1.5 text-left text-xs leading-relaxed transition-colors hover:bg-white/75 dark:hover:bg-white/[0.05]"
              :class="
                activeRowId === row.id && activeField === 'method'
                  ? 'bg-white/90 font-medium text-[#0F4C3A] ring-1 ring-[#10B981]/40 dark:bg-[#5B8AF5]/16 dark:text-[#C7DAFF] dark:ring-[#6E95FF]/45'
                  : 'text-[#374151] dark:text-[#C9CFD9]'
              "
              @click.stop="inspectCell(row.id, 'method')"
            >
              <span class="mb-0.5 block text-[10px] font-semibold text-[#6B7280] md:hidden dark:text-[#8A8F98]">
                {{ t("public.landing.matrix.colMethod") }}
              </span>
              {{ row.method.text }}
            </button>

            <!-- 列 3：样本量 / 数据集 -->
            <button
              type="button"
              :data-test="`matrix-cell-${row.id}-sample`"
              class="rounded-lg p-1.5 text-left text-xs leading-relaxed tabular-nums transition-colors hover:bg-white/75 dark:hover:bg-white/[0.05]"
              :class="
                activeRowId === row.id && activeField === 'sample'
                  ? 'bg-white/90 font-medium text-[#0F4C3A] ring-1 ring-[#10B981]/40 dark:bg-[#5B8AF5]/16 dark:text-[#C7DAFF] dark:ring-[#6E95FF]/45'
                  : 'text-[#374151] dark:text-[#C9CFD9]'
              "
              @click.stop="inspectCell(row.id, 'sample')"
            >
              <span class="mb-0.5 block text-[10px] font-semibold text-[#6B7280] md:hidden dark:text-[#8A8F98]">
                {{ t("public.landing.matrix.colSample") }}
              </span>
              {{ row.sample.text }}
            </button>

            <!-- 列 4：核心指标 / 关键结论 -->
            <button
              type="button"
              :data-test="`matrix-cell-${row.id}-finding`"
              class="rounded-lg p-1.5 text-left text-xs leading-relaxed tabular-nums transition-colors hover:bg-white/75 dark:hover:bg-white/[0.05]"
              :class="
                activeRowId === row.id && activeField === 'finding'
                  ? 'bg-white/90 font-semibold text-[#0F4C3A] ring-1 ring-[#10B981]/40 dark:bg-[#5B8AF5]/16 dark:text-[#C7DAFF] dark:ring-[#6E95FF]/45'
                  : 'font-medium text-[#111827] dark:text-[#F7F8F8]'
              "
              @click.stop="inspectCell(row.id, 'finding')"
            >
              <span class="mb-0.5 block text-[10px] font-semibold text-[#6B7280] md:hidden dark:text-[#8A8F98]">
                {{ t("public.landing.matrix.colFinding") }}
              </span>
              {{ row.finding.text }}
            </button>

            <!-- 列 5：证据链原文与置信星级 -->
            <div class="flex flex-col items-start gap-1 text-xs">
              <span class="block text-[10px] font-semibold text-[#6B7280] md:hidden dark:text-[#8A8F98]">
                {{ t("public.landing.matrix.colEvidence") }}
              </span>
              <span class="font-mono text-[11px] font-medium text-[#0F4C3A] dark:text-[#93B4FF]">
                {{ row.finding.section }}
              </span>
              <div class="flex items-center gap-0.5 text-[#D97706] dark:text-amber-400" aria-hidden="true">
                <Star
                  v-for="n in row.confidenceStars"
                  :key="n"
                  :size="11"
                  class="fill-current"
                />
              </div>
              <span class="text-[10px] font-medium text-[#4B5563] tabular-nums dark:text-[#8A8F98]">
                {{ row.confidenceTag }}
              </span>
            </div>
          </div>

          <!-- 0fr ↔ 1fr 平滑无硬跳展开：紧凑双栏 [提取放大] 穿透条 + 荧光原文微切片 -->
          <AnimatedCollapse :open="activeRowId === row.id">
            <div
              data-test="matrix-breakout-detail"
              class="mt-3.5 border-t border-[#10B981]/25 pt-3 dark:border-white/[0.08]"
              @click.stop
            >
              <div class="grid gap-3 lg:grid-cols-[1.05fr_1.25fr] lg:items-center">
                <!-- 左栏：提取放大摘要 + 4 维度迷你切换胶囊 -->
                <div class="space-y-2">
                  <p class="inline-flex flex-wrap items-center gap-2 text-xs text-[#0F4C3A] dark:text-[#D5DFEE]">
                    <span class="inline-flex items-center gap-1 rounded-md bg-[#0F4C3A] px-2 py-0.5 text-[11px] font-semibold text-white dark:bg-[#5B8AF5] dark:text-[#08090A]">
                      <Search :size="11" aria-hidden="true" />
                      {{ t("public.landing.matrix.zoomBadge") }}
                    </span>
                    <span class="font-medium">{{ row.breakoutNote }}</span>
                  </p>

                  <div
                    class="flex flex-wrap items-center gap-1.5"
                    role="group"
                    :aria-label="t('public.landing.matrix.switchFieldAria', { author: row.authorYear })"
                  >
                    <button
                      v-for="field in fieldMeta"
                      :key="field.key"
                      type="button"
                      :data-test="`matrix-detail-tab-${row.id}-${field.key}`"
                      :aria-pressed="activeField === field.key"
                      class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                      :class="
                        activeField === field.key
                          ? 'bg-[#0F4C3A] text-white dark:bg-[#F7F8F8] dark:font-semibold dark:text-[#08090A]'
                          : 'bg-white/85 text-[#4B5563] hover:text-[#0F4C3A] dark:border dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-[#8A8F98] dark:hover:text-[#F7F8F8]'
                      "
                      @click.stop="inspectCell(row.id, field.key)"
                    >
                      {{ field.label }}
                    </button>
                  </div>
                </div>

                <!-- 右栏：原文微切片 -->
                <div
                  data-test="matrix-quote-panel"
                  class="rounded-xl border border-[#10B981]/25 bg-white/95 px-3.5 py-2.5 text-xs dark:border-white/[0.09] dark:bg-[#0B0D11]"
                >
                  <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span class="inline-flex items-center gap-1 font-semibold text-[#0F4C3A] dark:text-[#93B4FF]">
                      <Quote :size="11" aria-hidden="true" />
                      {{ t("public.landing.matrix.quoteLocatePrefix", { field: activeFieldMeta.label, section: activeQuote.section }) }}
                    </span>
                    <span
                      v-if="activeField === 'limitation'"
                      class="text-[#6B7280] dark:text-[#8A8F98]"
                    >
                      {{ row.limitation.text }}
                    </span>
                  </div>
                  <p class="mt-1.5 font-mono text-[11px] leading-relaxed text-[#1F2937] dark:text-[#E5E7EB]">
                    <mark
                      :key="`mq-${row.id}-${activeField}-${quoteFlashKey}`"
                      class="vp-matrix-hl rounded px-1 py-0.5 text-[#111827] dark:text-[#F7F8F8]"
                      :class="!reduced ? 'vp-matrix-hl-animate' : ''"
                    >“{{ activeQuote.quote }}”</mark>
                  </p>
                </div>
              </div>
            </div>
          </AnimatedCollapse>
        </div>
      </div>
    </Motion>
  </section>
</template>

<style>
.vp-matrix-hl {
  background-color: transparent;
  background-image: linear-gradient(120deg, rgba(254, 240, 138, 0.65) 0%, rgba(254, 240, 138, 0.65) 100%);
  background-repeat: no-repeat;
  background-position: 0 55%;
  background-size: 100% 90%;
}

.dark .vp-matrix-hl {
  background-image: linear-gradient(120deg, rgba(91, 138, 245, 0.28) 0%, rgba(91, 138, 245, 0.28) 100%);
}

.vp-matrix-hl-animate {
  animation: vp-matrix-sweep 360ms cubic-bezier(0.16, 1, 0.3, 1) both;
}

@keyframes vp-matrix-sweep {
  from {
    background-size: 0% 90%;
  }
  to {
    background-size: 100% 90%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vp-matrix-hl-animate {
    animation: none;
    background-size: 100% 90%;
  }
}
</style>
