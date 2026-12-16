<script setup lang="ts">
/**
 * 界面 5-2 右列通高吸顶大舱：原文证据阅读器（Evidence Viewer）+ AI 核验上下文悬浮晶卡。
 *
 * 桌面宽屏（xl）常驻吸顶展示，与左列综述正文联动；完整保留 claim-card / claim-verdict /
 * claim-sentence / claim-passage / claim-rationale / claim-locator / claim-prev-citation /
 * claim-next-citation / claim-locate-paper / claim-source-title 等全部测试契约。
 * 注意：内嵌白底纸页与右上浮窗严禁手写 backdrop-blur-*，防止嵌套黑底预乘变灰。
 */
import { computed, ref } from "vue";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileSearch,
  LocateFixed,
  ZoomIn,
  ZoomOut,
} from "lucide-vue-next";

import type { BibliographyEntry, ClaimCheckResult } from "@/api/types";
import { highlightQuote } from "@/utils/claim-highlight";
import {
  CLAIM_VERDICT_LABELS,
  CLAIM_VERDICT_TONES,
  claimSeverity,
  formatEvidenceLocator,
} from "@/utils/claim-verdict";
import { QUALITY_FLAG_LABELS, parseQualityFlags, stripCitationMarkers } from "@/utils/citation-quality";

const props = defineProps<{
  index: number | null;
  entry: BibliographyEntry | null;
  claims: ClaimCheckResult[];
  title?: string | null;
  subtitle?: string | null;
  availableIndices?: number[];
  locateIndex?: number | null;
}>();

const emit = defineEmits<{
  selectCitation: [index: number];
  locateInPaper: [index: number];
}>();

const fontScale = ref<number>(100);

function zoomIn(): void {
  fontScale.value = Math.min(125, fontScale.value + 10);
}

function zoomOut(): void {
  fontScale.value = Math.max(90, fontScale.value - 10);
}

const orderedIndices = computed(() => props.availableIndices ?? []);
const currentPos = computed(() =>
  props.index === null ? -1 : orderedIndices.value.indexOf(props.index),
);
const canSwitchCitations = computed(
  () => props.index !== null && orderedIndices.value.length > 1 && currentPos.value >= 0,
);
const hasPrevCitation = computed(() => canSwitchCitations.value && currentPos.value > 0);
const hasNextCitation = computed(
  () => canSwitchCitations.value && currentPos.value < orderedIndices.value.length - 1,
);
const effectiveLocateIndex = computed(() => props.index ?? props.locateIndex ?? null);

function goPrevCitation(): void {
  if (!hasPrevCitation.value) return;
  const target = orderedIndices.value[currentPos.value - 1];
  if (typeof target === "number") emit("selectCitation", target);
}

function goNextCitation(): void {
  if (!hasNextCitation.value) return;
  const target = orderedIndices.value[currentPos.value + 1];
  if (typeof target === "number") emit("selectCitation", target);
}

const sortedClaims = computed(() =>
  [...props.claims].sort((a, b) => claimSeverity(a.verdict) - claimSeverity(b.verdict)),
);

const qualityFlags = computed(() => parseQualityFlags(props.entry?.quality_flags));

const safeUrl = computed(() => {
  const url = props.entry?.url ?? null;
  return url && /^https?:\/\//i.test(url) ? url : null;
});

const renderedClaims = computed(() =>
  sortedClaims.value.map((claim) => {
    const passage = stripCitationMarkers(claim.evidence_passage ?? "");
    const highlighted = passage
      ? highlightQuote(passage, claim.evidence_quote)
      : { html: "", matched: false };
    return {
      claim,
      label: CLAIM_VERDICT_LABELS[claim.verdict],
      tone: CLAIM_VERDICT_TONES[claim.verdict],
      confidence: Math.round(claim.confidence * 100),
      passageHtml: highlighted.html,
      quoteMissing: Boolean(claim.evidence_quote) && !highlighted.matched,
      locatorLabel: formatEvidenceLocator(claim.locator),
    };
  }),
);

const leadItem = computed(() => renderedClaims.value[0] ?? null);

const headerFilename = computed(() => {
  if (props.title) return props.title;
  if (props.entry?.title) return props.entry.title;
  if (props.index !== null) return `参考文献 [${props.index}]`;
  return "等待选择论断或文献";
});
</script>

<template>
  <aside
    data-test="task-evidence-viewer"
    aria-label="原文证据阅读器"
    class="vp-glass-tray vp-command-hub-surface flex flex-col gap-3 rounded-[22px] p-4 xl:sticky xl:top-[4.5rem]"
  >
    <!-- 顶栏 -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0 flex-1">
        <p class="truncate text-[13.5px] font-semibold text-foreground" data-test="evidence-viewer-title">
          原文证据阅读器 · {{ headerFilename }}
        </p>
      </div>
      <a
        v-if="safeUrl"
        :href="safeUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex shrink-0 items-center gap-1 rounded-[8px] border border-slate-200/90 bg-white/90 px-2 py-1 text-[11px] font-medium text-primary hover:bg-white dark:border-white/12 dark:bg-white/[0.06]"
      >
        <ExternalLink class="size-3" aria-hidden="true" />
        <span>原文</span>
      </a>
    </div>

    <!-- 阅读控制条：定位 + 缩放 + 上下切换 + 正文反向定位 -->
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-slate-200/85 bg-white/88 px-3 py-1.5 text-xs dark:border-white/10 dark:bg-white/[0.045]">
      <span class="font-medium text-muted-foreground tabular-nums">
        {{
          leadItem?.locatorLabel
            ? leadItem.locatorLabel
            : index !== null
              ? `引用 [${index}] · 题录与摘要核验`
              : "未选中引用"
        }}
      </span>

      <div class="flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-label="缩小字号"
          class="inline-flex size-6 items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-white/10"
          @click="zoomOut"
        >
          <ZoomOut class="size-3.5" aria-hidden="true" />
        </button>
        <span class="min-w-8 text-center text-[11px] text-muted-foreground tabular-nums">{{ fontScale }}%</span>
        <button
          type="button"
          aria-label="放大字号"
          class="inline-flex size-6 items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-white/10"
          @click="zoomIn"
        >
          <ZoomIn class="size-3.5" aria-hidden="true" />
        </button>

        <template v-if="canSwitchCitations">
          <span class="mx-1 h-3.5 w-px bg-slate-200 dark:bg-white/14" aria-hidden="true" />
          <button
            type="button"
            data-test="claim-prev-citation"
            :disabled="!hasPrevCitation"
            class="inline-flex h-6 items-center gap-0.5 rounded-[7px] border border-slate-200/85 bg-white/90 px-1.5 text-[11px] font-medium disabled:opacity-45 dark:border-white/12 dark:bg-white/[0.06]"
            @click="goPrevCitation"
          >
            <ChevronLeft class="size-3" aria-hidden="true" />
            <span>上一条</span>
          </button>
          <span class="px-1 text-[11px] text-muted-foreground tabular-nums">
            {{ currentPos + 1 }}/{{ orderedIndices.length }}
          </span>
          <button
            type="button"
            data-test="claim-next-citation"
            :disabled="!hasNextCitation"
            class="inline-flex h-6 items-center gap-0.5 rounded-[7px] border border-slate-200/85 bg-white/90 px-1.5 text-[11px] font-medium disabled:opacity-45 dark:border-white/12 dark:bg-white/[0.06]"
            @click="goNextCitation"
          >
            <span>下一条</span>
            <ChevronRight class="size-3" aria-hidden="true" />
          </button>
        </template>

        <button
          v-if="effectiveLocateIndex !== null"
          type="button"
          data-test="claim-locate-paper"
          class="ml-1 inline-flex h-6 items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium text-primary hover:bg-sky-500/10"
          @click="emit('locateInPaper', effectiveLocateIndex)"
        >
          <LocateFixed class="size-3" aria-hidden="true" />
          <span>定位正文</span>
        </button>
      </div>
    </div>

    <!-- 学术纸页视口 + 右上 AI 核验上下文浮窗 -->
    <div
      v-if="entry || renderedClaims.length || title"
      class="relative flex flex-col gap-3 rounded-[16px] border border-slate-200/90 bg-white/95 p-4 text-slate-800 shadow-2xs dark:border-white/12 dark:bg-[#111B2D]/90 dark:text-slate-100"
      :style="{ fontSize: `${fontScale}%` }"
    >
      <!-- 右上 AI 核验上下文晶卡（桌面清晰浮现，禁 backdrop-blur） -->
      <div
        v-if="leadItem"
        data-test="ai-verification-context-card"
        class="rounded-[14px] border border-slate-200/90 bg-slate-50/95 p-3 shadow-xs dark:border-white/14 dark:bg-[#18243A]/95"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-[11.5px] font-semibold text-foreground">AI 核验上下文</span>
          <span
            class="rounded-full border px-2 py-0.5 text-[10px] font-semibold"
            :class="leadItem.tone"
            data-test="claim-verdict"
          >
            {{ leadItem.label }}
          </span>
        </div>
        <p class="mt-1 text-[11px] font-medium text-primary tabular-nums">
          置信度 {{ leadItem.confidence }}%
          <span v-if="leadItem.locatorLabel" data-test="claim-locator" class="text-muted-foreground">
            · {{ leadItem.locatorLabel }}
          </span>
        </p>
        <p class="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground" data-test="claim-rationale">
          {{ leadItem.claim.rationale || "模型未给出理由" }}
        </p>
      </div>

      <!-- 文献来源标题与质量徽标 -->
      <div class="space-y-1.5 border-b border-slate-200/80 pb-2.5 dark:border-white/10">
        <p class="text-[13px] font-semibold leading-snug text-foreground" data-test="claim-source-title">
          {{ subtitle || entry?.title || "未找到这条引用的参考文献条目" }}
        </p>
        <div v-if="qualityFlags.length" class="flex flex-wrap gap-1.5">
          <span
            v-for="flag in qualityFlags"
            :key="flag"
            class="rounded-full border px-2 py-0.5 text-[10px]"
            :class="
              flag === 'retracted'
                ? 'border-destructive/30 bg-destructive/10 text-destructive'
                : flag === 'preprint'
                  ? 'border-warning/30 bg-warning/10 text-warning'
                  : 'border-slate-200 bg-slate-100 text-muted-foreground dark:border-white/12 dark:bg-white/[0.06]'
            "
          >
            {{ QUALITY_FLAG_LABELS[flag] }}
          </span>
        </div>
        <p
          v-if="entry?.retraction_reason"
          class="rounded-[8px] border border-destructive/30 bg-destructive/5 px-2.5 py-1 text-[11px] leading-relaxed text-destructive"
        >
          撤稿原因：{{ entry.retraction_reason }}
        </p>
      </div>

      <!-- 全部相关论断与高亮原文切片 -->
      <div class="space-y-2.5">
        <p
          v-if="!renderedClaims.length"
          class="rounded-[12px] border border-dashed border-slate-200/90 px-3 py-4 text-xs leading-relaxed text-muted-foreground dark:border-white/12"
          data-test="claim-empty"
        >
          这条引用还没有论断级核验结论（旧任务，或生成时未启用 LLM 核验）。
        </p>

        <article
          v-for="(item, idx) in renderedClaims"
          :key="item.claim.claim_id"
          class="flex flex-col gap-2 rounded-[12px] border border-slate-200/85 bg-white p-3 dark:border-white/10 dark:bg-white/[0.04]"
          data-test="claim-card"
        >
          <div class="flex items-center justify-between gap-2">
            <span
              v-if="idx > 0"
              class="rounded-full border px-2 py-0.5 text-[10px] font-medium"
              :class="item.tone"
              data-test="claim-verdict"
            >
              {{ item.label }}
            </span>
            <span v-else class="text-[10.5px] font-semibold text-muted-foreground">对应论断原文</span>
            <span class="text-[10.5px] text-muted-foreground tabular-nums">把握 {{ item.confidence }}%</span>
          </div>

          <p class="text-xs leading-relaxed text-foreground" data-test="claim-sentence">
            {{ item.claim.sentence_text }}
          </p>

          <p v-if="item.claim.evidence_scope === 'abstract_only'" class="text-[10.5px] text-warning">
            仅有题录/摘要，未读全文：摘要未提及的细节只能判「无法核验」。
          </p>

          <p
            v-if="idx > 0"
            class="text-[11px] leading-relaxed text-muted-foreground"
            data-test="claim-rationale"
          >
            {{ item.claim.rationale || "模型未给出理由" }}
          </p>

          <p
            v-if="item.claim.suggested_fix"
            class="rounded-[8px] bg-slate-100/90 px-2.5 py-1.5 text-[11px] leading-relaxed text-foreground dark:bg-white/[0.06]"
            data-test="claim-fix"
          >
            建议：{{ item.claim.suggested_fix }}
          </p>

          <p
            v-if="idx > 0 && item.locatorLabel"
            class="inline-flex w-fit items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-muted-foreground dark:border-white/12 dark:bg-white/[0.05]"
            data-test="claim-locator"
          >
            出处定位：{{ item.locatorLabel }}
          </p>

          <div v-if="item.passageHtml" class="flex flex-col gap-1">
            <p class="text-[10.5px] font-semibold text-muted-foreground">命中原文切片</p>
            <p
              class="vp-evidence-highlight rounded-[10px] border border-emerald-500/25 px-3 py-2 text-[11.5px] leading-relaxed [&_mark]:rounded [&_mark]:bg-emerald-400/35 [&_mark]:px-1 [&_mark]:font-medium [&_mark]:text-slate-900 dark:border-emerald-400/25 dark:[&_mark]:bg-emerald-400/25 dark:[&_mark]:text-emerald-100"
              data-test="claim-passage"
              v-html="item.passageHtml"
            />
            <p v-if="item.quoteMissing" class="text-[10px] text-muted-foreground">
              未在片段中定位到原引句（可能被模型改写，未做荧光高亮）。
            </p>
          </div>
        </article>
      </div>
    </div>

    <!-- 任务尚在规划/运行中或未选中任何论断时的清晰就绪态 -->
    <div
      v-else
      data-test="evidence-viewer-empty"
      class="flex min-h-[260px] flex-col items-center justify-center gap-2 rounded-[16px] border border-dashed border-slate-200/90 bg-white/86 p-6 text-center dark:border-white/12 dark:bg-white/[0.035]"
    >
      <span class="flex size-10 items-center justify-center rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-400">
        <FileSearch class="size-5" aria-hidden="true" />
      </span>
      <p class="text-xs font-semibold text-foreground">原文证据阅读器就绪</p>
      <p class="max-w-xs text-[11.5px] leading-relaxed text-muted-foreground">
        在左侧综述正文中点击任意引用角标 <code class="rounded bg-slate-100 px-1 dark:bg-white/10">[1]</code> 或句级核验胶囊，即可在此实时对照原文页码片段与 AI 核验依据。
      </p>
    </div>
  </aside>
</template>
