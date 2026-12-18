<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, CircleHelp, FolderUp, Loader2, Trash2, Upload, UploadCloud, X } from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import ChunkStrategySelect, {
  getChunkStrategyOption,
} from "@/components/knowledge/ChunkStrategySelect.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toastInfo, toastSuccess } from "@/lib/toast";
import { useKnowledgeStore } from "@/stores/knowledge";
import type { ChunkStrategy } from "@/api/types";
import {
  collectFilesFromDataTransfer,
  defaultTitleFromFile,
  filterSupportedFiles,
  MAX_BATCH_FILES,
  type SkippedFile,
} from "@/utils/file-drop";

// 上传工具：支持多文件选择、文件夹递归导入与拖拽入队，保留单文件既有表单与 E2E 契约
const MAX_BYTES = 30 * 1024 * 1024;
const ACCEPTED = [".pdf", ".docx", ".md", ".markdown", ".txt"] as const;

type QueueItemStatus = "pending" | "uploading" | "done" | "error";

interface UploadQueueItem {
  id: string;
  file: File;
  title: string;
  status: QueueItemStatus;
  progress: number;
  error?: string;
}

const emit = defineEmits<{
  uploaded: [];
  "drag-settled": [];
}>();
const { t } = useI18n();
const store = useKnowledgeStore();

const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
const queue = ref<UploadQueueItem[]>([]);
const skippedFiles = ref<SkippedFile[]>([]);
const skippedExpanded = ref(false);
const singleInvalidFile = ref<File | null>(null);
const title = ref("");
const strategy = ref<ChunkStrategy>("recursive");
const settingsOpen = ref(false);
const hintPinned = ref(false);
const strategyMenuOpen = ref(false);
const currentStrategyMeta = computed(() => getChunkStrategyOption(strategy.value, t));

function onStrategyOpenChange(open: boolean) {
  strategyMenuOpen.value = open;
  if (open) {
    hintPinned.value = false;
  }
}
const localError = ref<string | null>(null);
const isCardDragOver = ref(false);
let cardDragDepth = 0;
let seq = 0;

function resetFileInput() {
  if (fileInput.value) {
    fileInput.value.value = "";
  }
}

function openFilePicker() {
  if (store.uploading) return;
  fileInput.value?.click();
}

const isBatchMode = computed(() => queue.value.length > 1);
const showQueue = computed(
  () => queue.value.length > 1 || queue.value.some((item) => item.status === "error"),
);
const hasPendingOrFailed = computed(() => queue.value.some((item) => item.status !== "done"));
const showAdvancedBar = computed(
  () =>
    settingsOpen.value ||
    queue.value.length > 0 ||
    store.uploading ||
    Boolean(singleInvalidFile.value) ||
    Boolean(localError.value) ||
    Boolean(store.error) ||
    skippedFiles.value.length > 0,
);

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function singleFileError(file: File): string | null {
  if (extensionOf(file.name) === ".caj") {
    return t("knowledge.upload.cajHint");
  }
  if (!ACCEPTED.includes(extensionOf(file.name) as (typeof ACCEPTED)[number])) {
    return t("knowledge.upload.errors.unsupportedFormat", { formats: ACCEPTED.join(" / ") });
  }
  if (file.size > MAX_BYTES) {
    return t("knowledge.upload.errors.fileTooLarge");
  }
  return null;
}

/** 将 file-drop 返回的原始过滤原因映射为当前语言的可读文案。 */
function displaySkippedReason(item: SkippedFile): string {
  if (extensionOf(item.name) === ".caj") {
    return t("knowledge.upload.cajHint");
  }
  /* i18n-ignore-start */
  if (item.reason === "格式不支持") {
    return t("knowledge.upload.skippedReasons.unsupported");
  }
  if (item.reason === "超过 30 MB 上限") {
    return t("knowledge.upload.skippedReasons.tooLarge");
  }
  const maxMatch = item.reason.match(/^单批最多\s+(\d+)\s+个文件$/);
  /* i18n-ignore-end */
  if (maxMatch) {
    return t("knowledge.upload.skippedReasons.tooMany", { count: Number(maxMatch[1]) });
  }
  return item.reason;
}

/**
 * 接收外部（文件选择器、文件夹、拖拽区、全页拖拽蒙层）传入的文件列表：
 * 过滤非法格式、隐藏/临时文件与超限文件后合并入队列。
 */
function enqueueFiles(rawFiles: File[], replaceWhenSingleEmpty = false) {
  if (!rawFiles.length) return;

  // 单文件兼容：队列为空（或单选重选）且只选了 1 个非法文件时记住该文件并展示校验错误
  if ((queue.value.length === 0 || replaceWhenSingleEmpty) && rawFiles.length === 1) {
    const singleErr = singleFileError(rawFiles[0]);
    if (singleErr) {
      if (replaceWhenSingleEmpty) {
        queue.value = [];
      }
      singleInvalidFile.value = rawFiles[0];
      localError.value = singleErr;
      skippedFiles.value = [];
      return;
    }
  }

  singleInvalidFile.value = null;
  localError.value = null;
  const remainingSlots = Math.max(0, MAX_BATCH_FILES - queue.value.length);
  const { valid, skipped } = filterSupportedFiles(
    rawFiles,
    ACCEPTED,
    MAX_BYTES,
    remainingSlots || MAX_BATCH_FILES,
  );
  skippedFiles.value = skipped;
  skippedExpanded.value = false;

  if (!valid.length) {
    if (skipped.length > 0 && queue.value.length === 0) {
      localError.value = t("knowledge.upload.errors.allSkipped", { count: skipped.length });
    }
    return;
  }

  // 若此前处于单文件选择、且通过原生单/多选触发，允许与已有非重复文件合并或直接初始化
  const existingKeys = new Set(
    queue.value.map((item) => `${item.file.webkitRelativePath || item.file.name}::${item.file.size}`),
  );
  const additions: UploadQueueItem[] = [];
  for (const file of valid) {
    const key = `${file.webkitRelativePath || file.name}::${file.size}`;
    if (!replaceWhenSingleEmpty && existingKeys.has(key)) continue;
    existingKeys.add(key);
    seq += 1;
    additions.push({
      id: `q-${seq}`,
      file,
      title: defaultTitleFromFile(file),
      status: "pending",
      progress: 0,
    });
  }

  if (replaceWhenSingleEmpty && queue.value.length <= 1 && additions.length >= 1) {
    queue.value = additions;
  } else {
    queue.value = [...queue.value, ...additions];
  }

  if (queue.value.length === 1) {
    title.value = title.value.trim() || queue.value[0].title;
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (!files.length) return;
  // 从文件选择器重选时，若先前不是批量队列则替换当前选择，避免旧的单个错误文件残留
  const replace = queue.value.length <= 1;
  if (replace && files.length === 1) {
    title.value = "";
  }
  enqueueFiles(files, replace);
}

function onFolderChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (files.length) {
    enqueueFiles(files);
  }
  input.value = "";
}

function onCardDragEnter() {
  cardDragDepth += 1;
  isCardDragOver.value = true;
}

function onCardDragLeave() {
  cardDragDepth = Math.max(0, cardDragDepth - 1);
  if (cardDragDepth === 0) {
    isCardDragOver.value = false;
  }
}

async function onDrop(event: DragEvent) {
  cardDragDepth = 0;
  isCardDragOver.value = false;
  emit("drag-settled");
  const files = await collectFilesFromDataTransfer(event.dataTransfer);
  if (files.length) {
    enqueueFiles(files);
  }
}

function removeQueueItem(id: string) {
  const index = queue.value.findIndex((item) => item.id === id);
  if (index < 0) return;
  const removed = queue.value[index]!;
  const prevTitle = title.value;
  queue.value = queue.value.filter((item) => item.id !== id);
  if (queue.value.length === 0) {
    title.value = "";
    resetFileInput();
  } else if (queue.value.length === 1) {
    title.value = queue.value[0].title;
  }
  toastInfo(t("knowledge.upload.toast.removedFromQueue", { name: removed.file.name }), {
    duration: 5000,
    action: {
      label: t("knowledge.upload.toast.undo"),
      onClick: () => {
        if (queue.value.some((item) => item.id === removed.id)) return;
        const next = queue.value.slice();
        next.splice(Math.min(index, next.length), 0, removed);
        queue.value = next;
        if (next.length === 1) {
          title.value = prevTitle || removed.title;
        }
      },
    },
  });
}

function resetQueueState() {
  queue.value = [];
  skippedFiles.value = [];
  singleInvalidFile.value = null;
  localError.value = null;
  title.value = "";
  resetFileInput();
}

function clearQueueWithUndo() {
  if (!queue.value.length) {
    resetQueueState();
    return;
  }
  const snapItems = [...queue.value];
  const snapSkipped = [...skippedFiles.value];
  const snapTitle = title.value;
  resetQueueState();
  toastInfo(t("knowledge.upload.toast.clearedQueue", { count: snapItems.length }), {
    duration: 5000,
    action: {
      label: t("knowledge.upload.toast.undo"),
      onClick: () => {
        queue.value = snapItems;
        skippedFiles.value = snapSkipped;
        title.value = snapTitle;
      },
    },
  });
}

async function handleSubmit() {
  if (!queue.value.length) {
    localError.value = singleInvalidFile.value
      ? singleFileError(singleInvalidFile.value) ?? t("knowledge.upload.errors.selectFileFirst")
      : t("knowledge.upload.errors.selectFileFirst");
    return;
  }

  // 单文件分支：100% 沿用 store.upload，兼容原有单文件校验与进度提示
  if (queue.value.length === 1) {
    const single = queue.value[0];
    const invalid = singleFileError(single.file);
    if (invalid) {
      localError.value = invalid;
      return;
    }
    if (!title.value.trim()) {
      localError.value = t("knowledge.upload.errors.titleRequired");
      return;
    }
    localError.value = null;
    try {
      const uploaded = (await store.upload(single.file, title.value.trim(), strategy.value)) as
        | { index_status?: string }
        | undefined;
      resetQueueState();
      toastSuccess(
        uploaded?.index_status === "ready"
          ? t("knowledge.upload.toast.uploadedReady")
          : t("knowledge.upload.toast.uploadedIndexing"),
      );
      emit("uploaded");
    } catch (caught) {
      localError.value = (caught as Error).message || t("knowledge.upload.errors.uploadFailed");
    }
    return;
  }

  // 批量分支：仅提交未完成的项，并发受 store.uploadBatch 控制，保留失败项供重试
  const pendingItems = queue.value.filter((item) => item.status !== "done");
  if (!pendingItems.length) return;

  localError.value = null;
  for (const item of pendingItems) {
    item.status = "uploading";
    item.progress = 0;
    item.error = undefined;
  }

  const { succeeded, failed } = await store.uploadBatch(
    pendingItems.map((item) => ({ id: item.id, file: item.file, title: item.title })),
    strategy.value,
    {
      onProgress: (id, percent) => {
        const target = queue.value.find((item) => item.id === id);
        if (target) {
          target.progress = percent;
        }
      },
      onItemDone: (id, ok, errorMessage) => {
        const target = queue.value.find((item) => item.id === id);
        if (!target) return;
        target.status = ok ? "done" : "error";
        target.progress = ok ? 100 : target.progress;
        target.error = errorMessage;
      },
    },
  );

  // 移除成功条目，仅保留失败条目方便用户重试
  queue.value = queue.value.filter((item) => item.status !== "done");
  if (queue.value.length === 0) {
    resetFileInput();
    title.value = "";
  } else if (queue.value.length === 1) {
    title.value = queue.value[0].title;
  }

  if (succeeded > 0) {
    toastSuccess(t("knowledge.upload.toast.batchSuccess", { count: succeeded }));
    emit("uploaded");
  }
  if (failed > 0) {
    localError.value = t("knowledge.upload.errors.batchPartialFailed", { count: failed });
  }
}

defineExpose({
  enqueueFiles,
  openFilePicker,
});
</script>

<template>
  <form
    :class="[
      'mb-4 rounded-2xl border border-dashed transition-colors',
      isCardDragOver
        ? 'border-primary bg-primary/[0.06]'
        : 'border-border-strong/75 bg-muted/25 hover:border-primary/45 hover:bg-primary/[0.02]',
    ]"
    data-test="document-upload"
    @submit.prevent="handleSubmit"
    @dragenter.prevent="onCardDragEnter"
    @dragover.prevent
    @dragleave="onCardDragLeave"
    @drop.stop.prevent="onDrop"
  >
    <!-- 原生文件与文件夹输入（供按钮与 E2E 测试直接触发） -->
    <input
      id="document-file"
      ref="fileInput"
      data-test="document-file"
      type="file"
      :accept="ACCEPTED.join(',')"
      multiple
      class="sr-only"
      @change="onFileChange"
    />
    <input
      ref="folderInput"
      type="file"
      webkitdirectory
      directory
      multiple
      class="sr-only"
      data-test="document-folder-input"
      @change="onFolderChange"
    />

    <!-- 方案 C：默认 48px 单行极简轻拖放条 -->
    <div class="flex min-h-12 flex-wrap items-center justify-between gap-2 px-4 py-2">
      <button
        type="button"
        class="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
        :disabled="store.uploading"
        @click="openFilePicker"
      >
        <UploadCloud :size="16" class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="truncate text-xs text-muted-foreground">
          <span class="font-medium text-foreground/85">
            {{
              queue.length === 1
                ? queue[0].file.name
                : queue.length > 1
                  ? t("knowledge.upload.dropzoneSelected", { count: queue.length })
                  : t("knowledge.upload.dropzoneIdle")
            }}
          </span>
          <span class="hidden sm:inline">{{
            t("knowledge.upload.defaultStrategySuffix", { strategy: currentStrategyMeta.shortLabel })
          }}</span>
        </span>
      </button>

      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-test="document-folder"
          class="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          :disabled="store.uploading"
          @click="folderInput?.click()"
        >
          <FolderUp :size="13" aria-hidden="true" />
          <span class="hidden sm:inline">{{ t("knowledge.upload.pickFolder") }}</span>
        </button>
        <button
          type="button"
          data-test="document-settings-toggle"
          :aria-expanded="settingsOpen"
          class="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-background/85 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          @click="settingsOpen = !settingsOpen"
        >
          <span>{{ t("knowledge.upload.chunkSettings") }}</span>
          <ChevronDown
            :size="12"
            class="transition-transform duration-150 motion-reduce:transition-none"
            :class="settingsOpen ? 'rotate-180' : ''"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>

    <!-- 展开设置/队列区（用 v-show 保持 DOM 稳定以兼容自动化表单测试） -->
    <div v-show="showAdvancedBar" class="space-y-3 border-t border-border/70 px-4 py-3">
      <div class="flex flex-wrap items-end gap-3">
        <div class="grid min-w-48 flex-1 gap-1.5">
          <Label for="document-title" class="text-xs text-muted-foreground">{{
            t("knowledge.upload.titleLabel")
          }}</Label>
          <Input
            v-if="!isBatchMode"
            id="document-title"
            v-model="title"
            data-test="document-title"
            type="text"
            maxlength="256"
            class="h-9 rounded-lg"
            :placeholder="t('knowledge.upload.titleInputPlaceholder')"
          />
          <Input
            v-else
            id="document-title"
            data-test="document-title"
            type="text"
            disabled
            class="h-9 rounded-lg"
            :model-value="t('knowledge.upload.batchTitleValue', { count: queue.length })"
          />
        </div>

        <div class="grid gap-1.5">
          <div class="flex items-center gap-1.5">
            <Label for="document-strategy" class="text-xs text-muted-foreground">{{
              t("knowledge.upload.strategyLabel")
            }}</Label>
            <div class="group/hint relative inline-flex items-center">
              <button
                type="button"
                data-test="strategy-hint-trigger"
                :aria-label="t('knowledge.upload.strategyHintAria')"
                :aria-expanded="hintPinned"
                class="inline-flex size-4 cursor-help items-center justify-center rounded-full text-muted-foreground/75 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="hintPinned = !hintPinned"
                @blur="hintPinned = false"
                @keydown.esc.stop="hintPinned = false"
              >
                <CircleHelp :size="13" aria-hidden="true" />
              </button>
              <div
                role="tooltip"
                data-test="strategy-hint"
                :class="[
                  'pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 w-64 -translate-x-1/2 rounded-xl border border-border-strong bg-popover px-3 py-2 text-xs leading-5 text-popover-foreground shadow-raised transition-opacity duration-150',
                  strategyMenuOpen
                    ? 'opacity-0'
                    : hintPinned
                      ? 'opacity-100'
                      : 'opacity-0 group-hover/hint:opacity-100 group-focus-within/hint:opacity-100',
                ]"
              >
                <p class="font-medium text-foreground">{{ currentStrategyMeta.shortLabel }}</p>
                <p class="mt-0.5 text-muted-foreground">{{ currentStrategyMeta.hint }}</p>
              </div>
            </div>
          </div>

          <ChunkStrategySelect
            id="document-strategy"
            v-model="strategy"
            :disabled="store.uploading"
            @open-change="onStrategyOpenChange"
          />
        </div>

        <Button
          data-test="document-submit"
          type="submit"
          class="h-9 rounded-lg px-4"
          :disabled="store.uploading || (isBatchMode && !hasPendingOrFailed)"
        >
          <Loader2 v-if="store.uploading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Upload v-else :size="15" aria-hidden="true" />
          <span>
            {{
              store.uploading
                ? isBatchMode
                  ? t("knowledge.upload.batchUploading", { progress: store.uploadProgress })
                  : store.uploadProgress >= 100
                    ? t("knowledge.upload.parsingAndIndexing")
                    : t("knowledge.upload.uploadingPercent", { progress: store.uploadProgress })
                : isBatchMode
                  ? t("knowledge.upload.uploadAll", { count: queue.length })
                  : t("knowledge.upload.uploadBtn")
            }}
          </span>
        </Button>
      </div>

      <!-- 多文件待上传队列（批量留存失败项时仅剩 1 篇也保留展示原因） -->
      <div
        v-if="showQueue"
        data-test="upload-queue"
        class="rounded-xl border border-border bg-background/70 p-2.5"
      >
        <div class="mb-2 flex items-center justify-between text-xs text-muted-foreground">
          <span>{{
            t("knowledge.upload.queueHeader", { count: queue.length, max: MAX_BATCH_FILES })
          }}</span>
          <button
            v-if="!store.uploading"
            type="button"
            data-test="upload-queue-clear"
            class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            @click="clearQueueWithUndo"
          >
            <Trash2 :size="12" :stroke-width="1.5" aria-hidden="true" />
            {{ t("knowledge.upload.clearQueue") }}
          </button>
        </div>
        <ul class="max-h-48 space-y-1.5 overflow-y-auto pr-1">
          <li
            v-for="item in queue"
            :key="item.id"
            class="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
          >
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium text-foreground">{{ item.file.name }}</p>
              <p v-if="item.error" class="truncate text-[11px] text-destructive">
                {{ item.error }}
              </p>
            </div>
            <span class="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {{ formatSize(item.file.size) }}
            </span>
            <span
              :class="[
                'shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums',
                item.status === 'error'
                  ? 'bg-destructive/10 text-destructive'
                  : item.status === 'done'
                    ? 'bg-success/10 text-success'
                    : item.status === 'uploading'
                      ? 'bg-primary/10 text-primary'
                      : 'bg-secondary text-secondary-foreground',
              ]"
            >
              {{
                item.status === "uploading"
                  ? item.progress >= 100
                    ? t("knowledge.upload.queueStatus.indexing")
                    : `${item.progress}%`
                  : item.status === "done"
                    ? t("knowledge.upload.queueStatus.done")
                    : item.status === "error"
                      ? t("knowledge.upload.queueStatus.error")
                      : t("knowledge.upload.queueStatus.pending")
              }}
            </span>
            <button
              v-if="!store.uploading"
              type="button"
              :aria-label="t('knowledge.upload.removeQueueItemAria')"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              @click="removeQueueItem(item.id)"
            >
              <X :size="13" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>

      <!-- 忽略/过滤文件温和提示（超过 1 项可展开查看全部明细） -->
      <div
        v-if="skippedFiles.length > 0"
        data-test="upload-skipped"
        class="space-y-1.5 rounded-xl border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="truncate">
            {{
              t("knowledge.upload.skippedSummary", {
                count: skippedFiles.length,
                name: skippedFiles[0].name,
                reason: displaySkippedReason(skippedFiles[0]),
              })
            }}
          </span>
          <div class="flex shrink-0 items-center gap-2">
            <button
              v-if="skippedFiles.length > 1"
              type="button"
              data-test="upload-skipped-toggle"
              class="text-primary underline-offset-2 hover:underline"
              @click="skippedExpanded = !skippedExpanded"
            >
              {{
                skippedExpanded
                  ? t("knowledge.upload.collapseDetails")
                  : t("knowledge.upload.expandDetails", { count: skippedFiles.length })
              }}
            </button>
            <button
              type="button"
              :aria-label="t('knowledge.upload.closeSkippedAria')"
              class="hover:text-foreground"
              @click="skippedFiles = []; skippedExpanded = false"
            >
              <X :size="13" aria-hidden="true" />
            </button>
          </div>
        </div>
        <ul
          v-if="skippedExpanded && skippedFiles.length > 1"
          data-test="upload-skipped-list"
          class="space-y-0.5 border-t border-border/60 pt-1.5 text-[11px]"
        >
          <li v-for="(item, idx) in skippedFiles" :key="`${item.name}-${idx}`" class="flex justify-between gap-2">
            <span class="truncate text-foreground">{{ item.name }}</span>
            <span class="shrink-0">{{ displaySkippedReason(item) }}</span>
          </li>
        </ul>
      </div>

      <div
        v-if="store.uploading"
        class="h-1.5 max-w-md overflow-hidden rounded-full bg-secondary"
        data-test="document-progress"
        role="progressbar"
        :aria-valuenow="store.uploadProgress"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="h-full w-full origin-left rounded-full bg-primary transition-transform duration-200 ease-out motion-reduce:transition-none"
          :style="{ transform: `scaleX(${Math.max(0, Math.min(100, store.uploadProgress)) / 100})` }"
        />
      </div>

      <ErrorBanner :message="localError" testid="upload-error" @dismiss="localError = null" />
      <ErrorBanner
        v-if="!localError && !isBatchMode"
        :message="store.error"
        testid="upload-error"
        @dismiss="store.error = null"
      />
    </div>
  </form>
</template>
