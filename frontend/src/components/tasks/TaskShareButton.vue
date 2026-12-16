<script setup lang="ts">
// 只读公开分享（Issue #172）：已完成任务的「生成 / 复制 / 轮换 / 撤销」入口。
//
// 安全设计：后端只在「创建」响应里返回一次明文 token，之后只能看到元信息；
// 因此这里把「重新生成」明示为轮换（旧链接立即失效），不做不可实现的「再次查看链接」。
import { computed, ref } from "vue";
import { Check, Copy, Link2, Loader2, Share2, Trash2 } from "lucide-vue-next";

import { MotionDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { createTaskShareLink, getTaskShareMeta, revokeTaskShareLinks } from "@/api/share";
import type { TaskShareLink, TaskShareMeta } from "@/api/types";
import { toastError, toastSuccess } from "@/lib/toast";

const props = defineProps<{ taskId: string }>();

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

const expiryLabel = computed(() => {
  const days = Number.parseInt(expiresDays.value, 10);
  return days === 0 ? "长期有效" : `${days} 天`;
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
    toastSuccess("只读分享链接已生成，请立即复制");
  } catch (err) {
    error.value = err instanceof Error ? err.message : "生成分享链接失败";
  } finally {
    busy.value = false;
  }
}

async function copyLink(): Promise<void> {
  if (!shareUrl.value) return;
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    copied.value = true;
    toastSuccess("分享链接已复制");
    window.setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    toastError("复制失败，请手动选中链接复制");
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
    toastSuccess("已撤销分享：旧链接立即失效");
  } catch (err) {
    error.value = err instanceof Error ? err.message : "撤销分享链接失败";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    data-test="task-share-button"
    class="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-slate-200/85 bg-white/85 px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/12"
    @click="openDialog"
  >
    <Share2 :size="13.5" aria-hidden="true" />
    <span>公开分享</span>
  </button>

  <MotionDialog
    v-model:open="open"
    title="只读分享链接"
    aria-label="只读分享链接"
    :panel-attrs="{ 'data-test': 'task-share-dialog', class: 'p-4' }"
  >
    <p class="text-xs leading-relaxed text-muted-foreground">
      分享页只展示综述正文、参考文献、句级核验与 PRISMA 筛选统计；不包含账号、任务配置、配额或
      API 凭据。任何拿到链接的人都可以只读访问（可设有效期，可随时撤销）。
    </p>

    <ErrorBanner :message="error" class="mt-3" @dismiss="error = null" />

    <!-- 刚生成：展示一次性明文链接 -->
    <div v-if="created" class="mt-4 grid gap-2" data-test="share-created-panel">
      <Label for="share-link">分享链接（只显示这一次，请立即复制）</Label>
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
          {{ copied ? "已复制" : "复制" }}
        </Button>
        <a
          :href="shareUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-xs text-primary underline underline-offset-2"
          data-test="share-open"
        >新标签打开 ↗</a>
      </div>
      <p class="text-xs text-muted-foreground">
        有效期：{{ created.expires_at ? created.expires_at.slice(0, 19).replace("T", " ") : "长期有效" }}
      </p>
    </div>

    <!-- 已有活跃链接：只能看到元信息；链接明文不再可查 -->
    <div v-else class="mt-4 grid gap-3">
      <div
        v-if="meta?.exists"
        class="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
        data-test="share-existing-panel"
      >
        <p class="font-medium text-foreground">当前已有活跃分享链接</p>
        <p class="mt-1 text-muted-foreground">
          创建于 {{ meta.created_at ? meta.created_at.slice(0, 19).replace("T", " ") : "—" }} ·
          已被浏览 {{ meta.view_count ?? 0 }} 次 ·
          {{ meta.expires_at ? `到期 ${meta.expires_at.slice(0, 10)}` : "长期有效" }}
        </p>
        <p class="mt-1 text-muted-foreground">
          出于安全考虑，已生成的链接无法再次查看明文；重新生成会立即吊销旧链接。
        </p>
      </div>

      <div class="flex flex-wrap items-end gap-2">
        <div class="grid gap-1.5">
          <Label for="share-expiry">有效期</Label>
          <select
            id="share-expiry"
            v-model="expiresDays"
            data-test="share-expiry-select"
            class="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="7">7 天</option>
            <option value="30">30 天</option>
            <option value="0">长期有效</option>
          </select>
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
          {{ meta?.exists ? "重新生成（轮换）" : `生成「${expiryLabel}」链接` }}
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
          撤销分享
        </Button>
      </div>
    </div>
  </MotionDialog>
</template>
