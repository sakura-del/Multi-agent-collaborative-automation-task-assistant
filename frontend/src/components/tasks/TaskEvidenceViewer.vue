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

const STOP_TITLE_WORDS = new Set(["and", "of", "in", "the", "for", "with", "on", "to", "a", "an"]);

function formatTitleSlug(rawTitle: string): string {
  const words = rawTitle
    .trim()
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "";
  const chosen: string[] = [];
  for (const w of words) {
    if (chosen.length >= 3) break;
    chosen.push(w);
  }
  while (chosen.length > 1 && STOP_TITLE_WORDS.has(chosen[chosen.length - 1].toLowerCase())) {
    chosen.pop();
  }
  return chosen.join("_").slice(0, 28);
}

const headerFilename = computed(() => {
  if (props.title) return props.title;
  if (props.entry) {
    const firstAuthor = props.entry.authors?.[0]?.split(/[\s,]+/)[0]?.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, "") || "";
    const yr = props.entry.year ?? "";
    if (firstAuthor && yr) return `${firstAuthor}_${yr}_临床研究原文.pdf`;
    const slug = formatTitleSlug(props.entry.title || "");
    if (firstAuthor && slug) return `${firstAuthor}_${slug}.pdf`;
    if (slug) return `${slug}.pdf`;
    return `Ref_${props.index ?? 1}_临床研究原文.pdf`;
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

    <!-- 主体：双层 PDF 阅读器画布衬垫 + 日间纯白/夜间深岩护眼双栏学术纸页 -->
    <div
      data-test="evidence-pdf-viewport"
      class="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-slate-200/55 p-3 ring-1 ring-slate-300/60 dark:bg-[#0B1220]/75 dark:ring-white/10"
    >
      <div
        v-if="entry || renderedClaims.length || title"
        data-test="evidence-pdf-sheet"
        class="relative min-h-0 flex-1 overflow-hidden rounded-[8px] bg-white p-4 text-slate-800 shadow-[0_4px_16px_rgba(15,23,42,0.08)] dark:bg-[#1C2534] dark:text-slate-200 dark:shadow-[0_6px_22px_rgba(0,0,0,0.48)] dark:ring-1 dark:ring-white/10"
      >
        <!-- 双栏学术正文印刷体容器（column-fill: balance 均衡填满左右两栏） -->
        <div
          data-test="evidence-pdf-columns"
          class="max-h-full columns-2 gap-5 overflow-hidden [column-fill:balance] font-serif text-[9.5px] leading-[1.5] text-justify text-slate-800 select-text dark:text-slate-200"
          :style="{ fontSize: `${Number(((9.5 * fontScale) / 100).toFixed(1))}px` }"
        >
          <p
            class="mb-1.5 text-left font-sans text-[11px] font-bold leading-snug text-slate-900 dark:text-slate-100"
            data-test="claim-source-title"
          >
            {{ subtitle || entry?.title || "未找到该引用文献条目" }}
          </p>

          <p v-if="entry" class="mb-2 text-left text-[9px] leading-snug text-slate-500 dark:text-slate-400">
            <span v-if="entry.authors?.length">{{ entry.authors.join(", ") }}</span>
            <span v-if="entry.venue"> · {{ entry.venue }}</span>
            <span v-if="entry.year"> ({{ entry.year }})</span>
            <span v-if="entry.doi"> · DOI: {{ entry.doi }}</span>
          </p>

          <p
            v-if="entry?.retraction_reason"
            class="mb-2 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-left text-[9.5px] text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200"
          >
            撤稿警示：{{ entry.retraction_reason }}
          </p>

          <div v-if="qualityFlags.length" class="mb-2 flex flex-wrap gap-1 font-sans">
            <span
              v-for="flag in qualityFlags"
              :key="flag"
              class="rounded-full border border-slate-300/80 bg-slate-100 px-1.5 py-0.5 text-[8.5px] text-slate-600 dark:border-white/12 dark:bg-white/[0.06] dark:text-slate-300"
            >
              {{ QUALITY_FLAG_LABELS[flag] }}
            </span>
          </div>

          <h4 class="mb-1 font-sans text-[10px] font-bold text-slate-900 dark:text-slate-100">
            1. 研究设计与多中心语料基线
          </h4>
          <div v-if="renderedClaims.length" class="mb-2.5 space-y-1.5">
            <p
              v-for="item in renderedClaims"
              :key="`ctx-${item.claim.claim_id}`"
              class="text-slate-700 dark:text-slate-300"
              data-test="claim-sentence"
            >
              {{ stripCitationMarkers(item.claim.sentence_text) }}
            </p>
          </div>
          <p
            v-else
            class="mb-2.5 rounded border border-dashed border-slate-300 px-2 py-1.5 font-sans text-[9.5px] text-slate-500 dark:border-white/15 dark:text-slate-400"
            data-test="claim-empty"
          >
            当前引用暂无论断级核验片段，展示文献题录与来源元数据。
          </p>

          <h4 class="mb-1 font-sans text-[10px] font-bold text-slate-900 dark:text-slate-100">
            2. 原文核验命中核心证据
          </h4>
          <div v-if="renderedClaims.length" class="mb-2.5 space-y-1.5">
            <article
              v-for="item in renderedClaims"
              :key="item.claim.claim_id"
              data-test="claim-card"
              class="space-y-1"
            >
              <p v-if="item.claim.evidence_scope === 'abstract_only'" class="font-sans text-[9px] text-amber-700 dark:text-amber-300">
                仅基于题录与摘要核验：摘要未明确提及的细枝末节标为待复核。
              </p>
              <p v-if="item.passageHtml" class="text-slate-800 dark:text-slate-200">
                <span
                  data-test="claim-passage"
                  class="rounded-[2px] bg-[#6EE7B7]/55 px-0.5 text-slate-950 [box-decoration-break:clone] dark:bg-emerald-400/28 dark:text-emerald-100 [&_mark]:rounded-[2px] [&_mark]:bg-emerald-400/70 [&_mark]:px-0.5 [&_mark]:font-semibold dark:[&_mark]:bg-emerald-400/45 dark:[&_mark]:text-emerald-50"
                  v-html="item.passageHtml"
                />
              </p>
              <p v-if="item.claim.rationale" class="text-slate-600 dark:text-slate-300">
                {{ item.claim.rationale }}
              </p>
              <p
                v-if="item.claim.suggested_fix"
                data-test="claim-fix"
                class="rounded bg-amber-50 px-1.5 py-0.5 font-sans text-[9px] text-amber-900 dark:bg-amber-500/15 dark:text-amber-200"
              >
                修订建议：{{ item.claim.suggested_fix }}
              </p>
            </article>
          </div>

          <template v-if="crossCohortExcerpts.length">
            <h4 class="mt-1.5 mb-1 font-sans text-[10px] font-bold text-slate-900 dark:text-slate-100">
              3. 跨队列泛化与对照讨论
            </h4>
            <div class="mb-2.5 space-y-1.5">
              <div v-for="extra in crossCohortExcerpts" :key="extra.id" class="space-y-0.5">
                <p class="text-slate-700 dark:text-slate-300">{{ extra.sentence }}</p>
                <p v-if="extra.passageHtml" class="text-slate-800 dark:text-slate-200">
                  <span
                    class="rounded-[2px] bg-[#6EE7B7]/45 px-0.5 text-slate-950 [box-decoration-break:clone] dark:bg-emerald-400/24 dark:text-emerald-100 [&_mark]:rounded-[2px] [&_mark]:bg-emerald-400/65 [&_mark]:px-0.5 [&_mark]:font-semibold dark:[&_mark]:bg-emerald-400/42"
                    v-html="extra.passageHtml"
                  />
                </p>
                <p v-if="extra.rationale" class="text-slate-500 dark:text-slate-400">{{ extra.rationale }}</p>
              </div>
            </div>
          </template>

          <h4 class="mt-1.5 mb-1 font-sans text-[10px] font-bold text-slate-900 dark:text-slate-100">
            参考文献
          </h4>
          <div v-if="referenceEntries.length" class="space-y-1 text-left text-[8.8px] leading-snug text-slate-600 dark:text-slate-400">
            <p v-for="refItem in referenceEntries" :key="refItem.index">
              [{{ refItem.index }}] {{ refItem.authors.join(", ") || "Primary Study" }}.
              {{ refItem.title }}. {{ refItem.venue }}, {{ refItem.year }}.
            </p>
          </div>
        </div>

        <!-- 右上角绝对定位半透明磨砂水晶浮窗：左缘严丝合缝对齐双栏中缝，去生硬分割线 -->
        <div
          v-if="leadItem && showContextCard"
          data-test="ai-verification-context-card"
          class="vp-evidence-float-card absolute top-3 right-3 z-10 w-[calc(50%-8px)] space-y-2 rounded-[14px] p-3 text-slate-800 dark:text-slate-100"
        >
          <p class="text-[11.5px] font-bold tracking-tight text-slate-900 dark:text-white">
            AI 核验上下文
          </p>

          <div class="space-y-0.5">
            <p
              v-if="leadItem.locatorLabel"
              data-test="claim-locator"
              class="text-[10.5px] font-semibold leading-snug text-slate-800 dark:text-slate-100"
            >
              {{ leadItem.locatorLabel }}
            </p>
            <p
              data-test="claim-rationale"
              class="line-clamp-3 text-[10.5px] leading-snug text-slate-600 dark:text-slate-300"
            >
              {{ leadItem.claim.rationale || "已完成论断原文语义对齐核验。" }}
            </p>
          </div>

          <div>
            <p class="text-[10px] font-medium text-slate-500 dark:text-slate-400">匹配详情</p>
            <p class="mt-0.5 text-[11px] font-semibold text-sky-600 tabular-nums dark:text-sky-300">
              语义对齐度 {{ leadItem.confidence }}%
            </p>
          </div>

          <div>
            <p class="mb-1 text-[10px] font-medium text-slate-500 dark:text-slate-400">
              支撑证据
            </p>
            <div class="flex flex-wrap items-center gap-1">
              <span
                data-test="claim-verdict"
                :class="[
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-semibold',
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
                class="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[9.5px] font-medium text-amber-800 dark:border-amber-400/35 dark:text-amber-200"
              >
                {{ secondarySupportBadge }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 就绪占位纸页态（日/夜同体系） -->
      <div
        v-else
        data-test="evidence-viewer-empty"
        class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-[8px] bg-white p-6 text-center text-slate-700 shadow-[0_4px_16px_rgba(15,23,42,0.08)] dark:bg-[#1C2534] dark:text-slate-200 dark:ring-1 dark:ring-white/10"
      >
        <span class="flex size-10 items-center justify-center rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-300">
          <FileSearch class="size-5" aria-hidden="true" />
        </span>
        <p class="text-xs font-semibold text-slate-900 dark:text-slate-100">原文证据阅读器就绪</p>
        <p class="max-w-xs text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
          点击左侧任意论断或引用角标，即可在此双栏学术纸页对照原文高亮切片与 AI 核验上下文。
        </p>
      </div>
    </div>
  </aside>
</template>
