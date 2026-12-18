<script setup lang="ts">
import BeTraceWaterfall, { type TraceSpan } from "@/components/motion/BeTraceWaterfall.vue";
import type { AgentPlanStep } from "@/components/motion/BeAgentPlan.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { CheckCircle2, Clock, ListFilter, MessageSquare, X } from "lucide-vue-next";
import { Motion, useReducedMotion } from "motion-v";

import BeTimeline from "@/components/motion/BeTimeline.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import StatusBadge from "@/components/common/StatusBadge.vue";
import AnnotationPanel from "@/components/collaboration/AnnotationPanel.vue";
import NodeDetail from "@/components/tasks/NodeDetail.vue";
import PlanPanel from "@/components/tasks/PlanPanel.vue";
import TaskCorpusPanel from "@/components/tasks/TaskCorpusPanel.vue";
import TaskDag from "@/components/tasks/TaskDag.vue";
import TaskRefreshPanel from "@/components/tasks/TaskRefreshPanel.vue";
import TaskLog from "@/components/tasks/TaskLog.vue";
import TaskResult from "@/components/tasks/TaskResult.vue";
import TaskShareButton from "@/components/tasks/TaskShareButton.vue";
import TaskToolbar from "@/components/tasks/TaskToolbar.vue";
import { Button } from "@/components/ui/button";
import { MotionDrawer } from "@/components/ui/drawer";
import { registerCommands } from "@/composables/useCommandRegistry";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { SPRING_LAYOUT } from "@/lib/ease";
import { toastInfo } from "@/lib/toast";
import { listAnnotations } from "@/api/collaboration";
import { listScreeningRecords } from "@/api/screening";
import { useAuthStore } from "@/stores/auth";
import { useTaskStore } from "@/stores/tasks";
import type { Annotation, PlanNode, SubtaskStatus, TaskControl, TaskEvent } from "@/api/types";
import {
  canApprovePlan,
  formatDateTime,
  needsUserAction,
} from "@/utils/task-status";
import { adviceForWaitingReason, latestWaitingReason } from "@/utils/waiting-reason";
import { TASK_EVENT_LABELS, enumLabel } from "@/utils/enum-labels";

// 任务详情：Tab 由路由 query 驱动（刷新不丢），规划确认与 DAG 联查。
//
// ## 这次重设计的三个真问题（2026-10-23，截图实测）
//
// 1. **批注面板占满每个 tab 底部**：四个 tab 下面都挂着完整批注面板（含大块
//    空态），把「结果」「日志」挤得很长。批注是协作场景才用的，不该在所有
//    tab 抢占纵向空间 → 改成**侧边抽屉，默认收起**。
// 2. **头部信息偏弱**：只写 `revision 1 · 更新于 …`，没回答「现在要我做什么」。
//    → 「待我确认」状态时在头部显式提示。
// 3. 结果页 Markdown 与执行 tab DAG 的问题分别在 TaskResult / TaskDag 里修。
const props = defineProps<{ taskId: string }>();

const store = useTaskStore();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const { t } = useI18n();

/** 当前用户 id（批注面板据此决定「删除」按钮显隐；后端仍会校验）。 */
const currentUserId = computed(() => auth.user?.id ?? undefined);

const TABS = ["plan", "execution", "logs", "result"] as const;
type TabKey = (typeof TABS)[number];

const pending = ref(false);
const pendingCommand = ref<TaskControl["command"] | null>(null);
const errorMessage = ref<string | null>(null);
const loadFailed = ref(false);
const conflictMessage = ref<string | null>(null);
const selectedNodeId = ref<string | null>(null);
/** 批注抽屉开关（默认收起）。 */
const annotationOpen = ref(false);
const tabGroupId = useId();
const reduced = useReducedMotion();
const showSkeleton = useDelayedLoading(() => store.detailLoading && !store.snapshot);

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

/**
 * 任务已进入「有规划」阶段、但快照里的 plan 还没到（事件先到、快照后到）——
 * issue #77：这时应展示加载占位，而不是闪一下「暂无规划」。
 */
const planTransientLoading = computed(() => {
  const status = store.snapshot?.status ?? "";
  return (
    !store.snapshot?.plan &&
    (store.detailLoading ||
      ["waiting_approval", "running", "reviewing"].includes(status))
  );
});

/** 当前状态是否需要用户行动（决定头部是否出现提示）。 */
const needsAction = computed(() => needsUserAction(store.snapshot?.status ?? "created"));

/**
 * 是否允许「重新规划」。
 *
 * 与后端 `_control_replan` 的白名单一一对应：状态不在其中时后端会 422，
 * 按钮就不该出现（而不是让用户点了才报错）。执行中/已完成的任务重规划
 * 会把已经跑完的节点全部作废，属于误操作。
 */
const REPLANNABLE_STATUSES = new Set(["waiting_approval", "waiting_human", "failed"]);
const canReplan = computed(() => REPLANNABLE_STATUSES.has(store.snapshot?.status ?? ""));

/**
 * 是否允许「确认规划」：与后端 `approve_plan` 一致，只有 waiting_approval。
 *
 * 执行失败转 waiting_human 后旧规划仍在快照里，面板照常渲染——
 * 若不禁用按钮，用户点击只会拿到 422（Issue #23 实测）。
 */
const canApprove = computed(() =>
  canApprovePlan((store.snapshot?.status ?? "") as Parameters<typeof canApprovePlan>[0]),
);

/** beUI Agent Plan 形态：plan.nodes × 子任务状态 → 步骤列表（Issue #22 延伸） */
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

/** 任务级规划徽章状态 */
const agentPlanStatus = computed<AgentPlanStep["status"] extends never ? never : "ready" | "running" | "completed" | "failed" | "draft">(() => {
  const status = store.snapshot?.status ?? "";
  if (status === "waiting_approval") return "ready";
  if (status === "running" || status === "reviewing" || status === "planning") return "running";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "waiting_human") return "failed";
  return "draft";
});

/** beUI Trace Waterfall：子任务 started/completed → span 列表（Issue #22 延伸） */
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

/** Agent Plan 行内「重试节点」：走 retry_node 命令（与执行页工具栏同路径） */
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
        message:
          typeof payload.message === "string"
            ? payload.message
            : t("tasks.detail.generatingPlanFallback"),
      };
    }
    if (evt.event_type === "stage_progress") {
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      const rawStage = typeof payload.stage === "string" ? payload.stage : "";
      if (rawStage in legacyStageMap) {
        return {
          stage: legacyStageMap[rawStage],
          message:
            typeof payload.message === "string"
              ? payload.message
              : t("tasks.detail.generatingPlanFallback"),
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
  () => store.snapshot?.plan?.nodes.find((node) => node.id === selectedNodeId.value) ?? null
);

const selectedSubtask = computed(
  () => store.snapshot?.subtasks.find((subtask) => subtask.node_id === selectedNodeId.value) ?? null
);

/** waiting_human / failed 状态下查找首个受阻子节点，便于工具栏直显「重试/补充输入」。 */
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
    // 批准后立刻重拉快照：approve 响应只保证状态推进，子任务/DAG 的
    // started_at 等字段可能还没反映到本页（issue #77 状态同步延迟）。
    await refresh();
    // 确认规划后自动切入执行进度，避免用户停在按钮已消失的规划页（#142 #4）
    if (activeTab.value === "plan") {
      selectTab("execution");
    }
  } catch (error) {
    const message = (error as Error).message;
    // 409 版本冲突：重新拉取快照并提示，而不是静默失败
    if (/revision|版本|conflict|409/i.test(message)) { // i18n-ignore
      conflictMessage.value = t("tasks.detail.planConflict", { message });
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
    // 必须是 replan 而不是 retry_node n1：规划失败时任务还没有任何子任务，
    // 按节点重跑只会 404（生产实测 2026-11-17），用户唯一能点的动作是坏的。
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
    void refresh();
    void loadInspectorMeta(props.taskId);
  }
);

// ===== 执行队列提示（Issue #172）=====
// Worker 独立于 Web 进程扩缩容，排队位次/等待估算来自后端 TaskSnapshot；
// Web 进程重启不会丢失已入队任务，这里只做「当前排到哪」的忠实展示。
const queueNotice = computed(() => {
  const position = store.snapshot?.queue_position ?? null;
  if (!position || position < 1) return null;
  const wait = store.snapshot?.queue_estimated_wait_seconds ?? 0;
  return {
    position,
    waitText: wait > 0 ? t("tasks.detail.queueWaitPrefix", { wait: formatQueueWait(wait) }) : "",
  };
});

function formatQueueWait(seconds: number): string {
  if (seconds < 60) {
    return t("tasks.detail.queueWaitSeconds", { n: Math.max(1, Math.round(seconds)) });
  }
  return t("tasks.detail.queueWaitMinutes", { n: Math.max(1, Math.round(seconds / 60)) });
}

// ===== 右侧检查器轻计数与阶段主 CTA（#147 项 5）=====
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
      label:
        activeTab.value === "plan"
          ? t("tasks.detail.cta.approveAndRun")
          : t("tasks.detail.cta.gotoApprove"),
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
      label: t("tasks.detail.cta.viewExecution"),
      run: () => selectTab("execution"),
    };
  }
  if (status === "completed" && resultAvailable.value && activeTab.value !== "result") {
    return {
      label: t("tasks.detail.cta.viewResult"),
      run: () => selectTab("result"),
    };
  }
  if ((status === "waiting_human" || status === "failed") && firstProblemSubtask.value) {
    const problemId = firstProblemSubtask.value.node_id;
    return {
      label: t("tasks.detail.cta.locateProblemNode"),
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
    toastInfo(t("tasks.detail.annotationLocateToast"));
  }
}

// ===== 需要人工介入时的原因 =====

/**
 * 最近一次「转人工」的原因 + 下一步建议。
 *
 * 后端把失败原因放在 `task_waiting_human` 事件的 payload.reason 里，
 * 页面上此前只显示「任务已暂停，等你介入」——用户不知道要做什么。
 */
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

/**
 * 是否处于「自主收集文献」的语料收集阶段。
 *
 * 该模式下创建任务直接进 `waiting_human`（`waiting_reason === "corpus_upload"`）
 * 且不启动规划，页面主区域应直接给出语料锁定面板，而不是让用户对着空 DAG 猜。
 * 事件里的 reason 可能先于快照到达，因此两处都认。
 */
const isCorpusCollection = computed(
  () =>
    store.snapshot?.status === "waiting_human" &&
    (store.snapshot?.waiting_reason === "corpus_upload" || waitingReason.value === "corpus_upload"),
);

/** 语料锁定成功：任务回到规划阶段，重拉快照让 DAG / 状态跟上 */
function onCorpusConfirmed() {
  void refresh();
}

// ===== 执行事件时间线（beUI 风格）=====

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

const KNOWN_EVENT_LEVELS = new Set(["info", "warning", "error"]);
function eventLevelLabel(level: string): string {
  return KNOWN_EVENT_LEVELS.has(level) ? t(`tasks.log.${level}`) : t("tasks.log.info");
}

const EVENT_TONE_CLASS: Record<string, string> = {
  info: "bg-muted text-muted-foreground",
  warning: "bg-warning/12 text-warning",
  error: "bg-destructive/10 text-destructive",
};

function eventToneClass(level: string): string {
  return EVENT_TONE_CLASS[level] ?? "bg-muted text-muted-foreground";
}

/** 点击时间线卡片 → 定位到下方对应日志行（尊重减少动效偏好）。 */
function scrollToLogEvent(id: string) {
  const row = document.querySelector(`[data-test="log-row-${id}"]`);
  if (!row) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
}

/** 当前任务上下文命令：挂载期接入 Cmd+K 命令面板，卸载自动注销（#143 #1）。 */
registerCommands(() => {
  const group = t("tasks.detail.commands.group");
  const cmds = [
    {
      id: "task-tab-plan",
      group,
      label: t("tasks.detail.commands.tabPlan"),
      keywords: "plan 规划方案", // i18n-ignore
      run: () => selectTab("plan"),
    },
    {
      id: "task-tab-execution",
      group,
      label: t("tasks.detail.commands.tabExecution"),
      keywords: "execution dag 执行进度", // i18n-ignore
      run: () => selectTab("execution"),
    },
    {
      id: "task-tab-logs",
      group,
      label: t("tasks.detail.commands.tabLogs"),
      keywords: "logs 运行日志", // i18n-ignore
      run: () => selectTab("logs"),
    },
    ...(resultAvailable.value
      ? [
          {
            id: "task-tab-result",
            group,
            label: t("tasks.detail.commands.tabResult"),
            keywords: "result 综述 结果", // i18n-ignore
            run: () => selectTab("result"),
          },
        ]
      : []),
    ...(canApprove.value && store.snapshot?.plan
      ? [
          {
            id: "task-approve-plan",
            group,
            label: t("tasks.detail.commands.approvePlan"),
            keywords: "approve 确认规划 执行", // i18n-ignore
            run: () => void handleApprove(),
          },
        ]
      : []),
    {
      id: "task-toggle-annotation",
      group,
      label: annotationOpen.value
        ? t("tasks.detail.commands.closeAnnotation")
        : t("tasks.detail.commands.openAnnotation"),
      keywords: "annotation 批注", // i18n-ignore
      icon: MessageSquare,
      run: () => {
        annotationOpen.value = !annotationOpen.value;
      },
    },
    {
      id: "task-goto-screening",
      group,
      label: t("tasks.detail.commands.gotoScreening"),
      keywords: "prisma screening 筛选", // i18n-ignore
      icon: ListFilter,
      run: () => void router.push({ name: "task-screening", params: { taskId: props.taskId } }),
    },
  ];
  return cmds;
});

onMounted(() => {
  void refresh();
  void loadInspectorMeta(props.taskId);
  store.watch(props.taskId);
});

onBeforeUnmount(() => {
  clearRecoverTimer();
  if (pulseTimer !== null) clearTimeout(pulseTimer);
  store.stopWatching();
});
</script>

<template>
  <section class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17.5rem] lg:items-start">
    <!-- 左侧主工作区：标题、行动提示、Tab 与内容 -->
    <div class="min-w-0">
      <header class="mb-4 min-h-[1.75rem]">
        <div
          v-if="!store.snapshot && !errorMessage"
          class="h-7 w-72 rounded-md"
          :class="showSkeleton ? 'animate-pulse bg-muted/60 motion-reduce:animate-none' : ''"
        />
        <h1 v-else class="text-xl leading-snug font-semibold tracking-tight text-foreground">
          {{ store.snapshot?.title ?? t("tasks.detail.defaultTitle") }}
        </h1>
      </header>

      <!-- 排队进度（Issue #172）：Worker 独立扩缩容，重启不丢已入队任务 -->
      <div
        v-if="queueNotice"
        data-test="task-queue-banner"
        role="status"
        class="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-foreground"
      >
        <Clock
          :size="15"
          class="text-primary"
          :class="!reduced && 'animate-pulse motion-reduce:animate-none'"
          aria-hidden="true"
        />
        <span class="font-medium text-primary">{{ t("tasks.detail.queueBannerTitle") }}</span>
        <span class="text-muted-foreground">
          {{
            t("tasks.detail.queueBannerDesc", {
              position: queueNotice.position,
              waitText: queueNotice.waitText,
            })
          }}
        </span>
      </div>

      <!-- 运行态在本页跃迁完成时提示立即查看综述（#142 #4） -->
      <div
        v-if="justCompletedNotice && activeTab !== 'result'"
        data-test="task-completed-banner"
        role="status"
        class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground"
      >
        <span class="flex items-center gap-1.5 font-medium text-success">
          <CheckCircle2 :size="15" aria-hidden="true" />
          <span>{{ t("tasks.detail.completedBannerText") }}</span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-7 text-xs"
          data-test="task-completed-goto-result"
          @click="selectTab('result')"
        >
          {{ t("tasks.detail.completedBannerCta") }}
        </Button>
      </div>

      <!-- 需要用户行动时显式提示 -->
      <div
        v-if="needsAction"
        data-test="action-hint"
        class="mb-4 flex flex-col gap-1 rounded-md border border-warning/30 bg-warning/8 px-3 py-2 text-sm"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-warning">
            {{
              store.snapshot?.status === "waiting_approval"
                ? t("tasks.detail.waitingApprovalTitle")
                : t("tasks.detail.waitingHumanTitle")
            }}
          </span>
          <button
            v-if="activeTab !== 'plan' && canReplan"
            type="button"
            class="text-xs text-warning underline underline-offset-2"
            @click="selectTab('plan')"
          >
            {{
              store.snapshot?.status === "waiting_approval"
                ? t("tasks.detail.gotoApprove")
                : t("tasks.detail.gotoReplan")
            }} →
          </button>
          <template v-if="store.snapshot?.status !== 'waiting_approval' && !isCorpusCollection && firstProblemSubtask">
            <span class="text-xs text-muted-foreground">
              {{ t("tasks.detail.blockedNodePrefix", { title: firstProblemSubtask.title }) }}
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
              {{ t("tasks.detail.retryNode") }}
            </Button>
            <button
              type="button"
              data-test="hint-inspect-node"
              class="text-xs text-primary underline underline-offset-2"
              @click="selectExecutionNode(firstProblemSubtask.node_id); selectTab('execution')"
            >
              {{ t("tasks.detail.inspectNode") }}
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
        class="mb-4 flex flex-col gap-1 rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-sm"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-destructive">{{ t("tasks.detail.failedTitle") }}</span>
          <button
            v-if="activeTab !== 'plan' && canReplan"
            type="button"
            class="text-xs text-destructive underline underline-offset-2"
            @click="selectTab('plan')"
          >
            {{ t("tasks.detail.gotoReplan") }} →
          </button>
          <template v-if="firstProblemSubtask">
            <span class="text-xs text-muted-foreground">
              {{ t("tasks.detail.failedNodePrefix", { title: firstProblemSubtask.title }) }}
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
              {{ t("tasks.detail.retryNode") }}
            </Button>
            <button
              type="button"
              data-test="hint-inspect-node"
              class="text-xs text-primary underline underline-offset-2"
              @click="selectExecutionNode(firstProblemSubtask.node_id); selectTab('execution')"
            >
              {{ t("tasks.detail.inspectNode") }}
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
        :title="t('tasks.detail.loadErrorTitle')"
        :description="t('tasks.detail.loadErrorDesc')"
      >
        <div class="flex flex-wrap justify-center gap-2">
          <Button type="button" size="sm" data-test="task-detail-retry" @click="refresh()">
            {{ t("tasks.detail.reload") }}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            @click="void router.push({ name: 'tasks' })"
          >
            {{ t("tasks.detail.backToList") }}
          </Button>
        </div>
      </EmptyState>

      <template v-else>

      <!-- 自主收集文献：语料锁定是本阶段的唯一主任务，直接铺在工作区顶部 -->
      <TaskCorpusPanel
        v-if="isCorpusCollection"
        class="mb-4"
        :task-id="taskId"
        :topic="store.snapshot?.title ?? ''"
        @confirmed="onCorpusConfirmed"
      />

      <!-- 选项卡：共享 layoutId 滑块（useId() 实例隔离），显式 overflow-y-hidden 防止窄屏纵向滚动箭头（Issue #57） -->
      <nav
        class="mb-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-border"
        role="tablist"
        @keydown="onTablistKeydown"
      >
        <button
          v-for="tab in TABS"
          :key="tab"
          class="relative shrink-0 whitespace-nowrap px-3 py-2 text-xs font-medium transition-colors"
          :class="
            activeTab === tab
              ? 'text-foreground'
              : 'text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50'
          "
          :data-test="`tab-${tab}`"
          role="tab"
          type="button"
          :aria-selected="activeTab === tab"
          :disabled="tab === 'result' && !resultAvailable"
          :title="tab === 'result' && !resultAvailable ? t('tasks.detail.tabs.resultDisabledTitle') : undefined"
          @click="selectTab(tab)"
        >
          {{ t(`tasks.detail.tabs.${tab}`) }}
          <Motion
            v-if="activeTab === tab"
            :layout-id="reduced ? undefined : `tab-pill-${tabGroupId}`"
            :transition="SPRING_LAYOUT"
            class="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary"
          />
        </button>
      </nav>

      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <TaskToolbar
            v-if="store.snapshot"
            :status="store.snapshot.status"
            :pending="pending"
            :pending-command="pendingCommand"
            :selected-node-id="selectedNodeId"
            :selected-node-status="selectedSubtask?.status ?? null"
            @command="handleControl"
          />
          <span
            v-else
            class="inline-flex h-8 items-center text-xs text-muted-foreground"
            data-test="toolbar-loading"
          >
            {{ t("tasks.detail.toolbarLoading") }}
          </span>
          <TaskShareButton
            v-if="store.snapshot?.status === 'completed'"
            :task-id="props.taskId"
          />
        </div>
        <span
          v-if="store.connectionState !== 'connected' || showRecovered"
          data-test="ws-connection-indicator"
          class="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground"
        >
          <span
            class="size-1.5 rounded-full"
            :class="
              store.connectionState === 'reconnecting'
                ? 'animate-pulse bg-warning motion-reduce:animate-none'
                : store.connectionState === 'polling'
                  ? 'bg-muted-foreground'
                  : 'bg-success'
            "
            aria-hidden="true"
          />
          <span v-if="store.connectionState === 'reconnecting'">{{ t("tasks.detail.wsReconnecting") }}</span>
          <span v-else-if="store.connectionState === 'polling'">{{ t("tasks.detail.wsPolling") }}</span>
          <span v-else>{{ t("tasks.detail.wsRecovered") }}</span>
        </span>
      </div>

      <div v-if="!store.snapshot && !errorMessage" class="min-h-[24rem] space-y-3" aria-busy="true">
        <template v-if="showSkeleton">
          <div class="h-24 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none" />
          <div class="h-36 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none" />
          <div class="h-24 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none" />
        </template>
      </div>

      <div v-else-if="activeTab === 'plan'">
        <div
          v-if="planTransientLoading"
          data-test="plan-loading"
          class="min-h-[20rem] space-y-3 rounded-lg border border-border bg-card p-4"
          aria-busy="true"
        >
          <div class="h-5 w-56 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
          <div class="h-3 w-40 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
          <div class="h-24 animate-pulse rounded-lg bg-muted/40 motion-reduce:animate-none" />
          <div class="h-24 animate-pulse rounded-lg bg-muted/40 motion-reduce:animate-none" />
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

      <div
        v-else-if="activeTab === 'execution'"
        class="grid gap-3 xl:grid-cols-[minmax(0,1fr)_18rem]"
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
            class="h-56 animate-pulse rounded-2xl border border-border bg-muted/40 motion-reduce:animate-none"
            aria-busy="true"
          />
          <p v-else class="text-sm text-muted-foreground">{{ t("tasks.detail.noPlanForDag") }}</p>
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
          class="flex h-fit items-center justify-center rounded-2xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground"
        >
          {{ t("tasks.detail.clickNodeHint") }}
        </div>
      </div>

      <div v-else-if="activeTab === 'logs'" class="space-y-4">
        <div
          v-if="timelineEvents.length"
          data-test="event-timeline"
          class="rounded-lg border border-border bg-card p-2"
        >
          <BeTimeline
            :events="timelineEvents"
            :height="340"
            :item-width="290"
            :initial-index="timelineEvents.length - 1"
            :aria-label="t('tasks.detail.eventTimelineAria')"
            @activate="scrollToLogEvent"
          >
            <template #media="{ event }">
              <div
                class="flex h-full w-full flex-col justify-between p-3"
                :class="eventToneClass(eventLevel(eventById(event.id)))"
              >
                <div class="flex items-center justify-between text-xs font-medium">
                  <span>{{ eventLevelLabel(eventLevel(eventById(event.id))) }}</span>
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
            {{ t("tasks.detail.eventTimelineHint", { count: timelineEvents.length }) }}
          </p>
        </div>
        <TaskLog :events="store.events" />
      </div>

      <div v-else>
        <TaskResult
          v-if="store.snapshot?.review_report"
          :task-id="props.taskId"
          :task-title="store.snapshot.title ?? null"
          :report="store.snapshot.review_report"
          :artifacts="artifacts"
          :workflow-preset="store.snapshot.workflow_preset ?? null"
          :subtasks="store.snapshot.subtasks ?? []"
          @refresh="refresh"
        />
        <!-- issue #77：completed / reviewing 时复盘可能还在落库，先给加载占位，
             不要让 Tab 短暂禁用或闪「尚未产出」空态。 -->
        <div
          v-else-if="['reviewing', 'completed'].includes(store.snapshot?.status ?? '')"
          data-test="result-loading"
          class="min-h-[20rem] space-y-3 rounded-lg border border-border bg-card p-4"
          aria-busy="true"
        >
          <div class="h-5 w-48 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
          <div class="h-3 w-full animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
          <div class="h-3 w-4/5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
          <div class="h-3 w-2/3 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
        </div>
        <EmptyState
          v-else
          :title="t('tasks.detail.resultEmptyTitle')"
          :description="t('tasks.detail.resultEmptyDesc')"
        />
      </div>

      <!-- 持续更新（Issue #27）：放在主体内容区下方，避免异步加载完成后将 Tab 与内容区向下推挤导致 CLS -->
      <TaskRefreshPanel
        class="mt-6"
        :task-id="props.taskId"
        :status="store.snapshot?.status ?? 'created'"
      />
      </template>
    </div>

    <!-- 右侧属性检查器（Linear Inspector）：窄屏置顶紧凑展示，宽屏吸顶固定 -->
    <aside
      :aria-label="t('tasks.detail.inspectorAria')"
      class="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5 max-lg:order-first lg:sticky lg:top-16"
    >
      <div class="flex items-center justify-between border-b border-border pb-2.5">
        <span class="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {{ t("tasks.detail.inspectorTitle") }}
        </span>
        <StatusBadge v-if="store.snapshot" :status="store.snapshot.status" />
        <span v-else class="text-[11px] text-muted-foreground">{{ t("tasks.detail.loadingLabel") }}</span>
      </div>

      <dl class="grid gap-2.5 text-xs">
        <div class="flex items-baseline justify-between gap-2">
          <dt class="text-muted-foreground">{{ t("tasks.detail.revisionLabel") }}</dt>
          <dd class="font-medium tabular-nums">v{{ store.snapshot?.revision ?? "—" }}</dd>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <dt class="text-muted-foreground">{{ t("tasks.detail.updatedAtLabel") }}</dt>
          <dd class="text-right tabular-nums">{{ formatDateTime(store.snapshot?.updated_at) }}</dd>
        </div>
        <div class="flex flex-col gap-1 border-t border-border pt-2.5">
          <dt class="text-muted-foreground">{{ t("tasks.detail.modelLabel") }}</dt>
          <dd class="font-medium break-words" data-test="task-model">
            <span v-if="!store.snapshot" class="inline-block h-4 w-24 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
            <template v-else>
              {{
                store.snapshot.model
                  ? `${store.snapshot.model.name}（${store.snapshot.model.model}）`
                  : t("tasks.detail.platformDefaultModel")
              }}
            </template>
          </dd>
        </div>
      </dl>

      <div class="grid grid-cols-2 gap-2 border-t border-border pt-3 lg:grid-cols-1">
        <Button
          v-if="inspectorPrimaryCta"
          type="button"
          size="sm"
          data-test="inspector-stage-cta"
          class="col-span-2 w-full lg:col-span-1"
          :disabled="pending"
          @click="inspectorPrimaryCta.run"
        >
          {{ inspectorPrimaryCta.label }}
        </Button>

        <button
          type="button"
          data-test="toggle-annotation"
          :aria-expanded="annotationOpen"
          class="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium transition-colors hover:bg-muted tabular-nums"
          @click="annotationOpen = !annotationOpen"
        >
          <MessageSquare :size="13" aria-hidden="true" />
          <span>{{ t("tasks.detail.annotationBtn") }}</span>
          <span
            v-if="annotationStats && annotationStats.total > 0"
            data-test="inspector-annotation-count"
            class="rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums"
            :class="annotationStats.unresolved > 0 ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground'"
          >
            {{
              annotationStats.unresolved > 0
                ? t("tasks.detail.annotationPendingCount", { count: annotationStats.unresolved })
                : annotationStats.total
            }}
          </span>
        </button>

        <RouterLink
          :to="{ name: 'task-screening', params: { taskId: props.taskId } }"
          data-test="open-screening"
          class="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium transition-colors hover:bg-muted tabular-nums"
        >
          <ListFilter :size="13" aria-hidden="true" />
          <span>{{ t("tasks.detail.openScreening") }}</span>
          <span
            v-if="screeningStats && screeningStats.total > 0"
            data-test="inspector-screening-count"
            class="text-[10px] text-muted-foreground tabular-nums"
          >
            ({{ screeningStats.pending }}/{{ screeningStats.included }})
          </span>
        </RouterLink>
      </div>

      <!-- 平台回退标注（Issue #28） -->
      <div
        v-if="store.snapshot?.actual_provider"
        data-test="task-platform-fallback"
        class="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] leading-snug text-warning"
      >
        {{
          t("tasks.detail.platformFallback", {
            model: store.snapshot.actual_model ?? t("tasks.detail.platformFallbackDefault"),
          })
        }}
      </div>
    </aside>

    <!-- 导师批注（Phase 2）：**侧边抽屉**，默认收起。
         旧版把它常驻在四个 tab 底部（含大块空态），把结果/日志挤得很长；
         批注属于协作场景，不该在所有 tab 抢占纵向空间。 -->
    <MotionDrawer
      v-model:open="annotationOpen"
      side="right"
      width-class="w-full max-w-md"
      :aria-label="t('tasks.detail.annotationTitle')"
      :backdrop-attrs="{ 'data-test': 'annotation-backdrop' }"
      :panel-attrs="{ 'data-test': 'annotation-drawer' }"
    >
      <div class="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 class="text-sm font-semibold">{{ t("tasks.detail.annotationTitle") }}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          data-test="close-annotation"
          :aria-label="t('tasks.detail.closeAnnotationAria')"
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
