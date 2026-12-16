<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  FileCode2,
  FileSearch,
  FileText,
  MessageSquare,
  PanelBottomOpen,
  Sparkles,
} from "lucide-vue-next";
import { useReducedMotion } from "motion-v";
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
import TaskShareButton from "@/components/tasks/TaskShareButton.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toastError, toastSuccess } from "@/lib/toast";
import type {
  Artifact,
  BibliographyEntry,
  ClaimCheckResult,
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
  /** 桌面宽屏（xl）下嵌入右侧通高原文证据阅读器时禁用弹出抽屉 */
  inlineEvidence?: boolean;
  /** 是否在结果舱右上顶栏渲染「公开分享」按钮（由 TaskDetailView 协调保持全页唯一） */
  showShareButton?: boolean;
}>();

export interface InlineEvidencePayload {
  index: number | null;
  entry: BibliographyEntry | null;
  claims: ClaimCheckResult[];
  title: string | null;
  subtitle: string | null;
  availableIndices: number[];
  locateIndex: number | null;
}

const emit = defineEmits<{
  refresh: [];
  evidenceChange: [payload: InlineEvidencePayload];
  toggleAnnotation: [];
}>();

const moreMenuOpen = ref(false);
const moreMenuRef = ref<HTMLElement | null>(null);
const showFullArticle = ref(false);
const showExtendedRail = ref(false);

function handleDocumentPointerDown(event: MouseEvent): void {
  if (!moreMenuOpen.value) return;
  const target = event.target as Node | null;
  if (moreMenuRef.value && target && !moreMenuRef.value.contains(target)) {
    moreMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("mousedown", handleDocumentPointerDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", handleDocumentPointerDown);
});

const optionalRouter = inject(routerKey, null);

const downloading = ref<"markdown" | "docx" | null>(null);
const exportingProvenance = ref<"markdown" | "json" | null>(null);
const errorMessage = ref<string | null>(null);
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

const SCORE_LABELS: Record<string, string> = {
  citation_traceability: "引用可追溯性",
  quality: "质量",
  coherence: "连贯性",
  coverage: "覆盖面",
};

const scores = computed(() =>
  Object.entries(props.report.scores ?? {}).map(([key, value]) => {
    const numeric = Number(value);
    const valid = typeof value === "number" && Number.isFinite(numeric) && numeric >= 0 && numeric <= 1;
    return {
      key,
      label: SCORE_LABELS[key] ?? key,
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
const CAJ_HINT = "知网 CAJ 格式暂不支持，请先在官网下载 PDF 再上传";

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
    toastError(CAJ_HINT);
    return;
  }
  if (!fileName.endsWith(".pdf")) {
    toastError("仅支持上传 PDF 文件");
    return;
  }
  if (file.size > MAX_UPGRADE_PDF_BYTES) {
    toastError("文件超过 30 MB 上限");
    return;
  }
  upgradingIndex.value = entry.index;
  try {
    await knowledgeApi.upload(file, entry.title, "recursive", undefined, upgradeRefId(entry));
    toastSuccess("已上传并关联，后续任务该文献将使用全文证据");
    emit("refresh");
  } catch (error) {
    toastError((error as Error)?.message || "上传失败，请稍后重试");
  } finally {
    upgradingIndex.value = null;
  }
}

type RichBibliographyEntry = BibliographyEntry & {
  authors?: string[];
  venue?: string | null;
  year?: number | string | null;
  source_url?: string | null;
  evidence_scope?: string | null;
};

const bibliography = computed<RichBibliographyEntry[]>(() =>
  (props.report.bibliography ?? []).map((item, position) => {
    const record = item as Record<string, unknown>;
    const index = Number(record.index ?? position + 1);
    const qualityFlags = parseQualityFlags(record.quality_flags);
    const sourceType = parseSourceType(record.source_type);
    const doiValue = record.doi ?? record.DOI;
    const authors = Array.isArray(record.authors)
      ? record.authors.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
      : [];
    const venue = typeof record.venue === "string" && record.venue.trim() ? record.venue.trim() : null;
    const year =
      typeof record.year === "number" || (typeof record.year === "string" && record.year.trim())
        ? record.year
        : null;
    const evidenceScope =
      typeof record.evidence_scope === "string" && record.evidence_scope.trim()
        ? record.evidence_scope.trim()
        : null;
    return {
      index,
      title: String(record.title ?? record.source_id ?? `文献 ${index}`),
      url: safeUrl(record.source_url ?? record.url),
      verification_status: parseVerificationStatus(record.verification_status),
      is_retracted: typeof record.is_retracted === "boolean" ? record.is_retracted : null,
      // DOI 只在后端真的给出时展开：旧报告没有该键，既有断言不受影响。
      ...(typeof doiValue === "string" && doiValue.trim() ? { doi: doiValue.trim() } : {}),
      ...(authors.length ? { authors } : {}),
      ...(venue ? { venue } : {}),
      ...(year !== null ? { year } : {}),
      ...(evidenceScope ? { evidence_scope: evidenceScope } : {}),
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
  const parts = [`已新增 ${result.created} 条`];
  if (result.skipped) {
    parts.push(`跳过已存在 ${result.skipped} 条`);
  }
  if (result.merged) {
    parts.push(`合并 ${result.merged} 条`);
  }
  if (result.skipped_retracted) {
    parts.push(`已过滤撤稿 ${result.skipped_retracted} 条`);
  }
  if (result.rejected.length) {
    parts.push(`${result.rejected.length} 条未通过入库校验`);
  }
  return parts.join("，");
});

async function handleSaveToLibrary(): Promise<void> {
  if (savingToLibrary.value) {
    return;
  }
  savingToLibrary.value = true;
  librarySaveError.value = null;
  try {
    librarySaveResult.value = await taskApi.saveReferencesToLibrary(props.taskId);
    toastSuccess("参考文献已写入引用库");
  } catch (error) {
    librarySaveError.value = (error as Error)?.message || "存入引用库失败，请稍后重试";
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

const BUCKET_LABELS: Record<EvidenceMatrixCell["bucket"], string> = {
  strong: "强支持",
  weak_or_caveat: "弱支持 / 存疑",
  conflicting: "冲突",
  gap: "空白 / 无法核验",
};

const drawerTitle = computed(() => {
  if (!activeMatrixCell.value) return null;
  const { cell } = activeMatrixCell.value;
  return `证据矩阵 · Q${cell.question_index + 1} · ${BUCKET_LABELS[cell.bucket]}`;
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

const claimVerdictSummary = computed(() => {
  const list = claimChecks.value;
  let supported = 0;
  let conflicting = 0;
  let pending = 0;
  let fulltext = 0;
  for (const item of list) {
    if (item.verdict === "supported") supported += 1;
    else if (item.verdict === "weakly_supported" || item.verdict === "overstated") conflicting += 1;
    else pending += 1;
    if (item.evidence_scope === "full_text") fulltext += 1;
  }
  const coverage = list.length ? Math.round((fulltext / list.length) * 100) : 0;
  return {
    total: list.length,
    supported,
    conflicting,
    pending,
    coverage,
  };
});

function cleanClaimSentence(raw: string): string {
  return raw.replace(/\s*\[E?\d+(?:\s*,\s*E?\d+)*\]/gi, "").trim();
}

function claimRefAnchor(claim: ClaimCheckResult): string {
  const firstId = claim.cited_ref_ids?.[0];
  if (!firstId) return "文献核验";
  const match = firstId.match(/\d+/);
  const idx = match ? Number(match[0]) : null;
  const entry = idx
    ? bibliography.value.find((item) => item.index === idx)
    : undefined;
  if (entry) {
    const rawAuthor = entry.authors?.[0]?.trim() || "";
    const leadAuthor = rawAuthor.split(/[\s,]+/)[0] || "";
    const hasCoAuthors = (entry.authors?.length ?? 0) > 1;
    const yearStr = entry.year ? String(entry.year) : "";
    if (leadAuthor) {
      const authorLabel = hasCoAuthors ? `${leadAuthor} 等` : leadAuthor;
      return `${authorLabel}${yearStr ? `, ${yearStr}` : ""} #${entry.index}`;
    }
    if (entry.venue) {
      return `${entry.venue}${yearStr ? `, ${yearStr}` : ""} #${entry.index}`;
    }
    const shortTitle = entry.title.trim().slice(0, 12);
    return `${shortTitle} #${entry.index}`;
  }
  return firstId;
}

const paperMetaSummary = computed(() => {
  const richList = bibliography.value as RichBibliographyEntry[];
  const firstVenue = richList.find((item) => item.venue)?.venue;
  const firstDoi = richList.find((item) => item.doi)?.doi;
  const parts: string[] = [];
  if (firstVenue) parts.push(firstVenue);
  if (firstDoi) parts.push(`DOI: ${firstDoi}`);
  if (richList.length > 0) parts.push(`${richList.length} 篇引用`);
  return parts.length ? parts.join(" · ") : "多智能体可追溯综述 · 句级核验";
});

const paperLeadAuthors = computed(() => {
  const richList = bibliography.value as RichBibliographyEntry[];
  const authors = richList
    .slice(0, 2)
    .map((item) => item.authors?.[0])
    .filter((a): a is string => Boolean(a));
  if (authors.length) return `${authors.join(" · ")} 等文献证据合成`;
  return `多智能体证据合成 · 共纳入 ${richList.length} 篇核心文献`;
});

const markdownExcerpt = computed(() => {
  const plain = (props.report.final_markdown ?? "")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_`>#]/g, "")
    .trim();
  if (!plain) return "暂无正文摘要。";
  return plain.length > 180 ? `${plain.slice(0, 180)}…` : plain;
});

function claimFourStateBadge(claim: ClaimCheckResult): {
  label: string;
  pillClass: string;
  kind: "verified" | "conflicting" | "validated" | "alert";
} {
  const pct = Math.round(claim.confidence * 100);
  if (claim.verdict === "supported") {
    return {
      label: pct > 0 ? `原文已证实（${pct}% 共识）` : "原文已证实",
      pillClass: "vp-state-verified",
      kind: "verified",
    };
  }
  if (claim.verdict === "weakly_supported" || claim.verdict === "overstated") {
    return {
      label: "存在分歧",
      pillClass: "vp-state-conflicting",
      kind: "conflicting",
    };
  }
  if (claim.verdict === "contradicted" || claim.verdict === "misrepresented") {
    return {
      label: "风险警示",
      pillClass: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:border-rose-400/40 dark:text-rose-300",
      kind: "alert",
    };
  }
  return {
    label: "交叉核验已验证",
    pillClass: "vp-state-validated",
    kind: "validated",
  };
}

watch(
  () => [props.inlineEvidence, bibliography.value.length, claimChecks.value.length] as const,
  ([inline]) => {
    if (!inline || activeCitation.value !== null || activeMatrixCell.value !== null) return;
    const firstCheckRef = claimChecks.value[0]?.cited_ref_ids?.[0];
    if (firstCheckRef) {
      const m = firstCheckRef.match(/\d+/);
      if (m) {
        activeCitation.value = Number(m[0]);
        return;
      }
    }
    if (bibliography.value[0]) {
      activeCitation.value = bibliography.value[0].index;
    }
  },
  { immediate: true },
);

const inlineEvidencePayload = computed<InlineEvidencePayload>(() => ({
  index: activeCitation.value,
  entry: activeEntry.value,
  claims: activeClaims.value,
  title: drawerTitle.value,
  subtitle: drawerSubtitle.value,
  availableIndices: availableCitationIndices.value,
  locateIndex: drawerLocateIndex.value,
}));

watch(
  inlineEvidencePayload,
  (payload) => {
    emit("evidenceChange", payload);
  },
  { immediate: true },
);

defineExpose({
  selectCitation: openCitationByIndex,
  locateInPaper: locateCitationInPaper,
});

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
        title: (props.taskTitle ?? "").trim() || "文献综述",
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
        ? `已为 Q${questionIndex + 1} 定向补充 ${res.added_count} 篇文献（去重 ${res.duplicate_count} 篇）。`
        : `Q${questionIndex + 1} 未检出更多新文献（命中 ${res.duplicate_count} 篇已有文献）。`;
    emit("refresh");
  } catch (error) {
    errorMessage.value = (error as Error).message || "补检索失败";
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
    const reason = entry.retraction_reason ? `（${entry.retraction_reason}）` : "";
    const notice = entry.retraction_notice_doi ? `，撤稿声明 ${entry.retraction_notice_doi}` : "";
    return `[${entry.index}] ${entry.title}${reason}${notice}`;
  });
  return `以下文献已被撤稿：${items.join("；")}。正文对这些来源的引用不能作为论据，请移除相关论断或更换来源后再导出。`;
});

const QUALITY_TONES: Record<QualityFlag, string> = {
  retracted: "border-destructive/30 bg-destructive/10 text-destructive",
  preprint: "border-warning/30 bg-warning/10 text-warning",
  low_citation: "border-border bg-muted text-muted-foreground",
};

/** 低被引标签带具体次数；撤稿标签悬停给出原因/声明 DOI。 */
function qualityBadgeLabel(flag: QualityFlag, entry: BibliographyEntry): string {
  if (flag === "low_citation" && typeof entry.cited_by_count === "number") {
    return `低被引 · ${entry.cited_by_count} 次`;
  }
  return QUALITY_FLAG_LABELS[flag];
}

function qualityBadgeTitle(flag: QualityFlag, entry: BibliographyEntry): string | undefined {
  if (flag !== "retracted") {
    return undefined;
  }
  if (entry.retraction_reason) {
    return `撤稿原因：${entry.retraction_reason}`;
  }
  if (entry.retraction_notice_doi) {
    return `撤稿声明：${entry.retraction_notice_doi}`;
  }
  return "该文献已被撤稿";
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
    toastSuccess(kind === "markdown" ? "已导出 Markdown" : "已导出 DOCX");
  } catch (error) {
    errorMessage.value = (error as Error).message || "下载失败";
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
    toastSuccess("已导出可审计溯源包");
  } catch (error) {
    errorMessage.value = (error as Error).message || "溯源包导出失败";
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
const LATEX_TEMPLATE_OPTIONS: ReadonlyArray<{
  value: "generic_ctex" | "ieee" | "acl";
  label: string;
  hint: string;
}> = [
  {
    value: "generic_ctex",
    label: "通用中文（XeLaTeX）",
    hint: "article + ctex + gbt7714，中英混排零乱码",
  },
  {
    value: "ieee",
    label: "IEEE 会议双栏",
    hint: "IEEEtran + cite，适配电类/计算机会议投稿",
  },
  {
    value: "acl",
    label: "ACL 会议双栏",
    hint: "article 双栏 + natbib，Overleaf 直接可编",
  },
];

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
    toastSuccess("已导出 LaTeX 工程包");
    latexDialogOpen.value = false;
  } catch (error) {
    errorMessage.value = (error as Error).message || "LaTeX 工程包导出失败";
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
const thesisExportSuffix = computed(() => (isProposalTask.value ? "开题报告" : "高校标准综述"));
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
  return match?.[1]?.trim() || (isProposalTask.value ? "开题报告" : "文献综述");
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
  const summary = [
    `选题痛点：${card.problem}`,
    `文献洞见：${card.insight}`,
    `拟采用方案：${card.proposed_mechanism}`,
    `验证思路：${card.validation_plan}`,
    card.novelty_rationale ? `新颖性：${card.novelty_rationale}` : "",
    `来源引用：${card.cited_ref_ids.join("、")}`,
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
    const title = String(record.title ?? record.source_id ?? `文献 ${idx}`).trim();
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
      isProposalTask.value ? "已按高校标准开题报告母版导出 DOCX" : "已按高校标准母版导出 DOCX",
    );
  } catch (error) {
    errorMessage.value = (error as Error).message || "高校标准母版导出失败";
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
  <section
    :class="
      props.inlineEvidence
        ? 'flex flex-col gap-3'
        : 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]'
    "
    data-test="task-result"
  >
    <!-- 正文主舱：界面 5-2 左列第二舱（默认展示 3~4 条精炼句级彩色果冻核验流，点「全文与更多」按需展开） -->
    <article
      class="vp-glass-tray vp-command-hub-surface min-w-0 space-y-2.5 rounded-[20px] p-4 sm:px-5 sm:py-4"
      data-test="result-paper"
    >
      <!-- 顶行：左眉题；右并排清透微晶钮「公开分享」「导出 .docx」「全文与更多 ▾」 -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-[11px] font-medium text-muted-foreground">
          学术综述正文与句级核验 · {{ isProposalTask ? "开题报告" : "系统综述" }}
        </p>

        <div class="flex flex-wrap items-center gap-1.5">
          <TaskShareButton v-if="props.showShareButton" :task-id="props.taskId" />

          <button
            type="button"
            data-test="download-docx"
            class="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-slate-200/85 bg-white/85 px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/14 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/12"
            :disabled="!findArtifact('docx') || downloading !== null"
            :title="!findArtifact('docx') ? '当前任务未生成 DOCX 产物' : '导出 Word (.docx) 文稿'"
            @click="download('docx')"
          >
            <Download :size="13.5" aria-hidden="true" />
            <span>导出 .docx</span>
          </button>

          <div ref="moreMenuRef" class="relative">
            <button
              type="button"
              data-test="result-more-menu-trigger"
              aria-haspopup="menu"
              :aria-expanded="moreMenuOpen"
              class="inline-flex h-8 items-center gap-1 rounded-[9px] border border-slate-200/85 bg-white/85 px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/12"
              @click="moreMenuOpen = !moreMenuOpen"
            >
              <span>全文与更多</span>
              <ChevronDown class="size-3.5 transition-transform" :class="moreMenuOpen ? 'rotate-180' : ''" aria-hidden="true" />
            </button>

            <div
              v-if="moreMenuOpen"
              role="menu"
              data-test="result-more-menu"
              class="absolute top-full right-0 z-30 mt-1.5 grid w-52 gap-0.5 rounded-[14px] border border-slate-200/90 bg-white/95 p-1.5 text-xs shadow-lg dark:border-white/16 dark:bg-[#152236]/95"
            >
              <button
                type="button"
                role="menuitem"
                data-test="toggle-full-article"
                class="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 dark:hover:bg-white/10"
                @click="
                  showFullArticle = !showFullArticle;
                  resultView = 'paper';
                  showSource = false;
                  moreMenuOpen = false;
                "
              >
                <span>{{ showFullArticle ? "切回精炼核验流" : "展开完整章节正文" }}</span>
              </button>
              <button
                v-if="hasMatrix"
                type="button"
                role="menuitem"
                data-test="result-tab-matrix"
                class="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 dark:hover:bg-white/10"
                @click="
                  resultView = resultView === 'matrix' ? 'paper' : 'matrix';
                  moreMenuOpen = false;
                "
              >
                <span>{{ resultView === "matrix" ? "返回综述核验" : "研究空白矩阵" }}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="toggle-md-source"
                class="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 dark:hover:bg-white/10"
                @click="
                  resultView = 'paper';
                  showSource = !showSource;
                  moreMenuOpen = false;
                "
              >
                <span>{{ showSource ? "退出源码视图" : "查看 Markdown 源码" }}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="toggle-annotation"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 dark:hover:bg-white/10"
                @click="
                  emit('toggleAnnotation');
                  moreMenuOpen = false;
                "
              >
                <MessageSquare class="size-3.5" aria-hidden="true" />
                <span>导师批注</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="toggle-evidence-rail"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 dark:hover:bg-white/10"
                @click="
                  showExtendedRail = !showExtendedRail;
                  moreMenuOpen = false;
                "
              >
                <PanelBottomOpen class="size-3.5" aria-hidden="true" />
                <span>{{ showExtendedRail ? "收起证据与参考文献" : "展开证据详情与参考文献" }}</span>
              </button>

              <div class="my-1 border-t border-slate-200/80 dark:border-white/10" />

              <button
                type="button"
                role="menuitem"
                data-test="download-markdown"
                :disabled="!findArtifact('markdown') || downloading !== null"
                :title="!findArtifact('markdown') ? '当前任务未生成 Markdown 产物' : '下载 Markdown 原文'"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  download('markdown');
                  moreMenuOpen = false;
                "
              >
                <Download class="size-3.5" aria-hidden="true" />
                <span>下载 Markdown (.md)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="export-thesis-template-btn"
                :disabled="downloading !== null || exportingThesis"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  openThesisTemplateDialog();
                  moreMenuOpen = false;
                "
              >
                <BookOpen class="size-3.5" aria-hidden="true" />
                <span>{{ isProposalTask ? "开题报告母版 (.docx)" : "高校标准母版 (.docx)" }}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="export-latex-btn"
                :disabled="downloading !== null || exportingThesis || exportingLatex"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  openLatexDialog();
                  moreMenuOpen = false;
                "
              >
                <FileCode2 class="size-3.5" aria-hidden="true" />
                <span>导出 LaTeX 工程包</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="export-provenance-md"
                :disabled="downloading !== null || exportingProvenance !== null"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  downloadProvenance('markdown');
                  moreMenuOpen = false;
                "
              >
                <Download class="size-3.5" aria-hidden="true" />
                <span>导出溯源附录 (MD)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-test="export-provenance-json"
                :disabled="downloading !== null || exportingProvenance !== null"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  downloadProvenance('json');
                  moreMenuOpen = false;
                "
              >
                <Download class="size-3.5" aria-hidden="true" />
                <span>导出溯源附录 (JSON)</span>
              </button>
              <button
                v-if="!isProposalTask"
                type="button"
                role="menuitem"
                data-test="create-proposal-btn"
                :disabled="downloading !== null"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  createProposalTask();
                  moreMenuOpen = false;
                "
              >
                <FileText class="size-3.5" aria-hidden="true" />
                <span>生成开题报告</span>
              </button>
              <button
                v-if="props.report.final_markdown?.trim()"
                type="button"
                role="menuitem"
                data-test="send-to-manuscript-review"
                :disabled="downloading !== null"
                class="flex w-full items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-foreground hover:bg-slate-100/90 disabled:opacity-45 dark:hover:bg-white/10"
                @click="
                  sendToManuscriptReview();
                  moreMenuOpen = false;
                "
              >
                <FileSearch class="size-3.5" aria-hidden="true" />
                <span>送草稿预审</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 学术题头：直接排在玻璃底面上（不套内层大白框） -->
      <div class="space-y-0.5">
        <p class="text-[10.5px] text-muted-foreground tabular-nums">
          {{ paperMetaSummary }}
        </p>
        <h2 class="text-[17px] font-bold leading-snug tracking-tight text-foreground">
          {{ props.taskTitle || defaultThesisTitle }}
        </h2>
        <p class="text-[11px] text-muted-foreground">
          {{ paperLeadAuthors }}
        </p>
      </div>

      <Alert
        v-if="gapNotice"
        variant="info"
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
            前往 PRISMA 筛选查看新增文献 →
          </Button>
        </template>
      </Alert>

      <!-- 撤稿警示：引用已撤稿文献时在顶部显式提示 -->
      <Alert
        v-if="retractedEntries.length"
        variant="destructive"
        :dismissible="false"
        data-test="retracted-banner"
        :title="`本文引用了 ${retractedEntries.length} 篇已撤稿文献`"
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
            核验 [{{ entry.index }}]
          </Button>
        </template>
      </Alert>

      <EvidenceMatrixView
        v-if="props.report.evidence_matrix && resultView === 'matrix'"
        :matrix="props.report.evidence_matrix"
        :filling-index="fillingQuestionIndex"
        @select-cell="openMatrixCell"
        @fill-gap="handleFillGap"
      />

      <pre
        v-else-if="showSource"
        data-test="result-markdown-source"
        class="max-h-[55vh] overflow-auto rounded-[14px] border border-slate-200/85 bg-white/94 p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap dark:border-white/10 dark:bg-[#0D1525]/80"
        >{{ props.report.final_markdown }}</pre
      >

      <!-- 按需展开完整章节正文（从「全文与更多」或底部「展开全文」开启） -->
      <div
        v-else-if="showFullArticle"
        class="space-y-2.5"
      >
        <div
          ref="markdownContainerRef"
          data-test="result-markdown"
          class="md-body max-h-none max-w-none overflow-visible rounded-[14px] border border-slate-200/80 bg-white/88 px-5 py-5 font-display [&_p]:max-w-none [&_li]:max-w-none dark:border-white/10 dark:bg-white/[0.04]"
          v-html="renderedMarkdown"
          @click="onPaperClick"
        />
      </div>

      <!-- 默认首屏主视图：1:1 复刻定稿图 2 & 3 的 3~4 条精炼 [论断 N] 句级彩色果冻核验流 -->
      <div v-else class="space-y-1.5 pt-0.5">
        <div v-if="claimChecks.length" class="space-y-1.5" data-test="claim-stream-list">
          <button
            v-for="(claim, cIdx) in claimChecks.slice(0, 3)"
            :key="claim.claim_id"
            type="button"
            :data-test="`claim-stream-${cIdx}`"
            class="block w-full rounded-[10px] px-2 py-1 text-left text-[12.5px] leading-[1.68] transition-colors hover:bg-white/65 dark:hover:bg-white/[0.05]"
            @click="claim.cited_ref_ids?.[0] ? openCitationByRefId(claim.cited_ref_ids[0]) : undefined"
          >
            <span class="mr-1 font-semibold text-slate-500 dark:text-slate-400">[论断 {{ cIdx + 1 }}]</span>
            <span class="text-foreground">{{ cleanClaimSentence(claim.sentence_text) }}</span>
            <span
              :class="[
                'ml-1.5 inline-flex items-center gap-1 align-middle rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold',
                claimFourStateBadge(claim).pillClass,
              ]"
            >
              <Check v-if="claimFourStateBadge(claim).kind === 'verified'" class="size-3" aria-hidden="true" />
              <AlertTriangle v-else-if="claimFourStateBadge(claim).kind === 'conflicting' || claimFourStateBadge(claim).kind === 'alert'" class="size-3" aria-hidden="true" />
              <Sparkles v-else class="size-3" aria-hidden="true" />
              <span>{{ claimFourStateBadge(claim).label }}</span>
            </span>
            <span class="ml-1.5 inline-block text-[11px] font-medium text-slate-500 tabular-nums dark:text-slate-400">
              [{{ claimRefAnchor(claim) }}]
            </span>
          </button>
        </div>

        <p v-else class="rounded-[10px] px-1 py-1 text-[12.5px] leading-relaxed text-foreground/90">
          {{ markdownExcerpt }}
        </p>
      </div>

      <!-- 底部单行汇总微晶胶囊条 -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div
          data-test="claim-summary-strip"
          class="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[9px] border border-slate-200/80 bg-white/75 px-3 py-1 text-[11px] font-medium text-muted-foreground tabular-nums dark:border-white/10 dark:bg-white/[0.05]"
        >
          <span>已核验 {{ claimVerdictSummary.total }} 条论断</span>
          <span aria-hidden="true">·</span>
          <span class="text-emerald-700 dark:text-emerald-300">{{ claimVerdictSummary.supported }} 条证实</span>
          <span aria-hidden="true">·</span>
          <span class="text-amber-700 dark:text-amber-300">{{ claimVerdictSummary.conflicting }} 条分歧</span>
          <span aria-hidden="true">·</span>
          <span>{{ claimVerdictSummary.pending }} 条待审</span>
          <span aria-hidden="true">·</span>
          <span>全文覆盖率 {{ claimVerdictSummary.coverage }}%</span>
        </div>

        <button
          type="button"
          data-test="expand-article-inline"
          class="text-[11px] font-medium text-primary underline-offset-4 hover:underline"
          @click="showFullArticle = !showFullArticle; resultView = 'paper'; showSource = false"
        >
          {{ showFullArticle ? "收起全文" : "展开全文 →" }}
        </button>
      </div>
    </article>

    <slot name="after-paper" />

    <!-- 证据与导出分组栏：默认从首屏收起以保三舱同屏对齐，点「全文与更多 → 展开证据详情」按需展开 -->
    <aside
      v-if="showExtendedRail"
      class="vp-glass-tray vp-command-hub-surface flex min-w-0 flex-col gap-5 rounded-[22px] p-5"
      data-test="evidence-rail"
    >
      <!-- 全文证据占比（全文获取 Phase B）：没有 fulltext_summary 时整块不显示 -->
      <section
        v-if="fulltextSummary"
        class="border-b border-border pb-5"
        data-test="fulltext-summary"
      >
        <div class="mb-2 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">全文证据占比</h3>
          <span class="text-[9px] tracking-wider text-muted-foreground">开放获取抓取</span>
        </div>
        <p class="text-xs leading-5 tabular-nums" data-test="fulltext-summary-counts">
          全文证据 {{ fulltextSummary.succeeded }} 篇 / 仅题录摘要
          {{ fulltextSummary.fallback_metadata }} 篇
          <span
            v-if="fulltextSummary.scanned_skipped > 0"
            class="text-muted-foreground"
          >
            · 扫描件跳过 {{ fulltextSummary.scanned_skipped }} 篇
          </span>
          <span v-if="fulltextSummary.failed > 0" class="text-muted-foreground">
            · 抓取失败 {{ fulltextSummary.failed }} 篇
          </span>
        </p>
        <p class="mt-1 text-[11px] leading-4 text-muted-foreground">
          全文来自开放获取自动抓取；中文付费文献可用剪藏扩展附带 PDF 上传。
        </p>
      </section>

      <section class="border-b border-border pb-5">
        <ReferenceVerificationPanel :summary="verificationSummary" :entries="bibliography" />
      </section>

      <section class="border-b border-border pb-5">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">质量检查</h3>
          <span class="text-[9px] tracking-wider text-muted-foreground">百分制评分</span>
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
              不可用
            </span>
          </li>
        </ul>
        <p v-else data-test="result-scores-empty" class="text-xs leading-5 text-muted-foreground">
          暂无评分。当前报告未提供可用的质量分数。
        </p>
      </section>

      <section class="border-b border-border pb-5">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium">参考文献</h3>
          <div class="flex items-center gap-2">
            <span v-if="bibliography.length" class="text-[9px] tracking-wider text-muted-foreground tabular-nums">
              共 {{ bibliography.length }} 条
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
              {{ savingToLibrary ? "存入中…" : librarySaveResult ? "已存入引用库" : "存入引用库" }}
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
            查看引用库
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
                  title="已结合 PDF 全文片段开展句级核验"
                >
                  全文
                </span>
                <span
                  v-else-if="evidenceScopeByIndex.get(entry.index) === 'abstract_only'"
                  class="inline-flex items-center rounded-full border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] leading-3 font-medium text-warning"
                  :data-test="`bibliography-scope-${entry.index}`"
                  title="当前仅基于题录摘要核验，可上传 PDF 升级为全文核验"
                >
                  仅摘要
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
                  核验详情
                </button>
                <button
                  type="button"
                  class="text-[11px] text-primary underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                  :data-test="`upload-pdf-upgrade-${entry.index}`"
                  :disabled="upgradingIndex !== null"
                  :title="
                    evidenceScopeByIndex.get(entry.index) === 'full_text'
                      ? '重新上传 PDF 替换当前全文缓存'
                      : '补充上传全文 PDF 以升级句级核验'
                  "
                  @click="pickUpgradePdf(entry)"
                >
                  {{
                    upgradingIndex === entry.index
                      ? "上传中…"
                      : evidenceScopeByIndex.get(entry.index) === "full_text"
                        ? "替换 PDF"
                        : "上传 PDF"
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
          暂无参考文献。当前报告没有提供可展示的条目。
        </p>
      </section>

      <section v-if="props.report.issues?.length" class="border-b border-border pb-5">
        <h3 class="mb-2 text-sm font-medium">待改进</h3>
        <ul class="list-disc space-y-1 pl-4 text-xs leading-5 text-muted-foreground" data-test="result-issues">
          <li v-for="issue in props.report.issues" :key="issue">{{ issue }}</li>
        </ul>
      </section>

      <section>
        <h3 class="mb-2 text-sm font-medium">导出与交付</h3>
        <p
          v-if="retractedEntries.length"
          data-test="export-retracted-warning"
          class="mb-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] leading-snug text-destructive tabular-nums"
        >
          注意：当前综述仍引用了 {{ retractedEntries.length }} 篇已撤稿文献，建议先核查撤稿提示后再导出交付。
        </p>
        <div class="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            data-test="download-markdown"
            type="button"
            :disabled="!findArtifact('markdown') || downloading !== null"
            :title="!findArtifact('markdown') ? '当前任务未生成 Markdown 产物' : '下载 Markdown 原文'"
            @click="download('markdown')"
          >
            <Download :size="15" aria-hidden="true" /> Markdown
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
            <Download :size="15" aria-hidden="true" /> 溯源附录 (MD)
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-test="export-provenance-json"
            type="button"
            :disabled="downloading !== null || exportingProvenance !== null"
            @click="downloadProvenance('json')"
          >
            <Download :size="15" aria-hidden="true" /> 溯源附录 (JSON)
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
            {{ isProposalTask ? "开题报告母版" : "高校标准母版" }}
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
            <FileCode2 :size="15" aria-hidden="true" /> LaTeX 工程包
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
            <FileText :size="15" aria-hidden="true" /> 生成开题报告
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
            <FileSearch :size="15" aria-hidden="true" /> 送草稿预审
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

    <!-- 宽幅扩展产出（综述配图 + 选题构思卡片）：仅展开证据详情时显示 -->
    <div v-if="showExtendedRail" class="min-w-0 space-y-5 lg:col-span-2" data-test="result-wide-panels">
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
      :title="isProposalTask ? '按高校标准开题报告母版导出 Word' : '按高校标准母版导出 Word'"
      :aria-label="isProposalTask ? '高校标准开题报告母版封面信息' : '高校标准综述母版封面信息'"
      initial-focus="#thesis-cover-title"
      :panel-attrs="{ 'data-test': 'thesis-template-dialog', class: 'p-4' }"
    >
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground">
        {{
          isProposalTask
            ? "生成符合高校开题报告规范的可打印 .docx（中仿宋 + 英 Times New Roman、技术路线流程图、进度三线表、奇数页起章）。"
            : "生成符合高校开题/学位论文规范的可打印 .docx（中仿宋 + 英 Times New Roman、三线表、学术插图、奇数页起章）。"
        }}
      </p>
      <div class="grid gap-2.5">
        <div class="grid gap-1">
          <Label for="thesis-cover-title">论文题目</Label>
          <Input
            id="thesis-cover-title"
            v-model="coverMeta.title"
            data-test="thesis-cover-title"
            placeholder="输入综述题目"
          />
        </div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="grid gap-1">
            <Label for="thesis-cover-author">作者姓名</Label>
            <Input
              id="thesis-cover-author"
              v-model="coverMeta.author"
              data-test="thesis-cover-author"
              placeholder="如 张三"
            />
          </div>
          <div class="grid gap-1">
            <Label for="thesis-cover-advisor">指导教师</Label>
            <Input
              id="thesis-cover-advisor"
              v-model="coverMeta.advisor"
              data-test="thesis-cover-advisor"
              placeholder="如 李四 教授"
            />
          </div>
        </div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div class="grid gap-1">
            <Label for="thesis-cover-major">专业</Label>
            <Input
              id="thesis-cover-major"
              v-model="coverMeta.major"
              data-test="thesis-cover-major"
              placeholder="如 计算机科学与技术"
            />
          </div>
          <div class="grid gap-1">
            <Label for="thesis-cover-college">学院</Label>
            <Input
              id="thesis-cover-college"
              v-model="coverMeta.college"
              data-test="thesis-cover-college"
              placeholder="如 计算机学院"
            />
          </div>
        </div>
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" type="button" @click="thesisDialogOpen = false">
          取消
        </Button>
        <Button
          size="sm"
          type="button"
          data-test="thesis-template-confirm"
          :disabled="exportingThesis"
          @click="confirmThesisTemplateExport"
        >
          {{ exportingThesis ? "生成中…" : "确认导出 DOCX" }}
        </Button>
      </div>
    </MotionDialog>

    <!-- LaTeX 工程包模板选择弹窗（Issue #106 Phase 1） -->
    <MotionDialog
      v-model:open="latexDialogOpen"
      title="导出 Overleaf-ready LaTeX 工程包"
      :panel-attrs="{ 'data-test': 'latex-template-dialog', class: 'p-4' }"
    >
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground">
        生成可直接上传 Overleaf 的 .zip（main.tex + references.bib + README.txt），正文
        [n] 引用会自动映射为 \cite 键。
      </p>
      <div class="grid gap-1.5" role="radiogroup" aria-label="LaTeX 模板">
        <button
          v-for="option in LATEX_TEMPLATE_OPTIONS"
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
          取消
        </Button>
        <Button
          size="sm"
          type="button"
          data-test="latex-export-confirm"
          :disabled="exportingLatex"
          @click="confirmLatexExport"
        >
          {{ exportingLatex ? "打包中…" : "确认导出 ZIP" }}
        </Button>
      </div>
    </MotionDialog>

    <!-- 论断核验抽屉：仅在非内联阅读器（窄屏或独立组件模式）打开，避免与右侧 TaskEvidenceViewer 重复挂载 -->
    <ClaimEvidenceDrawer
      :open="drawerOpen && !props.inlineEvidence"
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
