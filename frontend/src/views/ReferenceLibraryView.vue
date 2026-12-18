<script setup lang="ts">
/**
 * 引用库页（2026-10-26 引用库计划 §3.6）。
 *
 * ## 这一页为什么存在
 *
 * 取证发现导入页能正确解析 BibTeX / RIS，但解析完**什么也做不了** ——
 * 没有引用库表、没有保存路径，任务文献只来自检索源。用户把 Zotero 导出的
 * `.bib` 粘进来，看到结果，然后没有下文。
 *
 * 现在链路完整：导入 → 保存 → 本页可查可删 → 创建任务时选「我的引用库」。
 *
 * ## 页面要回答的两个问题
 *
 * 1. **我库里有什么**（条数 + 逐条标题/作者/年份/DOI）；
 * 2. **它能怎么用**（顶部说明：创建任务时可选它作文献源，不外呼检索）。
 *
 * ⚠️ 测试契约（不要改）：`library-row-<item_id>` / `library-delete-<item_id>` /
 * `library-delete-confirm-<item_id>` / `library-delete-cancel-<item_id>` /
 * `library-empty` / `library-load-error` / `library-summary` / `library-hint` /
 * `library-edit-<item_id>` / `library-edit-form-<item_id>` /
 * `library-edit-title-<item_id>` / `library-edit-year-<item_id>` /
 * `library-edit-save-<item_id>` / `library-edit-cancel-<item_id>`。
 *
 * ## 编辑为什么只开三个字段（2026-10-26 遗留计划 §3.5）
 *
 * 真实需求是「改个错字」和「补一个漏掉的年份」，不是完整书目编辑器。
 * 开全部 15 个字段会让这一行变成表单墙，反而没人用。
 * 需要改冷门字段时删了重导更直接。
 */
import { computed, inject, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { CircleCheck, FileInput, Pencil, Plus, Search, X } from "lucide-vue-next";

import ConfirmBar from "@/components/common/ConfirmBar.vue";
import DeleteIconButton from "@/components/common/DeleteIconButton.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { Input } from "@/components/ui/input";
import { useDebouncedCallback } from "@/composables/useDebouncedRef";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import { CSL_TYPE_LABELS, enumLabel } from "@/utils/enum-labels";
import {
  clearLibrary,
  deleteLibraryItem,
  getLibrarySummary,
  listLibraryItems,
  updateLibraryItem,
} from "@/api/reference-library";
import type { LibraryItemOut, LibrarySummaryOut } from "@/api/types";

const router = inject(routerKey, null);
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const items = ref<LibraryItemOut[]>([]);
const summary = ref<LibrarySummaryOut | null>(null);
const loading = ref(false);
const showSkeleton = useDelayedLoading(() => loading.value && !items.value.length);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const successMessage = ref<string | null>(null);
const clearing = ref(false);
const confirmingClear = ref(false);
const deferredUndo = useDeferredUndo();

// ===== 编辑状态 =====
const editingId = ref<string | null>(null);
const editTitle = ref("");
const editYear = ref("");
const editContainerTitle = ref("");
const editError = ref<string | null>(null);
const savingEdit = ref(false);

const hint = computed(() => {
  if (!summary.value || summary.value.total === 0) {
    return t("research.library.hintEmpty");
  }
  return t("research.library.hintCount", { total: summary.value.total });
});

onMounted(() => {
  void refresh();
});

/** 每页条数：与任务列表一致。原来一次拉 200 条，第 201 条起永远看不到。 */
const PAGE_SIZE = 20;
const page = ref(1);
// 搜索与年份筛选（Issue #56）
const searchQuery = ref("");
const yearFilter = ref("");
const filteredTotal = ref<number | null>(null);
const hasActiveFilter = computed(
  () => searchQuery.value.trim().length > 0 || yearFilter.value.trim().length > 0,
);
const yearFilterInvalid = computed(() => {
  const trimmed = yearFilter.value.trim();
  return trimmed.length > 0 && !/^\d{4}$/.test(trimmed);
});

useSearchShortcut('[data-test="library-search"]');
const effectiveTotal = computed(() => filteredTotal.value ?? summary.value?.total ?? 0);
const totalPages = computed(() => Math.max(1, Math.ceil(effectiveTotal.value / PAGE_SIZE)));

let refreshRequestId = 0;
let suppressAutoSearch = false;

async function refresh(target = page.value) {
  const reqId = ++refreshRequestId;
  loading.value = true;
  loadError.value = null;
  const current = Math.max(1, Math.floor(target));
  const cleanQuery = searchQuery.value.trim();
  const parsedYear = /^\d{4}$/.test(yearFilter.value.trim())
    ? Number(yearFilter.value.trim())
    : undefined;
  const listParams: { limit: number; offset: number; q?: string; year?: number } = {
    limit: PAGE_SIZE,
    offset: (current - 1) * PAGE_SIZE,
  };
  if (cleanQuery) {
    listParams.q = cleanQuery;
  }
  if (parsedYear !== undefined) {
    listParams.year = parsedYear;
  }
  // 列表与摘要分别处理失败：摘要挂了不该让列表消失（AGENTS §5 #23）
  const [listResult, summaryResult] = await Promise.allSettled([
    listLibraryItems(listParams),
    getLibrarySummary(),
  ]);

  // 竞态保护：丢弃过期请求的响应，防止慢请求覆盖最新结果
  if (reqId !== refreshRequestId) {
    return;
  }

  if (listResult.status === "fulfilled") {
    items.value = listResult.value.items;
    filteredTotal.value = listResult.value.total;
  } else {
    loadError.value = (listResult.reason as Error).message || t("research.library.loadFailed");
  }
  if (summaryResult.status === "fulfilled") {
    summary.value = summaryResult.value;
  }
  page.value = current;
  loading.value = false;
}

const searchDebounce = useDebouncedCallback(() => {
  void refresh(1);
}, 300);

watch([searchQuery, yearFilter], ([q, y], [prevQ, prevY]) => {
  if (suppressAutoSearch) return;
  const nowEmpty = q.trim() === "" && y.trim() === "";
  const wasNonEmpty = (prevQ ?? "").trim() !== "" || (prevY ?? "").trim() !== "";
  if (nowEmpty && wasNonEmpty) {
    searchDebounce.cancel();
    void refresh(1);
    return;
  }
  searchDebounce.run();
});

function applyFilter() {
  searchDebounce.cancel();
  void refresh(1);
}

async function handlePageChange(nextPage: number) {
  await refresh(nextPage);
  if (typeof window !== "undefined") {
    const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    window.scrollTo?.({ top: 0, behavior: prefersReduced ? "auto" : "smooth" });
  }
}

function resetFilter() {
  suppressAutoSearch = true;
  searchDebounce.cancel();
  searchQuery.value = "";
  yearFilter.value = "";
  void refresh(1);
  void nextTick(() => {
    suppressAutoSearch = false;
  });
}

function restoreItem(
  target: LibraryItemOut,
  index: number,
  prevSummary: LibrarySummaryOut | null,
  prevFilteredTotal: number | null,
) {
  if (!items.value.some((item) => item.item_id === target.item_id)) {
    const next = items.value.slice();
    next.splice(Math.min(index, next.length), 0, target);
    items.value = next;
  }
  summary.value = prevSummary ? { ...prevSummary } : null;
  filteredTotal.value = prevFilteredTotal;
}

function removeItemWithUndo(item: LibraryItemOut) {
  actionError.value = null;
  successMessage.value = null;
  if (editingId.value === item.item_id) {
    editingId.value = null;
  }
  const index = items.value.findIndex((row) => row.item_id === item.item_id);
  if (index < 0) return;

  const prevSummary = summary.value ? { ...summary.value } : null;
  const prevFilteredTotal = filteredTotal.value;

  items.value = items.value.filter((row) => row.item_id !== item.item_id);
  if (summary.value) {
    summary.value = {
      total: Math.max(0, summary.value.total - 1),
      usable_as_source: Math.max(
        0,
        summary.value.usable_as_source - (item.year ? 1 : 0),
      ),
    };
  }
  if (filteredTotal.value !== null) {
    filteredTotal.value = Math.max(0, filteredTotal.value - 1);
  }

  const label = item.title || item.ref_id;
  const handle = deferredUndo.schedule({
    key: item.item_id,
    delayMs: 5000,
    commit: async () => {
      await deleteLibraryItem(item.item_id);
      if (items.value.length === 0 && page.value > 1) {
        await refresh(page.value - 1);
      } else {
        getLibrarySummary()
          .then((latest) => {
            summary.value = latest;
          })
          .catch(() => undefined);
      }
    },
    onUndo: () => {
      restoreItem(item, index, prevSummary, prevFilteredTotal);
      successMessage.value = t("research.library.undoDeleteSuccess", { label });
    },
    onCommitError: (error) => {
      restoreItem(item, index, prevSummary, prevFilteredTotal);
      const msg = (error as Error).message || t("research.library.deleteFailed");
      actionError.value = msg;
      toastError(msg);
    },
  });

  toastInfo(t("research.library.deletedToast", { label }), {
    duration: 5000,
    action: {
      label: t("research.screening.undo"),
      onClick: () => {
        handle.undo();
      },
    },
  });
}

async function confirmClear() {
  clearing.value = true;
  actionError.value = null;
  successMessage.value = null;
  try {
    const result = await clearLibrary();
    const msg = t("research.library.clearedMsg", { count: result.deleted });
    successMessage.value = msg;
    toastSuccess(msg);
    confirmingClear.value = false;
    await refresh();
  } catch (error) {
    actionError.value = (error as Error).message || t("research.library.clearFailed");
  } finally {
    clearing.value = false;
  }
}

// ===== 编辑 =====

function startEdit(item: LibraryItemOut) {
  actionError.value = null;
  editError.value = null;
  successMessage.value = null;
  editingId.value = item.item_id;
  editTitle.value = item.title;
  editYear.value = item.year === null ? "" : String(item.year);
  editContainerTitle.value = item.container_title ?? "";
  void nextTick(() => {
    if (typeof document !== "undefined") {
      const input = document.querySelector<HTMLInputElement>(
        `[data-test="library-edit-title-${item.item_id}"]`,
      );
      input?.focus?.();
    }
  });
}

function cancelEdit() {
  editingId.value = null;
  editError.value = null;
}

async function saveEdit(item: LibraryItemOut) {
  // 只发**真正改了的**字段：后端用 exclude_unset 判断，
  // 发全量会把用户没动的字段覆盖成空值。
  const changes: Record<string, unknown> = {};
  const title = editTitle.value.trim();
  if (title !== item.title) {
    changes.title = title;
  }
  const yearText = editYear.value.trim();
  const yearNumber = yearText === "" ? null : Number(yearText);
  if (yearNumber !== item.year) {
    if (yearNumber !== null && (!Number.isInteger(yearNumber) || yearNumber < 1000 || yearNumber > 2200)) {
      const msg = t("research.library.yearRangeError");
      actionError.value = msg;
      editError.value = msg;
      return;
    }
    changes.issued_year = yearNumber;
  }
  const containerTitle = editContainerTitle.value.trim();
  if (containerTitle !== (item.container_title ?? "")) {
    changes.container_title = containerTitle || null;
  }

  if (Object.keys(changes).length === 0) {
    editingId.value = null;
    editError.value = null;
    return;
  }

  savingEdit.value = true;
  actionError.value = null;
  editError.value = null;
  successMessage.value = null;
  try {
    const updated = await updateLibraryItem(item.item_id, changes);
    if (updated && typeof updated === "object" && "item_id" in updated) {
      items.value = items.value.map((row) =>
        row.item_id === updated.item_id ? updated : row,
      );
    }
    const msg = t("research.library.updatedMsg", { label: title || item.ref_id });
    successMessage.value = msg;
    toastSuccess(t("research.library.updatedToast"));
    editingId.value = null;
    editError.value = null;
    getLibrarySummary()
      .then((latest) => {
        summary.value = latest;
      })
      .catch(() => undefined);
  } catch (error) {
    // 后端会重新跑准入检查（把年份改空 → 400），原因就近与顶部同时展示
    const msg = (error as Error).message || t("research.library.saveFailed");
    actionError.value = msg;
    editError.value = msg;
  } finally {
    savingEdit.value = false;
  }
}
</script>

<template>
  <section>
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <PageHeader
        class="mb-0"
        :eyebrow="t('research.library.eyebrow')"
        :title="t('research.library.pageTitle')"
        :description="hint"
        description-testid="library-hint"
      />
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          data-test="library-goto-import"
          @click="router?.push('/references/import')"
        >
          <FileInput :size="14" aria-hidden="true" />
          {{ t("research.library.importAction") }}
        </Button>
        <Button
          v-if="summary && summary.usable_as_source > 0"
          size="sm"
          data-test="library-create-task"
          @click="router?.push({ name: 'tasks', query: { action: 'create', source: 'library' } })"
        >
          <Plus :size="14" aria-hidden="true" />
          {{ t("research.library.createTaskAction") }}
        </Button>
      </div>
    </div>

    <ErrorBanner
      :message="loadError"
      testid="library-load-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="loadError = null"
      @retry="refresh()"
    />
    <ErrorBanner :message="actionError" testid="library-action-error" @dismiss="actionError = null" />

    <Alert
      v-if="successMessage"
      variant="success"
      class="mb-3"
      data-test="library-success"
      @update:open="(v) => { if (!v) successMessage = null; }"
    >
      <CircleCheck />
      <span>{{ successMessage }}</span>
    </Alert>

    <!--
      摘要始终渲染（0 条也显示）：用户需要知道「引用库为空」这个事实本身。
      真实浏览器验证时发现：原先 `v-if="summary && summary.total > 0"` 把摘要
      和清空按钮一起藏了，空库时页面只有一句「还是空的」，看不到计数。
      清空按钮只在有条目时才显示（空库没什么可清）。
    -->
    <div v-if="summary" class="mb-3 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-muted-foreground" data-test="library-summary">
          {{ t("research.library.summaryTotalPrefix") }}<strong>{{ summary.total }}</strong>{{ t("research.library.summaryTotalSuffix") }}<strong>{{ summary.usable_as_source }}</strong>{{ t("research.library.summaryUsableSuffix") }}
        </p>
        <div v-if="summary.total > 0 && !confirmingClear" class="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            data-test="library-clear"
            @click="confirmingClear = true"
          >
            {{ t("research.library.clearLibraryBtn") }}
          </Button>
        </div>
      </div>

      <ConfirmBar
        v-if="summary.total > 0 && confirmingClear"
        class="w-full"
        :title="t('research.library.clearConfirmTitle', { total: summary.total })"
        :consequence="t('research.library.clearConfirmConsequence')"
        :confirm-label="t('research.library.clearConfirmBtn')"
        :loading="clearing"
        confirm-testid="library-clear-confirm"
        cancel-testid="library-clear-cancel"
        @confirm="confirmClear"
        @cancel="confirmingClear = false"
      />
    </div>

    <!-- 搜索与年份筛选栏（Issue #56）：仅在引用库非空或已有筛选条件时展示 -->
    <form
      v-if="(summary?.total ?? 0) > 0 || hasActiveFilter"
      class="mb-3 flex flex-wrap items-center gap-2"
      data-test="library-filter-bar"
      @submit.prevent="applyFilter"
    >
      <div class="relative min-w-52 flex-1 sm:max-w-xs">
        <Search
          :size="14"
          class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          v-model="searchQuery"
          data-test="library-search"
          type="search"
          :placeholder="t('research.library.searchPlaceholder')"
          :aria-label="t('research.library.searchAria')"
          class="h-8 pl-8 text-xs"
        />
      </div>
      <Input
        v-model="yearFilter"
        data-test="library-year-filter"
        type="text"
        inputmode="numeric"
        maxlength="4"
        :placeholder="t('research.library.yearPlaceholder')"
        :aria-label="t('research.library.yearAria')"
        :aria-invalid="yearFilterInvalid ? 'true' : undefined"
        class="h-8 w-32 text-xs"
      />
      <Button type="submit" variant="outline" size="sm" data-test="library-filter-submit">
        {{ t("research.library.filterBtn") }}
      </Button>
      <Button
        v-if="hasActiveFilter"
        type="button"
        variant="ghost"
        size="sm"
        data-test="library-filter-reset"
        @click="resetFilter"
      >
        <X :size="13" aria-hidden="true" />
        {{ t("research.library.clearFilterBtn") }}
      </Button>
      <span
        v-if="yearFilterInvalid"
        data-test="library-year-invalid"
        role="alert"
        class="text-xs text-destructive"
      >
        {{ t("research.library.yearInvalid") }}
      </span>
      <span v-else-if="hasActiveFilter && filteredTotal !== null" class="text-xs text-muted-foreground tabular-nums">
        {{ t("research.library.filteredCount", { count: filteredTotal }) }}
      </span>
    </form>

    <div v-if="showSkeleton" class="space-y-2" data-test="library-skeleton">
      <div
        v-for="i in 3"
        :key="i"
        class="h-28 rounded-lg border border-border bg-card p-3"
      >
        <div class="h-4 w-3/5 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div class="mt-2 h-3 w-2/5 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
        <div class="mt-3 h-3 w-1/3 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>
    </div>
    <div
      v-else-if="!loading && !items.length && hasActiveFilter"
      data-test="library-filtered-empty"
      class="rounded-lg border border-border bg-card px-4 py-8 text-center"
    >
      <p class="text-sm font-medium">{{ t("research.library.filteredEmptyTitle") }}</p>
      <p class="mt-1 text-xs text-muted-foreground">{{ t("research.library.filteredEmptyDesc") }}</p>
      <Button
        variant="outline"
        size="sm"
        class="mt-3"
        data-test="library-filtered-empty-reset"
        @click="resetFilter"
      >
        {{ t("research.library.clearFiltersBtn") }}
      </Button>
    </div>
    <EmptyState
      v-else-if="!loading && !items.length"
      testid="library-empty"
      :title="t('research.library.emptyTitle')"
      :description="t('research.library.emptyPageDesc')"
    />

    <ul v-else-if="items.length" class="space-y-2">
      <Card
        v-for="item in items"
        :key="item.item_id"
        as="li"
        size="compact"
        :class="[
          'gap-0 px-3 py-2.5',
          editingId === item.item_id
            ? ''
            : '[content-visibility:auto] [contain-intrinsic-size:auto_128px]',
        ]"
        :data-test="`library-row-${item.item_id}`"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="text-sm font-medium">{{ item.title || t("research.library.untitled") }}</div>
            <div class="mt-0.5 text-xs text-muted-foreground">
              {{ item.authors.length ? item.authors.join(isEn ? "; " : "；") : t("research.library.noAuthors") }}
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="muted">{{ enumLabel(CSL_TYPE_LABELS, item.type) }}</Badge>
              <span v-if="item.container_title">{{ item.container_title }}</span>
              <span v-if="item.year">{{ item.year }}</span>
              <code v-if="item.doi" class="rounded bg-muted px-1 py-0.5">{{ item.doi }}</code>
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              :data-test="`library-edit-${item.item_id}`"
              :disabled="editingId === item.item_id"
              :title="t('research.library.editTitleAria', { name: item.title || item.ref_id })"
              :aria-label="t('research.library.editTitleAria', { name: item.title || item.ref_id })"
              @click="startEdit(item)"
            >
              <Pencil :size="15" />
            </Button>
            <DeleteIconButton
              size="sm"
              :icon-size="15"
              :data-test="`library-delete-${item.item_id}`"
              :title="t('research.library.deleteTitleAria', { name: item.title || item.ref_id })"
              :aria-label="t('research.library.deleteTitleAria', { name: item.title || item.ref_id })"
              @click="removeItemWithUndo(item)"
            />
          </div>
        </div>

        <!-- 编辑表单：只开三个最常改的字段（见文件头注释）；支持 Enter 保存、Esc 取消 -->
        <form
          v-if="editingId === item.item_id"
          class="mt-2 space-y-2 rounded-md border border-border bg-muted/30 px-2.5 py-2"
          :data-test="`library-edit-form-${item.item_id}`"
          @submit.prevent="saveEdit(item)"
          @keydown.esc.stop.prevent="cancelEdit"
        >
          <button type="submit" class="hidden" aria-hidden="true" tabindex="-1" />
          <label class="block text-xs">
            <span class="text-muted-foreground">{{ t("research.library.editFieldTitle") }}</span>
            <Input
              v-model="editTitle"
              :data-test="`library-edit-title-${item.item_id}`"
              class="mt-0.5 h-8 text-sm"
            />
          </label>
          <div class="grid grid-cols-2 gap-2">
            <label class="block text-xs">
              <span class="text-muted-foreground">{{ t("research.library.editFieldYear") }}</span>
              <Input
                v-model="editYear"
                :data-test="`library-edit-year-${item.item_id}`"
                inputmode="numeric"
                class="mt-0.5 h-8 text-sm"
              />
            </label>
            <label class="block text-xs">
              <span class="text-muted-foreground">{{ t("research.library.editFieldVenue") }}</span>
              <Input
                v-model="editContainerTitle"
                :data-test="`library-edit-container-${item.item_id}`"
                class="mt-0.5 h-8 text-sm"
              />
            </label>
          </div>
          <p
            v-if="editError"
            :data-test="`library-edit-error-${item.item_id}`"
            role="alert"
            class="text-xs text-destructive"
          >
            {{ editError }}
          </p>
          <div class="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              :data-test="`library-edit-save-${item.item_id}`"
              :disabled="savingEdit"
              @click="saveEdit(item)"
            >
              {{ savingEdit ? t("common.actions.saving") : t("common.actions.save") }}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              :data-test="`library-edit-cancel-${item.item_id}`"
              @click="cancelEdit"
            >
              {{ t("common.actions.cancel") }}
            </Button>
          </div>
        </form>
      </Card>
    </ul>

    <div
      v-if="totalPages > 1"
      class="mt-3 flex flex-wrap items-center justify-between gap-2"
    >
      <span class="text-xs text-muted-foreground" data-test="library-page-summary">
        {{ t("research.library.pageSummary", { total: effectiveTotal, page, totalPages }) }}
      </span>
      <Pagination
        :model-value="page"
        :total-pages="totalPages"
        :disabled="loading"
        :aria-label="t('research.library.paginationAria')"
        @update:model-value="handlePageChange"
      />
    </div>
  </section>
</template>
