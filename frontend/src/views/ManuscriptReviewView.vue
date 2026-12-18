<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileSearch,
  FileText,
  Loader2,
  UploadCloud,
  X,
} from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import {
  MANUSCRIPT_REVIEW_PREFILL_KEY,
  type ManuscriptReviewPrefillPayload,
} from "@/utils/prompt-router";
import {
  exportManuscriptReviewMarkdown,
  reviewManuscript,
  type ManuscriptReviewOptions,
} from "@/api/manuscript";
import type {
  ManuscriptReviewFinding,
  ManuscriptReviewFocus,
  ManuscriptReviewReport,
  ManuscriptReviewSeverity,
} from "@/api/types";

// 草稿智能预审（Issue #87 主线 A）：
// 上传 docx/pdf/md/txt → 后端确定性审计 + 四态书目核验 + 审稿人 LLM 分级诊断
// → 前端展示 Critical/Major/Minor 统计与逐条修改建议，可导出 Markdown 清单。
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPT = ".docx,.pdf,.md,.markdown,.txt";

const { t, locale } = useI18n();

const findingCategoryLabels = computed<Record<string, string>>(() => ({
  structure: t("research.review.categories.structure"),
  methodology: t("research.review.categories.methodology"),
  citation: t("research.review.categories.citation"),
  references: t("research.review.categories.references"),
  evidence: t("research.review.categories.evidence"),
  clarity: t("research.review.categories.clarity"),
  logic: t("research.review.categories.logic"),
  novelty: t("research.review.categories.novelty"),
  formatting: t("research.review.categories.formatting"),
  completeness: t("research.review.categories.completeness"),
  language: t("research.review.categories.language"),
  other: t("research.review.categories.other"),
}));

function categoryLabel(raw: string): string {
  return findingCategoryLabels.value[raw] ?? raw;
}

const reviewElapsedSec = ref(0);
let reviewElapsedTimer: number | null = null;

function stopReviewTimer(): void {
  if (reviewElapsedTimer !== null) {
    window.clearInterval(reviewElapsedTimer);
    reviewElapsedTimer = null;
  }
}

onBeforeUnmount(() => {
  stopReviewTimer();
});

const focusOptions = computed<{ value: ManuscriptReviewFocus; label: string; hint: string }[]>(() => [
  {
    value: "thesis",
    label: t("research.review.focusOptions.thesis.label"),
    hint: t("research.review.focusOptions.thesis.hint"),
  },
  {
    value: "journal",
    label: t("research.review.focusOptions.journal.label"),
    hint: t("research.review.focusOptions.journal.hint"),
  },
  {
    value: "general",
    label: t("research.review.focusOptions.general.label"),
    hint: t("research.review.focusOptions.general.hint"),
  },
]);

const SEVERITY_META: Record<
  ManuscriptReviewSeverity,
  { label: string; className: string }
> = {
  critical: {
    label: "Critical",
    className: "border-destructive/30 bg-destructive/10 text-destructive",
  },
  major: {
    label: "Major",
    className: "border-warning/30 bg-warning/10 text-warning",
  },
  minor: {
    label: "Minor",
    className: "border-primary/30 bg-primary/10 text-primary",
  },
};

const readinessMeta = computed<
  Record<ManuscriptReviewReport["overall_readiness"], { label: string; className: string }>
>(() => ({
  ready: {
    label: t("research.review.readiness.ready"),
    className: "border-success/30 bg-success/10 text-success",
  },
  minor_revision: {
    label: t("research.review.readiness.minor_revision"),
    className: "border-warning/30 bg-warning/10 text-warning",
  },
  major_revision: {
    label: t("research.review.readiness.major_revision"),
    className: "border-destructive/30 bg-destructive/10 text-destructive",
  },
}));

const file = ref<File | null>(null);
const focus = ref<ManuscriptReviewFocus>("thesis");
const verifyReferences = ref(true);
const dragging = ref(false);
const reviewing = ref(false);
const exporting = ref(false);
const report = ref<ManuscriptReviewReport | null>(null);
const error = ref<string | null>(null);
const activeSeverity = ref<ManuscriptReviewSeverity | "all">("all");
const fileInput = ref<HTMLInputElement | null>(null);

const options = computed<ManuscriptReviewOptions>(() => ({
  verifyReferences: verifyReferences.value,
  focus: focus.value,
}));

const filteredFindings = computed<ManuscriptReviewFinding[]>(() => {
  if (!report.value) {
    return [];
  }
  if (activeSeverity.value === "all") {
    return report.value.findings;
  }
  return report.value.findings.filter((item) => item.severity === activeSeverity.value);
});

const totalIssues = computed(() => report.value?.findings.length ?? 0);

const prefillSource = ref<{ taskId: string; title: string } | null>(null);

function pickFile(candidate: File | null | undefined): void {
  if (!candidate) {
    return;
  }
  const lower = candidate.name.toLowerCase();
  const supported = [".docx", ".pdf", ".md", ".markdown", ".txt"].some((suffix) =>
    lower.endsWith(suffix),
  );
  if (!supported) {
    error.value = t("research.review.unsupportedFile");
    return;
  }
  if (candidate.size > MAX_FILE_BYTES) {
    error.value = t("research.review.fileTooLarge");
    return;
  }
  prefillSource.value = null;
  error.value = null;
  report.value = null;
  file.value = candidate;
}

onMounted(() => {
  try {
    const raw = sessionStorage.getItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
    if (!raw) return;
    sessionStorage.removeItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
    const payload = JSON.parse(raw) as Partial<ManuscriptReviewPrefillPayload>;
    if (!payload.markdown?.trim()) return;
    const rawTitle = (payload.title || t("research.review.defaultPrefillTitle")).trim() || t("research.review.defaultPrefillTitle");
    const safeName = rawTitle.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60);
    const mdFile = new File([payload.markdown], `${safeName}.md`, { type: "text/markdown" });
    pickFile(mdFile);
    prefillSource.value = {
      taskId: payload.taskId ?? "",
      title: rawTitle,
    };
  } catch {
    /* 损坏的暂存数据忽略即可 */
  }
});

function onFileInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  pickFile(input.files?.[0]);
  input.value = "";
}

function onDrop(event: DragEvent): void {
  dragging.value = false;
  pickFile(event.dataTransfer?.files?.[0]);
}

const CLEAR_UNDO_MS = 5000;
let clearedSnapshot: {
  file: File | null;
  report: ManuscriptReviewReport | null;
  activeSeverity: ManuscriptReviewSeverity | "all";
} | null = null;

function undoClearFile(): void {
  if (!clearedSnapshot) {
    return;
  }
  file.value = clearedSnapshot.file;
  report.value = clearedSnapshot.report;
  activeSeverity.value = clearedSnapshot.activeSeverity;
  clearedSnapshot = null;
  error.value = null;
  toastInfo(t("research.review.undoRestored"));
}

function clearFile(): void {
  if (!file.value && !report.value) {
    return;
  }
  const hadReport = Boolean(report.value);
  clearedSnapshot = {
    file: file.value,
    report: report.value,
    activeSeverity: activeSeverity.value,
  };
  prefillSource.value = null;
  file.value = null;
  report.value = null;
  error.value = null;
  toastInfo(hadReport ? t("research.review.removedWithReport") : t("research.review.removedFileOnly"), {
    duration: CLEAR_UNDO_MS,
    action: {
      label: t("research.screening.undo"),
      onClick: undoClearFile,
    },
  });
}

async function submitReview(): Promise<void> {
  if (!file.value || reviewing.value) {
    return;
  }
  reviewing.value = true;
  reviewElapsedSec.value = 0;
  stopReviewTimer();
  reviewElapsedTimer = window.setInterval(() => {
    reviewElapsedSec.value += 1;
  }, 1000);
  error.value = null;
  try {
    report.value = await reviewManuscript(file.value, options.value);
    activeSeverity.value = "all";
    toastSuccess(t("research.review.reviewSuccessToast"));
  } catch (exc) {
    report.value = null;
    error.value = extractErrorMessage(exc, t("research.review.reviewFailed"));
    toastError(error.value);
  } finally {
    stopReviewTimer();
    reviewing.value = false;
  }
}

async function exportMarkdown(): Promise<void> {
  if (!report.value || exporting.value) {
    return;
  }
  exporting.value = true;
  try {
    const { blob, filename } = await exportManuscriptReviewMarkdown(
      report.value,
      file.value?.name ?? report.value.filename,
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
    toastSuccess(t("research.review.exportSuccessToast"));
  } catch (exc) {
    error.value = extractErrorMessage(exc, t("research.review.exportFailed"));
    toastError(error.value);
  } finally {
    exporting.value = false;
  }
}

async function copyChecklist(): Promise<void> {
  if (!report.value) {
    return;
  }
  const lines = [
    t("research.review.checklistHeader", { filename: report.value.filename }),
    "",
    ...report.value.findings.map(
      (item, index) =>
        `${index + 1}. [${item.severity}] ${item.issue}` +
        (item.suggestion
          ? `\n${t("research.review.checklistSuggestionLine", { suggestion: item.suggestion })}`
          : ""),
    ),
    "",
    ...report.value.revision_checklist.map((item) => `- [ ] ${item}`),
  ];
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toastSuccess(t("research.review.copySuccessToast"));
  } catch {
    toastError(t("research.review.copyFailedToast"));
  }
}

function extractErrorMessage(exc: unknown, fallback: string): string {
  if (typeof exc === "object" && exc !== null) {
    const response = (exc as { response?: { data?: { detail?: unknown } } }).response;
    const detail = response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
  }
  return fallback;
}

function findingLocation(item: ManuscriptReviewFinding): string {
  return item.location || t("research.review.locationFullText");
}

const referenceSummary = computed(() => {
  const summary = report.value?.reference_audit_summary;
  if (!summary || summary.available !== true) {
    return null;
  }
  return {
    total: Number(summary.total ?? 0),
    verified: Number(summary.verified ?? 0),
    mismatch: Number(summary.metadata_mismatch ?? 0),
    notFound: Number(summary.not_found ?? 0),
    unverified: Number(summary.unverified ?? 0),
  };
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <PageHeader
      :title="t('research.review.title')"
      :description="t('research.review.pageDescription')"
    >
      <Button
        v-if="report"
        variant="outline"
        data-test="manuscript-review-copy"
        @click="copyChecklist"
      >
        <ClipboardCopy class="mr-1.5 size-4" />
        {{ t("research.review.copyChecklist") }}
      </Button>
      <Button
        v-if="file"
        data-test="manuscript-review-export"
        :disabled="exporting || reviewing || !report"
        @click="exportMarkdown"
      >
        <Loader2 v-if="exporting" class="mr-1.5 size-4 animate-spin motion-reduce:animate-none" />
        <Download v-else class="mr-1.5 size-4" />
        {{ t("research.review.exportMarkdown") }}
      </Button>
    </PageHeader>

    <div class="grid gap-4 lg:grid-cols-[380px_1fr]">
      <Card class="h-fit p-4" data-test="manuscript-review-upload-card">
        <div class="flex flex-col gap-4">
          <div
            v-if="prefillSource"
            data-test="manuscript-prefill-banner"
            class="flex items-start justify-between gap-2 rounded-md border border-primary/30 bg-primary/8 px-3 py-2 text-xs text-foreground"
          >
            <span class="flex items-start gap-1.5 leading-relaxed">
              <FileSearch class="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span>{{ t("research.review.prefillBanner", { title: prefillSource.title }) }}</span>
            </span>
            <button
              type="button"
              :aria-label="t('research.review.closePrefillAria')"
              class="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
              @click="prefillSource = null"
            >
              <X class="size-3.5" />
            </button>
          </div>
          <div
            class="relative flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-4 py-8 text-center transition-colors"
            :class="dragging ? 'border-primary bg-primary/5' : ''"
            data-test="manuscript-dropzone"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <input
              ref="fileInput"
              type="file"
              :accept="ACCEPT"
              class="sr-only"
              data-test="manuscript-file-input"
              @change="onFileInput"
            />
            <UploadCloud class="size-8 text-muted-foreground" aria-hidden="true" />
            <p class="text-sm font-medium">{{ t("research.review.dropzoneTitle") }}</p>
            <p class="text-xs text-muted-foreground">{{ t("research.review.dropzoneDesc") }}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="mt-1"
              data-test="manuscript-pick-file"
              @click="fileInput?.click()"
            >
              {{ t("research.review.pickFile") }}
            </Button>
          </div>

          <div
            v-if="file"
            class="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2"
            data-test="manuscript-selected-file"
          >
            <div class="flex min-w-0 items-center gap-2">
              <FileText class="size-4 shrink-0 text-muted-foreground" />
              <span class="truncate text-sm">{{ file.name }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">
                {{ (file.size / 1024).toFixed(0) }} KB
              </span>
            </div>
            <button
              type="button"
              class="rounded p-1 text-muted-foreground hover:text-foreground"
              :aria-label="t('research.review.removeFileAria')"
              data-test="manuscript-clear-file"
              @click="clearFile"
            >
              <X class="size-4" />
            </button>
          </div>

          <div class="grid gap-1.5">
            <span class="text-sm font-medium leading-none">{{ t("research.review.focusLabel") }}</span>
            <div class="inline-flex w-fit gap-1 rounded-lg bg-muted p-1" role="group">
              <button
                v-for="option in focusOptions"
                :key="option.value"
                type="button"
                :data-test="`manuscript-focus-${option.value}`"
                :aria-pressed="focus === option.value"
                :class="[
                  'rounded-md px-3 py-1 text-sm font-medium transition-colors',
                  focus === option.value
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                ]"
                @click="focus = option.value"
              >
                {{ option.label }}
              </button>
            </div>
            <p class="text-xs text-muted-foreground">
              {{ focusOptions.find((item) => item.value === focus)?.hint }}
            </p>
          </div>

          <label class="flex items-start gap-2 text-sm" data-test="manuscript-verify-references">
            <input
              v-model="verifyReferences"
              type="checkbox"
              class="mt-0.5 size-4 rounded border-input accent-primary"
            />
            <span>{{ t("research.review.verifyReferences") }}</span>
          </label>

          <Button
            type="button"
            data-test="manuscript-submit"
            :disabled="!file || reviewing"
            @click="submitReview"
          >
            <Loader2 v-if="reviewing" class="mr-1.5 size-4 animate-spin motion-reduce:animate-none" />
            <CheckCircle2 v-else class="mr-1.5 size-4" />
            <span class="tabular-nums">
              {{
                reviewing
                  ? t("research.review.reviewingBtn", { seconds: reviewElapsedSec })
                  : t("research.review.startReviewBtn")
              }}
            </span>
          </Button>

          <ErrorBanner :message="error" testid="manuscript-error" class="mb-0" @dismiss="error = null" />
        </div>
      </Card>

      <div class="flex flex-col gap-4" data-test="manuscript-review-result">
        <div
          v-if="reviewing && !report"
          class="flex flex-col gap-3 rounded-lg border border-border p-4"
          data-test="manuscript-review-loading"
        >
          <div class="flex items-center justify-between text-xs text-muted-foreground">
            <span>{{ t("research.review.loadingBanner") }}</span>
            <span data-test="manuscript-elapsed" class="tabular-nums">{{ t("research.review.elapsed", { seconds: reviewElapsedSec }) }}</span>
          </div>
          <div class="h-5 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div class="h-24 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div class="h-24 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        </div>

        <Card
          v-else-if="!report"
          class="flex flex-col items-center justify-center gap-2 p-10 text-center"
          data-test="manuscript-review-empty"
        >
          <FileText class="size-8 text-muted-foreground" aria-hidden="true" />
          <p class="text-sm font-medium">{{ t("research.review.emptyTitle") }}</p>
          <p class="max-w-sm text-sm text-muted-foreground">
            {{ t("research.review.emptyDesc") }}
          </p>
        </Card>

        <template v-else>
          <Card class="p-4" data-test="manuscript-review-summary">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="text-base font-semibold">{{ t("research.review.summaryHeading") }}</h2>
                  <Badge
                    class="border"
                    :class="readinessMeta[report.overall_readiness].className"
                    data-test="manuscript-readiness"
                  >
                    {{ readinessMeta[report.overall_readiness].label }}
                  </Badge>
                  <Badge v-if="report.llm_degraded" variant="outline" data-test="manuscript-degraded">
                    {{ t("research.review.degradedBadge") }}
                  </Badge>
                </div>
                <p v-if="report.summary" class="mt-2 text-sm leading-relaxed text-foreground/90">
                  {{ report.summary }}
                </p>
                <p class="mt-2 text-xs text-muted-foreground">
                  {{
                    t("research.review.summaryMeta", {
                      filename: report.filename,
                      chars: report.char_count.toLocaleString(locale === "en" ? "en-US" : "zh-CN"),
                      issues: totalIssues,
                    })
                  }}
                </p>
              </div>
              <div class="flex gap-2">
                <div
                  v-for="severity in (['critical', 'major', 'minor'] as const)"
                  :key="severity"
                  class="min-w-20 rounded-md border px-3 py-2 text-center"
                  :class="SEVERITY_META[severity].className"
                  :data-test="`manuscript-count-${severity}`"
                >
                  <div class="text-lg font-semibold tabular-nums">
                    {{ report.counts_by_severity[severity] ?? 0 }}
                  </div>
                  <div class="text-xs">{{ SEVERITY_META[severity].label }}</div>
                </div>
              </div>
            </div>

            <div
              v-if="referenceSummary"
              class="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground tabular-nums"
              data-test="manuscript-reference-summary"
            >
              <span>{{ t("research.review.refAuditTotal", { count: referenceSummary.total }) }}</span>
              <span class="text-success">{{ t("research.review.refAuditVerified", { count: referenceSummary.verified }) }}</span>
              <span class="text-warning">{{ t("research.review.refAuditMismatch", { count: referenceSummary.mismatch }) }}</span>
              <span class="text-destructive">{{ t("research.review.refAuditNotFound", { count: referenceSummary.notFound }) }}</span>
              <span>{{ t("research.review.refAuditUnverified", { count: referenceSummary.unverified }) }}</span>
            </div>
          </Card>

          <div class="flex flex-wrap items-center gap-1.5" role="tablist">
            <Button
              v-for="option in [
                { value: 'all', label: t('research.review.filterAll', { count: totalIssues }) },
                {
                  value: 'critical',
                  label: `Critical ${report.counts_by_severity.critical ?? 0}`,
                },
                { value: 'major', label: `Major ${report.counts_by_severity.major ?? 0}` },
                { value: 'minor', label: `Minor ${report.counts_by_severity.minor ?? 0}` },
              ] as const"
              :key="option.value"
              type="button"
              size="sm"
              :variant="activeSeverity === option.value ? 'default' : 'outline'"
              :data-test="`manuscript-filter-${option.value}`"
              @click="activeSeverity = option.value"
            >
              {{ option.label }}
            </Button>
          </div>

          <div class="flex flex-col gap-3">
            <Card
              v-for="item in filteredFindings"
              :key="item.finding_id"
              class="p-4"
              data-test="manuscript-finding"
            >
              <div class="flex flex-wrap items-center gap-2">
                <Badge
                  class="border"
                  :class="SEVERITY_META[item.severity].className"
                  :data-test="`manuscript-finding-severity-${item.finding_id}`"
                >
                  {{ SEVERITY_META[item.severity].label }}
                </Badge>
                <Badge
                  variant="outline"
                  :data-test="`manuscript-finding-category-${item.finding_id}`"
                >
                  {{ categoryLabel(item.category) }}
                </Badge>
                <span class="text-xs text-muted-foreground">{{ findingLocation(item) }}</span>
                <span class="ml-auto text-xs text-muted-foreground">
                  {{
                    item.source === "deterministic_audit"
                      ? t("research.review.sourceDeterministic")
                      : item.source === "reference_verifier"
                        ? t("research.review.sourceVerifier")
                        : t("research.review.sourceLlm")
                  }}
                </span>
              </div>
              <p class="mt-2 text-sm leading-relaxed">{{ item.issue }}</p>
              <blockquote
                v-if="item.evidence_excerpt"
                class="mt-2 border-l-2 border-border pl-3 text-sm text-muted-foreground"
              >
                {{ item.evidence_excerpt }}
              </blockquote>
              <p class="mt-2 text-sm text-foreground/90">
                <span class="font-medium">{{ t("research.review.suggestionPrefix") }}</span>{{ item.suggestion }}
              </p>
            </Card>

            <Card
              v-if="filteredFindings.length === 0"
              class="flex items-center gap-2 p-6 text-sm text-muted-foreground"
              data-test="manuscript-findings-empty"
            >
              <CheckCircle2 class="size-4 text-success" />
              {{ t("research.review.findingsEmpty") }}
            </Card>
          </div>

          <Card v-if="report.revision_checklist.length" class="p-4" data-test="manuscript-checklist">
            <h3 class="text-sm font-semibold">{{ t("research.review.checklistTitle") }}</h3>
            <ol class="mt-2 list-decimal space-y-1 pl-5 text-sm">
              <li v-for="(item, index) in report.revision_checklist" :key="index">
                {{ item }}
              </li>
            </ol>
          </Card>

          <div
            v-else-if="report.llm_degraded"
            class="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning"
          >
            <AlertTriangle class="mt-0.5 size-4 shrink-0" />
            {{ t("research.review.degradedNote") }}
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
