<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { routerKey } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Check,
  CircleX,
  Code2,
  Copy,
  Filter,
  MinusCircle,
  Sparkles,
  Table2,
} from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import CreateExtractionDialog, {
  type ExtractionCandidateSource,
} from "@/components/extractions/CreateExtractionDialog.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
 * 界面 5-3：PRISMA 2020 文献初筛工作台（Glisse v2.2 空间双岛构图）。
 *
 * 1440×900 首屏锁定顶部指挥横岛 + 左右等高独立滚动双岛（无嵌套 backdrop-filter），
 * 完整保留 Pin-in-Place 乐观更新、5s 撤回、键盘流（J/K/I/M/E/Space/Z）与 Mermaid 渲染契约。
 */
const props = defineProps<{ taskId: string }>();
const router = inject(routerKey, null);
const reducedMotion = useReducedMotion();
const { isDark } = useTheme();
const prismaArrowGradId = `${useId()}-prisma-funnel-arrow`;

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

const pendingQueueCount = computed(
  () =>
    records.value.filter(
      (item) => item.current_stage !== "included" && item.current_verdict !== "exclude",
    ).length,
);

const STAGE_TABS = computed(() => {
  const counts = prisma.value;
  return [
    {
      value: "",
      label: "全部阶段",
      count: counts?.records_screened ?? (records.value.length || null),
    },
    {
      value: "title_abstract",
      label: "标题与摘要",
      count: counts?.title_abstract.screened ?? null,
    },
    {
      value: "fulltext",
      label: "全文评估",
      count: counts?.fulltext.assessed ?? null,
    },
    {
      value: "included",
      label: "已纳入",
      count: includedCount.value > 0 ? includedCount.value : (counts?.included ?? null),
    },
  ];
});

async function openExtractionFromIncluded() {
  if (includedCount.value <= 0 || loadingIncluded.value) return;
  error.value = null;
  loadingIncluded.value = true;
  try {
    const includedList =
      stageFilter.value === "included"
        ? records.value.filter((item) => item.current_stage === "included")
        : await listScreeningRecords(props.taskId, "included");
    if (!includedList.length) {
      error.value = "当前任务暂无已纳入（included）文献，无法生成抽取表";
      return;
    }
    extractionSources.value = includedList.map((item) => ({
      source_type: "screening_record",
      source_id: item.record_id,
      title: item.title,
    }));
    extractionDialogOpen.value = true;
  } catch (err) {
    error.value = (err as Error).message || "加载已纳入文献失败";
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

interface FunnelStepItem {
  id: string;
  label: string;
  value: number;
  lossLabel: string | null;
  isFinal: boolean;
}

const funnelSteps = computed<FunnelStepItem[]>(() => {
  const counts = prisma.value;
  if (!counts) return [];
  const dedupedRemoved = Math.max(0, counts.duplicates_removed ?? counts.identified_total - counts.records_screened);
  return [
    {
      id: "identified",
      label: "1. 多库检索识别",
      value: counts.identified_total,
      lossLabel: dedupedRemoved > 0 ? `去重 −${dedupedRemoved}` : null,
      isFinal: false,
    },
    {
      id: "screened",
      label: "2. 去重后初筛",
      value: counts.records_screened,
      lossLabel:
        counts.title_abstract.excluded > 0 ? `初筛排除 −${counts.title_abstract.excluded}` : null,
      isFinal: false,
    },
    {
      id: "fulltext",
      label: "3. 全文资格评估",
      value: counts.fulltext.assessed || counts.title_abstract.screened,
      lossLabel: counts.fulltext.excluded > 0 ? `全文排除 −${counts.fulltext.excluded}` : null,
      isFinal: false,
    },
    {
      id: "included",
      label: "4. 最终纳入综述",
      value: counts.included,
      lossLabel: null,
      isFinal: true,
    },
  ];
});

const overallRate = computed(() => {
  const counts = prisma.value;
  if (!counts || counts.identified_total <= 0) return "0.0";
  return ((counts.included / counts.identified_total) * 100).toFixed(1);
});

const EXCLUSION_BAR_TONES = [
  "bg-sky-500/80 dark:bg-sky-400/80",
  "bg-amber-500/80 dark:bg-amber-400/80",
  "bg-violet-500/80 dark:bg-violet-400/80",
  "bg-slate-400/80 dark:bg-slate-500/80",
] as const;

const exclusionReasonRows = computed(() => {
  const raw = prisma.value?.exclusion_reasons ?? {};
  const entries = Object.entries(raw)
    .filter(([, count]) => typeof count === "number" && count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);
  const total = entries.reduce((sum, [, c]) => sum + c, 0);
  if (total <= 0) return [];
  return entries.map(([reason, count], idx) => ({
    reason,
    count,
    percent: Math.round((count / total) * 100),
    barClass: EXCLUSION_BAR_TONES[idx % EXCLUSION_BAR_TONES.length],
  }));
});

// 主动排序（默认关闭）：关闭时零额外请求
const priorityEnabled = ref(false);
const priority = ref<ScreeningPriority | null>(null);
const priorityLoading = ref(false);
const priorityError = ref<string | null>(null);

const STAGE_LABELS: Record<string, string> = {
  title_abstract: "标题/摘要",
  fulltext: "全文",
  included: "已纳入",
};

const STAGE_PILL_CLASSES: Record<string, string> = {
  title_abstract:
    "border-slate-200/80 bg-slate-900/[0.045] text-slate-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300",
  fulltext:
    "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/15 dark:text-sky-300",
  included:
    "border-emerald-500/35 bg-emerald-500/14 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-300",
};

/** 推荐名次表：record_id → rank。只用于展示「推荐优先 #n」，不参与纳入/排除。 */
const priorityRanks = computed(
  () => new Map((priority.value?.items ?? []).map((item) => [item.record_id, item.rank])),
);

// 主动排序只在「标题/摘要」阶段有意义
const priorityDisabled = computed(
  () => priorityLoading.value || ["fulltext", "included"].includes(stageFilter.value),
);

const displayRecords = computed(() => {
  if (!priorityEnabled.value || priority.value?.status !== "ready") {
    return records.value;
  }
  const ranked = records.value
    .filter((record) => priorityRanks.value.has(record.record_id))
    .sort(
      (left, right) =>
        (priorityRanks.value.get(left.record_id) ?? 0) -
        (priorityRanks.value.get(right.record_id) ?? 0),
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

function stageFor(record: ScreeningRecord): "title_abstract" | "fulltext" {
  return record.current_stage === "fulltext" ? "fulltext" : "title_abstract";
}

function canDecide(record: ScreeningRecord): boolean {
  if (record.current_stage === "included") {
    return false;
  }
  return record.current_verdict !== "exclude";
}

const STANDARD_EXCLUDE_REASONS = [
  "主题不相关",
  "研究设计不符",
  "人群/对象不符",
  "无全文可用",
  "重复文献",
] as const;

const excludeReasonChips = computed<string[]>(() => {
  const seen = new Set<string>(STANDARD_EXCLUDE_REASONS);
  const historyReasons: string[] = [];
  for (const rec of records.value) {
    const r = rec.current_exclusion_reason?.trim();
    if (r && !seen.has(r)) {
      seen.add(r);
      historyReasons.push(r);
      if (historyReasons.length >= 6) break;
    }
  }
  return [...STANDARD_EXCLUDE_REASONS, ...historyReasons];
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
    toastSuccess("已复制 Mermaid 源码");
  } catch {
    toastError("复制失败，请手动选中源码复制");
  }
}

async function loadPriority() {
  if (!priorityEnabled.value) return;
  priorityLoading.value = true;
  priorityError.value = null;
  try {
    priority.value = await getScreeningPriority(props.taskId);
    priorityStale.value = false;
  } catch (err) {
    priorityError.value = (err as Error).message || "主动排序加载失败";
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

async function handleStageChange() {
  if (priorityEnabled.value && ["fulltext", "included"].includes(stageFilter.value)) {
    priorityEnabled.value = false;
    priority.value = null;
    priorityError.value = null;
    priorityStale.value = false;
  }
  await refresh();
}

function selectStageTab(val: string) {
  if (stageFilter.value === val) return;
  stageFilter.value = val;
  void handleStageChange();
}

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    const [nextRecords, nextPrisma] = await Promise.all([
      listScreeningRecords(props.taskId, stageFilter.value || undefined),
      getPrismaCounts(props.taskId),
    ]);
    records.value = nextRecords;
    prisma.value = nextPrisma;
    if (priorityEnabled.value) {
      await loadPriority();
    }
  } catch (err) {
    error.value = (err as Error).message || "筛选数据加载失败";
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

async function handleInclude(record: ScreeningRecord) {
  await submitDecision(
    record,
    { stage: stageFor(record), verdict: "include" },
    `已纳入「${record.title}」`,
  );
}

function handleMaybe(record: ScreeningRecord) {
  void submitDecision(
    record,
    { stage: stageFor(record), verdict: "maybe" },
    `待定「${record.title}」`,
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
  if (!excludeReason.value.trim()) {
    error.value = "排除必须填写理由";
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
    `已排除「${record.title}」`,
  );
}

async function submitDecision(
  record: ScreeningRecord,
  payload: {
    stage: "title_abstract" | "fulltext";
    verdict: "include" | "exclude" | "maybe";
    exclusion_reason?: string;
  },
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
    setSuccessBanner(
      okMessage,
      { recordId: record.record_id, title: record.title, snapshot },
      5000,
    );
    if (priorityEnabled.value && priority.value?.status === "ready") {
      priorityStale.value = true;
    }
    try {
      const nextPrisma = await getPrismaCounts(props.taskId);
      prisma.value = nextPrisma;
    } catch {
      // PRISMA 计数静默刷新失败不回滚已落库决策
    }
  } catch (err) {
    record.current_stage = snapshot.current_stage;
    record.current_verdict = snapshot.current_verdict;
    record.current_exclusion_reason = snapshot.current_exclusion_reason;
    triggerRollbackFlash(record.record_id);
    const msg = (err as Error).message || "操作失败";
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
        const nextPrisma = await getPrismaCounts(props.taskId);
        prisma.value = nextPrisma;
      } catch {
        // 计数刷新失败不回滚已成功的后端撤回
      }
      if (priorityEnabled.value && priority.value?.status === "ready") {
        priorityStale.value = true;
      }
    }
    setSuccessBanner(`已撤回「${target.title}」的筛选`, null, 3000);
  } catch (err) {
    if (localRecord && beforeUndo) {
      localRecord.current_stage = beforeUndo.current_stage;
      localRecord.current_verdict = beforeUndo.current_verdict;
      localRecord.current_exclusion_reason = beforeUndo.current_exclusion_reason;
      triggerRollbackFlash(target.recordId);
    }
    undoTarget.value = null;
    setSuccessBanner(null);
    const msg = (err as Error).message || "撤回筛选失败";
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
  <section
    ref="sectionRef"
    class="flex flex-col gap-3 xl:h-[calc(100vh-164px)] xl:min-h-[640px] xl:max-h-[736px]"
  >
    <!-- 舱体 1：顶部通栏初筛指挥横岛（单层毛玻璃） -->
    <header
      data-test="screening-command-bar"
      class="vp-glass-tray vp-command-hub-surface shrink-0 rounded-[20px] px-4 py-2.5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-test="screening-back-task"
            class="inline-flex h-8 items-center gap-1.5 rounded-full border border-slate-200/85 bg-white/85 px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.11]"
            @click="goBackToTask"
          >
            <ArrowLeft :size="13.5" aria-hidden="true" />
            <span>返回任务详情</span>
          </button>

          <h1 class="text-[16px] font-bold tracking-tight text-foreground">
            PRISMA 2020 文献初筛工作台
          </h1>

          <span
            class="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/28 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 tabular-nums dark:border-emerald-400/30 dark:text-emerald-300"
          >
            <span class="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
            <span>待筛 {{ pendingQueueCount }} 篇 · 已纳入 {{ includedCount }} 篇</span>
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <!-- 四段式阶段胶囊切换槽 + sr-only select 兼容 -->
          <div
            class="inline-flex items-center gap-0.5 rounded-full border border-slate-200/75 bg-slate-900/[0.045] p-0.5 dark:border-white/[0.08] dark:bg-white/[0.055]"
            role="group"
            aria-label="筛选阶段切换"
          >
            <button
              v-for="tab in STAGE_TABS"
              :key="tab.value || 'all'"
              type="button"
              :data-test="`screening-stage-tab-${tab.value || 'all'}`"
              :aria-pressed="stageFilter === tab.value"
              class="rounded-full px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors tabular-nums"
              :class="
                stageFilter === tab.value
                  ? 'bg-white font-semibold text-slate-900 shadow-xs dark:bg-[#1E2E47] dark:text-white'
                  : 'font-medium text-slate-600 hover:text-foreground dark:text-slate-300'
              "
              @click="selectStageTab(tab.value)"
            >
              <span>{{ tab.label }}</span>
              <span v-if="tab.count !== null" class="ml-1 opacity-75">{{ tab.count }}</span>
            </button>
          </div>

          <Label class="sr-only" for="screening-stage-filter">按阶段过滤</Label>
          <select
            id="screening-stage-filter"
            v-model="stageFilter"
            data-test="screening-stage-filter"
            class="sr-only"
            @change="handleStageChange()"
          >
            <option value="">全部阶段</option>
            <option value="title_abstract">标题/摘要</option>
            <option value="fulltext">全文</option>
            <option value="included">已纳入</option>
          </select>

          <button
            type="button"
            data-test="screening-priority-toggle"
            :aria-pressed="priorityEnabled"
            :disabled="priorityDisabled"
            class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45"
            :class="
              priorityEnabled
                ? 'border-sky-400/55 bg-sky-500/14 text-sky-700 shadow-[0_0_12px_-3px_rgba(14,165,233,0.35)] dark:border-sky-400/45 dark:bg-sky-400/15 dark:text-sky-200'
                : 'border-slate-200/85 bg-white/85 text-slate-700 hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.11]'
            "
            @click="togglePriority"
          >
            <Sparkles :size="13" aria-hidden="true" />
            <span>智能排序：{{ priorityEnabled ? "开" : "关" }}</span>
          </button>

          <button
            type="button"
            data-test="screening-create-extraction"
            :disabled="includedCount === 0 || loadingIncluded"
            class="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[11.5px] font-semibold transition-all tabular-nums disabled:cursor-not-allowed disabled:opacity-50"
            :class="
              includedCount > 0
                ? 'vp-studio-cta-btn !rounded-full'
                : 'border border-slate-200/85 bg-white/75 text-slate-500 dark:border-white/[0.12] dark:bg-white/[0.05] dark:text-slate-400'
            "
            @click="openExtractionFromIncluded"
          >
            <Table2 :size="13" aria-hidden="true" />
            <span>
              {{ loadingIncluded ? "加载中…" : `生成数据抽取表（已纳入 ${includedCount} 篇） →` }}
            </span>
          </button>

          <span
            data-test="screening-shortcut-hint"
            class="hidden rounded-full border border-slate-200/80 bg-white/70 px-2.5 py-1 font-mono text-[10.5px] text-slate-500 2xl:inline-flex dark:border-white/[0.10] dark:bg-white/[0.05] dark:text-slate-400"
            title="快捷键：J/K 切换 · I 纳入 · M 待定 · E 排除 · Space 摘要 · Z 撤回"
          >
            J/K · I/M/E · Space · Z
          </span>
        </div>
      </div>
    </header>

    <ErrorBanner
      v-if="error"
      :message="error"
      testid="screening-error"
      class="shrink-0"
      @dismiss="error = null"
    />

    <Alert
      v-if="priorityEnabled"
      :variant="priorityTone"
      class="shrink-0 py-2"
      data-test="screening-priority-status"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span v-if="priorityLoading">正在计算优先级…</span>
        <span v-else-if="priorityError">{{ priorityError }}</span>
        <span v-else-if="priority">{{ priority.message }}</span>
        <Button
          v-if="priorityStale"
          size="sm"
          variant="outline"
          type="button"
          class="h-7 text-xs"
          data-test="screening-priority-reorder"
          :disabled="priorityLoading"
          @click="loadPriority"
        >
          推荐顺序已更新，点击重排
        </Button>
      </div>
    </Alert>

    <!-- 严禁 Teleport：保留在组件树内，避开右上 Toaster 与右下胶囊 -->
    <div
      v-if="success"
      data-test="screening-success"
      role="status"
      aria-live="polite"
      class="pointer-events-auto fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] left-4 right-20 z-30 flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-white/95 px-3.5 py-2 text-xs font-medium text-slate-900 shadow-lg sm:left-auto sm:right-20 sm:max-w-md dark:border-emerald-400/35 dark:bg-[#152238] dark:text-slate-100"
    >
      <Check :size="14" class="shrink-0 text-emerald-500" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate tabular-nums">{{ success }}</span>
      <Button
        v-if="undoTarget"
        variant="outline"
        size="sm"
        type="button"
        class="h-6 shrink-0 rounded-full px-2.5 text-xs"
        data-test="screening-undo"
        :disabled="undoing"
        @click="handleUndo"
      >
        {{ undoing ? "撤回中…" : "撤回" }}
      </Button>
    </div>

    <!-- 下方左右等高独立滚动双岛 -->
    <div class="grid min-h-0 flex-1 gap-3.5 xl:grid-cols-[minmax(0,1fr)_23.5rem] xl:items-stretch">
      <!-- 舱体 2（左大岛）：候选文献流式筛选队列 -->
      <div
        data-test="screening-queue-island"
        class="vp-glass-tray vp-command-hub-surface flex min-h-0 flex-col rounded-[22px] p-3.5"
      >
        <div class="flex shrink-0 items-center justify-between gap-2 pb-2.5">
          <div class="flex items-center gap-2">
            <h2 class="text-[13.5px] font-semibold tracking-tight text-foreground">
              候选文献队列
            </h2>
            <span
              class="rounded-full bg-slate-900/[0.06] px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums dark:bg-white/[0.08] dark:text-slate-300"
            >
              {{ displayRecords.length }} 篇
            </span>
          </div>
          <span class="hidden text-[11px] text-muted-foreground sm:inline">
            按标题与摘要辅助排序 · 决策不自动覆盖人工结论
          </span>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
          <div v-if="showSkeleton && !records.length" class="space-y-2.5" data-test="screening-skeleton">
            <div
              v-for="i in 3"
              :key="i"
              class="h-36 rounded-2xl border border-slate-200/75 bg-white/80 p-4 dark:border-white/[0.07] dark:bg-[#142033]/85"
            >
              <div class="h-4 w-2/3 animate-pulse rounded bg-slate-200/80 motion-reduce:animate-none dark:bg-white/[0.08]" />
              <div class="mt-2 h-3 w-1/3 animate-pulse rounded bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.06]" />
              <div class="mt-3 h-12 w-full animate-pulse rounded bg-slate-200/50 motion-reduce:animate-none dark:bg-white/[0.05]" />
            </div>
          </div>

          <EmptyState
            v-else-if="loaded && !loading && !records.length"
            testid="screening-empty"
            :title="stageFilter ? '当前阶段暂无候选记录' : '还没有候选记录'"
            :description="
              stageFilter
                ? '切换阶段筛选条件即可查看其他候选文献。'
                : '先在任务里执行检索，检索结果会作为快照进入筛选队列；跨源重复已在落库时去除。'
            "
          >
            <Button
              v-if="stageFilter"
              type="button"
              variant="outline"
              size="sm"
              data-test="screening-reset-stage"
              @click="selectStageTab('')"
            >
              查看全部阶段
            </Button>
          </EmptyState>

          <ul v-else-if="records.length" class="space-y-2.5">
            <li
              v-for="record in displayRecords"
              :key="record.record_id"
              :data-focused="focusedRecordId === record.record_id ? 'true' : undefined"
              :class="[
                'rounded-2xl border px-4 py-3 transition-all duration-150 [contain:layout_style]',
                rollbackFlashId === record.record_id
                  ? 'border-destructive/60 bg-rose-50/90 ring-1 ring-inset ring-destructive/60 dark:bg-rose-950/35'
                  : focusedRecordId === record.record_id
                    ? 'border-sky-400/65 bg-white/95 ring-2 ring-sky-400/25 shadow-[0_6px_20px_-6px_rgba(14,165,233,0.22)] dark:border-sky-400/50 dark:bg-[#192840]/95'
                    : 'border-slate-200/75 bg-white/84 hover:bg-white/94 dark:border-white/[0.07] dark:bg-[#142033]/85 dark:hover:bg-[#18263D]/90',
              ]"
              :data-test="`screening-row-${record.record_id}`"
              @click="focusedRecordId = record.record_id"
            >
              <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div class="min-w-0 flex-1">
                  <!-- 微标带 -->
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span
                      :class="[
                        'inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold',
                        STAGE_PILL_CLASSES[record.current_stage] ?? STAGE_PILL_CLASSES.title_abstract,
                      ]"
                    >
                      {{ STAGE_LABELS[record.current_stage] ?? record.current_stage }}
                    </span>
                    <span
                      v-if="priorityRanks.get(record.record_id)"
                      :data-test="`screening-priority-rank-${record.record_id}`"
                      class="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/14 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 tabular-nums dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-300"
                    >
                      推荐优先 #{{ priorityRanks.get(record.record_id) }}
                    </span>
                    <span
                      v-if="record.current_verdict === 'exclude'"
                      :data-test="`screening-excluded-badge-${record.record_id}`"
                      class="inline-flex items-center rounded-full border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/15 dark:text-rose-300"
                    >
                      已排除{{ record.current_exclusion_reason ? `：${record.current_exclusion_reason}` : "" }}
                    </span>
                    <span
                      v-else-if="record.current_verdict === 'maybe'"
                      :data-test="`screening-maybe-badge-${record.record_id}`"
                      class="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/14 px-2 py-0.5 text-[10.5px] font-semibold text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300"
                    >
                      待定
                    </span>

                    <span class="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
                      {{ record.authors.join("；") || "（无作者）" }}
                    </span>
                    <code
                      class="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:bg-white/[0.07] dark:text-slate-300"
                    >
                      {{ record.source_id.includes(":") ? record.source_id : `${record.source}:${record.source_id}` }}
                    </code>
                    <code
                      v-if="record.doi"
                      class="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:bg-white/[0.07] dark:text-slate-300"
                    >
                      doi:{{ record.doi }}
                    </code>
                  </div>

                  <!-- 标题 -->
                  <h3 class="mt-1.5 text-[14px] font-semibold leading-snug text-slate-900 dark:text-slate-50">
                    {{ cleanAbstractLatex(record.title) }}
                  </h3>

                  <!-- 摘要与展开 -->
                  <div v-if="record.abstract" class="mt-1.5">
                    <p
                      data-test="screening-abstract"
                      :class="[
                        'text-[12px] leading-relaxed text-slate-600 dark:text-slate-300',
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
                      class="mt-1 text-[11px] font-medium text-sky-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-sky-400"
                      @click.stop="toggleAbstract(record.record_id)"
                    >
                      {{ isAbstractExpanded(record.record_id) ? "收起摘要" : "展开全文" }}
                    </button>
                  </div>
                </div>

                <!-- 右侧竖排三态等宽果冻决策钮 -->
                <div
                  v-if="canDecide(record)"
                  class="flex shrink-0 flex-row gap-1.5 sm:w-[86px] sm:flex-col"
                >
                  <button
                    type="button"
                    :data-test="`screening-include-${record.record_id}`"
                    :disabled="isRecordBusy(record.record_id)"
                    class="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/14 px-2.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/22 disabled:opacity-50 sm:flex-none dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-300 dark:hover:bg-emerald-400/24"
                    @click.stop="handleInclude(record)"
                  >
                    <Check :size="13.5" aria-hidden="true" />
                    <span>纳入</span>
                  </button>
                  <button
                    type="button"
                    :data-test="`screening-maybe-${record.record_id}`"
                    :disabled="isRecordBusy(record.record_id)"
                    class="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/14 px-2.5 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-500/22 disabled:opacity-50 sm:flex-none dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300 dark:hover:bg-amber-400/24"
                    @click.stop="handleMaybe(record)"
                  >
                    <MinusCircle :size="13.5" aria-hidden="true" />
                    <span>待定</span>
                  </button>
                  <button
                    type="button"
                    :data-test="`screening-exclude-${record.record_id}`"
                    :disabled="isRecordBusy(record.record_id)"
                    class="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-500/18 disabled:opacity-50 sm:flex-none dark:border-rose-400/30 dark:bg-rose-400/12 dark:text-rose-300 dark:hover:bg-rose-400/22"
                    @click.stop="openExclude(record)"
                  >
                    <CircleX :size="13.5" aria-hidden="true" />
                    <span>排除</span>
                  </button>
                </div>
              </div>

              <!-- 行内排除理由微晶抽屉 -->
              <AnimatedCollapse
                v-if="instantCloseExcludeId !== record.record_id"
                :open="excludeFormId === record.record_id"
              >
                <div
                  class="mt-2.5 flex flex-wrap items-end gap-2 rounded-xl border border-slate-200/80 bg-slate-900/[0.035] p-3 dark:border-white/[0.08] dark:bg-[#101A2B]"
                  :data-test="`screening-exclude-form-${record.record_id}`"
                  @click.stop
                >
                  <div class="grid min-w-56 flex-1 gap-1.5">
                    <Label :for="`screening-exclude-reason-${record.record_id}`" class="text-xs font-medium">
                      排除理由（必填）
                    </Label>
                    <Input
                      :id="`screening-exclude-reason-${record.record_id}`"
                      v-model="excludeReason"
                      :data-test="`screening-exclude-reason-${record.record_id}`"
                      :aria-invalid="excludeReasonErrorId === record.record_id ? 'true' : undefined"
                      type="text"
                      placeholder="如：不相关 / 无全文 / 人群不符"
                      class="h-8 border-slate-200/90 bg-white/95 text-xs dark:border-white/[0.12] dark:bg-[#152238] dark:text-slate-100"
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
                        class="rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        :class="
                          excludeReason === chip
                            ? 'border-sky-400/60 bg-sky-500/14 font-semibold text-sky-700 dark:text-sky-300'
                            : 'border-slate-200/85 bg-white/85 text-slate-600 hover:border-sky-400/45 hover:text-foreground dark:border-white/[0.1] dark:bg-[#152238] dark:text-slate-300'
                        "
                        @click="applyExcludeChip(record.record_id, chip)"
                      >
                        {{ chip }}
                      </button>
                    </div>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      :data-test="`screening-exclude-cancel-${record.record_id}`"
                      type="button"
                      class="h-8 rounded-full px-3 text-xs dark:border-white/[0.14] dark:bg-white/[0.06]"
                      @click="cancelExclude"
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      :data-test="`screening-exclude-submit-${record.record_id}`"
                      type="button"
                      class="h-8 rounded-full bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500"
                      @click="submitExclude(record)"
                    >
                      确认排除
                    </Button>
                  </div>
                </div>
              </AnimatedCollapse>
            </li>
          </ul>
        </div>
      </div>

      <!-- 舱体 3（右窄岛）：PRISMA 2020 实时筛选漏斗与流程图预览 -->
      <aside
        data-test="screening-prisma-island"
        class="vp-glass-tray vp-command-hub-surface flex min-h-0 flex-col rounded-[22px] p-3.5"
      >
        <div
          v-if="prisma && (hasPrismaData || prisma.mermaid)"
          class="flex min-h-0 flex-1 flex-col overflow-y-auto pr-0.5"
        >
          <!-- 上半部：PRISMA 2020 四级递进漏斗 -->
          <div v-if="hasPrismaData" data-test="screening-prisma" class="shrink-0 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <Filter :size="14" class="text-sky-600 dark:text-sky-400" aria-hidden="true" />
                <h2 class="text-[13.5px] font-semibold tracking-tight text-foreground">
                  PRISMA 2020 筛选漏斗
                </h2>
              </div>
              <span
                class="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 tabular-nums dark:border-emerald-400/30 dark:text-emerald-300"
              >
                总体转化 {{ overallRate }}%
              </span>
            </div>
            <p class="text-[11px] text-muted-foreground tabular-nums">
              共 {{ prisma.identified_total }} 篇识别文献
            </p>

            <!-- 4 级递进微晶阶梯卡 + 垂直 userSpaceOnUse 矢量渐变箭头 -->
            <div class="space-y-1">
              <template v-for="(step, idx) in funnelSteps" :key="step.id">
                <div
                  :data-test="`screening-funnel-step-${step.id}`"
                  :class="[
                    'flex items-center justify-between gap-2 rounded-[13px] border px-3 py-2',
                    step.isFinal
                      ? 'vp-prisma-final-card'
                      : 'border-slate-200/80 bg-white/88 dark:border-white/[0.08] dark:bg-[#142033]/90',
                  ]"
                >
                  <span
                    class="text-[12px] font-semibold"
                    :class="step.isFinal ? 'text-emerald-800 dark:text-emerald-200' : 'text-foreground'"
                  >
                    {{ step.label }}
                  </span>
                  <div class="flex items-center gap-1.5 tabular-nums">
                    <span
                      v-if="step.lossLabel"
                      class="rounded-full bg-slate-900/[0.05] px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-white/[0.07] dark:text-slate-400"
                    >
                      {{ step.lossLabel }}
                    </span>
                    <span
                      class="text-[13px] font-bold"
                      :class="step.isFinal ? 'text-emerald-700 dark:text-emerald-300' : 'text-foreground'"
                    >
                      {{ step.value.toLocaleString() }} 篇
                    </span>
                  </div>
                </div>

                <div
                  v-if="idx < funnelSteps.length - 1"
                  class="flex items-center justify-center py-0.5"
                  aria-hidden="true"
                >
                  <svg
                    width="20"
                    height="16"
                    viewBox="0 0 20 16"
                    fill="none"
                    data-test="prisma-funnel-arrow"
                    class="overflow-visible drop-shadow-[0_0_4px_rgba(56,189,248,0.45)]"
                  >
                    <defs>
                      <linearGradient
                        :id="`${prismaArrowGradId}-${idx}`"
                        gradientUnits="userSpaceOnUse"
                        x1="10"
                        y1="1"
                        x2="10"
                        y2="15"
                      >
                        <stop offset="0%" stop-color="#38BDF8" />
                        <stop offset="52%" stop-color="#818CF8" />
                        <stop offset="100%" stop-color="#10B981" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M10 1V13.5"
                      :stroke="`url(#${prismaArrowGradId}-${idx})`"
                      stroke-width="2"
                      stroke-linecap="round"
                    />
                    <path
                      d="M6 10L10 14.2L14 10"
                      :stroke="`url(#${prismaArrowGradId}-${idx})`"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>
              </template>
            </div>

            <!-- 排除原因分布微进度条 -->
            <div
              v-if="exclusionReasonRows.length"
              class="space-y-1.5 rounded-[13px] border border-slate-200/75 bg-white/78 p-2.5 dark:border-white/[0.08] dark:bg-[#142033]/80"
            >
              <p class="text-[11px] font-semibold text-foreground">排除原因分布</p>
              <div v-for="item in exclusionReasonRows" :key="item.reason" class="space-y-1">
                <div class="flex items-center justify-between text-[10.5px] text-slate-600 tabular-nums dark:text-slate-300">
                  <span class="truncate">{{ item.reason }}（{{ item.count }} 篇）</span>
                  <span class="shrink-0 font-medium">{{ item.percent }}%</span>
                </div>
                <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.07] dark:bg-white/[0.08]">
                  <div
                    class="h-full rounded-full"
                    :class="item.barClass"
                    :style="{ width: `${item.percent}%` }"
                  />
                </div>
              </div>
            </div>
          </div>

          <p
            v-if="prisma.corpus_locked"
            class="mt-2 shrink-0 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2 text-xs text-slate-600 dark:border-white/[0.08] dark:bg-[#142033]/85 dark:text-slate-300"
            data-test="screening-corpus-locked-note"
          >
            本任务为自主锁定语料：{{ prisma.corpus_locked_total ?? 0 }} 篇文献已直接纳入，未经检索与 PRISMA 筛选流程。
          </p>

          <!-- 下半部：PRISMA 流程图（夜间深岩板 #1C2534 护眼底） -->
          <div v-if="prisma.mermaid" class="mt-2.5 flex min-h-[160px] flex-1 flex-col">
            <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2">
              <h3 class="text-xs font-semibold tracking-tight text-foreground">PRISMA 流程图</h3>
              <button
                type="button"
                data-test="screening-mermaid-copy"
                class="inline-flex h-6 items-center gap-1 rounded-full border border-slate-200/85 bg-white/85 px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-white hover:text-foreground dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.11]"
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
                    <Check v-if="mermaidCopied" :size="11.5" class="text-emerald-500" aria-hidden="true" />
                    <Copy v-else :size="11.5" aria-hidden="true" />
                    <span>{{ mermaidCopied ? "已复制" : "复制源码" }}</span>
                  </Motion>
                </AnimatePresence>
              </button>
            </div>

            <div
              v-if="mermaidSvg"
              data-test="screening-mermaid-diagram"
              class="flex min-h-[120px] flex-1 items-center justify-center overflow-auto rounded-xl border border-slate-200/80 bg-white/92 p-2 dark:border-white/[0.08] dark:bg-[#1C2534] [&>svg]:mx-auto [&>svg]:max-h-full [&>svg]:!w-auto [&>svg]:max-w-full"
              v-html="mermaidSvg"
            />
            <p v-else-if="mermaidRenderError" class="mb-2 text-[11px] text-muted-foreground">
              流程图预览暂不可用，可复制下方 Mermaid 源码在论文工具中渲染。
            </p>

            <details
              :open="!mermaidSvg"
              data-test="screening-mermaid-details"
              class="mt-1.5 shrink-0 space-y-1"
            >
              <summary class="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground select-none hover:text-foreground">
                <Code2 :size="12" aria-hidden="true" />
                <span>{{ mermaidSvg ? "查看 Mermaid 源码" : "Mermaid 源码" }}</span>
              </summary>
              <pre
                class="max-h-28 overflow-auto rounded-xl border border-slate-200/75 bg-white/85 p-2 font-mono text-[10.5px] leading-relaxed text-slate-600 dark:border-white/[0.08] dark:bg-[#142033] dark:text-slate-300"
                data-test="screening-mermaid"
                >{{ prisma.mermaid }}</pre
              >
            </details>
          </div>
        </div>

        <div
          v-else
          class="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
        >
          <span class="flex size-10 items-center justify-center rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-300">
            <Filter :size="18" aria-hidden="true" />
          </span>
          <p class="text-xs font-semibold text-foreground">PRISMA 2020 实时筛选漏斗</p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            完成文献检索并开始逐条筛选后，右侧将实时同步呈现 4 级递进漏斗与 Mermaid 流程图。
          </p>
        </div>
      </aside>
    </div>

    <CreateExtractionDialog
      :open="extractionDialogOpen"
      :sources="extractionSources"
      :task-id="props.taskId"
      :default-title="`PRISMA 纳入文献抽取表（${extractionSources.length} 篇）`"
      @close="extractionDialogOpen = false"
      @created="handleExtractionCreated"
    />
  </section>
</template>
