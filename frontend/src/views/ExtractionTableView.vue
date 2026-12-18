<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { useReducedMotion } from "motion-v";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  FileSearch,
  Loader2,
  Plus,
  Quote,
  RefreshCw,
  Table2,
  X,
} from "lucide-vue-next";

import DeleteIconButton from "@/components/common/DeleteIconButton.vue";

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
import PageHeader from "@/components/common/PageHeader.vue";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import MotionDrawer from "@/components/ui/drawer/MotionDrawer.vue";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { getExtractionTemplates } from "@/config/extraction-presets";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import { highlightQuote } from "@/utils/claim-highlight";
import { formatEvidenceLocator } from "@/utils/claim-verdict";
import { deriveExtractionKey } from "@/utils/extraction-key";
import { formatDateTime } from "@/utils/task-status";

const props = defineProps<{
  tableId?: string;
}>();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const router = inject(routerKey, null);
const reducedMotion = useReducedMotion();
const extractionTemplates = computed(() => getExtractionTemplates());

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

// 列表页新建抽取表（issue #77）：此前列表页没有建表入口，只能先去知识库或 PRISMA
const createOpen = ref(false);
const createTitle = ref("");
const createTemplateId = ref<string>(extractionTemplates.value[0]!.id);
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
  () =>
    extractionTemplates.value.find((tpl) => tpl.id === createTemplateId.value) ??
    extractionTemplates.value[0],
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

// 原文溯源抽屉
interface ActiveCellContext {
  source: ExtractionSourceOut;
  columnLabel: string;
  cell: ExtractionCellOut;
}
const drawerCell = ref<ActiveCellContext | null>(null);

watch(addColOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    addColFormRef.value?.querySelector<HTMLInputElement>('[data-test="new-col-label"]')?.focus?.();
  });
});

const statusLabels = computed<Record<ExtractionTableStatus, string>>(() => ({
  draft: t("research.extraction.statuses.draft"),
  running: t("research.extraction.statuses.running"),
  completed: t("research.extraction.statuses.completed"),
  failed: t("research.extraction.statuses.failed"),
}));

const STATUS_VARIANTS: Record<ExtractionTableStatus, NonNullable<BadgeVariants["variant"]>> = {
  draft: "muted",
  running: "warning",
  completed: "success",
  failed: "destructive",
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

async function loadList() {
  loading.value = true;
  error.value = null;
  stopPolling();
  try {
    tables.value = await listExtractionTables();
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.loadListFailed");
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
    ensurePolling();
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.loadDetailFailed");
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

// ===== 列表页新建抽取表（issue #77） =====
async function toggleCreateForm() {
  createOpen.value = !createOpen.value;
  createError.value = null;
  if (!createOpen.value || knowledgeDocs.value.length || knowledgeLoading.value) return;
  knowledgeLoading.value = true;
  try {
    knowledgeDocs.value = (await knowledgeApi.list()).documents;
  } catch (err) {
    createError.value = (err as Error).message || t("research.extraction.loadDocsFailed");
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
    createError.value = t("research.extraction.createTitleRequired");
    return;
  }
  if (!createDocIds.value.length) {
    createError.value = t("research.extraction.createDocsRequired");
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
    toastSuccess(
      createAutoRun.value
        ? t("research.extraction.createAutoRunToast")
        : t("research.extraction.createDraftToast"),
    );
    createOpen.value = false;
    createTitle.value = "";
    createDocIds.value = [];
    await loadList();
    openTable(created.id);
  } catch (err) {
    createError.value = (err as Error).message || t("research.extraction.createFailed");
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
      const msg = (err as Error).message || t("research.extraction.deleteFailed");
      error.value = msg;
      toastError(msg);
    },
  });

  toastInfo(t("research.extraction.deletedToast", { title: item.title }), {
    duration: 5000,
    action: {
      label: t("research.screening.undo"),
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
    ensurePolling();
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.rerunFailed");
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
    ensurePolling();
    toastSuccess(t("research.extraction.retryDispatchedToast", { count: retryableCells.value.length }));
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.retryFailed");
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
      error.value = t("research.extraction.colLabelPromptRequired");
    } else {
      error.value = t("research.extraction.colKeyInvalid");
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
      ensurePolling();
      toastSuccess(t("research.extraction.colAddedToast"));
    } catch (runErr) {
      const detail = (runErr as Error).message;
      error.value = detail
        ? t("research.extraction.colAutoRunFailedWithDetail", { label, detail })
        : t("research.extraction.colAutoRunFailed", { label });
    }
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.addColFailed");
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
    toastSuccess(t("research.extraction.exportCsvToast"));
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.exportCsvFailed");
  } finally {
    exporting.value = false;
  }
}

function openCellDrawer(source: ExtractionSourceOut, columnLabel: string, cell: ExtractionCellOut) {
  if (cell.status !== "extracted") return;
  drawerCell.value = { source, columnLabel, cell };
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
  }
  if (activeTableId.value) {
    void loadDetail(activeTableId.value);
  } else {
    void loadList();
  }
});

onBeforeUnmount(() => {
  stopPolling();
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onDrawerArrowKeydown);
  }
});
</script>

<template>
  <section>
    <!-- 列表模式（/extractions） -->
    <template v-if="!activeTableId">
      <PageHeader
        :eyebrow="t('research.extraction.eyebrow')"
        :title="t('research.extraction.pageTitle')"
        :description="t('research.extraction.pageDescription')"
      >
        <Button data-test="extraction-create-open" @click="toggleCreateForm">
          <Plus :size="14" aria-hidden="true" />
          <span>{{ t("research.extraction.newTable") }}</span>
        </Button>
      </PageHeader>

      <ErrorBanner :message="error" testid="extraction-error" @dismiss="error = null" />

      <!-- 列表页建表（issue #77）：选择字段模板 + 已就绪知识库文档，创建后直接进入详情抽取 -->
      <AnimatedCollapse :open="createOpen">
        <div
          class="mb-4 space-y-3 rounded-lg border border-border bg-muted/30 p-3.5"
          data-test="extraction-create-form"
        >
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="space-y-1.5">
              <Label for="extraction-create-title" class="text-xs text-muted-foreground">
                {{ t("research.extraction.createTitleLabel") }}
              </Label>
              <Input
                id="extraction-create-title"
                v-model="createTitle"
                data-test="extraction-create-title"
                :placeholder="t('research.extraction.createTitlePlaceholder')"
                class="h-8 text-xs"
              />
            </div>
            <div class="space-y-1.5">
              <Label class="text-xs text-muted-foreground">{{ t("research.extraction.templateLabel") }}</Label>
              <div class="flex flex-wrap gap-1.5" role="group" :aria-label="t('research.extraction.templateLabel')">
                <Button
                  v-for="tpl in extractionTemplates"
                  :key="tpl.id"
                  type="button"
                  size="sm"
                  :variant="createTemplateId === tpl.id ? 'default' : 'outline'"
                  :data-test="`extraction-template-${tpl.id}`"
                  :aria-pressed="createTemplateId === tpl.id"
                  @click="createTemplateId = tpl.id"
                >
                  {{ tpl.label }}
                </Button>
              </div>
            </div>
          </div>

          <div class="space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <Label class="text-xs text-muted-foreground">{{ t("research.extraction.sourcesLabel") }}</Label>
              <button
                v-if="readyDocs.length"
                type="button"
                class="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                data-test="extraction-create-select-all"
                @click="toggleAllCreateDocs"
              >
                {{ t("research.extraction.selectAll") }}
              </button>
            </div>
            <p v-if="knowledgeLoading" class="text-xs text-muted-foreground">
              {{ t("research.extraction.loadingDocs") }}
            </p>
            <p
              v-else-if="!readyDocs.length"
              class="text-xs text-muted-foreground"
              data-test="extraction-create-no-docs"
            >
              {{ t("research.extraction.noReadyDocs") }}
            </p>
            <div v-else class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
              <button
                v-for="doc in readyDocs"
                :key="doc.id"
                type="button"
                class="max-w-full truncate rounded-md border px-2.5 py-1 text-xs transition-colors"
                :class="
                  createDocIds.includes(doc.id)
                    ? 'border-primary/40 bg-primary/10 text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                "
                :data-test="`extraction-create-doc-${doc.id}`"
                :aria-pressed="createDocIds.includes(doc.id)"
                @click="toggleCreateDoc(doc.id)"
              >
                {{ doc.title }}
              </button>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                v-model="createAutoRun"
                type="checkbox"
                data-test="extraction-create-autorun"
                class="size-3.5 accent-primary"
              />
              {{ t("research.extraction.autoRunCheckbox") }}
            </label>
            <div class="flex items-center gap-1.5">
              <Button
                size="sm"
                :disabled="createSubmitting"
                data-test="extraction-create-submit"
                @click="handleCreateExtraction"
              >
                {{ createSubmitting ? t("research.extraction.creating") : t("research.extraction.createSubmit") }}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-test="extraction-create-cancel"
                @click="closeCreateForm"
              >
                {{ t("common.actions.cancel") }}
              </Button>
            </div>
          </div>
          <p v-if="createError" class="text-xs text-destructive" data-test="extraction-create-error">
            {{ createError }}
          </p>
        </div>
      </AnimatedCollapse>

      <div
        v-if="showSkeleton && !tables.length"
        class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        data-test="extraction-list-skeleton"
      >
        <div
          v-for="i in 3"
          :key="i"
          class="h-36 rounded-lg border border-border bg-card p-4"
        >
          <div class="h-4 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div class="mt-3 h-3 w-1/2 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
          <div class="mt-6 h-7 w-24 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
        </div>
      </div>

      <EmptyState
        v-else-if="loaded && !loading && !tables.length"
        testid="extraction-list-empty"
        :title="t('research.extraction.emptyTitle')"
        :description="t('research.extraction.emptyDesc')"
      >
        <template #icon>
          <Table2 class="mb-1 size-6 text-muted-foreground" aria-hidden="true" />
          <!-- 重跑全部轻确认弹窗：避免已有抽取结果时误触覆盖且消耗额度 -->
      <MotionDialog
        v-model:open="confirmRerunAllOpen"
        :title="t('research.extraction.rerunAllDialogTitle')"
        :aria-label="t('research.extraction.rerunAllDialogTitle')"
        :panel-attrs="{ 'data-test': 'extraction-rerun-all-dialog', class: 'p-4' }"
      >
        <p class="text-sm leading-relaxed text-muted-foreground">
          {{ t("research.extraction.rerunAllDialogBodyPrefix") }}
          <span class="font-medium text-foreground tabular-nums">
            {{
              t("research.extraction.rerunAllDialogCount", {
                sources: table?.sources.length ?? 0,
                columns: table?.columns.length ?? 0,
                cells: (table?.sources.length ?? 0) * (table?.columns.length ?? 0),
              })
            }}
          </span>
          {{ t("research.extraction.rerunAllDialogBodySuffix") }}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-test="extraction-rerun-all-cancel"
            @click="confirmRerunAllOpen = false"
          >
            {{ t("common.actions.cancel") }}
          </Button>
          <Button
            type="button"
            size="sm"
            data-test="extraction-rerun-all-confirm"
            :disabled="running"
            @click="handleRunAll"
          >
            {{ t("research.extraction.rerunAllConfirm") }}
          </Button>
        </div>
      </MotionDialog>
    </template>
      </EmptyState>

      <ul
        v-else-if="tables.length"
        class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        data-test="extraction-table-list"
      >
        <li
          v-for="item in tables"
          :key="item.id"
          :data-test="`extraction-list-item-${item.id}`"
          class="flex flex-col justify-between rounded-lg border border-border bg-card p-4 transition-colors hover:border-foreground/30"
        >
          <div>
            <div class="flex items-start justify-between gap-2">
              <button
                type="button"
                class="min-w-0 text-left text-sm font-semibold text-foreground break-words hover:underline"
                @click="openTable(item.id)"
              >
                {{ item.title }}
              </button>
              <Badge :variant="STATUS_VARIANTS[item.status]" class="shrink-0">
                {{ statusLabels[item.status] }}
              </Badge>
            </div>
            <p class="mt-2 text-xs text-muted-foreground tabular-nums">
              {{ t("research.extraction.cardCounts", { sources: item.source_count, columns: item.column_count }) }}
            </p>
            <div v-if="cellProgress(item).show" class="mt-2 space-y-1">
              <div class="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                <span>
                  {{ t("research.extraction.progressDone", { completed: cellProgress(item).completed, total: cellProgress(item).total }) }}
                </span>
                <span v-if="cellProgress(item).failed > 0" class="text-destructive">
                  {{ t("research.extraction.progressFailed", { failed: cellProgress(item).failed }) }}
                </span>
              </div>
              <div
                class="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                :aria-valuenow="cellProgress(item).completed + cellProgress(item).failed"
                aria-valuemin="0"
                :aria-valuemax="cellProgress(item).total"
                :aria-label="t('research.extraction.progressAria', { title: item.title })"
              >
                <div
                  :data-test="`extraction-progress-bar-${item.id}`"
                  class="h-full w-full origin-left rounded-full bg-primary transition-transform duration-200 ease-out motion-reduce:transition-none"
                  :style="{ transform: `scaleX(${cellProgress(item).ratio})` }"
                />
              </div>
            </div>
            <p class="mt-1.5 text-[11px] text-muted-foreground">
              {{ t("research.extraction.updatedAt", { time: formatDateTime(item.updated_at) }) }}
            </p>
          </div>
          <!-- 移动端操作按钮左对齐，避免卡片右侧删除按钮与全局右下角会话悬浮球重叠（Issue #63） -->
          <div
            data-test="extraction-card-actions"
            class="mt-3 flex items-center justify-start gap-3 border-t border-border pt-2.5 sm:justify-between"
          >
            <Button size="sm" variant="outline" @click="openTable(item.id)">{{ t("research.extraction.openTable") }}</Button>
            <DeleteIconButton
              size="sm"
              :icon-size="14"
              :data-test="`extraction-delete-${item.id}`"
              :aria-label="t('research.extraction.deleteTableAria')"
              :title="t('research.extraction.deleteTableAria')"
              @click="deleteTableWithUndo(item)"
            />
          </div>
        </li>
      </ul>
      <!-- 重跑全部轻确认弹窗：避免已有抽取结果时误触覆盖且消耗额度 -->
      <MotionDialog
        v-model:open="confirmRerunAllOpen"
        :title="t('research.extraction.rerunAllDialogTitle')"
        :aria-label="t('research.extraction.rerunAllDialogTitle')"
        :panel-attrs="{ 'data-test': 'extraction-rerun-all-dialog', class: 'p-4' }"
      >
        <p class="text-sm leading-relaxed text-muted-foreground">
          {{ t("research.extraction.rerunAllDialogBodyPrefix") }}
          <span class="font-medium text-foreground tabular-nums">
            {{
              t("research.extraction.rerunAllDialogCount", {
                sources: table?.sources.length ?? 0,
                columns: table?.columns.length ?? 0,
                cells: (table?.sources.length ?? 0) * (table?.columns.length ?? 0),
              })
            }}
          </span>
          {{ t("research.extraction.rerunAllDialogBodySuffix") }}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-test="extraction-rerun-all-cancel"
            @click="confirmRerunAllOpen = false"
          >
            {{ t("common.actions.cancel") }}
          </Button>
          <Button
            type="button"
            size="sm"
            data-test="extraction-rerun-all-confirm"
            :disabled="running"
            @click="handleRunAll"
          >
            {{ t("research.extraction.rerunAllConfirm") }}
          </Button>
        </div>
      </MotionDialog>
    </template>

    <!-- 详情对比模式（/extractions/:tableId） -->
    <template v-else>
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <Button variant="ghost" size="sm" @click="backToList">
            <ArrowLeft :size="14" aria-hidden="true" />
            {{ t("research.extraction.backToList") }}
          </Button>
          <Button
            v-if="table?.task_id"
            variant="outline"
            size="sm"
            data-test="extraction-back-task"
            @click="goToSourceTask"
          >
            {{ t("research.extraction.backToTask") }}
          </Button>
          <h1 class="text-lg font-semibold text-foreground" data-test="extraction-table-title">
            {{ table?.title || t("research.extraction.loadingTable") }}
          </h1>
          <Badge
            v-if="table"
            :variant="STATUS_VARIANTS[table.status]"
            data-test="extraction-table-status"
          >
            <Loader2
              v-if="table.status === 'running'"
              :size="11"
              class="mr-1 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {{ statusLabels[table.status] }}
          </Badge>
        </div>

        <div v-if="table" class="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            :disabled="table.columns.length >= 12"
            :title="table.columns.length >= 12 ? t('research.extraction.maxColsHint') : undefined"
            data-test="extraction-add-col-toggle"
            @click="addColOpen = !addColOpen"
          >
            <Plus :size="13" aria-hidden="true" />
            {{ addColOpen ? t("research.extraction.collapseAddCol") : t("research.extraction.addCol") }}
          </Button>

          <Button
            v-if="retryableCells.length > 0 && table.status !== 'running'"
            size="sm"
            variant="secondary"
            :disabled="retryingFailed || running"
            data-test="extraction-retry-failed"
            @click="handleRetryFailed"
          >
            <Loader2
              v-if="retryingFailed"
              :size="13"
              class="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <RefreshCw v-else :size="13" aria-hidden="true" />
            {{
              retryingFailed
                ? t("research.extraction.retryingFailed")
                : t("research.extraction.retryFailedBtn", { count: retryableCells.length })
            }}
          </Button>

          <Button
            size="sm"
            variant="outline"
            :disabled="running || retryingFailed || table.status === 'running'"
            data-test="extraction-rerun-all"
            @click="requestRunAll"
          >
            <Loader2
              v-if="running || table.status === 'running'"
              :size="13"
              class="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <RefreshCw v-else :size="13" aria-hidden="true" />
            {{
              running || table.status === "running"
                ? t("research.extraction.extractingBtn")
                : t("research.extraction.rerunAllBtn")
            }}
          </Button>

          <label class="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
            <input
              v-model="includeQuotes"
              type="checkbox"
              data-test="extraction-export-include-quotes"
              class="accent-foreground"
            />
            {{ t("research.extraction.includeQuotesLabel") }}
          </label>

          <Button
            size="sm"
            :disabled="exporting"
            data-test="extraction-export-csv"
            @click="handleExportCsv"
          >
            <Download :size="13" aria-hidden="true" />
            {{ exporting ? t("research.extraction.exportingCsv") : t("research.extraction.exportCsv") }}
          </Button>
        </div>
      </div>

      <ErrorBanner :message="error || table?.error || null" testid="extraction-error" @dismiss="error = null" />

      <!-- 添加列折叠表单 -->
      <AnimatedCollapse v-if="table" :open="addColOpen">
        <form
          ref="addColFormRef"
          class="mb-4 space-y-2.5 rounded-lg border border-border bg-muted/30 p-3.5"
          data-test="extraction-add-col-form"
          @submit.prevent="handleAddColumnSubmit"
          @keydown.esc.stop.prevent="cancelAddCol"
        >
          <button type="submit" class="hidden" aria-hidden="true" tabindex="-1" />
          <div class="grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
            <div>
              <Label for="new-col-label" class="sr-only">{{ t("research.extraction.newColLabelSr") }}</Label>
              <Input
                id="new-col-label"
                v-model="newColLabel"
                data-test="new-col-label"
                :aria-invalid="addColErrors.label ? 'true' : undefined"
                :placeholder="t('research.extraction.newColLabelPlaceholder')"
                class="h-8 text-xs"
              />
            </div>
            <div>
              <Label for="new-col-prompt" class="sr-only">{{ t("research.extraction.newColPromptSr") }}</Label>
              <Input
                id="new-col-prompt"
                v-model="newColPrompt"
                data-test="new-col-prompt"
                :aria-invalid="addColErrors.prompt ? 'true' : undefined"
                :placeholder="t('research.extraction.newColPromptPlaceholder')"
                class="h-8 text-xs"
              />
            </div>
            <div class="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                :disabled="addingCol"
                data-test="new-col-submit"
                @click="handleAddColumnSubmit"
              >
                {{ addingCol ? t("research.extraction.addingColBtn") : t("research.extraction.addAndRunColBtn") }}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-test="new-col-cancel"
                @click="cancelAddCol"
              >
                {{ t("common.actions.cancel") }}
              </Button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-7 px-2 text-xs text-muted-foreground"
              data-test="new-col-advanced-toggle"
              @click="showAdvancedKey = !showAdvancedKey"
            >
              <ChevronUp v-if="showAdvancedKey" :size="13" aria-hidden="true" />
              <ChevronDown v-else :size="13" aria-hidden="true" />
              <span>{{
                t("research.extraction.advancedKeyToggle", {
                  suffix: newColKey ? `${isEn ? ": " : "："}${newColKey}` : "",
                })
              }}</span>
            </Button>
          </div>

          <AnimatedCollapse :open="showAdvancedKey" :keep-mounted="true">
            <div class="grid gap-1.5 sm:max-w-xs">
              <Label for="new-col-key" class="text-xs text-muted-foreground">{{ t("research.extraction.advancedKeyLabel") }}</Label>
              <Input
                id="new-col-key"
                :model-value="newColKey"
                data-test="new-col-key"
                :aria-invalid="addColErrors.key ? 'true' : undefined"
                :placeholder="t('research.extraction.advancedKeyPlaceholder')"
                class="h-8 font-mono text-xs"
                @update:model-value="(val) => { newColKey = String(val); onNewColKeyInput(val); }"
              />
            </div>
          </AnimatedCollapse>
        </form>
      </AnimatedCollapse>

      <div
        v-if="showSkeleton && !table"
        class="space-y-2 rounded-lg border border-border bg-card p-4"
        data-test="extraction-detail-skeleton"
      >
        <div class="h-8 w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div class="h-14 w-full animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
        <div class="h-14 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>

      <!-- 横向对比矩阵：外层限高 + overflow-auto，表头纵向吸顶；首列横向吸顶（issue #77） -->
      <div
        v-else-if="table"
        class="relative max-h-[70vh] overflow-auto rounded-lg border border-border bg-card"
        data-test="extraction-table-scroll"
      >
        <table class="w-full border-separate border-spacing-0 text-xs" data-test="extraction-table">
          <thead>
            <tr class="text-left">
              <th
                scope="col"
                data-test="extraction-sticky-header"
                class="sticky top-0 left-0 z-30 w-40 min-w-40 max-w-44 border-r border-b border-border-strong bg-muted px-3.5 py-2.5 font-semibold text-foreground shadow-[4px_0_8px_-4px_rgba(0,0,0,0.08)] sm:w-64 sm:min-w-64 sm:max-w-72"
              >
                {{ t("research.extraction.papersHeader", { count: table.sources.length }) }}
              </th>
              <th
                v-for="col in table.columns"
                :key="col.key"
                scope="col"
                class="sticky top-0 z-20 min-w-44 border-b border-border bg-muted px-3.5 py-2.5 font-semibold text-foreground"
                :title="col.prompt"
              >
                <div>{{ col.label }}</div>
                <div class="mt-0.5 line-clamp-1 text-[10px] font-normal text-muted-foreground">
                  {{ col.prompt }}
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="src in table.sources"
              :key="`${src.source_type}:${src.source_id}`"
              class="group align-top hover:bg-muted/20"
              :data-test="`extraction-row-${src.source_id}`"
            >
              <td
                class="sticky left-0 z-10 w-40 min-w-40 max-w-44 border-r border-b border-r-border-strong border-b-border bg-card px-3.5 py-3 shadow-[4px_0_8px_-4px_rgba(0,0,0,0.08)] group-last:border-b-0 sm:w-64 sm:min-w-64 sm:max-w-72"
              >
                <p class="font-medium leading-snug text-foreground">{{ src.title }}</p>
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span v-if="src.year" class="text-[11px] text-muted-foreground tabular-nums">
                    {{ src.year }}
                  </span>
                  <Badge
                    :variant="sourceScope(src) === 'full_text' ? 'outline' : 'warning'"
                    class="text-[10px]"
                  >
                    {{ sourceScope(src) === "full_text" ? t("research.extraction.scopeFullText") : t("research.extraction.scopeAbstract") }}
                  </Badge>
                </div>
              </td>

              <td
                v-for="col in table.columns"
                :key="col.key"
                class="border-b border-border px-3.5 py-3 group-last:border-b-0"
                :data-test="`extraction-cell-${src.source_id}-${col.key}`"
              >
                <template v-if="getCell(src, col.key)">
                  <button
                    v-if="getCell(src, col.key)!.status === 'extracted'"
                    type="button"
                    class="group flex w-full flex-col gap-1 rounded-md p-1 -m-1 text-left transition-colors hover:bg-muted/60"
                    :data-test="`cell-extracted-${src.source_id}-${col.key}`"
                    @click="openCellDrawer(src, col.label, getCell(src, col.key)!)"
                  >
                    <span class="line-clamp-3 leading-relaxed text-foreground">
                      {{ getCell(src, col.key)!.value }}
                    </span>
                    <span class="inline-flex items-center gap-1 text-[10px] text-muted-foreground group-hover:text-foreground">
                      <Quote :size="11" aria-hidden="true" />
                      <span>
                        {{
                          formatEvidenceLocator(getCell(src, col.key)!.locator) ||
                          (getCell(src, col.key)!.quote
                            ? t("research.extraction.viewQuote")
                            : t("research.extraction.viewPassage"))
                        }}
                      </span>
                    </span>
                  </button>

                  <span
                    v-else-if="getCell(src, col.key)!.status === 'not_reported'"
                    class="inline-flex flex-col text-muted-foreground"
                    data-test="cell-not-reported"
                  >
                    <span>{{ t("research.extraction.notReported") }}</span>
                    <span class="text-[10px]">
                      {{
                        getCell(src, col.key)!.evidence_scope === "full_text"
                          ? t("research.extraction.basedOnFullText")
                          : t("research.extraction.basedOnAbstract")
                      }}
                    </span>
                  </span>

                  <span
                    v-else-if="getCell(src, col.key)!.status === 'pending'"
                    class="inline-flex items-center gap-1 text-muted-foreground"
                  >
                    <Loader2 :size="11" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {{ t("research.extraction.cellPending") }}
                  </span>

                  <span v-else class="text-destructive" data-test="cell-error">
                    {{ t("research.extraction.cellError") }}
                  </span>
    </template>
                <span v-else class="text-muted-foreground">{{ t("research.extraction.cellTodo") }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- 重跑全部轻确认弹窗：避免已有抽取结果时误触覆盖且消耗额度 -->
      <MotionDialog
        v-model:open="confirmRerunAllOpen"
        :title="t('research.extraction.rerunAllDialogTitle')"
        :aria-label="t('research.extraction.rerunAllDialogTitle')"
        :panel-attrs="{ 'data-test': 'extraction-rerun-all-dialog', class: 'p-4' }"
      >
        <p class="text-sm leading-relaxed text-muted-foreground">
          {{ t("research.extraction.rerunAllDialogBodyPrefix") }}
          <span class="font-medium text-foreground tabular-nums">
            {{
              t("research.extraction.rerunAllDialogCount", {
                sources: table?.sources.length ?? 0,
                columns: table?.columns.length ?? 0,
                cells: (table?.sources.length ?? 0) * (table?.columns.length ?? 0),
              })
            }}
          </span>
          {{ t("research.extraction.rerunAllDialogBodySuffix") }}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-test="extraction-rerun-all-cancel"
            @click="confirmRerunAllOpen = false"
          >
            {{ t("common.actions.cancel") }}
          </Button>
          <Button
            type="button"
            size="sm"
            data-test="extraction-rerun-all-confirm"
            :disabled="running"
            @click="handleRunAll"
          >
            {{ t("research.extraction.rerunAllConfirm") }}
          </Button>
        </div>
      </MotionDialog>
    </template>

    <!-- 右侧滑出：单元格原文溯源抽屉 -->
    <MotionDrawer
      :open="Boolean(drawerCell)"
      side="right"
      width-class="w-full max-w-md"
      :aria-label="t('research.extraction.drawerAria')"
      :panel-attrs="{ 'data-test': 'extraction-evidence-drawer' }"
      @update:open="(v) => { if (!v) drawerCell = null; }"
    >
      <template v-if="drawerCell">
        <header class="flex items-start justify-between gap-2 border-b border-border px-4 py-3.5">
          <div class="min-w-0">
            <p class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <FileSearch :size="13" aria-hidden="true" />
              {{ t("research.extraction.drawerEyebrow", { label: drawerCell.columnLabel }) }}
            </p>
            <h2 class="mt-0.5 text-sm font-semibold text-foreground">
              {{ drawerCell.source.title }}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            :aria-label="t('research.extraction.drawerCloseAria')"
            data-test="extraction-drawer-close"
            @click="drawerCell = null"
          >
            <X :size="16" />
          </Button>
        </header>

        <div class="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs">
          <div>
            <p class="text-[11px] font-medium text-muted-foreground">{{ t("research.extraction.drawerValueLabel") }}</p>
            <p
              class="mt-1 rounded-md border border-border bg-muted/30 p-2.5 text-sm leading-relaxed text-foreground"
              data-test="extraction-drawer-value"
            >
              {{ drawerCell.cell.value }}
            </p>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <Badge
                :variant="drawerCell.cell.evidence_scope === 'full_text' ? 'outline' : 'warning'"
              >
                {{
                  drawerCell.cell.evidence_scope === "full_text"
                    ? t("research.extraction.drawerScopeFullText")
                    : t("research.extraction.drawerScopeAbstract")
                }}
              </Badge>
              <span
                v-if="typeof drawerCell.cell.confidence === 'number'"
                class="text-[11px] text-muted-foreground tabular-nums"
              >
                {{ t("research.extraction.drawerConfidence", { pct: Math.round(drawerCell.cell.confidence * 100) }) }}
              </span>
            </div>
          </div>

          <Alert v-if="drawerCell.cell.evidence_scope === 'abstract_only'" variant="warning">
            {{ t("research.extraction.drawerAbstractAlert") }}
          </Alert>

          <p
            v-if="drawerLocatorLabel"
            class="inline-flex w-fit items-center rounded border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            data-test="extraction-cell-locator"
          >
            {{ t("research.extraction.drawerLocator", { locator: drawerLocatorLabel }) }}
          </p>

          <div v-if="drawerHighlight.html" class="space-y-1.5">
            <p class="text-[11px] font-medium text-muted-foreground">{{ t("research.extraction.drawerPassageLabel") }}</p>
            <!-- highlightQuote 内部先做 HTML 转义，仅插入固定 class 的 <mark> -->
            <p
              class="rounded-md bg-muted/60 p-3 text-xs leading-relaxed text-foreground"
              data-test="extraction-cell-passage"
              v-html="drawerHighlight.html"
            />
            <p
              v-if="drawerCell.cell.quote && !drawerHighlight.matched"
              class="text-[11px] text-muted-foreground"
            >
              {{ t("research.extraction.drawerQuoteUnmatched") }}
            </p>
          </div>
          <p v-else class="text-muted-foreground">{{ t("research.extraction.drawerNoPassage") }}</p>
        </div>
        <footer class="flex items-center justify-between gap-2 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span>{{ t("research.extraction.drawerNavHint") }}</span>
          <div class="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-[11px]"
              data-test="extraction-drawer-prev"
              @click="navigateDrawerCell(-1, 0)"
            >
              {{ t("research.extraction.drawerPrev") }}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-[11px]"
              data-test="extraction-drawer-next"
              @click="navigateDrawerCell(1, 0)"
            >
              {{ t("research.extraction.drawerNext") }}
            </Button>
          </div>
        </footer>
    </template>
    </MotionDrawer>
  </section>
</template>
