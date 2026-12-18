<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Ellipsis, Loader2, Sparkles, Table2, Trash2 } from "lucide-vue-next";

import DocTypeIcon from "@/components/knowledge/DocTypeIcon.vue";
import { Badge } from "@/components/ui/badge";
import type { KnowledgeDocument } from "@/api/types";
import { formatDateTime } from "@/utils/task-status";
import {
  docSourceLabel,
  docTypeLabel,
  formatShortDate,
  shouldShowOriginalName,
  shouldShowSourceColumn,
} from "@/utils/knowledge-display";

/**
 * 知识库文献展示器（方案 C · Bento 卡片网格 ↔ 列表双视图 + `⋯` 收纳操作菜单）：
 *
 * - 告别行尾裸露垃圾桶图标：默认保持卡片/表格整洁，悬停或选中时浮现 `⋯` 菜单；
 * - 删除二次确认在菜单内原位完成，不撑开下方整行。
 *
 * ⚠️ 测试契约：保留 `data-test="document-table"` / `"document-row-<id>"` /
 * `"document-actions-<id>"` / `"document-delete-<id>"` / `"document-delete-confirm-<id>"`。
 */
const props = withDefaults(
  defineProps<{
    documents: KnowledgeDocument[];
    viewMode?: "grid" | "list";
    selectable?: boolean;
    selectedIds?: string[];
    deletingIds?: Set<string> | string[];
  }>(),
  {
    viewMode: "grid",
    selectable: false,
    selectedIds: () => [],
    deletingIds: () => [],
  },
);

const emit = defineEmits<{
  remove: [docId: string];
  toggleSelect: [docId: string];
  toggleSelectAll: [];
  startTask: [docId: string];
  startExtraction: [docId: string];
}>();

const { t } = useI18n();
const openMenuId = ref<string | null>(null);
const confirming = ref<string | null>(null);

/** 来源列只在来源确实有差异时显示（实测全为同一来源时不占列宽）。 */
const showSource = computed(() => shouldShowSourceColumn(props.documents));
const selectedSet = computed(() => new Set(props.selectedIds ?? []));
const deletingSet = computed(() => new Set(props.deletingIds ?? []));

function isDeleting(docId: string): boolean {
  return deletingSet.value.has(docId);
}

const readyDocuments = computed(() =>
  props.documents.filter((doc) => doc.index_status === "ready"),
);
const allReadySelected = computed(
  () =>
    readyDocuments.value.length > 0 &&
    readyDocuments.value.every((doc) => selectedSet.value.has(doc.id)),
);

interface StatusVisual {
  dot: string;
  labelClass: string;
  label: string;
}

function statusMeta(status: KnowledgeDocument["index_status"]): StatusVisual {
  if (status === "ready") {
    return {
      dot: "bg-success",
      labelClass: "text-muted-foreground",
      label: t("knowledge.table.status.ready"),
    };
  }
  if (status === "failed") {
    return {
      dot: "bg-warning",
      labelClass: "text-warning font-medium",
      label: t("knowledge.table.status.failed"),
    };
  }
  return {
    dot: "bg-primary animate-pulse motion-reduce:animate-none",
    labelClass: "text-primary",
    label: t("knowledge.table.status.indexing"),
  };
}

function closeMenu() {
  openMenuId.value = null;
  confirming.value = null;
}

function toggleMenu(docId: string) {
  if (isDeleting(docId)) return;
  if (openMenuId.value === docId) {
    closeMenu();
  } else {
    openMenuId.value = docId;
    confirming.value = null;
  }
}

function confirmRemove(docId: string) {
  closeMenu();
  emit("remove", docId);
}

function handleStartTask(docId: string) {
  closeMenu();
  emit("startTask", docId);
}

function handleStartExtraction(docId: string) {
  closeMenu();
  emit("startExtraction", docId);
}

function onDocumentPointerDown(event: Event) {
  if (!openMenuId.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest?.('[data-test="doc-menu-wrap"]')) return;
  closeMenu();
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!openMenuId.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onWindowKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onWindowKeydown);
  }
});
</script>

<template>
  <!-- 视图 1：方案 C Bento 文献卡片网格（默认） -->
  <div
    v-if="viewMode === 'grid'"
    data-test="document-table"
    class="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3"
  >
    <article
      v-for="doc in documents"
      :key="doc.id"
      :data-test="`document-row-${doc.id}`"
      :aria-busy="isDeleting(doc.id) ? 'true' : undefined"
      :data-deleting="isDeleting(doc.id) ? 'true' : undefined"
      :class="[
        'group relative flex flex-col rounded-2xl border bg-card p-4 transition-[transform,border-color,box-shadow,opacity] duration-150 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-raised motion-reduce:transition-none motion-reduce:hover:translate-y-0',
        selectedSet.has(doc.id)
          ? 'border-primary/60 ring-2 ring-primary/15'
          : 'border-border',
        openMenuId === doc.id ? 'z-20' : '',
        isDeleting(doc.id) ? 'pointer-events-none opacity-50' : '',
      ]"
    >
      <!-- 卡片顶行：彩色折角文件图标 + 悬浮复选框 & `⋯` 菜单 -->
      <div class="mb-3 flex items-start justify-between gap-2">
        <DocTypeIcon :type="doc.doc_type" size="lg" />

        <div
          class="flex items-center gap-1.5"
          data-test="doc-menu-wrap"
        >
          <input
            v-if="selectable"
            type="checkbox"
            :data-test="`document-select-${doc.id}`"
            :checked="selectedSet.has(doc.id)"
            :disabled="doc.index_status !== 'ready' || isDeleting(doc.id)"
            :aria-label="t('knowledge.table.selectDocAria', { title: doc.title })"
            :title="
              doc.index_status === 'ready'
                ? t('knowledge.table.selectReadyTitleGrid')
                : t('knowledge.table.selectNotReadyTitleGrid')
            "
            class="size-4 cursor-pointer rounded accent-primary transition-opacity disabled:cursor-not-allowed disabled:opacity-30"
            :class="
              selectedSet.has(doc.id) || openMenuId === doc.id
                ? 'opacity-100'
                : 'opacity-80 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100'
            "
            @click.stop
            @change="emit('toggleSelect', doc.id)"
          />

          <div class="relative">
            <button
              type="button"
              :data-test="`document-actions-${doc.id}`"
              :disabled="isDeleting(doc.id)"
              :aria-expanded="openMenuId === doc.id"
              aria-haspopup="menu"
              :aria-label="t('knowledge.table.actionsAria', { title: doc.title })"
              :title="
                isDeleting(doc.id)
                  ? t('knowledge.table.removingTitle')
                  : t('knowledge.table.moreActionsTitle')
              "
              class="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-all hover:border-border hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              :class="
                openMenuId === doc.id || isDeleting(doc.id)
                  ? 'border-border bg-muted text-foreground opacity-100'
                  : 'opacity-80 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100'
              "
              @click.stop="toggleMenu(doc.id)"
            >
              <Loader2
                v-if="isDeleting(doc.id)"
                :size="14"
                class="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <Ellipsis v-else :size="15" aria-hidden="true" />
            </button>

            <!-- 卡片 `⋯` 收纳操作浮层 -->
            <Transition name="vp-fade-micro">
              <div
                v-if="openMenuId === doc.id"
                :data-test="`document-menu-${doc.id}`"
                role="menu"
                class="absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-border-strong bg-popover p-1.5 text-popover-foreground shadow-raised"
                @click.stop
              >
                <template v-if="confirming !== doc.id">
                  <template v-if="doc.index_status === 'ready'">
                    <button
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                      @click="handleStartTask(doc.id)"
                    >
                      <Sparkles :size="13" class="shrink-0 text-primary" aria-hidden="true" />
                      <span>{{ t("knowledge.table.actions.startTask") }}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                      @click="handleStartExtraction(doc.id)"
                    >
                      <Table2 :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>{{ t("knowledge.table.actions.addToExtraction") }}</span>
                    </button>
                    <div class="my-1 h-px bg-border/70" />
                  </template>

                  <button
                    type="button"
                    role="menuitem"
                    :data-test="`document-delete-${doc.id}`"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                    @click="confirming = doc.id"
                  >
                    <Trash2 :size="13" :stroke-width="1.5" aria-hidden="true" />
                    <span>{{ t("knowledge.table.actions.removeFromKb") }}</span>
                  </button>
                </template>

                <div v-else class="space-y-2 rounded-lg bg-destructive/6 p-2">
                  <p class="text-[11px] leading-4 text-foreground/90">
                    {{ t("knowledge.table.deleteMenuConfirmText") }}
                  </p>
                  <div class="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      :data-test="`document-delete-cancel-${doc.id}`"
                      class="inline-flex h-6 items-center rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                      @click="confirming = null"
                    >
                      {{ t("common.actions.cancel") }}
                    </button>
                    <button
                      type="button"
                      :data-test="`document-delete-confirm-${doc.id}`"
                      class="inline-flex h-6 items-center rounded-md bg-destructive px-2 text-[11px] font-medium text-destructive-foreground transition-opacity hover:opacity-90"
                      @click="confirmRemove(doc.id)"
                    >
                      {{ t("knowledge.table.deleteMenuConfirmBtn") }}
                    </button>
                  </div>
                </div>
              </div>
            </Transition>
          </div>
        </div>
      </div>

      <!-- 卡片主体：标题 + 可选副文件名称 + 失败提示 -->
      <div class="mb-3 min-w-0 flex-1 space-y-1">
        <h3
          class="line-clamp-2 text-[14.5px] font-semibold leading-snug text-foreground"
          :title="doc.title"
        >
          {{ doc.title }}
        </h3>
        <p
          v-if="shouldShowOriginalName(doc)"
          :data-test="`doc-original-name-${doc.id}`"
          class="truncate text-[11.5px] text-muted-foreground"
          :title="doc.original_name ?? ''"
        >
          {{ doc.original_name }}
        </p>
        <p
          v-if="doc.index_status === 'failed'"
          class="line-clamp-2 pt-0.5 text-[11.5px] text-destructive"
        >
          {{
            doc.failure_reason
              ? t("knowledge.table.indexFailedWithReason", { reason: doc.failure_reason })
              : t("knowledge.table.indexFailed")
          }}
        </p>
      </div>

      <!-- 卡片底栏：来源 · 分块数 · 状态点 · 短日期 -->
      <div
        class="mt-auto flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-[11.5px] text-muted-foreground"
      >
        <div class="flex min-w-0 items-center gap-1.5 truncate">
          <span class="truncate">{{ docSourceLabel(doc.source) }}</span>
          <span aria-hidden="true">·</span>
          <span class="shrink-0 tabular-nums">{{
            t("knowledge.table.chunksCount", { count: doc.chunk_count })
          }}</span>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <span class="inline-flex items-center gap-1" :class="statusMeta(doc.index_status).labelClass">
            <span class="size-1.5 rounded-full" :class="statusMeta(doc.index_status).dot" aria-hidden="true" />
            <span>{{ statusMeta(doc.index_status).label }}</span>
          </span>
          <span
            v-if="doc.created_at"
            class="tabular-nums text-muted-foreground/75"
            :title="formatDateTime(doc.created_at)"
          >
            {{ formatShortDate(doc.created_at) }}
          </span>
        </div>
      </div>
    </article>
  </div>

  <!-- 视图 2：高密度现代表格视图 -->
  <div v-else class="relative w-full overflow-x-auto rounded-2xl border border-border bg-card">
    <table class="w-full border-collapse text-sm" data-test="document-table">
      <thead>
        <tr class="border-b border-border text-left">
          <th v-if="selectable" scope="col" class="w-9 px-3 py-2.5">
            <input
              type="checkbox"
              data-test="document-select-all"
              :checked="allReadySelected"
              :disabled="!readyDocuments.length"
              :aria-label="t('knowledge.table.selectAllAria')"
              class="accent-primary"
              @change="emit('toggleSelectAll')"
            />
          </th>
          <th scope="col" class="px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground">
            {{ t("knowledge.table.columns.title") }}
          </th>
          <th scope="col" class="w-20 px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground">
            {{ t("knowledge.table.columns.type") }}
          </th>
          <th
            v-if="showSource"
            scope="col"
            data-test="doc-col-source"
            class="w-24 px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground"
          >
            {{ t("knowledge.table.columns.source") }}
          </th>
          <th scope="col" class="w-24 px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground">
            {{ t("knowledge.table.columns.status") }}
          </th>
          <th scope="col" class="w-18 px-3 py-2.5 text-right text-xs font-medium whitespace-nowrap text-muted-foreground">
            {{ t("knowledge.table.columns.chunks") }}
          </th>
          <th
            scope="col"
            class="w-36 px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground max-lg:hidden"
          >
            {{ t("knowledge.table.columns.createdAt") }}
          </th>
          <th scope="col" class="w-12 px-2 py-2.5">
            <span class="sr-only">{{ t("knowledge.table.columns.actions") }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(doc, idx) in documents"
          :key="doc.id"
          :data-test="`document-row-${doc.id}`"
          :aria-busy="isDeleting(doc.id) ? 'true' : undefined"
          :data-deleting="isDeleting(doc.id) ? 'true' : undefined"
          :class="[
            'group border-b border-border/80 align-middle transition-colors last:border-b-0 hover:bg-muted/35',
            isDeleting(doc.id) ? 'pointer-events-none opacity-50' : '',
          ]"
        >
          <td v-if="selectable" class="px-3 py-2.5" :data-label="t('knowledge.table.columns.select')">
            <input
              type="checkbox"
              :data-test="`document-select-${doc.id}`"
              :checked="selectedSet.has(doc.id)"
              :disabled="doc.index_status !== 'ready' || isDeleting(doc.id)"
              :aria-label="t('knowledge.table.selectDocAria', { title: doc.title })"
              :title="
                doc.index_status === 'ready'
                  ? t('knowledge.table.selectReadyTitleList')
                  : t('knowledge.table.selectNotReadyTitleList')
              "
              class="accent-primary"
              @change="emit('toggleSelect', doc.id)"
            />
          </td>
          <td class="px-3 py-2.5" :data-label="t('knowledge.table.columns.title')">
            <div class="flex items-center gap-2.5">
              <DocTypeIcon :type="doc.doc_type" size="sm" />
              <div class="min-w-0">
                <span class="block font-medium text-foreground" :title="doc.title">
                  {{ doc.title }}
                </span>
                <span
                  v-if="shouldShowOriginalName(doc)"
                  :data-test="`doc-original-name-${doc.id}`"
                  class="mt-0.5 block truncate text-xs text-muted-foreground"
                  :title="doc.original_name ?? ''"
                >
                  {{ doc.original_name }}
                </span>
              </div>
            </div>
          </td>
          <td class="px-3 py-2.5" :data-label="t('knowledge.table.columns.type')">
            <Badge variant="outline">{{ docTypeLabel(doc.doc_type) }}</Badge>
          </td>
          <td
            v-if="showSource"
            class="px-3 py-2.5 whitespace-nowrap text-xs text-muted-foreground"
            :data-label="t('knowledge.table.columns.source')"
          >
            {{ docSourceLabel(doc.source) }}
          </td>
          <td class="px-3 py-2.5" :data-label="t('knowledge.table.columns.status')">
            <span class="inline-flex items-center gap-1.5 text-xs" :class="statusMeta(doc.index_status).labelClass">
              <span class="size-1.5 rounded-full" :class="statusMeta(doc.index_status).dot" aria-hidden="true" />
              <span>{{ statusMeta(doc.index_status).label }}</span>
            </span>
            <span
              v-if="doc.index_status === 'failed'"
              class="mt-1 block text-xs text-destructive"
            >
              {{
                doc.failure_reason
                  ? t("knowledge.table.indexFailedWithReason", { reason: doc.failure_reason })
                  : t("knowledge.table.indexFailed")
              }}
            </span>
          </td>
          <td
            class="px-3 py-2.5 text-right text-muted-foreground tabular-nums"
            :data-label="t('knowledge.table.columns.chunks')"
          >
            {{ doc.chunk_count }}
          </td>
          <td
            class="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground max-lg:hidden"
            :data-label="t('knowledge.table.columns.createdAt')"
          >
            {{ formatDateTime(doc.created_at) }}
          </td>
          <td class="px-2 py-2.5" :data-label="t('knowledge.table.columns.actions')" data-test="doc-menu-wrap">
            <div class="relative flex shrink-0 items-center justify-end">
              <button
                type="button"
                :data-test="`document-actions-${doc.id}`"
                :disabled="isDeleting(doc.id)"
                :aria-expanded="openMenuId === doc.id"
                aria-haspopup="menu"
                :aria-label="t('knowledge.table.actionsAria', { title: doc.title })"
                :title="
                  isDeleting(doc.id)
                    ? t('knowledge.table.removingTitle')
                    : t('knowledge.table.moreActionsTitle')
                "
                class="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-all hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                :class="
                  openMenuId === doc.id || isDeleting(doc.id)
                    ? 'bg-muted text-foreground opacity-100'
                    : 'opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100'
                "
                @click.stop="toggleMenu(doc.id)"
              >
                <Loader2
                  v-if="isDeleting(doc.id)"
                  :size="14"
                  class="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <Ellipsis v-else :size="15" aria-hidden="true" />
              </button>

              <Transition name="vp-fade-micro">
                <div
                  v-if="openMenuId === doc.id"
                  :data-test="`document-menu-${doc.id}`"
                  role="menu"
                  class="absolute right-0 z-40 w-48 rounded-xl border border-border-strong bg-popover p-1.5 text-popover-foreground shadow-raised"
                  :class="
                    documents.length > 2 && idx >= documents.length - 2
                      ? 'bottom-full mb-1.5'
                      : 'top-full mt-1.5'
                  "
                  @click.stop
                >
                  <template v-if="confirming !== doc.id">
                    <template v-if="doc.index_status === 'ready'">
                      <button
                        type="button"
                        role="menuitem"
                        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                        @click="handleStartTask(doc.id)"
                      >
                        <Sparkles :size="13" class="shrink-0 text-primary" aria-hidden="true" />
                        <span>{{ t("knowledge.table.actions.startTask") }}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                        @click="handleStartExtraction(doc.id)"
                      >
                        <Table2 :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span>{{ t("knowledge.table.actions.addToExtraction") }}</span>
                      </button>
                      <div class="my-1 h-px bg-border/70" />
                    </template>

                    <button
                      type="button"
                      role="menuitem"
                      :data-test="`document-delete-${doc.id}`"
                      class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                      @click="confirming = doc.id"
                    >
                      <Trash2 :size="13" :stroke-width="1.5" aria-hidden="true" />
                      <span>{{ t("knowledge.table.actions.removeFromKb") }}</span>
                    </button>
                  </template>

                  <div v-else class="space-y-2 rounded-lg bg-destructive/6 p-2">
                    <p class="text-[11px] leading-4 text-foreground/90">
                      {{ t("knowledge.table.deleteMenuConfirmText") }}
                    </p>
                    <div class="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        :data-test="`document-delete-cancel-${doc.id}`"
                        class="inline-flex h-6 items-center rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                        @click="confirming = null"
                      >
                        {{ t("common.actions.cancel") }}
                      </button>
                      <button
                        type="button"
                        :data-test="`document-delete-confirm-${doc.id}`"
                        class="inline-flex h-6 items-center rounded-md bg-destructive px-2 text-[11px] font-medium text-destructive-foreground transition-opacity hover:opacity-90"
                        @click="confirmRemove(doc.id)"
                      >
                        {{ t("knowledge.table.deleteMenuConfirmBtn") }}
                      </button>
                    </div>
                  </div>
                </div>
              </Transition>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
