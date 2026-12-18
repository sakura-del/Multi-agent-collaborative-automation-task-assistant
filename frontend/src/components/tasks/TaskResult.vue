<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, reactive, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { BookOpen, Download, FileCode2, FileSearch, FileText } from "lucide-vue-next";
import { Motion, useReducedMotion } from "motion-v";
import { routerKey } from "vue-router";

import { knowledgeApi } from "@/api/knowledge";
import { taskApi, type IdeaCard } from "@/api/tasks";
import { renderTemplate } from "@/api/templates";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import ClaimEvidenceDrawer from "@/components/tasks/ClaimEvidenceDrawer.vue";
import EvidenceMatrixView from "@/components/tasks/EvidenceMatrixView.vue";
import IdeaCardsPanel from "@/components/tasks/IdeaCardsPanel.vue";
import ReferenceVerificationPanel from "@/components/tasks/ReferenceVerificationPanel.vue";
import SurveyDiagramsPanel from "@/components/tasks/SurveyDiagramsPanel.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SPRING_LAYOUT } from "@/lib/ease";
import { toastError, toastSuccess } from "@/lib/toast";
import type {
  Artifact,
  BibliographyEntry,
  EvidenceMatrixCell,
  QualityFlag,
  ReferenceVerificationSummary,
  ReviewReport,
  SaveTaskReferencesOut,
  SubtaskSnapshot,
  VerificationStatus,
} from "@/api/types";
import { parseClaimChecks } from "@/utils/claim-verdict";
import {
  QUALITY_FLAG_LABELS,
  decorateCitationMarkers,
  parseQualityFlags,
  parseSourceType,
  retractedIndices,
} from "@/utils/citation-quality";
import { renderMarkdown } from "@/utils/markdown";
import { MANUSCRIPT_REVIEW_PREFILL_KEY } from "@/utils/prompt-router";

// 结果视图：左侧正文（Markdown 渲染成排版 + 可切源码），右侧克制的元数据栏。
//
// ## 为什么不再用纯文本
//
// 原先用 `<pre>{{ final_markdown }}</pre>`，注释写的原因是「不用 v-html」
// （安全考虑）。但用户看到的是一篇**带井号和星号的综述** —— 这是核心产出页，
// 可读性影响最大。
//
// 现在改为 marked + DOMPurify 两段式（见 utils/markdown.ts）：
// 渲染成排版，同时消毒；环境不支持可靠消毒时降级为转义纯文本。
// 这样既保住安全底线，又不是把 Markdown 原样摆在用户面前。
const props = defineProps<{
  taskId: string;
  taskTitle?: string | null;
  report: ReviewReport;
  artifacts?: Artifact[];
  /** Phase 2：任务工作流预设；thesis_proposal 任务不再显示「生成开题报告」入口 */
  workflowPreset?: string | null;
  /**
   * 任务快照的节点输出（全文获取 Phase B · Task B5）。
   * 检索节点的全文统计在 `output.execution_result.stats.fulltext_summary`；
   * 不传 = 结果页不展示全文证据占比（不臆造 0 值）。
   */
  subtasks?: SubtaskSnapshot[] | null;
}>();

const emit = defineEmits<{ refresh: [] }>();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");

const optionalRouter = inject(routerKey, null);

const downloading = ref<"markdown" | "docx" | null>(null);
const exportingProvenance = ref<"markdown" | "json" | null>(null);
const errorMessage = ref<string | null>(null);
const tabGroupId = useId();
const reduced = useReducedMotion();
const markdownContainerRef = ref<HTMLElement | null>(null);
/** 源码视图开关（默认渲染视图）。 */
const showSource = ref(false);
/** 综述正文 / 证据矩阵 Tab（仅存在 evidence_matrix 时展示切换栏）。 */
const resultView = ref<"paper" | "matrix">("paper");
const hasMatrix = computed(
  () => Boolean(props.report.evidence_matrix?.questions?.length),
);

// 切回渲染视图后等待一帧确保容器可见，预留增量高亮/排版校验挂钩
watch(
  () => [props.report.final_markdown, resultView.value, showSource.value] as const,
  async ([, view, source]) => {
    if (view !== "paper" || source) return;
    await nextTick();
  },
  { flush: "post" },
);
const fillingQuestionIndex = ref<number | null>(null);
const gapNotice = ref<string | null>(null);
const activeMatrixCell = ref<{
  cell: EvidenceMatrixCell;
  question: string;
} | null>(null);

/** 消毒后的正文 HTML（未做质量标记；`v-html` 的安全性由 renderMarkdown 保证）。 */
const baseRenderedMarkdown = computed(() => renderMarkdown(props.report.final_markdown));

const KNOWN_SCORE_KEYS = new Set([
  "citation_traceability",
  "quality",
  "coherence",
  "coverage",
]);

const scores = computed(() =>
  Object.entries(props.report.scores ?? {}).map(([key, value]) => {
    const numeric = Number(value);
    const valid = typeof value === "number" && Number.isFinite(numeric) && numeric >= 0 && numeric <= 1;
    return {
      key,
      label: KNOWN_SCORE_KEYS.has(key) ? t(`tasks.result.scoreLabels.${key}`) : key,
      valid,
      percent: valid ? Math.round(numeric * 100) : null,
    };
  })
);

/** 只允许 http/https 链接，其余退化为纯文本（避免 javascript:/data: 注入） */
function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return /^https?:\/\//i.test(value) ? value : null;
}

// ===== 引用核验（Issue #3 遗留项）：stats 是 Record<string, unknown>，必须安全解析 =====

const VERIFICATION_STATUSES: readonly VerificationStatus[] = [
  "verified",
  "metadata_mismatch",
  "not_found",
  "unverified",
  "cn_source_unverified",
];

const SUMMARY_COUNT_KEYS = [
  "total",
  "verified",
  "metadata_mismatch",
  "not_found",
  "unverified",
  "cached_hits",
  "dropped",
] as const;

/** 非法值 → null（不渲染徽标，也不猜测结论） */
function parseVerificationStatus(value: unknown): VerificationStatus | null {
  return typeof value === "string" && (VERIFICATION_STATUSES as readonly string[]).includes(value)
    ? (value as VerificationStatus)
    : null;
}

/**
 * 安全解析 `stats.reference_verification`：缺键 / 类型不符 → null。
 *
 * 不抛错、也不臆造 0 值——离线任务默认不核验，展示层必须能区分「未核验」与「核验 0 条」。
 */
function parseVerificationSummary(value: unknown): ReferenceVerificationSummary | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const key of SUMMARY_COUNT_KEYS) {
    const raw = record[key];
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return null;
    }
    counts[key] = raw;
  }
  if (typeof record.intercepted !== "boolean") {
    return null;
  }
  // 来源质量计数（Issue #31）是可选增量：缺键/非法值表示「后端未评估」，不是 0。
  const optionalCount = (key: string): number | undefined => {
    const raw = record[key];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  };
  const retracted = optionalCount("retracted");
  const preprint = optionalCount("preprint");
  const lowCitation = optionalCount("low_citation");
  // 中文源跳过态（Issue #67）：旧报告没有该键，按 0 处理（只是徽标不出现）。
  const cnSourceUnverified = optionalCount("cn_source_unverified") ?? 0;
  return {
    total: counts.total,
    verified: counts.verified,
    metadata_mismatch: counts.metadata_mismatch,
    not_found: counts.not_found,
    unverified: counts.unverified,
    cn_source_unverified: cnSourceUnverified,
    cached_hits: counts.cached_hits,
    dropped: counts.dropped,
    intercepted: record.intercepted,
    ...(retracted !== undefined ? { retracted } : {}),
    ...(preprint !== undefined ? { preprint } : {}),
    ...(lowCitation !== undefined ? { low_citation: lowCitation } : {}),
  };
}

const verificationSummary = computed<ReferenceVerificationSummary | null>(() =>
  parseVerificationSummary(props.report.stats?.reference_verification)
);

// ===== 全文证据占比（全文获取 Phase B · Task B5）=====
//
// 数据来源：检索节点的 ExecutionResult.stats["fulltext_summary"]，随任务快照的
// subtasks[].output 持久化（output.execution_result.stats，历史负载也有可能在
// output.stats 顶层）。五个计数缺一不可 —— 缺字段/类型不符时整块不显示，不瞎猜 0。

interface FulltextSummary {
  attempted: number;
  succeeded: number;
  fallback_metadata: number;
  scanned_skipped: number;
  failed: number;
}

const FULLTEXT_COUNT_KEYS = [
  "attempted",
  "succeeded",
  "fallback_metadata",
  "scanned_skipped",
  "failed",
] as const;

function parseFulltextSummary(value: unknown): FulltextSummary | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const counts: Partial<Record<(typeof FULLTEXT_COUNT_KEYS)[number], number>> = {};
  for (const key of FULLTEXT_COUNT_KEYS) {
    const raw = record[key];
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return null;
    }
    counts[key] = raw;
  }
  return {
    attempted: counts.attempted as number,
    succeeded: counts.succeeded as number,
    fallback_metadata: counts.fallback_metadata as number,
    scanned_skipped: counts.scanned_skipped as number,
    failed: counts.failed as number,
  };
}

/** 从快照里找第一个带全文统计的节点输出（不依赖节点类型字段，历史快照没有）。 */
function extractFulltextSummary(subtasks: SubtaskSnapshot[] | null | undefined): FulltextSummary | null {
  for (const subtask of subtasks ?? []) {
    const output = subtask?.output;
    if (typeof output !== "object" || output === null) {
      continue;
    }
    const record = output as Record<string, unknown>;
    const executionResult =
      typeof record.execution_result === "object" && record.execution_result !== null
        ? (record.execution_result as Record<string, unknown>)
        : null;
    const candidates = [
      executionResult?.stats && typeof executionResult.stats === "object"
        ? (executionResult.stats as Record<string, unknown>).fulltext_summary
        : undefined,
      record.stats && typeof record.stats === "object"
        ? (record.stats as Record<string, unknown>).fulltext_summary
        : undefined,
    ];
    for (const candidate of candidates) {
      const parsed = parseFulltextSummary(candidate);
      if (parsed) {
        return parsed;
      }
    }
  }
  // 复盘报告里也可能被复制一份（未来契约变化时兜底），同样严格解析。
  return parseFulltextSummary(props.report.stats?.fulltext_summary);
}

const fulltextSummary = computed<FulltextSummary | null>(() =>
  extractFulltextSummary(props.subtasks)
);

// ===== 上传 PDF 升级全文核验（全文获取 Phase B · Task B5）=====

const MAX_UPGRADE_PDF_BYTES = 30 * 1024 * 1024;

/** 当前正在上传的参考文献序号；null = 空闲。 */
const upgradingIndex = ref<number | null>(null);
/** 待上传的文献条目 + 隐藏文件输入（每个结果页只保留一个 input，避免 N 个 DOM 节点）。 */
const pendingUpgradeEntry = ref<BibliographyEntry | null>(null);
const upgradePdfInput = ref<HTMLInputElement | null>(null);

/**
 * 生成知识库上传的 `ref_id`（全文获取 Phase B · Task B1 契约）：
 * 有 DOI → `doi:<归一化 DOI>`（小写、去掉 `doi:` 前缀，与后端 normalize_doi 对齐）；
 * 无 DOI → null（后端按标题关联）。
 */
function upgradeRefId(entry: BibliographyEntry): string | null {
  const raw = entry.doi?.trim();
  if (!raw) {
    return null;
  }
  const normalized = raw.replace(/^doi:\s*/i, "").trim().toLowerCase();
  return normalized ? `doi:${normalized}` : null;
}

function pickUpgradePdf(entry: BibliographyEntry) {
  if (upgradingIndex.value !== null) {
    return;
  }
  pendingUpgradeEntry.value = entry;
  upgradePdfInput.value?.click();
}

async function onUpgradePdfChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  // 允许再次选择同一个文件（否则 change 不再触发）
  input.value = "";
  const entry = pendingUpgradeEntry.value;
  pendingUpgradeEntry.value = null;
  if (!file || !entry) {
    return;
  }
  const fileName = file.name.toLowerCase();
  if (fileName.endsWith(".caj")) {
    toastError(t("tasks.result.cajHint"));
    return;
  }
  if (!fileName.endsWith(".pdf")) {
    toastError(t("tasks.result.onlyPdfAllowed"));
    return;
  }
  if (file.size > MAX_UPGRADE_PDF_BYTES) {
    toastError(t("tasks.result.fileTooLarge"));
    return;
  }
  upgradingIndex.value = entry.index;
  try {
    await knowledgeApi.upload(file, entry.title, "recursive", undefined, upgradeRefId(entry));
    toastSuccess(t("tasks.result.uploadPdfSuccess"));
    emit("refresh");
  } catch (error) {
    toastError((error as Error)?.message || t("tasks.result.uploadPdfFailed"));
  } finally {
    upgradingIndex.value = null;
  }
}

const bibliography = computed<BibliographyEntry[]>(() =>
  (props.report.bibliography ?? []).map((item, position) => {
    const record = item as Record<string, unknown>;
    const index = Number(record.index ?? position + 1);
    const qualityFlags = parseQualityFlags(record.quality_flags);
    const sourceType = parseSourceType(record.source_type);
    const doiValue = record.doi ?? record.DOI;
    return {
      index,
      title: String(record.title ?? record.source_id ?? t("tasks.result.fallbackRefTitle", { index })),
      url: safeUrl(record.source_url ?? record.url),
      verification_status: parseVerificationStatus(record.verification_status),
      is_retracted: typeof record.is_retracted === "boolean" ? record.is_retracted : null,
      // DOI 只在后端真的给出时展开：旧报告没有该键，既有断言不受影响。
      ...(typeof doiValue === "string" && doiValue.trim() ? { doi: doiValue.trim() } : {}),
      // 质量字段只在后端真的给出时展开：旧报告（无这些键）与既有断言保持原样。
      ...(qualityFlags.length ? { quality_flags: qualityFlags } : {}),
      ...(sourceType ? { source_type: sourceType } : {}),
      ...(typeof record.cited_by_count === "number" && Number.isFinite(record.cited_by_count)
        ? { cited_by_count: record.cited_by_count }
        : {}),
      ...(typeof record.retraction_reason === "string" && record.retraction_reason
        ? { retraction_reason: record.retraction_reason }
        : {}),
      ...(typeof record.retraction_notice_doi === "string" && record.retraction_notice_doi
        ? { retraction_notice_doi: record.retraction_notice_doi }
        : {}),
    };
  })
);

/** 已撤稿的参考文献条目（来源质量 Issue #31）：正文顶部横幅与角标标红共用。 */
const retractedEntries = computed(() =>
  bibliography.value.filter(
    (entry) => entry.is_retracted === true || entry.quality_flags?.includes("retracted"),
  )
);

// ===== 参考文献一键沉淀入引用库（Issue #99）=====

const savingToLibrary = ref(false);
const librarySaveResult = ref<SaveTaskReferencesOut | null>(null);
const librarySaveError = ref<string | null>(null);

/** 入库回执的紧凑文案：只列出真实发生的动作，不虚报成功。 */
const librarySaveSummary = computed(() => {
  const result = librarySaveResult.value;
  if (!result) {
    return "";
  }
  const parts = [t("tasks.result.saveSummaryCreated", { count: result.created })];
  if (result.skipped) {
    parts.push(t("tasks.result.saveSummarySkipped", { count: result.skipped }));
  }
  if (result.merged) {
    parts.push(t("tasks.result.saveSummaryMerged", { count: result.merged }));
  }
  if (result.skipped_retracted) {
    parts.push(t("tasks.result.saveSummaryRetracted", { count: result.skipped_retracted }));
  }
  if (result.rejected.length) {
    parts.push(t("tasks.result.saveSummaryRejected", { count: result.rejected.length }));
  }
  return parts.join(isEn.value ? ", " : "，");
});

async function handleSaveToLibrary(): Promise<void> {
  if (savingToLibrary.value) {
    return;
  }
  savingToLibrary.value = true;
  librarySaveError.value = null;
  try {
    librarySaveResult.value = await taskApi.saveReferencesToLibrary(props.taskId);
    toastSuccess(t("tasks.result.saveToLibraryToast"));
  } catch (error) {
    librarySaveError.value = (error as Error)?.message || t("tasks.result.saveToLibraryFailed");
  } finally {
    savingToLibrary.value = false;
  }
}

// 切换任务时清空回执，避免把上一个任务的统计显示在新任务上。
watch(
  () => props.taskId,
  () => {
    librarySaveResult.value = null;
    librarySaveError.value = null;
  },
);

/** 正文 HTML：在消毒后的产物上把 [En] 换成可点击角标（撤稿文献用红色警示样式）。 */
const renderedMarkdown = computed(() =>
  decorateCitationMarkers(baseRenderedMarkdown.value, {
    retracted: retractedIndices(retractedEntries.value),
  }),
);

// ===== 论断级核验抽屉（Issue #31 Phase 2）=====

const claimChecks = computed(() => parseClaimChecks(props.report.claim_checks));

/** 每条参考文献在论断核验中的最深证据级别（全文优于仅摘要），未命中的保持 null */
const evidenceScopeByIndex = computed(() => {
  const map = new Map<number, "full_text" | "abstract_only">();
  for (const check of claimChecks.value) {
    const scope = check.evidence_scope;
    if (scope !== "full_text" && scope !== "abstract_only") continue;
    for (const refId of check.cited_ref_ids ?? []) {
      const m = refId.match(/^E?(\d+)$/i);
      if (!m) continue;
      const idx = Number(m[1]);
      if (scope === "full_text" || !map.has(idx)) {
        map.set(idx, scope);
      }
    }
  }
  return map;
});

/** 当前打开的引用序号；null = 抽屉关闭 */
const activeCitation = ref<number | null>(null);

const activeEntry = computed<BibliographyEntry | null>(
  () => bibliography.value.find((entry) => entry.index === activeCitation.value) ?? null,
);

/** 同一篇文献可能被多句话引用：抽屉里给出所有相关论断，不能只展示第一条。 */
const activeClaims = computed(() => {
  if (activeMatrixCell.value !== null) {
    const idSet = new Set(activeMatrixCell.value.cell.claim_ids);
    return claimChecks.value.filter((check) => idSet.has(check.claim_id));
  }
  return activeCitation.value === null
    ? []
    : claimChecks.value.filter((check) => check.cited_ref_ids.includes(`E${activeCitation.value}`));
});

const drawerOpen = computed(
  () => activeCitation.value !== null || activeMatrixCell.value !== null,
);

const drawerTitle = computed(() => {
  if (!activeMatrixCell.value) return null;
  const { cell } = activeMatrixCell.value;
  return t("tasks.result.matrixDrawerTitle", {
    q: cell.question_index + 1,
    bucket: t(`tasks.result.matrixBuckets.${cell.bucket}`),
  });
});

const drawerSubtitle = computed(() => activeMatrixCell.value?.question ?? null);

function openMatrixCell(cell: EvidenceMatrixCell, question: string) {
  activeCitation.value = null;
  activeMatrixCell.value = { cell, question };
}

function closeDrawer() {
  activeCitation.value = null;
  activeMatrixCell.value = null;
}

const availableCitationIndices = computed(() =>
  bibliography.value.map((entry) => entry.index),
);

const drawerLocateIndex = computed<number | null>(() => {
  if (activeCitation.value !== null) return activeCitation.value;
  for (const claim of activeClaims.value) {
    for (const refId of claim.cited_ref_ids ?? []) {
      const match = refId.match(/^E?(\d+)$/i);
      if (match) return Number(match[1]);
    }
  }
  return null;
});

function openCitationByIndex(index: number) {
  activeMatrixCell.value = null;
  activeCitation.value = index;
}

function openCitationByRefId(refId: string) {
  const match = refId.match(/\d+/);
  if (!match) return;
  const num = Number(match[0]);
  if (Number.isInteger(num) && num > 0) {
    openCitationByIndex(num);
  }
}

let locatePulseTimer: ReturnType<typeof setTimeout> | null = null;
let locateHighlightEl: HTMLElement | null = null;

function syncActiveCiteStyles() {
  const container = markdownContainerRef.value;
  if (!container) return;
  const markers = container.querySelectorAll<HTMLElement>("[data-cite]");
  for (const marker of markers) {
    const num = Number(marker.dataset.cite);
    const active = activeCitation.value !== null && num === activeCitation.value;
    if (active) {
      marker.setAttribute("data-cite-active", "true");
      marker.classList.add("ring-2", "ring-primary/50", "bg-primary/15", "rounded");
    } else {
      marker.removeAttribute("data-cite-active");
      marker.classList.remove("ring-2", "ring-primary/50", "bg-primary/15", "rounded");
    }
  }
}

watch(
  () => [activeCitation.value, props.report.final_markdown, resultView.value, showSource.value],
  () => {
    syncActiveCiteStyles();
  },
  { immediate: true, flush: "post" },
);

onBeforeUnmount(() => {
  if (locatePulseTimer !== null) {
    clearTimeout(locatePulseTimer);
    locatePulseTimer = null;
  }
  if (locateHighlightEl) {
    locateHighlightEl.classList.remove("bg-primary/10", "ring-1", "ring-primary/30", "rounded");
    locateHighlightEl = null;
  }
});

async function locateCitationInPaper(index: number) {
  resultView.value = "paper";
  showSource.value = false;
  closeDrawer();
  await nextTick();
  const container = markdownContainerRef.value;
  if (!container) return;
  const marker = container.querySelector<HTMLElement>(`[data-cite="${index}"]`);
  if (!marker) return;
  const block = marker.closest<HTMLElement>("p, li, blockquote, td") ?? marker;
  block.scrollIntoView?.({
    block: "center",
    behavior: reduced.value ? "auto" : "smooth",
  });
  if (locateHighlightEl && locateHighlightEl !== block) {
    locateHighlightEl.classList.remove("bg-primary/10", "ring-1", "ring-primary/30", "rounded");
  }
  locateHighlightEl = block;
  block.classList.add("bg-primary/10", "ring-1", "ring-primary/30", "rounded");
  if (locatePulseTimer !== null) clearTimeout(locatePulseTimer);
  locatePulseTimer = setTimeout(() => {
    block.classList.remove("bg-primary/10", "ring-1", "ring-primary/30", "rounded");
    locateHighlightEl = null;
    locatePulseTimer = null;
  }, 2400);
  marker.focus?.({ preventScroll: true });
}

function goToScreeningForGap() {
  if (optionalRouter) {
    void optionalRouter.push({ name: "task-screening", params: { taskId: props.taskId } });
  } else {
    window.location.assign(`/tasks/${props.taskId}/screening`);
  }
}

function sendToManuscriptReview() {
  const markdown = props.report.final_markdown?.trim();
  if (!markdown) return;
  try {
    sessionStorage.setItem(
      MANUSCRIPT_REVIEW_PREFILL_KEY,
      JSON.stringify({
        taskId: props.taskId,
        title: (props.taskTitle ?? "").trim() || t("tasks.presets.literature_review.label"),
        markdown,
      }),
    );
  } catch {
    /* 隐私模式无 sessionStorage 时仍跳转预审页 */
  }
  if (optionalRouter) {
    void optionalRouter.push({ name: "manuscript-review" });
  } else {
    window.location.assign("/review");
  }
}

async function handleFillGap(questionIndex: number, query: string | null) {
  fillingQuestionIndex.value = questionIndex;
  errorMessage.value = null;
  gapNotice.value = null;
  try {
    const res = await taskApi.fillMatrixGap(props.taskId, {
      question_index: questionIndex,
      query,
    });
    gapNotice.value =
      res.added_count > 0
        ? t("tasks.result.gapAdded", {
            q: questionIndex + 1,
            added: res.added_count,
            dup: res.duplicate_count,
          })
        : t("tasks.result.gapNone", {
            q: questionIndex + 1,
            dup: res.duplicate_count,
          });
    emit("refresh");
  } catch (error) {
    errorMessage.value = (error as Error).message || t("tasks.result.gapFailed");
  } finally {
    fillingQuestionIndex.value = null;
  }
}

/** 事件委托：正文来自 v-html，逐个角标绑事件不现实，按 data-cite 找最近的角标。 */
function onPaperClick(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }
  const marker = target.closest<HTMLElement>("[data-cite]");
  if (!marker) {
    return;
  }
  const index = Number(marker.dataset.cite);
  if (Number.isInteger(index) && index > 0) {
    activeCitation.value = index;
  }
}

const retractedBannerText = computed(() => {
  const items = retractedEntries.value.map((entry) => {
    const reason = entry.retraction_reason
      ? isEn.value
        ? ` (${entry.retraction_reason})`
        : `（${entry.retraction_reason}）`
      : "";
    const notice = entry.retraction_notice_doi
      ? t("tasks.result.retractedNoticeDoi", { doi: entry.retraction_notice_doi })
      : "";
    return `[${entry.index}] ${entry.title}${reason}${notice}`;
  });
  return t("tasks.result.retractedBanner", {
    items: items.join(isEn.value ? "; " : "；"),
  });
});

const QUALITY_TONES: Record<QualityFlag, string> = {
  retracted: "border-destructive/30 bg-destructive/10 text-destructive",
  preprint: "border-warning/30 bg-warning/10 text-warning",
  low_citation: "border-border bg-muted text-muted-foreground",
};

/** 低被引标签带具体次数；撤稿标签悬停给出原因/声明 DOI。 */
function qualityBadgeLabel(flag: QualityFlag, entry: BibliographyEntry): string {
  if (flag === "low_citation" && typeof entry.cited_by_count === "number") {
    return t("tasks.result.lowCitationBadge", { count: entry.cited_by_count });
  }
  return QUALITY_FLAG_LABELS[flag];
}

function qualityBadgeTitle(flag: QualityFlag, entry: BibliographyEntry): string | undefined {
  if (flag !== "retracted") {
    return undefined;
  }
  if (entry.retraction_reason) {
    return t("tasks.result.retractedReasonTitle", { reason: entry.retraction_reason });
  }
  if (entry.retraction_notice_doi) {
    return t("tasks.result.retractedNoticeTitle", { doi: entry.retraction_notice_doi });
  }
  return t("tasks.result.retractedDefaultTitle");
}

function findArtifact(kind: "markdown" | "docx"): Artifact | undefined {
  return (props.artifacts ?? []).find((item) => item.kind === kind);
}

async function download(kind: "markdown" | "docx") {
  const artifact = findArtifact(kind);
  if (!artifact) {
    return;
  }
  downloading.value = kind;
  errorMessage.value = null;
  let objectUrl: string | null = null;
  try {
    const { blob, filename } = await taskApi.downloadArtifact(props.taskId, artifact.artifact_id);
    objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename ?? artifact.download_name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toastSuccess(
      kind === "markdown"
        ? t("tasks.result.exportedMarkdownToast")
        : t("tasks.result.exportedDocxToast"),
    );
  } catch (error) {
    errorMessage.value = (error as Error).message || t("tasks.result.downloadFailed");
    toastError(errorMessage.value);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl); // 触发后立即释放，避免内存泄漏
    }
    downloading.value = null;
  }
}

/** 导出可审计溯源包（Issue #74）：Markdown 支持人工核对，JSON 用于机器复核与存档 */
async function downloadProvenance(format: "markdown" | "json") {
  if (exportingProvenance.value !== null) {
    return;
  }
  exportingProvenance.value = format;
  errorMessage.value = null;
  let objectUrl: string | null = null;
  try {
    const { blob, filename } = await taskApi.downloadProvenance(props.taskId, format);
    objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toastSuccess(t("tasks.result.exportedProvenanceToast"));
  } catch (error) {
    errorMessage.value = (error as Error).message || t("tasks.result.provenanceFailed");
    toastError(errorMessage.value);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl); // 触发后立即释放，避免内存泄漏
    }
    exportingProvenance.value = null;
  }
}

// ===== LaTeX 工程包直出（Issue #106 Phase 1）=====
const latexDialogOpen = ref(false);
const latexTemplate = ref<"generic_ctex" | "ieee" | "acl">("generic_ctex");
const exportingLatex = ref(false);
const latexTemplateOptions = computed<
  ReadonlyArray<{
    value: "generic_ctex" | "ieee" | "acl";
    label: string;
    hint: string;
  }>
>(() => [
  {
    value: "generic_ctex",
    label: t("tasks.result.latexDialog.templates.generic_ctex.label"),
    hint: t("tasks.result.latexDialog.templates.generic_ctex.hint"),
  },
  {
    value: "ieee",
    label: t("tasks.result.latexDialog.templates.ieee.label"),
    hint: t("tasks.result.latexDialog.templates.ieee.hint"),
  },
  {
    value: "acl",
    label: t("tasks.result.latexDialog.templates.acl.label"),
    hint: t("tasks.result.latexDialog.templates.acl.hint"),
  },
]);

function openLatexDialog(): void {
  latexDialogOpen.value = true;
}

async function confirmLatexExport(): Promise<void> {
  exportingLatex.value = true;
  errorMessage.value = null;
  let objectUrl: string | null = null;
  try {
    const { blob, filename } = await taskApi.downloadLatexBundle(
      props.taskId,
      latexTemplate.value,
    );
    objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename ?? `latex-${latexTemplate.value}.zip`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toastSuccess(t("tasks.result.latexDialog.exportedToast"));
    latexDialogOpen.value = false;
  } catch (error) {
    errorMessage.value = (error as Error).message || t("tasks.result.latexDialog.exportFailed");
    toastError(errorMessage.value);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl); // 触发后立即释放，避免内存泄漏
    }
    exportingLatex.value = false;
  }
}

// ===== 高校标准「文献综述」/「开题报告」母版导出（Phase 1 / Phase 2）=====
const THESIS_COVER_STORAGE_KEY = "vp:thesis-cover-meta";
const BUILTIN_THESIS_TEMPLATE_ID = "builtin:literature_review_cn_standard";
/** Phase 2：开题报告母版（技术路线图由后端从正文「2.2 技术路线」章节自动生成） */
const BUILTIN_PROPOSAL_TEMPLATE_ID = "builtin:thesis_proposal_cn_standard";
const isProposalTask = computed(() => props.workflowPreset === "thesis_proposal");
const activeThesisTemplateId = computed(() =>
  isProposalTask.value ? BUILTIN_PROPOSAL_TEMPLATE_ID : BUILTIN_THESIS_TEMPLATE_ID,
);
const thesisExportSuffix = computed(() =>
  isProposalTask.value ? t("tasks.result.proposalSuffix") : t("tasks.result.thesisSuffix"),
);
const thesisDialogOpen = ref(false);
const exportingThesis = ref(false);
const coverMeta = reactive({
  title: "",
  author: "",
  advisor: "",
  major: "",
  college: "",
});

const defaultThesisTitle = computed(() => {
  const match = /^\s*#\s+(.+)$/m.exec(props.report.final_markdown ?? "");
  return (
    match?.[1]?.trim() ||
    (isProposalTask.value
      ? t("tasks.presets.thesis_proposal.label")
      : t("tasks.presets.literature_review.label"))
  );
});

/** Phase 2：从综述结果页一键生成开题报告（携带来源任务 ID 与选题）。 */
function createProposalTask() {
  const query = new URLSearchParams({
    preset: "thesis_proposal",
    sourceTaskId: props.taskId,
    topic: defaultThesisTitle.value,
  });
  const path = `/tasks?${query.toString()}`;
  if (optionalRouter) {
    void optionalRouter.push(path);
  } else {
    window.location.assign(path);
  }
}

/** Issue #85：把一张选题构思卡片带入开题任务（痛点/洞见/方案/验证一并作为初始上下文）。 */
function createProposalFromIdea(card: IdeaCard) {
  const sep = isEn.value ? ", " : "、";
  const summary = [
    t("tasks.result.ideaSummaryLines.problem", { text: card.problem }),
    t("tasks.result.ideaSummaryLines.insight", { text: card.insight }),
    t("tasks.result.ideaSummaryLines.mechanism", { text: card.proposed_mechanism }),
    t("tasks.result.ideaSummaryLines.validation", { text: card.validation_plan }),
    card.novelty_rationale
      ? t("tasks.result.ideaSummaryLines.novelty", { text: card.novelty_rationale })
      : "",
    t("tasks.result.ideaSummaryLines.sources", { text: card.cited_ref_ids.join(sep) }),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
  const query = new URLSearchParams({
    preset: "thesis_proposal",
    sourceTaskId: props.taskId,
    topic: card.title,
    ideaSummary: summary,
  });
  const path = `/tasks?${query.toString()}`;
  if (optionalRouter) {
    void optionalRouter.push(path);
  } else {
    window.location.assign(path);
  }
}

function loadSavedCoverMeta() {
  try {
    const raw = localStorage.getItem(THESIS_COVER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<typeof coverMeta>;
    if (typeof parsed.author === "string") coverMeta.author = parsed.author;
    if (typeof parsed.advisor === "string") coverMeta.advisor = parsed.advisor;
    if (typeof parsed.major === "string") coverMeta.major = parsed.major;
    if (typeof parsed.college === "string") coverMeta.college = parsed.college;
  } catch {
    /* 隐私模式 / JSON 损坏：忽略历史填写 */
  }
}

function saveCoverMeta() {
  try {
    localStorage.setItem(
      THESIS_COVER_STORAGE_KEY,
      JSON.stringify({
        author: coverMeta.author.trim(),
        advisor: coverMeta.advisor.trim(),
        major: coverMeta.major.trim(),
        college: coverMeta.college.trim(),
      }),
    );
  } catch {
    /* 忽略存储受限异常 */
  }
}

function openThesisTemplateDialog() {
  loadSavedCoverMeta();
  if (!coverMeta.title.trim()) {
    coverMeta.title = defaultThesisTitle.value;
  }
  errorMessage.value = null;
  thesisDialogOpen.value = true;
}

function formatBibliographyLines(): string[] {
  return (props.report.bibliography ?? []).map((item, position) => {
    const record = item as Record<string, unknown>;
    const idx = Number(record.index ?? position + 1);
    const title = String(record.title ?? record.source_id ?? t("tasks.result.fallbackRefTitle", { index: idx })).trim();
    const rawAuthors = record.authors;
    const authors = Array.isArray(rawAuthors)
      ? rawAuthors.map((a) => String(a).trim()).filter(Boolean).slice(0, 3).join(", ")
      : typeof rawAuthors === "string"
        ? rawAuthors.trim()
        : "";
    const venue = String(record.venue ?? record.journal ?? "").trim();
    const year = record.year ?? record.issued_year ?? "";
    const head = authors ? `${authors}. ` : "";
    const tail = [venue, year ? String(year) : ""].filter(Boolean).join(", ");
    return `[${idx}] ${head}${title}${tail ? `. ${tail}.` : "."}`;
  });
}

async function confirmThesisTemplateExport() {
  if (exportingThesis.value) return;
  exportingThesis.value = true;
  errorMessage.value = null;
  saveCoverMeta();
  const safeTitle = coverMeta.title.trim() || defaultThesisTitle.value;
  const filename = `${safeTitle}-${thesisExportSuffix.value}.docx`;
  let objectUrl: string | null = null;
  try {
    const blob = await renderTemplate(activeThesisTemplateId.value, {
      sections: {
        title: safeTitle,
        author: coverMeta.author.trim() || " ",
        advisor: coverMeta.advisor.trim() || " ",
        major: coverMeta.major.trim() || " ",
        college: coverMeta.college.trim() || " ",
        body: props.report.final_markdown ?? "",
      },
      bibliography: formatBibliographyLines(),
      // Fix 1（issue #72）：始终传条目，让后端 CSL 清洗参考文献；
      // 开题报告分支不会生成年份分布图，传条目不会引入多余插图。
      bibliography_entries: props.report.bibliography ?? [],
      filename,
    });
    objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    thesisDialogOpen.value = false;
    toastSuccess(
      isProposalTask.value
        ? t("tasks.result.thesisDialog.exportedProposalToast")
        : t("tasks.result.thesisDialog.exportedThesisToast"),
    );
  } catch (error) {
    errorMessage.value = (error as Error).message || t("tasks.result.thesisDialog.exportFailed");
    toastError(errorMessage.value);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
    exportingThesis.value = false;
  }
}
</script>

<template>
  <section class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]" data-test="task-result">
    <!-- 正文是核心交付物：纸页式排版，不再把长文关进 70vh 的内滚动卡片。 -->
    <article class="min-w-0" data-test="result-paper">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3">
          <div>
            <p class="text-[9px] font-semibold tracking-[0.16em] text-primary">{{ t("tasks.result.eyebrow") }}</p>
            <h2 class="mt-1 text-base font-semibold tracking-tight">{{ t("tasks.result.heading") }}</h2>
          </div>
          <div
            v-if="hasMatrix"
            role="tablist"
            :aria-label="t('tasks.result.viewSwitchAria')"
            class="inline-flex gap-1 rounded-lg bg-muted p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              data-test="result-tab-paper"
              :aria-selected="resultView === 'paper'"
              :class="[
                'relative rounded-md px-2.5 py-1 font-medium transition-colors',
                resultView === 'paper'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              ]"
              @click="resultView = 'paper'"
            >
              {{ t("tasks.result.tabPaper") }}
              <Motion
                v-if="resultView === 'paper'"
                :layout-id="reduced ? undefined : `result-tab-pill-${tabGroupId}`"
                :transition="SPRING_LAYOUT"
                class="pointer-events-none absolute inset-x-1 bottom-0.5 h-0.5 rounded-full bg-primary"
              />
            </button>
            <button
              type="button"
              role="tab"
              data-test="result-tab-matrix"
              :aria-selected="resultView === 'matrix'"
              :class="[
                'relative rounded-md px-2.5 py-1 font-medium transition-colors',
                resultView === 'matrix'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              ]"
              @click="resultView = 'matrix'"
            >
              {{ t("tasks.result.tabMatrix") }}
              <Motion
                v-if="resultView === 'matrix'"
                :layout-id="reduced ? undefined : `result-tab-pill-${tabGroupId}`"
                :transition="SPRING_LAYOUT"
                class="pointer-events-none absolute inset-x-1 bottom-0.5 h-0.5 rounded-full bg-primary"
              />
            </button>
          </div>
        </div>
        <!-- 源码/预览切换仍保留，核对引用标记与复制时可查看原始 Markdown。 -->
        <button
          v-if="resultView === 'paper'"
          type="button"
          data-test="toggle-md-source"
          class="rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="showSource = !showSource"
        >
          {{ showSource ? t("tasks.result.showRendered") : t("tasks.result.showSource") }}
        </button>
      </div>

      <Alert
        v-if="gapNotice"
        variant="info"
        class="mb-4"
        data-test="matrix-gap-notice"
        :description="gapNotice"
      >
        <template #action>
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="h-7 text-xs"
            data-test="matrix-gap-goto-screening"
            @click="goToScreeningForGap"
          >
            {{ t("tasks.result.gapGotoScreening") }}
          </Button>
        </template>
      </Alert>

      <!-- 撤稿警示：只要正文引用了已撤稿文献，就必须在正文顶部明确提示移除。 -->
      <Alert
        v-if="retractedEntries.length"
        variant="destructive"
        :dismissible="false"
        class="mb-4"
        data-test="retracted-banner"
        :title="t('tasks.result.retractedTitle', { count: retractedEntries.length })"
        :description="retractedBannerText"
      >
        <template #action>
          <Button
            v-for="entry in retractedEntries"
            :key="`retracted-${entry.index}`"
            type="button"
            variant="outline"
            size="sm"
            class="h-7 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
            :data-test="`retracted-locate-${entry.index}`"
            @click="openCitationByIndex(entry.index)"
          >
            {{ t("tasks.result.retractedLocateBtn", { index: entry.index }) }}
          </Button>
        </template>
      </Alert>

      <EvidenceMatrixView
        v-if="props.report.evidence_matrix"
        v-show="resultView === 'matrix'"
        :matrix="props.report.evidence_matrix"
        :filling-index="fillingQuestionIndex"
        @select-cell="openMatrixCell"
        @fill-gap="handleFillGap"
      />

      <!-- renderMarkdown 继续负责 marked + DOMPurify 两段式安全链；v-show 保活避免切换 Tab 丢失滚动与 DOM 状态。 -->
      <div
        ref="markdownContainerRef"
        v-show="resultView === 'paper' && !showSource"
        data-test="result-markdown"
        class="md-body max-h-none overflow-visible rounded-lg border border-border bg-card px-5 py-6 font-display sm:px-8 sm:py-8 lg:px-10"
        v-html="renderedMarkdown"
        @click="onPaperClick"
      />

      <pre
        v-show="resultView === 'paper' && showSource"
        data-test="result-markdown-source"
        class="max-h-[70vh] overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap"
        >{{ props.report.final_markdown }}</pre
      >
    </article>

    <!-- 证据栏始终在正文之后：桌面并列，移动端正文优先。仅承载适合窄栏的轻量元信息与动作。 -->
    <aside class="flex min-w-0 flex-col gap-5" data-test="evidence-rail">
      <!-- 全文证据占比（全文获取 Phase B）：没有 fulltext_summary 时整块不显示 -->
      <section
        v-if="fulltextSummary"
        class="border-b border-border pb-5"
        data-test="fulltext-summary"
      >
        <div class="mb-2 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">{{ t("tasks.result.fulltextTitle") }}</h3>
          <span class="text-[9px] tracking-wider text-muted-foreground">{{ t("tasks.result.fulltextTag") }}</span>
        </div>
        <p class="text-xs leading-5 tabular-nums" data-test="fulltext-summary-counts">
          {{
            t("tasks.result.fulltextCounts", {
              succeeded: fulltextSummary.succeeded,
              fallback: fulltextSummary.fallback_metadata,
            })
          }}
          <span
            v-if="fulltextSummary.scanned_skipped > 0"
            class="text-muted-foreground"
          >
            {{ t("tasks.result.fulltextScannedSkipped", { count: fulltextSummary.scanned_skipped }) }}
          </span>
          <span v-if="fulltextSummary.failed > 0" class="text-muted-foreground">
            {{ t("tasks.result.fulltextFailed", { count: fulltextSummary.failed }) }}
          </span>
        </p>
        <p class="mt-1 text-[11px] leading-4 text-muted-foreground">
          {{ t("tasks.result.fulltextHint") }}
        </p>
      </section>

      <section class="border-b border-border pb-5">
        <ReferenceVerificationPanel :summary="verificationSummary" :entries="bibliography" />
      </section>

      <section class="border-b border-border pb-5">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">{{ t("tasks.result.qualityTitle") }}</h3>
          <span class="text-[9px] tracking-wider text-muted-foreground">{{ t("tasks.result.qualityUnit") }}</span>
        </div>
        <ul v-if="scores.length" class="flex flex-col gap-2.5" data-test="result-scores">
          <li
            v-for="score in scores"
            :key="score.key"
            class="grid grid-cols-[5rem_1fr_2rem] items-center gap-2 text-xs"
          >
            <span class="text-muted-foreground">{{ score.label }}</span>
            <template v-if="score.valid">
              <span
                class="h-1 overflow-hidden rounded-full bg-muted"
                role="meter"
                :aria-label="score.label"
                :aria-valuenow="score.percent ?? undefined"
                aria-valuemin="0"
                aria-valuemax="100"
              >
                <span
                  class="block h-full w-full origin-left rounded-full bg-primary transition-transform duration-200 ease-out motion-reduce:transition-none"
                  :style="{ transform: `scaleX(${(score.percent ?? 0) / 100})` }"
                />
              </span>
              <span class="text-right font-medium tabular-nums">{{ score.percent }}</span>
            </template>
            <span
              v-else
              data-test="result-score-unavailable"
              class="col-span-2 text-right text-muted-foreground"
            >
              {{ t("tasks.result.scoreUnavailable") }}
            </span>
          </li>
        </ul>
        <p v-else data-test="result-scores-empty" class="text-xs leading-5 text-muted-foreground">
          {{ t("tasks.result.scoresEmpty") }}
        </p>
      </section>

      <section class="border-b border-border pb-5">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">{{ t("tasks.result.bibliographyTitle") }}</h3>
          <div class="flex items-center gap-2">
            <span v-if="bibliography.length" class="text-[9px] tracking-wider text-muted-foreground tabular-nums">
              {{ t("tasks.result.bibliographyCount", { count: bibliography.length }) }}
            </span>
            <Button
              v-if="bibliography.length"
              variant="outline"
              size="sm"
              class="h-7 px-2 text-[11px]"
              data-test="save-bibliography-to-library-btn"
              :disabled="savingToLibrary"
              @click="handleSaveToLibrary"
            >
              {{
                savingToLibrary
                  ? t("tasks.result.savingToLibrary")
                  : librarySaveResult
                    ? t("tasks.result.savedToLibrary")
                    : t("tasks.result.saveToLibrary")
              }}
            </Button>
          </div>
        </div>
        <div
          v-if="librarySaveResult"
          data-test="save-bibliography-feedback"
          class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground"
        >
          <span>{{ librarySaveSummary }}</span>
          <RouterLink to="/reference-library" class="text-primary underline-offset-4 hover:underline">
            {{ t("tasks.result.viewLibrary") }}
          </RouterLink>
        </div>
        <div
          v-if="librarySaveError"
          data-test="save-bibliography-error"
          class="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive"
        >
          {{ librarySaveError }}
        </div>
        <ol v-if="bibliography.length" class="flex flex-col gap-3" data-test="result-bibliography">
          <li
            v-for="entry in bibliography"
            :key="entry.index"
            class="flex items-start gap-2 text-sm transition-colors"
            :class="
              activeCitation === entry.index
                ? '-mx-2 rounded-md bg-primary/8 px-2 py-1.5 ring-1 ring-primary/30'
                : ''
            "
            :data-test="`bibliography-item-${entry.index}`"
          >
            <span class="mt-0.5 w-5 shrink-0 font-mono text-[10px] text-primary">
              {{ String(entry.index).padStart(2, "0") }}
            </span>
            <div class="flex min-w-0 flex-col gap-1">
              <a
                v-if="entry.url"
                :data-test="`bibliography-link-${entry.index}`"
                :href="entry.url"
                target="_blank"
                rel="noopener noreferrer"
                class="min-w-0 font-display text-xs leading-5 break-words text-foreground underline-offset-4 hover:text-primary hover:underline"
              >
                {{ entry.title }}
              </a>
              <span v-else class="min-w-0 font-display text-xs leading-5 break-words">{{ entry.title }}</span>
              <!-- 来源质量标签（Issue #31）+ 单条证据深度徽标（#140 #6） -->
              <span
                v-if="entry.quality_flags?.length || evidenceScopeByIndex.has(entry.index)"
                class="flex flex-wrap items-center gap-1"
                :data-test="`bibliography-quality-${entry.index}`"
              >
                <span
                  v-if="evidenceScopeByIndex.get(entry.index) === 'full_text'"
                  class="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-1.5 py-0.5 text-[10px] leading-3 font-medium text-success"
                  :data-test="`bibliography-scope-${entry.index}`"
                  :title="t('tasks.result.scopeFulltextTitle')"
                >
                  {{ t("tasks.result.scopeFulltext") }}
                </span>
                <span
                  v-else-if="evidenceScopeByIndex.get(entry.index) === 'abstract_only'"
                  class="inline-flex items-center rounded-full border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] leading-3 font-medium text-warning"
                  :data-test="`bibliography-scope-${entry.index}`"
                  :title="t('tasks.result.scopeAbstractTitle')"
                >
                  {{ t("tasks.result.scopeAbstract") }}
                </span>
                <span
                  v-for="flag in entry.quality_flags"
                  :key="flag"
                  class="inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] leading-3 font-medium"
                  :class="QUALITY_TONES[flag]"
                  :title="qualityBadgeTitle(flag, entry)"
                  :data-test="`bibliography-flag-${entry.index}-${flag}`"
                >
                  {{ qualityBadgeLabel(flag, entry) }}
                </span>
              </span>
              <!-- 上传 PDF 升级全文核验 + 联动来源核验抽屉（#142 #5） -->
              <div class="mt-0.5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  class="text-[11px] text-primary underline-offset-4 hover:underline"
                  :data-test="`bibliography-verify-${entry.index}`"
                  @click="openCitationByIndex(entry.index)"
                >
                  {{ t("tasks.result.verifyDetailBtn") }}
                </button>
                <button
                  type="button"
                  class="text-[11px] text-primary underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                  :data-test="`upload-pdf-upgrade-${entry.index}`"
                  :disabled="upgradingIndex !== null"
                  :title="
                    evidenceScopeByIndex.get(entry.index) === 'full_text'
                      ? t('tasks.result.replacePdfTitle')
                      : t('tasks.result.uploadPdfTitle')
                  "
                  @click="pickUpgradePdf(entry)"
                >
                  {{
                    upgradingIndex === entry.index
                      ? t("tasks.result.uploadingPdfBtn")
                      : evidenceScopeByIndex.get(entry.index) === "full_text"
                        ? t("tasks.result.replacePdfBtn")
                        : t("tasks.result.uploadPdfBtn")
                  }}
                </button>
              </div>
            </div>
          </li>
        </ol>
        <p
          v-else
          data-test="result-bibliography-empty"
          class="text-xs leading-5 text-muted-foreground"
        >
          {{ t("tasks.result.bibliographyEmpty") }}
        </p>
      </section>

      <section v-if="props.report.issues?.length" class="border-b border-border pb-5">
        <h3 class="mb-2 text-sm font-medium">{{ t("tasks.result.issuesTitle") }}</h3>
        <ul class="list-disc space-y-1 pl-4 text-xs leading-5 text-muted-foreground" data-test="result-issues">
          <li v-for="issue in props.report.issues" :key="issue">{{ issue }}</li>
        </ul>
      </section>

      <section>
        <h3 class="mb-2 text-sm font-medium">{{ t("tasks.result.exportTitle") }}</h3>
        <p
          v-if="retractedEntries.length"
          data-test="export-retracted-warning"
          class="mb-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] leading-snug text-destructive tabular-nums"
        >
          {{ t("tasks.result.exportRetractedWarning", { count: retractedEntries.length }) }}
        </p>
        <div class="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            data-test="download-markdown"
            type="button"
            :disabled="!findArtifact('markdown') || downloading !== null"
            :title="!findArtifact('markdown') ? t('tasks.result.noMarkdownArtifact') : t('tasks.result.downloadMarkdownTitle')"
            @click="download('markdown')"
          >
            <Download :size="15" aria-hidden="true" /> Markdown
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-test="download-docx"
            type="button"
            :disabled="!findArtifact('docx') || downloading !== null"
            :title="!findArtifact('docx') ? t('tasks.result.noDocxArtifact') : t('tasks.result.downloadDocxTitle')"
            @click="download('docx')"
          >
            <Download :size="15" aria-hidden="true" /> DOCX
          </Button>
          <!-- Issue #74：可审计溯源包导出（导师抽查 / 投稿 Supplementary Material） -->
          <Button
            variant="outline"
            size="sm"
            data-test="export-provenance-md"
            type="button"
            :disabled="downloading !== null || exportingProvenance !== null"
            @click="downloadProvenance('markdown')"
          >
            <Download :size="15" aria-hidden="true" /> {{ t("tasks.result.provenanceMd") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-test="export-provenance-json"
            type="button"
            :disabled="downloading !== null || exportingProvenance !== null"
            @click="downloadProvenance('json')"
          >
            <Download :size="15" aria-hidden="true" /> {{ t("tasks.result.provenanceJson") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-test="export-thesis-template-btn"
            type="button"
            :disabled="downloading !== null || exportingThesis"
            @click="openThesisTemplateDialog"
          >
            <BookOpen :size="15" aria-hidden="true" />
            {{ isProposalTask ? t("tasks.result.proposalTemplateBtn") : t("tasks.result.thesisTemplateBtn") }}
          </Button>
          <!-- Phase 1（#106）：Overleaf-ready LaTeX 工程包 -->
          <Button
            variant="outline"
            size="sm"
            data-test="export-latex-btn"
            type="button"
            :disabled="downloading !== null || exportingThesis || exportingLatex"
            @click="openLatexDialog"
          >
            <FileCode2 :size="15" aria-hidden="true" /> {{ t("tasks.result.latexBundleBtn") }}
          </Button>
          <!-- Phase 2：文献综述结果页一键生成开题报告（继承研究空白与参考文献基线） -->
          <Button
            v-if="!isProposalTask"
            variant="outline"
            size="sm"
            data-test="create-proposal-btn"
            type="button"
            :disabled="downloading !== null"
            @click="createProposalTask"
          >
            <FileText :size="15" aria-hidden="true" /> {{ t("tasks.result.createProposalBtn") }}
          </Button>
          <!-- #148 #4：站内一键送草稿预审，无需手工下载再上传 -->
          <Button
            v-if="props.report.final_markdown?.trim()"
            variant="outline"
            size="sm"
            data-test="send-to-manuscript-review"
            type="button"
            :disabled="downloading !== null"
            @click="sendToManuscriptReview"
          >
            <FileSearch :size="15" aria-hidden="true" /> {{ t("tasks.result.sendToReviewBtn") }}
          </Button>
        </div>
        <ErrorBanner :message="errorMessage" class="mt-2" @dismiss="errorMessage = null" />
      </section>

      <!-- 上传 PDF 升级全文核验的隐藏选择器：每个结果页只保留一个，避免 N 个 input -->
      <input
        ref="upgradePdfInput"
        type="file"
        accept=".pdf,application/pdf"
        class="hidden"
        data-test="upload-pdf-input"
        @change="onUpgradePdfChange"
      />
    </aside>

    <!-- 宽幅扩展产出（综述配图 + 选题构思卡片）：占据全宽通栏，避免挤进 17rem 窄证据栏导致溢出与左侧留白 -->
    <div class="min-w-0 space-y-5 lg:col-span-2" data-test="result-wide-panels">
      <!-- Phase 2（#106）：零代码沙箱的声明式综述配图（timeline / heatmap / taxonomy） -->
      <SurveyDiagramsPanel :task-id="taskId" />

      <IdeaCardsPanel
        v-if="!isProposalTask"
        :task-id="props.taskId"
        @use-card="createProposalFromIdea"
        @open-citation="openCitationByRefId"
      />
    </div>

    <!-- 高校标准综述母版封面信息弹窗（记住除标题外的常用信息） -->
    <MotionDialog
      v-model:open="thesisDialogOpen"
      :title="
        isProposalTask
          ? t('tasks.result.thesisDialog.proposalTitle')
          : t('tasks.result.thesisDialog.thesisTitle')
      "
      :aria-label="
        isProposalTask
          ? t('tasks.result.thesisDialog.proposalAria')
          : t('tasks.result.thesisDialog.thesisAria')
      "
      initial-focus="#thesis-cover-title"
      :panel-attrs="{ 'data-test': 'thesis-template-dialog', class: 'p-4' }"
    >
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground">
        {{
          isProposalTask
            ? t("tasks.result.thesisDialog.proposalDesc")
            : t("tasks.result.thesisDialog.thesisDesc")
        }}
      </p>
      <div class="grid gap-2.5">
        <div class="grid gap-1">
          <Label for="thesis-cover-title">{{ t("tasks.result.thesisDialog.titleLabel") }}</Label>
          <Input
            id="thesis-cover-title"
            v-model="coverMeta.title"
            data-test="thesis-cover-title"
            :placeholder="t('tasks.result.thesisDialog.titlePlaceholder')"
          />
        </div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="grid gap-1">
            <Label for="thesis-cover-author">{{ t("tasks.result.thesisDialog.authorLabel") }}</Label>
            <Input
              id="thesis-cover-author"
              v-model="coverMeta.author"
              data-test="thesis-cover-author"
              :placeholder="t('tasks.result.thesisDialog.authorPlaceholder')"
            />
          </div>
          <div class="grid gap-1">
            <Label for="thesis-cover-advisor">{{ t("tasks.result.thesisDialog.advisorLabel") }}</Label>
            <Input
              id="thesis-cover-advisor"
              v-model="coverMeta.advisor"
              data-test="thesis-cover-advisor"
              :placeholder="t('tasks.result.thesisDialog.advisorPlaceholder')"
            />
          </div>
        </div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="grid gap-1">
            <Label for="thesis-cover-major">{{ t("tasks.result.thesisDialog.majorLabel") }}</Label>
            <Input
              id="thesis-cover-major"
              v-model="coverMeta.major"
              data-test="thesis-cover-major"
              :placeholder="t('tasks.result.thesisDialog.majorPlaceholder')"
            />
          </div>
          <div class="grid gap-1">
            <Label for="thesis-cover-college">{{ t("tasks.result.thesisDialog.collegeLabel") }}</Label>
            <Input
              id="thesis-cover-college"
              v-model="coverMeta.college"
              data-test="thesis-cover-college"
              :placeholder="t('tasks.result.thesisDialog.collegePlaceholder')"
            />
          </div>
        </div>
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" type="button" @click="thesisDialogOpen = false">
          {{ t("common.actions.cancel") }}
        </Button>
        <Button
          size="sm"
          type="button"
          data-test="thesis-template-confirm"
          :disabled="exportingThesis"
          @click="confirmThesisTemplateExport"
        >
          {{
            exportingThesis
              ? t("tasks.result.thesisDialog.exporting")
              : t("tasks.result.thesisDialog.confirm")
          }}
        </Button>
      </div>
    </MotionDialog>

    <!-- LaTeX 工程包模板选择弹窗（Issue #106 Phase 1） -->
    <MotionDialog
      v-model:open="latexDialogOpen"
      :title="t('tasks.result.latexDialog.title')"
      :panel-attrs="{ 'data-test': 'latex-template-dialog', class: 'p-4' }"
    >
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground">
        {{ t("tasks.result.latexDialog.desc") }}
      </p>
      <div class="grid gap-1.5" role="radiogroup" :aria-label="t('tasks.result.latexDialog.groupAria')">
        <button
          v-for="option in latexTemplateOptions"
          :key="option.value"
          type="button"
          role="radio"
          :aria-checked="latexTemplate === option.value"
          :data-test="`latex-template-${option.value}`"
          class="flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors"
          :class="
            latexTemplate === option.value
              ? 'border-primary bg-primary/5'
              : 'border-border hover:bg-muted/40'
          "
          @click="latexTemplate = option.value"
        >
          <span class="min-w-0">
            <span class="block text-xs font-medium">{{ option.label }}</span>
            <span class="mt-0.5 block text-[11px] text-muted-foreground">{{
              option.hint
            }}</span>
          </span>
        </button>
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" type="button" @click="latexDialogOpen = false">
          {{ t("common.actions.cancel") }}
        </Button>
        <Button
          size="sm"
          type="button"
          data-test="latex-export-confirm"
          :disabled="exportingLatex"
          @click="confirmLatexExport"
        >
          {{
            exportingLatex
              ? t("tasks.result.latexDialog.exporting")
              : t("tasks.result.latexDialog.confirm")
          }}
        </Button>
      </div>
    </MotionDialog>

    <!-- 论断核验抽屉：点正文角标、参考文献、选题卡片或证据矩阵非空格子打开，支持上下切换与跳回正文。 -->
    <ClaimEvidenceDrawer
      :open="drawerOpen"
      :index="activeCitation"
      :entry="activeEntry"
      :claims="activeClaims"
      :title="drawerTitle"
      :subtitle="drawerSubtitle"
      :available-indices="availableCitationIndices"
      :locate-index="drawerLocateIndex"
      @close="closeDrawer"
      @select-citation="openCitationByIndex"
      @locate-in-paper="locateCitationInPaper"
    />
  </section>
</template>
