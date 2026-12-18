<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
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

/** scope 的中文说明（用户不该去读文档才知道每个 scope 干什么）。 */
const SCOPE_INFO: { value: ApiKeyScope; label: string; hint: string }[] = [
  { value: "tasks:read", label: "读取任务", hint: "列出任务、查看状态与事件" },
  { value: "tasks:write", label: "创建与控制任务", hint: "建任务、确认规划、取消/重试" },
  { value: "artifacts:read", label: "下载产出", hint: "Markdown / DOCX / .bib / .ris" },
  { value: "annotations:write", label: "写批注", hint: "给任务加导师批注" },
  {
    value: "knowledge:write",
    label: "上传文档（剪藏全文）",
    hint: "剪藏扩展附带 PDF 上传知识库",
  },
];

const SCOPE_LABEL_MAP = new Map<ApiKeyScope, string>(
  SCOPE_INFO.map((item) => [item.value, item.label]),
);

function formatScopes(scopes: ApiKeyScope[]): string {
  return scopes
    .map((scope) => `${SCOPE_LABEL_MAP.get(scope) ?? scope} (${scope})`)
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
    error.value = (err as Error).message || "Key 列表加载失败";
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
    error.value = "当前套餐不含开放 API，请先升级套餐";
    return;
  }
  if (!newName.value.trim()) {
    error.value = "请填写 Key 名称";
    return;
  }
  if (selectedScopes.value.length === 0) {
    error.value = "至少选择一个权限范围";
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
    error.value = (err as Error).message || "生成失败";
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
    toastSuccess("已复制密钥");
    if (copyResetTimer !== null) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copied.value = false;
      copyResetTimer = null;
    }, 1800);
  } catch {
    error.value = "复制失败，请手动选中 Key 复制";
  }
}

async function copySnippet(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    hasCopiedCreatedKey.value = true;
    confirmDismissWithoutCopy.value = false;
    toastSuccess(message);
  } catch {
    error.value = "复制失败，请手动选中代码复制";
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
  toastSuccess("Key 已生成，请确认已妥善保存");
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
    toastSuccess(`已吊销「${key.name}」`);
    await refresh();
  } catch (err) {
    error.value = (err as Error).message || "吊销失败";
  } finally {
    busyId.value = null;
  }
}

/** Key 状态：吊销 > 过期 > 正常。 */
function statusOf(key: ApiKeyInfo): { label: string; variant: "success" | "warning" | "muted" } {
  if (key.revoked_at) {
    return { label: "已吊销", variant: "muted" };
  }
  if (key.expires_at) {
    const expires = new Date(key.expires_at);
    if (!Number.isNaN(expires.getTime()) && expires.getTime() <= Date.now()) {
      return { label: "已过期", variant: "warning" };
    }
  }
  return { label: "可用", variant: "success" };
}

function formatTime(value: string | null): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}
</script>

<template>
  <section>
    <PageHeader
      eyebrow="开发者配置"
      title="API Key"
      description="用 Key 从脚本、MCP 客户端或其他系统调用本服务。Key 只显示一次，请妥善保存。"
    >
      <Button
        v-if="!apiBlocked"
        variant="secondary"
        size="sm"
        data-test="apikeys-create-toggle"
        @click="showCreate = !showCreate"
      >
        <Plus />
        生成 Key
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
        <p class="text-sm font-medium text-warning">当前套餐不含开放 API</p>
        <p class="mt-0.5 text-xs text-muted-foreground">
          免费版与学生版无法创建 API Key；升级到专业版或机构版后即可从脚本 / MCP 客户端调用。
        </p>
      </div>
      <Button size="sm" data-test="apikeys-upgrade" @click="router.push({ name: 'plan' })">
        查看套餐并升级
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
        Key 已生成 —— <span class="font-semibold">只显示这一次</span>，关闭后无法再次查看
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
          <span>{{ copied ? "已复制" : "复制" }}</span>
        </Button>
        <Button variant="secondary" size="sm" data-test="apikey-dismiss" @click="dismissCreated">
          我已保存
        </Button>
      </div>

      <!-- 防误关轻确认条：尚未点击复制就点「我已保存」时拦截确认 -->
      <div
        v-if="confirmDismissWithoutCopy"
        data-test="apikey-dismiss-confirm-bar"
        role="alert"
        class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs"
      >
        <span class="font-medium text-warning">尚未复制此密钥，关闭后无法再次查看或找回，确认已手动记录？</span>
        <div class="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-test="apikey-dismiss-copy-now"
            @click="copyKey"
          >
            立即复制
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            data-test="apikey-dismiss-force"
            @click="finalizeDismissCreated"
          >
            仍要关闭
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
          {{ quickstartOpen ? "收起接入示例" : "展开 curl / MCP 接入示例" }}
        </button>
        <div v-if="quickstartOpen" class="mt-2 grid gap-2 md:grid-cols-2">
          <div class="rounded-md border border-border bg-card p-2">
            <div class="mb-1 flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium text-muted-foreground">curl 调用示例</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-6 px-2 text-[11px]"
                data-test="apikey-copy-curl"
                @click="copySnippet(curlExample, '已复制 curl 示例')"
              >
                <Copy class="size-3" aria-hidden="true" />
                <span>复制</span>
              </Button>
            </div>
            <pre class="overflow-x-auto font-mono text-[11px] leading-4 text-foreground">{{ curlExample }}</pre>
          </div>
          <div class="rounded-md border border-border bg-card p-2">
            <div class="mb-1 flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium text-muted-foreground">MCP 客户端配置（JSON）</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-6 px-2 text-[11px]"
                data-test="apikey-copy-mcp"
                @click="copySnippet(mcpExample, '已复制 MCP 配置 JSON')"
              >
                <Copy class="size-3" aria-hidden="true" />
                <span>复制</span>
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
            <Label for="apikey-name">名称（用于辨认）</Label>
            <Input
              id="apikey-name"
              v-model="newName"
              placeholder="例如：我的同步脚本"
              data-test="apikey-name"
            />
          </div>
          <div>
            <Label for="apikey-expires">有效期（天，留空=永久）</Label>
            <Input
              id="apikey-expires"
              v-model.number="expiresInDays"
              type="number"
              min="1"
              max="3650"
              placeholder="留空为永久"
            />
          </div>
        </div>

        <fieldset class="mt-2">
          <legend class="text-xs text-muted-foreground">权限范围（最小权限原则）</legend>
          <div class="mt-1 grid gap-1 sm:grid-cols-2">
            <label
              v-for="scope in SCOPE_INFO"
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
            {{ creating ? "生成中…" : "生成" }}
          </Button>
          <Button type="button" variant="ghost" size="sm" @click="showCreate = false">
            取消
          </Button>
        </div>
      </form>
    </AnimatedCollapse>

    <div v-if="showSkeleton" class="space-y-2" aria-busy="true" aria-label="加载中">
      <div
        v-for="idx in 3"
        :key="`apikey-skel-${idx}`"
        class="h-14 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
      />
    </div>

    <EmptyState
      v-else-if="loaded && !loading && !showSkeleton && isEmpty && !error && !apiBlocked"
      data-test="apikeys-empty"
      title="还没有 API Key"
      description="生成一个 Key 后，就可以从脚本或 MCP 客户端调用本服务了。"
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
              <span>最后使用：{{ formatTime(key.last_used_at) }}</span>
              <span v-if="key.expires_at">过期：{{ formatTime(key.expires_at) }}</span>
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
            吊销
          </Button>
        </div>

        <ConfirmBar
          v-if="confirmRevokeId === key.key_id"
          title="确认吊销该 API Key？"
          consequence="吊销后立即永久失效，所有使用该密钥的调用脚本与 MCP 客户端将立即收到 401 错误。"
          confirm-label="确认吊销"
          cancel-label="取消"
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
