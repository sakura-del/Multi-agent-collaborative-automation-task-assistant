<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { Check, MapPin, MessageSquare, Pencil, RotateCcw, Trash2 } from "lucide-vue-next";

import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import {
  createAnnotation,
  deleteAnnotation,
  listAnnotations,
  reopenAnnotation,
  resolveAnnotation,
  updateAnnotation,
} from "@/api/collaboration";
import type { Annotation } from "@/api/types";

/**
 * 导师批注面板（Phase 2 · Task 6）。
 *
 * ## 为什么默认只做任务级批注
 *
 * 段落级批注需要任务详情页把 Markdown 拆段并逐段算指纹渲染气泡——那是
 * 另一块 UI（本组件的职责是「看/写批注」）。任务级批注已经覆盖导师最常见
 * 的用法（整体评价、要求补局限性/方法细节），段落级通过 `anchor_text`
 * 从任务详情页的段落气泡入口进来，本组件负责展示与状态管理。
 *
 * ## 已解决不删除
 *
 * `resolved_at` 只标记，不删行：导师要能看到历史意见（「这条我提过吗」）。
 * 所以列表**同时显示已解决与未解决**，用徽标区分，并提供「重新打开」。
 *
 * ## 权限决定按钮显隐（后端仍校验）
 *
 * - 作者本人：可删除自己的批注；
 * - 其他人：不显示删除（admin 由后端放行，但前端不主动暴露——
 *   管理动作走任务详情页的显式操作，避免误删导师意见）。
 *
 * ⚠️ 测试契约：`annotation-list` / `annotation-empty` / `annotation-error` /
 * `annotation-form` / `annotation-input` / `annotation-submit` /
 * `annotation-row-<id>` / `annotation-resolved-<id>` / `annotation-resolve-<id>` /
 * `annotation-reopen-<id>` / `annotation-delete-<id>`。
 */
const props = defineProps<{
  taskId: string;
  /** 当前用户 id（决定「删除 / 编辑」按钮是否显示）。 */
  currentUserId?: string;
  /**
   * 去掉自身外框与标题（2026-10-23 任务详情页改为侧边抽屉）。
   *
   * 抽屉自己已有标题栏与边框，面板再带一层会**重复显示「导师批注」**并多一圈框
   * （截图实测）。默认 `false` 保持既有调用方行为不变。
   */
  bare?: boolean;
}>();

const emit = defineEmits<{
  locateAnchor: [annotation: Annotation];
}>();

const annotations = ref<Annotation[]>([]);
const loading = ref(false);
const showSkeleton = useDelayedLoading(loading);
const error = ref<string | null>(null);
const busyIds = ref<Set<string>>(new Set());
const rollbackFlashId = ref<string | null>(null);
let rollbackTimer: ReturnType<typeof setTimeout> | null = null;
const deferredUndo = useDeferredUndo();

function isBusy(annotationId: string): boolean {
  return busyIds.value.has(annotationId);
}

function setBusy(annotationId: string, busy: boolean) {
  const next = new Set(busyIds.value);
  if (busy) {
    next.add(annotationId);
  } else {
    next.delete(annotationId);
  }
  busyIds.value = next;
}

function triggerRollbackFlash(annotationId: string) {
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
  rollbackFlashId.value = annotationId;
  rollbackTimer = setTimeout(() => {
    rollbackTimer = null;
    rollbackFlashId.value = null;
  }, 800);
}

onBeforeUnmount(() => {
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
});

const draft = ref("");
const submitting = ref(false);
const filterMode = ref<"all" | "unresolved">("all");
const editingId = ref<string | null>(null);
const editDraft = ref("");
const savingEdit = ref(false);

const unresolvedCount = computed(
  () => annotations.value.filter((item) => !item.resolved_at).length
);

const visibleAnnotations = computed(() =>
  filterMode.value === "unresolved"
    ? annotations.value.filter((item) => !item.resolved_at)
    : annotations.value,
);

onMounted(() => {
  void refresh();
});

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    annotations.value = await listAnnotations(props.taskId);
  } catch (err) {
    error.value = (err as Error).message || "批注加载失败";
  } finally {
    loading.value = false;
  }
}

async function submit() {
  const content = draft.value.trim();
  if (!content) {
    return;
  }
  submitting.value = true;
  error.value = null;
  try {
    const created = await createAnnotation(props.taskId, {
      anchor_type: "task",
      content,
    });
    annotations.value = [...annotations.value, created];
    draft.value = "";
    toastSuccess("已添加批注");
  } catch (err) {
    error.value = (err as Error).message || "批注提交失败";
  } finally {
    submitting.value = false;
  }
}

async function toggleResolved(annotation: Annotation) {
  const id = annotation.annotation_id;
  if (isBusy(id)) return;
  setBusy(id, true);
  error.value = null;
  const prevResolvedAt = annotation.resolved_at;
  // 0ms 乐观切换解决状态与待处理计数，失败时原位回滚并轻红闪烁提醒
  annotation.resolved_at = prevResolvedAt ? null : new Date().toISOString();
  try {
    const updated = prevResolvedAt
      ? await reopenAnnotation(props.taskId, id)
      : await resolveAnnotation(props.taskId, id);
    annotations.value = annotations.value.map((item) =>
      item.annotation_id === updated.annotation_id ? updated : item
    );
  } catch (err) {
    annotation.resolved_at = prevResolvedAt;
    triggerRollbackFlash(id);
    const msg = (err as Error).message || "状态更新失败";
    error.value = msg;
    toastError(msg);
  } finally {
    setBusy(id, false);
  }
}

function restoreAt(target: Annotation, index: number) {
  if (annotations.value.some((item) => item.annotation_id === target.annotation_id)) return;
  const next = annotations.value.slice();
  next.splice(Math.min(index, next.length), 0, target);
  annotations.value = next;
}

function removeWithUndo(annotation: Annotation) {
  const id = annotation.annotation_id;
  if (isBusy(id)) return;
  error.value = null;
  const idx = annotations.value.findIndex((item) => item.annotation_id === id);
  if (idx < 0) return;
  annotations.value = annotations.value.filter((item) => item.annotation_id !== id);
  const handle = deferredUndo.schedule({
    key: id,
    delayMs: 5000,
    commit: () => deleteAnnotation(props.taskId, id),
    onUndo: () => {
      restoreAt(annotation, idx);
    },
    onCommitError: (err) => {
      restoreAt(annotation, idx);
      triggerRollbackFlash(id);
      const msg = (err as Error).message || "删除失败";
      error.value = msg;
      toastError(msg);
    },
  });
  toastInfo("已删除批注", {
    duration: 5000,
    action: {
      label: "撤回",
      onClick: () => {
        handle.undo();
      },
    },
  });
}

function canDelete(annotation: Annotation): boolean {
  return Boolean(props.currentUserId) && annotation.author_id === props.currentUserId;
}

function startEdit(annotation: Annotation) {
  editingId.value = annotation.annotation_id;
  editDraft.value = annotation.content;
  error.value = null;
  void nextTick(() => {
    if (typeof document !== "undefined") {
      document
        .querySelector<HTMLTextAreaElement>(`[data-test="annotation-edit-input-${annotation.annotation_id}"]`)
        ?.focus?.();
    }
  });
}

function cancelEdit() {
  editingId.value = null;
  editDraft.value = "";
}

async function saveEdit(annotation: Annotation) {
  const id = annotation.annotation_id;
  const trimmed = editDraft.value.trim();
  if (!trimmed || savingEdit.value) return;
  if (trimmed === annotation.content) {
    cancelEdit();
    return;
  }
  savingEdit.value = true;
  error.value = null;
  try {
    const updated = await updateAnnotation(props.taskId, id, trimmed);
    annotations.value = annotations.value.map((item) =>
      item.annotation_id === updated.annotation_id ? updated : item,
    );
    cancelEdit();
    toastSuccess("已更新批注");
  } catch (err) {
    const msg = (err as Error).message || "更新批注失败";
    error.value = msg;
    toastError(msg);
  } finally {
    savingEdit.value = false;
  }
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}
</script>

<template>
  <section :class="props.bare ? '' : 'rounded-lg border border-border bg-card'">
    <!-- bare 模式由外层（抽屉）提供标题栏，这里不再重复显示 -->
    <header
      v-if="!props.bare"
      class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2"
    >
      <h2 class="flex items-center gap-1.5 text-sm font-medium">
        <MessageSquare class="size-4" />
        导师批注
      </h2>
      <Badge v-if="unresolvedCount" variant="warning" class="tabular-nums">
        {{ unresolvedCount }} 条待处理
      </Badge>
      <Badge v-else-if="annotations.length" variant="success">全部已处理</Badge>
    </header>

    <!-- bare 模式下把「待处理」计数放到内容顶部（信息不丢失） -->
    <div v-else-if="unresolvedCount || annotations.length" class="mb-2 flex justify-end">
      <Badge v-if="unresolvedCount" variant="warning" class="tabular-nums">
        {{ unresolvedCount }} 条待处理
      </Badge>
      <Badge v-else variant="success">全部已处理</Badge>
    </div>

    <div :class="props.bare ? '' : 'px-3 py-2'">
      <ErrorBanner
        :message="error"
        testid="annotation-error"
        :retryable="true"
        :retrying="loading"
        @dismiss="error = null"
        @retry="refresh()"
      />

      <form class="mb-2" data-test="annotation-form" @submit.prevent="submit">
        <textarea
          v-model="draft"
          rows="2"
          placeholder="写一条批注（例如：请补充局限性讨论；Ctrl/Cmd + Enter 提交）"
          class="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          data-test="annotation-input"
          @keydown.ctrl.enter.prevent="submit"
          @keydown.meta.enter.prevent="submit"
        />
        <div class="mt-1 flex justify-end">
          <Button
            type="submit"
            size="sm"
            :disabled="submitting || !draft.trim()"
            data-test="annotation-submit"
          >
            {{ submitting ? "提交中…" : "添加批注" }}
          </Button>
        </div>
      </form>

      <div v-if="annotations.length" class="mb-2 flex flex-wrap items-center gap-1" role="group" aria-label="批注筛选">
        <button
          type="button"
          data-test="annotation-filter-all"
          :aria-pressed="filterMode === 'all'"
          class="rounded-md px-2 py-0.5 text-xs transition-colors tabular-nums"
          :class="filterMode === 'all' ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:text-foreground'"
          @click="filterMode = 'all'"
        >
          全部 ({{ annotations.length }})
        </button>
        <button
          type="button"
          data-test="annotation-filter-unresolved"
          :aria-pressed="filterMode === 'unresolved'"
          class="rounded-md px-2 py-0.5 text-xs transition-colors tabular-nums"
          :class="filterMode === 'unresolved' ? 'bg-warning/15 font-medium text-warning' : 'text-muted-foreground hover:text-foreground'"
          @click="filterMode = 'unresolved'"
        >
          待处理 ({{ unresolvedCount }})
        </button>
      </div>

      <div v-if="showSkeleton" class="space-y-2 py-2" aria-busy="true">
        <div class="h-14 animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none" />
        <div class="h-14 animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none" />
      </div>

      <EmptyState
        v-else-if="!loading && !showSkeleton && !annotations.length && !error"
        data-test="annotation-empty"
        title="还没有批注"
        description="导师可在任务详情页写批注；学生处理完可标记为已解决。"
      />

      <p
        v-else-if="annotations.length && !visibleAnnotations.length"
        data-test="annotation-filter-empty"
        class="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground"
      >
        待处理批注已全部解决，可切回「全部」查看历史记录。
      </p>

      <ul v-else-if="visibleAnnotations.length" class="divide-y divide-border" data-test="annotation-list">
        <li
          v-for="annotation in visibleAnnotations"
          :key="annotation.annotation_id"
          :class="[
            'py-2 transition-colors',
            rollbackFlashId === annotation.annotation_id
              ? 'rounded-md bg-destructive/5 px-2 ring-1 ring-destructive/60'
              : '',
          ]"
          :data-test="`annotation-row-${annotation.annotation_id}`"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs font-medium">
                  {{ annotation.author_name ?? "成员" }}
                </span>
                <Badge v-if="annotation.anchor_type === 'paragraph'" variant="outline">
                  段落<span v-if="annotation.anchor_key" class="ml-1 font-mono text-[10px] opacity-75">#{{ annotation.anchor_key.slice(0, 8) }}</span>
                </Badge>
                <button
                  v-if="annotation.anchor_type === 'paragraph'"
                  type="button"
                  :data-test="`annotation-locate-${annotation.annotation_id}`"
                  class="inline-flex items-center gap-0.5 text-[11px] text-primary underline-offset-2 hover:underline"
                  @click="emit('locateAnchor', annotation)"
                >
                  <MapPin class="size-3" aria-hidden="true" />
                  <span>定位原文</span>
                </button>
                <Badge
                  v-if="annotation.resolved_at"
                  variant="success"
                  :data-test="`annotation-resolved-${annotation.annotation_id}`"
                >
                  已解决
                </Badge>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {{ formatTime(annotation.created_at) }}
                </span>
              </div>
              <form
                v-if="editingId === annotation.annotation_id"
                class="mt-1.5 space-y-1.5"
                :data-test="`annotation-edit-form-${annotation.annotation_id}`"
                @submit.prevent="saveEdit(annotation)"
                @keydown.esc.stop.prevent="cancelEdit"
              >
                <textarea
                  v-model="editDraft"
                  rows="2"
                  :data-test="`annotation-edit-input-${annotation.annotation_id}`"
                  class="w-full rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  @keydown.ctrl.enter.prevent="saveEdit(annotation)"
                  @keydown.meta.enter.prevent="saveEdit(annotation)"
                />
                <div class="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    :disabled="savingEdit || !editDraft.trim()"
                    :data-test="`annotation-edit-save-${annotation.annotation_id}`"
                    @click="saveEdit(annotation)"
                  >
                    {{ savingEdit ? "保存中…" : "保存" }}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    :data-test="`annotation-edit-cancel-${annotation.annotation_id}`"
                    @click="cancelEdit"
                  >
                    取消
                  </Button>
                </div>
              </form>
              <p v-else class="mt-1 whitespace-pre-wrap text-sm">{{ annotation.content }}</p>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                :disabled="isBusy(annotation.annotation_id)"
                :data-test="`annotation-${annotation.resolved_at ? 'reopen' : 'resolve'}-${annotation.annotation_id}`"
                @click="toggleResolved(annotation)"
              >
                <component :is="annotation.resolved_at ? RotateCcw : Check" />
                {{ annotation.resolved_at ? "重新打开" : "标记已解决" }}
              </Button>
              <Button
                v-if="canDelete(annotation) && editingId !== annotation.annotation_id"
                variant="ghost"
                size="sm"
                :disabled="isBusy(annotation.annotation_id)"
                :data-test="`annotation-edit-${annotation.annotation_id}`"
                @click="startEdit(annotation)"
              >
                <Pencil />
                编辑
              </Button>
              <Button
                v-if="canDelete(annotation)"
                variant="ghost"
                size="sm"
                class="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                :disabled="isBusy(annotation.annotation_id)"
                :data-test="`annotation-delete-${annotation.annotation_id}`"
                @click="removeWithUndo(annotation)"
              >
                <Trash2 :size="14" :stroke-width="1.5" />
                删除
              </Button>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
