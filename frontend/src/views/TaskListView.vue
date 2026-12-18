<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ChevronRight, Clock, List, Loader2, Plus, Search, Sparkles, X } from "lucide-vue-next";

import BeTimeline from "@/components/motion/BeTimeline.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import StatusBadge from "@/components/common/StatusBadge.vue";
import TaskCreateForm from "@/components/tasks/TaskCreateForm.vue";
import TaskStatusIcon from "@/components/tasks/TaskStatusIcon.vue";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { hasActiveOverlays } from "@/lib/overlay";
import { trackEvent } from "@/api/growth";
import { taskApi, type TaskStatusGroup } from "@/api/tasks";
import { describeTaskCreateError } from "@/lib/task-create-error";
import { fromCloudDraftPayload, hasTaskDraft, isDraftEmpty } from "@/lib/task-draft";
import { useAuthStore } from "@/stores/auth";
import { useKnowledgeStore } from "@/stores/knowledge";
import { useTaskStore } from "@/stores/tasks";
import type { TaskCreate, TaskStatus, TaskSummary } from "@/api/types";
import {
  formatDateTime,
  isActive,
  isEnded,
  isTerminal,
  needsUserAction,
  splitTaskTitle,
  taskProgress,
} from "@/utils/task-status";

// 任务列表：汇总 + 筛选 + 搜索 + 列表（桌面表格 / 移动单列）。
//
// ⚠️ 测试契约（不要改）：`data-test="new-task"` / `data-test="empty-state"` /
// `data-test="task-row-<id>"`（e2e 里按前缀 `task-row-` 定位）。
//
// ## 这次重设计解决什么（2026-10-23）
//
// 1. **同质化墙**：20 行里 19 行标题几乎一样，唯一区分（`Issue #6 复验 #3`）
//    和主题同权重。改为「主标题 + 次级灰字」，信息不缺、层级清楚。
// 2. **进度条说谎**：旧进度条是从状态映射的常量（失败也是 100% 满格蓝），
//    与完成无法区分。终态改用形状图标；只有进行中才显示百分比条。
// 3. **没有汇总**：「待我确认」是唯一需要用户行动的状态，必须单独突出。
// 4. **没有筛选/搜索**：20 条以上就找不到东西。
// 5. **20 个「打开」按钮**：整行可点击，省掉一整列。
const auth = useAuthStore();
const store = useTaskStore();
const knowledge = useKnowledgeStore();
const router = useRouter();
const route = useRoute();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");

/**
 * Phase 2：结果页「生成开题报告」跳转参数。
 * `/tasks?preset=thesis_proposal&sourceTaskId=<id>&topic=<标题>`：
 * 预设与主题预填、来源综述 ID 透传给后端（后端继承研究空白与基线）。
 */
const derivedPreset = computed(() =>
  typeof route.query.preset === "string" ? route.query.preset : null,
);
const derivedSourceTaskId = computed(() =>
  typeof route.query.sourceTaskId === "string" ? route.query.sourceTaskId : null,
);
const derivedTopic = computed(() =>
  typeof route.query.topic === "string" ? route.query.topic : null,
);
/** Issue #85：选题构思卡片带入的开题思路（痛点/洞见/方案/验证），透传给建任务表单。 */
const derivedIdeaSummary = computed(() =>
  typeof route.query.ideaSummary === "string" ? route.query.ideaSummary : null,
);
const derivedAction = computed(() =>
  typeof route.query.action === "string" ? route.query.action : null,
);
const derivedSource = computed(() =>
  typeof route.query.source === "string" ? route.query.source : null,
);
const derivedDocIds = computed(() =>
  typeof route.query.docIds === "string"
    ? route.query.docIds
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    : [],
);
const shouldAutoOpenCreate = computed(
  () =>
    derivedPreset.value === "thesis_proposal" ||
    derivedAction.value === "create" ||
    Boolean(derivedTopic.value) ||
    derivedDocIds.value.length > 0 ||
    derivedSource.value === "library",
);

const showForm = ref(false);
const FILTER_VALUES = ["all", "needs-me", "active", "done", "ended"] as const;
type FilterValue = (typeof FILTER_VALUES)[number];

function parseFilterQuery(raw: unknown): FilterValue {
  if (typeof raw === "string" && (FILTER_VALUES as readonly string[]).includes(raw)) {
    return raw as FilterValue;
  }
  return "all";
}

function parseViewQuery(raw: unknown): "list" | "timeline" {
  return raw === "timeline" ? "timeline" : "list";
}

function parsePageQuery(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

function parseSearchQuery(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

const viewMode = ref<"list" | "timeline">(parseViewQuery(route.query.view));
const submitting = ref(false);
const demoRunning = ref(false);
const errorMessage = ref<string | null>(null);
/** Issue #165：创建失败时是否引导用户去「我的模型」切换 BYOK（额度/平台模型不可用） */
const errorByokHint = ref(false);

function dismissError() {
  errorMessage.value = null;
  errorByokHint.value = false;
}
const keyword = ref(parseSearchQuery(route.query.q));
/** 筛选：`all` / `needs-me` / `active` / `done`。 */
const filter = ref<FilterValue>(parseFilterQuery(route.query.filter));
/**
 * 首轮加载是否已完成（issue #77）：空态必须等第一轮请求回来再渲染。
 * `store.listLoading` 初始为 false，仅凭它会在首帧先闪一下「还没有任务」。
 */
const loaded = ref(false);

// 建任务草稿（2026-11-26 用户反馈：去导入文献再回来，填写内容全丢）
const formRef = ref<InstanceType<typeof TaskCreateForm> | null>(null);
const draftUserId = computed(() => auth.user?.id ?? null);

/** 有未提交草稿（本地或云端）时自动展开表单：跨页面或跨设备回来都应看到原内容 */
async function revealDraftIfAny() {
  if (showForm.value) return;
  const userId = auth.user?.id ?? null;
  if (hasTaskDraft(userId)) {
    showForm.value = true;
    return;
  }
  if (!userId) return;
  try {
    const cloud = await taskApi.getDraft();
    if (cloud && !showForm.value && !isDraftEmpty(fromCloudDraftPayload(cloud.payload ?? {}))) {
      showForm.value = true;
    }
  } catch {
    /* 云端草稿拉取失败不阻塞任务列表 */
  }
}

/**
 * 打开/收起新建表单，并在首次展开时加载知识库文档。
 *
 * 文档列表只用于「指定知识库文档（可选）」；加载失败不能让表单打不开，
 * 所以这里吞掉异常——用户仍可创建不使用知识库文档的任务。
 */
function toggleCreateForm() {
  showForm.value = !showForm.value;
  if (showForm.value && knowledge.documents.length === 0 && !knowledge.loading) {
    void knowledge.loadAll().catch(() => {
      /* 文档列表加载失败不阻塞任务创建，错误由知识库页自行提示 */
    });
  }
}

onMounted(() => {
  void refresh(parsePageQuery(route.query.page));
  // 从开题衍生、全局入口或知识库/引用库带源跳转时自动展开表单并加载知识库文档
  if (shouldAutoOpenCreate.value) {
    showForm.value = true;
    if (knowledge.documents.length === 0 && !knowledge.loading) {
      void knowledge.loadAll().catch(() => {
        /* 文档列表加载失败不阻塞开题报告/带源任务创建 */
      });
    }
  }
  void revealDraftIfAny();
});

watch(shouldAutoOpenCreate, (open) => {
  if (open && !showForm.value) {
    showForm.value = true;
    if (knowledge.documents.length === 0 && !knowledge.loading) {
      void knowledge.loadAll().catch(() => undefined);
    }
  }
});

// 登录态可能晚于首屏就绪（缓存用户/会话校验）：用户就绪后再检查一次草稿
watch(
  () => auth.user?.id ?? null,
  () => void revealDraftIfAny(),
);

/** 视图筛选值 → 后端状态分组（写法不同：needs-me vs needs_me）。 */
const GROUP_MAP: Record<FilterValue, TaskStatusGroup> = {
  all: "all",
  "needs-me": "needs_me",
  active: "active",
  done: "done",
  ended: "ended",
};

/**
 * 拉取某一页 + 同步统计。
 *
 * 筛选与搜索都走服务端：分页之后本地筛选只能筛当前 20 条，
 * 「待我确认」会漏掉第 2 页之后的待办，搜索也搜不到。
 */
async function refresh(page = 1, query = keyword.value) {
  errorMessage.value = null;
  try {
    // 列表与分组计数独立容错：计数偶发失败不应吞掉已拉回的任务列表
    const [listResult] = await Promise.allSettled([
      store.loadList(page, { group: GROUP_MAP[filter.value], query }),
      store.loadCounts(query),
    ]);
    if (listResult.status === "rejected") {
      errorMessage.value = (listResult.reason as Error)?.message || t("tasks.list.loadError");
    }
  } finally {
    loaded.value = true;
  }
}

/** 同步当前筛选/关键词/页码/视图至 URL query，确保从详情页后退完整保留上下文（#142 #4）。 */
function syncListQuery(page: number) {
  const nextQuery: Record<string, string> = {};
  for (const [k, v] of Object.entries(route.query)) {
    if (k === "filter" || k === "q" || k === "page" || k === "view") continue;
    if (typeof v === "string") nextQuery[k] = v;
  }
  if (filter.value !== "all") nextQuery.filter = filter.value;
  const trimmedQ = keyword.value.trim();
  if (trimmedQ) nextQuery.q = trimmedQ;
  if (page > 1) nextQuery.page = String(page);
  if (viewMode.value !== "list") nextQuery.view = viewMode.value;

  const currentKeys = Object.keys(route.query).filter((k) => route.query[k] !== undefined);
  const nextKeys = Object.keys(nextQuery);
  const changed =
    currentKeys.length !== nextKeys.length ||
    nextKeys.some((k) => String(route.query[k] ?? "") !== nextQuery[k]);
  if (changed) {
    void router.replace({ query: nextQuery });
  }
}

// 切筛选：回到第 1 页并保留当前搜索词
watch(filter, () => {
  syncListQuery(1);
  void refresh(1);
});

watch(viewMode, () => {
  syncListQuery(store.listPage || 1);
});

// 搜索防抖：非空输入防抖避免慢网乱序；清空时立即恢复完整列表（Issue #57）
// searchPending 标记防抖窗口内暂不做客户端二次过滤，消除 300ms 内先闪「无匹配」的假空态（#146）
const searchPending = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(keyword, (value) => {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  if (!value.trim()) {
    searchPending.value = false;
    syncListQuery(1);
    void refresh(1, "");
    return;
  }
  searchPending.value = true;
  searchTimer = setTimeout(() => {
    searchPending.value = false;
    syncListQuery(1);
    void refresh(1, value);
  }, 300);
});
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

function onPageChange(nextPage: number) {
  syncListQuery(nextPage);
  void refresh(nextPage);
}

const totalPages = computed(() => Math.max(1, Math.ceil(store.listTotal / store.PAGE_SIZE)));

async function handleCreate(payload: TaskCreate) {
  submitting.value = true;
  errorMessage.value = null;
  errorByokHint.value = false;
  try {
    const created = await store.create(payload);
    trackEvent("task_created", { is_demo: Boolean(payload.is_demo) });
    auth.dismissWelcome();
    // 提交成功即清草稿：下次新建不应回填已提交的内容
    formRef.value?.clearDraft();
    showForm.value = false;
    await router.push({ name: "task-detail", params: { taskId: created.task_id } });
  } catch (error) {
    // Issue #165：额度耗尽 / 平台模型不可用时给出「下一步能做什么」，而不是只甩后端报错。
    const hint = describeTaskCreateError(error);
    errorMessage.value = hint.message;
    errorByokHint.value = hint.suggestByok;
  } finally {
    submitting.value = false;
  }
}

async function handleRunDemoTask() {
  if (demoRunning.value || submitting.value) return;
  demoRunning.value = true;
  errorMessage.value = null;
  trackEvent("demo_task_clicked");
  try {
    const created = await store.create({
      topic: t("tasks.list.demoTopic"),
      keywords: ["retrieval-augmented generation", "citation grounding", "literature review"],
      workflow_preset: "literature_review",
      max_documents: 5,
      offline_dataset: true,
      verify_references: false,
      is_demo: true,
      output_language: isEn.value ? "en" : "zh",
      citation_style: isEn.value ? "apa" : "gbt7714",
    });
    trackEvent("task_created", { is_demo: true });
    auth.dismissWelcome();
    await router.push({ name: "task-detail", params: { taskId: created.task_id } });
  } catch (error) {
    const hint = describeTaskCreateError(error);
    errorMessage.value = hint.message || t("tasks.list.demoFailed");
    errorByokHint.value = hint.suggestByok;
  } finally {
    demoRunning.value = false;
  }
}

function openTask(taskId: string) {
  void router.push({ name: "task-detail", params: { taskId } });
}

/**
 * 终态的中文标签（只给屏幕阅读器 / 页面内搜索用，视觉上不显示）。
 *
 * 为什么终态不显示徽标却仍要文字：
 * - 图标靠形状区分终态（✓/✕/⊖），视觉更干净，但读屏软件读不出 SVG 语义；
 * - 既有 E2E（m2-result-preview）按行文本含「已完成」来定位已完成任务。
 */
const KNOWN_TERMINAL = new Set(["completed", "failed", "cancelled"]);
function terminalLabel(status: string): string {
  return KNOWN_TERMINAL.has(status) ? t(`tasks.list.terminal.${status}`) : status;
}

// 终态文字恢复可见后，色调必须仍按语义区分；用完整类名查表，避免 Tailwind 扫描丢失。
const TERMINAL_TONE_CLASS: Record<string, string> = {
  completed: "bg-success/7 text-success",
  failed: "bg-destructive/7 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

function terminalToneClass(status: string): string {
  return TERMINAL_TONE_CLASS[status] ?? "bg-muted text-muted-foreground";
}

// ===== 时间线（beUI 风格，最近 8 个任务）=====

const KNOWN_TIMELINE_STATUS = new Set([
  "created",
  "planning",
  "waiting_approval",
  "running",
  "retrying",
  "paused",
  "reviewing",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
]);

/** 完整类名查表，避免 Tailwind 扫描丢失（同 TERMINAL_TONE_CLASS 的做法）。 */
const TIMELINE_TONE_CLASS: Record<string, string> = {
  running: "bg-primary/8 text-primary",
  planning: "bg-muted text-muted-foreground",
  created: "bg-muted text-muted-foreground",
  reviewing: "bg-primary/8 text-primary",
  waiting_approval: "bg-warning/12 text-warning",
  waiting_human: "bg-warning/12 text-warning",
  retrying: "bg-warning/12 text-warning",
  paused: "bg-muted text-muted-foreground",
  completed: "bg-success/10 text-success",
  failed: "bg-destructive/10 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

function timelineStatusLabel(status: string): string {
  return KNOWN_TIMELINE_STATUS.has(status) ? t(`tasks.list.timelineStatus.${status}`) : status;
}

function timelineToneClass(status: string): string {
  return TIMELINE_TONE_CLASS[status] ?? "bg-muted text-muted-foreground";
}

function timelineBarClass(status: TaskStatus): string {
  if (status === "completed") return "bg-success";
  if (status === "failed") return "bg-destructive";
  if (needsUserAction(status)) return "bg-warning";
  if (isTerminal(status)) return "bg-muted-foreground/40";
  return "bg-primary";
}

function timelineTask(id: string): TaskSummary | undefined {
  return store.items.find((task) => task.task_id === id);
}

/** 最近 8 个任务，按创建时间升序铺进时间线（左旧右新）。 */
const timelineTasks = computed(() =>
  store.items
    .filter((task) => task.created_at)
    .slice()
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))
    .slice(-8),
);

// ===== 汇总统计 =====

/** 顶部数字来自服务端全量统计，不是当前页条数。 */
const counts = computed(() => store.counts);

// 四个分组必须覆盖全部状态：全部 == 待我处理 + 进行中 + 已完成 + 失败/取消。
// 「失败/取消」单独成组，否则总数与分组之和永远差一截、且这些任务无法筛出（Issue #188）。
const filters = computed(() => [
  {
    value: "all" as const,
    label: t("tasks.list.filters.all.label"),
    key: "all" as const,
    statTestid: "stat-total",
    hint: t("tasks.list.filters.all.hint"),
  },
  {
    value: "needs-me" as const,
    label: t("tasks.list.filters.needsMe.label"),
    key: "needs_me" as const,
    statTestid: "stat-needs-me",
    hint: t("tasks.list.filters.needsMe.hint"),
  },
  {
    value: "active" as const,
    label: t("tasks.list.filters.active.label"),
    key: "active" as const,
    statTestid: "stat-active",
    hint: t("tasks.list.filters.active.hint"),
  },
  {
    value: "done" as const,
    label: t("tasks.list.filters.done.label"),
    key: "done" as const,
    statTestid: "stat-done",
    hint: t("tasks.list.filters.done.hint"),
  },
  {
    value: "ended" as const,
    label: t("tasks.list.filters.ended.label"),
    key: "ended" as const,
    statTestid: "stat-ended",
    hint: t("tasks.list.filters.ended.hint"),
  },
]);

// ===== 筛选 + 搜索 =====

const visibleTasks = computed<TaskSummary[]>(() => {
  const text = searchPending.value ? "" : keyword.value.trim().toLowerCase();
  return store.items.filter((task) => {
    if (filter.value === "needs-me" && !needsUserAction(task.status)) {
      return false;
    }
    if (filter.value === "active" && !isActive(task.status)) {
      return false;
    }
    if (filter.value === "done" && task.status !== "completed") {
      return false;
    }
    if (filter.value === "ended" && !isEnded(task.status)) {
      return false;
    }
    // 搜索匹配整条标题（含被拆到次级标记里的后缀），用户按哪种都能搜到
    if (text && !task.title.toLowerCase().includes(text)) {
      return false;
    }
    return true;
  });
});

/** 是否处于「筛选/搜索后无结果」——区别于「真的一个任务都没有」。 */
const isFiltered = computed(() => filter.value !== "all" || keyword.value.trim().length > 0);

// 每行标题拆成两级（用户已确认的拆分方案）
const rows = computed(() =>
  visibleTasks.value.map((task) => ({ task, ...splitTaskTitle(task.title) })),
);
const showSkeleton = useDelayedLoading(() => store.listLoading && !rows.value.length);

// ===== 列表键盘流（/ 搜、N 新建、J/K 移动、Enter 打开，#143）=====
useSearchShortcut('[data-test="task-search"]');
const focusedTaskIndex = ref(-1);

watch(
  () => rows.value.map((r) => r.task.task_id).join(","),
  () => {
    focusedTaskIndex.value = -1;
  },
);

function isListTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable;
}

function onTaskListKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isListTypingTarget(event.target) || hasActiveOverlays()) return;

  if (event.key === "n" || event.key === "N") {
    event.preventDefault();
    if (!showForm.value) {
      toggleCreateForm();
    }
    void nextTick(() => {
      document.querySelector<HTMLInputElement>('[data-test="topic"]')?.focus?.();
    });
    return;
  }

  const total = rows.value.length;
  if (total === 0) return;

  if (event.key === "j" || event.key === "J" || event.key === "ArrowDown") {
    event.preventDefault();
    focusedTaskIndex.value = Math.min(total - 1, Math.max(0, focusedTaskIndex.value + 1));
    void nextTick(() => {
      const id = rows.value[focusedTaskIndex.value]?.task.task_id;
      if (id) {
        document.querySelector(`[data-test="task-row-${id}"]`)?.scrollIntoView?.({ block: "nearest" });
      }
    });
    return;
  }

  if (event.key === "k" || event.key === "K" || event.key === "ArrowUp") {
    event.preventDefault();
    focusedTaskIndex.value =
      focusedTaskIndex.value <= 0 ? 0 : Math.max(0, focusedTaskIndex.value - 1);
    void nextTick(() => {
      const id = rows.value[focusedTaskIndex.value]?.task.task_id;
      if (id) {
        document.querySelector(`[data-test="task-row-${id}"]`)?.scrollIntoView?.({ block: "nearest" });
      }
    });
    return;
  }

  if (event.key === "Enter" && focusedTaskIndex.value >= 0) {
    const targetRow = rows.value[focusedTaskIndex.value];
    if (targetRow) {
      event.preventDefault();
      openTask(targetRow.task.task_id);
    }
  }
}

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onTaskListKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onTaskListKeydown);
  }
});
</script>

<template>
  <section>
    <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h1 class="text-lg font-semibold tracking-tight text-foreground">{{ t("tasks.list.title") }}</h1>
        <p class="mt-0.5 text-xs text-muted-foreground">{{ t("tasks.list.queueSubtitle") }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div
          v-if="timelineTasks.length && store.listPage === 1"
          class="inline-flex rounded-md border border-border bg-muted/60 p-0.5"
          role="group"
          :aria-label="t('tasks.list.viewSwitchAria')"
        >
          <button
            type="button"
            data-test="view-mode-list"
            :aria-pressed="viewMode === 'list'"
            class="inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium transition-colors"
            :class="
              viewMode === 'list'
                ? 'bg-background text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="viewMode = 'list'"
          >
            <List :size="13" aria-hidden="true" />
            <span>{{ t("tasks.list.viewList") }}</span>
          </button>
          <button
            type="button"
            data-test="view-mode-timeline"
            :aria-pressed="viewMode === 'timeline'"
            class="inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium transition-colors"
            :class="
              viewMode === 'timeline'
                ? 'bg-background text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="viewMode = 'timeline'"
          >
            <Clock :size="13" aria-hidden="true" />
            <span>{{ t("tasks.list.viewTimeline") }}</span>
          </button>
        </div>
        <Button size="sm" data-test="new-task" @click="toggleCreateForm">
          <Plus :size="14" aria-hidden="true" />
          <span>{{ t("tasks.list.newTask") }}</span>
        </Button>
      </div>
    </header>

    <ErrorBanner v-if="!showForm" :message="errorMessage" @dismiss="dismissError" />

    <!-- 新用户首次建号欢迎引导条（Issue #61 P1-4） -->
    <div
      v-if="auth.justRegistered"
      data-test="welcome-onboarding-banner"
      class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/25 bg-primary/[0.05] px-4 py-3 text-xs"
    >
      <div class="min-w-0 space-y-0.5">
        <p class="font-semibold text-foreground">
          {{ t("tasks.list.welcomeTitle") }}
        </p>
        <p class="text-muted-foreground">
          {{ t("tasks.list.welcomeDesc") }}
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <Button
          v-if="!store.items.length"
          size="sm"
          variant="outline"
          data-test="welcome-run-demo"
          :disabled="demoRunning"
          @click="handleRunDemoTask"
        >
          <Sparkles :size="13" aria-hidden="true" />
          <span>{{ demoRunning ? t("tasks.list.welcomeStartingDemo") : t("tasks.list.welcomeRunDemo") }}</span>
        </Button>
        <button
          type="button"
          data-test="welcome-dismiss"
          :aria-label="t('tasks.list.welcomeDismissAria')"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          @click="auth.dismissWelcome()"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </div>

    <MotionDialog
      v-model:open="showForm"
      :title="t('tasks.create.dialogTitle')"
      initial-focus='[data-test="topic"]'
      backdrop-class="bg-black/60 p-3 backdrop-blur-[2px] sm:p-6"
      class="max-w-[680px] overflow-hidden rounded-2xl border border-border-strong/90 bg-card p-0 shadow-raised dark:border-white/[0.11] dark:bg-[#12151C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_28px_70px_-14px_rgba(0,0,0,0.85)]"
      :panel-attrs="{ 'data-test': 'task-create-dialog' }"
    >
      <TaskCreateForm
        ref="formRef"
        :pending="submitting"
        :error="errorMessage"
        :show-byok-hint="errorByokHint"
        :documents="knowledge.documents"
        :draft-user-id="draftUserId"
        :initial-preset="derivedPreset"
        :initial-source-task-id="derivedSourceTaskId"
        :initial-topic="derivedTopic"
        :initial-idea-summary="derivedIdeaSummary"
        :initial-document-ids="derivedDocIds"
        :initial-use-reference-library="derivedSource === 'library'"
        @submit="handleCreate"
        @cancel="showForm = false"
        @dismiss-error="dismissError"
      />
    </MotionDialog>

    <!-- 可选时间线视图（默认收起，切换到时间线模式时展示） -->
    <div
      v-if="viewMode === 'timeline' && timelineTasks.length && store.listPage === 1"
      class="mb-5 rounded-lg border border-border bg-card p-2"
    >
      <p class="px-3 pt-1 pb-1 text-xs text-muted-foreground">
        {{ t("tasks.list.timelineSummary", { count: timelineTasks.length }) }}
      </p>
      <BeTimeline
        :events="
          timelineTasks.map((task) => ({
            id: task.task_id,
            date: task.created_at as string,
            title: task.title,
          }))
        "
        :height="400"
        :item-width="320"
        :aria-label="t('tasks.list.timelineAria')"
        @activate="openTask"
      >
        <template #media="{ event }">
          <div
            v-if="timelineTask(event.id)"
            class="flex h-full w-full flex-col justify-between p-3"
            :class="timelineToneClass(timelineTask(event.id)!.status)"
          >
            <div class="flex items-center justify-between text-xs font-medium">
              <span>{{ timelineStatusLabel(timelineTask(event.id)!.status) }}</span>
              <span class="tabular-nums">
                {{ taskProgress(timelineTask(event.id)!.status) }}%
              </span>
            </div>
            <div>
              <p class="text-[11px] font-medium tracking-wide uppercase opacity-80">{{ t("tasks.list.timelineCardType") }}</p>
              <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-foreground/10">
                <div
                  class="h-full w-full origin-left rounded-full"
                  :class="timelineBarClass(timelineTask(event.id)!.status)"
                  :style="{
                    transform: `scaleX(${taskProgress(timelineTask(event.id)!.status) / 100})`,
                  }"
                />
              </div>
            </div>
          </div>
        </template>
        <template #meta="{ event }">
          <span>{{ formatDateTime(timelineTask(event.id)?.updated_at) }}</span>
        </template>
      </BeTimeline>
    </div>

    <!-- 唯一单排工具栏：状态筛选（含计数）+ 待我处理快捷提示 + 搜索。
         issue #77：工具栏与数据量解耦——空列表 / 空筛选结果时也必须保留，
         否则用户失去「换关键词、切回全部」的入口（此前整条工具栏会被 v-if 卸载）。 -->
    <div
      data-test="task-toolbar"
      class="mb-4 flex flex-wrap items-center gap-2"
    >
      <div class="flex flex-wrap gap-1" role="group" :aria-label="t('tasks.list.filterAria')">
        <button
          v-for="option in filters"
          :key="option.value"
          type="button"
          :data-test="`filter-${option.value}`"
          :title="option.hint"
          :aria-pressed="filter === option.value"
          :class="[
            'relative shrink-0 px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors after:absolute after:right-0 after:-bottom-1 after:left-0 after:h-0.5 after:rounded-full',
            filter === option.value
              ? 'text-foreground after:bg-primary'
              : 'text-muted-foreground after:bg-transparent hover:text-foreground',
          ]"
          @click="filter = option.value"
        >
          {{ option.label }}
          <span :data-test="option.statTestid" class="ml-1 tabular-nums opacity-70">{{
            counts[option.key]
          }}</span>
        </button>
      </div>

      <div class="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full">
        <button
          type="button"
          data-test="attention-needs-me"
          class="inline-flex shrink-0 items-center gap-2 rounded-md border px-2.5 py-1 text-xs whitespace-nowrap transition-colors"
          :class="
            counts.needs_me > 0
              ? 'border-warning/35 bg-warning/10 text-warning hover:bg-warning/15'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          "
          :aria-pressed="filter === 'needs-me'"
          @click="filter = filter === 'needs-me' ? 'all' : 'needs-me'"
        >
          <span class="font-medium">
            {{
              counts.needs_me > 0
                ? t("tasks.list.attentionPending", { count: counts.needs_me })
                : t("tasks.list.attentionNone")
            }}
          </span>
          <span v-if="counts.needs_me > 0" class="opacity-80">
            {{ filter === "needs-me" ? t("tasks.list.attentionViewAll") : t("tasks.list.attentionView") }} →
          </span>
        </button>

        <div class="relative w-full sm:w-56">
          <Search
            :size="14"
            class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            v-model="keyword"
            data-test="task-search"
            type="search"
            :placeholder="t('tasks.list.searchInputPlaceholder')"
            :aria-label="t('tasks.list.searchAria')"
            class="h-8 pl-8 text-xs"
          />
        </div>
      </div>
    </div>

    <!-- 骨架屏：首轮请求未回前立即占位，避免闪现空态（issue #77） -->
    <div
      v-if="showSkeleton"
      data-test="task-list-skeleton"
      class="space-y-2 rounded-lg border border-border bg-card p-3"
      aria-busy="true"
    >
      <div
        v-for="row in 4"
        :key="row"
        class="flex items-center justify-between gap-3 border-b border-border/60 py-2 last:border-b-0"
      >
        <div class="h-4 w-2/5 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
        <div class="h-4 w-20 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
        <div class="h-4 w-28 animate-pulse rounded bg-muted/60 max-lg:hidden motion-reduce:animate-none" />
      </div>
    </div>

    <!-- 真·空态（区别于筛选无结果；RECHECK-B3 加 !loading && !showSkeleton 守卫） -->
    <EmptyState
      v-else-if="loaded && !store.listLoading && !showSkeleton && !store.items.length && !isFiltered"
      testid="empty-state"
      :title="t('tasks.list.emptyStateTitle')"
      :description="t('tasks.list.emptyStateDesc')"
    >
      <template #icon>
        <Sparkles class="mb-1 size-6 text-primary" aria-hidden="true" />
      </template>
      <div class="mt-1 flex flex-wrap items-center justify-center gap-2">
        <Button
          size="sm"
          data-test="run-demo-task"
          :disabled="demoRunning"
          @click="handleRunDemoTask"
        >
          <Loader2
            v-if="demoRunning"
            class="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <Sparkles v-else :size="14" aria-hidden="true" />
          <span>{{ demoRunning ? t("tasks.list.welcomeStartingDemo") : t("tasks.list.runDemoFull") }}</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-test="empty-new-task"
          @click="toggleCreateForm"
        >
          <Plus :size="14" aria-hidden="true" />
          <span>{{ t("tasks.list.emptyNewTask") }}</span>
        </Button>
      </div>
    </EmptyState>

    <!-- 筛选/搜索无结果：给出「怎么回到有结果」的引导，加载中不闪假空态（Issue #94） -->
    <div
      v-else-if="loaded && !store.listLoading && !searchPending && !rows.length"
      data-test="filtered-empty"
      class="rounded-lg border border-border bg-card px-4 py-10 text-center"
    >
      <p class="text-sm font-medium">{{ t("tasks.list.filteredEmptyTitle") }}</p>
      <p class="mt-1 text-xs text-muted-foreground">
        {{
          filter === "needs-me"
            ? t("tasks.list.filteredEmptyNeedsMe")
            : t("tasks.list.filteredEmptyDefault")
        }}
      </p>
      <Button
        variant="outline"
        size="sm"
        class="mt-3"
        data-test="reset-filters"
        @click="
          filter = 'all';
          keyword = '';
        "
      >
        {{ t("tasks.list.resetFilters") }}
      </Button>
    </div>

    <div
      v-else-if="!(viewMode === 'timeline' && timelineTasks.length && store.listPage === 1)"
      class="overflow-hidden rounded-lg border border-border bg-card"
    >
      <!-- 桌面：Linear 高密度表格。窄屏：卡片式 -->
      <table class="w-full border-collapse text-[13px] max-md:block">
        <thead class="max-md:hidden">
          <tr class="border-b border-border bg-muted/35 text-left">
            <th scope="col" class="px-3 py-1.5 text-[11px] font-medium text-muted-foreground">{{ t("tasks.list.columns.title") }}</th>
            <th scope="col" class="w-28 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
              {{ t("tasks.list.columns.status") }}
            </th>
            <th
              scope="col"
              class="w-36 px-3 py-1.5 text-[11px] font-medium text-muted-foreground max-lg:hidden"
            >
              {{ t("tasks.list.columns.updatedAt") }}
            </th>
            <th scope="col" class="w-16 px-2 py-1.5">
              <span class="sr-only">{{ t("tasks.list.columns.enter") }}</span>
            </th>
          </tr>
        </thead>
        <tbody class="max-md:block">
          <tr
            v-for="(row, rowIndex) in rows"
            :key="row.task.task_id"
            :data-test="`task-row-${row.task.task_id}`"
            :data-kb-focused="focusedTaskIndex === rowIndex ? 'true' : undefined"
            :class="[
              'group cursor-pointer border-y-0 border-r-0 border-b border-l-2 border-border last:border-b-0 hover:bg-muted/40 focus-within:bg-muted/40 max-md:block max-md:px-3 max-md:py-2.5',
              needsUserAction(row.task.status)
                ? 'border-l-warning bg-warning/5'
                : 'border-l-transparent',
              focusedTaskIndex === rowIndex ? 'bg-accent/50 ring-1 ring-inset ring-primary/40' : '',
            ]"
            @click="openTask(row.task.task_id)"
          >
            <!-- 标题：主题（主）+ 括号标记（次，灰字小号） -->
            <td
              class="px-3 py-2.5 max-md:block max-md:px-0 max-md:pt-0 max-md:pb-1"
              :data-label="t('tasks.list.columns.title')"
            >
              <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span
                  data-test="task-title-main"
                  class="font-medium text-foreground"
                  :title="row.task.title"
                >
                  {{ row.main }}
                </span>
                <span
                  v-if="row.meta"
                  data-test="task-title-meta"
                  class="text-xs whitespace-nowrap text-muted-foreground"
                >
                  {{ row.meta }}
                </span>
              </div>
            </td>

            <!-- 状态：终态用形状图标 + 可见文字，长列表里不必只靠颜色猜测。
                 文字同时服务读屏、页面搜索与既有 E2E（m2-result-preview）。 -->
            <td
              class="px-3 py-2.5 max-md:flex max-md:items-center max-md:justify-between max-md:gap-3 max-md:px-0 max-md:py-1"
            >
              <span class="hidden text-xs text-muted-foreground max-md:inline">{{ t("tasks.list.columns.status") }}</span>
              <span class="inline-flex items-center gap-1.5">
                <span
                  v-if="isTerminal(row.task.status)"
                  :class="[
                    'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs',
                    terminalToneClass(row.task.status),
                  ]"
                >
                  <TaskStatusIcon :status="row.task.status" />
                  <span data-test="terminal-status-label">{{ terminalLabel(row.task.status) }}</span>
                </span>
                <template v-else>
                  <TaskStatusIcon :status="row.task.status" />
                  <StatusBadge :status="row.task.status" />
                </template>
              </span>
            </td>

            <td
              class="px-3 py-2.5 text-xs text-muted-foreground max-lg:hidden"
              :data-label="t('tasks.list.columns.updatedAt')"
            >
              {{ formatDateTime(row.task.updated_at ?? row.task.created_at) }}
            </td>

            <!-- 行尾箭头：替代 20 个重复的「打开」按钮的外观。
                 进行中的任务额外显示细进度条——此时百分比才真的有意义。 -->
            <td class="px-2 py-2.5 max-md:block max-md:px-0 max-md:pt-1">
              <div class="flex items-center justify-end gap-2">
                <div
                  v-if="isActive(row.task.status)"
                  class="h-1 w-12 overflow-hidden rounded-full bg-secondary"
                  role="progressbar"
                  :aria-valuenow="taskProgress(row.task.status)"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :title="`${taskProgress(row.task.status)}%`"
                >
                  <div
                    class="h-full w-full origin-left rounded-full bg-primary transition-transform duration-300 motion-reduce:transition-none"
                    :style="{ transform: `scaleX(${taskProgress(row.task.status) / 100})` }"
                  />
                </div>
                <!-- 真正的按钮语义放这里：
                     E2E 用 `getByRole("button", { name: "打开" })` 定位（m2 系列的
                     既有契约），所以必须保留一个可访问名称是「打开」的按钮。
                     行本身可点，但**不再**是 role=button —— 否则同一行会出现
                     两个 button 角色，`getByRole` 命中多个导致测试二义性失败。 -->
                <button
                  type="button"
                  class="inline-flex size-10 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground group-hover:text-foreground"
                  :aria-label="t('tasks.list.openBtn')"
                  :title="t('tasks.list.openTitle', { title: row.task.title })"
                  @click.stop="openTask(row.task.task_id)"
                >
                  <ChevronRight :size="15" aria-hidden="true" />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 分页：后端默认只回 20 条；空态与加载态不展示旧页脚/分页（Issue #94） -->
    <div
      v-if="!store.listLoading && rows.length > 0 && store.listTotal > store.PAGE_SIZE"
      class="mt-4 flex flex-wrap items-center justify-between gap-2"
    >
      <span class="text-xs text-muted-foreground" data-test="task-page-summary">
        {{
          t("tasks.list.pageSummary", {
            total: store.listTotal,
            page: store.listPage,
            pages: totalPages,
          })
        }}
      </span>
      <Pagination
        :model-value="store.listPage"
        :total-pages="totalPages"
        :aria-label="t('tasks.list.paginationAria')"
        @update:model-value="onPageChange"
      />
    </div>
  </section>
</template>
