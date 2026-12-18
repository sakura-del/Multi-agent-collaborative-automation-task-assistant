<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import { Check, Copy, KeyRound, Plus, Trash2 } from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ConfirmBar from "@/components/common/ConfirmBar.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { getCurrentLocale } from "@/i18n";
import { DURATION, EASE_OUT } from "@/lib/ease";
import { toastSuccess } from "@/lib/toast";
import { createApiKey, listApiKeys, revokeApiKey } from "@/api/api-keys";
import { getBillingUsage } from "@/api/billing";
import type { ApiError } from "@/api/client";
import type { ApiKeyInfo, ApiKeyScope } from "@/api/types";

/**
 * API Key 管理（Phase 2 · 开放 API）。
 *
 * ## 两个必须让用户理解的点
 *
 * 1. **明文只显示一次**：生成后弹窗里给出完整 Key + 复制按钮，并明确写
 *    「关掉后无法再次查看」。用户不理解这点就会关掉弹窗再来找，然后发现拿不到。
 * 2. **scope 决定 Key 能做什么**：只读 Key 只能查任务，不能建任务。
 *    最小权限能显著降低泄漏损失。
 *
 * ⚠️ 测试契约：`apikeys-empty` / `apikeys-error` / `apikeys-list` /
 * `apikey-row-<id>` / `apikey-create-form` / `apikey-name` / `apikey-scope-<scope>` /
 * `apikey-create-submit` / `apikey-created` / `apikey-copy` / `apikey-revoke-<id>` /
 * `apikeys-plan-gate` / `apikeys-upgrade` / `apikeys-create-toggle`。
 *
 * ## 套餐门禁（issue #76）
 *
 * 免费/学生档 `allow_api_access=false`：原先只在「用 Key 调业务接口」时 403，
 * 用户照样能生成一把永远不可用的 Key。现在创建前就展示升级引导并收起入口；
 * 后端 `POST /api-keys` 也加了同一道门禁兜底。
 */
const router = useRouter();
const { t } = useI18n();
const keys = ref<ApiKeyInfo[]>([]);
const loading = ref(false);
const loaded = ref(false);
const showSkeleton = useDelayedLoading(loading);
const error = ref<string | null>(null);
const reduced = useReducedMotion();

const showCreate = ref(false);
const newName = ref("");
const selectedScopes = ref<ApiKeyScope[]>(["tasks:read", "tasks:write"]);
const expiresInDays = ref<number | undefined>(undefined);
const creating = ref(false);

/** 刚生成的明文（只显示一次，关闭后清空）。 */
const createdKey = ref<string | null>(null);
const copied = ref(false);
const hasCopiedCreatedKey = ref(false);
const confirmDismissWithoutCopy = ref(false);
const quickstartOpen = ref(true);
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

const apiBaseUrl = computed(() => {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/api/v1`;
  }
  return "https://veripaper.me/api/v1";
});

const curlExample = computed(() => {
  const key = createdKey.value ?? "<YOUR_API_KEY>";
  return `curl -H "Authorization: Bearer ${key}" \\\n  ${apiBaseUrl.value}/tasks?limit=10`;
});

const mcpExample = computed(() => {
  const key = createdKey.value ?? "<YOUR_API_KEY>";
  return JSON.stringify(
    {
      mcpServers: {
        veripaper: {
          command: "npx",
          args: ["-y", "@veripaper/mcp-server"],
          env: {
            VERIPAPER_API_KEY: key,
            VERIPAPER_BASE_URL: apiBaseUrl.value,
          },
        },
      },
    },
    null,
    2,
  );
});

const busyId = ref<string | null>(null);
const confirmRevokeId = ref<string | null>(null);

/** 当前套餐是否含开放 API（null = 权益尚未加载完）。旧后端不返回该字段 → 视为可用。 */
const allowApiAccess = ref<boolean | null>(null);
const apiBlocked = computed(() => allowApiAccess.value === false);

const SCOPE_KEYS: readonly ApiKeyScope[] = [
  "tasks:read",
  "tasks:write",
  "artifacts:read",
  "annotations:write",
  "knowledge:write",
];

/** scope 的双语说明（随语言热切换实时更新）。 */
const scopeInfo = computed(() =>
  SCOPE_KEYS.map((value) => ({
    value,
    label: t(`settings.apiKeys.scopes.${value}.label`),
    hint: t(`settings.apiKeys.scopes.${value}.hint`),
  })),
);

const scopeLabelMap = computed(
  () => new Map<ApiKeyScope, string>(scopeInfo.value.map((item) => [item.value, item.label])),
);

function formatScopes(scopes: ApiKeyScope[]): string {
  return scopes
    .map((scope) => `${scopeLabelMap.value.get(scope) ?? scope} (${scope})`)
    .join(" · ");
}

const isEmpty = computed(() => keys.value.length === 0);

onMounted(() => {
  void refresh();
  void loadPlanEntitlements();
});

onBeforeUnmount(() => {
  if (copyResetTimer !== null) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
});

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    keys.value = await listApiKeys();
  } catch (err) {
    error.value = (err as Error).message || t("settings.apiKeys.errors.loadFailed");
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

/**
 * 拉取套餐权益，决定创建入口是否开放（issue #76）。
 *
 * - 只有后端**显式**返回 `allow_api_access=false` 才收起入口；
 *   旧后端/字段缺失一律按可用处理，避免误伤。
 * - 计费接口失败不阻塞 Key 管理：创建端点自身仍有 403 兜底。
 */
async function loadPlanEntitlements() {
  try {
    const usage = await getBillingUsage();
    allowApiAccess.value = usage.allow_api_access !== false;
  } catch {
    allowApiAccess.value = true;
  }
}

function toggleScope(scope: ApiKeyScope) {
  if (selectedScopes.value.includes(scope)) {
    selectedScopes.value = selectedScopes.value.filter((item) => item !== scope);
  } else {
    selectedScopes.value = [...selectedScopes.value, scope];
  }
}

async function submitCreate() {
  if (apiBlocked.value) {
    error.value = t("settings.apiKeys.errors.planBlocked");
    return;
  }
  if (!newName.value.trim()) {
    error.value = t("settings.apiKeys.errors.nameRequired");
    return;
  }
  if (selectedScopes.value.length === 0) {
    error.value = t("settings.apiKeys.errors.scopeRequired");
    return;
  }
  creating.value = true;
  error.value = null;
  copied.value = false;
  try {
    const created = await createApiKey({
      name: newName.value.trim(),
      scopes: selectedScopes.value,
      ...(expiresInDays.value ? { expires_in_days: Number(expiresInDays.value) } : {}),
    });
    createdKey.value = created.key;
    hasCopiedCreatedKey.value = false;
    confirmDismissWithoutCopy.value = false;
    quickstartOpen.value = true;
    showCreate.value = false;
    newName.value = "";
    selectedScopes.value = ["tasks:read", "tasks:write"];
    expiresInDays.value = undefined;
    await refresh();
  } catch (err) {
    if ((err as ApiError).code === "PLAN_FEATURE_UNAVAILABLE") {
      // 后端兜底门禁命中（例如刚被降级）：立即切换到权限说明态，别让用户反复重试
      allowApiAccess.value = false;
      showCreate.value = false;
    }
    error.value = (err as Error).message || t("settings.apiKeys.errors.createFailed");
  } finally {
    creating.value = false;
  }
}

async function copyKey() {
  if (!createdKey.value) {
    return;
  }
  try {
    await navigator.clipboard.writeText(createdKey.value);
    copied.value = true;
    hasCopiedCreatedKey.value = true;
    confirmDismissWithoutCopy.value = false;
    toastSuccess(t("settings.apiKeys.toast.copiedKey"));
    if (copyResetTimer !== null) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copied.value = false;
      copyResetTimer = null;
    }, 1800);
  } catch {
    error.value = t("settings.apiKeys.errors.copyKeyFailed");
  }
}

async function copySnippet(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    hasCopiedCreatedKey.value = true;
    confirmDismissWithoutCopy.value = false;
    toastSuccess(message);
  } catch {
    error.value = t("settings.apiKeys.errors.copyCodeFailed");
  }
}

function finalizeDismissCreated() {
  createdKey.value = null;
  copied.value = false;
  hasCopiedCreatedKey.value = false;
  confirmDismissWithoutCopy.value = false;
  if (copyResetTimer !== null) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
  toastSuccess(t("settings.apiKeys.toast.dismissed"));
}

/** 用户点「我已保存」时：若尚未点击复制，先弹出轻确认防误销毁唯一明文。 */
function dismissCreated() {
  if (!hasCopiedCreatedKey.value) {
    confirmDismissWithoutCopy.value = true;
    return;
  }
  finalizeDismissCreated();
}

async function handleRevoke(key: ApiKeyInfo) {
  busyId.value = key.key_id;
  error.value = null;
  try {
    await revokeApiKey(key.key_id);
    confirmRevokeId.value = null;
    toastSuccess(t("settings.apiKeys.toast.revoked", { name: key.name }));
    await refresh();
  } catch (err) {
    error.value = (err as Error).message || t("settings.apiKeys.errors.revokeFailed");
  } finally {
    busyId.value = null;
  }
}

/** Key 状态：吊销 > 过期 > 正常。 */
function statusOf(key: ApiKeyInfo): { label: string; variant: "success" | "warning" | "muted" } {
  if (key.revoked_at) {
    return { label: t("settings.apiKeys.status.revoked"), variant: "muted" };
  }
  if (key.expires_at) {
    const expires = new Date(key.expires_at);
    if (!Number.isNaN(expires.getTime()) && expires.getTime() <= Date.now()) {
      return { label: t("settings.apiKeys.status.expired"), variant: "warning" };
    }
  }
  return { label: t("settings.apiKeys.status.active"), variant: "success" };
}

function formatTime(value: string | null): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(getCurrentLocale() === "en" ? "en-US" : "zh-CN");
}
</script>

<template>
  <section>
    <PageHeader
      :eyebrow="t('settings.apiKeys.eyebrow')"
      :title="t('settings.apiKeys.title')"
      :description="t('settings.apiKeys.description')"
    >
      <Button
        v-if="!apiBlocked"
        variant="secondary"
        size="sm"
        data-test="apikeys-create-toggle"
        @click="showCreate = !showCreate"
      >
        <Plus />
        {{ t("settings.apiKeys.createToggle") }}
      </Button>
    </PageHeader>

    <!-- 套餐门禁（issue #76）：当前档位不含开放 API 时收起创建入口并给升级引导。
         后端创建端点同样会 403 PLAN_FEATURE_UNAVAILABLE，前端这层让用户少走一步。 -->
    <div
      v-if="apiBlocked"
      class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5"
      data-test="apikeys-plan-gate"
    >
      <div class="min-w-0">
        <p class="text-sm font-medium text-warning">{{ t("settings.apiKeys.planGate.title") }}</p>
        <p class="mt-0.5 text-xs text-muted-foreground">
          {{ t("settings.apiKeys.planGate.desc") }}
        </p>
      </div>
      <Button size="sm" data-test="apikeys-upgrade" @click="router.push({ name: 'plan' })">
        {{ t("settings.apiKeys.planGate.upgradeBtn") }}
      </Button>
    </div>

    <ErrorBanner
      :message="error"
      testid="apikeys-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="error = null"
      @retry="refresh()"
    />

    <!-- 刚生成的明文：唯一一次展示 -->
    <div
      v-if="createdKey"
      class="mb-4 rounded-lg border border-primary/40 bg-primary/8 px-3 py-2.5"
      data-test="apikey-created"
    >
      <p class="text-xs font-medium text-primary">
        {{ t("settings.apiKeys.created.titlePrefix") }}<span class="font-semibold">{{ t("settings.apiKeys.created.titleEmphasis") }}</span>{{ t("settings.apiKeys.created.titleSuffix") }}
      </p>
      <div class="mt-1.5 flex flex-wrap items-center gap-2">
        <code class="break-all rounded bg-card px-2 py-1 text-xs">{{ createdKey }}</code>
        <Button variant="ghost" size="sm" data-test="apikey-copy" @click="copyKey">
          <AnimatePresence mode="wait" :initial="false">
            <Motion
              v-if="copied"
              key="check"
              as="span"
              class="inline-flex items-center"
              :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
              :animate="{ opacity: 1, scale: 1 }"
              :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
              :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
            >
              <Check class="size-3.5 text-success" aria-hidden="true" />
            </Motion>
            <Motion
              v-else
              key="copy"
              as="span"
              class="inline-flex items-center"
              :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
              :animate="{ opacity: 1, scale: 1 }"
              :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
              :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
            >
              <Copy class="size-3.5" aria-hidden="true" />
            </Motion>
          </AnimatePresence>
          <span>{{ copied ? t("settings.apiKeys.created.copied") : t("settings.apiKeys.created.copy") }}</span>
        </Button>
        <Button variant="secondary" size="sm" data-test="apikey-dismiss" @click="dismissCreated">
          {{ t("settings.apiKeys.created.savedBtn") }}
        </Button>
      </div>

      <!-- 防误关轻确认条：尚未点击复制就点「我已保存」时拦截确认 -->
      <div
        v-if="confirmDismissWithoutCopy"
        data-test="apikey-dismiss-confirm-bar"
        role="alert"
        class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs"
      >
        <span class="font-medium text-warning">{{ t("settings.apiKeys.created.confirmWithoutCopy") }}</span>
        <div class="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-test="apikey-dismiss-copy-now"
            @click="copyKey"
          >
            {{ t("settings.apiKeys.created.copyNow") }}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            data-test="apikey-dismiss-force"
            @click="finalizeDismissCreated"
          >
            {{ t("settings.apiKeys.created.forceDismiss") }}
          </Button>
        </div>
      </div>

      <!-- 一键复制 curl / MCP 客户端示例片段 -->
      <div data-test="apikey-quickstart" class="mt-2.5 border-t border-primary/20 pt-2">
        <button
          type="button"
          data-test="apikey-quickstart-toggle"
          class="text-[11px] font-medium text-primary underline underline-offset-2"
          @click="quickstartOpen = !quickstartOpen"
        >
          {{ quickstartOpen ? t("settings.apiKeys.created.toggleHide") : t("settings.apiKeys.created.toggleShow") }}
        </button>
        <div v-if="quickstartOpen" class="mt-2 grid gap-2 md:grid-cols-2">
          <div class="rounded-md border border-border bg-card p-2">
            <div class="mb-1 flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium text-muted-foreground">{{ t("settings.apiKeys.created.curlTitle") }}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-6 px-2 text-[11px]"
                data-test="apikey-copy-curl"
                @click="copySnippet(curlExample, t('settings.apiKeys.created.copiedCurlToast'))"
              >
                <Copy class="size-3" aria-hidden="true" />
                <span>{{ t("settings.apiKeys.created.copy") }}</span>
              </Button>
            </div>
            <pre class="overflow-x-auto font-mono text-[11px] leading-4 text-foreground">{{ curlExample }}</pre>
          </div>
          <div class="rounded-md border border-border bg-card p-2">
            <div class="mb-1 flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium text-muted-foreground">{{ t("settings.apiKeys.created.mcpTitle") }}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-6 px-2 text-[11px]"
                data-test="apikey-copy-mcp"
                @click="copySnippet(mcpExample, t('settings.apiKeys.created.copiedMcpToast'))"
              >
                <Copy class="size-3" aria-hidden="true" />
                <span>{{ t("settings.apiKeys.created.copy") }}</span>
              </Button>
            </div>
            <pre class="overflow-x-auto font-mono text-[11px] leading-4 text-foreground">{{ mcpExample }}</pre>
          </div>
        </div>
      </div>
    </div>

    <!-- 创建表单（平滑折叠展开） -->
    <AnimatedCollapse :open="showCreate && !apiBlocked">
      <form
        class="mb-4 rounded-lg border border-border bg-card p-3"
        data-test="apikey-create-form"
        @submit.prevent="submitCreate"
      >
        <div class="grid gap-2 sm:grid-cols-2">
          <div>
            <Label for="apikey-name">{{ t("settings.apiKeys.form.nameLabel") }}</Label>
            <Input
              id="apikey-name"
              v-model="newName"
              :placeholder="t('settings.apiKeys.form.namePlaceholder')"
              data-test="apikey-name"
            />
          </div>
          <div>
            <Label for="apikey-expires">{{ t("settings.apiKeys.form.expiresLabel") }}</Label>
            <Input
              id="apikey-expires"
              v-model.number="expiresInDays"
              type="number"
              min="1"
              max="3650"
              :placeholder="t('settings.apiKeys.form.expiresPlaceholder')"
            />
          </div>
        </div>

        <fieldset class="mt-2">
          <legend class="text-xs text-muted-foreground">{{ t("settings.apiKeys.form.scopesLegend") }}</legend>
          <div class="mt-1 grid gap-1 sm:grid-cols-2">
            <label
              v-for="scope in scopeInfo"
              :key="scope.value"
              class="flex cursor-pointer items-start gap-1.5 rounded-md border border-border px-2 py-1.5 text-sm"
            >
              <input
                type="checkbox"
                class="mt-0.5"
                :checked="selectedScopes.includes(scope.value)"
                :data-test="`apikey-scope-${scope.value}`"
                @change="toggleScope(scope.value)"
              />
              <span>
                <span class="font-medium">{{ scope.label }}</span>
                <span class="block text-xs text-muted-foreground">{{ scope.hint }}</span>
              </span>
            </label>
          </div>
        </fieldset>

        <div class="mt-2 flex gap-1.5">
          <Button
            type="submit"
            size="sm"
            :disabled="creating"
            data-test="apikey-create-submit"
          >
            {{ creating ? t("settings.apiKeys.form.submitting") : t("settings.apiKeys.form.submit") }}
          </Button>
          <Button type="button" variant="ghost" size="sm" @click="showCreate = false">
            {{ t("settings.apiKeys.form.cancel") }}
          </Button>
        </div>
      </form>
    </AnimatedCollapse>

    <div v-if="showSkeleton" class="space-y-2" aria-busy="true" :aria-label="t('settings.apiKeys.loadingAria')">
      <div
        v-for="idx in 3"
        :key="`apikey-skel-${idx}`"
        class="h-14 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
      />
    </div>

    <EmptyState
      v-else-if="loaded && !loading && !showSkeleton && isEmpty && !error && !apiBlocked"
      data-test="apikeys-empty"
      :title="t('settings.apiKeys.emptyTitle')"
      :description="t('settings.apiKeys.emptyDesc')"
    />

    <ul
      v-else-if="!loading && !showSkeleton"
      class="divide-y divide-border rounded-lg border border-border"
      data-test="apikeys-list"
    >
      <li
        v-for="key in keys"
        :key="key.key_id"
        class="flex flex-col gap-2 px-3 py-2 text-sm"
        :data-test="`apikey-row-${key.key_id}`"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <KeyRound class="size-3.5 text-muted-foreground" />
              <span class="font-medium">{{ key.name }}</span>
              <Badge :variant="statusOf(key).variant">{{ statusOf(key).label }}</Badge>
              <code class="rounded bg-muted px-1 py-0.5 text-xs">{{ key.prefix }}…</code>
            </div>
            <div class="mt-0.5 flex flex-wrap gap-2 text-xs text-muted-foreground tabular-nums">
              <span>{{ formatScopes(key.scopes) }}</span>
              <span>{{ t("settings.apiKeys.lastUsed", { time: formatTime(key.last_used_at) }) }}</span>
              <span v-if="key.expires_at">{{ t("settings.apiKeys.expiresAt", { time: formatTime(key.expires_at) }) }}</span>
            </div>
          </div>
          <Button
            v-if="!key.revoked_at && confirmRevokeId !== key.key_id"
            variant="ghost"
            size="sm"
            class="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            :disabled="busyId === key.key_id"
            :data-test="`apikey-revoke-${key.key_id}`"
            @click="confirmRevokeId = key.key_id"
          >
            <Trash2 :size="14" :stroke-width="1.5" />
            {{ t("settings.apiKeys.revokeBtn") }}
          </Button>
        </div>

        <ConfirmBar
          v-if="confirmRevokeId === key.key_id"
          :title="t('settings.apiKeys.confirmRevoke.title')"
          :consequence="t('settings.apiKeys.confirmRevoke.consequence')"
          :confirm-label="t('settings.apiKeys.confirmRevoke.confirm')"
          :cancel-label="t('settings.apiKeys.confirmRevoke.cancel')"
          :confirm-testid="`apikey-revoke-confirm-${key.key_id}`"
          :cancel-testid="`apikey-revoke-cancel-${key.key_id}`"
          :loading="busyId === key.key_id"
          @confirm="handleRevoke(key)"
          @cancel="confirmRevokeId = null"
        />
      </li>
    </ul>
  </section>
</template>
