<script lang="ts">
import { ref } from "vue";

import { taskApi } from "@/api/tasks";
import type { TaskStatus } from "@/api/types";
import { needsUserAction } from "@/utils/task-status";

const STORAGE_KEY = "vp:global-prompt:active-tasks";
const MAX_STORED_TASKS = 3;
const POLL_MS = 4000;

/** 仅对已知的活跃推进态任务发起 4s 轮询，彻底屏蔽损坏或未知脏状态 */
const POLLABLE_STATUSES = new Set<string>([
  "created",
  "planning",
  "running",
  "retrying",
  "paused",
  "reviewing",
]);

/** 进行中任务条（最多保留 3 条，新的在前） */
interface ActiveTask {
  task_id: string;
  title: string;
  status: string;
}

const sharedActiveTasks = ref<ActiveTask[]>([]);
let optimisticSeq = 0;
let pollTimer: number | null = null;
let mountedCount = 0;
let hasHydratedFromStorage = false;
/** 生命周期代次令牌：末次实例卸载归零时递增，拦截跨卸载-重建边界的过期轮询回包 */
let sessionEpoch = 0;

function isTaskPollable(status: string): boolean {
  return POLLABLE_STATUSES.has(status);
}

function isPriorityTask(task: ActiveTask): boolean {
  return isTaskPollable(task.status) || needsUserAction(task.status as TaskStatus);
}

/**
 * 截断至最多 3 条：
 * 1) 保证最新提交的头部任务在列；
 * 2) 优先保留活跃态/待操作任务，避免老运行任务被已完成任务挤掉；
 * 3) 剩余槽位按从新到旧补齐并保持原有先后顺序。
 */
function trimActiveTasks(tasks: ActiveTask[]): ActiveTask[] {
  if (tasks.length <= MAX_STORED_TASKS) return tasks;

  const selected = new Set<number>([0]);
  for (let i = 1; i < tasks.length && selected.size < MAX_STORED_TASKS; i += 1) {
    if (isPriorityTask(tasks[i])) {
      selected.add(i);
    }
  }
  for (let i = 1; i < tasks.length && selected.size < MAX_STORED_TASKS; i += 1) {
    if (!selected.has(i)) {
      selected.add(i);
    }
  }
  return tasks.filter((_, idx) => selected.has(idx));
}

function loadStoredTasks(): ActiveTask[] {
  if (typeof sessionStorage === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is ActiveTask =>
        Boolean(item) &&
        typeof item.task_id === "string" &&
        typeof item.title === "string" &&
        typeof item.status === "string",
    );
    return trimActiveTasks(valid);
  } catch {
    return [];
  }
}

function saveStoredTasks(tasks: ActiveTask[]) {
  if (typeof sessionStorage === "undefined") return;
  try {
    const persisted = tasks.filter((item) => item.status !== "creating");
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimActiveTasks(persisted)));
  } catch {
    // 隐私模式或配额满时静默降级
  }
}

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function pollOnce() {
  const epoch = sessionEpoch;
  const pending = sharedActiveTasks.value.filter((item) => isTaskPollable(item.status));
  if (!pending.length) {
    stopPolling();
    return;
  }
  await Promise.all(
    pending.map(async (item) => {
      try {
        const snapshot = await taskApi.get(item.task_id);
        if (epoch !== sessionEpoch || mountedCount === 0) return;
        const target = sharedActiveTasks.value.find((t) => t.task_id === item.task_id);
        if (target) {
          target.status = snapshot.status;
        }
      } catch {
        // 单条轮询失败静默：下一轮继续
      }
    }),
  );
  if (epoch !== sessionEpoch || mountedCount === 0) return;
  saveStoredTasks(sharedActiveTasks.value);
  if (!sharedActiveTasks.value.some((item) => isTaskPollable(item.status))) {
    stopPolling();
  }
}

function startPolling() {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(pollOnce, POLL_MS);
  void pollOnce();
}

function addOptimisticTask(title: string): string {
  optimisticSeq += 1;
  const tempId = `optimistic-task-${optimisticSeq}`;
  sharedActiveTasks.value = trimActiveTasks([
    { task_id: tempId, title, status: "creating" },
    ...sharedActiveTasks.value,
  ]);
  return tempId;
}

function resolveOptimisticTask(tempId: string, task: ActiveTask) {
  const exists = sharedActiveTasks.value.some((item) => item.task_id === tempId);
  if (exists) {
    sharedActiveTasks.value = trimActiveTasks(
      sharedActiveTasks.value
        .filter((item) => item.task_id !== task.task_id)
        .map((item) => (item.task_id === tempId ? task : item)),
    );
    saveStoredTasks(sharedActiveTasks.value);
    if (isTaskPollable(task.status)) {
      startPolling();
    }
    return;
  }
  addTask(task);
}

function addTask(task: ActiveTask) {
  const deduped = sharedActiveTasks.value.filter((item) => item.task_id !== task.task_id);
  sharedActiveTasks.value = trimActiveTasks([task, ...deduped]);
  saveStoredTasks(sharedActiveTasks.value);
  if (isTaskPollable(task.status)) {
    startPolling();
  }
}

function removeTask(taskId: string) {
  sharedActiveTasks.value = sharedActiveTasks.value.filter((item) => item.task_id !== taskId);
  saveStoredTasks(sharedActiveTasks.value);
  if (!sharedActiveTasks.value.some((item) => isTaskPollable(item.status))) {
    stopPolling();
  }
}

function restoreTask(task: ActiveTask, index: number) {
  const deduped = sharedActiveTasks.value.filter((item) => item.task_id !== task.task_id);
  const next = deduped.slice();
  next.splice(Math.min(index, next.length), 0, task);
  sharedActiveTasks.value = trimActiveTasks(next);
  saveStoredTasks(sharedActiveTasks.value);
  if (isTaskPollable(task.status)) {
    startPolling();
  }
}
</script>

<script setup lang="ts">
/**
 * 全局 AI 入口（Issue #8 P0/P1）：侧栏一句话创建综述任务。
 *
 * P0：展开态 BePromptInput 紧凑版（Enter 直提交）；折叠态 Sparkles 圆按钮。
 * P1：① 提交前意图分类（fail-open）——非综述请求就地提示；② 提交后不跳页，
 * 入口内显示进行中任务条（4s 轮询，按状态精确分流并持久化至 sessionStorage，最多 3 条）。
 */
import { getActivePinia } from "pinia";
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useRouter } from "vue-router";
import { Loader2, Sparkles, X } from "lucide-vue-next";

import BePromptInput from "@/components/motion/BePromptInput.vue";
import { classifyIntent } from "@/api/intent";
import { listLLMCredentials } from "@/api/llm-credentials";
import {
  GLOBAL_PROMPT_PRESETS,
  getWorkflowPreset,
} from "@/config/workflow-presets";
import type { WorkflowPreset } from "@/api/types";
import { describeTaskCreateError } from "@/lib/task-create-error";
import { toastInfo } from "@/lib/toast";
import { useChatStore } from "@/stores/chat";
import { useTaskStore } from "@/stores/tasks";
import {
  REFERENCE_IMPORT_PREFILL_KEY,
  detectDirectRouteIntent,
} from "@/utils/prompt-router";
import { taskStatusLabel } from "@/utils/task-status";

const props = defineProps<{ collapsed: boolean }>();
const emit = defineEmits<{ expand: []; navigate: [] }>();

const router = useRouter();
const topic = ref("");
/** 用户手动点选锁定的预设；null 表示交由 classifyIntent 自动识别。 */
const lockedPreset = ref<WorkflowPreset | null>(null);
const submitting = ref(false);
const error = ref<string | null>(null);
/** Issue #165：额度/平台模型不可用时引导切换 BYOK（我的模型） */
const errorByok = ref(false);

function clearError() {
  error.value = null;
  errorByok.value = false;
}

if (mountedCount === 0 && !hasHydratedFromStorage) {
  sharedActiveTasks.value = loadStoredTasks();
  hasHydratedFromStorage = true;
}

const activeTasks = sharedActiveTasks;

const activePlaceholder = computed(() =>
  lockedPreset.value
    ? getWorkflowPreset(lockedPreset.value).promptPlaceholder
    : getWorkflowPreset("literature_review").promptPlaceholder,
);

function togglePreset(presetId: WorkflowPreset) {
  lockedPreset.value = lockedPreset.value === presetId ? null : presetId;
}

const pendingCount = computed(
  () => activeTasks.value.filter((item) => isTaskPollable(item.status)).length,
);

async function submit(value: string) {
  const text = value.trim();
  if (!text || submitting.value) return;
  submitting.value = true;
  clearError();
  let tempTaskId: string | null = null;
  const prevText = text;
  try {
    // Wave 2A #148 #1：未手动锁定预设前，优先识别直达意图（题录/DOI → 导入预填、草稿预审 → /review）
    if (!lockedPreset.value) {
      const direct = detectDirectRouteIntent(text);
      if (direct?.kind === "import_references") {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(REFERENCE_IMPORT_PREFILL_KEY, direct.content);
        }
        topic.value = "";
        emit("navigate");
        toastInfo("已识别题录内容，已跳转导入页预填");
        void router.push({ name: "reference-import" });
        return;
      }
      if (direct?.kind === "manuscript_review") {
        topic.value = "";
        emit("navigate");
        void router.push({ name: "manuscript-review" });
        return;
      }
    }

    // 0ms 插入乐观队列项并释放输入，避免建任务串行请求期（2~4s）无反馈
    topic.value = "";
    tempTaskId = addOptimisticTask(text.slice(0, 60));

    // P1-1 意图分类（fail-open：后端不可用时回落 literature_review）
    const intent = await classifyIntent(text);
    if (intent.intent !== "literature_review" && !lockedPreset.value) {
      removeTask(tempTaskId);
      tempTaskId = null;
      if (getActivePinia()) {
        const chatStore = useChatStore();
        emit("navigate");
        void chatStore.askInShell(text);
        return;
      }
      if (!topic.value.trim()) {
        topic.value = prevText;
      }
      error.value = "当前入口只支持文献综述任务；其他自动化能力在路上，敬请期待。";
      errorByok.value = false;
      return;
    }

    // 默认 BYOK 继承：用户设有默认活跃凭据时自动透传 llm_credential_id
    let defaultCredentialId: string | undefined;
    try {
      const credentials = await listLLMCredentials();
      const activeDefault = Array.isArray(credentials)
        ? credentials.find((item) => item.is_default && item.status === "active")
        : undefined;
      if (activeDefault) {
        defaultCredentialId = activeDefault.credential_id;
      }
    } catch {
      // 凭据读取失败时降级使用平台默认模型，不阻塞创建
    }

    const resolvedPreset = getWorkflowPreset(
      lockedPreset.value ?? intent.workflow_preset ?? "literature_review",
    );
    const created = await taskApi.create({
      topic: intent.topic,
      keywords: intent.keywords.length ? intent.keywords : [text.slice(0, 30)],
      workflow_preset: resolvedPreset.id,
      max_documents: resolvedPreset.defaults.maxDocuments,
      verify_references: resolvedPreset.defaults.verifyReferences,
      ...(defaultCredentialId ? { llm_credential_id: defaultCredentialId } : {}),
    });
    // P1-2 不跳页：原位替换乐观条目并持久化、开始轮询状态；同步刷新任务列表与计数（#147 #4）
    resolveOptimisticTask(tempTaskId, {
      task_id: created.task_id,
      title: intent.topic,
      status: created.status,
    });
    tempTaskId = null;
    if (getActivePinia()) {
      const taskStore = useTaskStore();
      void taskStore.loadList(1).catch(() => undefined);
      void taskStore.loadCounts().catch(() => undefined);
    }
  } catch (err) {
    if (tempTaskId) {
      removeTask(tempTaskId);
      tempTaskId = null;
    }
    if (!topic.value.trim()) {
      topic.value = prevText;
    }
    const hint = describeTaskCreateError(err);
    error.value = hint.message || "任务创建失败";
    errorByok.value = hint.suggestByok;
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  if (mountedCount === 0 && !hasHydratedFromStorage) {
    sharedActiveTasks.value = loadStoredTasks();
    hasHydratedFromStorage = true;
  }
  mountedCount += 1;
  if (sharedActiveTasks.value.some((item) => isTaskPollable(item.status))) {
    startPolling();
  }
});

onBeforeUnmount(() => {
  mountedCount = Math.max(0, mountedCount - 1);
  if (mountedCount === 0) {
    sessionEpoch += 1;
    stopPolling();
    sharedActiveTasks.value = [];
    hasHydratedFromStorage = false;
  }
});

function dismissTask(taskId: string) {
  const index = sharedActiveTasks.value.findIndex((item) => item.task_id === taskId);
  if (index < 0) return;
  const removed = sharedActiveTasks.value[index]!;
  if (removed.status === "creating") return;
  removeTask(taskId);
  toastInfo(`已移除「${removed.title}」`, {
    duration: 5000,
    action: {
      label: "撤回",
      onClick: () => {
        restoreTask(removed, index);
      },
    },
  });
}

function navigateToTask(item: ActiveTask) {
  if (item.status === "creating") return;
  emit("navigate");
  void router.push(`/tasks/${item.task_id}`);
}

function taskRowClass(status: string): string {
  if (status === "failed") {
    return "border-destructive/30 bg-destructive/5 text-destructive";
  }
  if (status === "waiting_human") {
    return "cursor-pointer border-warning/35 bg-warning/10 text-warning hover:bg-warning/15";
  }
  if (status === "waiting_approval") {
    return "cursor-pointer border-emerald-500/30 bg-emerald-500/5 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400";
  }
  if (status === "completed") {
    return "cursor-pointer border-border bg-muted/30 text-foreground hover:bg-muted/50";
  }
  return "cursor-pointer border-border bg-muted/30 text-muted-foreground hover:bg-muted/50";
}
</script>

<template>
  <!-- 折叠态：Sparkles 圆按钮（有进行中任务时角标计数） -->
  <button
    v-if="props.collapsed"
    type="button"
    data-test="global-prompt-collapsed"
    class="relative mx-auto mb-1 mt-1 flex size-9 items-center justify-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    title="一句话开始一篇综述"
    aria-label="一句话开始一篇综述"
    @click="emit('expand')"
  >
    <Sparkles class="size-4" />
    <span
      v-if="pendingCount"
      data-test="global-prompt-badge"
      class="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-primary text-[9px] font-semibold tabular-nums text-primary-foreground"
    >
      {{ pendingCount }}
    </span>
  </button>

  <!-- 展开态：预设 Chip + 紧凑输入条 + 进行中任务条 -->
  <div v-else class="px-2 pb-1 pt-1">
    <div
      class="mb-1.5 flex flex-wrap items-center gap-1"
      role="group"
      aria-label="选择工作流预设"
    >
      <button
        v-for="preset in GLOBAL_PROMPT_PRESETS"
        :key="preset.id"
        type="button"
        :data-test="`global-preset-${preset.id}`"
        :aria-pressed="lockedPreset === preset.id"
        :title="preset.description"
        :class="[
          'rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors',
          lockedPreset === preset.id
            ? 'border-primary bg-primary/10 text-primary'
            : 'border-border bg-background text-muted-foreground hover:text-foreground',
        ]"
        @click="togglePreset(preset.id)"
      >
        {{ preset.shortLabel }}
      </button>
      <span
        v-if="lockedPreset === null"
        data-test="global-preset-auto-hint"
        class="px-1 text-[10px] text-muted-foreground"
      >
        未选 = 自动识别
      </span>
    </div>
    <BePromptInput
      v-model="topic"
      data-test="global-prompt"
      :placeholder="activePlaceholder"
      hint="Enter 创建任务"
      min-height="3.5rem"
      :submit-on-enter="true"
      compact
      :submitting="submitting"
      class="text-xs"
      @submit="submit"
    />
    <div
      v-if="error"
      data-test="global-prompt-error"
      role="alert"
      class="mt-1 flex items-start justify-between gap-1.5 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1 text-[11px] leading-4 text-destructive"
    >
      <span class="min-w-0 flex-1 space-y-0.5">
        <span class="line-clamp-3 break-words" :title="error">{{ error }}</span>
        <!-- Issue #165：额度耗尽 / 平台模型不可用时给出可行动入口 -->
        <a
          v-if="errorByok"
          data-test="global-prompt-byok-link"
          href="/settings/models"
          class="block font-medium underline underline-offset-2"
        >
          前往「我的模型」添加自带 API Key →
        </a>
      </span>
      <button
        type="button"
        data-test="global-prompt-error-dismiss"
        class="shrink-0 rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="关闭错误提示"
        @click="clearError"
      >
        <X class="size-3" />
      </button>
    </div>

    <!-- 进行中任务条（P1-2 流式回显） -->
    <ul v-if="activeTasks.length" class="mt-1.5 flex flex-col gap-1">
      <li v-for="item in activeTasks" :key="item.task_id">
        <div
          data-test="global-prompt-task"
          class="group flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] leading-4 transition-colors"
          :class="taskRowClass(item.status)"
          @click="navigateToTask(item)"
        >
          <Loader2
            v-if="item.status === 'creating'"
            class="size-3 shrink-0 animate-spin text-primary motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 truncate" :title="item.title">
            <template v-if="item.status === 'creating'">创建中… {{ item.title }}</template>
            <template v-else-if="item.status === 'failed'">✗ {{ item.title }}（执行失败）</template>
            <template v-else-if="item.status === 'waiting_human'">! {{ item.title }}（待人工介入）</template>
            <template v-else-if="item.status === 'waiting_approval'">
              ✓ {{ item.title }}（规划已生成）
            </template>
            <template v-else-if="item.status === 'completed'">✓ {{ item.title }}（已完成）</template>
            <template v-else-if="item.status === 'cancelled'">— {{ item.title }}（已终止）</template>
            <template v-else-if="item.status === 'planning' || item.status === 'created'">
              规划中… {{ item.title }}
            </template>
            <template v-else>{{ taskStatusLabel(item.status) }}… {{ item.title }}</template>
          </span>
          <button
            v-if="item.status !== 'creating'"
            type="button"
            class="shrink-0 rounded p-0.5 text-muted-foreground opacity-75 transition-opacity hover:text-foreground focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 motion-reduce:transition-none"
            aria-label="移除"
            @click.stop="dismissTask(item.task_id)"
          >
            <X class="size-3" />
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
