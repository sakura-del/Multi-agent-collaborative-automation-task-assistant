<script setup lang="ts">
// 只读公开分享（Issue #172）：已完成任务的「生成 / 复制 / 轮换 / 撤销」入口。
//
// 安全设计：后端只在「创建」响应里返回一次明文 token，之后只能看到元信息；
// 因此这里把「重新生成」明示为轮换（旧链接立即失效），不做不可实现的「再次查看链接」。
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy, Link2, Loader2, Share2, Trash2 } from "lucide-vue-next";

import { MotionDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { createTaskShareLink, getTaskShareMeta, revokeTaskShareLinks } from "@/api/share";
import type { TaskShareLink, TaskShareMeta } from "@/api/types";
import { toastError, toastSuccess } from "@/lib/toast";

const props = defineProps<{ taskId: string }>();
const { t } = useI18n();

const open = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const meta = ref<TaskShareMeta | null>(null);
const created = ref<TaskShareLink | null>(null);
const expiresDays = ref<"7" | "30" | "0">("30");
const copied = ref(false);

const shareUrl = computed(() =>
  created.value ? `${window.location.origin}${created.value.share_path}` : "",
);

const expiryOptions = computed<readonly SelectOption[]>(() => [
  { value: "7", label: t("tasks.share.days7") },
  { value: "30", label: t("tasks.share.days30") },
  { value: "0", label: t("tasks.share.permanent") },
]);

const expiryLabel = computed(() => {
  const days = Number.parseInt(expiresDays.value, 10);
  return days === 0 ? t("tasks.share.permanent") : t("tasks.share.daysUnit", { days });
});

async function loadMeta(): Promise<void> {
  try {
    meta.value = await getTaskShareMeta(props.taskId);
  } catch {
    // 元信息失败不阻塞打开对话框；创建时还会再校验
    meta.value = null;
  }
}

async function openDialog(): Promise<void> {
  open.value = true;
  error.value = null;
  created.value = null;
  copied.value = false;
  await loadMeta();
}

async function generate(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    const days = Number.parseInt(expiresDays.value, 10);
    created.value = await createTaskShareLink(props.taskId, days > 0 ? days : null);
    meta.value = null;
    toastSuccess(t("tasks.share.createdToast"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.share.createFailed");
  } finally {
    busy.value = false;
  }
}

async function copyLink(): Promise<void> {
  if (!shareUrl.value) return;
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    copied.value = true;
    toastSuccess(t("tasks.share.copiedToast"));
    window.setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    toastError(t("tasks.share.copyFailedToast"));
  }
}

async function revoke(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await revokeTaskShareLinks(props.taskId);
    created.value = null;
    await loadMeta();
    toastSuccess(t("tasks.share.revokedToast"));
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.share.revokeFailed");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Button
    type="button"
    size="sm"
    variant="outline"
    class="h-8 gap-1.5 text-xs"
    data-test="task-share-button"
    @click="openDialog"
  >
    <Share2 :size="14" aria-hidden="true" />
    <span>{{ t("tasks.share.button") }}</span>
  </Button>

  <MotionDialog
    v-model:open="open"
    :title="t('tasks.share.title')"
    :aria-label="t('tasks.share.title')"
    :panel-attrs="{ 'data-test': 'task-share-dialog', class: 'p-4' }"
  >
    <p class="text-xs leading-relaxed text-muted-foreground">
      {{ t("tasks.share.description") }}
    </p>

    <ErrorBanner :message="error" class="mt-3" @dismiss="error = null" />

    <!-- 刚生成：展示一次性明文链接 -->
    <div v-if="created" class="mt-4 grid gap-2" data-test="share-created-panel">
      <Label for="share-link">{{ t("tasks.share.createdLabel") }}</Label>
      <div class="flex flex-wrap items-center gap-2">
        <input
          id="share-link"
          :value="shareUrl"
          readonly
          data-test="share-link-input"
          class="h-9 min-w-0 flex-1 rounded-md border border-input bg-muted/40 px-3 font-mono text-xs text-foreground"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <Button
          type="button"
          size="sm"
          class="h-9 shrink-0 gap-1.5"
          data-test="share-copy"
          @click="copyLink"
        >
          <Check v-if="copied" :size="14" aria-hidden="true" />
          <Copy v-else :size="14" aria-hidden="true" />
          {{ copied ? t("common.actions.copied") : t("common.actions.copy") }}
        </Button>
        <a
          :href="shareUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-xs text-primary underline underline-offset-2"
          data-test="share-open"
        >{{ t("tasks.share.openNewTab") }}</a>
      </div>
      <p class="text-xs text-muted-foreground">
        {{ t("tasks.share.expiresAtPrefix") }}{{ created.expires_at ? created.expires_at.slice(0, 19).replace("T", " ") : t("tasks.share.permanent") }}
      </p>
    </div>

    <!-- 已有活跃链接：只能看到元信息；链接明文不再可查 -->
    <div v-else class="mt-4 grid gap-3">
      <div
        v-if="meta?.exists"
        class="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
        data-test="share-existing-panel"
      >
        <p class="font-medium text-foreground">{{ t("tasks.share.existingTitle") }}</p>
        <p class="mt-1 text-muted-foreground">
          {{
            t("tasks.share.existingMeta", {
              created: meta.created_at ? meta.created_at.slice(0, 19).replace("T", " ") : "—",
              views: meta.view_count ?? 0,
              expiry: meta.expires_at
                ? t("tasks.share.existingExpiryDate", { date: meta.expires_at.slice(0, 10) })
                : t("tasks.share.permanent"),
            })
          }}
        </p>
        <p class="mt-1 text-muted-foreground">
          {{ t("tasks.share.existingSecurityNote") }}
        </p>
      </div>

      <div class="flex flex-wrap items-end gap-2">
        <div class="grid gap-1.5">
          <Label for="share-expiry">{{ t("tasks.share.expiry") }}</Label>
          <Select
            id="share-expiry"
            :model-value="expiresDays"
            :options="expiryOptions"
            test-id="share-expiry-select"
            :aria-label="t('tasks.share.expiry')"
            size="md"
            placement="top"
            class="min-w-[116px]"
            @update:model-value="expiresDays = $event as '7' | '30' | '0'"
          />
        </div>
        <Button
          type="button"
          size="sm"
          class="h-9 gap-1.5"
          data-test="share-create"
          :disabled="busy"
          @click="generate"
        >
          <Loader2 v-if="busy" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Link2 v-else :size="14" aria-hidden="true" />
          {{
            meta?.exists
              ? t("tasks.share.rotate")
              : t("tasks.share.generate", { expiry: expiryLabel })
          }}
        </Button>
        <Button
          v-if="meta?.exists"
          type="button"
          size="sm"
          variant="outline"
          class="h-9 gap-1.5 text-destructive"
          data-test="share-revoke"
          :disabled="busy"
          @click="revoke"
        >
          <Trash2 :size="14" aria-hidden="true" />
          {{ t("tasks.share.revoke") }}
        </Button>
      </div>
    </div>
  </MotionDialog>
</template>
