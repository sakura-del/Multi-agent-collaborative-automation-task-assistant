<script setup lang="ts">
import { computed, inject, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { ArrowUpRight, BookOpen, ChevronDown, CircleCheck, Copy, Download, FileText, Loader2, Upload } from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ConfirmBar from "@/components/common/ConfirmBar.vue";
import DeleteIconButton from "@/components/common/DeleteIconButton.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import FilePicker from "@/components/common/FilePicker.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { toastSuccess } from "@/lib/toast";
import { deleteTemplate, listTemplates, renderTemplate, uploadTemplate } from "@/api/templates";
import type { TemplateOut } from "@/api/types";

// Word 模板管理页（Phase 1 P1-A · 2026-10-26 重设计）：列表 + 上传 .docx + 校验渲染 + 删除
//
// ## 这次重设计修的缺陷（取证得到的）
//
// 取证（服务器真实渲染 + Playwright 结构导出）：本页「渲染」按钮发送的载荷是
// **假内容** —— `sections[key] = "示例内容（key）"`、
// `bibliography = ["[1] 示例参考文献"]`。用真实模板（7 个占位符）渲染后成稿正文逐段是
// `示例内容（title）`、`示例内容（abstract）`…，**正文总字符数 129**。
// 而页面上 `HAS_DEMO_WORD = false` —— 用户完全不知道下载到的是占位文本。
//
// 后端契约本身是**严的**：`_validate_contract` 缺占位符内容会直接 400 拒绝
// （「拒绝静默丢内容」）。所以缺陷 100% 在前端：它主动填假内容绕过了契约。
//
// **修法（用户已确认）**：不假装生成成稿。
// - 按钮从「渲染」改为「校验模板」，语义是「验证这个模板能不能用」；
// - 页面与成功提示都明确写「用示例文本填充」；
// - 真实成稿由任务详情页的导出流程产生（那里有真实综述正文与已 CSL 渲染的参考文献）。
//
// 第二个缺陷：删除无二次确认（后端会 unlink 磁盘文件），已加确认。
const ACCEPTED = [".docx"];
const router = inject(routerKey, null);
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const guideOpen = ref(false);

const standardPlaceholders = computed(() => [
  { tag: "{{title}}", desc: t("research.templates.placeholders.title") },
  { tag: "{{abstract}}", desc: t("research.templates.placeholders.abstract") },
  { tag: "{{body}}", desc: t("research.templates.placeholders.body") },
  { tag: "{{references}}", desc: t("research.templates.placeholders.references") },
]);

async function copyPlaceholderTag(tag: string) {
  try {
    await navigator.clipboard?.writeText?.(tag);
    toastSuccess(t("research.templates.copiedTagToast", { tag }));
  } catch {
    // 无剪贴板权限时静默跳过
  }
}

function goToTasksExport() {
  if (router) {
    void router.push({ name: "tasks" });
  } else if (typeof window !== "undefined") {
    window.location.assign("/tasks");
  }
}

const templates = ref<TemplateOut[]>([]);
const loading = ref(false);
const loaded = ref(false);
const showSkeleton = useDelayedLoading(() => loading.value && !templates.value.length);
const loadError = ref<string | null>(null);
const uploadError = ref<string | null>(null);
const renderError = ref<string | null>(null);
const uploadMessage = ref<string | null>(null);
const renderMessage = ref<string | null>(null);
const uploading = ref(false);
const renderingId = ref<string | null>(null);
const deletingId = ref<string | null>(null);
/** 待确认删除的模板 id（非空时该行显示确认条）。 */
const confirmingDeleteId = ref<string | null>(null);
const selectedFile = ref<File | null>(null);
const templateName = ref("");
const filePicker = ref<{ reset: () => void } | null>(null);

const hint = computed(() => {
  if (!templates.value.length) {
    return t("research.templates.hintEmpty");
  }
  return t("research.templates.hintCount", { count: templates.value.length });
});

onMounted(() => {
  void refresh();
});

async function refresh() {
  loading.value = true;
  loadError.value = null;
  try {
    templates.value = await listTemplates();
  } catch (error) {
    loadError.value = (error as Error).message || t("research.templates.loadFailed");
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

function fileError(file: File | null): string | null {
  if (!file) {
    return t("research.templates.selectFileFirst");
  }
  if (!ACCEPTED.includes(extensionOf(file.name))) {
    return t("research.templates.unsupportedFile", { exts: ACCEPTED.join(" / ") });
  }
  return null;
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  selectedFile.value = file;
  uploadMessage.value = null;
  // 点选文件/取消选择器时不提前弹「请先选择模板文件」，空文件校验留到提交时触发（Issue #60）；
  // 仅当用户已选中文件但格式不合法（如 .docm）时即时提示。
  uploadError.value = file ? fileError(file) : null;
  // 名称留空时用文件名（不含扩展名）作为默认显示名
  if (file && !templateName.value) {
    const index = file.name.lastIndexOf(".");
    templateName.value = index > 0 ? file.name.slice(0, index) : file.name;
  }
}

async function handleUpload() {
  uploadMessage.value = null;
  const invalid = fileError(selectedFile.value);
  if (invalid) {
    uploadError.value = invalid;
    return;
  }
  uploadError.value = null;
  uploading.value = true;
  try {
    const created = await uploadTemplate(
      selectedFile.value as File,
      templateName.value.trim() || t("research.templates.untitledTemplate")
    );
    uploadMessage.value = t("research.templates.uploadSuccessMsg", {
      name: created.name,
      count: created.placeholders.length,
    });
    toastSuccess(t("research.templates.uploadSuccessToast", { name: created.name }));
    selectedFile.value = null;
    templateName.value = "";
    filePicker.value?.reset?.();
    await refresh();
  } catch (error) {
    // 后端 400 的 detail（含逐条 reasons）在这里展示
    uploadError.value = (error as Error).message || t("research.templates.uploadFailed");
  } finally {
    uploading.value = false;
  }
}

/**
 * 用**示例文本**校验模板结构（不产出真实成稿）。
 *
 * ## 为什么明确是「校验」而不是「渲染」
 *
 * 这一页没有真实综述内容可填：正文在任务里、参考文献由任务级引用样式渲染。
 * 所以这里只能用示例文本填充，目的是让用户**验证模板能不能用**
 * （占位符是否齐全、样式是否套上、能否打开）。
 *
 * 旧实现把按钮叫「渲染」、成功提示叫「已生成成稿」，
 * 用户下载后看到的却是 `示例内容（title）` 这类占位文本 —— 那是误导。
 *
 * 后端 `_validate_contract` 会在缺占位符时 400 拒绝，所以这次调用同时是一次
 * **真实的结构校验**：模板有问题会在这里暴露，不用等到真正导出时才发现。
 */
async function handleValidate(template: TemplateOut) {
  renderError.value = null;
  renderMessage.value = null;
  renderingId.value = template.template_id;
  try {
    // 示例载荷：占位符 key → 可辨识的示例文本（含 key 名，便于对照版式位置）
    const sections: Record<string, string> = {};
    const bibliography: string[] = [];
    for (const item of template.placeholders) {
      // 后端 `PlaceholderOut.sample` 有值就用它（模板作者声明的样例更贴切）
      const sample = item.sample?.trim() || t("research.templates.sampleText", { key: item.key });
      if (item.key.toLowerCase().includes("ref")) {
        bibliography.push(`[1] ${sample}`);
      } else {
        sections[item.key] = sample;
      }
    }
    const blob = await renderTemplate(template.template_id, { sections, bibliography });
    downloadBlob(
      blob,
      `${template.name || template.template_id}${t("research.templates.validateFilenameSuffix")}`,
    );
    renderMessage.value = t("research.templates.validateSuccessMsg", { name: template.name });
    toastSuccess(t("research.templates.validateSuccessToast"));
  } catch (error) {
    renderError.value = (error as Error).message || t("research.templates.validateFailed");
  } finally {
    renderingId.value = null;
  }
}

/** 触发浏览器下载（happy-dom 下无真实下载，但会调用 createObjectURL 与 click） */
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** 第一次点击：进入确认态（不删）。 */
function requestDelete(template: TemplateOut) {
  uploadError.value = null;
  renderError.value = null;
  uploadMessage.value = null;
  renderMessage.value = null;
  confirmingDeleteId.value = template.template_id;
}

function cancelDelete() {
  confirmingDeleteId.value = null;
}

/** 确认后才真正删除（后端会 unlink 磁盘文件）。 */
async function confirmDelete(template: TemplateOut) {
  uploadError.value = null;
  renderError.value = null;
  uploadMessage.value = null;
  renderMessage.value = null;
  deletingId.value = template.template_id;
  try {
    await deleteTemplate(template.template_id);
    confirmingDeleteId.value = null;
    uploadMessage.value = t("research.templates.deleteSuccessMsg", { name: template.name });
    toastSuccess(t("research.templates.deleteSuccessToast"));
    await refresh();
  } catch (error) {
    uploadError.value = (error as Error).message || t("research.templates.deleteFailed");
  } finally {
    deletingId.value = null;
  }
}

/**
 * 占位符的展示文本：**优先用后端给的 `label`**，没有才退回 key。
 *
 * 后端 `PlaceholderOut` 有 `label` / `required` / `sample` 三个字段，
 * 只显示 key 会让模板作者写的说明白写（实测服务器返回的 label 为空，
 * 但那是这份模板没声明 —— 前端不能因此永远不显示 label）。
 */
function placeholderLabel(item: TemplateOut["placeholders"][number]): string {
  const label = item.label?.trim();
  if (!label) {
    return item.key;
  }
  if (label === item.key) return label;
  return isEn.value ? `${label} (${item.key})` : `${label}（${item.key}）`;
}
</script>

<template>
  <section>
    <PageHeader :eyebrow="t('research.templates.eyebrow')" :title="t('research.templates.pageTitle')" :description="hint" />

    <ErrorBanner
      :message="loadError"
      testid="template-load-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="loadError = null"
      @retry="refresh()"
    />

    <form
      class="mb-3 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4"
      data-test="template-upload-form"
      @submit.prevent="handleUpload"
    >
      <div class="grid gap-1.5">
        <Label for="template-file">{{ t("research.templates.fileLabel") }}</Label>
        <FilePicker
          id="template-file"
          ref="filePicker"
          data-test="template-file"
          :accept="ACCEPTED.join(',')"
          :placeholder="t('research.templates.filePlaceholder')"
          @change="onFileChange"
        />
      </div>
      <div class="grid min-w-48 flex-1 gap-1.5">
        <Label for="template-name">{{ t("research.templates.nameLabel") }}</Label>
        <Input
          id="template-name"
          v-model="templateName"
          data-test="template-name"
          type="text"
          :placeholder="t('research.templates.namePlaceholder')"
        />
      </div>
      <Button data-test="template-upload-submit" type="submit" :disabled="uploading">
        <Loader2 v-if="uploading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <Upload v-else :size="15" aria-hidden="true" />
        <span>{{ uploading ? t("research.templates.uploading") : t("research.templates.uploadAction") }}</span>
      </Button>
    </form>

    <ErrorBanner :message="uploadError" testid="template-upload-error" @dismiss="uploadError = null" />
    <ErrorBanner :message="renderError" testid="template-render-error" @dismiss="renderError = null" />
    <Alert
      v-if="uploadMessage"
      variant="success"
      class="mb-3"
      data-test="template-upload-success"
      @update:open="(v) => { if (!v) uploadMessage = null; }"
    >
      <CircleCheck />
      <span>{{ uploadMessage }}</span>
    </Alert>
    <Alert
      v-if="renderMessage"
      variant="muted"
      class="mb-3"
      data-test="template-render-success"
      @update:open="(v) => { if (!v) renderMessage = null; }"
    >
      <CircleCheck />
      <div class="flex flex-1 flex-wrap items-center justify-between gap-2">
        <span>{{ renderMessage }}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-test="template-goto-tasks"
          @click="goToTasksExport"
        >
          <span>{{ t("research.templates.gotoTasksExport") }}</span>
          <ArrowUpRight :size="13" aria-hidden="true" />
        </Button>
      </div>
    </Alert>

    <!-- 如何制作 .docx 模板：默认收起，需用时一键查看占位符速查 -->
    <section class="mb-3 rounded-lg border border-border bg-card">
      <button
        type="button"
        data-test="template-guide-toggle"
        :aria-expanded="guideOpen"
        class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/40"
        @click="guideOpen = !guideOpen"
      >
        <span class="flex items-center gap-1.5">
          <BookOpen :size="14" class="text-primary" aria-hidden="true" />
          <span>{{ t("research.templates.guideToggle") }}</span>
        </span>
        <ChevronDown
          :size="14"
          class="text-muted-foreground transition-transform duration-150 motion-reduce:transition-none"
          :class="guideOpen ? 'rotate-180' : ''"
          aria-hidden="true"
        />
      </button>
      <AnimatedCollapse :open="guideOpen">
        <div
          data-test="template-guide-body"
          class="space-y-2 border-t border-border px-3.5 py-3 text-xs text-muted-foreground"
        >
          <p>
            {{ t("research.templates.guideIntro1") }}<code class="rounded bg-muted px-1" v-text="'{{title}}'" />{{ t("research.templates.guideIntro2") }}
            <strong>.docx</strong>{{ t("research.templates.guideIntro3") }}<code>.docm</code>{{ t("research.templates.guideIntro4") }}
          </p>
          <div class="grid gap-1.5 sm:grid-cols-2">
            <button
              v-for="item in standardPlaceholders"
              :key="item.tag"
              type="button"
              :data-test="`template-guide-copy-${item.tag.replace(/[{}]/g, '')}`"
              class="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-left transition-colors hover:bg-muted/50"
              @click="copyPlaceholderTag(item.tag)"
            >
              <span>
                <code class="font-mono text-foreground">{{ item.tag }}</code>
                <span class="ml-1.5 text-[11px] text-muted-foreground">{{ item.desc }}</span>
              </span>
              <Copy :size="12" class="shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
          <p class="text-[11px]">
            {{ t("research.templates.guideHeadingTip") }}
          </p>
        </div>
      </AnimatedCollapse>
    </section>

    <div v-if="showSkeleton" class="space-y-2" data-test="template-list-skeleton">
      <div
        v-for="i in 3"
        :key="i"
        class="h-24 rounded-lg border border-border bg-card p-3"
      >
        <div class="h-4 w-1/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div class="mt-2 h-3 w-2/3 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
        <div class="mt-3 h-3 w-1/4 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>
    </div>
    <EmptyState
      v-else-if="loaded && !loading && !templates.length"
      testid="template-empty"
      :title="t('research.templates.emptyTitle')"
      :description="t('research.templates.emptyDesc')"
    />
    <template v-else-if="templates.length">
      <!-- 示例标注：用户必须知道「校验」下载的是占位文本，不是真实成稿 -->
      <p
        data-test="template-sample-note"
        class="mb-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        {{ t("research.templates.sampleNote1") }}<strong>{{ t("research.templates.sampleNoteSample") }}</strong>{{ t("research.templates.sampleNote2") }}<strong>{{ t("research.templates.sampleNoteNotReal") }}</strong>{{ t("research.templates.sampleNote3") }}
      </p>

      <ul class="space-y-2">
        <Card
          v-for="template in templates"
          :key="template.template_id"
          as="li"
          size="compact"
          class="gap-0 px-3 py-2.5"
          :data-test="`template-row-${template.template_id}`"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <FileText :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="text-sm font-medium">{{ template.name }}</span>
              <Badge
                v-if="template.source === 'builtin'"
                data-test="template-builtin-badge"
              >
                {{ t("research.templates.builtinBadge") }}
              </Badge>
              <Badge variant="muted">{{ t("research.templates.placeholderCountBadge", { count: template.placeholders.length }) }}</Badge>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                class="shrink-0 whitespace-nowrap"
                :data-test="`template-render-${template.template_id}`"
                :disabled="renderingId === template.template_id"
                :title="t('research.templates.validateBtnTitle')"
                @click="handleValidate(template)"
              >
                <Loader2
                  v-if="renderingId === template.template_id"
                  class="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <Download v-else :size="15" aria-hidden="true" />
                <span>{{ renderingId === template.template_id ? t("research.templates.validating") : t("research.templates.validateBtn") }}</span>
              </Button>
              <DeleteIconButton
                v-if="template.source !== 'builtin'"
                size="sm"
                :icon-size="15"
                :data-test="`template-delete-${template.template_id}`"
                :disabled="deletingId === template.template_id"
                :title="t('research.templates.deleteAria', { name: template.name })"
                :aria-label="t('research.templates.deleteAria', { name: template.name })"
                @click="requestDelete(template)"
              />
            </div>
          </div>

          <!-- 删除确认：后端会 unlink 磁盘文件 -->
          <ConfirmBar
            v-if="confirmingDeleteId === template.template_id"
            class="mt-2"
            :title="t('research.templates.deleteConfirmTitle', { name: template.name })"
            :consequence="t('research.templates.deleteConfirmConsequence')"
            :confirm-label="t('research.templates.deleteConfirmBtn')"
            :loading="deletingId === template.template_id"
            :confirm-testid="`template-delete-confirm-${template.template_id}`"
            :cancel-testid="`template-delete-cancel-${template.template_id}`"
            @confirm="confirmDelete(template)"
            @cancel="cancelDelete"
          />

          <div v-if="template.placeholders.length" class="mt-1.5 flex flex-wrap gap-1">
            <code
              v-for="item in template.placeholders"
              :key="item.key"
              class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
              :data-test="`template-placeholder-${item.key}`"
            >
              {{ placeholderLabel(item) }}
            </code>
          </div>

          <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <code class="rounded bg-muted px-1 py-0.5">{{ template.template_id }}</code>
            <span>
              {{
                t("research.templates.metaInfo", {
                  kb: Math.round(template.size / 1024),
                  styles: Object.keys(template.style_map).length,
                })
              }}
            </span>
          </div>
        </Card>
      </ul>
    </template>
  </section>
</template>
