<script setup lang="ts">
import { computed } from "vue";
import { ArrowRight, CheckCircle2, FileDown, FileText, Play } from "lucide-vue-next";

import type { Artifact, TaskSnapshot, TaskStatus, TaskSummary } from "@/api/types";
import TaskStatusIcon from "@/components/tasks/TaskStatusIcon.vue";
import {
  formatDateTime,
  isActive,
  isTerminal,
  needsUserAction,
  splitTaskTitle,
  taskProgress,
} from "@/utils/task-status";

const props = defineProps<{
  task: TaskSummary;
  snapshot?: TaskSnapshot | null;
  pendingAction?: "approve" | "resume" | "docx" | null;
}>();

const emit = defineEmits<{
  open: [taskId: string];
  approve: [taskId: string];
  resume: [taskId: string];
  downloadDocx: [payload: { taskId: string; artifactId: string; filename: string }];
}>();

const STATUS_LABEL: Record<TaskStatus, string> = {
  created: "已创建",
  planning: "生成规划中",
  waiting_approval: "待确认规划",
  running: "运行中",
  retrying: "重试中",
  paused: "已暂停",
  reviewing: "质量评审中",
  waiting_human: "待人工确认",
  completed: "已完成",
  failed: "已失败",
  cancelled: "已取消",
};

const PRESET_LABEL: Record<string, string> = {
  literature_review: "文献综述",
  research_gaps: "研究空白",
  verify_citations: "引文核验",
  citation_snowballing: "引文滚雪球",
  thesis_proposal: "开题报告",
};

const titleParts = computed(() => splitTaskTitle(props.task.title));
const active = computed(() => isActive(props.task.status));
const terminal = computed(() => isTerminal(props.task.status));
const needsAction = computed(() => needsUserAction(props.task.status));
const isDone = computed(() => props.task.status === "completed");
const isFailedOrCancelled = computed(
  () => props.task.status === "failed" || props.task.status === "cancelled",
);

const statusText = computed(() => STATUS_LABEL[props.task.status] ?? props.task.status);
const presetLabel = computed(() => {
  const preset = props.snapshot?.workflow_preset;
  if (!preset) return "多智能体任务";
  return PRESET_LABEL[preset] ?? preset;
});

const subtasks = computed(() => props.snapshot?.subtasks ?? []);
const completedSubtasksCount = computed(
  () => subtasks.value.filter((s) => s.status === "completed").length,
);

const progressPercent = computed(() => {
  if (subtasks.value.length > 0) {
    return Math.round((completedSubtasksCount.value / subtasks.value.length) * 100);
  }
  return taskProgress(props.task.status);
});

const visibleSubtasks = computed(() => subtasks.value.slice(0, 4));

const docxArtifact = computed<Artifact | null>(() => {
  const list = props.snapshot?.artifacts ?? [];
  return list.find((item) => item.kind === "docx") ?? null;
});

const verifiedRateLabel = computed<string | null>(() => {
  const stats = props.snapshot?.review_report?.claim_stats;
  if (!stats) return null;
  if (typeof stats.supported_rate === "number") {
    const pct = stats.supported_rate <= 1 ? Math.round(stats.supported_rate * 100) : Math.round(stats.supported_rate);
    return `${pct}% 引文已核验`;
  }
  if (typeof stats.total === "number" && stats.total > 0 && typeof stats.supported === "number") {
    return `${Math.round((stats.supported / stats.total) * 100)}% 引文已核验`;
  }
  return null;
});

const bibliographyCount = computed<number | null>(() => {
  const bib = props.snapshot?.review_report?.bibliography;
  return Array.isArray(bib) ? bib.length : null;
});

const planNodeCount = computed(() => props.snapshot?.plan?.nodes?.length ?? 0);
const acceptanceCount = computed(() => props.snapshot?.plan?.acceptance_criteria?.length ?? 0);

const statusPillClass = computed(() => {
  if (active.value) {
    return "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:border-sky-400/35 dark:bg-sky-400/15 dark:text-sky-200";
  }
  if (needsAction.value) {
    return "border-amber-500/35 bg-amber-500/14 text-amber-800 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-200";
  }
  if (isDone.value) {
    return "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/15 dark:text-emerald-200";
  }
  if (props.task.status === "failed") {
    return "border-destructive/35 bg-destructive/10 text-destructive dark:border-red-400/40 dark:text-red-300";
  }
  return "border-black/10 bg-black/[0.04] text-muted-foreground dark:border-white/15 dark:bg-white/[0.06]";
});

function subtaskPillLabel(status: string): string {
  if (status === "completed") return "已完成 ✓";
  if (status === "running" || status === "retrying") return "进行中";
  if (status === "failed") return "异常";
  return "等待中";
}
</script>

<template>
  <article
    :data-test="`task-row-${task.task_id}`"
    :class="[
      'vp-glass-card group relative flex cursor-pointer flex-col justify-between gap-4 rounded-[22px] p-5 text-left transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5',
      active ? 'vp-bento-card--running' : '',
    ]"
    @click="emit('open', task.task_id)"
  >
    <!-- 顶部行：标题 + 状态胶囊 / .docx 快捷导出 -->
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <h3
            data-test="task-title-main"
            class="line-clamp-2 text-[15px] font-semibold leading-snug tracking-tight text-foreground"
            :title="task.title"
          >
            {{ titleParts.main || task.title }}
          </h3>
        </div>
        <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted-foreground">
          <span>{{ presetLabel }}</span>
          <span aria-hidden="true">·</span>
          <span class="tabular-nums">{{ formatDateTime(task.updated_at || task.created_at) }}</span>
          <template v-if="titleParts.meta">
            <span aria-hidden="true">·</span>
            <span
              data-test="task-title-meta"
              class="truncate text-muted-foreground/80"
            >
              {{ titleParts.meta }}
            </span>
          </template>
        </p>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <!-- 已完成且存在 .docx 产物时：快捷导出按钮 -->
        <button
          v-if="isDone && docxArtifact"
          type="button"
          :data-test="`quick-docx-${task.task_id}`"
          aria-label="导出 Word 文档"
          :disabled="pendingAction === 'docx'"
          class="inline-flex items-center gap-1 rounded-full border border-black/10 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-xs transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/15 dark:bg-slate-900/75"
          @click.stop="
            emit('downloadDocx', {
              taskId: task.task_id,
              artifactId: docxArtifact.artifact_id,
              filename: docxArtifact.download_name || docxArtifact.filename || 'review.docx',
            })
          "
        >
          <FileDown class="size-3.5 text-primary" aria-hidden="true" />
          <span>.docx</span>
        </button>

        <!-- 状态徽标胶囊：仅终态带 terminal-status-label；非终态用普通标签 -->
        <span
          :class="[
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
            statusPillClass,
          ]"
        >
          <TaskStatusIcon :status="task.status" />
          <span v-if="terminal" data-test="terminal-status-label">{{ statusText }}</span>
          <span v-else>{{ statusText }}</span>
        </span>
      </div>
    </div>

    <!-- 主体内容区：按四态精准分层 -->
    <!-- 1) 进行中（仅此处渲染 role="progressbar"） -->
    <div v-if="active" class="space-y-3">
      <div class="flex items-center justify-between text-[12px]">
        <span class="font-medium text-foreground">
          {{ subtasks.length > 0 ? `执行节点进度 ${completedSubtasksCount} / ${subtasks.length}` : '正在协同调度智能体' }}
        </span>
        <span class="font-semibold text-primary tabular-nums">{{ progressPercent }}%</span>
      </div>

      <div
        role="progressbar"
        :aria-valuenow="progressPercent"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="`任务进度 ${progressPercent}%`"
        class="h-2 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.09]"
      >
        <div
          class="h-full rounded-full bg-gradient-to-r from-[#2563EB] via-[#0EA5E9] to-[#10B981] transition-[width] duration-300"
          :style="{ width: `${Math.max(progressPercent, 8)}%` }"
        />
      </div>

      <div v-if="visibleSubtasks.length > 0" class="flex flex-wrap gap-1.5">
        <span
          v-for="node in visibleSubtasks"
          :key="node.node_id"
          class="inline-flex max-w-[165px] items-center gap-1 truncate rounded-lg border border-black/8 bg-white/70 px-2 py-1 text-[11px] text-foreground dark:border-white/10 dark:bg-white/[0.05]"
        >
          <span class="truncate">{{ node.title }}</span>
          <span class="shrink-0 text-muted-foreground tabular-nums">
            {{ subtaskPillLabel(node.status) }}
          </span>
        </span>
      </div>
      <p v-else class="text-[11.5px] text-muted-foreground">
        智能体正在检索学术文献并构建证据图谱…
      </p>
    </div>

    <!-- 2) 待我处理（审批规划 / 暂停恢复 / 人工介入） -->
    <div v-else-if="needsAction" class="space-y-2.5">
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-if="task.status === 'waiting_approval'"
          type="button"
          :data-test="`quick-approve-${task.task_id}`"
          aria-label="批准规划"
          :disabled="pendingAction === 'approve'"
          class="vp-amber-approve-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] disabled:opacity-60"
          @click.stop="emit('approve', task.task_id)"
        >
          <span>{{ pendingAction === 'approve' ? '正在提交…' : '批准规划' }}</span>
          <ArrowRight class="size-3.5" aria-hidden="true" />
        </button>

        <button
          v-else-if="task.status === 'paused'"
          type="button"
          :data-test="`quick-resume-${task.task_id}`"
          aria-label="恢复任务"
          :disabled="pendingAction === 'resume'"
          class="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3.5 py-1.5 text-[12px] font-semibold text-amber-800 transition-colors hover:bg-amber-500/25 disabled:opacity-60 dark:border-amber-400/45 dark:text-amber-200"
          @click.stop="emit('resume', task.task_id)"
        >
          <Play class="size-3.5" aria-hidden="true" />
          <span>{{ pendingAction === 'resume' ? '恢复中…' : '恢复执行' }}</span>
        </button>
      </div>

      <p class="text-[12px] leading-relaxed text-muted-foreground">
        <template v-if="task.status === 'waiting_approval' && planNodeCount > 0">
          协议草案已就绪：共 <span class="font-medium text-foreground tabular-nums">{{ planNodeCount }}</span> 个执行节点
          <template v-if="acceptanceCount > 0">
            · <span class="tabular-nums">{{ acceptanceCount }}</span> 条验收规则
          </template>
          ，批准后立即开始检索与撰写。
        </template>
        <template v-else-if="task.status === 'waiting_human'">
          {{ snapshot?.waiting_reason || '需人工补充文献语料或处理异常节点后继续执行。' }}
        </template>
        <template v-else-if="task.status === 'paused'">
          任务已安全挂起，可随时一键恢复断点执行。
        </template>
        <template v-else>
          研究规划与核验标准已生成，请确认后启动协同工作流。
        </template>
      </p>
    </div>

    <!-- 3) 已完成：真实核验微标 + PRISMA 微缩三步流向图 -->
    <div v-else-if="isDone" class="flex items-center justify-between gap-3">
      <div class="min-w-0 flex-1 space-y-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <span
            v-if="verifiedRateLabel"
            class="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 tabular-nums dark:border-emerald-400/30 dark:text-emerald-300"
          >
            <CheckCircle2 class="size-3.5" aria-hidden="true" />
            {{ verifiedRateLabel }}
          </span>
          <span
            v-if="bibliographyCount !== null"
            class="inline-flex items-center gap-1 rounded-full border border-black/10 bg-white/75 px-2.5 py-1 text-[11px] font-medium text-foreground tabular-nums dark:border-white/12 dark:bg-white/[0.06]"
          >
            <FileText class="size-3 text-primary" aria-hidden="true" />
            PRISMA 纳入 {{ bibliographyCount }} 篇
          </span>
          <span
            v-if="!verifiedRateLabel && bibliographyCount === null"
            class="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
          >
            ✓ 综述报告已就绪
          </span>
        </div>

        <p class="text-[11.5px] text-muted-foreground">
          {{
            docxArtifact
              ? '支持查看逐句证据溯源视图或直接导出 Word 排版终稿。'
              : '点击进入任务详情查看综述正文、引文核验表与 PRISMA 漏斗。'
          }}
        </p>
      </div>

      <!-- 微缩三步 PRISMA 流向小卡（纯矢量三格示意 + 真实纳入数标注） -->
      <div
        class="hidden shrink-0 flex-col items-center gap-1.5 rounded-xl border border-black/8 bg-white/65 px-2.5 py-2 sm:flex dark:border-white/10 dark:bg-white/[0.04]"
        aria-hidden="true"
      >
        <div class="flex items-center gap-1">
          <span class="h-3.5 w-3.5 rounded-[4px] border border-sky-500/30 bg-sky-500/10" />
          <span class="h-px w-2 bg-slate-400/60 dark:bg-slate-500/60" />
          <span class="h-3.5 w-3.5 rounded-[4px] border border-cyan-500/30 bg-cyan-500/10" />
          <span class="h-px w-2 bg-slate-400/60 dark:bg-slate-500/60" />
          <span class="h-3.5 w-3.5 rounded-[4px] border border-emerald-500/45 bg-emerald-500/20" />
        </div>
        <span class="text-[10px] font-medium text-muted-foreground tabular-nums">
          {{ bibliographyCount !== null ? `纳入 ${bibliographyCount} 篇` : 'PRISMA' }}
        </span>
      </div>
    </div>

    <!-- 4) 失败 / 已取消 -->
    <div v-else-if="isFailedOrCancelled" class="space-y-2">
      <p class="line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
        {{
          snapshot?.error ||
            (task.status === 'failed'
              ? '部分执行节点遇到异常并已安全止损，可查看详细报错并重试节点。'
              : '该研究任务已主动终止，保留当前已生成的中间产物与记录。')
        }}
      </p>
    </div>

    <!-- 底部操作栏：每卡有且仅有一个 aria-label="打开" 按钮 -->
    <div class="flex items-center justify-between gap-3 border-t border-black/8 pt-3 text-[12px] dark:border-white/10">
      <template v-if="isDone">
        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-test="open-task-btn"
            aria-label="打开"
            class="inline-flex shrink-0 items-center gap-1 font-medium text-primary transition-colors hover:text-primary/80"
            @click.stop="emit('open', task.task_id)"
          >
            <span>查看综述摘要</span>
          </button>
          <template v-if="docxArtifact">
            <span class="h-3 w-px bg-black/12 dark:bg-white/15" aria-hidden="true" />
            <button
              type="button"
              aria-label="下载 Word 报告"
              :disabled="pendingAction === 'docx'"
              class="inline-flex shrink-0 items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              @click.stop="
                emit('downloadDocx', {
                  taskId: task.task_id,
                  artifactId: docxArtifact.artifact_id,
                  filename: docxArtifact.download_name || docxArtifact.filename || 'review.docx',
                })
              "
            >
              <span>下载报告 (.docx)</span>
            </button>
          </template>
        </div>
        <span class="truncate text-[11px] text-muted-foreground tabular-nums">
          修订版 r{{ task.revision }}
        </span>
      </template>

      <template v-else>
        <span class="truncate text-[11px] text-muted-foreground tabular-nums">
          {{ planNodeCount > 0 ? `${planNodeCount} 个协同节点` : `修订版 r${task.revision}` }}
        </span>

        <button
          type="button"
          data-test="open-task-btn"
          aria-label="打开"
          class="inline-flex shrink-0 items-center gap-1 font-medium text-primary transition-colors hover:text-primary/80"
          @click.stop="emit('open', task.task_id)"
        >
          <span>{{ active ? '进入实时工作台' : needsAction ? '查看规划详情' : '查看诊断详情' }}</span>
          <ArrowRight class="size-3.5" aria-hidden="true" />
        </button>
      </template>
    </div>
  </article>
</template>
