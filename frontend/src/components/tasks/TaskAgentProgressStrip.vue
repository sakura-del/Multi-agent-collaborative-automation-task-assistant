<script setup lang="ts">
/**
 * 界面 5-2 左列第一舱：多智能体实时进度（~116px 紧凑通透条）。
 *
 * 彻底删除底部旧版「修订/时间/模型/批注」尾栏与 4 智能体外层白框，
 * 将 4 枚开口进度弧圆环直接通透排布于玻璃底面上，隐藏常态重连噪音。
 */
import { computed } from "vue";
import { Motion, useReducedMotion } from "motion-v";

import agentBiasUrl from "@/assets/glass/agents/agent-bias-detector.webp";
import agentCitationUrl from "@/assets/glass/agents/agent-citation-validator.webp";
import agentClaimUrl from "@/assets/glass/agents/agent-claim-extractor.webp";
import agentSynthesisUrl from "@/assets/glass/agents/agent-synthesis-weaver.webp";
import AgentProgressBadge, { type AgentBadgeKind } from "@/components/auth/AgentProgressBadge.vue";
import TaskShareButton from "@/components/tasks/TaskShareButton.vue";
import TaskToolbar from "@/components/tasks/TaskToolbar.vue";
import { SPRING_LAYOUT } from "@/lib/ease";
import type { SubtaskStatus, TaskControl, TaskSnapshot, TaskStatus } from "@/api/types";

export type DetailTabKey = "plan" | "execution" | "logs" | "result";

const props = defineProps<{
  taskId: string;
  snapshot: TaskSnapshot | null;
  activeTab: DetailTabKey;
  resultAvailable: boolean;
  tabGroupId: string;
  pending: boolean;
  pendingCommand: TaskControl["command"] | null;
  selectedNodeId: string | null;
  selectedNodeStatus: SubtaskStatus | null;
  connectionState: "connected" | "reconnecting" | "polling";
  showRecovered: boolean;
  inspectorPrimaryCta: { label: string; run: () => void } | null;
  annotationStats: { total: number; unresolved: number } | null;
  annotationOpen: boolean;
  showInlineShareButton?: boolean;
}>();

const emit = defineEmits<{
  selectTab: [tab: DetailTabKey];
  tablistKeydown: [event: KeyboardEvent];
  command: [payload: TaskControl];
  toggleAnnotation: [];
}>();

const reduced = useReducedMotion();

const TABS: ReadonlyArray<{ key: DetailTabKey; label: string }> = [
  { key: "plan", label: "规划草案" },
  { key: "execution", label: "编排 DAG" },
  { key: "logs", label: "事件日志" },
  { key: "result", label: "综述与核验" },
];

interface AgentVisualItem {
  kind: AgentBadgeKind;
  name: string;
  iconUrl: string;
  percent: number;
  summary: string;
  accentClass: string;
}

function statusPillMeta(status: TaskStatus | undefined): {
  label: string;
  dotClass: string;
  capsuleClass: string;
} {
  if (!status) {
    return {
      label: "加载中…",
      dotClass: "bg-slate-400",
      capsuleClass:
        "border-slate-200/85 bg-white/85 text-muted-foreground dark:border-white/12 dark:bg-white/[0.06]",
    };
  }
  switch (status) {
    case "running":
    case "retrying":
    case "reviewing":
    case "planning":
      return {
        label: "实时运行",
        dotClass: "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]",
        capsuleClass:
          "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:text-emerald-300",
      };
    case "waiting_approval":
      return {
        label: "待确认规划",
        dotClass: "bg-amber-500",
        capsuleClass:
          "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/40 dark:text-amber-300",
      };
    case "waiting_human":
    case "paused":
      return {
        label: "等待处理",
        dotClass: "bg-amber-500",
        capsuleClass:
          "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/40 dark:text-amber-300",
      };
    case "completed":
      return {
        label: "合成完毕",
        dotClass: "bg-emerald-500",
        capsuleClass:
          "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:text-emerald-300",
      };
    case "failed":
      return {
        label: "节点异常",
        dotClass: "bg-rose-500",
        capsuleClass:
          "border-destructive/35 bg-destructive/10 text-destructive dark:border-red-400/40 dark:text-red-300",
      };
    case "cancelled":
      return {
        label: "已取消",
        dotClass: "bg-slate-400",
        capsuleClass:
          "border-slate-200/85 bg-slate-100/85 text-muted-foreground dark:border-white/12 dark:bg-white/[0.06]",
      };
    default:
      return {
        label: "准备就绪",
        dotClass: "bg-sky-500",
        capsuleClass:
          "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:border-sky-400/35 dark:text-sky-300",
      };
  }
}

const statusMeta = computed(() => statusPillMeta(props.snapshot?.status));

const agentCards = computed<AgentVisualItem[]>(() => {
  const snap = props.snapshot;
  const subtasks = snap?.subtasks ?? [];
  const taskStatus = snap?.status;

  function calcSubtask(matchRe: RegExp, fallbackIdx: number, defaultPct: number, runningDesc: string, idleDesc: string) {
    const matched = subtasks.find((s) => matchRe.test(s.title) || matchRe.test(s.node_id)) ?? subtasks[fallbackIdx];
    if (taskStatus === "completed") {
      return {
        percent: 100,
        summary: matched?.title ? `${matched.title} · 已完成` : "已完成阶段合成",
      };
    }
    if (matched) {
      if (matched.status === "completed") {
        return { percent: 100, summary: `${matched.title} · 已完成` };
      }
      if (matched.status === "running" || matched.status === "validating" || matched.status === "retrying") {
        return { percent: Math.max(defaultPct, 65), summary: matched.title || runningDesc };
      }
      if (matched.status === "failed" || matched.status === "waiting_human") {
        return { percent: defaultPct, summary: matched.error ? `待处理：${matched.error}` : "待人工处理" };
      }
      return { percent: 12, summary: `${matched.title} · 等待前置` };
    }
    if (taskStatus === "running" || taskStatus === "reviewing") {
      return { percent: defaultPct, summary: runningDesc };
    }
    if (taskStatus === "waiting_approval") {
      return { percent: 0, summary: "等待确认规划" };
    }
    return { percent: 0, summary: idleDesc };
  }

  const claim = calcSubtask(/检索|抽取|search|extract|claim/i, 0, 84, "扫描并提取文献论断", "准备检索与抽取论断");
  const citation = calcSubtask(/核验|引用|validate|citation|verify/i, 1, 62, "交叉比对 Crossref 与 PubMed", "等待交叉核验引文");
  const bias = calcSubtask(/偏倚|冲突|风险|bias|quality/i, 2, 45, "评估方法学与偏倚风险", "等待偏倚风险审计");
  const synthesis = calcSubtask(/撰写|编织|综述|write|synth/i, 3, 20, "起草结构化综述摘要", "等待撰写综述成稿");

  return [
    {
      kind: "claim",
      name: "论点抽取",
      iconUrl: agentClaimUrl,
      percent: claim.percent,
      summary: claim.summary,
      accentClass: "text-emerald-600 dark:text-emerald-400",
    },
    {
      kind: "citation",
      name: "引文核验",
      iconUrl: agentCitationUrl,
      percent: citation.percent,
      summary: citation.summary,
      accentClass: "text-sky-600 dark:text-sky-400",
    },
    {
      kind: "bias",
      name: "偏倚与冲突检测",
      iconUrl: agentBiasUrl,
      percent: bias.percent,
      summary: bias.summary,
      accentClass: "text-amber-600 dark:text-amber-400",
    },
    {
      kind: "synthesis",
      name: "综述编织",
      iconUrl: agentSynthesisUrl,
      percent: synthesis.percent,
      summary: synthesis.summary,
      accentClass: "text-violet-600 dark:text-violet-400",
    },
  ];
});

const needsToolbarRow = computed(
  () =>
    !props.snapshot ||
    props.snapshot.status !== "completed" ||
    Boolean(props.inspectorPrimaryCta) ||
    Boolean(props.showInlineShareButton),
);
</script>

<template>
  <section
    data-test="agent-progress-strip"
    class="vp-glass-tray vp-command-hub-surface space-y-2.5 rounded-[20px] px-4 py-3"
  >
    <!-- 顶行：左进度标题 + 实时状态胶囊；右 4 页签轻胶囊 -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-[14px] font-semibold tracking-tight text-foreground">
          多智能体实时进度
        </h2>
        <span
          data-test="detail-status-capsule"
          :class="[
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold',
            statusMeta.capsuleClass,
          ]"
        >
          <span :class="['size-1.5 shrink-0 rounded-full', statusMeta.dotClass]" aria-hidden="true" />
          <span>{{ statusMeta.label }}</span>
        </span>
      </div>

      <nav
        class="inline-flex max-w-full gap-0.5 overflow-x-auto overflow-y-hidden rounded-full border border-slate-200/80 bg-white/75 p-0.5 dark:border-white/12 dark:bg-white/[0.045]"
        role="tablist"
        aria-label="任务视图切换"
        @keydown="emit('tablistKeydown', $event)"
      >
        <button
          v-for="tab in TABS"
          :key="tab.key"
          class="relative shrink-0 rounded-full px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors"
          :class="
            activeTab === tab.key
              ? 'bg-white font-semibold text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
              : 'font-medium text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45'
          "
          :data-test="`tab-${tab.key}`"
          role="tab"
          type="button"
          :aria-selected="activeTab === tab.key"
          :disabled="tab.key === 'result' && !resultAvailable"
          :title="tab.key === 'result' && !resultAvailable ? '任务完成复盘后可用' : undefined"
          @click="emit('selectTab', tab.key)"
        >
          <span class="relative z-10">{{ tab.label }}</span>
          <Motion
            v-if="activeTab === tab.key"
            :layout-id="reduced ? undefined : `tab-pill-${tabGroupId}`"
            :transition="SPRING_LAYOUT"
            class="pointer-events-none absolute inset-0 rounded-full bg-white shadow-xs dark:bg-white/15"
          />
        </button>
      </nav>
    </div>

    <!-- 中部：4 枚通透排布的开口进度弧圆环智能体（无外层边框子白盒，1:1 复刻定稿图 2 & 3） -->
    <div class="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
      <div
        v-for="agent in agentCards"
        :key="agent.kind"
        data-test="agent-progress-node"
        class="flex items-center gap-2 border-0 bg-transparent px-0.5 py-0.5"
      >
        <AgentProgressBadge
          :kind="agent.kind"
          :percent="agent.percent"
          :icon-url="agent.iconUrl"
          :size="38"
          :disable-inner-blur="true"
        />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-baseline gap-x-1 text-[11.5px] leading-tight font-semibold text-foreground">
            <span class="whitespace-nowrap">{{ agent.name }}</span>
            <span :class="['shrink-0 tabular-nums', agent.accentClass]">
              {{ agent.percent }}%
            </span>
          </div>
          <p class="mt-0.5 truncate text-[10.5px] leading-snug text-muted-foreground">
            {{ agent.summary }}
          </p>
        </div>
      </div>
    </div>

    <!-- 运行/待审批/加载兜底动作行（已完成结果页不展示任何多余尾栏，保持 ~116px 紧凑高） -->
    <div
      v-if="needsToolbarRow"
      class="flex flex-wrap items-center justify-between gap-2 pt-0.5"
    >
      <div class="flex flex-wrap items-center gap-2">
        <TaskToolbar
          v-if="snapshot"
          :status="snapshot.status"
          :pending="pending"
          :pending-command="pendingCommand"
          :selected-node-id="selectedNodeId"
          :selected-node-status="selectedNodeStatus"
          @command="emit('command', $event)"
        />
        <span
          v-else
          class="inline-flex h-7 items-center text-xs text-muted-foreground"
          data-test="toolbar-loading"
        >
          加载任务状态…
        </span>

        <button
          v-if="inspectorPrimaryCta"
          type="button"
          data-test="inspector-stage-cta"
          :disabled="pending"
          class="vp-studio-cta-btn inline-flex h-7 items-center px-3 text-xs disabled:opacity-55"
          @click="inspectorPrimaryCta.run"
        >
          {{ inspectorPrimaryCta.label }}
        </button>

        <TaskShareButton
          v-if="showInlineShareButton && snapshot?.status === 'completed'"
          :task-id="taskId"
        />
      </div>

      <span
        v-if="snapshot?.actual_provider"
        data-test="task-platform-fallback"
        class="rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-300"
      >
        已回退平台模型（{{ snapshot.actual_model ?? "平台" }}）
      </span>
    </div>
  </section>
</template>
