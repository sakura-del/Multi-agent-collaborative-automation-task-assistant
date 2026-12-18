<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { Motion, useReducedMotion } from "motion-v";
import { CircleCheck, FileInput, FileUp, Loader2, RotateCcw, Save } from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { TRANSITION_ENTER, TRANSITION_MICRO } from "@/lib/ease";
import { toastSuccess } from "@/lib/toast";
import { importReferences } from "@/api/references";
import { saveLibraryItems } from "@/api/reference-library";
import type {
  ImportedReferenceItem,
  LibrarySaveResponse,
  ReferenceImportFormat,
  ReferenceImportResponse,
} from "@/api/types";
import { REFERENCE_IMPORT_PREFILL_KEY } from "@/utils/prompt-router";
import { CSL_TYPE_LABELS, enumLabel } from "@/utils/enum-labels";
import { toCslItemPayloads } from "@/utils/reference-payload";
import { MAX_IMPORT_FILE_BYTES, decodeReferenceFile } from "@/utils/reference-file";

// 参考文献导入页（Phase 1 P1-E · 2026-10-26 补上真实出口）。
//
// ## 这页原本的问题（取证得到）
//
// 解析完全正常（BibTeX / RIS 结果一致、错误定位到具体条目），但解析完
// **什么也做不了**：可点元素只有「解析预览」和「重新开始」，后端没有引用库表，
// 任务文献只来自检索源。用户把 Zotero 导出的 .bib 粘进来，看到结果，然后没有下文。
//
// ## 现在的链路（Issue #67 Step 1 扩到 NoteExpress / 本地文件）
//
// 粘贴或选择本地文件（.bib / .ris / .net / .txt） → 解析预览
// → **保存到引用库** → 创建任务时选「我的引用库」→ 任务用这些文献
//
// 本地文件优先按 UTF-8 严格解码，失败自动回退 GB18030 ——
// 知网/维普/万方导出的 .net 文件在 Windows 上常是 GBK 编码，
// 只按 UTF-8 解码会得到一堆替换字符（`�`），用户会以为文件坏了。
const router = useRouter();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const reduced = useReducedMotion();

const content = ref("");
const format = ref<ReferenceImportFormat>("auto");
const result = ref<ReferenceImportResponse | null>(null);
const error = ref<string | null>(null);
const importing = ref(false);
const saving = ref(false);
const saveError = ref<string | null>(null);
const saveResult = ref<LibrarySaveResponse | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const pickedFileName = ref<string | null>(null);

onMounted(() => {
  if (typeof sessionStorage === "undefined") return;
  try {
    const prefill = sessionStorage.getItem(REFERENCE_IMPORT_PREFILL_KEY);
    if (prefill) {
      if (!content.value) {
        content.value = prefill;
      }
      sessionStorage.removeItem(REFERENCE_IMPORT_PREFILL_KEY);
    }
  } catch {
    // 隐私模式下忽略读取错误
  }
});

// 决策 4.B：英文模式下隐藏 NoteExpress 选项，并回退 auto
const formatOptions = computed<{ value: ReferenceImportFormat; label: string }[]>(() => {
  const base: { value: ReferenceImportFormat; label: string }[] = [
    { value: "auto", label: t("research.importPage.formats.auto") },
    { value: "bibtex", label: t("research.importPage.formats.bibtex") },
    { value: "ris", label: t("research.importPage.formats.ris") },
  ];
  if (!isEn.value) {
    base.push({ value: "noteexpress", label: t("research.importPage.formats.noteexpress") });
  }
  return base;
});

watch(isEn, (en) => {
  if (en && format.value === "noteexpress") {
    format.value = "auto";
  }
});

const formatLabels = computed<Record<Exclude<ReferenceImportFormat, "auto">, string>>(() => ({
  bibtex: t("research.importPage.formats.bibtex"),
  ris: t("research.importPage.formats.ris"),
  noteexpress: t("research.importPage.formats.noteexpress"),
}));

const formatLabel = computed(() =>
  result.value ? formatLabels.value[result.value.format] : t("research.importPage.formats.bibtex")
);
const hasResult = computed(() => result.value !== null);
const isEmpty = computed(() => result.value !== null && result.value.count === 0);

/** 可保存的条目数（无题名的会被过滤，CslItem.title 必填）。 */
const savableCount = computed(() =>
  result.value ? toCslItemPayloads(result.value.items).length : 0
);

const saveSummary = computed(() => {
  const value = saveResult.value;
  if (!value) {
    return "";
  }
  const parts = [t("research.importPage.summaryCreated", { count: value.created })];
  // `merged` 与 `skipped` 是两种不同的去重，分开说：
  // 「合并」意味着库里已有同一篇文献（不同写法），用户可能需要去引用库核对；
  // 「已存在」意味着完全重复，用户不需要做任何事。
  if (value.merged > 0) {
    parts.push(t("research.importPage.summaryMerged", { count: value.merged }));
  }
  if (value.skipped > 0) {
    parts.push(t("research.importPage.summarySkipped", { count: value.skipped }));
  }
  if (value.rejected.length > 0) {
    parts.push(t("research.importPage.summaryRejected", { count: value.rejected.length }));
  }
  return parts.join(" · ");
});

/** 单文件上限常量在 `utils/reference-file.ts` 里（与解码逻辑同处，便于单测）。 */
function triggerFilePick() {
  fileInput.value?.click();
}

async function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) {
    return;
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    error.value = t("research.importPage.fileTooLarge");
    return;
  }
  try {
    content.value = decodeReferenceFile(await file.arrayBuffer());
    pickedFileName.value = file.name;
    error.value = null;
    result.value = null;
    saveError.value = null;
    saveResult.value = null;
  } catch {
    error.value = t("research.importPage.fileReadFailed");
  }
}

async function handleImport() {
  error.value = null;
  saveError.value = null;
  saveResult.value = null;
  if (!content.value.trim()) {
    error.value = t("research.importPage.emptyContentError");
    return;
  }
  importing.value = true;
  try {
    result.value = await importReferences({ content: content.value, format: format.value });
  } catch (err) {
    // 后端 400 的 detail（带定位信息）在这里展示
    error.value = (err as Error).message || t("research.importPage.importFailed");
    result.value = null;
  } finally {
    importing.value = false;
  }
}

/**
 * 保存到引用库。
 *
 * 只发**用户已经看过并确认**的结构化条目 —— 不再传原始文本重新解析，
 * 否则可能出现「看到的和存进去的不一致」。
 */
async function handleSave() {
  if (!result.value) {
    return;
  }
  saveError.value = null;
  saveResult.value = null;
  const payloads = toCslItemPayloads(result.value.items);
  if (payloads.length === 0) {
    saveError.value = t("research.importPage.noSavableItems");
    return;
  }
  saving.value = true;
  try {
    saveResult.value = await saveLibraryItems(payloads);
    toastSuccess(t("research.importPage.saveSuccessToast"));
  } catch (err) {
    saveError.value = (err as Error).message || t("research.importPage.saveFailed");
  } finally {
    saving.value = false;
  }
}

function goToLibrary() {
  void router.push("/references/library");
}

/** 保存后回建任务页：携带 ?action=create&source=library 自动展开表单并勾选「我的引用库」 */
function goToCreateTask() {
  void router.push({ name: "tasks", query: { action: "create", source: "library" } });
}

function handleReset() {
  content.value = "";
  result.value = null;
  error.value = null;
  saveError.value = null;
  saveResult.value = null;
  pickedFileName.value = null;
}

function onImportTextareaKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !importing.value) {
    event.preventDefault();
    void handleImport();
  }
}

function authorText(item: ImportedReferenceItem): string {
  return item.authors.length
    ? item.authors.join(isEn.value ? "; " : "；")
    : t("research.importPage.noAuthors");
}

function metaText(item: ImportedReferenceItem): string {
  const parts: string[] = [];
  if (item.container_title) {
    parts.push(item.container_title);
  }
  if (item.year) {
    parts.push(String(item.year));
  }
  if (item.volume) {
    parts.push(t("research.importPage.volume", { vol: item.volume }));
  }
  if (item.issue) {
    parts.push(t("research.importPage.issue", { issue: item.issue }));
  }
  if (item.page) {
    parts.push(t("research.importPage.page", { page: item.page }));
  }
  return parts.join(" · ");
}
</script>

<template>
  <section class="min-w-0">
    <PageHeader
      :eyebrow="t('research.importPage.eyebrow')"
      :title="t('research.importPage.title')"
      :description="t('research.importPage.pageDescription')"
    />

    <Card as="form" class="mb-3 min-w-0 gap-3 p-4" data-test="import-form" @submit.prevent="handleImport">
      <div class="grid min-w-0 gap-1.5">
        <Label for="import-content">{{ t("research.importPage.contentLabel") }}</Label>
        <!-- Issue #78 #2：原来内嵌 BePromptInput 自带发送键，和下方「解析预览」构成双提交；
             这里改回普通 textarea，唯一的提交入口是表单里的「解析预览」按钮。 -->
        <textarea
          id="import-content"
          v-model="content"
          data-test="import-content"
          rows="10"
          :placeholder="t('research.importPage.contentPlaceholder')"
          class="min-h-40 w-full resize-y rounded-lg border border-input bg-background p-3 text-sm text-foreground shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          @keydown="onImportTextareaKeydown"
        />
        <p class="text-xs text-muted-foreground">
          {{ t("research.importPage.contentHint") }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <input
          ref="fileInput"
          type="file"
          :accept="isEn ? '.bib,.ris,.txt' : '.bib,.ris,.net,.txt'"
          class="hidden"
          data-test="import-file"
          @change="handleFileChange"
        />
        <Button
          data-test="import-file-button"
          type="button"
          variant="outline"
          @click="triggerFilePick"
        >
          <FileUp :size="15" aria-hidden="true" />
          <span>{{ t("research.importPage.pickFile") }}</span>
        </Button>
        <span v-if="pickedFileName" class="text-xs text-muted-foreground" data-test="import-file-name">
          {{ t("research.importPage.pickedFileNote", { name: pickedFileName }) }}
        </span>
        <span v-else class="text-xs text-muted-foreground">
          {{ t("research.importPage.fileSupportNote") }}
        </span>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <div class="grid gap-1.5">
          <Label for="import-format">{{ t("research.importPage.formatLabel") }}</Label>
          <Select
            id="import-format"
            :model-value="format"
            :options="formatOptions"
            test-id="import-format"
            :aria-label="t('research.importPage.formatAria')"
            size="md"
            class="min-w-[180px]"
            @update:model-value="format = $event as ReferenceImportFormat"
          />
        </div>
        <Button data-test="import-submit" type="submit" :disabled="importing">
          <Loader2 v-if="importing" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <FileInput v-else :size="15" aria-hidden="true" />
          <span>{{ importing ? t("research.importPage.parsing") : t("research.importPage.parsePreview") }}</span>
        </Button>
        <Button v-if="hasResult" variant="ghost" data-test="import-reset" type="button" @click="handleReset">
          <RotateCcw :size="15" aria-hidden="true" />
          <span>{{ t("research.importPage.reset") }}</span>
        </Button>
      </div>
    </Card>

    <ErrorBanner :message="error" testid="import-error" @dismiss="error = null" />

    <Alert v-if="hasResult" variant="success" class="mb-3" data-test="import-summary">
      <CircleCheck />
      <span>{{ t("research.importPage.recognizedSummary", { format: formatLabel, count: result?.count ?? 0 }) }}</span>
    </Alert>

    <!-- 保存到引用库：这是本页的真实出口（此前解析完什么也做不了） -->
    <Card v-if="hasResult && !isEmpty" class="mb-3 flex-row flex-wrap items-center gap-2 px-3 py-2.5">
      <Button data-test="import-save" :disabled="saving || savableCount === 0" @click="handleSave">
        <Loader2 v-if="saving" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <Save v-else :size="15" aria-hidden="true" />
        <span>{{ saving ? t("research.importPage.saving") : t("research.importPage.saveWithCount", { count: savableCount }) }}</span>
      </Button>
      <span class="text-xs text-muted-foreground">
        {{ t("research.importPage.saveHint") }}
      </span>
    </Card>

    <ErrorBanner :message="saveError" testid="import-save-error" @dismiss="saveError = null" />

    <Alert v-if="saveResult" variant="muted" class="mb-3" data-test="import-save-result">
      <CircleCheck />
      <div class="grid gap-1">
        <span>{{ saveSummary }}</span>
        <!-- 逐条拒绝原因必须展示：用户要知道哪些没进去、为什么 -->
        <ul v-if="saveResult.rejected.length" class="ml-4 list-disc text-xs">
          <li v-for="item in saveResult.rejected" :key="item.ref_id">
            {{ item.title || item.ref_id }}{{ isEn ? ": " : "：" }}{{ item.reason }}
          </li>
        </ul>
        <Button
          type="button"
          variant="link"
          size="sm"
          data-test="import-goto-library"
          class="h-auto w-fit p-0 text-xs"
          @click="goToLibrary"
        >
          {{ t("research.importPage.viewInLibrary") }}
        </Button>
        <div class="mt-1 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            data-test="import-goto-task-create"
            @click="goToCreateTask"
          >
            {{ t("research.importPage.backToCreateTask") }}
          </Button>
          <span class="text-xs text-muted-foreground">
            {{ t("research.importPage.restoreDraftHint") }}
          </span>
        </div>
      </div>
    </Alert>

    <EmptyState
      v-if="isEmpty"
      testid="import-empty"
      :title="t('research.importPage.emptyTitle')"
      :description="t('research.importPage.emptyDesc')"
    />

    <Motion
      v-if="hasResult && !isEmpty"
      as="ul"
      :initial="{ opacity: 0, y: reduced ? 0 : 6 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="reduced ? TRANSITION_MICRO : TRANSITION_ENTER"
      class="space-y-2"
      data-test="import-preview"
    >
      <li
        v-for="(item, index) in result?.items"
        :key="item.id ?? index"
        class="rounded-lg border border-border bg-card px-3 py-2.5"
        :data-test="`import-item-${index}`"
      >
        <div class="text-sm font-medium">{{ item.title || t("research.importPage.untitled") }}</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{{ authorText(item) }}</div>
        <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="muted" data-test="import-item-type">{{ enumLabel(CSL_TYPE_LABELS, item.type) }}</Badge>
          <Badge v-if="!item.title?.trim()" variant="warning" data-test="import-missing-title-badge">
            {{ t("research.importPage.missingTitleBadge") }}
          </Badge>
          <Badge v-if="item.abstract?.trim()" variant="success" data-test="abstract-badge">
            {{ t("research.importPage.hasAbstractBadge") }}
          </Badge>
          <span v-if="metaText(item)">{{ metaText(item) }}</span>
        </div>
        <div v-if="item.doi" class="mt-1">
          <code class="break-all rounded bg-muted px-1 py-0.5 text-xs text-muted-foreground">
            {{ item.doi }}
          </code>
        </div>
      </li>
    </Motion>
  </section>
</template>
