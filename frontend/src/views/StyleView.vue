<script setup lang="ts">
/**
 * 引用样式管理页（Issue #4 M2 §1.5 · 2026-10-26 重设计）。
 *
 * ## 这次重设计修的两个真实缺陷（取证得到的，不是版式偏好）
 *
 * 取证方式：服务器真实接口 + Playwright 结构导出（文本/可点元素/元信息去重）。
 *
 * | # | 缺陷 | 取证证据 |
 * | --- | --- | --- |
 * | 1 | **完全没有预览** | `HAS_PREVIEW_WORD = false`；`CLICKABLE` 只有 9 个导航链接 + 上传按钮 + 退出登录，每个样式行不可点不可展开 |
 * | 2 | **删除没有确认** | 删除按钮直接 `@click="handleDelete"`。后端会 unlink 磁盘文件，误点一下就得重新上传 |
 *
 * ## 缺陷 1 为什么严重
 *
 * 6 个样式里 `gbt7714-2025-numeric` 与 `gbt7714-2015-numeric` 的
 * numbering / ordering / locale **完全相同**（实测 `META_DISTINCT = 5/6`）。
 * 用户光看 `citation-number · citation-order · zh-CN` **分不出区别**，
 * 而这两个样式的实际输出差异明显（2015 版作者全大写、无 `[J]` 类型标识）。
 *
 * ## 预览为什么由后端渲染
 *
 * 导出走 `CitationRenderer`（citeproc + 真实 `.csl`）。前端另写格式化器 =
 * 第二份 CSL 实现，必然漂移 —— 用户会看到「预览长这样、下载出来不是」，
 * 比没有预览更糟。所以预览调 `GET /citation-styles/previews`。
 *
 * ## `warnings` 非空 = 该预览不可信
 *
 * `CitationRenderer` 在 citeproc 失败时**静默回退**极简格式化器，`render()`
 * 依然返回非空条目 —— 看起来完全成功。实测踩过：探针 sys.path 注入让 6 个样式
 * 全部走兜底，输出只有 2 种。所以这里把 warning 显式展示出来。
 *
 * ⚠️ 测试契约（不要改）：`style-upload-form` / `style-file` / `style-upload-submit` /
 * `style-upload-error` / `style-upload-success` / `style-load-error` / `style-empty` /
 * `style-row-<id>` / `style-delete-<id>` / `style-delete-confirm-<id>` /
 * `style-delete-cancel-<id>` / `style-preview-<id>` / `style-preview-warning-<id>` /
 * `style-preview-error` / `style-preview-note`。
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { CircleCheck, Loader2, Upload } from "lucide-vue-next";

import ConfirmBar from "@/components/common/ConfirmBar.vue";
import DeleteIconButton from "@/components/common/DeleteIconButton.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import FilePicker from "@/components/common/FilePicker.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { toastSuccess } from "@/lib/toast";
import {
  CSL_NUMBERING_LABELS,
  CSL_ORDERING_LABELS,
  LOCALE_LABELS,
  enumLabel,
} from "@/utils/enum-labels";
import {
  deleteCitationStyle,
  listCitationStyles,
  previewCitationStyles,
  uploadCitationStyle,
} from "@/api/citation-styles";
import type { CitationStyleOut, CitationStylePreview } from "@/api/types";

const ACCEPTED = [".csl"];
const { t } = useI18n();

const styles = ref<CitationStyleOut[]>([]);
const previews = ref<CitationStylePreview[]>([]);
const previewError = ref<string | null>(null);
const defaultStyleId = ref("");
const loading = ref(false);
/** 首轮加载是否完成（issue #77）：loading 初始 false，空态必须等请求回来再渲染。 */
const loaded = ref(false);
const showSkeleton = useDelayedLoading(() => loading.value && !styles.value.length);
const loadError = ref<string | null>(null);
const uploadError = ref<string | null>(null);
const successMessage = ref<string | null>(null);
const uploading = ref(false);
const deletingId = ref<string | null>(null);
const selectedFile = ref<File | null>(null);
const filePicker = ref<{ reset: () => void } | null>(null);
/** 待确认删除的样式 id（非空时该行显示确认条）。 */
const confirmingDeleteId = ref<string | null>(null);

const defaultStyleTitle = computed(
  () => styles.value.find((style) => style.style_id === defaultStyleId.value)?.title ?? ""
);
const customCount = computed(
  () => styles.value.filter((style) => style.source === "custom").length
);
const hint = computed(() => {
  if (!styles.value.length) {
    return t("research.styles.hintEmpty");
  }
  const base = t("research.styles.hintCount", {
    total: styles.value.length,
    custom: customCount.value,
  });
  return defaultStyleTitle.value
    ? `${base}${t("research.styles.hintDefault", { title: defaultStyleTitle.value })}`
    : base;
});

/** style_id → 预览（按 id 对齐，不依赖数组下标顺序）。 */
const previewById = computed(() => {
  const map = new Map<string, CitationStylePreview>();
  for (const item of previews.value) {
    map.set(item.style_id, item);
  }
  return map;
});

/** 样例条数（用于说明预览口径）。 */
const sampleCount = computed(() => previews.value[0]?.entries.length ?? 0);

onMounted(() => {
  void refresh();
});

/**
 * 加载列表 + 预览。
 *
 * ## 两个请求**分别**处理失败
 *
 * 预览是新功能，失败不该让用户失去「看列表 + 上传 + 删除」的能力；
 * 反过来列表失败时预览也没意义。所以用 `allSettled`，各自报错。
 */
async function refresh() {
  loading.value = true;
  loadError.value = null;
  previewError.value = null;
  try {
    const [listResult, previewResult] = await Promise.allSettled([
      listCitationStyles(),
      previewCitationStyles(),
    ]);

    if (listResult.status === "fulfilled") {
      styles.value = listResult.value.styles;
      defaultStyleId.value = listResult.value.default_style_id;
    } else {
      loadError.value = (listResult.reason as Error).message || t("research.styles.loadFailed");
    }

    if (previewResult.status === "fulfilled") {
      previews.value = previewResult.value.previews;
    } else {
      // 只让预览区降级：列表与上传仍然可用
      previewError.value =
        (previewResult.reason as Error).message || t("research.styles.previewLoadFailed");
      previews.value = [];
    }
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
    return t("research.styles.selectFileFirst");
  }
  if (!ACCEPTED.includes(extensionOf(file.name))) {
    return t("research.styles.unsupportedFile", { exts: ACCEPTED.join(" / ") });
  }
  return null;
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  selectedFile.value = file;
  successMessage.value = null;
  uploadError.value = fileError(file);
}

async function handleUpload() {
  successMessage.value = null;
  const invalid = fileError(selectedFile.value);
  if (invalid) {
    uploadError.value = invalid;
    return;
  }
  uploadError.value = null;
  uploading.value = true;
  try {
    const created = await uploadCitationStyle(selectedFile.value as File);
    const msg = t("research.styles.uploadSuccessMsg", {
      title: created.title,
      id: created.style_id,
    });
    successMessage.value = msg;
    toastSuccess(t("research.styles.uploadSuccessToast", { title: created.title }));
    selectedFile.value = null;
    filePicker.value?.reset?.();
    await refresh();
  } catch (error) {
    // 后端 400 的 detail（含逐条 reasons）在这里展示
    uploadError.value = (error as Error).message || t("research.styles.uploadFailed");
  } finally {
    uploading.value = false;
  }
}

/** 第一次点击：进入确认态（不删）。 */
function requestDelete(styleId: string) {
  uploadError.value = null;
  successMessage.value = null;
  confirmingDeleteId.value = styleId;
}

function cancelDelete() {
  confirmingDeleteId.value = null;
}

/** 确认后才真正删除。 */
async function confirmDelete(styleId: string) {
  uploadError.value = null;
  successMessage.value = null;
  deletingId.value = styleId;
  try {
    await deleteCitationStyle(styleId);
    confirmingDeleteId.value = null;
    const msg = t("research.styles.deleteSuccessMsg", { id: styleId });
    successMessage.value = msg;
    toastSuccess(t("research.styles.deleteSuccessToast"));
    await refresh();
  } catch (error) {
    uploadError.value = (error as Error).message || t("research.styles.deleteFailed");
  } finally {
    deletingId.value = null;
  }
}
</script>

<template>
  <section>
    <PageHeader :eyebrow="t('research.styles.eyebrow')" :title="t('research.styles.pageTitle')" :description="hint" />

    <ErrorBanner
      :message="loadError"
      testid="style-load-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="loadError = null"
      @retry="refresh()"
    />

    <form
      class="mb-3 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4"
      data-test="style-upload-form"
      @submit.prevent="handleUpload"
    >
      <div class="grid gap-1.5">
        <Label for="style-file">{{ t("research.styles.fileLabel") }}</Label>
        <FilePicker
          id="style-file"
          ref="filePicker"
          data-test="style-file"
          :accept="ACCEPTED.join(',')"
          :placeholder="t('research.styles.filePlaceholder')"
          @change="onFileChange"
        />
      </div>
      <Button data-test="style-upload-submit" type="submit" :disabled="uploading">
        <Loader2 v-if="uploading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <Upload v-else :size="15" aria-hidden="true" />
        <span>{{ uploading ? t("research.styles.uploading") : t("research.styles.uploadAction") }}</span>
      </Button>
    </form>

    <ErrorBanner :message="uploadError" testid="style-upload-error" @dismiss="uploadError = null" />
    <Alert
      v-if="successMessage"
      variant="success"
      class="mb-3"
      data-test="style-upload-success"
      @update:open="(v) => { if (!v) successMessage = null; }"
    >
      <CircleCheck />
      <span>{{ successMessage }}</span>
    </Alert>

    <div v-if="showSkeleton" class="space-y-2" data-test="style-list-skeleton">
      <div
        v-for="i in 3"
        :key="i"
        class="h-24 rounded-lg border border-border bg-card p-3"
      >
        <div class="h-4 w-1/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div class="mt-2 h-3 w-1/2 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
        <div class="mt-3 h-8 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>
    </div>
    <EmptyState
      v-else-if="loaded && !loading && !styles.length"
      testid="style-empty"
      :title="t('research.styles.emptyTitle')"
      :description="t('research.styles.emptyDesc')"
    />

    <template v-else-if="styles.length">
      <!-- 预览口径说明：用户需要知道预览用的不是自己的文献 -->
      <div
        v-if="!previewError"
        data-test="style-preview-note"
        class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
      >
        <span>
          {{ t("research.styles.previewNotePrefix") }}<strong>{{ sampleCount }}</strong>{{ t("research.styles.previewNoteSuffix") }}
        </span>
      </div>
      <ErrorBanner :message="previewError" testid="style-preview-error" @dismiss="previewError = null" />

      <ul class="space-y-2">
        <li
          v-for="style in styles"
          :key="style.style_id"
          class="rounded-lg border border-border bg-card px-3 py-2.5"
          :data-test="`style-row-${style.style_id}`"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-sm font-medium">{{ style.title }}</span>
                <Badge :variant="style.source === 'custom' ? 'outline' : 'muted'">
                  {{ style.source === "custom" ? t("research.styles.badgeCustom") : t("research.styles.badgePreset") }}
                </Badge>
                <Badge v-if="style.style_id === defaultStyleId" variant="default">{{ t("research.styles.badgeDefault") }}</Badge>
              </div>
              <div class="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <code class="rounded bg-muted px-1 py-0.5">{{ style.style_id }}</code>
                <span
                  >{{ enumLabel(CSL_NUMBERING_LABELS, style.numbering) }} ·
                  {{ enumLabel(CSL_ORDERING_LABELS, style.ordering) }} ·
                  {{ enumLabel(LOCALE_LABELS, style.default_locale) }}</span
                >
              </div>
            </div>
            <DeleteIconButton
              v-if="style.source === 'custom'"
              size="sm"
              :icon-size="15"
              :data-test="`style-delete-${style.style_id}`"
              :disabled="deletingId === style.style_id"
              :title="t('research.styles.deleteAria', { title: style.title })"
              :aria-label="t('research.styles.deleteAria', { title: style.title })"
              @click="requestDelete(style.style_id)"
            />
          </div>

          <!-- 删除确认：后端会 unlink 磁盘文件，误点就得重新上传 -->
          <ConfirmBar
            v-if="confirmingDeleteId === style.style_id"
            class="mt-2"
            :title="t('research.styles.deleteConfirmTitle', { title: style.title })"
            :consequence="t('research.styles.deleteConfirmConsequence')"
            :confirm-label="t('research.styles.deleteConfirmBtn')"
            :loading="deletingId === style.style_id"
            :confirm-testid="`style-delete-confirm-${style.style_id}`"
            :cancel-testid="`style-delete-cancel-${style.style_id}`"
            @confirm="confirmDelete(style.style_id)"
            @cancel="cancelDelete"
          />

          <!-- 预览：真实渲染结果（后端 citeproc 渲染，与导出同一引擎） -->
          <div
            v-if="previewById.get(style.style_id)"
            :data-test="`style-preview-${style.style_id}`"
            class="mt-2 rounded-md border border-border bg-background px-2.5 py-2"
          >
            <p
              v-for="(entry, index) in previewById.get(style.style_id)?.entries ?? []"
              :key="index"
              class="text-xs leading-relaxed text-foreground"
            >
              {{ entry }}
            </p>
            <!-- 行内标记：用户要能看出「正文里引用长什么样」 -->
            <p
              v-if="Object.keys(previewById.get(style.style_id)?.markers ?? {}).length"
              class="mt-1 text-[11px] text-muted-foreground"
            >
              {{ t("research.styles.markersLabel") }}
              <code
                v-for="(marker, refId) in previewById.get(style.style_id)?.markers ?? {}"
                :key="refId"
                class="mr-1 rounded bg-muted px-1 py-0.5"
              >
                {{ marker }}
              </code>
            </p>
            <!-- 兜底告警：非空说明该输出不代表此样式，必须显式提示 -->
            <p
              v-if="previewById.get(style.style_id)?.warnings?.length"
              :data-test="`style-preview-warning-${style.style_id}`"
              class="mt-1 rounded bg-warning/12 px-1.5 py-1 text-[11px] text-warning"
            >
              {{ t("research.styles.previewWarning") }}
              {{ previewById.get(style.style_id)?.warnings?.[0] }}
            </p>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>
