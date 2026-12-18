<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { getActivePinia } from "pinia";
import { ArrowLeft, Copy, Pencil, Trash2, UserMinus } from "lucide-vue-next";
import { useRoute, useRouter } from "vue-router";

import ConfirmBar from "@/components/common/ConfirmBar.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Badge, type BadgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, type SelectOption } from "@/components/ui/select";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { getCurrentLocale } from "@/i18n";
import { toastError, toastSuccess } from "@/lib/toast";
import { useAuthStore } from "@/stores/auth";
import {
  changeMemberRole,
  createInvite,
  dissolveWorkspace,
  getWorkspace,
  leaveWorkspace,
  listMembers,
  removeMember,
  renameWorkspace,
} from "@/api/collaboration";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@/api/types";
import { formatDateTime } from "@/utils/task-status";

/**
 * 工作区详情：成员（席位）管理 + 邀请。
 *
 * ## 权限决定界面，不只是后端校验
 *
 * - `owner`：可改角色、可移除任意非 owner 成员；
 * - `admin`：可移除 member/viewer，**不能**改角色、不能动其他 admin；
 * - `member` / `viewer`：只能看列表 + 退出（viewer 还能批注，但那是任务页的事）。
 *
 * 按钮该隐藏就隐藏 —— 让用户点一下再吃 403 是最差的体验。
 * 但**后端仍然必须校验**（前端隐藏只是体验，不是安全边界）。
 *
 * ⚠️ 测试契约：`workspace-detail-error` / `workspace-detail-name` /
 * `workspace-seat-usage` / `member-row-<user_id>` / `member-role-<user_id>` /
 * `member-remove-<user_id>` / `workspace-leave` / `workspace-dissolve`。
 */
const route = useRoute();
const router = useRouter();
const { locale, t } = useI18n();
const workspaceId = computed(() => String(route.params.id ?? ""));

const workspace = ref<Workspace | null>(null);
const members = ref<WorkspaceMember[]>([]);
const loading = ref(false);
const loaded = ref(false);
const showSkeleton = useDelayedLoading(() => loading.value && !workspace.value);
const error = ref<string | null>(null);
const success = ref<string | null>(null);
const busyUserIds = ref<Set<string>>(new Set());
const confirmRemoveUserId = ref<string | null>(null);

function isUserBusy(userId: string): boolean {
  return busyUserIds.value.has(userId);
}

function setUserBusy(userId: string, busy: boolean) {
  const next = new Set(busyUserIds.value);
  if (busy) {
    next.add(userId);
  } else {
    next.delete(userId);
  }
  busyUserIds.value = next;
}
const confirmLeave = ref(false);
const leaving = ref(false);
const confirmDissolve = ref(false);
const dissolving = ref(false);
const rollbackUserId = ref<string | null>(null);
let rollbackTimer: ReturnType<typeof setTimeout> | null = null;

function triggerRollbackFlash(userId: string) {
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
  rollbackUserId.value = userId;
  rollbackTimer = setTimeout(() => {
    rollbackTimer = null;
    rollbackUserId.value = null;
  }, 800);
}

const generatedInvite = ref<{ code: string; role: string; expiresAt: string | null } | null>(null);
const copied = ref(false);
const inviteRole = ref<Exclude<WorkspaceRole, "owner">>("member");
const renaming = ref(false);
const renameDraft = ref("");
const savingRename = ref(false);

const currentUserId = computed(() => {
  const pinia = getActivePinia();
  return pinia ? (useAuthStore(pinia).user?.id ?? null) : null;
});

function roleLabel(role: WorkspaceRole): string {
  return t(`settings.workspaces.roles.${role}`);
}

const inviteRoleOptions = computed<SelectOption[]>(() => [
  { value: "member", label: t("settings.workspaces.roles.memberCanCreate") },
  { value: "viewer", label: t("settings.workspaces.roles.viewerCanAnnotate") },
]);

const memberRoleOptions = computed<SelectOption[]>(() => [
  { value: "admin", label: t("settings.workspaces.roles.admin") },
  { value: "member", label: t("settings.workspaces.roles.member") },
  { value: "viewer", label: t("settings.workspaces.roles.viewer") },
]);

const ROLE_TONE: Record<WorkspaceRole, NonNullable<BadgeVariants["variant"]>> = {
  owner: "default",
  admin: "secondary",
  member: "muted",
  viewer: "outline",
};

const myRole = computed<WorkspaceRole | null>(() => workspace.value?.my_role ?? null);
const canInvite = computed(() => myRole.value === "owner" || myRole.value === "admin");
const canChangeRole = computed(() => myRole.value === "owner");

/**
 * 当前角色**实际能做什么**，一句话说清。
 *
 * ## 为什么必须显式展示
 *
 * 权限矩阵原先只写在代码注释里（owner 可改角色 / admin 只能移除 member 与 viewer /
 * member 只能建任务 / viewer 只能批注）。用户看不到这份说明，只能靠「点一下
 * 看有没有 403」来试 —— 这是最差的权限提示方式。
 */
const myCapability = computed(() =>
  myRole.value ? t(`settings.workspaces.roleCapabilities.${myRole.value}`) : "",
);
const seatFull = computed(() => {
  const current = workspace.value;
  return current ? current.seat_used >= current.seat_limit : false;
});

onMounted(() => {
  void refresh();
});

function startRename() {
  if (!workspace.value || myRole.value !== "owner") return;
  renameDraft.value = workspace.value.name;
  renaming.value = true;
  error.value = null;
  void nextTick(() => {
    if (typeof document !== "undefined") {
      document.querySelector<HTMLInputElement>('[data-test="workspace-rename-input"]')?.focus?.();
    }
  });
}

function cancelRename() {
  renaming.value = false;
  renameDraft.value = "";
}

async function saveRename() {
  if (!workspace.value || savingRename.value) return;
  const trimmed = renameDraft.value.trim();
  if (!trimmed) {
    error.value = t("settings.workspaces.detail.errors.nameRequired");
    return;
  }
  if (trimmed === workspace.value.name) {
    cancelRename();
    return;
  }
  savingRename.value = true;
  error.value = null;
  try {
    const updated = await renameWorkspace(workspaceId.value, trimmed);
    workspace.value = updated && typeof updated === "object" && "name" in updated
      ? updated
      : { ...workspace.value, name: trimmed };
    cancelRename();
    toastSuccess(t("settings.workspaces.detail.toast.renamed"));
  } catch (err) {
    const msg = (err as Error).message || t("settings.workspaces.detail.errors.renameFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    savingRename.value = false;
  }
}

watch(workspaceId, (next, prev) => {
  if (!next || next === prev) return;
  workspace.value = null;
  members.value = [];
  generatedInvite.value = null;
  confirmRemoveUserId.value = null;
  confirmLeave.value = false;
  confirmDissolve.value = false;
  renaming.value = false;
  loaded.value = false;
  void refresh();
});

onBeforeUnmount(() => {
  if (rollbackTimer !== null) {
    clearTimeout(rollbackTimer);
    rollbackTimer = null;
  }
});

async function refresh() {
  loading.value = true;
  error.value = null;
  try {
    workspace.value = await getWorkspace(workspaceId.value);
    members.value = await listMembers(workspaceId.value);
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.detail.errors.loadFailed");
  } finally {
    loading.value = false;
    loaded.value = true;
  }
}

/** 能否移除这个成员：owner 不可移除；admin 只能移除 member/viewer。 */
function canRemove(member: WorkspaceMember): boolean {
  if (member.role === "owner") {
    return false;
  }
  if (myRole.value === "owner") {
    return true;
  }
  if (myRole.value === "admin") {
    return member.role === "member" || member.role === "viewer";
  }
  return false;
}

/** 能否改这个成员的角色：仅 owner，且目标不是 owner 自己。 */
function canEditRole(member: WorkspaceMember): boolean {
  return canChangeRole.value && member.role !== "owner";
}

async function handleRemove(member: WorkspaceMember) {
  if (isUserBusy(member.user_id)) return;
  setUserBusy(member.user_id, true);
  error.value = null;
  try {
    await removeMember(workspaceId.value, member.user_id);
    confirmRemoveUserId.value = null;
    const msg = t("settings.workspaces.detail.toast.removed", { username: member.username });
    success.value = msg;
    toastSuccess(msg);
    await refresh();
  } catch (err) {
    const msg = (err as Error).message || t("settings.workspaces.detail.errors.removeFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    setUserBusy(member.user_id, false);
  }
}

async function handleRoleChange(member: WorkspaceMember, role: string) {
  if (isUserBusy(member.user_id)) return;
  const prevRole = member.role;
  const nextRole = role as Exclude<WorkspaceRole, "owner">;
  setUserBusy(member.user_id, true);
  error.value = null;
  // 乐观更新当前角色，失败则即时还原并温和回弹提示
  member.role = nextRole;
  try {
    await changeMemberRole(workspaceId.value, member.user_id, nextRole);
    const msg = t("settings.workspaces.detail.toast.roleChanged", {
      username: member.username,
      role: roleLabel(nextRole),
    });
    success.value = msg;
    toastSuccess(msg);
    await refresh();
  } catch (err) {
    member.role = prevRole;
    triggerRollbackFlash(member.user_id);
    const msg = (err as Error).message || t("settings.workspaces.detail.errors.roleFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    setUserBusy(member.user_id, false);
  }
}

/**
 * 退出团队。
 *
 * ## 为什么成功后直接回列表，而不是 `refresh()`
 *
 * 原先成功后调 `refresh()`，而 `refresh()` 会 `GET /workspaces/{id}` ——
 * 此时用户**已不是成员**，后端按「不泄漏存在性」统一返回 404。
 * 于是「退出成功」立刻跟着一条「工作区不存在」的错误横幅（实测缺陷）。
 *
 * 正确行为：退出即离开该页 → 回团队列表。
 */
async function handleLeave() {
  leaving.value = true;
  error.value = null;
  try {
    await leaveWorkspace(workspaceId.value);
    confirmLeave.value = false;
    toastSuccess(t("settings.workspaces.detail.toast.left"));
    await router.push({ name: "workspaces" });
  } catch (err) {
    // 退出失败要留在原页并说明原因（不能假装成功跳走）
    const msg = (err as Error).message || t("settings.workspaces.detail.errors.leaveFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    leaving.value = false;
  }
}

async function handleDissolve() {
  dissolving.value = true;
  error.value = null;
  try {
    await dissolveWorkspace(workspaceId.value);
    confirmDissolve.value = false;
    toastSuccess(t("settings.workspaces.detail.toast.dissolved"));
    await router.push({ name: "workspaces" });
  } catch (err) {
    // 解散失败要留在原页并说明原因（不能假装成功跳走）
    const msg = (err as Error).message || t("settings.workspaces.detail.errors.dissolveFailed");
    error.value = msg;
    toastError(msg);
  } finally {
    dissolving.value = false;
  }
}

async function handleGenerateInvite() {
  error.value = null;
  copied.value = false;
  try {
    const invite = await createInvite(workspaceId.value, inviteRole.value);
    generatedInvite.value = {
      code: invite.code,
      role: invite.role,
      // 接口返回了有效期（默认 7 天）但原页面没显示 —— 用户会以为永久有效
      expiresAt: invite.expires_at ?? null,
    };
  } catch (err) {
    error.value = (err as Error).message || t("settings.workspaces.detail.errors.generateInviteFailed");
  }
}

async function copyCode() {
  if (!generatedInvite.value) {
    return;
  }
  try {
    await navigator.clipboard.writeText(generatedInvite.value.code);
    copied.value = true;
    toastSuccess(t("settings.workspaces.detail.toast.copiedInvite"));
  } catch {
    error.value = t("settings.workspaces.detail.errors.copyFailed");
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  const activeLocale = locale.value || getCurrentLocale();
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(activeLocale === "en" ? "en-US" : "zh-CN");
}
</script>

<template>
  <section>
    <header class="mb-4">
      <RouterLink
        :to="{ name: 'workspaces' }"
        class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"
      >
        <ArrowLeft class="size-3.5" />
        {{ t("settings.workspaces.detail.backToList") }}
      </RouterLink>
      <form
        v-if="renaming"
        class="mt-1 flex flex-wrap items-center gap-2"
        data-test="workspace-rename-form"
        @submit.prevent="saveRename"
        @keydown.esc.stop.prevent="cancelRename"
      >
        <Input
          v-model="renameDraft"
          data-test="workspace-rename-input"
          class="h-8 max-w-xs text-sm"
          :aria-label="t('settings.workspaces.detail.renameNameAria')"
          maxlength="80"
        />
        <Button type="submit" size="sm" :disabled="savingRename" data-test="workspace-rename-save">
          {{ savingRename ? t("settings.workspaces.detail.saving") : t("settings.workspaces.detail.save") }}
        </Button>
        <Button type="button" variant="ghost" size="sm" data-test="workspace-rename-cancel" @click="cancelRename">
          {{ t("settings.workspaces.detail.cancel") }}
        </Button>
      </form>
      <div v-else class="mt-1 flex flex-wrap items-center gap-1.5">
        <h1 class="text-lg font-semibold tracking-tight" data-test="workspace-detail-name">
          {{ workspace?.name ?? t("settings.workspaces.detail.fallbackTitle") }}
        </h1>
        <Button
          v-if="workspace && myRole === 'owner'"
          type="button"
          variant="ghost"
          size="icon-sm"
          data-test="workspace-rename-trigger"
          :aria-label="t('settings.workspaces.detail.renameAria')"
          :title="t('settings.workspaces.detail.renameAria')"
          @click="startRename"
        >
          <Pencil class="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <p
        v-if="workspace"
        class="mt-0.5 text-sm text-muted-foreground tabular-nums"
        data-test="workspace-seat-usage"
      >
        {{ t("settings.workspaces.detail.seatUsage", { used: workspace.seat_used, limit: workspace.seat_limit }) }}
        <!-- 用 token（text-warning）而不是硬编码 amber：AGENTS §6.5.3 要求只用
             tokens，硬编码调色板在深色模式下对比度不足 -->
        <span v-if="seatFull" class="text-warning">{{ t("settings.workspaces.detail.seatFullHint") }}</span>
      </p>

      <!-- 我的权限：把权限矩阵从代码注释搬到界面上 -->
      <div
        v-if="myRole"
        data-test="workspace-my-role"
        class="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5"
      >
        <Badge :variant="ROLE_TONE[myRole]">{{ t("settings.workspaces.detail.myRoleBadge", { role: roleLabel(myRole) }) }}</Badge>
        <span class="text-xs text-muted-foreground">{{ myCapability }}</span>
      </div>
    </header>

    <ErrorBanner
      :message="error"
      testid="workspace-detail-error"
      :retryable="true"
      :retrying="loading"
      @dismiss="error = null"
      @retry="refresh()"
    />

    <p
      v-if="success"
      class="mb-3 rounded-md border border-border bg-card px-3 py-2 text-sm"
      data-test="workspace-detail-success"
    >
      {{ success }}
    </p>

    <!-- 邀请区 -->
    <div v-if="canInvite" class="mb-4 rounded-lg border border-border bg-card p-3">
      <div class="flex flex-wrap items-end gap-1.5">
        <div>
          <label class="block text-xs text-muted-foreground" for="invite-role">{{ t("settings.workspaces.detail.inviteRoleLabel") }}</label>
          <Select
            id="invite-role"
            :model-value="inviteRole"
            :options="inviteRoleOptions"
            test-id="invite-role-select"
            :aria-label="t('settings.workspaces.detail.inviteRoleLabel')"
            size="sm"
            class="mt-1 min-w-[11rem]"
            @update:model-value="inviteRole = $event as 'member' | 'viewer'"
          />
        </div>
        <Button
          variant="secondary"
          size="sm"
          :disabled="seatFull"
          data-test="workspace-generate-invite"
          @click="handleGenerateInvite"
        >
          {{ t("settings.workspaces.detail.generateInvite") }}
        </Button>
      </div>

      <div
        v-if="generatedInvite"
        class="mt-2 rounded-md border border-primary/40 bg-primary/8 px-3 py-2"
        data-test="workspace-detail-invite"
      >
        <p class="text-xs text-primary">{{ t("settings.workspaces.detail.inviteOnceHint") }}</p>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <code class="rounded bg-card px-2 py-1 text-sm">{{ generatedInvite.code }}</code>
          <Badge variant="outline">{{ roleLabel(generatedInvite.role as WorkspaceRole) }}</Badge>
          <span v-if="generatedInvite.expiresAt" class="text-xs text-muted-foreground">
            {{ t("settings.workspaces.expiresAt", { time: formatDateTime(generatedInvite.expiresAt) }) }}
          </span>
          <Button variant="ghost" size="sm" @click="copyCode">
            <Copy />
            {{ copied ? t("settings.workspaces.copied") : t("settings.workspaces.copy") }}
          </Button>
        </div>
      </div>
    </div>

    <div
      v-if="showSkeleton"
      class="space-y-2 rounded-lg border border-border bg-card p-3"
      data-test="workspace-detail-skeleton"
    >
      <div class="h-4 w-1/4 animate-pulse rounded bg-muted motion-reduce:animate-none" />
      <div class="h-12 w-full animate-pulse rounded bg-muted/80 motion-reduce:animate-none" />
      <div class="h-12 w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
    </div>

    <EmptyState
      v-else-if="loaded && !loading && !members.length && !error"
      :title="t('settings.workspaces.detail.emptyTitle')"
      :description="t('settings.workspaces.detail.emptyDesc')"
    />

    <section v-else-if="members.length" class="overflow-hidden rounded-lg border border-border bg-card">
      <header class="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 class="text-sm font-medium">{{ t("settings.workspaces.detail.membersHeader") }}</h2>
        <span v-if="workspace" class="text-xs text-muted-foreground tabular-nums">
          {{ workspace.seat_used }} / {{ workspace.seat_limit }}
        </span>
      </header>
      <ul class="divide-y divide-border">
        <li
          v-for="member in members"
          :key="member.user_id"
          :class="[
            'flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm transition-colors duration-150',
            rollbackUserId === member.user_id
              ? 'bg-destructive/5 ring-1 ring-inset ring-destructive/60'
              : '',
          ]"
          :data-test="`member-row-${member.user_id}`"
        >
          <div class="flex min-w-0 items-center gap-2.5">
            <!-- 首字母头像：多人团队里比纯文字更快区分 -->
            <span
              class="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium text-muted-foreground"
              aria-hidden="true"
            >
              {{ member.username.slice(0, 1).toUpperCase() }}
            </span>
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-medium text-foreground">{{ member.username }}</span>
                <Badge
                  v-if="currentUserId && currentUserId === member.user_id"
                  variant="outline"
                  data-test="member-self-badge"
                >
                  {{ t("settings.workspaces.detail.selfBadge") }}
                </Badge>
                <Badge
                  :variant="ROLE_TONE[member.role]"
                  :data-test="`member-role-${member.user_id}`"
                >
                  {{ roleLabel(member.role) }}
                </Badge>
              </div>
              <p class="truncate text-xs text-muted-foreground">
                {{ member.email }} · {{ t("settings.workspaces.detail.joinedAt", { date: formatDate(member.joined_at) }) }}
              </p>
            </div>
          </div>
          <div class="flex items-center gap-1.5">
            <Select
              v-if="canEditRole(member)"
              :model-value="member.role"
              :options="memberRoleOptions"
              :aria-label="t('settings.workspaces.detail.changeRoleAria', { username: member.username })"
              :disabled="isUserBusy(member.user_id)"
              :test-id="`member-role-select-${member.user_id}`"
              size="sm"
              align="right"
              class="min-w-[92px]"
              @change="handleRoleChange(member, $event)"
            />
            <Button
              v-if="canRemove(member)"
              variant="ghost"
              size="sm"
              :disabled="isUserBusy(member.user_id)"
              :aria-label="t('settings.workspaces.detail.removeAria', { username: member.username })"
              :data-test="`member-remove-${member.user_id}`"
              @click="confirmRemoveUserId = member.user_id"
            >
              <UserMinus />
              {{ t("settings.workspaces.detail.removeBtn") }}
            </Button>
          </div>
          <ConfirmBar
            v-if="confirmRemoveUserId === member.user_id"
            class="mt-2 w-full"
            :title="t('settings.workspaces.detail.confirmRemoveTitle', { username: member.username })"
            :consequence="t('settings.workspaces.detail.confirmRemoveConsequence')"
            :confirm-label="t('settings.workspaces.detail.confirmRemoveLabel')"
            :loading="isUserBusy(member.user_id)"
            :confirm-testid="`member-remove-confirm-${member.user_id}`"
            :cancel-testid="`member-remove-cancel-${member.user_id}`"
            @confirm="handleRemove(member)"
            @cancel="confirmRemoveUserId = null"
          />
        </li>
      </ul>
    </section>

    <!-- 危险操作独立分区：退出是不可逆的成员变更，不该和「邀请」混在一起 -->
    <section v-if="myRole" class="mt-6 rounded-lg border border-destructive/25 p-3">
      <h2 class="text-sm font-medium text-destructive">{{ t("settings.workspaces.detail.dangerTitle") }}</h2>
      <div v-if="myRole !== 'owner'" class="mt-1.5 space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            data-test="workspace-leave"
            :disabled="leaving"
            @click="confirmLeave = true"
          >
            {{ t("settings.workspaces.detail.leaveBtn") }}
          </Button>
          <span class="text-xs text-muted-foreground">
            {{ t("settings.workspaces.detail.leaveHint") }}
          </span>
        </div>
        <ConfirmBar
          v-if="confirmLeave"
          :title="t('settings.workspaces.detail.confirmLeaveTitle')"
          :consequence="t('settings.workspaces.detail.confirmLeaveConsequence')"
          :confirm-label="t('settings.workspaces.detail.confirmLeaveLabel')"
          :loading="leaving"
          confirm-testid="workspace-leave-confirm"
          cancel-testid="workspace-leave-cancel"
          @confirm="handleLeave"
          @cancel="confirmLeave = false"
        />
      </div>
      <!-- 拥有者是团队的最后一个锚点：解散是唯一出口（退出会留下无主团队） -->
      <div v-else class="mt-1.5 space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="destructive"
            size="sm"
            data-test="workspace-dissolve"
            :disabled="dissolving"
            @click="confirmDissolve = true"
          >
            <Trash2 />
            {{ t("settings.workspaces.detail.dissolveBtn") }}
          </Button>
          <span class="text-xs text-muted-foreground">
            {{ t("settings.workspaces.detail.dissolveHint") }}
          </span>
        </div>
        <ConfirmBar
          v-if="confirmDissolve"
          :title="t('settings.workspaces.detail.confirmDissolveTitle')"
          :consequence="t('settings.workspaces.detail.confirmDissolveConsequence')"
          :confirm-label="t('settings.workspaces.detail.confirmDissolveLabel')"
          :loading="dissolving"
          confirm-testid="workspace-dissolve-confirm"
          cancel-testid="workspace-dissolve-cancel"
          @confirm="handleDissolve"
          @cancel="confirmDissolve = false"
        />
      </div>
    </section>
  </section>
</template>
