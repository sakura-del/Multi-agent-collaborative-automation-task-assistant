<script setup lang="ts">
import BeTraceWaterfall, { type TraceSpan } from "@/components/motion/BeTraceWaterfall.vue";
import { type AgentPlanStep } from "@/components/motion/BeAgentPlan.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { CheckCircle2, Clock, ListFilter, MessageSquare, X } from "lucide-vue-next";
import { useReducedMotion } from "motion-v";

import BeTimeline from "@/components/motion/BeTimeline.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import AnnotationPanel from "@/components/collaboration/AnnotationPanel.vue";
import NodeDetail from "@/components/tasks/NodeDetail.vue";
import PlanPanel from "@/components/tasks/PlanPanel.vue";
import TaskAgentProgressStrip, { type DetailTabKey } from "@/components/tasks/TaskAgentProgressStrip.vue";
import TaskCorpusPanel from "@/components/tasks/TaskCorpusPanel.vue";
import TaskDag from "@/components/tasks/TaskDag.vue";
import TaskEvidenceViewer from "@/components/tasks/TaskEvidenceViewer.vue";
import TaskLog from "@/components/tasks/TaskLog.vue";
import TaskPrismaFunnelCard from "@/components/tasks/TaskPrismaFunnelCard.vue";
import TaskRefreshPanel from "@/components/tasks/TaskRefreshPanel.vue";
import TaskResult, { type InlineEvidencePayload } from "@/components/tasks/TaskResult.vue";
import { Button } from "@/components/ui/button";
import { MotionDrawer } from "@/components/ui/drawer";
import { registerCommands } from "@/composables/useCommandRegistry";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { toastInfo } from "@/lib/toast";
import { listAnnotations } from "@/api/collaboration";
import { listScreeningRecords } from "@/api/screening";
import { useAuthStore } from "@/stores/auth";
import { useTaskStore } from "@/stores/tasks";
import type { Annotation, PlanNode, SubtaskStatus, TaskControl, TaskEvent } from "@/api/types";
import { canApprovePlan, formatDateTime, needsUserAction } from "@/utils/task-status";
import { adviceForWaitingReason, latestWaitingReason } from "@/utils/waiting-reason";
import { TASK_EVENT_LABELS, enumLabel } from "@/utils/enum-labels";

/**
 * 界面 5-2：任务详情 · 多智能体合成、句级核验、交互式 PRISMA 与 PDF 原文溯源工作台。
 *
 * 采用「左三层空间 Bento 晶舱 + 右通高原文证据阅读器」黄金双栏栅格，
 * 100% 保留路由 query 驱动页签、规划确认与重规划、DAG/瀑布图联动、批注抽屉与上下文命令。
 */
const props = defineProps<{ taskId: string }>();

const store = useTaskStore();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const currentUserId = computed(() => auth.user?.id ?? undefined);

const TABS = ["plan", "execution", "logs", "result"] as const;
type TabKey = DetailTabKey;

const pending = ref(false);
const pendingCommand = ref<TaskControl["command"] | null>(null);
const errorMessage = ref<string | null>(null);
const loadFailed = ref(false);
const conflictMessage = ref<string | null>(null);
const selectedNodeId = ref<string | null>(null);
const annotationOpen = ref(false);
const tabGroupId = useId();
const reduced = useReducedMotion();
const showSkeleton = useDelayedLoading(() => store.detailLoading && !store.snapshot);

// ===== 桌面 xl 视口感知：xl 下启用右列常驻原文证据阅读器并关闭重复抽屉 =====
const isDesktopXl = ref(typeof window !== "undefined" ? window.innerWidth >= 1280 : false);
let xlQueryList: MediaQueryList | null = null;

function syncDesktopXl() {
  if (typeof window === "undefined") return;
  isDesktopXl.value = xlQueryList ? xlQueryList.matches : window.innerWidth >= 1280;
}

const taskResultRef = ref<InstanceType<typeof TaskResult> | null>(null);
const inlineEvidence = ref<InlineEvidencePayload>({
  index: null,
  entry: null,
  claims: [],
  title: null,
  subtitle: null,
  availableIndices: [],
  locateIndex: null,
});

function handleEvidenceChange(payload: InlineEvidencePayload) {
  inlineEvidence.value = payload;
}

function handleViewerSelectCitation(index: number) {
  taskResultRef.value?.selectCitation(index);
}

function handleViewerLocateInPaper(index: number) {
  void taskResultRef.value?.locateInPaper(index);
}

// ===== WS 连接微指示器状态机 =====
const showRecovered = ref(false);
let recoverTimer: ReturnType<typeof setTimeout> | null = null;

function clearRecoverTimer() {
  if (recoverTimer !== null) {
    clearTimeout(recoverTimer);
    recoverTimer = null;
  }
}

watch(
  () => store.connectionState,
  (next, prev) => {
    clearRecoverTimer();
    if ((prev === "reconnecting" || prev === "polling") && next === "connected") {
      showRecovered.value = true;
      recoverTimer = setTimeout(() => {
        showRecovered.value = false;
        recoverTimer = null;
      }, 1500);
    } else {
      showRecovered.value = false;
    }
  },
);

// ===== 执行节点选中脉冲与窄屏定位 =====
const pulsingDetail = ref(false);
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

async function selectExecutionNode(nodeId: string) {
  selectedNodeId.value = nodeId;
  pulsingDetail.value = true;
  if (pulseTimer !== null) clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => {
    pulsingDetail.value = false;
    pulseTimer = null;
  }, 800);
  if (typeof window !== "undefined" && window.innerWidth < 1280) {
    await nextTick();
    const detailEl = document.querySelector('[data-test="node-detail"]') as HTMLElement | null;
    detailEl?.scrollIntoView?.({
      block: "nearest",
      behavior: reduced.value ? "auto" : "smooth",
    });
  }
}

const activeTab = computed<TabKey>(() => {
  const value = String(route.query.tab ?? "plan");
  return (TABS as readonly string[]).includes(value) ? (value as TabKey) : "plan";
});

const resultAvailable = computed(
  () =>
    Boolean(store.snapshot?.review_report) ||
    ["reviewing", "completed"].includes(store.snapshot?.status ?? ""),
);

const planTransientLoading = computed(() => {
  const status = store.snapshot?.status ?? "";
  return (
    !store.snapshot?.plan &&
    (store.detailLoading ||
      ["waiting_approval", "running", "reviewing"].includes(status))
  );
});

const needsAction = computed(() => needsUserAction(store.snapshot?.status ?? "created"));

const REPLANNABLE_STATUSES = new Set(["waiting_approval", "waiting_human", "failed"]);
const canReplan = computed(() => REPLANNABLE_STATUSES.has(store.snapshot?.status ?? ""));

const canApprove = computed(() =>
  canApprovePlan((store.snapshot?.status ?? "") as Parameters<typeof canApprovePlan>[0]),
);

const planSteps = computed<AgentPlanStep[]>(() => {
  const subtasks = store.snapshot?.subtasks ?? [];
  const byNode = new Map(subtasks.map((item) => [item.node_id, item]));
  return (store.snapshot?.plan?.nodes ?? []).map((node) => {
    const subtask = byNode.get(node.id);
    let status: AgentPlanStep["status"] = "pending";
    let durationMs: number | undefined;
    let error: string | undefined;
    if (subtask) {
      status =
        subtask.status === "completed"
          ? "completed"
          : subtask.status === "failed" || subtask.status === "waiting_human"
            ? "failed"
            : subtask.status === "running" || subtask.status === "validating"
              ? "running"
              : "pending";
      if (subtask.started_at && subtask.completed_at) {
        durationMs = Math.max(
          0,
          new Date(subtask.completed_at).getTime() - new Date(subtask.started_at).getTime(),
        );
      }
      error = subtask.error ?? undefined;
    } else if (store.snapshot?.status === "running") {
      status = node.dependencies.every((dep) => byNode.get(dep)?.status === "completed")
        ? "running"
        : "pending";
    }
    return {
      id: node.id,
      title: node.title,
      kind: node.type,
      status,
      durationMs,
      error,
    };
  });
});

const agentPlanStatus = computed<
  "ready" | "running" | "completed" | "failed" | "draft"
>(() => {
  const status = store.snapshot?.status ?? "";
  if (status === "waiting_approval") return "ready";
  if (status === "running" || status === "reviewing" || status === "planning") return "running";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "waiting_human") return "failed";
  return "draft";
});

const traceRunName = computed(
  () => `trace_${(store.snapshot?.task_id ?? "").slice(0, 8)}`,
);

const traceSpans = computed<TraceSpan[]>(() => {
  const subtasks = (store.snapshot?.subtasks ?? []).filter(
    (item) => item.started_at !== null,
  );
  if (!subtasks.length) return [];
  const startBase = Math.min(
    ...subtasks.map((item) => new Date(item.started_at as string).getTime()),
  );
  const kindByNode = new Map(
    (store.snapshot?.plan?.nodes ?? []).map((node) => [node.id, node.type]),
  );
  const now = Date.now();
  return subtasks.map((item) => {
    const startMs = new Date(item.started_at as string).getTime() - startBase;
    const endMs = item.completed_at
      ? new Date(item.completed_at).getTime()
      : now;
    const kind = kindByNode.get(item.node_id) ?? "extract";
    return {
      id: item.node_id,
      name: item.title,
      kind: kind === "search" ? "search" : kind === "validate" ? "validate" : "extract",
      startMs: Math.max(0, startMs),
      durationMs: Math.max(250, endMs - new Date(item.started_at as string).getTime()),
      status:
        item.status === "completed"
          ? "completed"
          : item.status === "failed"
            ? "failed"
            : "running",
      error: item.error ?? undefined,
    } satisfies TraceSpan;
  });
});

async function handleRetryStep(stepId: string) {
  if (pending.value) return;
  selectedNodeId.value = stepId;
  const ok = await handleControl({ command: "retry_node", node_id: stepId });
  if (ok) {
    pending.value = true;
    try {
      await refresh();
    } finally {
      pending.value = false;
    }
  }
}

function selectTab(tab: TabKey) {
  if (tab === "result" && !resultAvailable.value) {
    return;
  }
  void router.replace({ query: { ...route.query, tab } });
}

function onTablistKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const enabledTabs = TABS.filter((t) => !(t === "result" && !resultAvailable.value));
  if (!enabledTabs.length) return;
  const currentIdx = Math.max(0, enabledTabs.indexOf(activeTab.value));
  let nextIdx = -1;
  if (event.key === "ArrowRight") {
    nextIdx = (currentIdx + 1) % enabledTabs.length;
  } else if (event.key === "ArrowLeft") {
    nextIdx = (currentIdx - 1 + enabledTabs.length) % enabledTabs.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = enabledTabs.length - 1;
  }
  if (nextIdx < 0) return;
  event.preventDefault();
  const nextTab = enabledTabs[nextIdx]!;
  selectTab(nextTab);
  void nextTick(() => {
    document.querySelector<HTMLButtonElement>(`[data-test="tab-${nextTab}"]`)?.focus?.();
  });
}

const isPlanning = computed(() => store.snapshot?.status === "planning");

const planningProgress = computed<{ stage: string; message: string } | null>(() => {
  const events = store.events ?? [];
  const legacyStageMap: Record<string, string> = {
    planning_llm: "generating_plan",
    planning_repair: "repairing_plan",
    planning_retry: "retrying_upstream",
  };
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i];
    if (evt.event_type === "plan_progress") {
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      return {
        stage: typeof payload.stage === "string" ? payload.stage : "generating_plan",
        message: typeof payload.message === "string" ? payload.message : "正在生成规划…",
      };
    }
    if (evt.event_type === "stage_progress") {
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      const rawStage = typeof payload.stage === "string" ? payload.stage : "";
      if (rawStage in legacyStageMap) {
        return {
          stage: legacyStageMap[rawStage],
          message: typeof payload.message === "string" ? payload.message : "正在生成规划…",
        };
      }
    }
  }
  return null;
});

const planningStartedAt = computed(
  () => store.snapshot?.updated_at ?? store.snapshot?.created_at ?? null,
);

const statuses = computed<Record<string, SubtaskStatus>>(() => {
  const map: Record<string, SubtaskStatus> = {};
  for (const subtask of store.snapshot?.subtasks ?? []) {
    map[subtask.node_id] = subtask.status;
  }
  return map;
});

const selectedNode = computed<PlanNode | null>(
  () => store.snapshot?.plan?.nodes.find((node) => node.id === selectedNodeId.value) ?? null,
);

const selectedSubtask = computed(
  () => store.snapshot?.subtasks.find((subtask) => subtask.node_id === selectedNodeId.value) ?? null,
);

const firstProblemSubtask = computed(
  () =>
    (store.snapshot?.subtasks ?? []).find(
      (item) => item.status === "waiting_human" || item.status === "failed",
    ) ?? null,
);

const artifacts = computed(() => store.snapshot?.artifacts ?? []);

async function refresh() {
  errorMessage.value = null;
  loadFailed.value = false;
  try {
    await store.load(props.taskId);
  } catch (error) {
    errorMessage.value = (error as Error).message;
    if (!store.snapshot) {
      loadFailed.value = true;
    }
  }
}

async function handleApprove(version?: number) {
  pending.value = true;
  errorMessage.value = null;
  conflictMessage.value = null;
  try {
    await store.approve(props.taskId, version ?? store.snapshot?.plan_version ?? 1);
    await refresh();
    if (activeTab.value === "plan") {
      selectTab("execution");
    }
  } catch (error) {
    const message = (error as Error).message;
    if (/revision|版本|conflict|409/i.test(message)) {
      conflictMessage.value = `规划已被更新（${message}），已重新加载最新快照`;
      await refresh();
    } else {
      errorMessage.value = message;
    }
  } finally {
    pending.value = false;
  }
}

async function handleRegenerate(instructions?: string) {
  pending.value = true;
  errorMessage.value = null;
  try {
    const trimmed = typeof instructions === "string" ? instructions.trim() : "";
    await store.control(
      props.taskId,
      trimmed ? { command: "replan", input: { instructions: trimmed } } : { command: "replan" },
    );
    await refresh();
  } catch (error) {
    errorMessage.value = (error as Error).message;
  } finally {
    pending.value = false;
  }
}

async function handleControl(payload: TaskControl): Promise<boolean> {
  if (pending.value) return false;
  pending.value = true;
  pendingCommand.value = payload.command;
  errorMessage.value = null;
  try {
    await store.control(props.taskId, payload);
    return true;
  } catch (error) {
    errorMessage.value = (error as Error).message;
    return false;
  } finally {
    pending.value = false;
    pendingCommand.value = null;
  }
}

watch(
  () => [store.snapshot?.status, store.snapshot?.subtasks] as const,
  ([status, subtasks]) => {
    if (status !== "waiting_human" && status !== "failed") return;
    if (isCorpusCollection.value) return;
    const validIds = new Set((subtasks ?? []).map((item) => item.node_id));
    if (selectedNodeId.value && validIds.has(selectedNodeId.value)) return;
    if (firstProblemSubtask.value) {
      selectedNodeId.value = firstProblemSubtask.value.node_id;
    }
  },
  { immediate: true },
);

const justCompletedNotice = ref(false);

watch(
  () => store.snapshot?.status,
  (next, prev) => {
    if (prev && prev !== "completed" && next === "completed" && activeTab.value !== "result") {
      justCompletedNotice.value = true;
    }
  },
);

watch(activeTab, (tab) => {
  if (tab === "result") {
    justCompletedNotice.value = false;
  }
});

watch(
  () => props.taskId,
  () => {
    selectedNodeId.value = null;
    justCompletedNotice.value = false;
    inlineEvidence.value = {
      index: null,
      entry: null,
      claims: [],
      title: null,
      subtitle: null,
      availableIndices: [],
      locateIndex: null,
    };
    void refresh();
    void loadInspectorMeta(props.taskId);
  },
);

const queueNotice = computed(() => {
  const position = store.snapshot?.queue_position ?? null;
  if (!position || position < 1) return null;
  const wait = store.snapshot?.queue_estimated_wait_seconds ?? 0;
  return { position, waitText: wait > 0 ? `，预计等待约 ${formatQueueWait(wait)}` : "" };
});

function formatQueueWait(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} 秒`;
  return `${Math.max(1, Math.round(seconds / 60))} 分钟`;
}

const annotationStats = ref<{ total: number; unresolved: number } | null>(null);
const screeningStats = ref<{ pending: number; included: number; total: number } | null>(null);
let inspectorMetaReqId = 0;

async function loadInspectorMeta(targetTaskId: string) {
  const reqId = ++inspectorMetaReqId;
  const [annRes, scrRes] = await Promise.allSettled([
    listAnnotations(targetTaskId),
    listScreeningRecords(targetTaskId),
  ]);
  if (reqId !== inspectorMetaReqId) return;
  if (annRes.status === "fulfilled" && Array.isArray(annRes.value)) {
    const unresolved = annRes.value.filter((item) => !item.resolved_at).length;
    annotationStats.value = { total: annRes.value.length, unresolved };
  }
  if (scrRes.status === "fulfilled" && Array.isArray(scrRes.value)) {
    const records = scrRes.value;
    const pendingCount = records.filter((r) => r.current_verdict === null).length;
    const includedCount = records.filter(
      (r) => r.current_verdict === "include" || r.current_stage === "included",
    ).length;
    screeningStats.value = {
      pending: pendingCount,
      included: includedCount,
      total: records.length,
    };
  }
}

watch(annotationOpen, (open, prev) => {
  if (prev && !open) {
    void loadInspectorMeta(props.taskId);
  }
});

interface InspectorPrimaryCta {
  label: string;
  run: () => void;
}

const inspectorPrimaryCta = computed<InspectorPrimaryCta | null>(() => {
  const status = store.snapshot?.status ?? "";
  if (status === "waiting_approval" && store.snapshot?.plan) {
    return {
      label: activeTab.value === "plan" ? "确认规划并执行" : "去确认规划",
      run: () => {
        if (activeTab.value === "plan") {
          void handleApprove();
        } else {
          selectTab("plan");
        }
      },
    };
  }
  if (["running", "reviewing", "planning"].includes(status) && activeTab.value !== "execution") {
    return {
      label: "查看执行进度",
      run: () => selectTab("execution"),
    };
  }
  if (status === "completed" && resultAvailable.value && activeTab.value !== "result") {
    return {
      label: "查看最终综述",
      run: () => selectTab("result"),
    };
  }
  if ((status === "waiting_human" || status === "failed") && firstProblemSubtask.value) {
    const problemId = firstProblemSubtask.value.node_id;
    return {
      label: "定位受阻节点",
      run: () => {
        void selectExecutionNode(problemId);
        selectTab("execution");
      },
    };
  }
  return null;
});

function handleLocateAnnotation(_annotation: Annotation) {
  annotationOpen.value = false;
  if (resultAvailable.value) {
    selectTab("result");
    toastInfo("已跳转到最终综述，可对照对应章节内容修改");
  }
}

const waitingReason = computed(() => {
  const status = store.snapshot?.status ?? "";
  const fromEvents = latestWaitingReason(store.events, status);
  if (fromEvents) return fromEvents;
  if (status === "waiting_human") return store.snapshot?.waiting_reason ?? "";
  if (status === "failed") return store.snapshot?.error ?? "";
  return "";
});
const waitingAdvice = computed(() => adviceForWaitingReason(waitingReason.value));
const failedError = computed(() =>
  store.snapshot?.status === "failed" ? (store.snapshot.error ?? waitingReason.value) : "",
);

const isCorpusCollection = computed(
  () =>
    store.snapshot?.status === "waiting_human" &&
    (store.snapshot?.waiting_reason === "corpus_upload" || waitingReason.value === "corpus_upload"),
);

function onCorpusConfirmed() {
  void refresh();
}

const TIMELINE_EVENTS = 12;

const timelineEvents = computed(() =>
  store.events.slice(-TIMELINE_EVENTS).map((event) => ({
    id: String(event.event_id),
    date: event.occurred_at,
    title: enumLabel(TASK_EVENT_LABELS, event.event_type),
  })),
);

function eventById(id: string): TaskEvent | undefined {
  return store.events.find((event) => String(event.event_id) === id);
}

function eventLevel(event: TaskEvent | undefined): string {
  if (!event) return "info";
  const explicit = event.payload?.["level"];
  if (explicit) return String(explicit);
  if (/failed|error|exhausted/.test(event.event_type)) return "error";
  if (/retry|waiting_human|warning/.test(event.event_type)) return "warning";
  return "info";
}

const EVENT_LEVEL_LABEL: Record<string, string> = {
  info: "信息",
  warning: "警告",
  error: "错误",
};

const EVENT_TONE_CLASS: Record<string, string> = {
  info: "bg-slate-100 text-muted-foreground dark:bg-white/[0.06]",
  warning: "bg-warning/12 text-warning",
  error: "bg-destructive/10 text-destructive",
};

function eventToneClass(level: string): string {
  return EVENT_TONE_CLASS[level] ?? "bg-slate-100 text-muted-foreground dark:bg-white/[0.06]";
}

function scrollToLogEvent(id: string) {
  const row = document.querySelector(`[data-test="log-row-${id}"]`);
  if (!row) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
}

registerCommands(() => [
  {
    id: "task-tab-plan",
    group: "当前任务",
    label: "切换到「规划方案」页签",
    keywords: "plan 规划方案",
    run: () => selectTab("plan"),
  },
  {
    id: "task-tab-execution",
    group: "当前任务",
    label: "切换到「执行进度」页签",
    keywords: "execution dag 执行进度",
    run: () => selectTab("execution"),
  },
  {
    id: "task-tab-logs",
    group: "当前任务",
    label: "切换到「运行日志」页签",
    keywords: "logs 运行日志",
    run: () => selectTab("logs"),
  },
  ...(resultAvailable.value
    ? [
        {
          id: "task-tab-result",
          group: "当前任务",
          label: "切换到「最终综述」页签",
          keywords: "result 综述 结果",
          run: () => selectTab("result"),
        },
      ]
    : []),
  ...(canApprove.value && store.snapshot?.plan
    ? [
        {
          id: "task-approve-plan",
          group: "当前任务",
          label: "确认规划并开始执行",
          keywords: "approve 确认规划 执行",
          run: () => void handleApprove(),
        },
      ]
    : []),
  {
    id: "task-toggle-annotation",
    group: "当前任务",
    label: annotationOpen.value ? "收起导师批注" : "打开导师批注",
    keywords: "annotation 批注",
    icon: MessageSquare,
    run: () => {
      annotationOpen.value = !annotationOpen.value;
    },
  },
  {
    id: "task-goto-screening",
    group: "当前任务",
    label: "前往 PRISMA 筛选工作台",
    keywords: "prisma screening 筛选",
    icon: ListFilter,
    run: () => void router.push({ name: "task-screening", params: { taskId: props.taskId } }),
  },
]);

onMounted(() => {
  if (typeof window !== "undefined") {
    if (typeof window.matchMedia === "function") {
      xlQueryList = window.matchMedia("(min-width: 1280px)");
      xlQueryList.addEventListener?.("change", syncDesktopXl);
    }
    syncDesktopXl();
  }
  void refresh();
  void loadInspectorMeta(props.taskId);
  store.watch(props.taskId);
});

onBeforeUnmount(() => {
  if (xlQueryList) {
    xlQueryList.removeEventListener?.("change", syncDesktopXl);
    xlQueryList = null;
  }
  clearRecoverTimer();
  if (pulseTimer !== null) clearTimeout(pulseTimer);
  store.stopWatching();
});

const resultShowsInlineShare = computed(
  () =>
    activeTab.value === "result" &&
    Boolean(store.snapshot?.review_report) &&
    store.snapshot?.status === "completed",
);
</script>

<template>
  <section class="grid gap-4 xl:grid-cols-[minmax(0,1.28fr)_minmax(420px,0.92fr)] xl:items-stretch">
    <!-- 左列：多智能体进度舱 + 活动页签内容（综述正文/规划/DAG/日志）+ 交互式 PRISMA -->
    <div class="min-w-0 space-y-3">
      <!-- 排队进度（Issue #172） -->
      <div
        v-if="queueNotice"
        data-test="task-queue-banner"
        role="status"
        class="vp-glass-tray vp-command-hub-surface flex flex-wrap items-center gap-2 rounded-[16px] px-4 py-2.5 text-sm text-foreground"
      >
        <Clock
          :size="15"
          class="text-primary"
          :class="!reduced && 'animate-pulse motion-reduce:animate-none'"
          aria-hidden="true"
        />
        <span class="font-medium text-primary">已进入执行队列</span>
        <span class="text-muted-foreground">
          当前第 {{ queueNotice.position }} 位{{ queueNotice.waitText }}；执行 Worker 独立于 Web
          服务，重启不会丢失任务
        </span>
      </div>

      <!-- 运行态在本页跃迁完成时提示立即查看综述（#142 #4） -->
      <div
        v-if="justCompletedNotice && activeTab !== 'result'"
        data-test="task-completed-banner"
        role="status"
        class="vp-glass-tray vp-command-hub-surface flex flex-wrap items-center justify-between gap-2 rounded-[16px] px-4 py-2.5 text-sm text-foreground"
      >
        <span class="flex items-center gap-1.5 font-medium text-success">
          <CheckCircle2 :size="15" aria-hidden="true" />
          <span>综述已生成，可立即查看成稿与引用核验</span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-7 text-xs"
          data-test="task-completed-goto-result"
          @click="selectTab('result')"
        >
          立即查看结果 →
        </Button>
      </div>

      <!-- 需要用户行动时显式提示 -->
      <div
        v-if="needsAction"
        data-test="action-hint"
        class="vp-glass-tray vp-command-hub-surface flex flex-col gap-1.5 rounded-[16px] border-amber-400/45 px-4 py-3 text-sm"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-warning">
            {{
              store.snapshot?.status === "waiting_approval"
                ? "规划已生成，等你确认后开始执行"
                : "任务已暂停，等你介入"
            }}
          </span>
          <button
            v-if="activeTab !== 'plan' && canReplan"
            type="button"
            class="text-xs text-warning underline underline-offset-2"
            @click="selectTab('plan')"
          >
            {{ store.snapshot?.status === "waiting_approval" ? "去确认规划" : "去重新规划" }} →
          </button>
          <template v-if="store.snapshot?.status !== 'waiting_approval' && !isCorpusCollection && firstProblemSubtask">
            <span class="text-xs text-muted-foreground">
              受阻节点：{{ firstProblemSubtask.title }}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="h-7 text-xs"
              data-test="hint-retry-node"
              :disabled="pending"
              @click="handleRetryStep(firstProblemSubtask.node_id)"
            >
              重试节点
            </Button>
            <button
              type="button"
              data-test="hint-inspect-node"
              class="text-xs text-primary underline underline-offset-2"
              @click="selectExecutionNode(firstProblemSubtask.node_id); selectTab('execution')"
            >
              查看节点详情 →
            </button>
          </template>
        </div>
        <p
          v-if="waitingReason"
          data-test="waiting-reason"
          class="font-mono text-xs leading-5 break-words text-warning/90"
        >
          {{ waitingReason }}
        </p>
        <p
          v-if="waitingAdvice"
          data-test="waiting-advice"
          class="text-xs leading-5 text-muted-foreground"
        >
          {{ waitingAdvice }}
        </p>
      </div>

      <div
        v-else-if="failedError"
        data-test="failed-reason"
        class="vp-glass-tray vp-command-hub-surface flex flex-col gap-1.5 rounded-[16px] border-destructive/35 px-4 py-3 text-sm"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-destructive">任务执行失败</span>
          <button
            v-if="activeTab !== 'plan' && canReplan"
            type="button"
            class="text-xs text-destructive underline underline-offset-2"
            @click="selectTab('plan')"
          >
            去重新规划 →
          </button>
          <template v-if="firstProblemSubtask">
            <span class="text-xs text-muted-foreground">
              失败节点：{{ firstProblemSubtask.title }}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="h-7 text-xs"
              data-test="hint-retry-node"
              :disabled="pending"
              @click="handleRetryStep(firstProblemSubtask.node_id)"
            >
              重试节点
            </Button>
            <button
              type="button"
              data-test="hint-inspect-node"
              class="text-xs text-primary underline underline-offset-2"
              @click="selectExecutionNode(firstProblemSubtask.node_id); selectTab('execution')"
            >
              查看节点详情 →
            </button>
          </template>
        </div>
        <p class="font-mono text-xs leading-5 break-words text-destructive/90">
          {{ failedError }}
        </p>
      </div>

      <ErrorBanner
        :message="errorMessage"
        :retryable="true"
        :retrying="store.detailLoading"
        @dismiss="errorMessage = null"
        @retry="refresh()"
      />

      <EmptyState
        v-if="!store.snapshot && (loadFailed || errorMessage)"
        testid="task-detail-load-error"
        title="任务详情加载失败"
        description="未能获取最新任务快照，请重试加载或返回任务列表。"
      >
        <div class="flex flex-wrap justify-center gap-2">
          <Button type="button" size="sm" data-test="task-detail-retry" @click="refresh()">
            重新加载
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            @click="void router.push({ name: 'tasks' })"
          >
            返回任务列表
          </Button>
        </div>
      </EmptyState>

      <template v-else>
        <!-- 自主收集文献：语料锁定主舱 -->
        <TaskCorpusPanel
          v-if="isCorpusCollection"
          :task-id="taskId"
          :topic="store.snapshot?.title ?? ''"
          @confirmed="onCorpusConfirmed"
        />

        <!-- 左列第一舱：多智能体实时进度 + 4 页签分段切换 + 控制工具条 -->
        <TaskAgentProgressStrip
          :task-id="props.taskId"
          :snapshot="store.snapshot"
          :active-tab="activeTab"
          :result-available="resultAvailable"
          :tab-group-id="tabGroupId"
          :pending="pending"
          :pending-command="pendingCommand"
          :selected-node-id="selectedNodeId"
          :selected-node-status="selectedSubtask?.status ?? null"
          :connection-state="store.connectionState"
          :show-recovered="showRecovered"
          :inspector-primary-cta="inspectorPrimaryCta"
          :annotation-stats="annotationStats"
          :annotation-open="annotationOpen"
          :show-inline-share-button="!resultShowsInlineShare"
          @select-tab="selectTab"
          @tablist-keydown="onTablistKeydown"
          @command="handleControl"
          @toggle-annotation="annotationOpen = !annotationOpen"
        />

        <!-- 加载骨架（仅在未拿到快照时占位） -->
        <div
          v-if="!store.snapshot && !errorMessage"
          class="vp-glass-tray vp-command-hub-surface min-h-[20rem] space-y-3 rounded-[22px] p-5"
          aria-busy="true"
        >
          <template v-if="showSkeleton">
            <div class="h-24 animate-pulse rounded-[14px] bg-slate-200/70 motion-reduce:animate-none dark:bg-white/[0.06]" />
            <div class="h-36 animate-pulse rounded-[14px] bg-slate-200/70 motion-reduce:animate-none dark:bg-white/[0.06]" />
          </template>
        </div>

        <!-- 活动页签内容：规划草案 -->
        <div
          v-else-if="activeTab === 'plan'"
          class="vp-glass-tray vp-command-hub-surface rounded-[22px] p-5"
        >
          <div
            v-if="planTransientLoading"
            data-test="plan-loading"
            class="min-h-[18rem] space-y-3"
            aria-busy="true"
          >
            <div class="h-5 w-56 animate-pulse rounded bg-slate-200/70 motion-reduce:animate-none dark:bg-white/[0.06]" />
            <div class="h-3 w-40 animate-pulse rounded bg-slate-200/70 motion-reduce:animate-none dark:bg-white/[0.06]" />
            <div class="h-24 animate-pulse rounded-[14px] bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.05]" />
          </div>
          <PlanPanel
            v-else
            :plan="store.snapshot?.plan ?? null"
            :pending="pending"
            :planning="isPlanning"
            :planning-progress="planningProgress"
            :planning-started-at="planningStartedAt"
            :blocked="store.snapshot?.status === 'waiting_human' && !store.snapshot?.plan"
            :can-replan="canReplan"
            :can-approve="canApprove"
            :steps="planSteps"
            :plan-status="agentPlanStatus"
            :error="errorMessage"
            :conflict="conflictMessage"
            @approve="handleApprove"
            @regenerate="handleRegenerate"
            @retry="handleRetryStep"
            @dismiss-error="errorMessage = null"
            @dismiss-conflict="conflictMessage = null"
          />
        </div>

        <!-- 活动页签内容：编排 DAG -->
        <div
          v-else-if="activeTab === 'execution'"
          class="vp-glass-tray vp-command-hub-surface grid gap-3 rounded-[22px] p-5 2xl:grid-cols-[minmax(0,1fr)_18rem]"
        >
          <div class="min-w-0">
            <TaskDag
              v-if="store.snapshot?.plan"
              :nodes="store.snapshot.plan.nodes"
              :statuses="statuses"
              :selected="selectedNodeId"
              @select="selectExecutionNode"
            />
            <div
              v-else-if="planTransientLoading"
              data-test="execution-plan-loading"
              class="h-56 animate-pulse rounded-[14px] bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.05]"
              aria-busy="true"
            />
            <p v-else class="text-sm text-muted-foreground">暂无规划，无法展示 DAG。</p>
            <BeTraceWaterfall
              v-if="traceSpans.length"
              :run-name="traceRunName"
              :spans="traceSpans"
              class="mt-3"
            />
          </div>
          <NodeDetail
            v-if="selectedNode"
            :node="selectedNode"
            :subtask="selectedSubtask"
            :siblings="store.snapshot?.subtasks ?? []"
            :class="
              pulsingDetail
                ? 'border-primary ring-2 ring-primary/40 transition-colors duration-150'
                : ''
            "
            @close="selectedNodeId = null"
          />
          <div
            v-else
            class="flex h-fit items-center justify-center rounded-[14px] border border-dashed border-slate-200/90 bg-white/85 px-4 py-6 text-center text-xs text-muted-foreground dark:border-white/12 dark:bg-white/[0.04]"
          >
            点击节点查看执行耗时与输出详情
          </div>
        </div>

        <!-- 活动页签内容：事件日志 -->
        <div
          v-else-if="activeTab === 'logs'"
          class="vp-glass-tray vp-command-hub-surface space-y-4 rounded-[22px] p-5"
        >
          <div
            v-if="timelineEvents.length"
            data-test="event-timeline"
            class="rounded-[14px] border border-slate-200/85 bg-white/88 p-2 dark:border-white/10 dark:bg-white/[0.045]"
          >
            <BeTimeline
              :events="timelineEvents"
              :height="340"
              :item-width="290"
              :initial-index="timelineEvents.length - 1"
              aria-label="执行事件时间线"
              @activate="scrollToLogEvent"
            >
              <template #media="{ event }">
                <div
                  class="flex h-full w-full flex-col justify-between p-3"
                  :class="eventToneClass(eventLevel(eventById(event.id)))"
                >
                  <div class="flex items-center justify-between text-xs font-medium">
                    <span>{{ EVENT_LEVEL_LABEL[eventLevel(eventById(event.id))] ?? "信息" }}</span>
                    <span class="tabular-nums">#{{ eventById(event.id)?.event_id }}</span>
                  </div>
                  <p class="truncate text-[11px] opacity-80">
                    {{ eventById(event.id)?.event_type }}
                  </p>
                </div>
              </template>
              <template #meta="{ event }">
                <span>{{ formatDateTime(eventById(event.id)?.occurred_at) }}</span>
              </template>
            </BeTimeline>
            <p class="px-3 pb-1 text-xs text-muted-foreground">
              最近 {{ timelineEvents.length }} 条事件 · 点击卡片定位下方日志
            </p>
          </div>
          <TaskLog :events="store.events" />
        </div>

        <!-- 活动页签内容：综述正文与句级核验（左列第二舱）+ 交互式 PRISMA 筛选流向（左列第三舱） -->
        <div v-else>
          <TaskResult
            v-if="store.snapshot?.review_report"
            ref="taskResultRef"
            :task-id="props.taskId"
            :task-title="store.snapshot.title ?? null"
            :report="store.snapshot.review_report"
            :artifacts="artifacts"
            :workflow-preset="store.snapshot.workflow_preset ?? null"
            :subtasks="store.snapshot.subtasks ?? []"
            :inline-evidence="isDesktopXl"
            :show-share-button="store.snapshot?.status === 'completed'"
            @refresh="refresh"
            @evidence-change="handleEvidenceChange"
            @toggle-annotation="annotationOpen = !annotationOpen"
          >
            <template #after-paper>
              <TaskPrismaFunnelCard
                :task-id="props.taskId"
                :report="store.snapshot?.review_report ?? null"
                :screening-stats="screeningStats"
              />
            </template>
          </TaskResult>
          <div
            v-else-if="['reviewing', 'completed'].includes(store.snapshot?.status ?? '')"
            data-test="result-loading"
            class="vp-glass-tray vp-command-hub-surface min-h-[20rem] space-y-3 rounded-[22px] p-5"
            aria-busy="true"
          >
            <div class="h-5 w-48 animate-pulse rounded bg-slate-200/70 motion-reduce:animate-none dark:bg-white/[0.06]" />
            <div class="h-3 w-full animate-pulse rounded bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.05]" />
            <div class="h-3 w-4/5 animate-pulse rounded bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.05]" />
          </div>
          <div v-else class="vp-glass-tray vp-command-hub-surface rounded-[22px] p-5">
            <EmptyState
              title="任务尚未产出复盘报告"
              description="任务执行完成后，这里会展示复盘结论、引用核验与导出入口。"
            />
          </div>
        </div>

        <!-- 左列第三舱（非结果报告视图时兜底呈现）：交互式 PRISMA 2020 筛选流向 -->
        <TaskPrismaFunnelCard
          v-if="!(activeTab === 'result' && store.snapshot?.review_report)"
          :task-id="props.taskId"
          :report="store.snapshot?.review_report ?? null"
          :screening-stats="screeningStats"
        />

        <!-- 持续更新（仅在非综述结果首屏视图显示，保障 5-2 左三舱与右阅读器底边齐平） -->
        <TaskRefreshPanel
          v-if="activeTab !== 'result'"
          :task-id="props.taskId"
          :status="store.snapshot?.status ?? 'created'"
        />
      </template>
    </div>

    <!-- 右列通高大舱：原文证据阅读器（仅 xl 桌面宽屏挂载，窄屏保留 ClaimEvidenceDrawer 抽屉） -->
    <TaskEvidenceViewer
      v-if="isDesktopXl"
      :index="inlineEvidence.index"
      :entry="inlineEvidence.entry"
      :claims="inlineEvidence.claims"
      :all-claims="store.snapshot?.review_report?.claim_checks ?? []"
      :all-bibliography="store.snapshot?.review_report?.bibliography ?? []"
      :title="inlineEvidence.title"
      :subtitle="inlineEvidence.subtitle"
      :available-indices="inlineEvidence.availableIndices"
      :locate-index="inlineEvidence.locateIndex"
      @select-citation="handleViewerSelectCitation"
      @locate-in-paper="handleViewerLocateInPaper"
    />

    <!-- 导师批注侧边抽屉（默认收起） -->
    <MotionDrawer
      v-model:open="annotationOpen"
      side="right"
      width-class="w-full max-w-md"
      aria-label="导师批注"
      :backdrop-attrs="{ 'data-test': 'annotation-backdrop' }"
      :panel-attrs="{ 'data-test': 'annotation-drawer' }"
    >
      <div class="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 class="text-sm font-semibold">导师批注</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          data-test="close-annotation"
          aria-label="关闭批注"
          @click="annotationOpen = false"
        >
          <X :size="16" aria-hidden="true" />
        </Button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto p-4">
        <AnnotationPanel
          :task-id="props.taskId"
          :current-user-id="currentUserId"
          bare
          @locate-anchor="handleLocateAnnotation"
        />
      </div>
    </MotionDrawer>
  </section>
</template>
