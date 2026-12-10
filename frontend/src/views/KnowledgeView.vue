<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routerKey } from "vue-router";
import { AlertTriangle, CheckCircle2, FileText, Layers, Plus, Search, Table2, UploadCloud } from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import CreateExtractionDialog, {
  type ExtractionCandidateSource,
} from "@/components/extractions/CreateExtractionDialog.vue";
import DocumentTable from "@/components/knowledge/DocumentTable.vue";
import DocumentUpload from "@/components/knowledge/DocumentUpload.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { toastSuccess } from "@/lib/toast";
import type { ExtractionTableOut } from "@/api/extractions";
import { useKnowledgeStore } from "@/stores/knowledge";
import type { KnowledgeDocument } from "@/api/types";
import { collectFilesFromDataTransfer } from "@/utils/file-drop";
import { docTypeLabel, needsAttention } from "@/utils/knowledge-display";

// 知识库页：汇总（含**真实**索引状态）+ 搜索/筛选 + 上传 + 文档表。
//
// ## 这次重设计解决什么（2026-10-23，截图实测）
//
// 1. **索引状态曾是假的**：`/knowledge/stats` 硬编码 `vector_index_ready=True`，
//    页面若展示它就是把谎言做成 UI（本会话已因同类问题导致向量检索静默失效）。
//    后端已改为真实计算，页面据此显示「就绪 / 未就绪」。
// 2. **没有汇总**：原先只有一行「11 篇文档 · 2835 个分块」，看不出「有没有要
//    我处理的」。现在三张卡：文档/分块、需要处理（索引失败）、索引状态。
// 3. **没有搜索/筛选**：11 篇能扫，100+ 不可用。
//
// ⚠️ 契约（E2E `literature-review` 直接操作，不要收起来）：
// `document-file` / `document-title` / `document-submit` / `document-table`。
const store = useKnowledgeStore();
const router = inject(routerKey, null);
const actionError = ref<string | null>(null);
const deletingIds = ref<Set<string>>(new Set());
const keyword = ref("");
/** 类型筛选：`all` 或具体 doc_type。 */
const typeFilter = ref<string>("all");
/** 仅筛选索引失败需要处理的文档（#148 #2） */
const onlyFailed = ref(false);
/** 勾选用于新建论文抽取表的已就绪文档 ID 列表。 */
const selectedDocIds = ref<string[]>([]);
const extractionDialogOpen = ref(false);
const uploadRef = ref<{ enqueueFiles: (files: File[]) => void } | null>(null);
const isDraggingOver = ref(false);
let dragDepth = 0;

function hasDraggedFiles(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  return types.length === 0 || types.includes("Files");
}

function resetPageDrag() {
  dragDepth = 0;
  isDraggingOver.value = false;
}

function onPageDragEnter(event: DragEvent) {
  if (!hasDraggedFiles(event.dataTransfer)) return;
  dragDepth += 1;
  isDraggingOver.value = true;
}

function onPageDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    isDraggingOver.value = false;
  }
}

async function onPageDrop(event: DragEvent) {
  resetPageDrag();
  const files = await collectFilesFromDataTransfer(event.dataTransfer);
  if (files.length) {
    uploadRef.value?.enqueueFiles(files);
  }
}

onMounted(() => {
  void refresh();
});

async function refresh() {
  actionError.value = null;
  try {
    await store.loadAll();
  } catch (error) {
    actionError.value = (error as Error).message;
  }
}

async function handleRemove(docId: string) {
  if (deletingIds.value.has(docId)) return;
  const next = new Set(deletingIds.value);
  next.add(docId);
  deletingIds.value = next;
  actionError.value = null;
  try {
    await store.remove(docId);
    selectedDocIds.value = selectedDocIds.value.filter((id) => id !== docId);
    toastSuccess("已删除文档");
  } catch (error) {
    actionError.value = (error as Error).message;
  } finally {
    const rest = new Set(deletingIds.value);
    rest.delete(docId);
    deletingIds.value = rest;
  }
}

function toggleSelectDoc(docId: string) {
  if (selectedDocIds.value.includes(docId)) {
    selectedDocIds.value = selectedDocIds.value.filter((id) => id !== docId);
  } else {
    selectedDocIds.value = [...selectedDocIds.value, docId];
  }
}

function toggleSelectAllVisible() {
  const readyVisibleIds = visibleDocuments.value
    .filter((item) => item.index_status === "ready")
    .map((item) => item.id);
  const allSelected =
    readyVisibleIds.length > 0 &&
    readyVisibleIds.every((id) => selectedDocIds.value.includes(id));
  if (allSelected) {
    const visibleSet = new Set(readyVisibleIds);
    selectedDocIds.value = selectedDocIds.value.filter((id) => !visibleSet.has(id));
  } else {
    const merged = new Set([...selectedDocIds.value, ...readyVisibleIds]);
    selectedDocIds.value = [...merged];
  }
}

const selectedExtractionSources = computed<ExtractionCandidateSource[]>(() => {
  const chosen = new Set(selectedDocIds.value);
  return documents.value
    .filter((item) => item.index_status === "ready" && chosen.has(item.id))
    .map((item) => ({
      source_type: "knowledge_doc",
      source_id: item.id,
      title: item.title,
    }));
});

function handleExtractionCreated(created: ExtractionTableOut) {
  extractionDialogOpen.value = false;
  selectedDocIds.value = [];
  if (router) {
    void router.push({ name: "extractions", params: { tableId: created.id } });
  }
}

// ===== 汇总 =====

const documents = computed<KnowledgeDocument[]>(() => store.documents);
const showSkeleton = useDelayedLoading(() => store.loading && !documents.value.length);
const totalDocs = computed(() => store.stats?.total_docs ?? documents.value.length);
const totalChunks = computed(() => store.stats?.total_chunks ?? 0);
/** 索引失败文档数：唯一需要用户动手的一类。 */
const failedCount = computed(() => {
  const fromStats = store.stats?.index_failed_count;
  return typeof fromStats === "number" ? fromStats : documents.value.filter(needsAttention).length;
});
/** 正在索引：只需等待，不需要操作。 */
const indexingCount = computed(() => store.stats?.indexing_count ?? 0);
const indexReady = computed(() => Boolean(store.stats?.vector_index_ready));
const isEmptyKnowledgeBase = computed(() => totalDocs.value === 0 && totalChunks.value === 0);

// ===== 类型分布（筛选用的动态选项） =====

const typeOptions = computed(() => {
  const counts = new Map<string, number>();
  for (const item of documents.value) {
    const key = (item.doc_type || "").toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => ({ type, count, label: docTypeLabel(type) }));
});

function toggleFailedFilter() {
  if (failedCount.value === 0 && !onlyFailed.value) return;
  onlyFailed.value = !onlyFailed.value;
}

function createTaskFromSelected() {
  const ids = selectedExtractionSources.value.map((item) => item.source_id);
  if (!ids.length || !router) return;
  void router.push({
    name: "tasks",
    query: { action: "create", docIds: ids.join(",") },
  });
}

// ===== 搜索 + 筛选 =====

const visibleDocuments = computed<KnowledgeDocument[]>(() => {
  const text = keyword.value.trim().toLowerCase();
  return documents.value.filter((item) => {
    if (onlyFailed.value && !needsAttention(item)) {
      return false;
    }
    if (typeFilter.value !== "all" && (item.doc_type || "").toLowerCase() !== typeFilter.value) {
      return false;
    }
    if (!text) {
      return true;
    }
    // 搜索标题 + 原始文件名（用户按哪个记都能搜到）
    return (
      (item.title ?? "").toLowerCase().includes(text) ||
      (item.original_name ?? "").toLowerCase().includes(text)
    );
  });
});

/** 索引中文档数 > 0 时开启 5s 轻量静默轮询，就绪后自动停止 */
let indexingPollTimer: ReturnType<typeof setInterval> | null = null;

function stopIndexingPoll() {
  if (indexingPollTimer !== null) {
    clearInterval(indexingPollTimer);
    indexingPollTimer = null;
  }
}

watch(
  () => indexingCount.value,
  (count) => {
    if (count > 0) {
      if (indexingPollTimer === null) {
        indexingPollTimer = setInterval(() => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            return;
          }
          if (!store.loading) {
            void store.loadAll().catch(() => undefined);
          }
        }, 5000);
      }
    } else {
      stopIndexingPoll();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  stopIndexingPoll();
});

const isFiltered = computed(
  () => onlyFailed.value || typeFilter.value !== "all" || keyword.value.trim().length > 0,
);

const hiddenSelectedCount = computed(() => {
  if (!selectedDocIds.value.length) return 0;
  const visibleIds = new Set(visibleDocuments.value.map((item) => item.id));
  return selectedDocIds.value.filter((id) => !visibleIds.has(id)).length;
});

useSearchShortcut('[data-test="kb-search"]');
</script>

<template>
  <section
    class="relative"
    @dragenter.prevent="onPageDragEnter"
    @dragover.prevent
    @dragleave="onPageDragLeave"
    @drop.prevent="onPageDrop"
  >
    <!-- 全页拖拽导入蒙层 -->
    <div
      v-if="isDraggingOver"
      data-test="kb-drop-overlay"
      class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6 backdrop-blur-xs"
    >
      <div
        class="flex max-w-md flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary bg-card px-8 py-10 text-center shadow-raised"
      >
        <UploadCloud :size="32" class="text-primary" aria-hidden="true" />
        <p class="text-sm font-semibold text-foreground">
          松开即可导入文件或文件夹
        </p>
        <p class="text-xs text-muted-foreground">
          自动识别 pdf / docx / md / txt，支持多文件与子目录批量解析；知网 CAJ 请先转 PDF
        </p>
      </div>
    </div>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <PageHeader
        class="mb-0"
        eyebrow="文献知识库"
        title="知识库"
        description="文献综述的证据来源。支持 pdf / docx / md / txt，单文件 ≤ 30 MB（知网 CAJ 请先转为 PDF）。"
      />
      <Button
        variant="outline"
        size="sm"
        data-test="kb-view-extractions"
        @click="router?.push({ name: 'extractions' })"
      >
        <Table2 :size="14" aria-hidden="true" />
        论文抽取表
      </Button>
    </div>

    <ErrorBanner
      :message="actionError"
      :retryable="true"
      :retrying="store.loading"
      @dismiss="actionError = null"
      @retry="refresh()"
    />

    <!-- 汇总：三张卡。第二张「需要处理」只在 >0 时用警示色 —— 它是唯一
         需要用户动手的信息（索引失败要重新上传）。 -->
    <div class="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
      <div
        data-test="kb-stat-docs"
        class="rounded-lg border border-border bg-card p-3"
      >
        <p class="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          <FileText :size="12" aria-hidden="true" /> 文档 / 分块
        </p>
        <p class="mt-1 text-2xl font-semibold text-foreground tabular-nums">
          {{ totalDocs }}
          <span class="text-sm font-normal text-muted-foreground">
            / {{ totalChunks.toLocaleString() }}
          </span>
        </p>
      </div>

      <div
        data-test="kb-stat-failed"
        :role="failedCount > 0 || onlyFailed ? 'button' : undefined"
        :tabindex="failedCount > 0 || onlyFailed ? 0 : undefined"
        :aria-pressed="failedCount > 0 || onlyFailed ? onlyFailed : undefined"
        :class="[
          'rounded-lg border p-3 transition-colors',
          failedCount > 0
            ? 'cursor-pointer border-warning/30 bg-warning/8 hover:bg-warning/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            : 'border-border bg-card',
          onlyFailed ? 'ring-2 ring-warning' : '',
        ]"
        @click="toggleFailedFilter"
        @keydown.enter.prevent="toggleFailedFilter"
        @keydown.space.prevent="toggleFailedFilter"
      >
        <p class="flex items-center justify-between gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          <span class="flex items-center gap-1.5">
            <AlertTriangle :size="12" aria-hidden="true" /> 需要处理
          </span>
          <span v-if="onlyFailed" class="text-[10px] font-medium text-warning">已筛选失败 · 点击还原</span>
          <span v-else-if="failedCount > 0" class="text-[10px] font-normal text-warning/85">点击筛选</span>
        </p>
        <p
          :class="[
            'mt-1 text-2xl font-semibold tabular-nums',
            failedCount > 0 ? 'text-warning' : 'text-muted-foreground',
          ]"
        >
          {{ failedCount }}
        </p>
        <p v-if="indexingCount > 0" class="mt-0.5 text-[11px] text-muted-foreground">
          另有 {{ indexingCount }} 篇索引中
        </p>
      </div>

      <!-- **真实性关键**：显示的是后端实算的 vector_index_ready，不是硬编码 -->
      <div data-test="kb-index-status" class="rounded-lg border border-border bg-card p-3">
        <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          向量索引
        </p>
        <p
          :class="[
            'mt-1 flex items-center gap-1.5 text-sm font-medium',
            indexReady ? 'text-success' : isEmptyKnowledgeBase ? 'text-muted-foreground' : 'text-warning',
          ]"
        >
          <CheckCircle2 v-if="indexReady" :size="15" aria-hidden="true" />
          <AlertTriangle v-else :size="15" aria-hidden="true" />
          <span>
            {{
              indexReady
                ? "就绪"
                : isEmptyKnowledgeBase
                  ? "未就绪（暂无文档）"
                  : "未就绪（向量与分块不一致）"
            }}
          </span>
        </p>
        <p v-if="!indexReady" class="mt-1 text-[11px] text-muted-foreground">
          {{ isEmptyKnowledgeBase ? "上传文档后自动建立向量索引" : "语义检索可能失效，请联系管理员重建索引" }}
        </p>
      </div>
    </div>

    <DocumentUpload ref="uploadRef" @uploaded="refresh" @drag-settled="resetPageDrag" />

    <!-- 搜索 + 类型筛选 -->
    <div v-if="documents.length" class="mb-3 flex flex-wrap items-center gap-2">
      <div class="flex flex-wrap gap-1" role="group" aria-label="按类型筛选">
        <Button
          type="button"
          size="sm"
          :variant="typeFilter === 'all' ? 'default' : 'secondary'"
          data-test="kb-filter-all"
          :aria-pressed="typeFilter === 'all'"
          @click="typeFilter = 'all'"
        >
          <span>全部</span>
          <span class="ml-1 tabular-nums opacity-75">{{ documents.length }}</span>
        </Button>
        <Button
          v-for="option in typeOptions"
          :key="option.type"
          type="button"
          size="sm"
          :variant="typeFilter === option.type ? 'default' : 'secondary'"
          :data-test="`kb-filter-${option.type}`"
          :aria-pressed="typeFilter === option.type"
          @click="typeFilter = option.type"
        >
          <span>{{ option.label }}</span>
          <span class="ml-1 tabular-nums opacity-75">{{ option.count }}</span>
        </Button>
      </div>

      <div class="relative ml-auto flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
        <Button
          v-if="selectedExtractionSources.length > 0"
          type="button"
          size="sm"
          data-test="kb-create-task"
          @click="createTaskFromSelected"
        >
          <Plus :size="13" aria-hidden="true" />
          新建综述任务（已选 {{ selectedExtractionSources.length }} 篇）
        </Button>
        <Button
          v-if="selectedExtractionSources.length > 0"
          type="button"
          size="sm"
          variant="outline"
          data-test="kb-create-extraction"
          @click="extractionDialogOpen = true"
        >
          <Table2 :size="13" aria-hidden="true" />
          新建抽取表（已选 {{ selectedExtractionSources.length }} 篇）
        </Button>
        <div
          v-if="selectedDocIds.length > 0"
          data-test="kb-selection-status"
          class="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
        >
          <span v-if="hiddenSelectedCount > 0" data-test="kb-hidden-selected-hint">
            （含 {{ hiddenSelectedCount }} 篇被当前筛选隐藏）
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 px-2 text-xs"
            data-test="kb-clear-selection"
            @click="selectedDocIds = []"
          >
            清空选择
          </Button>
        </div>

        <div class="relative w-full sm:w-64">
          <Search
            :size="14"
            class="pointer-events-none absolute top-1/2 left-2.5 z-10 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            v-model="keyword"
            data-test="kb-search"
            type="search"
            placeholder="搜索标题或文件名…（按 / 聚焦）"
            aria-label="搜索文档"
            class="h-8 pl-8 text-xs"
          />
        </div>
      </div>
    </div>

    <div
      v-if="showSkeleton"
      class="space-y-2 rounded-lg border border-border bg-card p-4"
      data-test="kb-skeleton"
    >
      <div class="h-8 w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
      <div class="h-12 w-full animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
      <div class="h-12 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
    </div>

    <!-- 真·空态（区别于筛选无结果） -->
    <EmptyState
      v-else-if="!store.loading && !documents.length"
      testid="knowledge-empty"
      title="知识库还是空的"
      description="上传一篇文档（pdf / docx / md / txt）即可用于文献综述的证据检索。"
    >
      <template #icon>
        <Layers class="mb-1 size-6 text-muted-foreground" aria-hidden="true" />
      </template>
    </EmptyState>

    <!-- 筛选/搜索无结果：给「怎么回到有结果」的引导 -->
    <div
      v-else-if="!store.loading && !visibleDocuments.length"
      data-test="kb-filtered-empty"
      class="rounded-lg border border-border bg-card px-4 py-10 text-center"
    >
      <p class="text-sm font-medium">没有符合条件的文档</p>
      <p class="mt-1 text-xs text-muted-foreground">试试换个关键词，或切回「全部」。</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-test="kb-reset-filters"
        class="mt-3"
        @click="
          onlyFailed = false;
          typeFilter = 'all';
          keyword = '';
        "
      >
        清除筛选
      </Button>
    </div>

    <DocumentTable
      v-else-if="visibleDocuments.length"
      :documents="visibleDocuments"
      :selectable="true"
      :selected-ids="selectedDocIds"
      :deleting-ids="deletingIds"
      @remove="handleRemove"
      @toggle-select="toggleSelectDoc"
      @toggle-select-all="toggleSelectAllVisible"
    />

    <p
      v-if="isFiltered && visibleDocuments.length"
      class="mt-2 text-xs text-muted-foreground"
      data-test="kb-filter-summary"
    >
      显示 {{ visibleDocuments.length }} / {{ documents.length }} 篇
    </p>

    <CreateExtractionDialog
      :open="extractionDialogOpen"
      :sources="selectedExtractionSources"
      @close="extractionDialogOpen = false"
      @created="handleExtractionCreated"
    />
  </section>
</template>
