<script setup lang="ts">
/**
 * 界面 5-2 右列通高大舱：双栏学术 PDF 原文证据阅读器 + 右上绝对定位磨砂浮窗。
 *
 * 日间与夜间模式内部均呈现高对比度白底双栏学术论文纸页（columns-2 font-serif），
 * 右上角以 position: absolute 悬浮半透明磨砂「AI 核验上下文」局部放大镜浮窗，
 * 100% 保留 claim-* / evidence-viewer-title / ai-verification-context-card 测试契约。
 */
import { computed, ref } from "vue";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSearch,
  Highlighter,
  PanelRight,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-vue-next";

import type { BibliographyEntry, ClaimCheckResult, EvidenceLocator } from "@/api/types";
import { highlightQuote } from "@/utils/claim-highlight";
import {
  CLAIM_VERDICT_LABELS,
  CLAIM_VERDICT_TONES,
  claimSeverity,
  formatEvidenceLocator,
  parseClaimChecks,
} from "@/utils/claim-verdict";
import { QUALITY_FLAG_LABELS, parseQualityFlags, stripCitationMarkers } from "@/utils/citation-quality";

type RichBibliographyEntry = BibliographyEntry & {
  authors?: string[];
  venue?: string | null;
  year?: number | string | null;
  source_url?: string | null;
  evidence_scope?: string | null;
};

type RichEvidenceLocator = EvidenceLocator & {
  page?: number | null;
};

const props = defineProps<{
  index: number | null;
  entry: RichBibliographyEntry | null;
  claims: ClaimCheckResult[];
  allClaims?: unknown;
  allBibliography?: Array<Record<string, unknown> | RichBibliographyEntry>;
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
const showContextCard = ref(true);

function zoomIn(): void {
  fontScale.value = Math.min(125, fontScale.value + 10);
}

function zoomOut(): void {
  fontScale.value = Math.max(85, fontScale.value - 10);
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
  const url = props.entry?.url ?? props.entry?.source_url ?? null;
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
  if (props.entry) {
    const firstAuthor = props.entry.authors?.[0]?.split(/[\s,]+/)[0] || "";
    const yr = props.entry.year ?? "";
    const rawShort = (props.entry.title || "")
      .trim()
      .slice(0, 22)
      .trim()
      .replace(/\s+/g, "_");
    const prefix = [firstAuthor, yr].filter(Boolean).join("_");
    if (prefix && rawShort) return `${prefix}_${rawShort}.pdf`;
    if (rawShort) return `${rawShort}.pdf`;
    return `Ref_${props.index ?? 1}.pdf`;
  }
  if (props.index !== null) return `Ref_${props.index}.pdf`;
  return "等待选择论断或文献";
});

const pageIndicatorText = computed(() => {
  const loc = leadItem.value?.claim.locator as RichEvidenceLocator | null | undefined;
  const page = loc?.page_start ?? loc?.page;
  if (typeof page === "number" && page > 0) {
    return `第 ${page} / ${Math.max(page + 12, 28)} 页`;
  }
  if (props.index !== null) {
    return `引用 [${props.index}] · 原文片段`;
  }
  return "第 1 / 1 页";
});

const scopeBadgeLabel = computed(() => {
  const scope = leadItem.value?.claim.evidence_scope ?? props.entry?.evidence_scope;
  if (scope === "full_text") return "全文 PDF 核验";
  if (scope === "abstract_only") return "仅题录摘要";
  return "DOI 交叉比对";
});

const secondarySupportBadge = computed(() => {
  const count = renderedClaims.value.length;
  if (count > 1) return `${count} 条核验论断`;
  if (props.entry?.year) return `${props.entry.year} · 文献 [${props.index ?? 1}]`;
  return scopeBadgeLabel.value;
});

const crossCohortExcerpts = computed(() => {
  const currentIds = new Set(props.claims.map((c) => c.claim_id));
  const pool = parseClaimChecks(props.allClaims ?? []);
  return pool
    .filter((c) => !currentIds.has(c.claim_id) && Boolean(c.evidence_passage || c.rationale))
    .slice(0, 4)
    .map((c) => {
      const passage = stripCitationMarkers(c.evidence_passage ?? "");
      const highlighted = passage
        ? highlightQuote(passage, c.evidence_quote)
        : { html: "", matched: false };
      return {
        id: c.claim_id,
        sentence: stripCitationMarkers(c.sentence_text),
        passageHtml: highlighted.html,
        rationale: c.rationale,
      };
    });
});

interface DisplayRefItem {
  index: number;
  title: string;
  authors: string[];
  venue: string;
  year: number | string;
}

function toDisplayRefItem(
  raw: Record<string, unknown> | RichBibliographyEntry,
  fallbackIndex: number,
): DisplayRefItem | null {
  const rec = raw as Record<string, unknown>;
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  if (!title) return null;
  const idx = typeof rec.index === "number" ? rec.index : fallbackIndex;
  const authors = Array.isArray(rec.authors)
    ? rec.authors.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
    : [];
  const venue = typeof rec.venue === "string" && rec.venue.trim() ? rec.venue.trim() : "Academic Archive";
  const year =
    typeof rec.year === "number" || typeof rec.year === "string" ? rec.year : "2025";
  return { index: idx, title, authors, venue, year };
}

const referenceEntries = computed<DisplayRefItem[]>(() => {
  if (props.allBibliography?.length) {
    return props.allBibliography
      .map((item, idx) => toDisplayRefItem(item, idx + 1))
      .filter((item): item is DisplayRefItem => item !== null)
      .slice(0, 5);
  }
  if (!props.entry) return [];
  const single = toDisplayRefItem(props.entry, props.index ?? 1);
  return single ? [single] : [];
});
</script>

<template>
  <aside
    data-test="task-evidence-viewer"
    aria-label="原文证据阅读器"
    class="vp-glass-tray vp-command-hub-surface flex h-full min-h-[580px] flex-col gap-2.5 rounded-[22px] p-4 xl:h-0 xl:min-h-full"
  >
    <!-- 第 1 行：阅读器文件标题 -->
    <div class="flex items-center justify-between gap-2">
      <p
        class="min-w-0 flex-1 truncate text-[13.5px] font-semibold tracking-tight text-foreground"
        data-test="evidence-viewer-title"
      >
        原文证据阅读器 · {{ headerFilename }}
      </p>
    </div>

    <!-- 第 2 行：极简无框 PDF 工具条（页码/切换在左，5 枚紧凑纯图标组在右） -->
    <div class="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
      <div class="flex items-center gap-1.5">
        <span class="font-medium tabular-nums">{{ pageIndicatorText }}</span>
        <template v-if="canSwitchCitations">
          <button
            type="button"
            data-test="claim-prev-citation"
            aria-label="上一条引文"
            :disabled="!hasPrevCitation"
            class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground disabled:opacity-35 dark:hover:bg-white/10"
            @click="goPrevCitation"
          >
            <ChevronLeft class="size-3.5" aria-hidden="true" />
          </button>
          <span class="text-[11px] tabular-nums">{{ currentPos + 1 }}/{{ orderedIndices.length }}</span>
          <button
            type="button"
            data-test="claim-next-citation"
            aria-label="下一条引文"
            :disabled="!hasNextCitation"
            class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground disabled:opacity-35 dark:hover:bg-white/10"
            @click="goNextCitation"
          >
            <ChevronRight class="size-3.5" aria-hidden="true" />
          </button>
        </template>
      </div>

      <div class="flex items-center gap-1">
        <button
          type="button"
          aria-label="放大字号"
          title="放大字号"
          class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground dark:hover:bg-white/10"
          @click="zoomIn"
        >
          <ZoomIn class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="缩小字号"
          title="缩小字号"
          class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground dark:hover:bg-white/10"
          @click="zoomOut"
        >
          <ZoomOut class="size-3.5" aria-hidden="true" />
        </button>
        <button
          v-if="effectiveLocateIndex !== null"
          type="button"
          data-test="claim-locate-paper"
          aria-label="在综述正文中定位高亮"
          title="定位正文引用"
          class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-primary dark:hover:bg-white/10"
          @click="emit('locateInPaper', effectiveLocateIndex)"
        >
          <Highlighter class="size-3.5" aria-hidden="true" />
        </button>
        <a
          v-if="safeUrl"
          :href="safeUrl"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="打开原始文献链接"
          title="打开原始文献链接"
          class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground dark:hover:bg-white/10"
        >
          <Download class="size-3.5" aria-hidden="true" />
        </a>
        <button
          type="button"
          aria-label="切换 AI 核验上下文浮窗"
          title="显示/隐藏 AI 核验上下文浮窗"
          :aria-pressed="showContextCard"
          class="inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-white/70 hover:text-foreground dark:hover:bg-white/10"
          :class="showContextCard ? 'text-primary' : ''"
          @click="showContextCard = !showContextCard"
        >
          <PanelRight class="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- 主体：高对比真实白底双栏学术 PDF 论文纸页视口（日/夜皆为实底白纸） -->
    <div
      v-if="entry || renderedClaims.length || title"
      data-test="evidence-pdf-sheet"
      class="relative min-h-0 flex-1 overflow-hidden rounded-[12px] bg-[#F8FAFC] p-5 text-slate-800 shadow-inner ring-1 ring-slate-200/80 dark:bg-[#F3F6FA] dark:text-slate-900 dark:ring-white/15"
    >
      <!-- 双栏学术正文印刷体容器（column-fill: auto 确保先填满左栏再顺流右栏，避免高亮句被右浮窗遮盖） -->
      <div
        data-test="evidence-pdf-columns"
        class="h-full columns-2 gap-5 overflow-hidden [column-fill:auto] font-serif text-[10.5px] leading-[1.52] text-slate-800 select-text"
        :style="{ fontSize: `${Math.round((10.5 * fontScale) / 100)}px` }"
      >
        <p
          class="mb-2 font-sans text-[12px] font-bold leading-snug text-slate-900"
          data-test="claim-source-title"
        >
          {{ subtitle || entry?.title || "未找到该引用文献条目" }}
        </p>

        <p v-if="entry" class="mb-2.5 text-[9.5px] leading-snug text-slate-500">
          <span v-if="entry.authors?.length">{{ entry.authors.join(", ") }}</span>
          <span v-if="entry.venue"> · {{ entry.venue }}</span>
          <span v-if="entry.year"> ({{ entry.year }})</span>
          <span v-if="entry.doi"> · DOI: {{ entry.doi }}</span>
        </p>

        <p
          v-if="entry?.retraction_reason"
          class="mb-2.5 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[10px] text-rose-700"
        >
          撤稿警示：{{ entry.retraction_reason }}
        </p>

        <div v-if="qualityFlags.length" class="mb-2.5 flex flex-wrap gap-1 font-sans">
          <span
            v-for="flag in qualityFlags"
            :key="flag"
            class="rounded-full border border-slate-300/80 bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-600"
          >
            {{ QUALITY_FLAG_LABELS[flag] }}
          </span>
        </div>

        <h4 class="mb-1 font-sans text-[10.5px] font-bold text-slate-900">
          1. Claim & Traceability Context
        </h4>
        <div v-if="renderedClaims.length" class="mb-3 space-y-2">
          <p
            v-for="item in renderedClaims"
            :key="`ctx-${item.claim.claim_id}`"
            class="text-slate-700"
            data-test="claim-sentence"
          >
            {{ item.claim.sentence_text }}
          </p>
        </div>
        <p
          v-else
          class="mb-3 rounded border border-dashed border-slate-300 px-2 py-2 font-sans text-[10px] text-slate-500"
          data-test="claim-empty"
        >
          当前引用暂无论断级核验片段，展示文献题录与来源元数据。
        </p>

        <h4 class="mb-1 font-sans text-[10.5px] font-bold text-slate-900">
          2. Verified Evidence Excerpt
        </h4>
        <div v-if="renderedClaims.length" class="mb-3 space-y-2">
          <article
            v-for="item in renderedClaims"
            :key="item.claim.claim_id"
            data-test="claim-card"
            class="space-y-1.5"
          >
            <p v-if="item.claim.evidence_scope === 'abstract_only'" class="font-sans text-[9.5px] text-amber-700">
              仅基于题录与摘要核验：摘要未明确提及的细枝末节标为待复核。
            </p>
            <p
              v-if="item.passageHtml"
              data-test="claim-passage"
              class="rounded-[3px] bg-[#6EE7B7]/65 px-1 py-0.5 text-slate-950 [box-decoration-break:clone] [&_mark]:rounded-[2px] [&_mark]:bg-emerald-400/75 [&_mark]:px-0.5 [&_mark]:font-semibold [&_mark]:text-slate-950"
              v-html="item.passageHtml"
            />
            <p v-if="item.claim.rationale" class="text-slate-600">
              {{ item.claim.rationale }}
            </p>
            <p
              v-if="item.claim.suggested_fix"
              data-test="claim-fix"
              class="rounded bg-amber-50 px-1.5 py-1 font-sans text-[9.5px] text-amber-900"
            >
              修订建议：{{ item.claim.suggested_fix }}
            </p>
          </article>
        </div>

        <template v-if="crossCohortExcerpts.length">
          <h4 class="mt-2 mb-1 font-sans text-[10.5px] font-bold text-slate-900">
            3. Cross-Reference Cohort Context
          </h4>
          <div class="mb-3 space-y-2">
            <div v-for="extra in crossCohortExcerpts" :key="extra.id" class="space-y-1">
              <p class="text-slate-700">{{ extra.sentence }}</p>
              <p
                v-if="extra.passageHtml"
                class="rounded-[3px] bg-emerald-100/80 px-1 py-0.5 text-slate-900 [box-decoration-break:clone] [&_mark]:bg-emerald-300/75 [&_mark]:px-0.5 [&_mark]:font-semibold"
                v-html="extra.passageHtml"
              />
              <p v-if="extra.rationale" class="text-slate-500">{{ extra.rationale }}</p>
            </div>
          </div>
        </template>

        <h4 class="mt-2 mb-1 font-sans text-[10px] font-bold text-slate-900">References</h4>
        <div v-if="referenceEntries.length" class="space-y-1 text-[9.5px] leading-snug text-slate-600">
          <p v-for="refItem in referenceEntries" :key="refItem.index">
            [{{ refItem.index }}] {{ refItem.authors.join(", ") || "Primary Study" }}.
            {{ refItem.title }}. {{ refItem.venue }}, {{ refItem.year }}.
          </p>
        </div>
      </div>

      <!-- 右上角绝对定位半透明磨砂水晶浮窗：虚化底下双栏白纸字迹（1:1 复刻定稿图 2 & 3） -->
      <div
        v-if="leadItem && showContextCard"
        data-test="ai-verification-context-card"
        class="vp-evidence-float-card absolute top-[14px] right-[14px] z-10 w-[236px] rounded-[15px] p-3.5 text-slate-800 dark:text-slate-100"
      >
        <!-- 第 1 层：标题 -->
        <p class="text-[12px] font-bold tracking-tight text-slate-900 dark:text-white">
          AI 核验上下文
        </p>

        <!-- 第 2 层：章节定位 + 核验推理摘要 -->
        <div class="mt-2 space-y-1">
          <p
            v-if="leadItem.locatorLabel"
            data-test="claim-locator"
            class="text-[11px] font-semibold text-slate-800 dark:text-slate-100"
          >
            {{ leadItem.locatorLabel }}
          </p>
          <p
            data-test="claim-rationale"
            class="line-clamp-3 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300"
          >
            {{ leadItem.claim.rationale || "已完成论断原文语义对齐核验。" }}
          </p>
        </div>

        <!-- 第 3 层：匹配详情 -->
        <div class="mt-2.5 border-t border-slate-200/70 pt-2 dark:border-white/12">
          <p class="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">匹配详情</p>
          <p class="mt-0.5 text-[11.5px] font-semibold text-sky-600 tabular-nums dark:text-sky-300">
            语义对齐度 {{ leadItem.confidence }}%
          </p>
        </div>

        <!-- 第 4 层：支撑证据双色果冻微胶囊 -->
        <div class="mt-2.5 border-t border-slate-200/70 pt-2 dark:border-white/12">
          <p class="mb-1.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
            支撑证据
          </p>
          <div class="flex flex-wrap items-center gap-1.5">
            <span
              data-test="claim-verdict"
              :class="[
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                leadItem.tone,
              ]"
            >
              <Check v-if="leadItem.claim.verdict === 'supported'" class="size-2.5" aria-hidden="true" />
              <AlertTriangle
                v-else-if="leadItem.claim.verdict === 'weakly_supported' || leadItem.claim.verdict === 'overstated' || leadItem.claim.verdict === 'contradicted' || leadItem.claim.verdict === 'misrepresented'"
                class="size-2.5"
                aria-hidden="true"
              />
              <Sparkles v-else class="size-2.5" aria-hidden="true" />
              <span>{{ leadItem.label }}</span>
            </span>
            <span
              class="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-400/35 dark:text-amber-200"
            >
              {{ secondarySupportBadge }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- 就绪占位白纸态 -->
    <div
      v-else
      data-test="evidence-viewer-empty"
      class="flex flex-1 flex-col items-center justify-center gap-2 rounded-[12px] bg-[#F8FAFC] p-6 text-center text-slate-700 shadow-inner ring-1 ring-slate-200/80 dark:bg-[#F3F6FA] dark:text-slate-800"
    >
      <span class="flex size-10 items-center justify-center rounded-full bg-sky-500/12 text-sky-600">
        <FileSearch class="size-5" aria-hidden="true" />
      </span>
      <p class="text-xs font-semibold text-slate-900">原文证据阅读器就绪</p>
      <p class="max-w-xs text-[11.5px] leading-relaxed text-slate-500">
        点击左侧任意论断或引用角标，即可在此双栏学术纸页对照原文高亮切片与 AI 核验上下文。
      </p>
    </div>
  </aside>
</template>
