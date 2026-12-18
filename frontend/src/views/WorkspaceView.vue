<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy, Plus, Users } from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { Badge, type BadgeVariants } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { toastSuccess } from "@/lib/toast";
import {
  acceptInvite,
  createInvite,
  createWorkspace,
  listWorkspaces,
} from "@/api/collaboration";
import type { Workspace, WorkspaceRole } from "@/api/types";
import { deriveSlugOrFallback } from "@/utils/workspace-slug";
import { formatDateTime } from "@/utils/task-status";

/**
 * 团队工作区（Phase 2）：我的团队列表 + 创建 + 用邀请码加入。
 *
 * ## 席位是计费单位
 *
 * `seat_used / seat_limit` 必须显式展示 —— 机构版按席位收费，用户要能自己
 * 看到「还能拉几个人」。这也是产品差异点（竞品常把席位藏在后台）。
 *
 * ## 为什么邀请码显示后要能复制
 *
 * SMTP 未配齐，邀请靠复制粘贴传递。码**只在生成时返回一次**（后端不提供
 * 列表接口），所以生成后必须立刻给复制按钮，否则用户关掉弹层就丢了。
 *
 * ⚠️ 测试契约：`workspaces-empty` / `workspaces-error` / `workspace-row-<id>` /
 * `workspace-create-form` / `workspace-invite-input` / `workspace-invite-submit` /
 * `workspace-new-invite`。
 */
const workspaces = ref<Workspace[]>([]);
const loading = ref(false);
const loaded = ref(false);
const error = ref<string | null>(null);
const success = ref<string | null>(null);

const showCreate = ref(false);
const newName = ref("");
const newSlug = ref("");
const newSeatLimit = ref(5);
const creating = ref(false);

const inviteCode = ref("");
const joining = ref(false);

/**
 * 用户是否手动编辑过 slug。
 *
 * **为什么需要这个标记**：自动派生挂在 name 的 `@blur` 上，而自动化工具
 * （Playwright `fill()`）会「先填 name → 焦点转移触发 blur → 再填 slug」，
 * 此时派生逻辑会与输入竞争，实测把 slug 拼成
 * `e2e-1792583811206-mobile-chromee2e-team-...`。
 *
 * 真实用户也会遇到类似情况（填了名字又回头改 slug，再改名字时 slug 被覆盖）。
 * 用「用户动过就不再自动改」这个规则，行为可预测。
 */
const slugTouched = ref(false);

/** 刚生成的邀请码（只显示一次）。 */
const generatedInvite = ref<{
  workspaceId: string;
  workspaceName: string;
  code: string;
  role: string;
  expiresAt: string | null;
} | null>(null);
const copied = ref(false);
const inviteRoleMap = ref<Record<string, "member" | "viewer">>({});

function inviteRoleFor(workspaceId: string): "member" | "viewer" {
  return inviteRoleMap.value[workspaceId] ?? "member";
}

function setInviteRole(workspaceId: string, role: string) {
  inviteRoleMap.value = {
    ...inviteRoleMap.value,
    [workspaceId]: role === "viewer" ? "viewer" : "member",
  };
}

const { t } = useI18n();

function roleLabel(role: WorkspaceRole): string {
  return t(`settings.workspaces.roles.${role}`);
}

const workspaceInviteRoleOptions = computed<SelectOption[]>(() => [
  { value: "member", label: t("settings.workspaces.roles.member") },
  { value: "viewer", label: t("settings.workspaces.roles.viewerMentor") },
]);

const ROLE_TONE: Record<WorkspaceRole, NonNullable<BadgeVariants["variant"]>> = {
  owner: "default",
  admin: "secondary",
  member: "muted",
  viewer: "outline",
};

const isEmpty = computed(() => workspaces.value.length === 0);
const showSkeleton = useDelayedLoading(() => loading.value && isEmpty.value);

onMounted(() => {
  void refresh();
});

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    workspaces.value = await listWorkspaces();
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.errors.loadFailed");
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

/**
 * 从名字派生 slug。
 *
 * ## 为什么用 `watch` 而不是 `@input`
 *
 * 原先挂在 `@input="syncSlug"` 上，`syncSlug` 读 `newName` 这个 ref ——
 * 而浏览器的执行顺序是**模板 `@input` 监听器先于 `v-model` 的写入**
 * （模板事件在 `mountElement` 阶段注册，`vModelText` 指令的监听在 `created`
 * 钩子里更晚）。所以读到的永远是**上一个字符**：
 *
 * - `fill()`（整段值 + 单次 input）→ 读到空串 → slug 为空 → 创建报
 *   「请填写团队名与标识」（实测截图确认）；
 * - 逐字输入 → slug 永远少最后一个字符（实测断言 `'ab' !== 'abc'`）。
 *
 * 既有测试用「setValue 后再 trigger('input') 一次」掩盖了它。
 *
 * `watch` 在 ref 更新**之后**执行，与事件顺序解耦，且对粘贴 / 自动填充 /
 * 程序化赋值都成立。
 *
 * ## 规则：用户手动改过 slug 就不再自动覆盖
 *
 * 保留原设计（用户回头改名字不该冲掉自己起的标识）。
 */
watch(newName, (value) => {
  if (slugTouched.value) {
    return;
  }
  // 纯中文名推导为空 → 给兜底，保证「只填名字也能创建」
  newSlug.value = value.trim() ? deriveSlugOrFallback(value) : "";
});

/** 用户手动输入 slug → 标记为已编辑，后续不再自动派生。 */
function onSlugInput() {
  slugTouched.value = true;
}

async function submitCreate() {
  if (!newName.value.trim() || !newSlug.value.trim()) {
    error.value = t("settings.workspaces.errors.nameSlugRequired");
    return;
  }
  creating.value = true;
  error.value = null;
  try {
    const workspace = await createWorkspace({
      name: newName.value.trim(),
      slug: newSlug.value.trim(),
      seat_limit: newSeatLimit.value,
    });
    const msg = t("settings.workspaces.toast.created", { name: workspace.name });
    success.value = msg;
    toastSuccess(msg);
    showCreate.value = false;
    newName.value = "";
    newSlug.value = "";
    newSeatLimit.value = 5;
    slugTouched.value = false;
    await refresh();
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.errors.createFailed");
  } finally {
    creating.value = false;
  }
}

async function submitJoin() {
  const code = inviteCode.value.trim();
  if (!code) {
    error.value = t("settings.workspaces.errors.inviteCodeRequired");
    return;
  }
  joining.value = true;
  error.value = null;
  try {
    const workspace = await acceptInvite(code);
    const msg = t("settings.workspaces.toast.joined", { name: workspace.name });
    success.value = msg;
    toastSuccess(msg);
    inviteCode.value = "";
    await refresh();
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.errors.joinFailed");
  } finally {
    joining.value = false;
  }
}

async function generateInvite(workspaceId: string, role: "member" | "viewer" = "member") {
  error.value = null;
  copied.value = false;
  try {
    const invite = await createInvite(workspaceId, role);
    const matched = workspaces.value.find((item) => item.workspace_id === workspaceId);
    generatedInvite.value = {
      workspaceId,
      workspaceName: matched?.name ?? "",
      code: invite.code,
      role: invite.role,
      // 有效期必须带上：接口返回了但原页面没显示，用户会以为永久有效
      expiresAt: invite.expires_at ?? null,
    };
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.errors.generateInviteFailed");
  }
}

async function copyCode() {
  if (!generatedInvite.value) {
    return;
  }
  try {
    await navigator.clipboard.writeText(generatedInvite.value.code);
    copied.value = true;
    toastSuccess(t("settings.workspaces.toast.copiedInvite"));
  } catch {
    // 剪贴板被拒（非 HTTPS / 无权限）：码已经显示在页面上，用户可以手动选中复制
    error.value = t("settings.workspaces.errors.copyFailed");
  }
}

/** 席位用量文案：满员要显式提示，否则用户不知道为什么加不进来。 */
function seatText(workspace: Workspace): string {
  const full = workspace.seat_used >= workspace.seat_limit;
  return full
    ? t("settings.workspaces.seatTextFull", { used: workspace.seat_used, limit: workspace.seat_limit })
    : t("settings.workspaces.seatTextNormal", { used: workspace.seat_used, limit: workspace.seat_limit });
}

/** 席位是否已满（已满时不能生成邀请码 —— 生成了也兑不了）。 */
function isSeatFull(workspace: Workspace): boolean {
  return workspace.seat_used >= workspace.seat_limit;
}

/** 席位占用百分比（夹在 0–100，避免上限为 0 时除零）。 */
function seatPercent(workspace: Workspace): number {
  if (!workspace.seat_limit) {
    return 0;
  }
  return Math.min(100, Math.round((workspace.seat_used / workspace.seat_limit) * 100));
}

/** 汇总：团队数 / 席位占用 / 已满团队数。 */
const summary = computed(() => {
  let seatsUsed = 0;
  let seatsLimit = 0;
  let fullTeams = 0;
  for (const item of workspaces.value) {
    seatsUsed += item.seat_used;
    seatsLimit += item.seat_limit;
    if (item.seat_used >= item.seat_limit) {
      fullTeams += 1;
    }
  }
  return { teams: workspaces.value.length, seatsUsed, seatsLimit, fullTeams };
});
</script>

<template>
  <section>
    <PageHeader
      :eyebrow="t('settings.workspaces.eyebrow')"
      :title="t('settings.workspaces.pageTitle')"
      :description="t('settings.workspaces.description')"
    >
      <Button variant="secondary" size="sm" @click="showCreate = !showCreate">
        <Plus />
        {{ t("settings.workspaces.createBtn") }}
      </Button>
    </PageHeader>

    <ErrorBanner
      :message="error"
      testid="workspaces-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="error = null"
      @retry="refresh()"
    />

    <!-- 汇总：机构版**按席位计费**，用户要能一眼看到自己一共占了多少席位。 -->
    <div
      v-if="!isEmpty"
      data-test="workspace-summary"
      class="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3"
    >
      <div class="rounded-lg border border-border bg-card p-3">
        <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{{ t("settings.workspaces.summary.teams") }}</p>
        <p class="mt-1 text-2xl font-semibold text-foreground tabular-nums">{{ summary.teams }}</p>
      </div>
      <div class="rounded-lg border border-border bg-card p-3">
        <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          {{ t("settings.workspaces.summary.seatsUsed") }}
        </p>
        <p class="mt-1 text-2xl font-semibold text-foreground tabular-nums">
          {{ summary.seatsUsed }}
          <span class="text-sm font-normal text-muted-foreground">/ {{ summary.seatsLimit }}</span>
        </p>
      </div>
      <div
        :class="[
          'rounded-lg border p-3',
          summary.fullTeams > 0 ? 'border-warning/30 bg-warning/8' : 'border-border bg-card',
        ]"
      >
        <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          {{ t("settings.workspaces.summary.seatsFull") }}
        </p>
        <p
          :class="[
            'mt-1 text-2xl font-semibold tabular-nums',
            summary.fullTeams > 0 ? 'text-warning' : 'text-muted-foreground',
          ]"
        >
          {{ summary.fullTeams }}
          <span class="text-sm font-normal text-muted-foreground">{{ t("settings.workspaces.summary.teamsUnit") }}</span>
        </p>
      </div>
    </div>

    <p
      v-if="success"
      class="mb-3 flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-sm"
      data-test="workspaces-success"
    >
      <Check class="size-4 text-primary" />
      {{ success }}
    </p>

    <!-- 创建表单 -->
    <AnimatedCollapse :open="showCreate">
      <form
        class="mb-4 rounded-lg border border-border bg-card p-3"
        data-test="workspace-create-form"
        @submit.prevent="submitCreate"
      >
        <div class="grid gap-2 sm:grid-cols-3">
          <div>
            <Label for="ws-name">{{ t("settings.workspaces.createForm.nameLabel") }}</Label>
            <Input
              id="ws-name"
              v-model="newName"
              :placeholder="t('settings.workspaces.createForm.namePlaceholder')"
            />
          </div>
          <div>
            <Label for="ws-slug">{{ t("settings.workspaces.createForm.slugLabel") }}</Label>
            <Input
              id="ws-slug"
              v-model="newSlug"
              :placeholder="t('settings.workspaces.createForm.slugPlaceholder')"
              @input="onSlugInput"
            />
          </div>
          <div>
            <Label for="ws-seat">{{ t("settings.workspaces.createForm.seatLimitLabel") }}</Label>
            <Input id="ws-seat" v-model.number="newSeatLimit" type="number" min="1" max="500" />
          </div>
        </div>
        <div class="mt-2 flex gap-1.5">
          <Button type="submit" size="sm" :disabled="creating">
            {{ creating ? t("settings.workspaces.createForm.submitting") : t("settings.workspaces.createForm.submit") }}
          </Button>
          <Button type="button" variant="ghost" size="sm" @click="showCreate = false">
            {{ t("settings.workspaces.createForm.cancel") }}
          </Button>
        </div>
      </form>
    </AnimatedCollapse>

    <!-- 用邀请码加入 -->
    <form
      class="mb-4 flex flex-wrap items-end gap-1.5 rounded-lg border border-border bg-card p-3"
      @submit.prevent="submitJoin"
    >
      <div class="min-w-56 flex-1">
        <Label for="ws-invite">{{ t("settings.workspaces.joinForm.label") }}</Label>
        <Input
          id="ws-invite"
          v-model="inviteCode"
          :placeholder="t('settings.workspaces.joinForm.placeholder')"
          data-test="workspace-invite-input"
        />
      </div>
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        :disabled="joining"
        data-test="workspace-invite-submit"
      >
        {{ joining ? t("settings.workspaces.joinForm.submitting") : t("settings.workspaces.joinForm.submit") }}
      </Button>
    </form>

    <div v-if="showSkeleton" class="grid gap-2 sm:grid-cols-2" data-test="workspaces-skeleton">
      <div
        v-for="i in 2"
        :key="i"
        class="h-32 rounded-lg border border-border bg-card p-3"
      >
        <div class="h-4 w-1/2 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div class="mt-2 h-3 w-1/3 animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
        <div class="mt-4 h-2 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>
    </div>

    <EmptyState
      v-else-if="loaded && !loading && isEmpty && !error"
      data-test="workspaces-empty"
      :title="t('settings.workspaces.emptyTitle')"
      :description="t('settings.workspaces.emptyDesc')"
    />

    <ul v-else-if="!isEmpty" class="grid gap-2 sm:grid-cols-2">
      <li
        v-for="workspace in workspaces"
        :key="workspace.workspace_id"
        class="rounded-lg border border-border bg-card p-3"
        :data-test="`workspace-row-${workspace.workspace_id}`"
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 flex-1">
            <RouterLink
              :to="{ name: 'workspace-detail', params: { id: workspace.workspace_id } }"
              class="block break-words text-sm font-medium hover:underline"
            >
              {{ workspace.name }}
            </RouterLink>
            <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ workspace.slug }}</p>
          </div>
          <Badge
            v-if="workspace.my_role"
            :variant="ROLE_TONE[workspace.my_role]"
            class="shrink-0 whitespace-nowrap"
          >
            {{ roleLabel(workspace.my_role) }}
          </Badge>
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span class="inline-flex items-center gap-1 tabular-nums">
            <Users class="size-3.5" />
            {{ seatText(workspace) }}
          </span>
          <Badge v-if="workspace.seat_used >= workspace.seat_limit" variant="warning">
            {{ t("settings.workspaces.needExpandBadge") }}
          </Badge>
        </div>
        <!-- 席位进度条：席位是计费单位，「还剩几个」比纯数字更快看出来 -->
        <div
          class="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          :aria-valuenow="workspace.seat_used"
          aria-valuemin="0"
          :aria-valuemax="workspace.seat_limit"
          :aria-label="t('settings.workspaces.seatBarAria', { name: workspace.name })"
        >
          <div
            :data-test="`workspace-seat-bar-${workspace.workspace_id}`"
            :class="[
              'h-full w-full origin-left rounded-full transition-transform duration-200 ease-out motion-reduce:transition-none',
              isSeatFull(workspace) ? 'bg-warning' : 'bg-primary/60',
            ]"
            :style="{ transform: `scaleX(${seatPercent(workspace) / 100})` }"
          />
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-1.5">
          <!-- 席位已满时禁用：生成的码对方也兑不了（accept 会因超席位被拒），
               详情页早已如此处理，列表页原来漏了。 -->
          <template v-if="workspace.my_role === 'owner' || workspace.my_role === 'admin'">
            <Select
              :model-value="inviteRoleFor(workspace.workspace_id)"
              :options="workspaceInviteRoleOptions"
              :test-id="`workspace-invite-role-${workspace.workspace_id}`"
              :aria-label="t('settings.workspaces.inviteRoleAria')"
              :disabled="isSeatFull(workspace)"
              size="sm"
              class="min-w-[110px]"
              @change="setInviteRole(workspace.workspace_id, $event)"
            />
            <Button
              variant="secondary"
              size="sm"
              :disabled="isSeatFull(workspace)"
              :title="isSeatFull(workspace) ? t('settings.workspaces.inviteFullTitle') : t('settings.workspaces.inviteAvailableTitle')"
              @click="generateInvite(workspace.workspace_id, inviteRoleFor(workspace.workspace_id))"
            >
              {{ t("settings.workspaces.generateInviteBtn") }}
            </Button>
          </template>
          <RouterLink
            :to="{ name: 'workspace-detail', params: { id: workspace.workspace_id } }"
            :class="buttonVariants({ variant: 'ghost', size: 'sm' })"
          >
            {{ t("settings.workspaces.manageMembersBtn") }}
          </RouterLink>
        </div>

        <!-- 刚生成的邀请码：直接锚定在对应团队卡片内并标明团队名，避免回滚页顶失去空间上下文 -->
        <div
          v-if="generatedInvite && generatedInvite.workspaceId === workspace.workspace_id"
          class="mt-2.5 rounded-md border border-primary/40 bg-primary/8 px-2.5 py-2"
          data-test="workspace-new-invite"
        >
          <p class="text-xs text-primary">
            {{ t("settings.workspaces.inviteCardTitle", { name: generatedInvite.workspaceName || workspace.name }) }}
          </p>
          <div class="mt-1 flex flex-wrap items-center gap-2">
            <code class="rounded bg-card px-2 py-1 text-sm">{{ generatedInvite.code }}</code>
            <Badge variant="outline">{{ roleLabel(generatedInvite.role as WorkspaceRole) }}</Badge>
            <span v-if="generatedInvite.expiresAt" class="text-xs text-muted-foreground tabular-nums">
              {{ t("settings.workspaces.expiresAt", { time: formatDateTime(generatedInvite.expiresAt) }) }}
            </span>
            <Button variant="ghost" size="sm" @click="copyCode">
              <Copy />
              {{ copied ? t("settings.workspaces.copied") : t("settings.workspaces.copy") }}
            </Button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
