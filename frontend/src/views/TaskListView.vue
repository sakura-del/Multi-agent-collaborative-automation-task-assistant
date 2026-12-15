<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  ArrowRight,
  BookOpen,
  ChevronUp,
  Clock,
  FileText,
  GitBranch,
  Languages,
  LayoutGrid,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
} from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import BeTimeline from "@/components/motion/BeTimeline.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import TaskBentoCard from "@/components/tasks/TaskBentoCard.vue";
import TaskCreateForm from "@/components/tasks/TaskCreateForm.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { useTaskCardSnapshots } from "@/composables/useTaskCardSnapshots";
import { COMMAND_HUB_TILES, type CommandHubTileId, type CommandHubTileMeta } from "@/config/workflow-presets";
import { getBillingUsage } from "@/api/billing";
import { trackEvent } from "@/api/growth";
import { classifyIntent } from "@/api/intent";
import { listLLMCredentials } from "@/api/llm-credentials";
import { taskApi, type TaskStatusGroup } from "@/api/tasks";
import type { BillingUsage, TaskCreate, TaskStatus, TaskSummary, WorkflowPreset } from "@/api/types";
import { hasActiveOverlays } from "@/lib/overlay";
import { describeTaskCreateError } from "@/lib/task-create-error";
import { fromCloudDraftPayload, hasTaskDraft, isDraftEmpty } from "@/lib/task-draft";
import { useAuthStore } from "@/stores/auth";
import { useChatStore } from "@/stores/chat";
import { useKnowledgeStore } from "@/stores/knowledge";
import { useTaskStore } from "@/stores/tasks";
import {
  formatDateTime,
  isActive,
  isEnded,
  isTerminal,
  needsUserAction,
  splitTaskTitle,
  taskProgress,
} from "@/utils/task-status";

// 科研指挥台（Stage 3）：配额与示例胶囊 + 快速启动栏 + 6 预设磁贴 + 空间玻璃 Bento 矩阵。
const auth = useAuthStore();
const store = useTaskStore();
const chat = useChatStore();
const knowledge = useKnowledgeStore();
const router = useRouter();
const route = useRoute();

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

const selectedFormPreset = ref<WorkflowPreset | null>(null);
const selectedTileId = ref<CommandHubTileId | null>(null);
const effectiveFormPreset = computed(() => selectedFormPreset.value ?? derivedPreset.value);

const billingUsage = ref<BillingUsage | null>(null);
const hubQuickText = ref("");
const hubLaunching = ref(false);
const quickInputRef = ref<HTMLInputElement | null>(null);
const pendingCardActions = ref<Record<string, "approve" | "resume" | "docx" | null>>({});

const activeTilePlaceholder = computed(() => {
  if (selectedTileId.value) {
    const matched = COMMAND_HUB_TILES.find((tile) => tile.id === selectedTileId.value);
    if (matched) return matched.placeholder;
  }
  return "今天想研究、核验或追踪哪一学术课题？输入后直接启动多智能体…";
});

const FILTER_DOT_CLASS: Record<FilterValue, string> = {
  all: "",
  active: "bg-sky-500",
  "needs-me": "bg-amber-500",
  done: "bg-emerald-500",
  ended: "bg-slate-400 dark:bg-slate-500",
};

const TILE_ICONS: Record<CommandHubTileMeta["id"], unknown> = {
  literature_review: BookOpen,
  research_gaps: Target,
  verify_citations: ShieldCheck,
  citation_snowballing: GitBranch,
  thesis_proposal: FileText,
  paper_translation: Languages,
};

const billingQuotaText = computed(() => {
  const usage = billingUsage.value;
  if (!usage) return "免费体验额度";
  if (usage.monthly_reviews === -1) {
    return `${usage.plan_name || "专业版"} · 不限额度`;
  }
  const remaining = usage.reviews_remaining ?? Math.max(0, usage.monthly_reviews - usage.reviews_used);
  return `${remaining} / ${usage.monthly_reviews} 本月篇数`;
});

onMounted(() => {
  void refresh(parsePageQuery(route.query.page));
  void getBillingUsage()
    .then((usage) => {
      billingUsage.value = usage ?? null;
    })
    .catch(() => {
      billingUsage.value = null;
    });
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
      errorMessage.value = (listResult.reason as Error)?.message || "任务列表加载失败";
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
      topic: "检索增强生成（RAG）在学术文献综述中的引文忠实度研究（示例）",
      keywords: ["retrieval-augmented generation", "citation grounding", "literature review"],
      workflow_preset: "literature_review",
      max_documents: 5,
      offline_dataset: true,
      verify_references: false,
      is_demo: true,
      output_language: "zh",
      citation_style: "gbt7714",
    });
    trackEvent("task_created", { is_demo: true });
    auth.dismissWelcome();
    await router.push({ name: "task-detail", params: { taskId: created.task_id } });
  } catch (error) {
    const hint = describeTaskCreateError(error);
    errorMessage.value = hint.message || "示例任务创建失败，请重试";
    errorByokHint.value = hint.suggestByok;
  } finally {
    demoRunning.value = false;
  }
}

function openTask(taskId: string) {
  void router.push({ name: "task-detail", params: { taskId } });
}

async function resolveDefaultCredentialId(): Promise<string | null> {
  try {
    const items = await listLLMCredentials();
    const def = items.find((item) => item.is_default && item.status === "active");
    return def?.credential_id ?? null;
  } catch {
    return null;
  }
}

const DOI_REGEX = /10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi;

async function launchQuickTask(rawText: string, explicitPreset?: WorkflowPreset) {
  const text = rawText.trim();
  if (!text) {
    if (!showForm.value) {
      toggleCreateForm();
    }
    return;
  }
  if (hubLaunching.value || submitting.value) return;

  if (!explicitPreset && selectedTileId.value === "paper_translation") {
    hubQuickText.value = "";
    chat.openShell();
    await chat.askInShell(
      `请作为学术论文精译专家，将以下外文学术内容进行高保真中文精译，并输出关键专业术语中英对照表：\n\n${text}`,
    );
    return;
  }

  hubLaunching.value = true;
  errorMessage.value = null;
  errorByokHint.value = false;
  try {
    let intentResult: Awaited<ReturnType<typeof classifyIntent>> | null = null;
    if (!explicitPreset && !selectedTileId.value) {
      try {
        intentResult = await classifyIntent(text);
      } catch {
        intentResult = null;
      }
      if (intentResult?.intent === "other") {
        chat.openShell();
        hubQuickText.value = "";
        await chat.askInShell(text);
        return;
      }
    }

    const credentialId = await resolveDefaultCredentialId();
    const fallbackTilePreset =
      selectedTileId.value && selectedTileId.value !== "paper_translation"
        ? (selectedTileId.value as WorkflowPreset)
        : undefined;
    const chosenPreset: WorkflowPreset =
      explicitPreset ??
      fallbackTilePreset ??
      (intentResult?.workflow_preset as WorkflowPreset | undefined) ??
      selectedFormPreset.value ??
      "literature_review";

    const payload: TaskCreate = {
      topic:
        chosenPreset === "verify_citations"
          ? text.slice(0, 48)
          : (intentResult?.topic || text).slice(0, 200),
      keywords:
        chosenPreset === "verify_citations"
          ? ["引文核验"]
          : intentResult?.keywords?.length
            ? intentResult.keywords
            : [],
      workflow_preset: chosenPreset,
      ...(chosenPreset === "verify_citations" ? { draft_text: text } : {}),
      ...(credentialId ? { llm_credential_id: credentialId } : {}),
    };

    if (chosenPreset === "citation_snowballing") {
      const dois = Array.from(new Set(text.match(DOI_REGEX) ?? []));
      if (dois.length > 0) {
        payload.seed_dois = dois.slice(0, 5);
      }
    }

    const created = await store.create(payload);
    trackEvent("task_created", { is_demo: false });
    hubQuickText.value = "";
    auth.dismissWelcome();
    await router.push({ name: "task-detail", params: { taskId: created.task_id } });
  } catch (error) {
    const hint = describeTaskCreateError(error);
    errorMessage.value = hint.message;
    errorByokHint.value = hint.suggestByok;
  } finally {
    hubLaunching.value = false;
  }
}

async function handleTileClick(tile: CommandHubTileMeta) {
  const trimmed = hubQuickText.value.trim();
  if (tile.routeToChat) {
    selectedTileId.value = tile.id;
    if (trimmed) {
      hubQuickText.value = "";
      chat.openShell();
      await chat.askInShell(
        `请作为学术论文精译专家，将以下外文学术内容进行高保真中文精译，并输出关键专业术语中英对照表：\n\n${trimmed}`,
      );
      return;
    }
    chat.openShell();
    if (!chat.draft.trim()) {
      chat.draft = tile.starterPrompt;
    }
    return;
  }

  const preset = tile.id as WorkflowPreset;
  if (preset === "verify_citations") {
    if (trimmed.length >= 20) {
      await launchQuickTask(trimmed, preset);
      return;
    }
    selectedTileId.value = tile.id;
    selectedFormPreset.value = preset;
    if (!showForm.value) {
      toggleCreateForm();
    }
    return;
  }

  if (trimmed.length >= 5) {
    await launchQuickTask(trimmed, preset);
    return;
  }

  if (selectedTileId.value === tile.id) {
    selectedFormPreset.value = preset;
    if (!showForm.value) {
      toggleCreateForm();
    }
    return;
  }

  selectedTileId.value = tile.id;
  void nextTick(() => {
    quickInputRef.value?.focus?.();
  });
}

async function quickApprove(taskId: string) {
  if (pendingCardActions.value[taskId]) return;
  pendingCardActions.value = { ...pendingCardActions.value, [taskId]: "approve" };
  errorMessage.value = null;
  const targetRevision =
    snapshots.value[taskId]?.revision ??
    store.items.find((item) => item.task_id === taskId)?.revision ??
    1;
  try {
    await store.approve(taskId, targetRevision);
    invalidateSnapshot(taskId);
    void refresh(store.listPage);
  } catch (error) {
    const maybeStatus = (error as { response?: { status?: number } })?.response?.status;
    if (maybeStatus === 409) {
      try {
        const latest = await store.load(taskId);
        const latestRev =
          (latest as { revision?: number } | undefined)?.revision ?? targetRevision;
        await store.approve(taskId, latestRev);
        invalidateSnapshot(taskId);
        void refresh(store.listPage);
        return;
      } catch (retryError) {
        errorMessage.value = (retryError as Error)?.message || "批准规划失败，请进入详情页重试";
        return;
      }
    }
    errorMessage.value = (error as Error)?.message || "批准规划失败，请稍后重试";
  } finally {
    pendingCardActions.value = { ...pendingCardActions.value, [taskId]: null };
  }
}

async function quickResume(taskId: string) {
  if (pendingCardActions.value[taskId]) return;
  pendingCardActions.value = { ...pendingCardActions.value, [taskId]: "resume" };
  errorMessage.value = null;
  try {
    await taskApi.control(taskId, { command: "resume" });
    invalidateSnapshot(taskId);
    void refresh(store.listPage);
  } catch (error) {
    errorMessage.value = (error as Error)?.message || "恢复任务失败，请进入详情页操作";
  } finally {
    pendingCardActions.value = { ...pendingCardActions.value, [taskId]: null };
  }
}

async function quickDocx(payload: { taskId: string; artifactId: string; filename: string }) {
  if (pendingCardActions.value[payload.taskId]) return;
  pendingCardActions.value = { ...pendingCardActions.value, [payload.taskId]: "docx" };
  errorMessage.value = null;
  let objectUrl: string | null = null;
  try {
    const { blob, filename } = await taskApi.downloadArtifact(payload.taskId, payload.artifactId);
    objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename || payload.filename || "review.docx";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (error) {
    errorMessage.value = (error as Error)?.message || "Word 报告下载失败，请稍后重试";
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
    pendingCardActions.value = { ...pendingCardActions.value, [payload.taskId]: null };
  }
}

// ===== 时间线（beUI 风格，最近 8 个任务）=====

const TIMELINE_STATUS_LABELS: Record<string, string> = {
  created: "已创建",
  planning: "规划中",
  waiting_approval: "待确认",
  running: "执行中",
  retrying: "重试中",
  paused: "已暂停",
  reviewing: "复盘中",
  waiting_human: "待人工",
  completed: "已完成",
  failed: "已失败",
  cancelled: "已取消",
};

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
  return TIMELINE_STATUS_LABELS[status] ?? status;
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
const FILTERS = [
  {
    value: "all",
    label: "全部",
    key: "all",
    statTestid: "stat-total",
    hint: "全部状态（= 待我处理 + 进行中 + 已完成 + 失败/取消）",
  },
  {
    value: "needs-me",
    label: "待我处理",
    key: "needs_me",
    statTestid: "stat-needs-me",
    hint: "等待你确认规划、介入校验或恢复的任务",
  },
  {
    value: "active",
    label: "进行中",
    key: "active",
    statTestid: "stat-active",
    hint: "系统正在自动推进、无需你操作的任务",
  },
  {
    value: "done",
    label: "已完成",
    key: "done",
    statTestid: "stat-done",
    hint: "已成功产出综述的任务",
  },
  {
    value: "ended",
    label: "失败/取消",
    key: "ended",
    statTestid: "stat-ended",
    hint: "执行失败或被你终止的任务",
  },
] as const;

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
const { snapshots, invalidateSnapshot } = useTaskCardSnapshots(visibleTasks);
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
  <section class="space-y-4">
    <!-- 顶部科研指挥台玻璃主舱 -->
    <section
      data-test="research-command-hub"
      class="vp-glass-tray rounded-[24px] p-4 sm:p-5"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-lg font-semibold tracking-tight text-foreground sm:text-[21px]">
            科研指挥台
          </h1>
          <p class="mt-0.5 text-xs text-muted-foreground sm:text-[13px]">
            编排多智能体系统综述、论断核验与跨库证据合成工作流
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div
            data-test="hub-quota-capsule"
            class="inline-flex items-center gap-2 rounded-full border border-black/10 bg-white/75 px-3 py-1 text-[11.5px] font-medium text-foreground shadow-xs backdrop-blur-md dark:border-white/15 dark:bg-slate-900/70"
          >
            <span class="text-muted-foreground tabular-nums">{{ billingQuotaText }}</span>
            <span class="text-muted-foreground/50" aria-hidden="true">·</span>
            <button
              type="button"
              data-test="run-demo-task"
              :disabled="demoRunning"
              class="inline-flex items-center gap-1 font-semibold text-primary transition-colors hover:text-primary/80 disabled:opacity-50"
              @click="handleRunDemoTask"
            >
              <Sparkles class="size-3" aria-hidden="true" />
              <span>{{ demoRunning ? "启动中…" : "运行免费示例" }}</span>
            </button>
          </div>

          <Button
            size="sm"
            variant="outline"
            data-test="new-task"
            class="rounded-full"
            @click="toggleCreateForm"
          >
            <component :is="showForm ? ChevronUp : Plus" :size="14" aria-hidden="true" />
            <span>{{ showForm ? "收起配置" : "高级配置" }}</span>
          </Button>
        </div>
      </div>

      <!-- 全宽快捷启动搜索舱 -->
      <form
        data-vp-interactive
        class="vp-search-shell mt-4 flex items-center gap-2 rounded-full p-1.5 pl-4"
        @submit.prevent="launchQuickTask(hubQuickText)"
      >
        <Search class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref="quickInputRef"
          v-model="hubQuickText"
          data-test="hub-quick-input"
          type="text"
          :placeholder="activeTilePlaceholder"
          aria-label="快速启动研究课题"
          class="min-w-0 flex-1 bg-transparent py-1.5 text-[13px] text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <button
          type="submit"
          data-test="hub-quick-submit"
          :disabled="hubLaunching"
          class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2563EB] to-[#10B981] px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-45"
        >
          <Loader2
            v-if="hubLaunching"
            class="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>{{ hubLaunching ? "正在调度…" : "启动研究任务" }}</span>
          <ArrowRight v-if="!hubLaunching" class="size-3.5" aria-hidden="true" />
        </button>
      </form>

      <!-- 6 等宽预设磁贴矩阵 -->
      <div class="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <button
          v-for="tile in COMMAND_HUB_TILES"
          :key="tile.id"
          type="button"
          data-vp-interactive
          :data-test="`hub-tile-${tile.id}`"
          :aria-pressed="selectedTileId === tile.id"
          :class="[
            'vp-glass-card group flex flex-col items-start gap-1.5 rounded-[16px] p-3 text-left transition-[transform,box-shadow] duration-150 hover:-translate-y-0.5',
            selectedTileId === tile.id || (selectedFormPreset === tile.id && showForm)
              ? 'ring-1 ring-primary/50'
              : '',
          ]"
          @click="handleTileClick(tile)"
        >
          <div class="flex w-full items-center gap-1.5">
            <component
              :is="TILE_ICONS[tile.id]"
              class="size-4 shrink-0 text-primary transition-transform duration-150 group-hover:scale-105"
              aria-hidden="true"
            />
            <span class="truncate text-[12.5px] font-semibold text-foreground">
              {{ tile.label }}
            </span>
          </div>
          <p class="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
            {{ tile.subtitle }}
          </p>
        </button>
      </div>
    </section>

    <ErrorBanner v-if="!showForm" :message="errorMessage" @dismiss="dismissError" />

    <!-- 折叠新建任务高级配置表单（内包于空间托盘） -->
    <AnimatedCollapse :open="showForm">
      <div class="vp-glass-tray rounded-[24px] p-4 sm:p-5">
        <TaskCreateForm
          :key="selectedFormPreset ?? 'base'"
          ref="formRef"
          :pending="submitting"
          :error="errorMessage"
          :show-byok-hint="errorByokHint"
          :documents="knowledge.documents"
          :draft-user-id="draftUserId"
          :initial-preset="effectiveFormPreset"
          :initial-source-task-id="derivedSourceTaskId"
          :initial-topic="derivedTopic"
          :initial-idea-summary="derivedIdeaSummary"
          :initial-document-ids="derivedDocIds"
          :initial-use-reference-library="derivedSource === 'library'"
          @submit="handleCreate"
          @dismiss-error="dismissError"
        />
      </div>
    </AnimatedCollapse>

    <!-- 唯一单排空间工具栏：状态胶囊筛选 + 待我处理提醒 + 搜索 + 视图切换 -->
    <div
      data-test="task-toolbar"
      class="flex flex-wrap items-center gap-2.5"
    >
      <div
        class="vp-glass-navbar inline-flex flex-wrap items-center gap-1 rounded-2xl px-2 py-1 sm:rounded-full"
        role="group"
        aria-label="按状态筛选"
      >
        <button
          v-for="option in FILTERS"
          :key="option.value"
          type="button"
          :data-test="`filter-${option.value}`"
          :title="option.hint"
          :aria-pressed="filter === option.value"
          :class="[
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
            filter === option.value
              ? 'bg-foreground text-background shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          ]"
          @click="filter = option.value"
        >
          <span
            v-if="FILTER_DOT_CLASS[option.value]"
            :class="['size-1.5 shrink-0 rounded-full', FILTER_DOT_CLASS[option.value]]"
            aria-hidden="true"
          />
          <span>{{ option.label }}</span>
          <span :data-test="option.statTestid" class="tabular-nums opacity-75">{{
            counts[option.key]
          }}</span>
        </button>
      </div>

      <div class="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full">
        <button
          type="button"
          data-test="attention-needs-me"
          class="inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs whitespace-nowrap transition-colors"
          :class="
            counts.needs_me > 0
              ? 'border-warning/40 bg-warning/12 text-warning hover:bg-warning/18'
              : 'border-black/10 bg-white/65 text-muted-foreground hover:text-foreground dark:border-white/12 dark:bg-white/[0.04]'
          "
          :aria-pressed="filter === 'needs-me'"
          @click="filter = filter === 'needs-me' ? 'all' : 'needs-me'"
        >
          <span class="font-medium">
            {{ counts.needs_me > 0 ? `${counts.needs_me} 项等待你的判断` : "暂无等待你的判断" }}
          </span>
          <span v-if="counts.needs_me > 0" class="opacity-80">
            {{ filter === "needs-me" ? "查看全部" : "查看" }} →
          </span>
        </button>

        <div class="vp-search-shell relative flex w-full items-center rounded-full px-3 sm:w-52">
          <Search
            :size="14"
            class="pointer-events-none shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            v-model="keyword"
            data-test="task-search"
            type="search"
            placeholder="搜索标题…（/）"
            aria-label="搜索任务标题"
            class="h-8 border-0 bg-transparent px-2 text-xs shadow-none focus-visible:ring-0"
          />
        </div>

        <div
          v-if="timelineTasks.length && store.listPage === 1"
          class="vp-glass-navbar inline-flex items-center rounded-full p-0.5"
          role="group"
          aria-label="切换任务视图"
        >
          <button
            type="button"
            data-test="view-mode-list"
            :aria-pressed="viewMode === 'list'"
            class="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors"
            :class="
              viewMode === 'list'
                ? 'bg-foreground text-background shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="viewMode = 'list'"
          >
            <LayoutGrid :size="13" aria-hidden="true" />
            <span>Bento 矩阵</span>
          </button>
          <button
            type="button"
            data-test="view-mode-timeline"
            :aria-pressed="viewMode === 'timeline'"
            class="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors"
            :class="
              viewMode === 'timeline'
                ? 'bg-foreground text-background shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="viewMode = 'timeline'"
          >
            <Clock :size="13" aria-hidden="true" />
            <span>时间线</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 可选时间线视图（默认收起，切换到时间线模式时展示） -->
    <div
      v-if="viewMode === 'timeline' && timelineTasks.length && store.listPage === 1"
      class="vp-glass-tray rounded-[24px] p-4"
    >
      <p class="px-2 pt-0.5 pb-2 text-xs text-muted-foreground">
        最近 {{ timelineTasks.length }} 个任务 · 点击卡片打开，拖拽 / 滚轮 / ←→ 浏览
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
        aria-label="最近任务时间线"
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
              <p class="text-[11px] font-medium tracking-wide uppercase opacity-80">研究任务</p>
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

    <!-- 骨架屏：首轮请求未回前立即占位，避免闪现空态（issue #77） -->
    <div
      v-if="showSkeleton"
      data-test="task-list-skeleton"
      class="grid grid-cols-1 gap-4 lg:grid-cols-2"
      aria-busy="true"
    >
      <div
        v-for="row in 4"
        :key="row"
        class="vp-glass-card space-y-3 rounded-[22px] p-5"
      >
        <div class="flex items-center justify-between gap-3">
          <div class="h-4 w-3/5 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
          <div class="h-5 w-16 animate-pulse rounded-full bg-muted/60 motion-reduce:animate-none" />
        </div>
        <div class="h-2.5 w-full animate-pulse rounded-full bg-muted/50 motion-reduce:animate-none" />
        <div class="flex items-center justify-between pt-2">
          <div class="h-3 w-24 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
          <div class="h-3 w-20 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
        </div>
      </div>
    </div>

    <!-- 真·空态（区别于筛选无结果；RECHECK-B3 加 !loading && !showSkeleton 守卫） -->
    <div
      v-else-if="loaded && !store.listLoading && !showSkeleton && !store.items.length && !isFiltered"
      class="vp-glass-tray rounded-[24px] p-6"
    >
      <EmptyState
        testid="empty-state"
        title="还没有研究任务"
        description="点击上方「一键跑示例」在 1 分钟内体验 PRISMA 初筛与带引用综述成稿（首次免扣免费额度）；或直接在上方科研指挥台输入课题。"
      >
        <template #icon>
          <Sparkles class="mb-1 size-6 text-primary" aria-hidden="true" />
        </template>
        <div class="mt-1 flex flex-wrap items-center justify-center gap-2">
          <Button
            size="sm"
            data-test="empty-run-demo"
            :disabled="demoRunning"
            @click="handleRunDemoTask"
          >
            <Loader2
              v-if="demoRunning"
              class="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <Sparkles v-else :size="14" aria-hidden="true" />
            <span>{{ demoRunning ? "正在启动示例…" : "一键运行示例任务（约 1 分钟出效果）" }}</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-test="empty-new-task"
            @click="toggleCreateForm"
          >
            <Plus :size="14" aria-hidden="true" />
            <span>输入自己的课题</span>
          </Button>
        </div>
      </EmptyState>
    </div>

    <!-- 筛选/搜索无结果 -->
    <div
      v-else-if="loaded && !store.listLoading && !searchPending && !rows.length"
      data-test="filtered-empty"
      class="vp-glass-tray rounded-[24px] px-4 py-10 text-center"
    >
      <p class="text-sm font-medium">没有符合条件的任务</p>
      <p class="mt-1 text-xs text-muted-foreground">
        {{
          filter === "needs-me"
            ? "当前没有需要你处理的任务，可以切回「全部」看看。"
            : "试试换个关键词，或切回「全部」。"
        }}
      </p>
      <Button
        variant="outline"
        size="sm"
        class="mt-3 rounded-full"
        data-test="reset-filters"
        @click="
          filter = 'all';
          keyword = '';
        "
      >
        清除筛选
      </Button>
    </div>

    <!-- 2×2 空间呼吸 Bento 任务网格 -->
    <div
      v-else-if="!(viewMode === 'timeline' && timelineTasks.length && store.listPage === 1)"
      data-test="task-bento-grid"
      class="grid grid-cols-1 gap-4 lg:grid-cols-2"
    >
      <TaskBentoCard
        v-for="(row, rowIndex) in rows"
        :key="row.task.task_id"
        :task="row.task"
        :snapshot="snapshots[row.task.task_id] ?? null"
        :pending-action="pendingCardActions[row.task.task_id] ?? null"
        :data-kb-focused="focusedTaskIndex === rowIndex ? 'true' : undefined"
        :class="
          focusedTaskIndex === rowIndex
            ? 'ring-2 ring-primary/45 ring-offset-2 ring-offset-transparent'
            : ''
        "
        @open="openTask"
        @approve="quickApprove"
        @resume="quickResume"
        @download-docx="quickDocx"
      />
    </div>

    <!-- 分页 -->
    <div
      v-if="!store.listLoading && rows.length > 0 && store.listTotal > store.PAGE_SIZE"
      class="mt-4 flex flex-wrap items-center justify-between gap-2"
    >
      <span class="text-xs text-muted-foreground tabular-nums" data-test="task-page-summary">
        共 {{ store.listTotal }} 个任务 · 第 {{ store.listPage }} / {{ totalPages }} 页
      </span>
      <Pagination
        :model-value="store.listPage"
        :total-pages="totalPages"
        aria-label="任务分页"
        @update:model-value="onPageChange"
      />
    </div>
  </section>
</template>
