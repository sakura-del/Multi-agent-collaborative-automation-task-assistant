<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routeLocationKey } from "vue-router";
import {
  Film,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Send,
  X,
} from "lucide-vue-next";

import {
  submitFeedback,
  uploadFeedbackAttachment,
  type FeedbackAttachment,
  type FeedbackCategory,
} from "@/api/growth";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toastSuccess } from "@/lib/toast";

const MAX_ATTACHMENTS = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const ACCEPT_TYPES = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm";

interface PendingAttachment {
  localId: string;
  filename: string;
  kind: "image" | "video";
  size: number;
  previewUrl: string;
  progress: number;
  uploading: boolean;
  error?: string;
  uploaded?: FeedbackAttachment;
}

const props = defineProps<{
  open: boolean;
  initialCategory?: FeedbackCategory;
  initialContent?: string;
  dialogTitle?: string;
  dialogDescription?: string;
}>();

const emit = defineEmits<{
  (event: "update:open", value: boolean): void;
}>();

const { t } = useI18n();
const route = inject(routeLocationKey, null);
const category = ref<FeedbackCategory>("suggestion");
const content = ref("");
const submitting = ref(false);
const errorMessage = ref("");
const isDragging = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);
const pendingList = ref<PendingAttachment[]>([]);

const uploadingAny = computed(() => pendingList.value.some((item) => item.uploading));
const readyAttachments = computed<FeedbackAttachment[]>(() =>
  pendingList.value
    .map((item) => item.uploaded)
    .filter((item): item is FeedbackAttachment => Boolean(item)),
);

function cleanupPreviews() {
  for (const item of pendingList.value) {
    if (item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
  pendingList.value = [];
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      errorMessage.value = "";
      category.value = props.initialCategory ?? "suggestion";
      content.value = props.initialContent ?? "";
    } else {
      cleanupPreviews();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  cleanupPreviews();
});

const CATEGORIES: readonly { value: FeedbackCategory; labelKey: string }[] = [
  { value: "suggestion", labelKey: "common.feedback.categories.feature" },
  { value: "bug", labelKey: "common.feedback.categories.bug" },
  { value: "question", labelKey: "common.feedback.categories.question" },
  { value: "other", labelKey: "common.feedback.categories.other" },
];

function classifyFile(file: File): "image" | "video" | null {
  const lower = file.name.toLowerCase();
  if (
    file.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif)$/.test(lower)
  ) {
    return "image";
  }
  if (
    file.type === "video/mp4" ||
    file.type === "video/webm" ||
    /\.(mp4|webm)$/.test(lower)
  ) {
    return "video";
  }
  return null;
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

async function processFiles(files: FileList | File[]) {
  const items = Array.from(files);
  if (!items.length) return;
  errorMessage.value = "";

  for (const file of items) {
    if (pendingList.value.length >= MAX_ATTACHMENTS) {
      errorMessage.value = t("common.feedback.errors.maxAttachments", {
        max: MAX_ATTACHMENTS,
      });
      break;
    }
    const kind = classifyFile(file);
    if (!kind) {
      errorMessage.value = t("common.feedback.errors.unsupportedFormat", {
        name: file.name,
      });
      continue;
    }
    const maxBytes = kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
    if (file.size > maxBytes) {
      const limitLabel = kind === "image" ? "10 MB" : "30 MB";
      errorMessage.value = t("common.feedback.errors.fileTooLarge", {
        name: file.name,
        limit: limitLabel,
      });
      continue;
    }

    const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const previewUrl =
      typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(file)
        : "";
    const entry: PendingAttachment = {
      localId,
      filename: file.name || (kind === "image" ? "screenshot.png" : "clip.mp4"),
      kind,
      size: file.size,
      previewUrl,
      progress: 0,
      uploading: true,
    };
    pendingList.value.push(entry);

    try {
      const uploaded = await uploadFeedbackAttachment(file, (percent) => {
        const target = pendingList.value.find((item) => item.localId === localId);
        if (target) target.progress = percent;
      });
      const target = pendingList.value.find((item) => item.localId === localId);
      if (target) {
        target.uploading = false;
        target.progress = 100;
        target.uploaded = uploaded;
      }
    } catch (err) {
      const msg = (err as Error).message || t("common.feedback.errors.uploadFailed");
      const target = pendingList.value.find((item) => item.localId === localId);
      if (target) {
        target.uploading = false;
        target.error = msg;
      }
      errorMessage.value = msg;
    }
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    void processFiles(input.files);
  }
  input.value = "";
}

function onDropFiles(event: DragEvent) {
  isDragging.value = false;
  if (event.dataTransfer?.files?.length) {
    void processFiles(event.dataTransfer.files);
  }
}

function onPasteFiles(event: ClipboardEvent) {
  const items = event.clipboardData?.items;
  if (!items) return;
  const files: File[] = [];
  for (const item of Array.from(items)) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length > 0) {
    event.preventDefault();
    void processFiles(files);
  }
}

function removeAttachment(localId: string) {
  const idx = pendingList.value.findIndex((item) => item.localId === localId);
  if (idx === -1) return;
  const [removed] = pendingList.value.splice(idx, 1);
  if (removed?.previewUrl.startsWith("blob:")) {
    URL.revokeObjectURL(removed.previewUrl);
  }
}

async function handleSubmit() {
  const trimmed = content.value.trim();
  if (trimmed.length < 2) {
    errorMessage.value = t("common.feedback.errors.minContent");
    return;
  }
  if (uploadingAny.value) {
    errorMessage.value = t("common.feedback.errors.stillUploading");
    return;
  }
  submitting.value = true;
  errorMessage.value = "";
  try {
    const attachments = readyAttachments.value;
    await submitFeedback({
      category: category.value,
      content: trimmed,
      page_path: route?.fullPath ?? "/settings/plan",
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    content.value = "";
    category.value = "suggestion";
    cleanupPreviews();
    emit("update:open", false);
    toastSuccess(t("common.feedback.toastSuccess"));
  } catch (err) {
    errorMessage.value = (err as Error).message || t("common.feedback.errors.submitFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <MotionDialog
    :open="props.open"
    :aria-label="props.dialogTitle ?? t('common.feedback.dialogAria')"
    class="max-w-lg rounded-xl border border-border bg-card p-5 text-card-foreground shadow-raised"
    :panel-attrs="{ 'data-test': 'feedback-dialog' }"
    @update:open="emit('update:open', $event)"
  >
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="flex items-center gap-2 text-base font-semibold">
          <MessageSquarePlus :size="16" class="text-primary" aria-hidden="true" />
          <span>{{ props.dialogTitle ?? t("common.feedback.title") }}</span>
        </h2>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ props.dialogDescription ?? t("common.feedback.subtitle") }}
        </p>
      </div>
    </div>

    <form class="mt-4 space-y-3.5" @submit.prevent="handleSubmit" @paste="onPasteFiles">
      <div class="grid gap-1.5">
        <span class="text-xs font-medium">{{ t("common.feedback.categoryLabel") }}</span>
        <div
          class="flex flex-wrap gap-1.5"
          role="group"
          :aria-label="t('common.feedback.categoryLabel')"
        >
          <button
            v-for="opt in CATEGORIES"
            :key="opt.value"
            type="button"
            :data-test="`feedback-cat-${opt.value}`"
            :aria-pressed="category === opt.value"
            class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              category === opt.value
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            "
            @click="category = opt.value"
          >
            {{ t(opt.labelKey) }}
          </button>
        </div>
      </div>

      <div class="grid gap-1.5">
        <Label for="feedback-content" class="text-xs">{{
          t("common.feedback.contentLabel")
        }}</Label>
        <textarea
          id="feedback-content"
          v-model="content"
          data-test="feedback-content"
          rows="4"
          maxlength="2000"
          required
          :placeholder="t('common.feedback.placeholderExample')"
          class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      <!-- 截图 / MP4 录屏附件区 -->
      <div class="grid gap-2">
        <div class="flex items-center justify-between text-xs">
          <span class="font-medium">{{ t("common.feedback.attachmentsSection") }}</span>
          <span class="tabular-nums text-[11px] text-muted-foreground">
            {{
              t("common.feedback.attachmentsLimit", {
                count: pendingList.length,
                max: MAX_ATTACHMENTS,
              })
            }}
          </span>
        </div>

        <div
          data-test="feedback-dropzone"
          role="button"
          tabindex="0"
          :aria-label="t('common.feedback.dropzoneAria')"
          class="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-3 py-3 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :class="
            isDragging
              ? 'border-primary bg-primary/5 text-primary'
              : 'border-border bg-muted/25 text-muted-foreground hover:border-border-strong hover:bg-muted/40 hover:text-foreground'
          "
          @click="fileInputRef?.click()"
          @keydown.enter.prevent="fileInputRef?.click()"
          @keydown.space.prevent="fileInputRef?.click()"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="onDropFiles"
        >
          <input
            ref="fileInputRef"
            data-test="feedback-file-input"
            type="file"
            class="hidden"
            :accept="ACCEPT_TYPES"
            multiple
            @change="onFileChange"
          />
          <div class="flex items-center gap-1.5 text-xs font-medium">
            <ImagePlus :size="15" aria-hidden="true" />
            <span>{{ t("common.feedback.dropzoneCta") }}</span>
          </div>
          <p class="text-[11px] opacity-75">{{ t("common.feedback.dropzoneFormats") }}</p>
        </div>

        <ul
          v-if="pendingList.length > 0"
          data-test="feedback-attachment-list"
          class="grid grid-cols-2 gap-2 sm:grid-cols-3"
        >
          <li
            v-for="att in pendingList"
            :key="att.localId"
            data-test="feedback-attachment-item"
            class="group relative overflow-hidden rounded-lg border bg-muted/30 p-1.5"
            :class="att.error ? 'border-destructive/60' : 'border-border'"
          >
            <div class="relative aspect-video w-full overflow-hidden rounded bg-background/80">
              <img
                v-if="att.kind === 'image' && att.previewUrl"
                :src="att.previewUrl"
                :alt="att.filename"
                class="size-full object-cover"
              />
              <video
                v-else-if="att.kind === 'video' && att.previewUrl"
                :src="att.previewUrl"
                muted
                playsinline
                class="size-full object-cover"
              />
              <div
                v-else
                class="grid size-full place-items-center text-muted-foreground"
              >
                <Film :size="18" aria-hidden="true" />
              </div>

              <div
                v-if="att.uploading"
                class="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/75 text-[10px] font-medium tabular-nums"
              >
                <Loader2 class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                <span>{{ att.progress }}%</span>
              </div>
            </div>

            <div class="mt-1 flex items-center justify-between gap-1 px-0.5 text-[10px]">
              <span class="truncate text-foreground" :title="att.filename">{{ att.filename }}</span>
              <span class="shrink-0 tabular-nums text-muted-foreground">{{ formatBytes(att.size) }}</span>
            </div>
            <p v-if="att.error" class="mt-0.5 truncate px-0.5 text-[10px] text-destructive" :title="att.error">
              {{ att.error }}
            </p>

            <button
              type="button"
              :data-test="`feedback-remove-${att.localId}`"
              :aria-label="t('common.feedback.removeAttachment', { name: att.filename })"
              class="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full bg-background/90 text-muted-foreground shadow-xs transition-colors hover:bg-destructive hover:text-destructive-foreground"
              @click.stop="removeAttachment(att.localId)"
            >
              <X :size="11" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>

      <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

      <div class="flex items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :disabled="submitting"
          @click="emit('update:open', false)"
        >
          {{ t("common.actions.cancel") }}
        </Button>
        <Button
          type="submit"
          size="sm"
          data-test="feedback-submit"
          :disabled="submitting || uploadingAny"
        >
          <Loader2 v-if="submitting" class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Send v-else :size="13" aria-hidden="true" />
          <span>{{
            submitting
              ? t("common.feedback.submitting")
              : uploadingAny
                ? t("common.feedback.uploadingShort")
                : t("common.feedback.submit")
          }}</span>
        </Button>
      </div>
    </form>
  </MotionDialog>
</template>
