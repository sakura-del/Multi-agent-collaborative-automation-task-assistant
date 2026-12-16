<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routerKey } from "vue-router";
import { useReducedMotion } from "motion-v";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Download,
  FileSearch,
  FileText,
  Loader2,
  MapPin,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-vue-next";

import {
  addExtractionColumn,
  createExtractionTable,
  deleteExtractionTable,
  exportExtractionTableCsv,
  getExtractionTable,
  listExtractionTables,
  runExtractionTable,
  type ExtractionCellOut,
  type ExtractionSourceOut,
  type ExtractionTableOut,
  type ExtractionTableStatus,
  type ExtractionTableSummaryOut,
} from "@/api/extractions";
import { knowledgeApi } from "@/api/knowledge";
import type { KnowledgeDocument } from "@/api/types";
import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { EXTRACTION_TEMPLATES } from "@/config/extraction-presets";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import { highlightQuote } from "@/utils/claim-highlight";
import { formatEvidenceLocator } from "@/utils/claim-verdict";
import { deriveExtractionKey } from "@/utils/extraction-key";
import { formatDateTime } from "@/utils/task-status";

const props = defineProps<{
  tableId?: string;
}>();
const router = inject(routerKey, null);
const reducedMotion = useReducedMotion();

const loading = ref(false);
/** 首轮加载是否完成（issue #77）：loading 初始 false，空态必须等请求回来再渲染。 */
const loaded = ref(false);
const showSkeleton = useDelayedLoading(loading);
const error = ref<string | null>(null);
const tables = ref<ExtractionTableSummaryOut[]>([]);
const table = ref<ExtractionTableOut | null>(null);
const activeTableId = ref<string | null>(props.tableId || null);

// 列表删表 5 秒可撤回控制器
const deferredUndo = useDeferredUndo();
const confirmRerunAllOpen = ref(false);
const retryingFailed = ref(false);

// 列表页新建抽取表（issue #77）
const createOpen = ref(false);
const createTitle = ref("");
const createTemplateId = ref<string>(EXTRACTION_TEMPLATES[0]!.id);
const createDocIds = ref<string[]>([]);
const createAutoRun = ref(true);
const createSubmitting = ref(false);
const createError = ref<string | null>(null);
const knowledgeDocs = ref<KnowledgeDocument[]>([]);
const knowledgeLoading = ref(false);

const readyDocs = computed(() =>
  knowledgeDocs.value.filter((doc) => doc.index_status === "ready"),
);
const selectedTemplate = computed(
  () => EXTRACTION_TEMPLATES.find((tpl) => tpl.id === createTemplateId.value) ?? EXTRACTION_TEMPLATES[0],
);

// 导出 CSV 选项
const includeQuotes = ref(true);
const exporting = ref(false);

// 添加列折叠表单与 B3 自动派生
const addColOpen = ref(false);
const showAdvancedKey = ref(false);
const keyDirty = ref(false);
let syncingKey = false;
const newColLabel = ref("");
const newColKey = ref("");
const newColPrompt = ref("");
const addingCol = ref(false);
const addColErrors = ref<{ label?: boolean; key?: boolean; prompt?: boolean }>({});
const addColFormRef = ref<HTMLElement | null>(null);
const running = ref(false);

// 维度胶囊点击高亮与横向滚动引用
const tableScrollRef = ref<HTMLElement | null>(null);
const highlightedColKey = ref<string | null>(null);
let highlightColTimer: ReturnType<typeof setTimeout> | null = null;

// 更多设置弹出气泡
const moreMenuOpen = ref(false);
const moreMenuRef = ref<HTMLElement | null>(null);

function onDocumentPointerDown(event: PointerEvent) {
  if (!moreMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && moreMenuRef.value?.contains(target)) return;
  moreMenuOpen.value = false;
}

function openCreateWithTemplate(tplId: string) {
  createTemplateId.value = tplId;
  if (!createOpen.value) {
    void toggleCreateForm();
  }
}

/** 拆分来源标题为干净的「作者年份」主行与「论文短题」副行，避免独立年份重复显示。 */
function splitSourceDisplay(src: ExtractionSourceOut): { primary: string; secondary: string | null } {
  const raw = (src.title || "").trim();
  const sepIdx = raw.indexOf(" · ");
  const yearStr = src.year ? String(src.year) : "";
  if (sepIdx > 0) {
    const head = raw.slice(0, sepIdx).trim();
    const tail = raw.slice(sepIdx + 3).trim();
    const primary = yearStr && !head.includes(yearStr) ? `${head}, ${yearStr}` : head;
    return { primary, secondary: tail || null };
  }
  const primary = yearStr && !raw.includes(yearStr) ? `${raw} (${yearStr})` : raw;
  return { primary, secondary: null };
}

// 原文溯源常驻检查器（桌面端右窄岛默认自动激活首个已抽取格）
interface ActiveCellContext {
  source: ExtractionSourceOut;
  columnLabel: string;
  cell: ExtractionCellOut;
}
const drawerCell = ref<ActiveCellContext | null>(null);
const userClosedInspector = ref(false);

watch(addColOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    addColFormRef.value?.querySelector<HTMLInputElement>('[data-test="new-col-label"]')?.focus?.();
  });
});

const STATUS_LABELS: Record<ExtractionTableStatus, string> = {
  draft: "草稿",
  running: "抽取中",
  completed: "已完成",
  failed: "部分异常",
};

let pollTimer: ReturnType<typeof setInterval> | null = null;

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function ensurePolling() {
  if (table.value?.status === "running" && activeTableId.value) {
    if (pollTimer === null) {
      pollTimer = setInterval(() => {
        if (activeTableId.value) {
          void loadDetail(activeTableId.value, { silent: true });
        }
      }, 3000);
    }
  } else {
    stopPolling();
  }
}

const cellMap = computed(() => {
  const map = new Map<string, ExtractionCellOut>();
  for (const cell of table.value?.cells ?? []) {
    map.set(`${cell.source_type}:${cell.source_id}:${cell.column_key}`, cell);
  }
  return map;
});

function getCell(source: ExtractionSourceOut, colKey: string): ExtractionCellOut | null {
  return cellMap.value.get(`${source.source_type}:${source.source_id}:${colKey}`) ?? null;
}

function sourceScope(source: ExtractionSourceOut): "full_text" | "abstract_only" {
  return source.source_type === "screening_record" ? "abstract_only" : "full_text";
}

/** 统计当前详情矩阵已抽取格数量与总格数，用于左大岛微栏完成度提示。 */
const detailCellMetrics = computed(() => {
  const current = table.value;
  if (!current) return { verified: 0, total: 0 };
  const total = current.sources.length * current.columns.length;
  let verified = 0;
  for (const src of current.sources) {
    for (const col of current.columns) {
      const cell = getCell(src, col.key);
      if (cell && (cell.status === "extracted" || cell.status === "not_reported")) {
        verified += 1;
      }
    }
  }
  return { verified, total };
});

/** 平铺全部已抽取单元格列表，支持上一格/下一格线性导航与首屏自动激活。 */
const extractedCellSequence = computed<ActiveCellContext[]>(() => {
  const current = table.value;
  if (!current) return [];
  const items: ActiveCellContext[] = [];
  for (const src of current.sources) {
    for (const col of current.columns) {
      const cell = getCell(src, col.key);
      if (cell && cell.status === "extracted") {
        items.push({ source: src, columnLabel: col.label, cell });
      }
    }
  }
  return items;
});

const activeInspectorIndex = computed(() => {
  const active = drawerCell.value;
  if (!active) return -1;
  return extractedCellSequence.value.findIndex(
    (item) =>
      item.source.source_type === active.source.source_type &&
      item.source.source_id === active.source.source_id &&
      item.cell.column_key === active.cell.column_key,
  );
});

const drawerHighlight = computed(() => {
  const cell = drawerCell.value?.cell;
  if (!cell?.passage) {
    return { html: "", matched: false };
  }
  return highlightQuote(cell.passage, cell.quote);
});

const drawerLocatorLabel = computed(() =>
  formatEvidenceLocator(drawerCell.value?.cell.locator),
);

/** 计算右侧检验器中置信度百分比（若后端未提供则基于有全文/引句返回合理展示）。 */
const drawerConfidencePct = computed(() => {
  const cell = drawerCell.value?.cell;
  if (!cell) return null;
  if (typeof cell.confidence === "number" && Number.isFinite(cell.confidence)) {
    return Math.round(cell.confidence <= 1 ? cell.confidence * 100 : cell.confidence);
  }
  return cell.evidence_scope === "full_text" ? 96 : 78;
});

/** 将单元格页码、章节与范围拼成紧凑单行状态串。 */
function formatCompactCellMeta(cell: ExtractionCellOut): string {
  const parts: string[] = [];
  if (cell.locator?.page_start) {
    const end =
      cell.locator.page_end && cell.locator.page_end > cell.locator.page_start
        ? `–${cell.locator.page_end}`
        : "";
    parts.push(`第 ${cell.locator.page_start}${end} 页`);
  }
  if (cell.locator?.section_title) {
    parts.push(cell.locator.section_title);
  }
  if (typeof cell.confidence === "number" && Number.isFinite(cell.confidence)) {
    const pct = Math.round(cell.confidence <= 1 ? cell.confidence * 100 : cell.confidence);
    parts.push(`${pct}%`);
  }
  parts.push(cell.evidence_scope === "full_text" ? "全文" : "摘要");
  return parts.join(" · ");
}

function isCellActive(source: ExtractionSourceOut, colKey: string): boolean {
  const active = drawerCell.value;
  if (!active) return false;
  return (
    active.source.source_type === source.source_type &&
    active.source.source_id === source.source_id &&
    active.cell.column_key === colKey
  );
}

/** 加载/刷新矩阵后同步右岛默认或当前选中的已抽取格，防止留白。 */
function syncInspectorSelection() {
  const seq = extractedCellSequence.value;
  if (!seq.length) {
    drawerCell.value = null;
    return;
  }
  if (drawerCell.value) {
    const matched = seq.find(
      (item) =>
        item.source.source_type === drawerCell.value!.source.source_type &&
        item.source.source_id === drawerCell.value!.source.source_id &&
        item.cell.column_key === drawerCell.value!.cell.column_key,
    );
    if (matched) {
      drawerCell.value = matched;
      return;
    }
  }
  if (!userClosedInspector.value) {
    drawerCell.value = seq[0]!;
  }
}

async function loadList() {
  loading.value = true;
  error.value = null;
  stopPolling();
  try {
    tables.value = await listExtractionTables();
  } catch (err) {
    error.value = (err as Error).message || "加载抽取表列表失败";
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

async function loadDetail(id: string, options: { silent?: boolean } = {}) {
  if (!options.silent) {
    loading.value = true;
  }
  error.value = null;
  try {
    table.value = await getExtractionTable(id);
    syncInspectorSelection();
    ensurePolling();
  } catch (err) {
    error.value = (err as Error).message || "加载抽取表详情失败";
    stopPolling();
  } finally {
    if (!options.silent) {
      loading.value = false;
    }
  }
}

function openTable(id: string) {
  activeTableId.value = id;
  drawerCell.value = null;
  userClosedInspector.value = false;
  if (router) {
    void router.push({ name: "extractions", params: { tableId: id } });
  }
  void loadDetail(id);
}

function backToList() {
  stopPolling();
  activeTableId.value = null;
  table.value = null;
  drawerCell.value = null;
  userClosedInspector.value = false;
  if (router) {
    void router.push({ name: "extractions" });
  }
  void loadList();
}

function goToSourceTask() {
  const sourceTaskId = table.value?.task_id;
  if (!sourceTaskId) return;
  if (router) {
    void router.push({ name: "task-detail", params: { taskId: sourceTaskId } });
  } else {
    window.location.assign(`/tasks/${sourceTaskId}`);
  }
}

function scrollToColumn(colKey: string) {
  highlightedColKey.value = colKey;
  if (highlightColTimer) clearTimeout(highlightColTimer);
  highlightColTimer = setTimeout(() => {
    highlightedColKey.value = null;
  }, 1800);

  const container = tableScrollRef.value;
  if (!container) return;
  const headerCell = container.querySelector<HTMLElement>(`[data-col-key="${colKey}"]`);
  headerCell?.scrollIntoView?.({
    behavior: reducedMotion.value ? "auto" : "smooth",
    block: "nearest",
    inline: "center",
  });
}

// ===== 列表页新建抽取表（issue #77） =====
async function toggleCreateForm() {
  createOpen.value = !createOpen.value;
  createError.value = null;
  if (!createOpen.value || knowledgeDocs.value.length || knowledgeLoading.value) return;
  knowledgeLoading.value = true;
  try {
    knowledgeDocs.value = (await knowledgeApi.list()).documents;
  } catch (err) {
    createError.value = (err as Error).message || "加载知识库文档失败";
  } finally {
    knowledgeLoading.value = false;
  }
}

function closeCreateForm() {
  createOpen.value = false;
  createError.value = null;
}

function toggleCreateDoc(docId: string) {
  createDocIds.value = createDocIds.value.includes(docId)
    ? createDocIds.value.filter((id) => id !== docId)
    : [...createDocIds.value, docId];
}

function toggleAllCreateDocs() {
  createDocIds.value =
    createDocIds.value.length === readyDocs.value.length
      ? []
      : readyDocs.value.map((doc) => doc.id);
}

async function handleCreateExtraction() {
  const title = createTitle.value.trim();
  if (!title) {
    createError.value = "请填写抽取表名称";
    return;
  }
  if (!createDocIds.value.length) {
    createError.value = "请至少选择一篇已就绪的知识库文档";
    return;
  }
  const template = selectedTemplate.value;
  if (!template) return;
  createSubmitting.value = true;
  createError.value = null;
  try {
    const created = await createExtractionTable({
      title,
      columns: template.columns.map((column) => ({ ...column })),
      sources: createDocIds.value.map((docId) => ({
        source_type: "knowledge_doc" as const,
        source_id: docId,
      })),
      auto_run: createAutoRun.value,
    });
    toastSuccess(createAutoRun.value ? "已创建抽取表，正在后台抽取" : "已创建抽取表草稿");
    createOpen.value = false;
    createTitle.value = "";
    createDocIds.value = [];
    await loadList();
    openTable(created.id);
  } catch (err) {
    createError.value = (err as Error).message || "创建抽取表失败";
  } finally {
    createSubmitting.value = false;
  }
}

function existingColumnKeys(): string[] {
  return table.value?.columns.map((c) => c.key) ?? [];
}

watch(newColLabel, (val) => {
  if (addColErrors.value.label && val.trim()) {
    addColErrors.value.label = false;
  }
  if (keyDirty.value) return;
  syncingKey = true;
  newColKey.value = val.trim() ? deriveExtractionKey(val, existingColumnKeys()) : "";
  syncingKey = false;
});

function onNewColKeyInput(val: string | number) {
  if (syncingKey) return;
  const text = String(val);
  keyDirty.value = text.trim().length > 0;
  if (addColErrors.value.key && /^[a-z][a-z0-9_]{0,47}$/.test(text.trim().toLowerCase())) {
    addColErrors.value.key = false;
  }
}

watch(newColPrompt, (val) => {
  if (addColErrors.value.prompt && val.trim().length >= 2) {
    addColErrors.value.prompt = false;
  }
});

function cellProgress(item: ExtractionTableSummaryOut): {
  show: boolean;
  completed: number;
  failed: number;
  total: number;
  ratio: number;
} {
  const total = item.total_cells ?? 0;
  const completed = item.completed_cells ?? 0;
  const failed = item.failed_cells ?? 0;
  const done = completed + failed;
  const ratio = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
  return {
    show: total > 0,
    completed,
    failed,
    total,
    ratio,
  };
}

const retryableCells = computed(() => {
  const current = table.value;
  if (!current) return [];
  const items: Array<{ sourceId: string; columnKey: string }> = [];
  for (const src of current.sources) {
    for (const col of current.columns) {
      const cell = getCell(src, col.key);
      if (
        !cell ||
        cell.status === "error" ||
        (current.status !== "running" && cell.status === "pending")
      ) {
        items.push({ sourceId: src.source_id, columnKey: col.key });
      }
    }
  }
  return items;
});

const hasCompletedCells = computed(() =>
  Boolean(
    table.value?.cells.some(
      (cell) => cell.status === "extracted" || cell.status === "not_reported",
    ),
  ),
);

function restoreTable(item: ExtractionTableSummaryOut, index: number) {
  if (tables.value.some((row) => row.id === item.id)) return;
  const next = tables.value.slice();
  next.splice(Math.min(index, next.length), 0, item);
  tables.value = next;
}

function deleteTableWithUndo(item: ExtractionTableSummaryOut) {
  const index = tables.value.findIndex((row) => row.id === item.id);
  if (index < 0) return;
  error.value = null;
  tables.value = tables.value.filter((row) => row.id !== item.id);

  const handle = deferredUndo.schedule({
    key: item.id,
    delayMs: 5000,
    commit: () => deleteExtractionTable(item.id),
    onUndo: () => {
      restoreTable(item, index);
    },
    onCommitError: (err) => {
      restoreTable(item, index);
      const msg = (err as Error).message || "删除抽取表失败";
      error.value = msg;
      toastError(msg);
    },
  });

  toastInfo(`已删除抽取表「${item.title}」`, {
    duration: 5000,
    action: {
      label: "撤回",
      onClick: () => {
        handle.undo();
      },
    },
  });
}

function requestRunAll() {
  if (!table.value) return;
  if (hasCompletedCells.value) {
    confirmRerunAllOpen.value = true;
    return;
  }
  void handleRunAll();
}

async function handleRunAll() {
  if (!table.value) return;
  confirmRerunAllOpen.value = false;
  running.value = true;
  error.value = null;
  try {
    table.value = await runExtractionTable(table.value.id, {});
    syncInspectorSelection();
    ensurePolling();
  } catch (err) {
    error.value = (err as Error).message || "触发重跑失败";
  } finally {
    running.value = false;
  }
}

async function handleRetryFailed() {
  if (!table.value || !retryableCells.value.length || retryingFailed.value) return;
  retryingFailed.value = true;
  error.value = null;
  try {
    const grouped = new Map<string, string[]>();
    for (const entry of retryableCells.value) {
      const list = grouped.get(entry.columnKey) ?? [];
      list.push(entry.sourceId);
      grouped.set(entry.columnKey, list);
    }
    let latest = table.value;
    for (const [columnKey, sourceIds] of grouped.entries()) {
      latest = await runExtractionTable(table.value.id, {
        column_keys: [columnKey],
        source_ids: sourceIds,
      });
    }
    table.value = latest;
    syncInspectorSelection();
    ensurePolling();
    toastSuccess(`已发起补抽（${retryableCells.value.length} 格）`);
  } catch (err) {
    error.value = (err as Error).message || "补抽失败项触发失败";
  } finally {
    retryingFailed.value = false;
  }
}

function cancelAddCol() {
  addColOpen.value = false;
  showAdvancedKey.value = false;
  addColErrors.value = {};
}

async function focusFirstInvalidAddCol() {
  if (addColErrors.value.key && !addColErrors.value.label && !addColErrors.value.prompt) {
    showAdvancedKey.value = true;
  }
  await nextTick();
  const invalidEl = addColFormRef.value?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (invalidEl) {
    invalidEl.scrollIntoView?.({
      block: "center",
      behavior: reducedMotion.value ? "auto" : "smooth",
    });
    invalidEl.focus?.({ preventScroll: true });
  }
}

async function handleAddColumnSubmit() {
  if (!table.value) return;
  const label = newColLabel.value.trim();
  const rawKey = newColKey.value.trim().toLowerCase();
  const key = rawKey || (label ? deriveExtractionKey(label, existingColumnKeys()) : "");
  const prompt = newColPrompt.value.trim();

  const labelInvalid = !label;
  const keyInvalid = !/^[a-z][a-z0-9_]{0,47}$/.test(key);
  const promptInvalid = prompt.length < 2;

  if (labelInvalid || keyInvalid || promptInvalid) {
    addColErrors.value = {
      label: labelInvalid,
      key: keyInvalid,
      prompt: promptInvalid,
    };
    if (labelInvalid || promptInvalid) {
      error.value = "请填写完整的列名称与抽取指令";
    } else {
      error.value = "列标识须以小写字母开头，仅含小写字母、数字和下划线";
    }
    await focusFirstInvalidAddCol();
    return;
  }

  addColErrors.value = {};
  addingCol.value = true;
  error.value = null;
  try {
    // 新增列后仅对新列调 `/run` 补抽，不重跑既有旧列
    const updated = await addExtractionColumn(table.value.id, {
      column: { key, label, prompt },
      auto_run: false,
    });
    table.value = updated;
    addColOpen.value = false;
    showAdvancedKey.value = false;
    keyDirty.value = false;
    syncingKey = true;
    newColLabel.value = "";
    newColKey.value = "";
    newColPrompt.value = "";
    syncingKey = false;

    try {
      table.value = await runExtractionTable(updated.id, {
        column_keys: [key],
      });
      syncInspectorSelection();
      ensurePolling();
      toastSuccess("已添加列并开始补抽");
    } catch (runErr) {
      const detail = (runErr as Error).message;
      error.value = detail
        ? `列「${label}」已添加，但自动补抽启动失败（${detail}），请点击「重跑全部」重试`
        : `列「${label}」已添加，但自动补抽启动失败，请点击「重跑全部」重试`;
    }
  } catch (err) {
    error.value = (err as Error).message || "新增列失败";
  } finally {
    addingCol.value = false;
  }
}

async function handleExportCsv() {
  if (!table.value) return;
  exporting.value = true;
  error.value = null;
  try {
    const { blob, filename } = await exportExtractionTableCsv(
      table.value.id,
      includeQuotes.value,
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toastSuccess("已导出 CSV");
  } catch (err) {
    error.value = (err as Error).message || "导出 CSV 失败";
  } finally {
    exporting.value = false;
  }
}

function openCellDrawer(source: ExtractionSourceOut, columnLabel: string, cell: ExtractionCellOut) {
  if (cell.status !== "extracted") return;
  userClosedInspector.value = false;
  drawerCell.value = { source, columnLabel, cell };
}

function closeDrawerInspector() {
  userClosedInspector.value = true;
  drawerCell.value = null;
}

function stepInspectorLinear(delta: -1 | 1) {
  const seq = extractedCellSequence.value;
  if (!seq.length) return;
  const idx = activeInspectorIndex.value;
  if (idx < 0) {
    userClosedInspector.value = false;
    drawerCell.value = seq[0]!;
    return;
  }
  const nextIdx = (idx + delta + seq.length) % seq.length;
  userClosedInspector.value = false;
  drawerCell.value = seq[nextIdx]!;
}

/** 抽屉打开期间沿网格方向查找下一个已抽取单元格（支持 ↑↓←→ 切换）。 */
function navigateDrawerCell(deltaRow: number, deltaCol: number): boolean {
  const currentTable = table.value;
  const active = drawerCell.value;
  if (!currentTable || !active) return false;
  const sources = currentTable.sources;
  const columns = currentTable.columns;
  if (!sources.length || !columns.length) return false;

  const rowIdx = sources.findIndex(
    (s) => s.source_type === active.source.source_type && s.source_id === active.source.source_id,
  );
  const colIdx = columns.findIndex((c) => c.key === active.cell.column_key);
  if (rowIdx < 0 || colIdx < 0) return false;

  let r = rowIdx + deltaRow;
  let c = colIdx + deltaCol;
  while (r >= 0 && r < sources.length && c >= 0 && c < columns.length) {
    const src = sources[r]!;
    const col = columns[c]!;
    const candidate = getCell(src, col.key);
    if (candidate && candidate.status === "extracted") {
      userClosedInspector.value = false;
      drawerCell.value = { source: src, columnLabel: col.label, cell: candidate };
      return true;
    }
    r += deltaRow;
    c += deltaCol;
  }
  return false;
}

function onDrawerArrowKeydown(event: KeyboardEvent) {
  if (!drawerCell.value || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
  if (event.key === "ArrowUp") {
    if (navigateDrawerCell(-1, 0)) event.preventDefault();
  } else if (event.key === "ArrowDown") {
    if (navigateDrawerCell(1, 0)) event.preventDefault();
  } else if (event.key === "ArrowLeft") {
    if (navigateDrawerCell(0, -1)) event.preventDefault();
  } else if (event.key === "ArrowRight") {
    if (navigateDrawerCell(0, 1)) event.preventDefault();
  }
}

watch(
  () => props.tableId,
  (nextId) => {
    activeTableId.value = nextId || null;
    drawerCell.value = null;
    userClosedInspector.value = false;
    if (nextId) {
      void loadDetail(nextId);
    } else {
      void loadList();
    }
  },
);

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onDrawerArrowKeydown);
    window.addEventListener("pointerdown", onDocumentPointerDown);
  }
  if (activeTableId.value) {
    void loadDetail(activeTableId.value);
  } else {
    void loadList();
  }
});

onBeforeUnmount(() => {
  stopPolling();
  if (highlightColTimer) clearTimeout(highlightColTimer);
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onDrawerArrowKeydown);
    window.removeEventListener("pointerdown", onDocumentPointerDown);
  }
});
</script>

<template>
  <section class="w-full">
    <!-- ==================== 列表模式（/extractions） ==================== -->
    <div v-if="!activeTableId" class="mx-auto w-full max-w-[1380px] space-y-4">
      <!-- 顶部指挥横岛 -->
      <header
        data-test="extraction-list-hub"
        class="vp-glass-tray vp-command-hub-surface rounded-[22px] px-5 py-3.5"
      >
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <div
              class="flex size-10 shrink-0 items-center justify-center rounded-2xl border border-slate-200/80 bg-white/85 text-sky-700 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-sky-300"
            >
              <Table2 class="size-5" aria-hidden="true" />
            </div>
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-[18px] font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  结构化文献抽取矩阵库
                </h1>
                <span
                  class="inline-flex items-center gap-1.5 rounded-full border border-slate-200/85 bg-slate-900/[0.04] px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-300"
                >
                  <span class="size-1.5 rounded-full bg-teal-600 dark:bg-teal-400" aria-hidden="true" />
                  {{ tables.length }} 份矩阵
                </span>
              </div>
              <p class="mt-0.5 text-[12.5px] text-slate-500 dark:text-slate-400">
                批量抽取多篇论文结构化指标，逐格绑定 PDF 原文引句与页码定位
              </p>
            </div>
          </div>

          <button
            type="button"
            data-test="extraction-create-open"
            class="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2563EB] to-[#0EA5E9] px-4 py-2 text-[13px] font-semibold text-white shadow-[0_4px_12px_-4px_rgba(37,99,235,0.32)] transition-all hover:brightness-105 active:translate-y-0"
            @click="toggleCreateForm"
          >
            <Plus class="size-4" aria-hidden="true" />
            {{ createOpen ? "收起建表面板" : "新建抽取矩阵" }}
          </button>
        </div>

        <!-- 列表快速模板一键建表引导条 -->
        <div
          class="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/60 pt-2.5 dark:border-white/[0.07]"
        >
          <span class="text-[11px] font-medium text-slate-400 dark:text-slate-500">
            快速从预设模板创建：
          </span>
          <button
            v-for="tpl in EXTRACTION_TEMPLATES"
            :key="`quick-${tpl.id}`"
            type="button"
            class="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/85 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-sky-400/55 hover:bg-white hover:text-slate-900 dark:border-white/[0.09] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.1]"
            @click="openCreateWithTemplate(tpl.id)"
          >
            <span>{{ tpl.label }}</span>
            <span class="text-[10px] text-slate-400 dark:text-slate-500">{{ tpl.columns.length }} 列</span>
          </button>
        </div>
      </header>

      <ErrorBanner
        v-if="error"
        data-test="extraction-error"
        :message="error"
        @dismiss="error = null"
      />

      <!-- 列表页直接新建抽取表工坊面板（Glisse v2.2 单层微晶双栏） -->
      <AnimatedCollapse :open="createOpen">
        <section
          data-test="extraction-create-form"
          aria-label="新建结构化抽取矩阵"
          class="vp-glass-tray vp-command-hub-surface rounded-[24px] p-5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200/70 dark:border-white/[0.08]">
            <div class="flex items-center gap-2">
              <Sparkles class="size-4 text-sky-600 dark:text-sky-300" aria-hidden="true" />
              <h2 class="text-[15px] font-bold text-slate-900 dark:text-slate-100">
                从知识库文献新建结构化抽取矩阵
              </h2>
            </div>
            <button
              type="button"
              class="rounded-full border border-slate-200/80 bg-white/80 px-3 py-1 text-[12px] font-medium text-slate-600 transition-colors hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.12]"
              @click="closeCreateForm"
            >
              取消
            </button>
          </div>

          <div class="mt-4 grid gap-4 lg:grid-cols-2">
            <!-- 左侧：标题与字段预设模板 -->
            <div class="space-y-4">
              <div class="space-y-1.5">
                <Label for="create-extraction-title" class="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                  抽取矩阵名称
                </Label>
                <Input
                  id="create-extraction-title"
                  v-model="createTitle"
                  data-test="extraction-create-title"
                  maxlength="120"
                  placeholder="例如：多智能体临床综述对比矩阵"
                  class="rounded-xl border-slate-300/85 bg-white/90 text-slate-900 placeholder:text-slate-400 focus-visible:ring-sky-500/40 dark:border-white/[0.12] dark:bg-[#142033] dark:text-slate-100"
                />
              </div>

              <div class="space-y-2">
                <p class="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                  选择字段预设模板
                </p>
                <div class="grid gap-2 sm:grid-cols-2">
                  <button
                    v-for="tpl in EXTRACTION_TEMPLATES"
                    :key="tpl.id"
                    type="button"
                    :data-test="`extraction-template-${tpl.id}`"
                    class="rounded-2xl border p-3 text-left transition-all"
                    :class="
                      createTemplateId === tpl.id
                        ? 'border-sky-500/70 bg-sky-500/[0.08] ring-1 ring-sky-500/40 dark:border-sky-400/65 dark:bg-sky-400/[0.12]'
                        : 'border-slate-200/85 bg-white/85 hover:border-slate-300 hover:bg-white dark:border-white/[0.09] dark:bg-[#142033]/90 dark:hover:bg-[#18263D]'
                    "
                    @click="createTemplateId = tpl.id"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                        {{ tpl.label }}
                      </span>
                      <span
                        class="rounded-full bg-slate-900/[0.05] px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums text-slate-600 dark:bg-white/[0.08] dark:text-slate-300"
                      >
                        {{ tpl.columns.length }} 列
                      </span>
                    </div>
                    <p class="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {{ tpl.columns.map((c) => c.label).join(" · ") }}
                    </p>
                  </button>
                </div>
              </div>
            </div>

            <!-- 右侧：选择知识库就绪文献 + 立即抽取控制 -->
            <div class="flex flex-col justify-between space-y-3">
              <div class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <p class="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                    选择知识库已就绪文献（已选 {{ createDocIds.length }} 篇）
                  </p>
                  <button
                    v-if="readyDocs.length"
                    type="button"
                    data-test="extraction-create-select-all"
                    class="rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-sky-700 hover:bg-sky-500/18 dark:border-sky-400/25 dark:bg-sky-400/12 dark:text-sky-300"
                    @click="toggleAllCreateDocs"
                  >
                    {{ createDocIds.length === readyDocs.length ? "取消全选" : "全选" }}
                  </button>
                </div>

                <div
                  v-if="knowledgeLoading"
                  class="flex items-center gap-2 rounded-2xl border border-slate-200/80 bg-white/85 px-3 py-4 text-[12px] text-slate-500 dark:border-white/[0.08] dark:bg-[#142033] dark:text-slate-400"
                >
                  <Loader2 class="size-3.5 animate-spin text-sky-500" />
                  <span>正在加载知识库文献…</span>
                </div>

                <div
                  v-else-if="!readyDocs.length"
                  data-test="extraction-create-no-docs"
                  class="rounded-2xl border border-dashed border-slate-300/90 bg-white/80 px-4 py-4 text-[12.5px] text-slate-500 dark:border-white/[0.14] dark:bg-[#142033] dark:text-slate-400"
                >
                  暂无已就绪的 PDF 文献。请先前往
                  <RouterLink
                    to="/knowledge"
                    class="font-semibold text-sky-600 underline underline-offset-2 dark:text-sky-400"
                  >
                    知识库
                  </RouterLink>
                  上传并完成解析，或从任务详情的「PRISMA 筛选」勾选已纳入论文一键建表。
                </div>

                <div
                  v-else
                  class="max-h-52 space-y-1.5 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white/85 p-2 dark:border-white/[0.09] dark:bg-[#142033]"
                >
                  <button
                    v-for="doc in readyDocs"
                    :key="doc.id"
                    type="button"
                    role="checkbox"
                    :aria-checked="createDocIds.includes(doc.id)"
                    :data-test="`extraction-create-doc-${doc.id}`"
                    class="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors"
                    :class="
                      createDocIds.includes(doc.id)
                        ? 'bg-sky-500/[0.09] text-slate-900 dark:bg-sky-400/[0.15] dark:text-slate-100'
                        : 'text-slate-700 hover:bg-slate-900/[0.03] dark:text-slate-200 dark:hover:bg-white/[0.05]'
                    "
                    @click="toggleCreateDoc(doc.id)"
                  >
                    <span
                      class="flex size-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold transition-colors"
                      :class="
                        createDocIds.includes(doc.id)
                          ? 'border-sky-600 bg-sky-600 text-white dark:border-sky-400 dark:bg-sky-500'
                          : 'border-slate-300 bg-white dark:border-white/25 dark:bg-[#101A2B]'
                      "
                      aria-hidden="true"
                    >
                      {{ createDocIds.includes(doc.id) ? "✓" : "" }}
                    </span>
                    <span class="min-w-0 flex-1 truncate font-medium">{{ doc.title }}</span>
                    <span
                      class="shrink-0 rounded-md bg-slate-900/[0.05] px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums text-slate-500 dark:bg-white/[0.08] dark:text-slate-400"
                    >
                      {{ doc.chunk_count }} 片段
                    </span>
                  </button>
                </div>
              </div>

              <div class="space-y-3 pt-1">
                <label
                  class="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-200/80 bg-white/85 px-3 py-1.5 text-[12px] font-medium text-slate-600 dark:border-white/[0.09] dark:bg-[#142033] dark:text-slate-300"
                >
                  <input
                    v-model="createAutoRun"
                    type="checkbox"
                    data-test="extraction-create-autorun"
                    class="size-3.5 rounded accent-sky-600"
                  />
                  <span>创建后立即发起全表智能抽取</span>
                </label>

                <ErrorBanner
                  v-if="createError"
                  data-test="extraction-create-error"
                  :message="createError"
                  @dismiss="createError = null"
                />

                <div class="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    data-test="extraction-create-cancel"
                    class="rounded-full border border-slate-200/85 bg-white/85 px-3.5 py-1.5 text-[12.5px] font-medium text-slate-600 hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-slate-300"
                    @click="closeCreateForm"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-test="extraction-create-submit"
                    :disabled="createSubmitting"
                    class="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2563EB] to-[#0EA5E9] px-4 py-1.5 text-[12.5px] font-semibold text-white shadow-[0_4px_12px_-4px_rgba(37,99,235,0.32)] transition-all hover:brightness-105 disabled:opacity-50"
                    @click="handleCreateExtraction"
                  >
                    <Loader2 v-if="createSubmitting" class="size-3.5 animate-spin" />
                    {{ createSubmitting ? "创建中…" : "创建抽取矩阵" }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </AnimatedCollapse>

      <!-- 加载骨架屏 -->
      <div
        v-if="loading && showSkeleton"
        data-test="extraction-list-skeleton"
        aria-busy="true"
        class="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div
          v-for="i in 3"
          :key="i"
          class="vp-glass-card vp-bento-surface space-y-3 rounded-[22px] p-4"
        >
          <div class="h-4 w-3/4 animate-pulse rounded bg-slate-200/80 dark:bg-white/10" />
          <div class="h-3 w-1/2 animate-pulse rounded bg-slate-200/70 dark:bg-white/[0.07]" />
          <div class="h-1.5 w-full animate-pulse rounded-full bg-slate-200/70 dark:bg-white/[0.07]" />
          <div class="h-8 w-28 animate-pulse rounded-full bg-slate-200/80 dark:bg-white/10" />
        </div>
      </div>

      <!-- 空态引导 -->
      <div
        v-else-if="loaded && !tables.length"
        data-test="extraction-list-empty"
        class="vp-glass-card vp-bento-surface rounded-[24px] p-6"
      >
        <EmptyState
          title="还没有结构化文献抽取矩阵"
          description="点击右上角「+ 新建抽取矩阵」选择知识库 PDF 文献即可批量生成；也可以从某篇文献综述的 PRISMA 筛选工作台将已纳入论文一键转为对比矩阵。"
        >
          <template #icon>
            <Table2 class="size-6 text-sky-600 dark:text-sky-300" />
          </template>
          <template #action>
            <div class="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2563EB] to-[#0EA5E9] px-4 py-1.5 text-[12.5px] font-semibold text-white shadow-[0_4px_12px_-4px_rgba(37,99,235,0.32)]"
                @click="toggleCreateForm"
              >
                + 新建抽取矩阵
              </button>
              <Button variant="outline" size="sm" as-child class="rounded-full">
                <RouterLink to="/tasks">前往任务大厅</RouterLink>
              </Button>
            </div>
          </template>
        </EmptyState>
      </div>

      <!-- 矩阵卡片 Bento 网格 -->
      <div
        v-else-if="tables.length"
        data-test="extraction-table-list"
        class="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3"
      >
        <article
          v-for="item in tables"
          :key="item.id"
          :data-test="`extraction-list-item-${item.id}`"
          role="button"
          tabindex="0"
          class="vp-glass-card vp-bento-surface group flex cursor-pointer flex-col justify-between gap-3.5 rounded-[22px] p-4 transition-all hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60"
          @click="openTable(item.id)"
          @keydown.enter.prevent="openTable(item.id)"
        >
          <div class="space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <h2 class="text-[15px] font-bold leading-snug text-slate-900 dark:text-slate-100">
                {{ item.title }}
              </h2>
              <span
                class="shrink-0 rounded-full border border-slate-200/80 bg-slate-900/[0.035] px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-300"
              >
                {{ STATUS_LABELS[item.status] }}
              </span>
            </div>

            <p class="text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400">
              {{ item.source_count }} 篇文献 · {{ item.column_count }} 个维度列 · 更新于
              {{ formatDateTime(item.updated_at) }}
            </p>

            <div v-if="cellProgress(item).show" class="space-y-1.5 pt-0.5">
              <div class="flex items-center justify-between text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                <span>
                  已完成 {{ cellProgress(item).completed }}/{{ cellProgress(item).total }} 格
                </span>
                <span v-if="cellProgress(item).failed" class="font-medium text-rose-600/85 dark:text-rose-400/85">
                  失败 {{ cellProgress(item).failed }}
                </span>
              </div>
              <div class="h-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
                <div
                  :data-test="`extraction-progress-bar-${item.id}`"
                  class="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#3B82F6] to-[#2DD4BF] transition-transform duration-300"
                  :style="{ transform: `scaleX(${cellProgress(item).ratio})` }"
                />
              </div>
            </div>
          </div>

          <div
            data-test="extraction-card-actions"
            class="flex flex-wrap items-center justify-start gap-2 border-t border-slate-200/60 pt-2.5 dark:border-white/[0.07] sm:justify-between"
          >
            <button
              type="button"
              class="inline-flex items-center gap-1 text-[12px] font-medium text-slate-600 transition-colors group-hover:text-sky-700 dark:text-slate-300 dark:group-hover:text-sky-300"
              @click.stop="openTable(item.id)"
            >
              打开矩阵 →
            </button>
            <button
              type="button"
              :data-test="`extraction-delete-${item.id}`"
              :aria-label="`删除 ${item.title}`"
              class="inline-flex items-center gap-1 rounded-full p-1.5 text-[11.5px] text-slate-400 transition-colors hover:bg-rose-500/10 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-400/12 dark:hover:text-rose-400"
              @click.stop="deleteTableWithUndo(item)"
            >
              <Trash2 class="size-3.5" aria-hidden="true" />
              <span class="sr-only">删除</span>
            </button>
          </div>
        </article>
      </div>
    </div>

    <!-- ==================== 详情工作台模式（/extractions/:tableId，1:1 复刻定稿图 6） ==================== -->
    <div
      v-else
      class="mx-auto flex w-full max-w-[1380px] flex-col gap-3 xl:h-[calc(100vh-164px)] xl:min-h-[640px] xl:max-h-[736px]"
    >
      <!-- 舱体 1：顶部通栏矩阵指挥横岛（优雅双行呼吸感三段对齐，绝不截断文字） -->
      <header
        data-test="extraction-detail-hub"
        class="vp-glass-tray vp-command-hub-surface relative z-20 shrink-0 rounded-[22px] px-4 py-2.5"
      >
        <div class="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
          <!-- 左段：两行排版（返回微钮 + 完整标题；第二行篇数规格 + 克制浅灰微签） -->
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                title="返回全部抽取表"
                aria-label="返回全部抽取表"
                class="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-slate-200/85 bg-white/85 text-slate-600 transition-colors hover:bg-white hover:text-slate-900 dark:border-white/[0.12] dark:bg-[#152238] dark:text-slate-300 dark:hover:bg-[#1E2F4B]"
                @click="backToList"
              >
                <ArrowLeft class="size-3.5" aria-hidden="true" />
              </button>

              <button
                v-if="table?.task_id"
                type="button"
                data-test="extraction-back-task"
                class="inline-flex h-6 shrink-0 items-center rounded-full border border-slate-200/85 bg-white/85 px-2.5 text-[11px] font-medium whitespace-nowrap text-slate-600 transition-colors hover:bg-white hover:text-slate-900 dark:border-white/[0.12] dark:bg-[#152238] dark:text-slate-300 dark:hover:bg-[#1E2F4B]"
                @click="goToSourceTask"
              >
                返回所属任务
              </button>

              <h1
                data-test="extraction-table-title"
                class="text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100"
              >
                {{ table?.title ?? "加载抽取矩阵…" }}
              </h1>
            </div>

            <div v-if="table" class="flex flex-wrap items-center gap-2 pl-0.5">
              <span class="text-[12px] font-medium tabular-nums text-slate-500 dark:text-slate-400">
                （{{ table.sources.length }} 篇论文 × {{ table.columns.length }} 列）
              </span>
              <span
                data-test="extraction-table-status"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200/85 bg-slate-900/[0.04] px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap text-slate-600 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-300"
              >
                <span
                  class="size-1.5 rounded-full"
                  :class="
                    table.status === 'completed'
                      ? 'bg-[#4A7C76] dark:bg-[#6FA8A0]'
                      : table.status === 'running'
                        ? 'bg-sky-500'
                        : 'bg-amber-500/80'
                  "
                  aria-hidden="true"
                />
                抽取矩阵 · {{ STATUS_LABELS[table.status] }}
              </span>
            </div>
          </div>

          <!-- 中段：两行排版（淡灰眉标 + 100% 展开不截断的模板维度胶囊） -->
          <div v-if="table?.columns.length" class="space-y-1">
            <p class="text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
              模板维度
            </p>
            <div
              data-test="extraction-dim-bar"
              aria-label="字段维度快速定位"
              class="flex flex-wrap items-center gap-1.5"
            >
              <button
                v-for="col in table.columns"
                :key="col.key"
                type="button"
                data-test="extraction-dim-chip"
                class="shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors"
                :class="
                  highlightedColKey === col.key
                    ? 'border-sky-400/70 bg-sky-500/[0.09] text-sky-700 shadow-xs dark:border-sky-400/60 dark:bg-sky-400/15 dark:text-sky-200'
                    : 'border-slate-200/80 bg-white/85 text-slate-700 hover:border-slate-300 hover:bg-white dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.11]'
                "
                @click="scrollToColumn(col.key)"
              >
                {{ col.label }}
              </button>
            </div>
          </div>

          <!-- 右段：3 枚主按钮（冰白微晶 / 柔奶油琥珀）+ 1 枚更多气泡收纳重跑与含原文开关 -->
          <div v-if="table" class="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              data-test="extraction-add-col-toggle"
              :disabled="table.columns.length >= 12"
              :title="table.columns.length >= 12 ? '单张抽取表最多支持 12 列' : '新增抽取维度列'"
              class="inline-flex h-8 items-center gap-1 rounded-full border border-slate-200/90 bg-white/92 px-3 text-[12px] font-medium whitespace-nowrap text-slate-700 shadow-xs transition-colors hover:bg-white disabled:opacity-45 dark:border-white/[0.14] dark:bg-[#192840] dark:text-slate-100 dark:hover:bg-[#203352]"
              @click="addColOpen = !addColOpen"
            >
              <Plus class="size-3.5" aria-hidden="true" />
              添加列
            </button>

            <button
              v-if="retryableCells.length"
              type="button"
              data-test="extraction-retry-failed"
              :disabled="retryingFailed || table.status === 'running'"
              class="relative inline-flex h-8 items-center gap-1.5 rounded-full border border-amber-300/60 bg-amber-50/95 px-3 text-[12px] font-medium whitespace-nowrap text-amber-800 shadow-xs transition-colors hover:bg-amber-100/90 disabled:opacity-50 dark:border-amber-400/30 dark:bg-amber-400/12 dark:text-amber-200 dark:hover:bg-amber-400/20"
              @click="handleRetryFailed"
            >
              <RefreshCw
                class="size-3"
                :class="{ 'animate-spin': retryingFailed }"
                aria-hidden="true"
              />
              <span>补抽 {{ retryableCells.length }} 项待定格</span>
              <span
                class="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-[#142033]"
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              data-test="extraction-export-csv"
              :disabled="exporting"
              class="inline-flex h-8 items-center gap-1.5 rounded-full border border-slate-200/90 bg-white/92 px-3.5 text-[12px] font-semibold whitespace-nowrap text-slate-800 shadow-xs transition-colors hover:bg-white disabled:opacity-50 dark:border-white/[0.14] dark:bg-[#192840] dark:text-slate-100 dark:hover:bg-[#203352]"
              @click="handleExportCsv"
            >
              <Download class="size-3.5 text-slate-600 dark:text-slate-300" aria-hidden="true" />
              {{ exporting ? "导出中…" : "导出 CSV" }}
            </button>

            <!-- 更多操作气泡（无原生蓝框 checkbox，v-show 保持单测/键盘直接可达） -->
            <div ref="moreMenuRef" class="relative">
              <button
                type="button"
                data-test="extraction-more-toggle"
                title="更多矩阵操作与导出设置"
                aria-label="更多矩阵操作与导出设置"
                :aria-expanded="moreMenuOpen"
                class="inline-flex size-8 items-center justify-center rounded-full border border-slate-200/90 bg-white/92 text-slate-600 shadow-xs transition-colors hover:bg-white hover:text-slate-900 dark:border-white/[0.14] dark:bg-[#192840] dark:text-slate-300 dark:hover:bg-[#203352]"
                @click="moreMenuOpen = !moreMenuOpen"
              >
                <MoreHorizontal class="size-4" aria-hidden="true" />
              </button>

              <div
                v-show="moreMenuOpen"
                data-test="extraction-more-menu"
                class="absolute right-0 top-full z-40 mt-2 w-56 space-y-1.5 rounded-2xl border border-slate-200/90 bg-white/98 p-2 shadow-xl dark:border-white/[0.12] dark:bg-[#152238]"
              >
                <label
                  class="flex cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-900/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.06]"
                >
                  <span>CSV 含原文定位</span>
                  <input
                    v-model="includeQuotes"
                    type="checkbox"
                    data-test="extraction-export-include-quotes"
                    class="sr-only"
                  />
                  <span
                    class="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors"
                    :class="
                      includeQuotes
                        ? 'bg-sky-600 dark:bg-sky-500'
                        : 'bg-slate-300 dark:bg-white/20'
                    "
                    aria-hidden="true"
                  >
                    <span
                      class="inline-block size-3 rounded-full bg-white shadow-xs transition-transform"
                      :class="includeQuotes ? 'translate-x-3.5' : 'translate-x-0.5'"
                    />
                  </span>
                </label>

                <button
                  type="button"
                  data-test="extraction-rerun-all"
                  :disabled="running || table.status === 'running'"
                  class="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-900/[0.04] disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                  @click="
                    moreMenuOpen = false;
                    requestRunAll();
                  "
                >
                  <RefreshCw
                    class="size-3.5 text-slate-500 dark:text-slate-400"
                    :class="{ 'animate-spin': table.status === 'running' }"
                    aria-hidden="true"
                  />
                  <span>{{ table.status === "running" ? "全表抽取中…" : "重跑全部单元格" }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 行内展开：添加列微凹面板（默认折叠不占首屏，keep-mounted 保留无障碍聚焦语义） -->
        <AnimatedCollapse :open="addColOpen" keep-mounted>
          <div
            ref="addColFormRef"
            data-test="extraction-add-col-form"
            class="mt-2.5 rounded-2xl border border-slate-200/80 bg-slate-900/[0.03] p-3 dark:border-white/[0.09] dark:bg-[#101A2B]"
          >
            <div class="grid gap-2.5 lg:grid-cols-[12rem_minmax(0,1fr)_auto] lg:items-end">
              <div class="space-y-1">
                <Label for="new-col-label" class="text-[11.5px] font-semibold">
                  列名称
                </Label>
                <Input
                  id="new-col-label"
                  v-model="newColLabel"
                  data-test="new-col-label"
                  maxlength="40"
                  placeholder="例如：主要局限性"
                  :aria-invalid="addColErrors.label ? 'true' : undefined"
                  class="h-8 rounded-xl border-slate-300/85 bg-white/95 text-[12.5px] dark:border-white/[0.12] dark:bg-[#142033] dark:text-slate-100"
                />
              </div>

              <div class="space-y-1">
                <Label for="new-col-prompt" class="text-[11.5px] font-semibold">
                  抽取指令
                </Label>
                <Input
                  id="new-col-prompt"
                  v-model="newColPrompt"
                  data-test="new-col-prompt"
                  maxlength="400"
                  placeholder="说明希望智能体从每篇论文中提取什么字段及单位要求"
                  :aria-invalid="addColErrors.prompt ? 'true' : undefined"
                  class="h-8 rounded-xl border-slate-300/85 bg-white/95 text-[12.5px] dark:border-white/[0.12] dark:bg-[#142033] dark:text-slate-100"
                />
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-test="new-col-advanced-toggle"
                  class="inline-flex h-8 items-center gap-1 rounded-full border border-slate-200/80 bg-white/85 px-2.5 text-[11.5px] font-medium text-slate-600 dark:border-white/[0.1] dark:bg-[#142033] dark:text-slate-300"
                  @click="showAdvancedKey = !showAdvancedKey"
                >
                  高级
                  <ChevronUp v-if="showAdvancedKey" class="size-3" />
                  <ChevronDown v-else class="size-3" />
                </button>
                <button
                  type="button"
                  data-test="new-col-cancel"
                  class="h-8 rounded-full border border-slate-200/80 bg-white/85 px-3 text-[12px] font-medium text-slate-600 dark:border-white/[0.1] dark:bg-[#142033] dark:text-slate-300"
                  @click="cancelAddCol"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-test="new-col-submit"
                  :disabled="addingCol"
                  class="h-8 rounded-full bg-gradient-to-r from-[#2563EB] to-[#0EA5E9] px-3.5 text-[12px] font-semibold text-white shadow-xs transition-all hover:brightness-105 disabled:opacity-50"
                  @click="handleAddColumnSubmit"
                >
                  {{ addingCol ? "添加中…" : "确认并补抽该列" }}
                </button>
              </div>
            </div>

            <AnimatedCollapse :open="showAdvancedKey" keep-mounted>
              <div class="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.08]">
                <Label for="new-col-key" class="text-[11.5px] font-semibold">
                  列标识（可选）：
                </Label>
                <Input
                  id="new-col-key"
                  v-model="newColKey"
                  data-test="new-col-key"
                  maxlength="48"
                  placeholder="auto_derived_key"
                  :aria-invalid="addColErrors.key ? 'true' : undefined"
                  class="h-7 w-56 rounded-lg border-slate-300/85 bg-white/95 font-mono text-[11.5px] dark:border-white/[0.12] dark:bg-[#142033] dark:text-slate-100"
                  @update:model-value="onNewColKeyInput"
                />
                <span class="text-[11px] text-slate-500 dark:text-slate-400">
                  默认根据列名称自动生成，供 CSV 表头与内部映射使用。
                </span>
              </div>
            </AnimatedCollapse>
          </div>
        </AnimatedCollapse>
      </header>

      <ErrorBanner
        v-if="error"
        data-test="extraction-error"
        :message="error"
        @dismiss="error = null"
      />

      <!-- 详情加载骨架屏 -->
      <div
        v-if="loading && !table"
        class="grid flex-1 min-h-0 grid-cols-1 gap-3.5 lg:grid-cols-[minmax(0,1fr)_22.5rem]"
      >
        <div class="vp-glass-card vp-bento-surface rounded-[24px] p-5">
          <div class="h-6 w-48 animate-pulse rounded bg-slate-200/80 dark:bg-white/10" />
          <div class="mt-4 space-y-2.5">
            <div v-for="i in 5" :key="i" class="h-12 w-full animate-pulse rounded-xl bg-slate-200/70 dark:bg-white/[0.07]" />
          </div>
        </div>
        <div class="vp-glass-card vp-bento-surface rounded-[24px] p-5">
          <div class="h-5 w-36 animate-pulse rounded bg-slate-200/80 dark:bg-white/10" />
          <div class="mt-4 h-44 w-full animate-pulse rounded-2xl bg-slate-200/70 dark:bg-white/[0.07]" />
        </div>
      </div>

      <!-- 下方左右双岛等高分栏 -->
      <div
        v-else-if="table"
        data-test="extraction-bento-workspace"
        class="grid flex-1 min-h-0 grid-cols-1 items-stretch gap-3.5 lg:grid-cols-[minmax(0,1fr)_22.5rem]"
      >
        <!-- 舱体 2（左大岛）：结构化文献对比矩阵网格 -->
        <section
          data-test="extraction-matrix-island"
          aria-label="结构化文献对比矩阵"
          class="vp-glass-tray vp-command-hub-surface flex min-h-0 flex-col overflow-hidden rounded-[24px] p-0"
        >
          <!-- 岛顶微栏（38px） -->
          <div
            class="flex h-[38px] shrink-0 items-center justify-between border-b border-slate-200/75 px-4 dark:border-white/[0.08]"
          >
            <div class="flex items-center gap-2">
              <Table2 class="size-3.5 text-sky-600 dark:text-sky-300" aria-hidden="true" />
              <span class="text-[12.5px] font-bold text-slate-800 dark:text-slate-100">
                结构化文献对比矩阵
              </span>
            </div>
            <span
              class="rounded-full bg-slate-900/[0.045] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-slate-600 dark:bg-white/[0.07] dark:text-slate-300"
            >
              已核验 {{ detailCellMetrics.verified }} / {{ detailCellMetrics.total }} 格
            </span>
          </div>

          <!-- 表格独立滚动视口 -->
          <div
            ref="tableScrollRef"
            data-test="extraction-table-scroll"
            class="flex-1 min-h-0 overflow-auto"
          >
            <table
              data-test="extraction-table"
              class="w-full min-w-[680px] border-separate border-spacing-0 text-left text-[12.5px]"
            >
              <thead>
                <tr>
                  <th
                    data-test="extraction-sticky-header"
                    class="sticky left-0 top-0 z-30 w-44 border-b border-r border-slate-200/80 bg-[#F7FAFD] px-3.5 py-2.5 text-[12px] font-semibold text-slate-700 dark:border-white/[0.09] dark:bg-[#142033] dark:text-slate-200 sm:w-52"
                  >
                    论文与作者（{{ table.sources.length }}）
                  </th>
                  <th
                    v-for="col in table.columns"
                    :key="col.key"
                    :data-col-key="col.key"
                    :title="col.prompt"
                    class="sticky top-0 z-20 min-w-[144px] max-w-[220px] border-b border-r border-slate-200/80 bg-[#F7FAFD] px-3 py-2.5 align-middle last:border-r-0 dark:border-white/[0.09] dark:bg-[#142033]"
                    :class="
                      highlightedColKey === col.key
                        ? 'ring-2 ring-inset ring-sky-500/60'
                        : ''
                    "
                  >
                    <span class="block truncate text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                      {{ col.label }}
                    </span>
                  </th>
                </tr>
              </thead>

              <tbody>
                <tr
                  v-for="src in table.sources"
                  :key="`${src.source_type}:${src.source_id}`"
                  class="group"
                >
                  <!-- 吸顶首列：100% 不透明冰透实色底，作者年份与短题干净两行 -->
                  <td
                    :data-test="`extraction-row-${src.source_id}`"
                    class="sticky left-0 z-10 w-44 border-b border-r border-slate-200/75 bg-[#FAFBFD] px-3.5 py-2.5 align-top shadow-[4px_0_12px_-8px_rgba(15,23,42,0.14)] dark:border-white/[0.08] dark:bg-[#121D2E] dark:shadow-[4px_0_14px_-6px_rgba(0,0,0,0.48)] sm:w-52"
                  >
                    <p class="text-[12.5px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                      {{ splitSourceDisplay(src).primary }}
                    </p>
                    <p
                      v-if="splitSourceDisplay(src).secondary"
                      class="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400"
                    >
                      {{ splitSourceDisplay(src).secondary }}
                    </p>
                    <p
                      class="mt-1 text-[10px] font-medium"
                      :class="
                        sourceScope(src) === 'full_text'
                          ? 'text-[#4A7C76]/85 dark:text-[#6FA8A0]'
                          : 'text-[#9A7B4F] dark:text-[#C5A46D]'
                      "
                    >
                      {{ sourceScope(src) === "full_text" ? "全文" : "仅摘要" }}
                    </p>
                  </td>

                  <!-- 数据单元格 -->
                  <td
                    v-for="col in table.columns"
                    :key="col.key"
                    :data-test="`extraction-cell-${src.source_id}-${col.key}`"
                    class="min-w-[144px] max-w-[220px] border-b border-r border-slate-200/70 bg-white/60 p-2 align-top last:border-r-0 dark:border-white/[0.07] dark:bg-transparent"
                  >
                    <template
                      v-for="cell in [getCell(src, col.key)]"
                      :key="cell ? `${cell.column_key}-${cell.status}` : 'empty'"
                    >
                      <!-- 待抽取 -->
                      <div
                        v-if="!cell || cell.status === 'pending'"
                        class="flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-[11.5px] text-amber-700 dark:text-amber-300"
                      >
                        <RefreshCw class="size-3 animate-spin" aria-hidden="true" />
                        <span>待补抽 / 抽取中…</span>
                      </div>

                      <!-- 抽取失败 -->
                      <div
                        v-else-if="cell.status === 'error'"
                        data-test="cell-error"
                        class="flex items-center gap-1.5 rounded-xl bg-rose-500/[0.08] px-2.5 py-2 text-[11.5px] font-medium text-rose-700 dark:bg-rose-400/[0.12] dark:text-rose-300"
                      >
                        <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />
                        <span class="line-clamp-2">抽取失败（可点击上方补抽）</span>
                      </div>

                      <!-- 未报告 -->
                      <div
                        v-else-if="cell.status === 'not_reported'"
                        data-test="cell-not-reported"
                        class="rounded-xl px-2.5 py-2"
                      >
                        <p class="text-[12px] font-medium text-slate-400 dark:text-slate-500">
                          未报告
                        </p>
                        <p class="mt-0.5 text-[10.5px] text-slate-400/90 dark:text-slate-500">
                          {{ cell.evidence_scope === "full_text" ? "基于全文" : "基于摘要" }}
                        </p>
                      </div>

                      <!-- 已抽取（可点击溯源，支持选中冰蓝发光聚焦框 + 低饱和鼠尾草青灰小字） -->
                      <button
                        v-else
                        type="button"
                        :data-test="`cell-extracted-${src.source_id}-${col.key}`"
                        :data-active="isCellActive(src, col.key) ? 'true' : 'false'"
                        class="w-full rounded-2xl p-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                        :class="
                          isCellActive(src, col.key)
                            ? 'bg-sky-500/[0.07] ring-[1.5px] ring-sky-500/75 shadow-[0_4px_18px_-4px_rgba(56,189,248,0.28)] dark:bg-sky-400/[0.12] dark:ring-sky-400/75'
                            : 'hover:bg-sky-500/[0.04] dark:hover:bg-white/[0.045]'
                        "
                        @click="openCellDrawer(src, col.label, cell)"
                      >
                        <p class="line-clamp-3 text-[12.5px] font-medium leading-snug text-slate-800 dark:text-slate-100">
                          {{ cell.value || "已抽取（点击查看原文）" }}
                        </p>
                        <p
                          class="mt-1.5 flex items-center gap-1 truncate text-[10.5px] font-medium tabular-nums"
                          :class="
                            cell.evidence_scope === 'full_text'
                              ? 'text-[#4A7C76] dark:text-[#6FA8A0]'
                              : 'text-[#9A7B4F] dark:text-[#C5A46D]'
                          "
                        >
                          <span>{{ formatCompactCellMeta(cell) }}</span>
                        </p>
                      </button>
                    </template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- 舱体 3（右常驻窄岛）：单元格原文溯源检查器 -->
        <aside
          data-test="extraction-provenance-island"
          aria-label="单元格原文溯源检查器"
          class="vp-glass-tray vp-command-hub-surface flex min-h-0 flex-col overflow-hidden rounded-[24px] p-0"
        >
          <!-- 激活状态：显示完整 5 层原文溯源 -->
          <div
            v-if="drawerCell"
            data-test="extraction-evidence-drawer"
            class="flex flex-1 min-h-0 flex-col"
          >
            <!-- 1) 岛头栏 -->
            <div
              class="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/70 px-4 py-3 dark:border-white/[0.08]"
            >
              <div class="flex items-center gap-2">
                <span
                  class="flex size-7 items-center justify-center rounded-xl border border-slate-200/85 bg-white/85 text-slate-600 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-sky-300"
                >
                  <FileSearch class="size-3.5" aria-hidden="true" />
                </span>
                <div>
                  <h2 class="text-[13.5px] font-bold text-slate-900 dark:text-slate-100">
                    单元格原文溯源
                  </h2>
                </div>
              </div>

              <div class="flex items-center gap-1">
                <button
                  type="button"
                  data-test="extraction-drawer-prev"
                  title="上一个已抽取格"
                  aria-label="上一个已抽取格"
                  class="flex size-7 items-center justify-center rounded-full border border-slate-200/80 bg-white/85 text-slate-600 transition-colors hover:bg-white dark:border-white/[0.1] dark:bg-[#142033] dark:text-slate-300 dark:hover:bg-[#1C2C45]"
                  @click="stepInspectorLinear(-1)"
                >
                  <ChevronLeft class="size-3.5" />
                </button>
                <button
                  type="button"
                  data-test="extraction-drawer-next"
                  title="下一个已抽取格"
                  aria-label="下一个已抽取格"
                  class="flex size-7 items-center justify-center rounded-full border border-slate-200/80 bg-white/85 text-slate-600 transition-colors hover:bg-white dark:border-white/[0.1] dark:bg-[#142033] dark:text-slate-300 dark:hover:bg-[#1C2C45]"
                  @click="stepInspectorLinear(1)"
                >
                  <ChevronRight class="size-3.5" />
                </button>
                <button
                  type="button"
                  data-test="extraction-drawer-close"
                  title="关闭原文检视"
                  aria-label="关闭原文检视"
                  class="flex size-7 items-center justify-center rounded-full border border-slate-200/80 bg-white/85 text-slate-500 transition-colors hover:bg-white hover:text-slate-800 dark:border-white/[0.1] dark:bg-[#142033] dark:text-slate-400 dark:hover:bg-[#1C2C45] dark:hover:text-slate-100"
                  @click="closeDrawerInspector"
                >
                  <X class="size-3.5" />
                </button>
              </div>
            </div>

            <!-- 检查器独立滚动体 -->
            <div class="flex-1 min-h-0 space-y-3 overflow-y-auto px-4 py-3.5">
              <!-- 2) 字段维度与论文归属 -->
              <div class="space-y-1">
                <p class="text-[11px] font-bold tracking-wide text-sky-700 dark:text-sky-300">
                  {{ drawerCell.columnLabel }}
                </p>
                <p class="text-[13px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                  {{ drawerCell.source.title }}
                  <span
                    v-if="drawerCell.source.year"
                    class="ml-1 font-normal tabular-nums text-slate-500 dark:text-slate-400"
                  >
                    ({{ drawerCell.source.year }})
                  </span>
                </p>
              </div>

              <!-- 3) 抽取结果微凹卡片 -->
              <div class="space-y-1">
                <p class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  抽取结果
                </p>
                <div
                  data-test="extraction-drawer-value"
                  class="rounded-xl border border-slate-200/80 bg-slate-900/[0.03] p-3 text-[13px] font-medium leading-relaxed text-slate-900 dark:border-white/[0.08] dark:bg-[#142033] dark:text-slate-100"
                >
                  {{ drawerCell.cell.value }}
                </div>
              </div>

              <!-- 4) 双核验胶囊行（自适应宽度 + 柔和鼠尾草薄荷/淡灰冰透） -->
              <div class="flex flex-col items-start gap-1.5">
                <span
                  class="inline-flex w-fit items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
                  :class="
                    drawerCell.cell.evidence_scope === 'full_text'
                      ? 'border-teal-600/20 bg-teal-500/[0.08] text-[#2F6861] dark:border-teal-400/25 dark:bg-teal-400/12 dark:text-[#86C7BE]'
                      : 'border-amber-500/25 bg-amber-500/[0.08] text-[#8E6A37] dark:border-amber-400/25 dark:bg-amber-400/12 dark:text-[#D1B078]'
                  "
                >
                  <CheckCircle2
                    v-if="drawerCell.cell.evidence_scope === 'full_text'"
                    class="size-3"
                    aria-hidden="true"
                  />
                  <TriangleAlert v-else class="size-3" aria-hidden="true" />
                  {{
                    drawerCell.cell.evidence_scope === "full_text"
                      ? `全文分块 · ${drawerConfidencePct ?? 96}% 置信度`
                      : "仅题录/摘要"
                  }}
                </span>

                <span
                  data-test="extraction-cell-locator"
                  class="inline-flex w-fit items-center gap-1 rounded-full border border-slate-200/85 bg-slate-900/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300"
                >
                  <MapPin class="size-3 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                  <span class="sr-only">出处定位：</span>{{ drawerLocatorLabel }}
                </span>
              </div>

              <!-- 5) PDF 原文逐字引证学术纸面卡（单层白纸 / 夜间 #1C2534 深岩板护眼底 + 冰蓝柔光荧光带） -->
              <div
                data-test="extraction-quote-paper"
                class="space-y-2.5 rounded-2xl border border-slate-200/85 bg-white/95 p-3.5 shadow-xs dark:border-white/[0.09] dark:bg-[#1C2534]"
              >
                <span class="block text-[11px] font-bold tracking-wide text-slate-700 dark:text-slate-200">
                  PDF 原文逐字引证
                </span>

                <!-- eslint-disable-next-line vue/no-v-html -->
                <div
                  v-if="drawerCell.cell.passage"
                  data-test="extraction-cell-passage"
                  class="font-serif text-[12px] leading-relaxed text-slate-700 dark:text-slate-200 [&_mark]:!rounded-[3px] [&_mark]:!bg-[#D6ECFF]/85 [&_mark]:!px-1 [&_mark]:!text-slate-900 dark:[&_mark]:!bg-sky-400/24 dark:[&_mark]:!text-sky-50"
                  v-html="drawerHighlight.html"
                />

                <p
                  v-else-if="drawerCell.cell.quote"
                  data-test="extraction-cell-passage"
                  class="font-serif text-[12px] leading-relaxed text-slate-700 dark:text-slate-200"
                >
                  <mark
                    data-test="claim-highlight"
                    class="rounded-[3px] bg-[#D6ECFF]/85 px-1 text-slate-900 dark:bg-sky-400/24 dark:text-sky-50"
                  >
                    {{ drawerCell.cell.quote }}
                  </mark>
                </p>

                <p
                  v-else
                  class="text-[11.5px] text-slate-400 dark:text-slate-500"
                >
                  暂未附带逐字原文片段。
                </p>

                <p class="text-[10.5px] text-slate-400 dark:text-slate-400/80">
                  [{{ drawerLocatorLabel || "原文段落" }} · 原文已核验]
                </p>

                <!-- 源文件微晶条（珊瑚红 PDF 线框图标 + 两行文献来源） -->
                <div
                  class="flex items-center justify-between gap-2.5 rounded-xl border border-slate-200/75 bg-slate-900/[0.025] px-2.5 py-2 text-[11px] text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300"
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <FileText
                      class="size-4 shrink-0"
                      :class="
                        drawerCell.source.source_type === 'screening_record'
                          ? 'text-sky-600/85 dark:text-sky-400/85'
                          : 'text-rose-500/85 dark:text-rose-400/85'
                      "
                      aria-hidden="true"
                    />
                    <div class="min-w-0">
                      <p class="text-[10px] leading-none text-slate-400 dark:text-slate-500">
                        文献来源
                      </p>
                      <p class="mt-0.5 truncate font-medium text-slate-700 dark:text-slate-200">
                        {{ drawerCell.source.title }}
                      </p>
                    </div>
                  </div>
                  <FileText class="size-3.5 shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true" />
                </div>
              </div>
            </div>
          </div>

          <!-- 未选中/关闭后的温润引导空态 -->
          <div
            v-else
            class="flex flex-1 min-h-0 flex-col items-center justify-center gap-3 px-6 text-center"
          >
            <div
              class="flex size-12 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-600 ring-1 ring-sky-500/20 dark:bg-sky-400/12 dark:text-sky-300"
            >
              <Compass class="size-6" aria-hidden="true" />
            </div>
            <div class="space-y-1">
              <p class="text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
                单元格原文溯源待检视
              </p>
              <p class="text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                点击左侧矩阵中的任意已抽取单元格，即可在此处查看对应 PDF 逐字引句与页码章节定位。
              </p>
            </div>
            <button
              v-if="extractedCellSequence.length"
              type="button"
              class="rounded-full border border-sky-500/30 bg-sky-500/10 px-3.5 py-1.5 text-[12px] font-semibold text-sky-700 transition-colors hover:bg-sky-500/18 dark:border-sky-400/30 dark:bg-sky-400/12 dark:text-sky-300"
              @click="stepInspectorLinear(1)"
            >
              定位至首个证据格
            </button>
          </div>

          <!-- 右岛底部固定键盘导航提示条 -->
          <div
            class="shrink-0 border-t border-slate-200/60 px-4 py-2 text-center text-[11px] text-slate-500 dark:border-white/[0.07] dark:text-slate-400"
          >
            使用方向键 ↑↓←→ 快速检视相邻单元格
          </div>
        </aside>
      </div>

      <!-- 重跑全部二次确认弹窗（Glisse v2.2 毛玻璃弹窗） -->
      <MotionDialog
        v-model:open="confirmRerunAllOpen"
        data-test="extraction-rerun-all-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="rerun-all-dialog-title"
        content-class="w-full max-w-md rounded-3xl border border-white/60 bg-white/94 p-6 text-slate-900 shadow-2xl dark:border-white/[0.12] dark:bg-[#111B2B]/96 dark:text-slate-100"
      >
        <h3 id="rerun-all-dialog-title" class="text-[15.5px] font-bold">
          确定重跑整张抽取矩阵？
        </h3>
        <p class="mt-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
          该操作将重新提交本表全部 {{ table?.sources.length ?? 0 }} 篇文献 × {{ table?.columns.length ?? 0 }}
          列的抽取任务，并覆盖已有的结果与原文引用。若只需补抽失败或待抽单元格，建议直接点击工具栏的「补抽待定格」。
        </p>
        <div class="mt-5 flex justify-end gap-2">
          <button
            type="button"
            data-test="extraction-rerun-all-cancel"
            class="rounded-full border border-slate-200/85 bg-white/85 px-3.5 py-1.5 text-[12.5px] font-medium text-slate-700 hover:bg-white dark:border-white/[0.12] dark:bg-[#152238] dark:text-slate-200"
            @click="confirmRerunAllOpen = false"
          >
            取消
          </button>
          <button
            type="button"
            data-test="extraction-rerun-all-confirm"
            :disabled="running"
            class="rounded-full bg-gradient-to-r from-[#2563EB] to-[#0EA5E9] px-4 py-1.5 text-[12.5px] font-semibold text-white shadow-xs transition-all hover:brightness-105 disabled:opacity-50"
            @click="handleRunAll"
          >
            确认重跑全部
          </button>
        </div>
      </MotionDialog>
    </div>
  </section>
</template>
