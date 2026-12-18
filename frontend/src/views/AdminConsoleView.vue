<script setup lang="ts">
/**
 * 后台管理控制台（Issue #12）。
 *
 * ## 布局取舍（按 2026 仪表盘设计共识）
 *
 * - 首屏只放 6 张 KPI 卡（一屏看全，不滚动才能形成「一眼掌握」）；
 * - 下方 12 列栅格里放「任务 / 用户」两张表，按重要性：任务在前；
 * - 颜色只表状态且必须配文字（色盲用户 + 打印场景），加载用骨架屏不是转圈。
 *
 * ## 只读原则
 *
 * 管理端不代用户操作任务：没有「帮用户取消/重试」按钮。需要处置时去用户侧
 * 走已有命令，责任边界清晰。这里只做「看清」。
 *
 * ⚠️ 测试契约：`admin-days-<n>` / `admin-kpi-users` / `admin-kpi-tasks` /
 * `admin-kpi-failure` / `admin-kpi-pending` / `admin-kpi-tokens` /
 * `admin-kpi-byok` / `admin-tab-tasks` / `admin-tab-users` /
 * `admin-task-search` / `admin-task-status` / `admin-task-row` /
 * `admin-user-search` / `admin-user-role` / `admin-user-row` /
 * `admin-prev` / `admin-next` / `admin-total` / `admin-error`。
 */
import { computed, nextTick, onMounted, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Motion, useReducedMotion } from "motion-v";
import { Loader2, RefreshCw, X } from "lucide-vue-next";

import {
  getAdminErrors,
  getAdminFunnel,
  getAdminOverview,
  listAdminFeedback,
  listAdminTasks,
  listAdminUsers,
  type AdminErrorsOut,
  type AdminFeedbackRow,
  type AdminFunnelOut,
  type AdminOverview,
  type AdminTaskRow,
  type AdminUserRow,
} from "@/api/admin";
import { resolveFeedbackAttachmentUrl } from "@/api/growth";
import { MotionDialog } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, StatCard } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Select, type SelectOption } from "@/components/ui/select";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { useDebouncedCallback } from "@/composables/useDebouncedRef";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { getCurrentLocale } from "@/i18n";
import { SPRING_LAYOUT } from "@/lib/ease";
import { toastSuccess } from "@/lib/toast";
import { formatDateTime } from "@/utils/task-status";
import { FEEDBACK_CATEGORY_LABELS, enumLabel } from "@/utils/enum-labels";

const DAY_OPTIONS = [7, 30, 90] as const;
const PAGE_SIZE = 20;
const instanceId = useId();
const reduced = useReducedMotion();
const { locale, t } = useI18n();

// ===== KPI =====
const overview = ref<AdminOverview | null>(null);
const days = ref<number>(7);
const overviewLoading = ref(true);
const showOverviewSkeleton = useDelayedLoading(overviewLoading);
const error = ref("");

// ===== 表 =====
type Tab = "tasks" | "users" | "growth";
const ADMIN_TABS: readonly Tab[] = ["tasks", "users", "growth"];
const tab = ref<Tab>("tasks");

useSearchShortcut(() => {
  if (tab.value === "users") return '[data-test="admin-user-search"]';
  if (tab.value === "tasks") return '[data-test="admin-task-search"]';
  return null;
});

function onAdminTabKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const idx = Math.max(0, ADMIN_TABS.indexOf(tab.value));
  let nextIdx = -1;
  if (event.key === "ArrowRight") {
    nextIdx = (idx + 1) % ADMIN_TABS.length;
  } else if (event.key === "ArrowLeft") {
    nextIdx = (idx - 1 + ADMIN_TABS.length) % ADMIN_TABS.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = ADMIN_TABS.length - 1;
  }
  if (nextIdx < 0) return;
  event.preventDefault();
  const nextTab = ADMIN_TABS[nextIdx]!;
  tab.value = nextTab;
  void nextTick(() => {
    document.querySelector<HTMLButtonElement>(`[data-test="admin-tab-${nextTab}"]`)?.focus?.();
  });
}

const funnel = ref<AdminFunnelOut | null>(null);
const feedbacks = ref<AdminFeedbackRow[]>([]);
const feedbackTotal = ref(0);
const growthLoading = ref(false);
const lightboxAttachment = ref<{ url: string; filename: string } | null>(null);

// ===== 异常聚合（Issue #168）=====
type ErrorSourceFilter = "" | "frontend" | "backend";
const errorSourceOptions = computed<{ value: ErrorSourceFilter; label: string }[]>(() => [
  { value: "", label: t("settings.admin.console.growthTab.sourceAll") },
  { value: "frontend", label: t("settings.admin.console.growthTab.sourceFrontend") },
  { value: "backend", label: t("settings.admin.console.growthTab.sourceBackend") },
]);
const errorSource = ref<ErrorSourceFilter>("");
const errorGroups = ref<AdminErrorsOut | null>(null);
const errorGroupsLoading = ref(false);
const errorGroupsFailed = ref(false);

/** UTM 渠道名：空字符串代表无归因（直接访问 / 站内直达）。 */
function channelLabel(utmSource: string): string {
  const trimmed = utmSource.trim();
  return trimmed === "" ? t("settings.admin.console.growthTab.directChannel") : trimmed;
}

const tasks = ref<AdminTaskRow[]>([]);
const taskTotal = ref(0);
const taskOffset = ref(0);
const taskQuery = ref("");
const taskStatus = ref("");
const tasksLoading = ref(true);
const showTasksSkeleton = useDelayedLoading(tasksLoading);
const tasksLoaded = ref(false);

const users = ref<AdminUserRow[]>([]);
const userTotal = ref(0);
const userOffset = ref(0);
const userQuery = ref("");
const userRole = ref<"" | "admin" | "user">("");
const usersLoading = ref(false);
const showUsersSkeleton = useDelayedLoading(usersLoading);
const usersLoaded = ref(false);

const STATUS_OPTION_VALUES = [
  "",
  "planning",
  "waiting_approval",
  "running",
  "reviewing",
  "paused",
  "retrying",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
] as const;

const statusOptions = computed<SelectOption[]>(() =>
  STATUS_OPTION_VALUES.map((value) => ({
    value,
    label: value === ""
      ? t("settings.admin.console.statusOptions.all")
      : t(`settings.admin.console.statusOptions.${value}`),
  })),
);

const userRoleOptions = computed<SelectOption[]>(() => [
  { value: "", label: t("settings.admin.allRoles") },
  { value: "admin", label: t("settings.admin.roleAdmin") },
  { value: "user", label: t("settings.admin.roleUser") },
]);

const KNOWN_STATUS_KEYS = new Set([
  "created",
  "planning",
  "waiting_approval",
  "running",
  "reviewing",
  "paused",
  "retrying",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
]);

function statusLabel(status: string): string {
  return KNOWN_STATUS_KEYS.has(status)
    ? t(`settings.admin.console.statusOptions.${status}`)
    : status;
}

/** 状态色只表语义且都带文字；不用纯色点。 */
function statusClass(status: string): string {
  if (status === "completed") {
    return "border-success/40 text-success bg-success/10";
  }
  if (status === "failed") return "border-destructive/40 text-destructive bg-destructive/10";
  if (status === "waiting_approval" || status === "waiting_human")
    return "border-warning/40 text-warning bg-warning/10";
  if (status === "cancelled") return "border-border text-muted-foreground bg-muted";
  return "border-primary/30 text-primary bg-primary/5";
}

function percent(value: number | undefined): string {
  return `${((value ?? 0) * 100).toFixed(1)}%`;
}

function formatNumber(value: number | undefined): string {
  const activeLocale = locale.value || getCurrentLocale();
  return (value ?? 0).toLocaleString(activeLocale === "en" ? "en-US" : "zh-CN");
}

const taskPage = computed(() => Math.floor(taskOffset.value / PAGE_SIZE) + 1);
const taskPages = computed(() => Math.max(1, Math.ceil(taskTotal.value / PAGE_SIZE)));
const userPage = computed(() => Math.floor(userOffset.value / PAGE_SIZE) + 1);
const userPages = computed(() => Math.max(1, Math.ceil(userTotal.value / PAGE_SIZE)));

async function loadOverview(): Promise<void> {
  overviewLoading.value = true;
  error.value = "";
  try {
    overview.value = await getAdminOverview(days.value);
  } catch (err) {
    error.value = (err as Error).message || t("settings.admin.console.errors.overviewFailed");
  } finally {
    overviewLoading.value = false;
  }
}

let tasksRequestId = 0;
let usersRequestId = 0;

async function loadTasks(): Promise<void> {
  const reqId = ++tasksRequestId;
  tasksLoading.value = true;
  try {
    const page = await listAdminTasks({
      status: taskStatus.value || undefined,
      q: taskQuery.value.trim() || undefined,
      limit: PAGE_SIZE,
      offset: taskOffset.value,
    });
    if (reqId !== tasksRequestId) return;
    tasks.value = page.items;
    taskTotal.value = page.total;
    tasksLoaded.value = true;
  } catch (err) {
    if (reqId !== tasksRequestId) return;
    error.value = (err as Error).message || t("settings.admin.console.errors.tasksFailed");
  } finally {
    if (reqId === tasksRequestId) {
      tasksLoading.value = false;
    }
  }
}

async function loadUsers(): Promise<void> {
  const reqId = ++usersRequestId;
  usersLoading.value = true;
  try {
    const page = await listAdminUsers({
      q: userQuery.value.trim() || undefined,
      role: userRole.value || undefined,
      limit: PAGE_SIZE,
      offset: userOffset.value,
    });
    if (reqId !== usersRequestId) return;
    users.value = page.items;
    userTotal.value = page.total;
    usersLoaded.value = true;
  } catch (err) {
    if (reqId !== usersRequestId) return;
    error.value = (err as Error).message || t("settings.admin.console.errors.usersFailed");
  } finally {
    if (reqId === usersRequestId) {
      usersLoading.value = false;
    }
  }
}

const taskSearchDebounce = useDebouncedCallback(() => {
  taskOffset.value = 0;
  void loadTasks();
}, 300);

const userSearchDebounce = useDebouncedCallback(() => {
  userOffset.value = 0;
  void loadUsers();
}, 300);

/** 筛选变化：先取消挂起的防抖定时器，再从第一页立即查询，避免重复发请求。 */
function applyTaskFilter(): void {
  taskSearchDebounce.cancel();
  taskOffset.value = 0;
  void loadTasks();
}

function applyUserFilter(): void {
  userSearchDebounce.cancel();
  userOffset.value = 0;
  void loadUsers();
}

watch(taskQuery, (val, prev) => {
  if (val.trim() === "" && (prev ?? "").trim() !== "") {
    applyTaskFilter();
    return;
  }
  taskSearchDebounce.run();
});

watch(userQuery, (val, prev) => {
  if (val.trim() === "" && (prev ?? "").trim() !== "") {
    applyUserFilter();
    return;
  }
  userSearchDebounce.run();
});

function onTaskPageChange(page: number): void {
  taskOffset.value = (page - 1) * PAGE_SIZE;
  void loadTasks();
}

function onUserPageChange(page: number): void {
  userOffset.value = (page - 1) * PAGE_SIZE;
  void loadUsers();
}

async function loadGrowth(): Promise<void> {
  growthLoading.value = true;
  try {
    const [funnelRes, fbRes] = await Promise.all([
      getAdminFunnel(days.value),
      listAdminFeedback({ limit: 50, offset: 0 }),
    ]);
    funnel.value = funnelRes;
    feedbacks.value = fbRes.items;
    feedbackTotal.value = fbRes.total;
  } catch (err) {
    error.value = (err as Error).message || t("settings.admin.console.errors.growthFailed");
  } finally {
    growthLoading.value = false;
  }
  // 异常面板独立加载：失败只影响本面板，不拖垮漏斗与反馈（Promise.all 的教训 #23）
  await loadErrorGroups();
}

async function loadErrorGroups(): Promise<void> {
  errorGroupsLoading.value = true;
  errorGroupsFailed.value = false;
  try {
    errorGroups.value = await getAdminErrors({
      days: days.value,
      ...(errorSource.value ? { source: errorSource.value } : {}),
    });
  } catch {
    errorGroupsFailed.value = true;
  } finally {
    errorGroupsLoading.value = false;
  }
}

function setErrorSource(value: ErrorSourceFilter): void {
  if (errorSource.value === value) return;
  errorSource.value = value;
  void loadErrorGroups();
}

async function refreshManual(): Promise<void> {
  await Promise.all([
    loadOverview(),
    tab.value === "tasks" ? loadTasks() : tab.value === "users" ? loadUsers() : loadGrowth(),
  ]);
  if (!error.value) {
    toastSuccess(t("settings.admin.console.refreshedToast"));
  }
}

watch(days, () => {
  void loadOverview();
  if (tab.value === "growth") void loadGrowth();
});
watch(tab, (value) => {
  if (value === "tasks" && tasks.value.length === 0) void loadTasks();
  if (value === "users" && users.value.length === 0) void loadUsers();
  if (value === "growth") void loadGrowth();
});

onMounted(async () => {
  await Promise.all([loadOverview(), loadTasks()]);
});
</script>

<template>
  <div data-test="admin-console">
    <PageHeader
      :eyebrow="t('settings.admin.console.eyebrow')"
      :title="t('settings.admin.title')"
      :description="t('settings.admin.console.description')"
    />

    <div class="mb-4 flex flex-wrap items-center gap-2">
      <Button
        v-for="option in DAY_OPTIONS"
        :key="option"
        type="button"
        :variant="days === option ? 'default' : 'outline'"
        size="sm"
        :data-test="`admin-days-${option}`"
        @click="days = option"
      >
        {{ t("settings.admin.console.daysOption", { n: option }) }}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="ml-auto"
        :disabled="overviewLoading || tasksLoading || usersLoading"
        @click="refreshManual"
      >
        <RefreshCw
          class="size-3.5"
          :class="overviewLoading || tasksLoading || usersLoading ? 'animate-spin motion-reduce:animate-none' : ''"
          aria-hidden="true"
        />
        {{ t("settings.admin.console.refresh") }}
      </Button>
    </div>

    <ErrorBanner data-test="admin-error" :message="error" class="mb-4" @dismiss="error = ''" />

    <!-- KPI 条：一屏看全，数字同快照 -->
    <section
      class="mb-5 grid gap-2 transition-opacity duration-150 motion-reduce:transition-none sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
      :class="overview && overviewLoading ? 'opacity-60' : ''"
      :aria-busy="overviewLoading ? 'true' : undefined"
    >
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.usersTotal')"
        :value="formatNumber(overview.users.total)"
        :hint="t('settings.admin.console.kpi.usersHint', { newCount: formatNumber(overview.users.new_in_window), activeCount: formatNumber(overview.users.active_in_window) })"
        value-testid="admin-kpi-users"
      />
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.tasksTotal')"
        :value="formatNumber(overview.tasks.total)"
        :hint="t('settings.admin.console.kpi.tasksHint', { createdCount: formatNumber(overview.tasks.created_in_window) })"
        value-testid="admin-kpi-tasks"
      />
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.failureRate')"
        :value="percent(overview.tasks.failure_rate)"
        :hint="t('settings.admin.console.kpi.failureHint', { failed: formatNumber(overview.tasks.failed_in_window), finished: formatNumber(overview.tasks.finished_in_window) })"
        value-testid="admin-kpi-failure"
      />
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.pendingAction')"
        :value="formatNumber(overview.tasks.pending_action)"
        :hint="t('settings.admin.console.kpi.pendingHint')"
        value-testid="admin-kpi-pending"
      />
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.tokensWindow')"
        :value="formatNumber(overview.tokens_used_in_window)"
        :hint="t('settings.admin.console.kpi.tokensHint')"
        value-testid="admin-kpi-tokens"
      />
      <StatCard
        v-if="overview"
        :label="t('settings.admin.console.kpi.byokRatio')"
        :value="percent(overview.byok_ratio)"
        :hint="t('settings.admin.console.kpi.byokHint', { tasks: formatNumber(overview.byok_tasks_in_window), creds: formatNumber(overview.active_credentials) })"
        value-testid="admin-kpi-byok"
      />
      <!-- 骨架屏：仅首屏无数据时占位，刷新时间窗保留旧值防 0~180ms 塌陷 -->
      <div
        v-for="index in !overview && showOverviewSkeleton && overviewLoading ? 6 : 0"
        :key="`skeleton-${index}`"
        class="h-[86px] animate-pulse rounded-xl border border-border bg-muted/40 motion-reduce:animate-none"
      />
    </section>

    <Card>
      <CardHeader class="pb-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <CardTitle class="text-sm">{{ t("settings.admin.console.cardTitle") }}</CardTitle>
          <div class="inline-flex rounded-md border border-border p-0.5" role="tablist" :aria-label="t('settings.admin.console.tabsAria')" @keydown="onAdminTabKeydown">
            <button
              type="button"
              role="tab"
              :aria-selected="tab === 'tasks'"
              data-test="admin-tab-tasks"
              class="relative rounded px-2.5 py-1 text-xs transition-colors"
              :class="tab === 'tasks' ? 'font-medium text-primary' : 'text-muted-foreground hover:text-foreground'"
              @click="tab = 'tasks'"
            >
              <Motion
                v-if="tab === 'tasks'"
                :layout-id="reduced ? undefined : `admin-tab-${instanceId}`"
                :transition="SPRING_LAYOUT"
                aria-hidden="true"
                class="absolute inset-0 rounded bg-primary/10"
              />
              <span class="relative z-10">{{ t("settings.admin.console.tabs.tasks") }}</span>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="tab === 'users'"
              data-test="admin-tab-users"
              class="relative rounded px-2.5 py-1 text-xs transition-colors"
              :class="tab === 'users' ? 'font-medium text-primary' : 'text-muted-foreground hover:text-foreground'"
              @click="tab = 'users'"
            >
              <Motion
                v-if="tab === 'users'"
                :layout-id="reduced ? undefined : `admin-tab-${instanceId}`"
                :transition="SPRING_LAYOUT"
                aria-hidden="true"
                class="absolute inset-0 rounded bg-primary/10"
              />
              <span class="relative z-10">{{ t("settings.admin.console.tabs.users") }}</span>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="tab === 'growth'"
              data-test="admin-tab-growth"
              class="relative rounded px-2.5 py-1 text-xs transition-colors"
              :class="tab === 'growth' ? 'font-medium text-primary' : 'text-muted-foreground hover:text-foreground'"
              @click="tab = 'growth'"
            >
              <Motion
                v-if="tab === 'growth'"
                :layout-id="reduced ? undefined : `admin-tab-${instanceId}`"
                :transition="SPRING_LAYOUT"
                aria-hidden="true"
                class="absolute inset-0 rounded bg-primary/10"
              />
              <span class="relative z-10">{{ t("settings.admin.console.tabs.growth") }}</span>
            </button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <template v-if="tab === 'tasks'">
          <!-- ===== 任务 ===== -->
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <Select
              v-model="taskStatus"
              :options="statusOptions"
              test-id="admin-task-status"
              :aria-label="t('settings.admin.console.tasksTab.statusAria')"
              size="sm"
              class="min-w-[116px]"
              @change="applyTaskFilter"
            />
            <Input
              v-model="taskQuery"
              data-test="admin-task-search"
              class="h-8 w-56 text-xs"
              :placeholder="t('settings.admin.console.tasksTab.searchPlaceholder')"
              @keyup.enter="applyTaskFilter"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              @click="applyTaskFilter"
            >
              {{ t("settings.admin.console.tasksTab.queryBtn") }}
            </Button>
            <span data-test="admin-total" class="ml-auto text-xs text-muted-foreground">
              {{ tasksLoaded ? t("settings.admin.console.tasksTab.totalCount", { n: formatNumber(taskTotal) }) : t("settings.admin.console.tasksTab.loading") }}
            </span>
          </div>

          <div
            v-if="!tasksLoaded && showTasksSkeleton"
            role="status"
            aria-busy="true"
            :aria-label="t('settings.admin.console.tasksTab.skeletonAria')"
            data-test="admin-tasks-skeleton"
            class="space-y-2"
          >
            <span class="sr-only">{{ t("settings.admin.console.tasksTab.skeletonSr") }}</span>
            <div class="grid grid-cols-6 gap-3 border-b border-border pb-2">
              <div class="col-span-2 h-3.5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
            </div>
            <div
              v-for="index in 5"
              :key="`task-skeleton-${index}`"
              class="grid grid-cols-6 items-center gap-3 border-b border-border/60 py-2 last:border-0"
            >
              <div class="col-span-2 space-y-1.5">
                <div class="h-3.5 w-3/4 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                <div class="h-2.5 w-16 animate-pulse rounded bg-muted/30 motion-reduce:animate-none" />
              </div>
              <div class="h-3.5 w-16 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-5 w-14 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-20 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-24 justify-self-end animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
            </div>
          </div>
          <EmptyState
            v-else-if="tasksLoaded && !tasksLoading && tasks.length === 0"
            :title="t('settings.admin.console.tasksTab.emptyTitle')"
            :description="t('settings.admin.console.tasksTab.emptyDesc')"
          />
          <div
            v-else-if="tasksLoaded"
            class="w-full overflow-x-auto transition-opacity duration-150 motion-reduce:transition-none"
            :class="tasksLoading ? 'opacity-60' : ''"
          >
            <table class="w-full min-w-[46rem] text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="py-2 pr-3 font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colTask") }}</th>
                  <th class="py-2 pr-3 font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colOwner") }}</th>
                  <th class="py-2 pr-3 font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colStatus") }}</th>
                  <th class="py-2 pr-3 font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colModel") }}</th>
                  <th class="py-2 pr-3 text-right font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colTokens") }}</th>
                  <th class="py-2 font-medium whitespace-nowrap">{{ t("settings.admin.console.tasksTab.colCreatedAt") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in tasks"
                  :key="row.task_id"
                  data-test="admin-task-row"
                  class="border-b border-border/60 transition-colors hover:bg-muted/40 last:border-0"
                >
                  <td class="max-w-[16rem] py-2 pr-3 xl:max-w-[20rem]">
                    <p class="truncate" :title="row.title">{{ row.title }}</p>
                    <p class="truncate font-mono text-[10px] text-muted-foreground">
                      {{ row.task_id.slice(0, 8) }}
                    </p>
                  </td>
                  <td class="py-2 pr-3 text-xs whitespace-nowrap">{{ row.owner_username }}</td>
                  <td class="py-2 pr-3 whitespace-nowrap">
                    <span
                      class="inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px]"
                      :class="statusClass(row.status)"
                    >
                      {{ statusLabel(row.status) }}
                    </span>
                  </td>
                  <td class="max-w-[13rem] py-2 pr-3 text-xs">
                    <div class="flex items-center gap-1 min-w-0">
                      <span v-if="row.is_byok" class="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-[10px] text-primary">
                        {{ t("settings.admin.console.tasksTab.byokTag") }}
                      </span>
                      <span class="truncate text-muted-foreground" :title="row.model_label ?? t('settings.admin.console.tasksTab.platformModel')">
                        {{ row.model_label ?? t("settings.admin.console.tasksTab.platformModel") }}
                      </span>
                    </div>
                  </td>
                  <td class="py-2 pr-3 text-right text-xs whitespace-nowrap tabular-nums">
                    {{ formatNumber(row.used_tokens) }}
                  </td>
                  <td class="py-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {{ formatDateTime(row.created_at) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="mt-3 flex justify-end">
            <Pagination
              :model-value="taskPage"
              :total-pages="taskPages"
              :disabled="tasksLoading"
              prev-testid="admin-prev"
              next-testid="admin-next"
              :aria-label="t('settings.admin.console.tasksTab.paginationAria')"
              @change="onTaskPageChange"
            />
          </div>
        </template>

        <template v-else-if="tab === 'users'">
          <!-- ===== 用户 ===== -->
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <Select
              v-model="userRole"
              :options="userRoleOptions"
              test-id="admin-user-role"
              :aria-label="t('settings.admin.console.usersTab.roleAria')"
              size="sm"
              class="min-w-[116px]"
              @change="applyUserFilter"
            />
            <Input
              v-model="userQuery"
              data-test="admin-user-search"
              class="h-8 w-56 text-xs"
              :placeholder="t('settings.admin.console.usersTab.searchPlaceholder')"
              @keyup.enter="applyUserFilter"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              @click="applyUserFilter"
            >
              {{ t("settings.admin.console.usersTab.queryBtn") }}
            </Button>
            <span class="ml-auto text-xs text-muted-foreground">
              {{ usersLoaded ? t("settings.admin.console.usersTab.totalCount", { n: formatNumber(userTotal) }) : t("settings.admin.console.usersTab.loading") }}
            </span>
          </div>

          <div
            v-if="!usersLoaded && showUsersSkeleton"
            role="status"
            aria-busy="true"
            :aria-label="t('settings.admin.console.usersTab.skeletonAria')"
            data-test="admin-users-skeleton"
            class="space-y-2"
          >
            <span class="sr-only">{{ t("settings.admin.console.usersTab.skeletonSr") }}</span>
            <div class="grid grid-cols-7 gap-3 border-b border-border pb-2">
              <div class="col-span-2 h-3.5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
            </div>
            <div
              v-for="index in 5"
              :key="`user-skeleton-${index}`"
              class="grid grid-cols-7 items-center gap-3 border-b border-border/60 py-2 last:border-0"
            >
              <div class="col-span-2 space-y-1.5">
                <div class="h-3.5 w-24 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                <div class="h-2.5 w-32 animate-pulse rounded bg-muted/30 motion-reduce:animate-none" />
              </div>
              <div class="h-5 w-12 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-10 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-14 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-10 justify-self-end animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
              <div class="h-3.5 w-24 justify-self-end animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
            </div>
          </div>
          <EmptyState
            v-else-if="usersLoaded && !usersLoading && users.length === 0"
            :title="t('settings.admin.console.usersTab.emptyTitle')"
            :description="t('settings.admin.console.usersTab.emptyDesc')"
          />
          <div
            v-else-if="usersLoaded"
            class="w-full overflow-x-auto transition-opacity duration-150 motion-reduce:transition-none"
            :class="usersLoading ? 'opacity-60' : ''"
          >
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="py-2 pr-3 font-medium">{{ t("settings.admin.console.usersTab.colUser") }}</th>
                  <th class="py-2 pr-3 font-medium">{{ t("settings.admin.console.usersTab.colRole") }}</th>
                  <th class="py-2 pr-3 font-medium">{{ t("settings.admin.console.usersTab.colStatus") }}</th>
                  <th class="py-2 pr-3 font-medium">{{ t("settings.admin.console.usersTab.colPlan") }}</th>
                  <th class="py-2 pr-3 text-right font-medium">{{ t("settings.admin.console.usersTab.colTasks") }}</th>
                  <th class="py-2 pr-3 text-right font-medium">{{ t("settings.admin.console.usersTab.colCredentials") }}</th>
                  <th class="py-2 font-medium">{{ t("settings.admin.console.usersTab.colRegisteredAt") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in users"
                  :key="row.user_id"
                  data-test="admin-user-row"
                  class="border-b border-border/60 transition-colors hover:bg-muted/40 last:border-0"
                >
                  <td class="py-2 pr-3">
                    <p class="text-xs font-medium">{{ row.username }}</p>
                    <p class="truncate text-[10px] text-muted-foreground">{{ row.email }}</p>
                  </td>
                  <td class="py-2 pr-3">
                    <Badge :variant="row.role === 'admin' ? 'default' : 'secondary'" class="text-[10px]">
                      {{ row.role === "admin" ? t("settings.admin.console.usersTab.badgeAdmin") : t("settings.admin.console.usersTab.badgeUser") }}
                    </Badge>
                  </td>
                  <td class="py-2 pr-3 text-xs">
                    <span :class="row.is_active ? 'text-success' : 'text-destructive'">
                      {{ row.is_active ? t("settings.admin.console.usersTab.statusActive") : t("settings.admin.console.usersTab.statusInactive") }}
                    </span>
                  </td>
                  <td class="py-2 pr-3 text-xs text-muted-foreground">
                    {{ row.plan_name ?? "—" }}
                  </td>
                  <td class="py-2 pr-3 text-right text-xs tabular-nums">
                    {{ formatNumber(row.task_count) }}
                  </td>
                  <td class="py-2 pr-3 text-right text-xs tabular-nums">
                    {{ formatNumber(row.credential_count) }}
                  </td>
                  <td class="py-2 text-xs text-muted-foreground">
                    {{ formatDateTime(row.created_at) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="mt-3 flex justify-end">
            <Pagination
              :model-value="userPage"
              :total-pages="userPages"
              :disabled="usersLoading"
              prev-testid="admin-user-prev"
              next-testid="admin-user-next"
              :aria-label="t('settings.admin.console.usersTab.paginationAria')"
              @change="onUserPageChange"
            />
          </div>
        </template>

        <template v-else>
          <!-- ===== 推广漏斗与站内反馈（Issue #61 P2）===== -->
          <div
            v-if="growthLoading"
            role="status"
            aria-busy="true"
            :aria-label="t('settings.admin.console.growthTab.skeletonAria')"
            data-test="admin-growth-skeleton"
            class="space-y-6 py-1"
          >
            <span class="sr-only">{{ t("settings.admin.console.growthTab.skeletonSr") }}</span>
            <div class="space-y-2">
              <div class="h-3.5 w-28 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
              <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div
                  v-for="idx in 4"
                  :key="`funnel-skel-${idx}`"
                  class="space-y-2 rounded-lg border border-border px-3 py-2.5"
                >
                  <div class="h-3 w-24 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                  <div class="h-5 w-20 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
                </div>
              </div>
            </div>
            <div class="space-y-2">
              <div class="h-3.5 w-32 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
              <div class="divide-y divide-border rounded-lg border border-border">
                <div
                  v-for="idx in 3"
                  :key="`fb-skel-${idx}`"
                  class="space-y-2 px-3.5 py-2.5"
                >
                  <div class="flex items-center gap-2">
                    <div class="h-4 w-14 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                    <div class="h-3.5 w-20 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                    <div class="ml-auto h-3 w-24 animate-pulse rounded bg-muted/30 motion-reduce:animate-none" />
                  </div>
                  <div class="h-3.5 w-4/5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                </div>
              </div>
            </div>
          </div>
          <div v-else class="space-y-6">
            <div v-if="funnel" data-test="admin-funnel-panel" class="space-y-2">
              <h3 class="text-xs font-semibold text-muted-foreground">
                {{ t("settings.admin.console.growthTab.funnelTitle", { days: funnel.days }) }}
              </h3>
              <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div class="rounded-lg border border-border px-3 py-2.5">
                  <p class="text-[11px] text-muted-foreground">{{ t("settings.admin.console.growthTab.landingVisitors") }}</p>
                  <p class="mt-0.5 text-base font-semibold tabular-nums">
                    {{ formatNumber(funnel.landing_visitors) }}
                    <span class="text-xs font-normal text-muted-foreground">
                      {{ t("settings.admin.console.growthTab.demoViews", { n: formatNumber(funnel.demo_views) }) }}
                    </span>
                  </p>
                </div>
                <div class="rounded-lg border border-border px-3 py-2.5">
                  <p class="text-[11px] text-muted-foreground">{{ t("settings.admin.console.growthTab.registerConversion") }}</p>
                  <p class="mt-0.5 text-base font-semibold tabular-nums">
                    {{ formatNumber(funnel.register_views) }} → {{ formatNumber(funnel.registered_users) }}
                  </p>
                </div>
                <div class="rounded-lg border border-border px-3 py-2.5">
                  <p class="text-[11px] text-muted-foreground">{{ t("settings.admin.console.growthTab.taskCreators") }}</p>
                  <p class="mt-0.5 text-base font-semibold tabular-nums">
                    {{ formatNumber(funnel.task_creators) }}
                    <span class="text-xs font-normal text-muted-foreground">
                      {{ t("settings.admin.console.growthTab.demoTaskClicks", { n: formatNumber(funnel.demo_task_clicks) }) }}
                    </span>
                  </p>
                </div>
                <div class="rounded-lg border border-border px-3 py-2.5">
                  <p class="text-[11px] text-muted-foreground">{{ t("settings.admin.console.growthTab.taskCompletedUsers") }}</p>
                  <p class="mt-0.5 text-base font-semibold text-success tabular-nums">
                    {{ formatNumber(funnel.task_completed_users) }}
                  </p>
                </div>
              </div>
            </div>

            <!-- ===== 按推广渠道拆分（Issue #168 UTM 归因）===== -->
            <div v-if="funnel && funnel.channels.length > 0" class="space-y-2" data-test="admin-funnel-channels">
              <h3 class="text-xs font-semibold text-muted-foreground">
                {{ t("settings.admin.console.growthTab.channelsTitle", { days: funnel.days }) }}
              </h3>
              <div class="overflow-x-auto rounded-lg border border-border">
                <table class="w-full text-left text-xs">
                  <thead class="border-b border-border bg-muted/30 text-muted-foreground">
                    <tr>
                      <th class="px-3 py-2 font-medium">{{ t("settings.admin.console.growthTab.colChannel") }}</th>
                      <th class="px-3 py-2 text-right font-medium">{{ t("settings.admin.console.growthTab.colVisitors") }}</th>
                      <th class="px-3 py-2 text-right font-medium">{{ t("settings.admin.console.growthTab.colRegistered") }}</th>
                      <th class="px-3 py-2 text-right font-medium">{{ t("settings.admin.console.growthTab.colTaskCreators") }}</th>
                      <th class="px-3 py-2 text-right font-medium">{{ t("settings.admin.console.growthTab.colTaskCompleted") }}</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-border">
                    <tr
                      v-for="channel in funnel.channels"
                      :key="channel.utm_source || 'direct'"
                      data-test="admin-funnel-channel-row"
                    >
                      <td class="px-3 py-2">
                        <span class="font-medium">{{ channelLabel(channel.utm_source) }}</span>
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums">
                        {{ formatNumber(channel.visitors) }}
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums">
                        {{ formatNumber(channel.registered_users) }}
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums">
                        {{ formatNumber(channel.task_creators) }}
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums">
                        {{ formatNumber(channel.task_completed_users) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <!-- ===== 前后端异常聚合（Issue #168）===== -->
            <div class="space-y-2" data-test="admin-errors-panel">
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="text-xs font-semibold text-muted-foreground">{{ t("settings.admin.console.growthTab.errorsTitle") }}</h3>
                <span
                  v-if="errorGroups"
                  class="text-[11px] text-muted-foreground tabular-nums"
                >
                  {{ t("settings.admin.console.growthTab.errorsSummary", { days: errorGroups.days, reports: formatNumber(errorGroups.total_reports), groups: formatNumber(errorGroups.groups.length) }) }}
                </span>
                <div class="ml-auto flex gap-1">
                  <Button
                    v-for="option in errorSourceOptions"
                    :key="option.value || 'all'"
                    type="button"
                    size="sm"
                    :variant="errorSource === option.value ? 'default' : 'outline'"
                    :data-test="`admin-error-source-${option.value || 'all'}`"
                    @click="setErrorSource(option.value)"
                  >
                    {{ option.label }}
                  </Button>
                </div>
              </div>
              <div
                v-if="errorGroupsLoading"
                role="status"
                aria-busy="true"
                :aria-label="t('settings.admin.console.growthTab.errorsSkeletonAria')"
                data-test="admin-errors-loading"
                class="space-y-2 rounded-lg border border-border px-3 py-2.5"
              >
                <div
                  v-for="idx in 2"
                  :key="`err-skel-${idx}`"
                  class="space-y-1.5"
                >
                  <div class="h-3.5 w-2/5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
                  <div class="h-3 w-4/5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
                </div>
              </div>
              <EmptyState
                v-else-if="errorGroupsFailed"
                data-test="admin-errors-failed"
                :title="t('settings.admin.console.growthTab.errorsFailedTitle')"
                :description="t('settings.admin.console.growthTab.errorsFailedDesc')"
              />
              <EmptyState
                v-else-if="!errorGroups || errorGroups.groups.length === 0"
                data-test="admin-errors-empty"
                :title="t('settings.admin.console.growthTab.errorsEmptyTitle')"
                :description="t('settings.admin.console.growthTab.errorsEmptyDesc')"
              />
              <ul v-else class="divide-y divide-border rounded-lg border border-border">
                <li
                  v-for="group in errorGroups.groups"
                  :key="group.fingerprint"
                  data-test="admin-error-group-row"
                  class="space-y-1 px-3.5 py-2.5 text-xs"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" class="text-[10px]">
                      {{ group.source === "frontend" ? t("settings.admin.console.growthTab.sourceFrontend") : t("settings.admin.console.growthTab.sourceBackend") }}
                    </Badge>
                    <span class="font-mono text-[10px] text-muted-foreground">{{ group.error_type }}</span>
                    <span
                      v-if="group.route"
                      class="max-w-[16rem] truncate font-mono text-[10px] text-muted-foreground"
                      :title="group.route"
                    >
                      {{ group.route }}
                    </span>
                    <span class="ml-auto text-[11px] text-muted-foreground tabular-nums">
                      {{ t("settings.admin.console.growthTab.errorCountRecent", { count: formatNumber(group.count), time: formatDateTime(group.last_seen) }) }}
                    </span>
                  </div>
                  <p class="break-words leading-relaxed text-foreground">{{ group.message }}</p>
                  <p v-if="group.app_version" class="text-[10px] text-muted-foreground">
                    {{ t("settings.admin.console.growthTab.appVersion", { version: group.app_version }) }}
                  </p>
                </li>
              </ul>
            </div>

            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <h3 class="text-xs font-semibold text-muted-foreground">
                  {{ t("settings.admin.console.growthTab.feedbackTitle", { n: formatNumber(feedbackTotal) }) }}
                </h3>
              </div>
              <EmptyState
                v-if="feedbacks.length === 0"
                :title="t('settings.admin.console.growthTab.feedbackEmptyTitle')"
                :description="t('settings.admin.console.growthTab.feedbackEmptyDesc')"
              />
              <ul v-else class="divide-y divide-border rounded-lg border border-border">
                <li
                  v-for="fb in feedbacks"
                  :key="fb.id"
                  data-test="admin-feedback-row"
                  class="space-y-1 px-3.5 py-2.5 text-xs"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" class="text-[10px]">{{
                      enumLabel(FEEDBACK_CATEGORY_LABELS, fb.category)
                    }}</Badge>
                    <span class="font-medium">{{ fb.username }}</span>
                    <span class="text-muted-foreground">({{ fb.email }})</span>
                    <span v-if="fb.page_path" class="font-mono text-[10px] text-muted-foreground">
                      {{ fb.page_path }}
                    </span>
                    <span class="ml-auto text-[11px] text-muted-foreground tabular-nums">
                      {{ formatDateTime(fb.created_at) }}
                    </span>
                  </div>
                  <p class="leading-relaxed text-foreground">{{ fb.content }}</p>
                  <div
                    v-if="fb.attachments && fb.attachments.length > 0"
                    data-test="admin-feedback-attachments"
                    class="mt-2 grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2 md:grid-cols-3"
                  >
                    <template v-for="att in fb.attachments" :key="att.id">
                      <button
                        v-if="att.kind === 'image'"
                        type="button"
                        data-test="admin-feedback-image-btn"
                        class="group relative overflow-hidden rounded-lg border border-border bg-muted/30 text-left transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        @click="
                          lightboxAttachment = {
                            url: resolveFeedbackAttachmentUrl(att.url),
                            filename: att.filename,
                          }
                        "
                      >
                        <img
                          :src="resolveFeedbackAttachmentUrl(att.url)"
                          :alt="att.filename"
                          class="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transform-none"
                        />
                        <span class="block truncate px-2 py-1 text-[10px] text-muted-foreground">
                          {{ att.filename }}
                        </span>
                      </button>

                      <div
                        v-else
                        data-test="admin-feedback-video-card"
                        class="overflow-hidden rounded-lg border border-border bg-muted/30"
                      >
                        <video
                          :src="resolveFeedbackAttachmentUrl(att.url)"
                          controls
                          preload="metadata"
                          class="max-h-56 w-full bg-black"
                        />
                        <p class="truncate px-2 py-1 text-[10px] text-muted-foreground" :title="att.filename">
                          {{ att.filename }}
                        </p>
                      </div>
                    </template>
                  </div>
                </li>
              </ul>
            </div>
          </div>

          <MotionDialog
            :open="Boolean(lightboxAttachment)"
            :aria-label="lightboxAttachment?.filename ?? t('settings.admin.console.growthTab.lightboxFallbackAria')"
            class="max-w-3xl rounded-xl border border-border bg-card p-3 text-card-foreground shadow-raised"
            :panel-attrs="{ 'data-test': 'admin-feedback-lightbox' }"
            @update:open="
              if (!$event) lightboxAttachment = null;
            "
          >
            <div class="mb-2 flex items-center justify-between gap-2 px-1">
              <span class="truncate text-xs font-medium text-foreground">
                {{ lightboxAttachment?.filename }}
              </span>
              <button
                type="button"
                :aria-label="t('settings.admin.console.growthTab.lightboxCloseAria')"
                class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                @click="lightboxAttachment = null"
              >
                <X :size="15" aria-hidden="true" />
              </button>
            </div>
            <img
              v-if="lightboxAttachment"
              :src="lightboxAttachment.url"
              :alt="lightboxAttachment.filename"
              class="max-h-[75vh] w-full rounded-lg object-contain bg-black/5 dark:bg-black/40"
            />
          </MotionDialog>
        </template>

        <p v-if="tab === 'tasks' && tasksLoading" class="sr-only">
          <Loader2 class="animate-spin motion-reduce:animate-none" /> {{ t("settings.admin.console.tasksTab.loading") }}
        </p>
      </CardContent>
    </Card>
  </div>
</template>
