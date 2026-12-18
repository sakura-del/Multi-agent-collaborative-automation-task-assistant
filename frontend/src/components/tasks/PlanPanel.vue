<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CheckCircle2, Circle, Loader2, SlidersHorizontal } from "lucide-vue-next";
import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import BeAgentPlan from "@/components/motion/BeAgentPlan.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import TaskDag from "@/components/tasks/TaskDag.vue";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { TaskPlan } from "@/api/types";

// 规划确认面板：只提供"重新生成"与"确认规划"两个命令（不可编辑规划内容）
// 样式走 shadcn-vue / Nova 规范（AGENTS.md §6.5）。
//
// 「重新生成」发的是 `replan`（退回规划阶段），不是节点重跑：规划失败时
// 任务还没有任何子任务，`retry_node` 只会 404。
//
// ⚠️ 测试契约（不要改）：data-test="plan-panel" / "plan-conflict" / "plan-error" /
// "plan-regenerate" / "plan-approve"。
const props = withDefaults(
  defineProps<{
    plan: TaskPlan | null;
    pending?: boolean;
    /** 当前是否处于规划生成阶段（status === 'planning' 且尚未出图） */
    planning?: boolean;
    /** 后端推送的最新规划子阶段事件 */
    planningProgress?: { stage: string; message: string } | null;
    /** 规划开始时间戳（ISO 字符串），用于计算实时等待耗时 */
    planningStartedAt?: string | null;
    error?: string | null;
    conflict?: string | null;
    /** 规划被阻断（转人工且没有 plan）：空态要说「没生成」，不是「还没开始」。 */
    blocked?: boolean;
    /** 当前状态是否允许重新规划（与后端白名单一致）；false 时连按钮都不出现。 */
    canReplan?: boolean;
    /**
     * 当前状态是否允许确认规划（只有 waiting_approval）。
     *
     * false 时按钮不渲染并给出原因：`waiting_human` 下旧规划仍在快照里，
     * 若照常渲染，用户点了只会拿到 422（Issue #23）。
     */
    canApprove?: boolean;
    /** 节点步骤（beUI Agent Plan 形态，TaskDetailView 组装）；空 = 不渲染卡片 */
    steps?: import("@/components/motion/BeAgentPlan.vue").AgentPlanStep[];
    /** 规划面板级状态徽章 */
    planStatus?: "ready" | "running" | "completed" | "failed" | "draft";
  }>(),
  {
    pending: false,
    planning: false,
    planningProgress: null,
    planningStartedAt: null,
    error: null,
    conflict: null,
    blocked: false,
    canReplan: true,
    canApprove: true,
  }
);

const { t } = useI18n();

const planningSteps = computed(() => [
  { key: "binding_model", label: t("tasks.plan.steps.binding_model") },
  { key: "generating_plan", label: t("tasks.plan.steps.generating_plan") },
  { key: "validating_contract", label: t("tasks.plan.steps.validating_contract") },
  { key: "persisting_plan", label: t("tasks.plan.steps.persisting_plan") },
]);

const STAGE_ORDER: Record<string, number> = {
  binding_model: 0,
  generating_plan: 1,
  retrying_upstream: 1,
  validating_contract: 2,
  repairing_plan: 2,
  persisting_plan: 3,
};

const activeStepIndex = computed(() => {
  const stage = props.planningProgress?.stage ?? "generating_plan";
  return STAGE_ORDER[stage] ?? 1;
});

const elapsedSeconds = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;

function updateElapsed() {
  const base = props.planningStartedAt ? new Date(props.planningStartedAt).getTime() : Date.now();
  elapsedSeconds.value = Number.isFinite(base) ? Math.max(0, Math.floor((Date.now() - base) / 1000)) : 0;
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

watch(
  () => props.planning && !props.plan,
  (active) => {
    stopTimer();
    if (active) {
      updateElapsed();
      timer = setInterval(updateElapsed, 1000);
    }
  },
  { immediate: true },
);

onBeforeUnmount(stopTimer);

const emit = defineEmits<{
  approve: [version: number];
  regenerate: [instructions?: string];
  retry: [stepId: string];
  dismissError: [];
  dismissConflict: [];
}>();

const customReplanOpen = ref(false);
const replanInstructions = ref("");

function triggerDefaultRegenerate() {
  customReplanOpen.value = false;
  replanInstructions.value = "";
  emit("regenerate");
}

function submitCustomRegenerate() {
  const trimmed = replanInstructions.value.trim();
  customReplanOpen.value = false;
  replanInstructions.value = "";
  if (trimmed) {
    emit("regenerate", trimmed);
  } else {
    emit("regenerate");
  }
}

/** 不可确认规划时按真实执行阶段给出准确说明，避免已完成任务误报「已暂停在执行阶段」（Issue #55）。 */
const approveHint = computed(() => {
  if (props.planStatus === "completed") {
    return t("tasks.plan.approveHintCompleted");
  }
  if (props.planStatus === "running") {
    return t("tasks.plan.approveHintRunning");
  }
  if (props.planStatus === "failed") {
    return props.canReplan
      ? t("tasks.plan.approveHintFailedReplan")
      : t("tasks.plan.approveHintFailed");
  }
  return t("tasks.plan.approveHintDefault");
});
</script>

<template>
  <section class="flex flex-col gap-4" data-test="plan-panel">
    <ErrorBanner
      :message="props.conflict"
      testid="plan-conflict"
      @dismiss="emit('dismissConflict')"
    />
    <ErrorBanner
      :message="props.error"
      testid="plan-error"
      @dismiss="emit('dismissError')"
    />

    <template v-if="props.plan">
      <header class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="text-base font-semibold tracking-tight break-words">
            {{ props.plan.topic }}
          </h2>
          <p class="mt-0.5 text-sm text-muted-foreground">
            {{
              t("tasks.plan.versionMeta", {
                version: props.plan.version,
                count: props.plan.nodes.length,
              })
            }}
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button
            v-if="props.canReplan"
            variant="outline"
            data-test="plan-regenerate"
            type="button"
            :title="t('tasks.plan.regenerateTitle')"
            :disabled="props.pending"
            @click="triggerDefaultRegenerate"
          >
            {{ t("tasks.plan.regenerate") }}
          </Button>
          <Button
            v-if="props.canReplan"
            variant="ghost"
            size="sm"
            data-test="plan-replan-custom-toggle"
            type="button"
            :disabled="props.pending"
            :aria-expanded="customReplanOpen"
            @click="customReplanOpen = !customReplanOpen"
          >
            <SlidersHorizontal :size="14" aria-hidden="true" />
            <span>{{ t("tasks.plan.customReplanToggle") }}</span>
          </Button>
          <Button
            v-if="props.canApprove"
            data-test="plan-approve"
            type="button"
            :disabled="props.pending"
            @click="emit('approve', props.plan.version)"
          >
            {{ t("tasks.plan.approve") }}
          </Button>
        </div>
      </header>

      <AnimatedCollapse v-if="props.canReplan" :open="customReplanOpen">
        <div
          data-test="plan-replan-custom-panel"
          class="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label for="plan-replan-instructions" class="text-xs font-medium text-foreground">
              {{ t("tasks.plan.customReplanLabel") }}
            </label>
            <span class="text-[11px] text-muted-foreground">
              {{ t("tasks.plan.customReplanHint") }}
            </span>
          </div>
          <textarea
            id="plan-replan-instructions"
            v-model="replanInstructions"
            data-test="plan-replan-instructions"
            rows="2"
            maxlength="500"
            :placeholder="t('tasks.plan.customReplanPlaceholder')"
            class="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @keydown.ctrl.enter.prevent="submitCustomRegenerate"
            @keydown.meta.enter.prevent="submitCustomRegenerate"
          />
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              @click="customReplanOpen = false"
            >
              {{ t("common.actions.cancel") }}
            </Button>
            <Button
              type="button"
              size="sm"
              data-test="plan-replan-custom-submit"
              :disabled="props.pending"
              @click="submitCustomRegenerate"
            >
              {{ t("tasks.plan.customReplanSubmit") }}
            </Button>
          </div>
        </div>
      </AnimatedCollapse>

      <p
        v-if="props.canApprove"
        data-test="plan-approve-expectation"
        class="text-xs text-muted-foreground"
      >
        {{ t("tasks.plan.approveExpectation") }}
      </p>

      <!-- 只有 waiting_approval 能确认；其它状态给出真实原因，而不是让用户点了报错 -->
      <p
        v-if="!props.canApprove"
        class="text-sm text-muted-foreground"
        data-test="plan-approve-hint"
      >
        {{ approveHint }}
      </p>

      <div class="grid gap-3 md:grid-cols-3">
        <Card class="gap-1.5 p-3">
          <h3 class="mb-1.5 text-sm font-medium">{{ t("tasks.plan.questionsTitle") }}</h3>
          <ol class="list-decimal space-y-1 pl-4 text-sm text-muted-foreground">
            <li v-for="question in props.plan.research_questions" :key="question">
              {{ question }}
            </li>
          </ol>
        </Card>
        <Card class="gap-1.5 p-3">
          <h3 class="mb-1.5 text-sm font-medium">{{ t("tasks.plan.queriesTitle") }}</h3>
          <ul class="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
            <li v-for="query in props.plan.search_queries" :key="query">{{ query }}</li>
          </ul>
        </Card>
        <Card class="gap-1.5 p-3">
          <h3 class="mb-1.5 text-sm font-medium">{{ t("tasks.plan.criteriaTitle") }}</h3>
          <ul class="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
            <li v-for="item in props.plan.acceptance_criteria" :key="item">{{ item }}</li>
          </ul>
        </Card>
      </div>

      <section class="flex flex-col gap-2">
        <h3 class="text-sm font-medium">{{ t("tasks.plan.executionPlanTitle") }}</h3>
        <BeAgentPlan
          :title="props.plan.topic"
          :steps="props.steps ?? []"
          :plan-status="props.planStatus ?? 'ready'"
          :revision="props.plan.version"
          :pending="props.pending"
          :show-actions="false"
          @retry="emit('retry', $event)"
        />
        <details class="mt-1 rounded-lg border border-border/70 bg-card/50 px-3 py-2">
          <summary class="cursor-pointer text-xs text-muted-foreground">{{ t("tasks.plan.classicDagSummary") }}</summary>
          <div class="mt-2">
            <TaskDag :nodes="props.plan.nodes" />
          </div>
        </details>
      </section>
    </template>

    <Card
      v-else-if="props.planning"
      class="flex flex-col gap-4 p-5"
      data-test="plan-progress"
      aria-live="polite"
    >
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5">
          <Loader2
            class="size-4 animate-spin text-primary motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span class="text-sm font-medium text-foreground" data-test="plan-progress-message">
            {{ props.planningProgress?.message ?? t("tasks.plan.progressFallback") }}
          </span>
        </div>
        <span class="text-xs tabular-nums text-muted-foreground" data-test="plan-progress-elapsed">
          {{ t("tasks.plan.elapsedSeconds", { seconds: elapsedSeconds }) }}
        </span>
      </div>

      <ol class="grid gap-2 sm:grid-cols-2">
        <li
          v-for="(step, idx) in planningSteps"
          :key="step.key"
          :data-test="`plan-progress-step-${step.key}`"
          :data-state="idx < activeStepIndex ? 'done' : idx === activeStepIndex ? 'active' : 'pending'"
          class="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
          :class="
            idx < activeStepIndex
              ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
              : idx === activeStepIndex
                ? 'border-primary/40 bg-primary/5 font-medium text-foreground'
                : 'border-border bg-muted/20 text-muted-foreground'
          "
        >
          <CheckCircle2 v-if="idx < activeStepIndex" class="size-3.5 shrink-0" aria-hidden="true" />
          <Loader2
            v-else-if="idx === activeStepIndex"
            class="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
            aria-hidden="true"
          />
          <Circle v-else class="size-3.5 shrink-0 opacity-40" aria-hidden="true" />
          <span>{{ step.label }}</span>
        </li>
      </ol>

      <p v-if="elapsedSeconds >= 30" class="text-xs text-muted-foreground">
        {{ t("tasks.plan.longWaitHint") }}
      </p>
    </Card>

    <EmptyState
      v-else
      :title="props.blocked ? t('tasks.plan.blockedTitle') : t('tasks.plan.emptyTitle')"
      :description="
        props.blocked
          ? t('tasks.plan.blockedDesc')
          : t('tasks.plan.emptyDesc')
      "
    >
      <!-- 没有规划时唯一能做的事：让后端重新走一遍规划（规划失败时没有任何
           子任务，节点重跑一定 404）。 -->
      <Button
        v-if="props.canReplan"
        variant="outline"
        data-test="plan-regenerate"
        type="button"
        :disabled="props.pending"
        @click="emit('regenerate')"
      >
        {{ props.blocked ? t("tasks.plan.replanBtn") : t("tasks.plan.regenerate") }}
      </Button>
    </EmptyState>
  </section>
</template>
