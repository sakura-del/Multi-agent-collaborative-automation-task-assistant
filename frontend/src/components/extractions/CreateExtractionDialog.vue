<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useReducedMotion } from "motion-v";
import { ChevronDown, ChevronUp, Plus, Trash2, X } from "lucide-vue-next";

import {
  createExtractionTable,
  type ExtractionSourceType,
  type ExtractionTableOut,
} from "@/api/extractions";
import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import MotionDialog from "@/components/ui/dialog/MotionDialog.vue";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getExtractionTemplates, type ExtractionColumnSpec } from "@/config/extraction-presets";
import { deriveExtractionKey } from "@/utils/extraction-key";

export interface ExtractionCandidateSource {
  source_type: ExtractionSourceType;
  source_id: string;
  title: string;
}

interface DraftColumn extends ExtractionColumnSpec {
  keyDirty?: boolean;
}

interface ColumnErrors {
  label?: boolean;
  key?: boolean;
  prompt?: boolean;
}

const props = defineProps<{
  open: boolean;
  sources: ExtractionCandidateSource[];
  taskId?: string | null;
  defaultTitle?: string;
}>();

const emit = defineEmits<{
  close: [];
  created: [table: ExtractionTableOut];
}>();

const { t } = useI18n();
const reducedMotion = useReducedMotion();
const extractionTemplates = computed(() => getExtractionTemplates());
const dialogBodyRef = ref<HTMLElement | null>(null);
const title = ref("");
const selectedTemplateId = ref<string>(extractionTemplates.value[0].id);
const columns = ref<DraftColumn[]>([]);
const showAdvancedKeys = ref(false);
const titleInvalid = ref(false);
const columnErrors = ref<ColumnErrors[]>([]);
const submitting = ref(false);
const error = ref<string | null>(null);

const hasAbstractOnlySources = computed(() =>
  props.sources.some((src) => src.source_type === "screening_record"),
);

function applyTemplate(templateId: string) {
  const templates = extractionTemplates.value;
  const tpl = templates.find((item) => item.id === templateId) ?? templates[0];
  selectedTemplateId.value = tpl.id;
  columns.value = tpl.columns.map((col) => ({ ...col, keyDirty: true }));
  columnErrors.value = [];
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    error.value = null;
    titleInvalid.value = false;
    showAdvancedKeys.value = false;
    title.value =
      props.defaultTitle?.trim() ||
      t("research.extraction.dialog.defaultTitle", { count: props.sources.length });
    applyTemplate(extractionTemplates.value[0].id);
  },
  { immediate: true },
);

function otherKeys(excludeIndex: number): string[] {
  return columns.value
    .filter((_, idx) => idx !== excludeIndex)
    .map((c) => c.key)
    .filter(Boolean);
}

function onColLabelInput(idx: number, val: string | number) {
  const col = columns.value[idx];
  if (!col) return;
  const text = String(val);
  col.label = text;
  if (columnErrors.value[idx]?.label && text.trim()) {
    columnErrors.value[idx].label = false;
  }
  if (!col.keyDirty) {
    col.key = text.trim() ? deriveExtractionKey(text, otherKeys(idx)) : "";
  }
}

function onColKeyInput(idx: number, val: string | number) {
  const col = columns.value[idx];
  if (!col) return;
  const text = String(val);
  col.key = text;
  col.keyDirty = text.trim().length > 0;
  if (columnErrors.value[idx]?.key && /^[a-z][a-z0-9_]{0,47}$/.test(text.trim().toLowerCase())) {
    columnErrors.value[idx].key = false;
  }
}

function onColPromptInput(idx: number, val: string | number) {
  const col = columns.value[idx];
  if (!col) return;
  const text = String(val);
  col.prompt = text;
  if (columnErrors.value[idx]?.prompt && text.trim().length >= 2) {
    columnErrors.value[idx].prompt = false;
  }
}

function addBlankColumn() {
  if (columns.value.length >= 12) return;
  const nextIndex = columns.value.length + 1;
  const label = t("research.extraction.dialog.customColLabel", { index: nextIndex });
  const key = deriveExtractionKey(
    label,
    columns.value.map((c) => c.key),
  );
  columns.value.push({
    key,
    label,
    prompt: t("research.extraction.dialog.customColPrompt"),
    keyDirty: false,
  });
}

function removeColumn(index: number) {
  if (columns.value.length <= 1) return;
  columns.value.splice(index, 1);
  columnErrors.value.splice(index, 1);
}

async function focusFirstInvalidControl(needExpandKeys: boolean) {
  if (needExpandKeys) {
    showAdvancedKeys.value = true;
  }
  await nextTick();
  const invalidEl = dialogBodyRef.value?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (invalidEl) {
    invalidEl.scrollIntoView?.({
      block: "center",
      behavior: reducedMotion.value ? "auto" : "smooth",
    });
    invalidEl.focus?.({ preventScroll: true });
  }
}

async function handleSubmit() {
  error.value = null;
  titleInvalid.value = false;
  columnErrors.value = columns.value.map(() => ({}));

  const trimmedTitle = title.value.trim();
  if (!trimmedTitle) {
    titleInvalid.value = true;
    error.value = t("research.extraction.dialog.titleRequired");
    await focusFirstInvalidControl(false);
    return;
  }
  if (!props.sources.length) {
    error.value = t("research.extraction.dialog.sourceRequired");
    return;
  }

  const normalizedCols: ExtractionColumnSpec[] = [];
  const seenKeys = new Set<string>();
  let firstErrorMessage: string | null = null;
  let needExpandKeys = false;

  for (let i = 0; i < columns.value.length; i += 1) {
    const col = columns.value[i];
    const label = col.label.trim();
    const rawKey = col.key.trim().toLowerCase();
    const key = rawKey || (label ? deriveExtractionKey(label, seenKeys) : "");
    const prompt = col.prompt.trim();

    const labelBad = !label;
    const keyBad = !/^[a-z][a-z0-9_]{0,47}$/.test(key) || seenKeys.has(key);
    const promptBad = prompt.length < 2;

    if (labelBad || keyBad || promptBad) {
      columnErrors.value[i] = { label: labelBad, key: keyBad, prompt: promptBad };
      if (!firstErrorMessage) {
        if (labelBad || promptBad) {
          firstErrorMessage = t("research.extraction.dialog.colRequired", { index: i + 1 });
        } else if (seenKeys.has(key)) {
          firstErrorMessage = t("research.extraction.dialog.duplicateKey", { key });
          needExpandKeys = true;
        } else {
          firstErrorMessage = t("research.extraction.dialog.invalidKey", { key: col.key });
          needExpandKeys = true;
        }
      }
      continue;
    }

    seenKeys.add(key);
    normalizedCols.push({ key, label, prompt });
  }

  if (firstErrorMessage) {
    error.value = firstErrorMessage;
    await focusFirstInvalidControl(needExpandKeys);
    return;
  }

  submitting.value = true;
  try {
    const created = await createExtractionTable({
      title: trimmedTitle,
      task_id: props.taskId ?? null,
      columns: normalizedCols,
      sources: props.sources.map((src) => ({
        source_type: src.source_type,
        source_id: src.source_id,
      })),
      auto_run: true,
    });
    emit("created", created);
  } catch (err) {
    error.value = (err as Error).message || t("research.extraction.createFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <MotionDialog
    :open="props.open"
    :aria-label="t('research.extraction.dialog.dialogTitle')"
    class="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden p-0"
    data-test="create-extraction-dialog"
    @update:open="(v) => { if (!v) emit('close'); }"
  >
    <header class="flex items-center justify-between border-b border-border px-5 py-3.5">
      <div>
        <h2 class="text-sm font-semibold text-foreground">{{ t("research.extraction.dialog.dialogTitle") }}</h2>
        <p class="mt-0.5 text-xs text-muted-foreground">
          {{ t("research.extraction.dialog.dialogSubtitle", { count: sources.length }) }}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        :aria-label="t('research.extraction.dialog.closeAria')"
        @click="emit('close')"
      >
        <X :size="16" />
      </Button>
    </header>

    <div ref="dialogBodyRef" class="flex-1 space-y-4 overflow-y-auto px-5 py-4">
      <Alert
        v-if="hasAbstractOnlySources"
        variant="warning"
        data-test="extraction-abstract-warning"
      >
        {{ t("research.extraction.dialog.abstractWarning") }}
      </Alert>

      <Alert v-if="error" variant="destructive" data-test="extraction-create-error">
        {{ error }}
      </Alert>

      <div class="grid gap-1.5">
        <Label for="extraction-title-input" class="text-xs">{{ t("research.extraction.dialog.titleLabel") }}</Label>
        <Input
          id="extraction-title-input"
          v-model="title"
          data-test="extraction-title-input"
          :aria-invalid="titleInvalid ? 'true' : undefined"
          :placeholder="t('research.extraction.dialog.titlePlaceholder')"
          @input="titleInvalid = false"
        />
      </div>

      <div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-medium text-foreground">{{ t("research.extraction.dialog.applyPreset") }}</span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="tpl in extractionTemplates"
              :key="tpl.id"
              type="button"
              size="sm"
              :variant="selectedTemplateId === tpl.id ? 'default' : 'outline'"
              :data-test="`extraction-template-${tpl.id}`"
              @click="applyTemplate(tpl.id)"
            >
              {{ tpl.label }}
            </Button>
          </div>
        </div>

        <div class="flex items-center justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 px-2 text-xs text-muted-foreground"
            data-test="extraction-toggle-advanced-keys"
            @click="showAdvancedKeys = !showAdvancedKeys"
          >
            <ChevronUp v-if="showAdvancedKeys" :size="13" aria-hidden="true" />
            <ChevronDown v-else :size="13" aria-hidden="true" />
            <span>{{ t("research.extraction.dialog.advancedKeysToggle") }}</span>
          </Button>
        </div>

        <div class="space-y-2">
          <div
            v-for="(col, idx) in columns"
            :key="idx"
            class="space-y-2 rounded-lg border border-border bg-muted/20 p-2.5"
          >
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
              <Input
                :model-value="col.label"
                :aria-invalid="columnErrors[idx]?.label ? 'true' : undefined"
                :placeholder="t('research.extraction.dialog.colLabelPlaceholder')"
                class="h-8 text-xs"
                :aria-label="t('research.extraction.dialog.colLabelAria', { index: idx + 1 })"
                @update:model-value="(val) => onColLabelInput(idx, val)"
              />
              <Input
                :model-value="col.prompt"
                :aria-invalid="columnErrors[idx]?.prompt ? 'true' : undefined"
                :placeholder="t('research.extraction.dialog.colPromptPlaceholder')"
                class="h-8 text-xs"
                :aria-label="t('research.extraction.dialog.colPromptAria', { index: idx + 1 })"
                @update:model-value="(val) => onColPromptInput(idx, val)"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                :disabled="columns.length <= 1"
                :aria-label="t('research.extraction.dialog.removeColAria')"
                @click="removeColumn(idx)"
              >
                <Trash2 :size="14" />
              </Button>
            </div>

            <AnimatedCollapse :open="showAdvancedKeys" :keep-mounted="true">
              <div class="grid gap-1 sm:max-w-xs">
                <Label class="text-[11px] text-muted-foreground">{{ t("research.extraction.dialog.colKeyLabel") }}</Label>
                <Input
                  :model-value="col.key"
                  :aria-invalid="columnErrors[idx]?.key ? 'true' : undefined"
                  :placeholder="t('research.extraction.dialog.colKeyPlaceholder')"
                  class="h-8 font-mono text-xs"
                  :aria-label="t('research.extraction.dialog.colKeyAria', { index: idx + 1 })"
                  @update:model-value="(val) => onColKeyInput(idx, val)"
                />
              </div>
            </AnimatedCollapse>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="columns.length >= 12"
          data-test="extraction-add-draft-col"
          @click="addBlankColumn"
        >
          <Plus :size="13" aria-hidden="true" />
          {{ t("research.extraction.dialog.addColumnBtn", { count: columns.length }) }}
        </Button>
      </div>
    </div>

    <footer class="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
      <Button type="button" variant="outline" size="sm" @click="emit('close')">{{ t("common.actions.cancel") }}</Button>
      <Button
        type="button"
        size="sm"
        :disabled="submitting"
        data-test="extraction-create-submit"
        @click="handleSubmit"
      >
        {{ submitting ? t("research.extraction.creating") : t("research.extraction.dialog.submitBtn") }}
      </Button>
    </footer>
  </MotionDialog>
</template>
