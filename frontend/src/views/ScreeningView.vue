<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import DOMPurify from "dompurify";
import { ArrowLeft, Check, CircleX, Code2, Copy, MinusCircle, Sparkles, Table2 } from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import FunnelChart from "@/components/charts/FunnelChart.vue";
import type { FunnelStageInput } from "@/components/charts/build-funnel";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import CreateExtractionDialog, {
  type ExtractionCandidateSource,
} from "@/components/extractions/CreateExtractionDialog.vue";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useTheme } from "@/composables/useTheme";
import { TRANSITION_MICRO } from "@/lib/ease";
import { hasActiveOverlays } from "@/lib/overlay";
import { toastError, toastSuccess } from "@/lib/toast";
import type { ExtractionTableOut } from "@/api/extractions";
import {
  createDecision,
  getPrismaCounts,
  getScreeningPriority,
  listScreeningRecords,
  undoLatestDecision,
} from "@/api/screening";
import type { PrismaCounts, ScreeningPriority, ScreeningRecord } from "@/api/types";
import { cleanAbstractLatex } from "@/utils/latex-text";

/**
 * PRISMA 筛选工作台（Phase 2）：候选列表 + 逐条决策 + PRISMA 计数。
 *
 * 样式走 shadcn-vue / Nova 规范（AGENTS.md §6.5）。
 *
 * ⚠️ 测试契约（不要改）：`data-test="screening-row-<id>"` / `screening-include-<id>` /
 * `screening-exclude-<id>` / `screening-maybe-<id>` / `screening-exclude-form-<id>` /
 * `screening-exclude-reason-<id>` / `screening-exclude-submit-<id>` /
 * `screening-prisma` / `screening-mermaid` / `screening-error` / `screening-empty` /
 * `screening-stage-filter` / `screening-priority-toggle` / `screening-priority-status` /
 * `screening-priority-rank-<id>`。
 */
const props = defineProps<{ taskId: string }>();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const router = inject(routerKey, null);
const reducedMotion = useReducedMotion();
const { isDark } = useTheme();

const sectionRef = ref<HTMLElement | null>(null);
const records = ref<ScreeningRecord[]>([]);
const prisma = ref<PrismaCounts | null>(null);
const loading = ref(false);
/** 首轮加载是否完成（issue #77）：loading 初始 false，空态必须等请求回来再渲染。 */
const loaded = ref(false);
const showSkeleton = useDelayedLoading(() => loading.value && !records.value.length);
const error = ref<string | null>(null);
const success = ref<string | null>(null);
const busyIds = ref<Set<string>>(new Set());

function isRecordBusy(recordId: string): boolean {
  return busyIds.value.has(recordId);
}

function setRecordBusy(recordId: string, busy: boolean) {
  const next = new Set(busyIds.value);
  if (busy) {
    next.add(recordId);
  } else {
    next.delete(recordId);
  }
  busyIds.value = next;
}
const excludeFormId = ref<string | null>(null);
const instantCloseExcludeId = ref<string | null>(null);
const excludeReason = ref("");
const excludeReasonErrorId = ref<string | null>(null);
const rollbackFlashId = ref<string | null>(null);
const priorityStale = ref(false);
const stageFilter = ref("");
const stageFilterOptions = computed<readonly SelectOption[]>(() => [
  { value: "", label: t("research.screening.stages.all") },
  { value: "title_abstract", label: t("research.screening.stages.title_abstract") },
  { value: "fulltext", label: t("research.screening.stages.fulltext") },
  { value: "included", label: t("research.screening.stages.included") },
]);
const expandedAbstractIds = ref<Set<string>>(new Set());

function isAbstractExpanded(recordId: string): boolean {
  return expandedAbstractIds.value.has(recordId);
}

function toggleAbstract(recordId: string) {
  const next = new Set(expandedAbstractIds.value);
  if (next.has(recordId)) {
    next.delete(recordId);
  } else {
    next.add(recordId);
  }
  expandedAbstractIds.value = next;
}

function isLongAbstract(text: string): boolean {
  return text.trim().length > 140;
}
const extractionDialogOpen = ref(false);
const extractionSources = ref<ExtractionCandidateSource[]>([]);
const loadingIncluded = ref(false);

const mermaidSvg = ref("");
const mermaidRenderError = ref(false);
const mermaidCopied = ref(false);

let rollbackTimer: ReturnType<typeof setTimeout> | null = null;
let successTimer: ReturnType<typeof setTimeout> | null = null;
let mermaidCopyTimer: ReturnType<typeof setTimeout> | null = null;
let mermaidRenderSeq = 0;
let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;

interface UndoTarget {
  recordId: string;
  title: string;
  snapshot: {
    current_stage: ScreeningRecord["current_stage"];
    current_verdict: ScreeningRecord["current_verdict"];
    current_exclusion_reason: ScreeningRecord["current_exclusion_reason"];
  };
}

const undoTarget = ref<UndoTarget | null>(null);
const undoing = ref(false);

function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid").catch((err) => {
      mermaidModulePromise = null;
      throw err;
    });
  }
  return mermaidModulePromise;
}

function setSuccessBanner(
  message: string | null,
  nextUndo: UndoTarget | null = null,
  durationMs = 5000,
) {
  if (successTimer !== null) {
    clearTimeout(successTimer);
    successTimer = null;
  }
  success.value = message;
  undoTarget.value = nextUndo;
  if (message) {
    successTimer = setTimeout(() => {
      successTimer = null;
      success.value = null;
      undoTarget.value = null;
    }, durationMs);
  }
}

function triggerRollbackFlash(recordId: string) {
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
  rollbackFlashId.value = recordId;
  rollbackTimer = setTimeout(() => {
    rollbackTimer = null;
    rollbackFlashId.value = null;
  }, 800);
}

const includedCount = computed(() => {
  const fromPrisma = prisma.value?.included ?? 0;
  const fromLoaded = records.value.filter((item) => item.current_stage === "included").length;
  return Math.max(fromPrisma, fromLoaded);
});

async function openExtractionFromIncluded() {
  error.value = null;
  loadingIncluded.value = true;
  try {
    const includedList =
      stageFilter.value === "included"
        ? records.value.filter((item) => item.current_stage === "included")
        : await listScreeningRecords(props.taskId, "included");
    if (!includedList.length) {
      error.value = t("research.screening.noIncludedForExtraction");
      return;
    }
    extractionSources.value = includedList.map((item) => ({
      source_type: "screening_record",
      source_id: item.record_id,
      title: item.title,
    }));
    extractionDialogOpen.value = true;
  } catch (err) {
    error.value = (err as Error).message || t("research.screening.loadIncludedFailed");
  } finally {
    loadingIncluded.value = false;
  }
}

function handleExtractionCreated(created: ExtractionTableOut) {
  extractionDialogOpen.value = false;
  if (router) {
    void router.push({ name: "extractions", params: { tableId: created.id } });
  }
}

/** 任务还没跑筛选时五个计数全是 0：不画空漏斗（容易误读成「筛选坏了」）。 */
const hasPrismaData = computed(
  () => (prisma.value?.identified_total ?? 0) > 0 || (prisma.value?.included ?? 0) > 0,
);

/**
 * PRISMA 阶段（顺序即流程顺序）。
 *
 * 每一段都是**进入该阶段的记录数**，不是排除数：排除数单独放在 `excluded`，
 * 由阶段行右侧的转化率体现。混用会出现「越排越多人」的错误观感。
 */
const funnelStages = computed<FunnelStageInput[]>(() => {
  const counts = prisma.value;
  if (!counts) return [];
  return [
    { id: "identified", label: t("research.screening.funnelStages.identified"), value: counts.identified_total },
    { id: "deduped", label: t("research.screening.funnelStages.deduped"), value: counts.records_screened },
    { id: "title_abstract", label: t("research.screening.funnelStages.title_abstract"), value: counts.title_abstract.screened },
    { id: "fulltext", label: t("research.screening.funnelStages.fulltext"), value: counts.fulltext.assessed },
    { id: "included", label: t("research.screening.funnelStages.included"), value: counts.included },
  ];
});

// 主动排序（默认关闭）：关闭时零额外请求，列表行为与旧版完全一致。
const priorityEnabled = ref(false);
const priority = ref<ScreeningPriority | null>(null);
const priorityLoading = ref(false);
const priorityError = ref<string | null>(null);

const stageLabels = computed<Record<string, string>>(() => ({
  title_abstract: t("research.screening.stages.title_abstract"),
  fulltext: t("research.screening.stages.fulltext"),
  included: t("research.screening.stages.included"),
}));

/** 业务阶段 → Badge 语义变体（与 StatusBadge 的口径一致）。 */
const STAGE_TONE: Record<string, NonNullable<BadgeVariants["variant"]>> = {
  title_abstract: "muted",
  fulltext: "default",
  included: "success",
};

const hint = computed(() => {
  if (!records.value.length) {
    return t("research.screening.emptyHintNoRecords");
  }
  return t("research.screening.hintSummary", {
    total: records.value.length,
    included: prisma.value?.included ?? 0,
  });
});

/** 推荐名次表：record_id → rank。只用于展示「推荐优先 #n」，不参与纳入/排除。 */
const priorityRanks = computed(
  () => new Map((priority.value?.items ?? []).map((item) => [item.record_id, item.rank]))
);

// 主动排序只在「标题/摘要」阶段有意义：全文/已纳入阶段后端语义不同，且全量已排序会掩盖阶段过滤。
const priorityDisabled = computed(
  () => priorityLoading.value || ["fulltext", "included"].includes(stageFilter.value)
);

/**
 * 列表展示顺序。
 *
 * 关闭排序、或后端给不出排序（标签不足/无候选/出错）时**保持原顺序**；
 * 只有 `ready` 才把有 rank 的记录按名次前置，其余记录原样追加在后面
 * （已筛记录不会因为排序被隐藏）。
 */
const displayRecords = computed(() => {
  if (!priorityEnabled.value || priority.value?.status !== "ready") {
    return records.value;
  }
  const ranked = records.value
    .filter((record) => priorityRanks.value.has(record.record_id))
    .sort(
      (left, right) =>
        (priorityRanks.value.get(left.record_id) ?? 0) -
        (priorityRanks.value.get(right.record_id) ?? 0)
    );
  const rest = records.value.filter((record) => !priorityRanks.value.has(record.record_id));
  return [...ranked, ...rest];
});

const priorityTone = computed<"success" | "warning" | "muted" | "destructive">(() => {
  if (priorityError.value) return "destructive";
  if (priority.value?.status === "insufficient_labels") return "warning";
  if (priority.value?.status === "ready") return "success";
  return "muted";
});

/** 决策应提交到的阶段：已纳入的不再可决策（模板里按钮也不渲染）。 */
function stageFor(record: ScreeningRecord): "title_abstract" | "fulltext" {
  return record.current_stage === "fulltext" ? "fulltext" : "title_abstract";
}

/**
 * 是否还能对该记录决策。
 *
 * 两种情况不能：
 * - 已纳入（`included` 是终态）；
 * - **本阶段已被我排除**（排除是终态，后端会返回 400，不如不显示按钮）。
 *   双人筛选时另一位筛选者不受影响——后端按「当前筛选者」返回结论。
 */
function canDecide(record: ScreeningRecord): boolean {
  if (record.current_stage === "included") {
    return false;
  }
  return record.current_verdict !== "exclude";
}

const standardExcludeReasons = computed<string[]>(() => [
  t("research.screening.standardExcludeReasons.0"),
  t("research.screening.standardExcludeReasons.1"),
  t("research.screening.standardExcludeReasons.2"),
  t("research.screening.standardExcludeReasons.3"),
  t("research.screening.standardExcludeReasons.4"),
]);

const excludeReasonChips = computed<string[]>(() => {
  const defaults = standardExcludeReasons.value;
  const seen = new Set<string>(defaults);
  const historyReasons: string[] = [];
  for (const rec of records.value) {
    const r = rec.current_exclusion_reason?.trim();
    if (r && !seen.has(r)) {
      seen.add(r);
      historyReasons.push(r);
      if (historyReasons.length >= 6) break;
    }
  }
  return [...defaults, ...historyReasons];
});

function applyExcludeChip(recordId: string, reason: string) {
  excludeReason.value = reason;
  if (excludeReasonErrorId.value === recordId) {
    excludeReasonErrorId.value = null;
  }
  void nextTick(() => {
    sectionRef.value
      ?.querySelector<HTMLInputElement>(`[data-test="screening-exclude-reason-${recordId}"]`)
      ?.focus({ preventScroll: true });
  });
}

function goBackToTask() {
  if (router) {
    void router.push({ name: "task-detail", params: { taskId: props.taskId } });
  } else {
    window.location.assign(`/tasks/${props.taskId}`);
  }
}

const focusedRecordId = ref<string | null>(null);

watch(displayRecords, (list) => {
  if (focusedRecordId.value && !list.some((r) => r.record_id === focusedRecordId.value)) {
    focusedRecordId.value = null;
  }
});

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

function moveFocusBy(delta: 1 | -1) {
  const list = displayRecords.value;
  if (list.length === 0) return;
  const curIdx = focusedRecordId.value
    ? list.findIndex((r) => r.record_id === focusedRecordId.value)
    : -1;
  const nextIdx =
    curIdx < 0
      ? delta > 0
        ? 0
        : list.length - 1
      : Math.max(0, Math.min(list.length - 1, curIdx + delta));
  const next = list[nextIdx];
  if (!next) return;
  focusedRecordId.value = next.record_id;
  void nextTick(() => {
    sectionRef.value
      ?.querySelector<HTMLElement>(`[data-test="screening-row-${next.record_id}"]`)
      ?.scrollIntoView?.({ block: "nearest", behavior: reducedMotion.value ? "auto" : "smooth" });
  });
}

function onScreeningKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.repeat ||
    hasActiveOverlays() ||
    isEditableEventTarget(event.target)
  ) {
    return;
  }
  const key = event.key.toLowerCase();
  if (key === "j" || event.key === "ArrowDown") {
    event.preventDefault();
    moveFocusBy(1);
    return;
  }
  if (key === "k" || event.key === "ArrowUp") {
    event.preventDefault();
    moveFocusBy(-1);
    return;
  }
  if (key === "z") {
    if (undoTarget.value && !undoing.value) {
      event.preventDefault();
      void handleUndo();
    }
    return;
  }
  const focused = focusedRecordId.value
    ? displayRecords.value.find((r) => r.record_id === focusedRecordId.value) ?? null
    : null;
  if (!focused) return;

  if (key === " " || event.code === "Space") {
    if (focused.abstract && isLongAbstract(focused.abstract)) {
      event.preventDefault();
      toggleAbstract(focused.record_id);
    }
    return;
  }
  if (!canDecide(focused)) return;

  if (key === "i") {
    event.preventDefault();
    void handleInclude(focused);
  } else if (key === "m") {
    event.preventDefault();
    handleMaybe(focused);
  } else if (key === "e") {
    event.preventDefault();
    openExclude(focused);
    void nextTick(() => {
      sectionRef.value
        ?.querySelector<HTMLInputElement>(
          `[data-test="screening-exclude-reason-${focused.record_id}"]`,
        )
        ?.focus({ preventScroll: true });
    });
  }
}

onMounted(() => {
  void refresh();
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onScreeningKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onScreeningKeydown);
  }
  ++mermaidRenderSeq;
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
  if (successTimer !== null) {
    clearTimeout(successTimer);
    successTimer = null;
  }
  undoTarget.value = null;
  if (mermaidCopyTimer !== null) {
    clearTimeout(mermaidCopyTimer);
    mermaidCopyTimer = null;
  }
});

watch(
  [() => prisma.value?.mermaid, isDark],
  async ([source, dark]) => {
    const seq = ++mermaidRenderSeq;
    const code = source?.trim() ?? "";
    if (!code) {
      mermaidSvg.value = "";
      mermaidRenderError.value = false;
      return;
    }
    try {
      const mermaid = (await loadMermaid()).default;
      if (seq !== mermaidRenderSeq) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: dark ? "dark" : "neutral",
        fontFamily: "inherit",
        htmlLabels: false,
        flowchart: { htmlLabels: false },
      });
      const { svg } = await mermaid.render(`prisma-mermaid-${Date.now()}-${seq}`, code);
      if (seq !== mermaidRenderSeq) return;
      mermaidSvg.value = DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
      });
      mermaidRenderError.value = false;
    } catch {
      if (seq !== mermaidRenderSeq) return;
      mermaidSvg.value = "";
      mermaidRenderError.value = true;
    }
  },
  { immediate: true },
);

async function copyMermaidSource() {
  const code = prisma.value?.mermaid ?? "";
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    mermaidCopied.value = true;
    if (mermaidCopyTimer !== null) {
      clearTimeout(mermaidCopyTimer);
    }
    mermaidCopyTimer = setTimeout(() => {
      mermaidCopyTimer = null;
      mermaidCopied.value = false;
    }, 1800);
    toastSuccess(t("research.screening.mermaidCopyToast"));
  } catch {
    toastError(t("research.screening.mermaidCopyFailed"));
  }
}

/**
 * 拉取主动排序结果。
 *
 * 失败不写 `error`（那是列表/决策的错误条）：排序只是锦上添花，
 * 出错时列表按原顺序照常可用，错误在排序状态提示里说明。
 */
async function loadPriority() {
  if (!priorityEnabled.value) return;
  priorityLoading.value = true;
  priorityError.value = null;
  try {
    priority.value = await getScreeningPriority(props.taskId);
    priorityStale.value = false;
  } catch (err) {
    priorityError.value = (err as Error).message || t("research.screening.priorityLoadFailed");
    priority.value = null;
  } finally {
    priorityLoading.value = false;
  }
}

async function togglePriority() {
  if (priorityDisabled.value) return;
  priorityEnabled.value = !priorityEnabled.value;
  if (!priorityEnabled.value) {
    priority.value = null;
    priorityError.value = null;
    priorityStale.value = false;
    return;
  }
  await loadPriority();
}

/**
 * 切换阶段过滤。
 *
 * 全文/已纳入阶段禁用主动排序：进入这两个阶段时**关闭**开关（而不是留着开关
 * 却悄悄不生效），避免用户以为排序还在起作用。
 */
async function handleStageChange() {
  if (priorityEnabled.value && ["fulltext", "included"].includes(stageFilter.value)) {
    priorityEnabled.value = false;
    priority.value = null;
    priorityError.value = null;
    priorityStale.value = false;
  }
  await refresh();
}

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    const [nextRecords, nextPrisma] = await Promise.all([
      listScreeningRecords(props.taskId, stageFilter.value || undefined),
      isEn.value ? getPrismaCounts(props.taskId, "en") : getPrismaCounts(props.taskId),
    ]);
    records.value = nextRecords;
    prisma.value = nextPrisma;
    if (priorityEnabled.value) {
      await loadPriority();
    }
  } catch (err) {
    error.value = (err as Error).message || t("research.screening.loadFailed");
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

async function handleInclude(record: ScreeningRecord) {
  await submitDecision(
    record,
    { stage: stageFor(record), verdict: "include" },
    t("research.screening.includeSuccess", { title: record.title }),
  );
}

function handleMaybe(record: ScreeningRecord) {
  void submitDecision(
    record,
    { stage: stageFor(record), verdict: "maybe" },
    t("research.screening.maybeSuccess", { title: record.title }),
  );
}

function openExclude(record: ScreeningRecord) {
  instantCloseExcludeId.value = null;
  excludeReasonErrorId.value = null;
  excludeFormId.value = record.record_id;
  excludeReason.value = "";
  setSuccessBanner(null);
}

function cancelExclude() {
  excludeReasonErrorId.value = null;
  excludeFormId.value = null;
  excludeReason.value = "";
}

function onExcludeInputKeydown(record: ScreeningRecord, event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    void submitExclude(record);
  } else if (event.key === "Escape") {
    event.stopPropagation();
    event.preventDefault();
    cancelExclude();
  }
}

async function submitExclude(record: ScreeningRecord) {
  // 排除必须给理由（PRISMA 2020 要求报告排除理由分类）：前端先拦，避免无意义往返
  if (!excludeReason.value.trim()) {
    error.value = t("research.screening.excludeReasonRequired");
    excludeReasonErrorId.value = record.record_id;
    await nextTick();
    const inputEl = sectionRef.value?.querySelector<HTMLElement>(
      `[data-test="screening-exclude-reason-${record.record_id}"]`,
    );
    inputEl?.scrollIntoView?.({
      block: "center",
      behavior: reducedMotion.value ? "auto" : "smooth",
    });
    inputEl?.focus?.({ preventScroll: true });
    return;
  }
  const reason = excludeReason.value.trim();
  excludeReasonErrorId.value = null;
  // 提交后同步销毁表单（守卫提交瞬间收起，不因退场延迟挂起）
  instantCloseExcludeId.value = record.record_id;
  excludeFormId.value = null;
  excludeReason.value = "";
  await submitDecision(
    record,
    {
      stage: stageFor(record),
      verdict: "exclude",
      exclusion_reason: reason,
    },
    t("research.screening.excludeSuccess", { title: record.title }),
  );
}

async function submitDecision(
  record: ScreeningRecord,
  payload: { stage: "title_abstract" | "fulltext"; verdict: "include" | "exclude" | "maybe"; exclusion_reason?: string },
  okMessage: string,
) {
  if (isRecordBusy(record.record_id)) return;
  setRecordBusy(record.record_id, true);
  error.value = null;
  setSuccessBanner(null);

  const snapshot = {
    current_stage: record.current_stage,
    current_verdict: record.current_verdict,
    current_exclusion_reason: record.current_exclusion_reason,
  };

  // B4 Pin-in-Place：原地乐观更新状态，绝不整表 refresh 造成滚动跳位
  if (payload.verdict === "include") {
    record.current_stage = record.current_stage === "title_abstract" ? "fulltext" : "included";
    record.current_verdict = "include";
    record.current_exclusion_reason = null;
  } else if (payload.verdict === "maybe") {
    record.current_verdict = "maybe";
  } else {
    record.current_stage = payload.stage;
    record.current_verdict = "exclude";
    record.current_exclusion_reason = payload.exclusion_reason ?? null;
  }

  try {
    const updated = await createDecision(record.record_id, payload);
    record.current_stage = updated.current_stage;
    // 筛选决策已有底部非阻塞 screening-success 提示条（5 秒可撤回），不再额外弹顶部 Toaster
    setSuccessBanner(
      okMessage,
      { recordId: record.record_id, title: record.title, snapshot },
      5000,
    );
    if (priorityEnabled.value && priority.value?.status === "ready") {
      priorityStale.value = true;
    }
    try {
      const nextPrisma = isEn.value
        ? await getPrismaCounts(props.taskId, "en")
        : await getPrismaCounts(props.taskId);
      prisma.value = nextPrisma;
    } catch {
      // PRISMA 计数静默刷新失败不回滚已落库决策
    }
  } catch (err) {
    record.current_stage = snapshot.current_stage;
    record.current_verdict = snapshot.current_verdict;
    record.current_exclusion_reason = snapshot.current_exclusion_reason;
    triggerRollbackFlash(record.record_id);
    const msg = (err as Error).message || t("research.screening.decisionFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    setRecordBusy(record.record_id, false);
  }
}

async function handleUndo() {
  const target = undoTarget.value;
  if (!target || undoing.value) return;
  if (successTimer !== null) {
    clearTimeout(successTimer);
    successTimer = null;
  }
  undoing.value = true;
  setRecordBusy(target.recordId, true);
  error.value = null;

  const localRecord = records.value.find((item) => item.record_id === target.recordId);
  const beforeUndo = localRecord
    ? {
        current_stage: localRecord.current_stage,
        current_verdict: localRecord.current_verdict,
        current_exclusion_reason: localRecord.current_exclusion_reason,
      }
    : null;

  // 0ms 原地乐观还原该条记录，在筛选态下避免整表 refresh 引起滚动跳位
  if (localRecord) {
    localRecord.current_stage = target.snapshot.current_stage;
    localRecord.current_verdict = target.snapshot.current_verdict;
    localRecord.current_exclusion_reason = target.snapshot.current_exclusion_reason;
  }

  try {
    const restored = await undoLatestDecision(target.recordId);
    if (localRecord) {
      localRecord.current_stage = restored.current_stage;
      localRecord.current_verdict = restored.current_verdict;
      localRecord.current_exclusion_reason = restored.current_exclusion_reason;
    }
    if (!localRecord) {
      await refresh();
    } else {
      try {
        const nextPrisma = isEn.value
          ? await getPrismaCounts(props.taskId, "en")
          : await getPrismaCounts(props.taskId);
        prisma.value = nextPrisma;
      } catch {
        // 计数刷新失败不回滚已成功的后端撤回
      }
      if (priorityEnabled.value && priority.value?.status === "ready") {
        priorityStale.value = true;
      }
    }
    setSuccessBanner(t("research.screening.undoSuccess", { title: target.title }), null, 3000);
  } catch (err) {
    if (localRecord && beforeUndo) {
      localRecord.current_stage = beforeUndo.current_stage;
      localRecord.current_verdict = beforeUndo.current_verdict;
      localRecord.current_exclusion_reason = beforeUndo.current_exclusion_reason;
      triggerRollbackFlash(target.recordId);
    }
    undoTarget.value = null;
    setSuccessBanner(null);
    const msg = (err as Error).message || t("research.screening.undoFailed");
    await refresh();
    error.value = msg;
    toastError(msg);
  } finally {
    undoing.value = false;
    setRecordBusy(target.recordId, false);
  }
}
</script>

<template>
  <section ref="sectionRef">
    <PageHeader :eyebrow="t('research.screening.eyebrow')" :title="t('research.screening.pageTitle')" :description="hint">
      <Button
        variant="ghost"
        size="sm"
        type="button"
        data-test="screening-back-task"
        @click="goBackToTask"
      >
        <ArrowLeft :size="14" aria-hidden="true" />
        <span>{{ t("research.screening.backToTaskDetail") }}</span>
      </Button>
    </PageHeader>

    <ErrorBanner :message="error" testid="screening-error" @dismiss="error = null" />

    <!-- 严禁 Teleport：保留在组件树内，脱离垂直文档流实现零 CLS 且避开右上角 Toaster 与右下角悬浮球 -->
    <div
      v-if="success"
      data-test="screening-success"
      role="status"
      aria-live="polite"
      class="pointer-events-auto fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] left-4 right-20 z-30 flex items-center gap-2 rounded-lg border border-success/40 bg-card px-3 py-2 text-xs font-medium text-foreground shadow-raised sm:left-auto sm:right-20 sm:max-w-md"
    >
      <Check :size="14" class="shrink-0 text-success" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate tabular-nums">{{ success }}</span>
      <Button
        v-if="undoTarget"
        variant="outline"
        size="sm"
        type="button"
        class="h-6 shrink-0 px-2 text-xs"
        data-test="screening-undo"
        :disabled="undoing"
        @click="handleUndo"
      >
        {{ undoing ? t("research.screening.undoing") : t("research.screening.undo") }}
      </Button>
    </div>

    <!-- 筛选工具栏：阶段过滤 + 智能排序同一行紧凑收纳 -->
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
      <div class="flex flex-wrap items-center gap-2">
        <Label class="sr-only" for="screening-stage-filter">{{ t("research.screening.stageFilterLabel") }}</Label>
        <Select
          id="screening-stage-filter"
          v-model="stageFilter"
          :options="stageFilterOptions"
          test-id="screening-stage-filter"
          :aria-label="t('research.screening.stageFilterLabel')"
          size="sm"
          class="min-w-[118px]"
          @change="handleStageChange()"
        />

        <Button
          variant="outline"
          size="sm"
          type="button"
          data-test="screening-priority-toggle"
          :aria-pressed="priorityEnabled"
          :disabled="priorityDisabled"
          @click="togglePriority"
        >
          <Sparkles :size="13" aria-hidden="true" />
          {{ priorityEnabled ? t("research.screening.priorityOn") : t("research.screening.priorityOff") }}
        </Button>

        <Button
          v-if="includedCount > 0"
          size="sm"
          type="button"
          class="tabular-nums"
          data-test="screening-create-extraction"
          :disabled="loadingIncluded"
          @click="openExtractionFromIncluded"
        >
          <Table2 :size="13" aria-hidden="true" />
          {{
            loadingIncluded
              ? t("research.screening.loadingIncluded")
              : t("research.screening.createExtractionWithCount", { count: includedCount })
          }}
        </Button>
      </div>
      <div class="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>{{ t("research.screening.priorityHint") }}</span>
        <span
          data-test="screening-shortcut-hint"
          class="hidden rounded border border-border bg-background/70 px-2 py-0.5 font-mono text-[11px] sm:inline-block"
          :title="t('research.screening.shortcutHintTitle')"
        >
          J/K · I/M/E · Space · Z
        </span>
      </div>
    </div>

    <Alert
      v-if="priorityEnabled"
      :variant="priorityTone"
      class="mb-3"
      data-test="screening-priority-status"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span v-if="priorityLoading">{{ t("research.screening.priorityLoading") }}</span>
        <span v-else-if="priorityError">{{ priorityError }}</span>
        <span v-else-if="priority">{{ priority.message }}</span>
        <Button
          v-if="priorityStale"
          size="sm"
          variant="outline"
          type="button"
          data-test="screening-priority-reorder"
          :disabled="priorityLoading"
          @click="loadPriority"
        >
          {{ t("research.screening.priorityReorder") }}
        </Button>
      </div>
    </Alert>

    <div class="grid gap-5" :class="prisma && (hasPrismaData || prisma.mermaid) ? 'xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start' : ''">
      <!-- 左侧：候选筛选队列（首屏焦点） -->
      <div class="min-w-0">
        <div v-if="showSkeleton && !records.length" class="space-y-2" data-test="screening-skeleton">
          <div
            v-for="i in 3"
            :key="i"
            class="h-40 rounded-lg border border-border bg-card p-3.5"
          >
            <div class="h-4 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div class="mt-2 h-3 w-1/3 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
            <div class="mt-3 h-12 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
          </div>
        </div>

        <EmptyState
          v-else-if="loaded && !loading && !records.length"
          testid="screening-empty"
          :title="stageFilter ? t('research.screening.emptyTitle') : t('research.screening.emptyNoRecordsTitle')"
          :description="
            stageFilter
              ? t('research.screening.emptyStageDesc')
              : t('research.screening.emptyNoRecordsDesc')
          "
        >
          <Button
            v-if="stageFilter"
            type="button"
            variant="outline"
            size="sm"
            data-test="screening-reset-stage"
            @click="stageFilter = ''; void handleStageChange()"
          >
            {{ t("research.screening.viewAllStages") }}
          </Button>
        </EmptyState>

        <ul v-else-if="records.length" class="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          <li
            v-for="record in displayRecords"
            :key="record.record_id"
            :data-focused="focusedRecordId === record.record_id ? 'true' : undefined"
            :class="[
              'border-l-2 px-3.5 py-3 transition-colors duration-150 [contain:layout_style]',
              rollbackFlashId === record.record_id
                ? 'border-l-destructive bg-destructive/5 ring-1 ring-inset ring-destructive/60'
                : focusedRecordId === record.record_id
                  ? 'border-l-primary bg-primary/5 ring-1 ring-inset ring-primary/30'
                  : 'border-l-transparent hover:bg-muted/25',
            ]"
            :data-test="`screening-row-${record.record_id}`"
            @click="focusedRecordId = record.record_id"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-sm font-medium text-foreground">{{ cleanAbstractLatex(record.title) }}</span>
                  <Badge :variant="STAGE_TONE[record.current_stage] ?? 'muted'">
                    {{ stageLabels[record.current_stage] ?? record.current_stage }}
                  </Badge>
                  <Badge
                    v-if="priorityRanks.get(record.record_id)"
                    variant="success"
                    :data-test="`screening-priority-rank-${record.record_id}`"
                  >
                    {{ t("research.screening.priorityRankBadge", { rank: priorityRanks.get(record.record_id) ?? "" }) }}
                  </Badge>
                  <Badge
                    v-if="record.current_verdict === 'exclude'"
                    variant="destructive"
                    :data-test="`screening-excluded-badge-${record.record_id}`"
                  >
                    {{
                      record.current_exclusion_reason
                        ? t("research.screening.excludedBadgeWithReason", { reason: record.current_exclusion_reason })
                        : t("research.screening.excludedBadge")
                    }}
                  </Badge>
                  <Badge
                    v-else-if="record.current_verdict === 'maybe'"
                    variant="warning"
                    :data-test="`screening-maybe-badge-${record.record_id}`"
                  >
                    {{ t("research.screening.maybeBadge") }}
                  </Badge>
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{{ record.authors.join(isEn ? "; " : "；") || t("research.screening.noAuthors") }}</span>
                  <code class="rounded bg-muted px-1 py-0.5 text-[11px]">
                    {{ record.source_id.includes(":") ? record.source_id : `${record.source}:${record.source_id}` }}
                  </code>
                  <code v-if="record.doi" class="rounded bg-muted px-1 py-0.5 text-[11px]">
                    doi:{{ record.doi }}
                  </code>
                </div>
              </div>

              <div
                v-if="canDecide(record)"
                class="flex shrink-0 flex-wrap items-center gap-1.5"
              >
                <Button
                  size="sm"
                  :data-test="`screening-include-${record.record_id}`"
                  type="button"
                  :disabled="isRecordBusy(record.record_id)"
                  @click="handleInclude(record)"
                >
                  <Check :size="14" aria-hidden="true" />
                  <span>{{ t("research.screening.include") }}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  :data-test="`screening-maybe-${record.record_id}`"
                  type="button"
                  :disabled="isRecordBusy(record.record_id)"
                  @click="handleMaybe(record)"
                >
                  <MinusCircle :size="14" aria-hidden="true" />
                  <span>{{ t("research.screening.maybe") }}</span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  :data-test="`screening-exclude-${record.record_id}`"
                  type="button"
                  :disabled="isRecordBusy(record.record_id)"
                  @click="openExclude(record)"
                >
                  <CircleX :size="14" aria-hidden="true" />
                  <span>{{ t("research.screening.exclude") }}</span>
                </Button>
              </div>
            </div>

            <div v-if="record.abstract" class="mt-2">
              <p
                data-test="screening-abstract"
                :class="[
                  'text-xs leading-relaxed text-muted-foreground',
                  isAbstractExpanded(record.record_id) ? '' : 'line-clamp-3',
                ]"
              >
                {{ cleanAbstractLatex(record.abstract) }}
              </p>
              <button
                v-if="isLongAbstract(record.abstract)"
                type="button"
                :data-test="`screening-abstract-toggle-${record.record_id}`"
                :aria-expanded="isAbstractExpanded(record.record_id)"
                class="mt-1 text-[11px] font-medium text-primary underline underline-offset-2 hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="toggleAbstract(record.record_id)"
              >
                {{ isAbstractExpanded(record.record_id) ? t("research.screening.collapseAbstract") : t("research.screening.expandAbstract") }}
              </button>
            </div>

            <AnimatedCollapse
              v-if="instantCloseExcludeId !== record.record_id"
              :open="excludeFormId === record.record_id"
            >
              <div
                class="mt-2.5 flex flex-wrap items-end gap-2 rounded-md border border-border bg-muted/40 p-2.5"
                :data-test="`screening-exclude-form-${record.record_id}`"
              >
                <div class="grid min-w-56 flex-1 gap-1.5">
                  <Label :for="`screening-exclude-reason-${record.record_id}`" class="text-xs">{{ t("research.screening.excludeReasonLabel") }}</Label>
                  <Input
                    :id="`screening-exclude-reason-${record.record_id}`"
                    v-model="excludeReason"
                    :data-test="`screening-exclude-reason-${record.record_id}`"
                    :aria-invalid="excludeReasonErrorId === record.record_id ? 'true' : undefined"
                    type="text"
                    :placeholder="t('research.screening.excludeReasonPlaceholder')"
                    @input="excludeReasonErrorId === record.record_id && (excludeReasonErrorId = null)"
                    @keydown="onExcludeInputKeydown(record, $event)"
                  />
                  <div
                    class="flex flex-wrap items-center gap-1.5 pt-0.5"
                    data-test="screening-exclude-chips"
                  >
                    <button
                      v-for="chip in excludeReasonChips"
                      :key="chip"
                      type="button"
                      data-test="screening-reason-chip"
                      class="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      :class="excludeReason === chip ? 'border-primary bg-primary/10 text-primary' : ''"
                      @click="applyExcludeChip(record.record_id, chip)"
                    >
                      {{ chip }}
                    </button>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  :data-test="`screening-exclude-cancel-${record.record_id}`"
                  type="button"
                  @click="cancelExclude"
                >
                  {{ t("common.actions.cancel") }}
                </Button>
                <Button
                  size="sm"
                  :data-test="`screening-exclude-submit-${record.record_id}`"
                  type="button"
                  @click="submitExclude(record)"
                >
                  {{ t("research.screening.confirmExclude") }}
                </Button>
              </div>
            </AnimatedCollapse>
          </li>
        </ul>
      </div>

      <!-- 右侧：PRISMA 漏斗与 Mermaid 流程图 -->
      <aside v-if="prisma && (hasPrismaData || prisma.mermaid)" class="space-y-4">
        <FunnelChart
          v-if="hasPrismaData"
          data-test="screening-prisma"
          :stages="funnelStages"
          :title="t('research.screening.funnelTitle')"
          :unit="t('research.screening.funnelUnit')"
          :period-label="t('research.screening.funnelPeriod', { count: prisma.identified_total })"
        />

        <p
          v-if="prisma?.corpus_locked"
          class="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          data-test="screening-corpus-locked-note"
        >
          {{ t("research.screening.corpusLockedNote", { count: prisma.corpus_locked_total ?? 0 }) }}
        </p>

        <div v-if="prisma.mermaid" class="rounded-lg border border-border bg-card p-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <h2 class="text-xs font-semibold tracking-tight text-foreground">{{ t("research.screening.mermaidTitle") }}</h2>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              class="h-7 px-2 text-xs"
              data-test="screening-mermaid-copy"
              @click="copyMermaidSource"
            >
              <AnimatePresence mode="wait" :initial="false">
                <Motion
                  :key="mermaidCopied ? 'copied' : 'copy'"
                  as="span"
                  class="inline-flex items-center gap-1"
                  :initial="{ opacity: 0, scale: reducedMotion ? 1 : 0.85 }"
                  :animate="{ opacity: 1, scale: 1 }"
                  :exit="{ opacity: 0, scale: reducedMotion ? 1 : 0.85 }"
                  :transition="TRANSITION_MICRO"
                >
                  <Check v-if="mermaidCopied" :size="12" class="text-success" aria-hidden="true" />
                  <Copy v-else :size="12" aria-hidden="true" />
                  <span>{{ mermaidCopied ? t("research.screening.mermaidCopied") : t("research.screening.mermaidCopySource") }}</span>
                </Motion>
              </AnimatePresence>
            </Button>
          </div>

          <div
            v-if="mermaidSvg"
            class="mb-2.5 overflow-x-auto rounded-md border border-border bg-background p-2 [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full"
            data-test="screening-mermaid-diagram"
            v-html="mermaidSvg"
          />
          <p v-else-if="mermaidRenderError" class="mb-2 text-[11px] text-muted-foreground">
            {{ t("research.screening.mermaidRenderError") }}
          </p>

          <details
            :open="!mermaidSvg"
            data-test="screening-mermaid-details"
            class="space-y-1"
          >
            <summary class="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground select-none hover:text-foreground">
              <Code2 :size="12" aria-hidden="true" />
              <span>{{ mermaidSvg ? t("research.screening.mermaidViewSource") : t("research.screening.mermaidSourceTitle") }}</span>
            </summary>
            <pre
              class="max-h-48 overflow-auto rounded-md bg-muted/50 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground"
              data-test="screening-mermaid"
              >{{ prisma.mermaid }}</pre
            >
          </details>
        </div>
      </aside>
    </div>

    <CreateExtractionDialog
      :open="extractionDialogOpen"
      :sources="extractionSources"
      :task-id="props.taskId"
      :default-title="t('research.screening.defaultExtractionTitle', { count: extractionSources.length })"
      @close="extractionDialogOpen = false"
      @created="handleExtractionCreated"
    />
  </section>
</template>
