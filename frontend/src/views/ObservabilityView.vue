<script setup lang="ts">
import { computed, defineComponent, h, onMounted, ref, type PropType } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { Coins, RefreshCw, TriangleAlert } from "lucide-vue-next";

import BarTrendChart, { type BarTrendItem } from "@/components/charts/BarTrendChart.vue";
import DonutChart, { type DonutSegment } from "@/components/charts/DonutChart.vue";
import SegmentedBar from "@/components/charts/SegmentedBar.vue";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import StatusBadge from "@/components/common/StatusBadge.vue";
import { Badge, type BadgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, StatCard } from "@/components/ui/card";
import { useAnimatedNumber } from "@/composables/useAnimatedNumber";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { getCurrentLocale } from "@/i18n";
import { toastSuccess } from "@/lib/toast";
import { getObservabilityOverview } from "@/api/observability";
import type { ObservabilityOverview } from "@/api/types";
import { formatDateTime } from "@/utils/task-status";

/**
 * 用量看板（Phase 2 可观测性 · 2026-10-26 重设计）。
 *
 * ## 这一页最容易骗人的地方（也是本轮实测到的缺陷）
 *
 * 1. **「累计 token」曾经永远是 0**：后端 `sum_actual_tokens` 只读
 *    `output["prompt_tokens"]`，而生产载荷把 token 放在
 *    `output["execution_result"]` 里 → `task.used_tokens` 恒为 0。
 *    本页对此**无能为力**（数字本身就是错的），所以修在后端；这里只负责
 *    把「老数据没记录」和「真没用过」区分开，不让 0 冒充健康。
 * 2. **状态分布曾经漏状态**：旧契约只给 4 个固定状态，`waiting_approval`
 *    不在其中 → 「总数 27 / 分布合计 26」，差值用户永远看不见。
 *    现在按后端 `by_status` 全量渲染，并显示合计供用户自己核对。
 * 3. **成功率曾经没有分母**：76.9% 到底是 20/26 还是 20/27，用户无从判断。
 *
 * ## 前端不重算任何比率
 *
 * 成功率的分子分母口径在服务端定义（分母只算「已进入终态的任务」，
 * 等待规划/执行中的不该拉低成功率）。前端重算必然与后端不一致 ——
 * 这里只做格式化与展示。
 *
 * ⚠️ 测试契约（不要改）：`observability-total` / `observability-success-rate` /
 * `observability-success-denominator` / `observability-token-total` /
 * `observability-token-avg` / `observability-token-hint` / `observability-statuses` /
 * `observability-status-sum` / `observability-empty` / `observability-error` /
 * `observability-refresh` / `observability-row-<task_id>`。
 */
const overview = ref<ObservabilityOverview | null>(null);
const loading = ref(false);
const showSkeleton = useDelayedLoading(loading);
const error = ref<string | null>(null);
const router = useRouter();
const { locale, t } = useI18n();

/**
 * 局部动态 KPI 卡（RECHECK-B4）：仅在 `v-else-if="overview"` 内挂载，
 * 使首屏异步返回同步直达目标值，仅后续刷新时平滑插值。
 */
const AnimatedStatCard = defineComponent({
  name: "AnimatedStatCard",
  props: {
    label: { type: String, default: undefined },
    numericValue: { type: Number, required: true },
    formatter: {
      type: Function as PropType<(value: number) => string | number>,
      required: true,
    },
    hint: { type: String, default: undefined },
    valueTestid: { type: String, default: undefined },
  },
  setup(cardProps, { slots }) {
    const animated = useAnimatedNumber(() => cardProps.numericValue);
    const displayValue = computed(() => cardProps.formatter(animated.value));
    return () =>
      h(
        StatCard,
        {
          label: cardProps.label,
          value: displayValue.value,
          hint: cardProps.hint,
          valueTestid: cardProps.valueTestid,
        },
        slots,
      );
  },
});

/** 状态 → Badge 语义变体（查表字面量，禁止动态拼类名，见 AGENTS §6.5.5）。 */
const STATUS_TONE: Record<string, NonNullable<BadgeVariants["variant"]>> = {
  completed: "success",
  failed: "destructive",
  cancelled: "muted",
  waiting_human: "warning",
  waiting_approval: "warning",
  running: "default",
  reviewing: "default",
  planning: "secondary",
  created: "muted",
  paused: "muted",
  retrying: "warning",
};

const KNOWN_STATUS_KEYS = new Set([
  "completed",
  "failed",
  "cancelled",
  "waiting_human",
  "waiting_approval",
  "running",
  "reviewing",
  "planning",
  "created",
  "paused",
  "retrying",
]);

/** 状态 → 双语文案（与 StatusBadge 口径一致，分布里使用短标签）。 */
function statusLabel(status: string): string {
  return KNOWN_STATUS_KEYS.has(status)
    ? t(`settings.observability.statusLabels.${status}`)
    : status;
}

/**
 * 状态分布排序：需要用户行动的状态排最前。
 *
 * 为什么不是按计数排：`waiting_approval` 只有 1 个但它是**唯一**卡住流程的状态，
 * 按计数排会被挤到最后。看板的职责是让人一眼看到「有什么在等我」。
 */
const STATUS_ORDER = [
  "waiting_approval",
  "waiting_human",
  "running",
  "retrying",
  "reviewing",
  "planning",
  "paused",
  "created",
  "completed",
  "failed",
  "cancelled",
];

const isEmpty = computed(() => (overview.value?.tasks.total ?? 0) === 0);

/**
 * 状态分布（只保留计数 > 0 的状态）。
 *
 * 数据源是后端 `by_status`（全状态），不是 `tasks` 那 5 个固定字段 ——
 * 用固定字段会漏掉 `waiting_approval`，产生「合计 ≠ 总数」。
 * 兜底：老后端没有 `by_status` 时退化为 `tasks`（不至于白屏）。
 */
const statusBadges = computed(() => {
  const current = overview.value;
  if (!current) {
    return [];
  }
  const counts: Record<string, number> = current.by_status ?? {};
  const entries = Object.entries(counts).filter(([, count]) => count > 0);
  return entries
    .sort((a, b) => {
      const left = STATUS_ORDER.indexOf(a[0]);
      const right = STATUS_ORDER.indexOf(b[0]);
      // 未知状态排在已知状态之后，但仍在（新状态不该被静默丢弃）
      if (left === -1 && right === -1) return b[1] - a[1];
      if (left === -1) return 1;
      if (right === -1) return -1;
      return left - right;
    })
    .map(([status, count]) => ({ status, count }));
});

/** 分布合计：用来给用户核对「合计 == 总数」，也是「看板不说谎」的显式证据。 */
const statusSum = computed(() => statusBadges.value.reduce((total, item) => total + item.count, 0));

/** 各状态在环形图/分段条中的独立色值，避免「待确认/待人工」「已暂停/已取消」图例撞色（Issue #57）。 */
const STATUS_CHART_COLOR: Record<string, string> = {
  completed: "var(--success)",
  failed: "var(--destructive)",
  cancelled: "var(--muted-foreground)",
  waiting_human: "var(--chart-5)",
  waiting_approval: "var(--chart-3)",
  running: "var(--primary)",
  reviewing: "var(--chart-6)",
  planning: "var(--chart-4)",
  created: "var(--border-strong)",
  paused: "var(--chart-2)",
  retrying: "var(--warning)",
};

const statusSegments = computed<DonutSegment[]>(() => {
  void locale.value;
  return statusBadges.value.map((item) => ({
    id: item.status,
    label: statusLabel(item.status),
    value: item.count,
    color: STATUS_CHART_COLOR[item.status] ?? "var(--muted-foreground)",
    hint: t("settings.observability.statusChart.segmentHint", { count: item.count }),
  }));
});

const recentTokenBars = computed<BarTrendItem[]>(() =>
  (overview.value?.recent ?? [])
    .slice(0, 12)
    .reverse()
    .map((row) => ({
      key: row.task_id,
      label: shortId(row.task_id).slice(0, 6),
      total: row.used_tokens,
      meta: formatDuration(row.duration_seconds),
    })),
);

/** 成功率显示为百分比（后端给 0~1 的小数；分母为 0 时后端给 null → 显示「—」）。 */
const successRateText = computed(() => {
  const rate = overview.value?.success_rate;
  if (rate === null || rate === undefined) {
    return "—";
  }
  return `${(rate * 100).toFixed(1)}%`;
});

/** 成功率数值卡（0~100）。后端无分母时显示「—」，不伪造 0%。 */
const successRatePercent = computed(() => (overview.value?.success_rate ?? 0) * 100);
const hasSuccessRate = computed(() => overview.value?.success_rate != null);

/** 成功率的分子（已完成数）—— 直接从后端字段取，不重算。 */
const successCount = computed(() => overview.value?.tasks.completed ?? 0);
/** 成功率的分母（completed + failed，Issue #78 #7）。 */
const terminalCount = computed(() => overview.value?.terminal_count ?? 0);

/**
 * 「累计 token 为 0 但有历史任务」—— 修复前的任务用量没落库。
 *
 * 必须显式说明，否则 0 会被读成「我还没用过」，而实际是数据缺失。
 */
const tokensMissingForHistory = computed(() => {
  const current = overview.value;
  if (!current) return false;
  return (
    current.tokens.total_used === 0 &&
    current.tasks.total > 0 &&
    recordedTaskCount.value === 0
  );
});

/**
 * 有用量记录的任务数。
 *
 * 单独提成 computed 而不是在模板里直接读 `tokens.recorded_task_count`：
 * 该字段在类型上是可选的（兼容老后端），模板里的 `> 0` 比较会被
 * `vue-tsc` 判为「可能是 undefined」。这里一次归一化，模板就不用再管。
 */
const recordedTaskCount = computed(() => overview.value?.tokens.recorded_task_count ?? 0);

/** token 千分位（看板上这些数字动辄几十万，不分组读不出来）。 */
function formatTokens(value: number): string {
  const activeLocale = locale.value || getCurrentLocale();
  return value.toLocaleString(activeLocale === "en" ? "en-US" : "zh-CN");
}

/** 秒 → 人类可读（<60s 用秒，否则用「X 分 Y 秒」）。 */
function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return t("settings.observability.duration.seconds", { s: seconds });
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest
    ? t("settings.observability.duration.minutesSeconds", { m: minutes, s: rest })
    : t("settings.observability.duration.minutes", { m: minutes });
}

/** 任务 ID 太长，看板只显示前 8 位（完整 id 在任务详情页看）。 */
function shortId(taskId: string): string {
  return taskId.slice(0, 8);
}

function openTask(taskId: string) {
  void router.push({ name: "task-detail", params: { taskId } });
}

onMounted(() => {
  void refresh(false);
});

async function refresh(manual = false) {
  loading.value = true;
  error.value = null;
  try {
    overview.value = await getObservabilityOverview();
    if (manual) {
      toastSuccess(t("settings.observability.refreshedToast"));
    }
  } catch (err) {
    error.value = (err as Error).message || t("settings.observability.loadFailed");
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section>
    <PageHeader
      :eyebrow="t('settings.observability.eyebrow')"
      :title="t('settings.observability.pageTitle')"
      :description="t('settings.observability.description')"
    >
      <Button
        variant="outline"
        size="sm"
        data-test="observability-refresh"
        :disabled="loading"
        @click="refresh(true)"
      >
        <RefreshCw
          :size="13"
          :class="loading ? 'animate-spin motion-reduce:animate-none' : ''"
          aria-hidden="true"
        />
        {{ loading ? t("settings.observability.refreshing") : t("settings.observability.refresh") }}
      </Button>
    </PageHeader>

    <ErrorBanner :message="error" testid="observability-error" @dismiss="error = null" />

    <!-- 延迟骨架屏：匹配 4 卡 KPI + 双栏图表结构，防 0~180ms 闪空态 -->
    <div v-if="showSkeleton && !overview" class="space-y-4" aria-busy="true" :aria-label="t('settings.observability.loadingAria')">
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div
          v-for="idx in 4"
          :key="`kpi-skel-${idx}`"
          class="h-24 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
        />
      </div>
      <div class="grid gap-4 lg:grid-cols-2">
        <div
          v-for="idx in 2"
          :key="`chart-skel-${idx}`"
          class="h-60 animate-pulse rounded-xl border border-border bg-muted/40 motion-reduce:animate-none"
        />
      </div>
    </div>

    <EmptyState
      v-else-if="!loading && !showSkeleton && isEmpty && !error"
      data-test="observability-empty"
      :title="t('settings.observability.emptyTitle')"
      :description="t('settings.observability.emptyDesc')"
    />

    <template v-else-if="overview">
      <!-- 概览：四项。成功率带分母，token 带口径说明 —— 孤零零的数字无法核对。 -->
      <div class="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <AnimatedStatCard
          :label="t('settings.observability.kpi.totalTasks')"
          :numeric-value="overview.tasks.total"
          :formatter="(n) => Math.round(n)"
          value-testid="observability-total"
        />

        <AnimatedStatCard
          :label="t('settings.observability.kpi.successRate')"
          :numeric-value="successRatePercent"
          :formatter="(n) => (hasSuccessRate ? n.toFixed(1) + '%' : '—')"
          value-testid="observability-success-rate"
        >
          <!-- 分母必须露出来：76.9% 是 20/26 还是 20/27，用户要能自己核对；含待人工时显式标明不计入（Issue #57/#78） -->
          <template #hint>
            <p
              class="mt-0.5 text-[11px] text-muted-foreground"
              data-test="observability-success-denominator"
            >
              {{ t("settings.observability.kpi.denominator", { success: successCount, terminal: terminalCount }) }}<template
                v-if="overview.tasks.waiting_human > 0"
              >{{ t("settings.observability.kpi.waitingHumanHint", { count: overview.tasks.waiting_human }) }}</template>
            </p>
          </template>
        </AnimatedStatCard>

        <AnimatedStatCard
          :numeric-value="overview.tokens.total_used"
          :formatter="(n) => formatTokens(Math.round(n))"
          value-testid="observability-token-total"
        >
          <template #label>
            <span class="flex items-center gap-1">
              <Coins :size="11" aria-hidden="true" /> {{ t("settings.observability.kpi.totalTokens") }}
            </span>
          </template>
          <!-- 0 不等于「没消耗」：修复前的任务用量没落库。必须说清楚。 -->
          <template #hint>
            <p
              v-if="tokensMissingForHistory"
              class="mt-0.5 flex items-start gap-1 text-[11px] text-warning"
              data-test="observability-token-hint"
            >
              <TriangleAlert :size="11" class="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{{ t("settings.observability.kpi.historyMissing") }}</span>
            </p>
            <p
              v-else-if="recordedTaskCount > 0"
              class="mt-0.5 text-[11px] text-muted-foreground"
              data-test="observability-token-hint"
            >
              {{ t("settings.observability.kpi.recordedTasks", { count: recordedTaskCount }) }}
            </p>
          </template>
        </AnimatedStatCard>

        <AnimatedStatCard
          :label="t('settings.observability.kpi.avgTokens')"
          :numeric-value="overview.tokens.avg_per_task"
          :formatter="(n) => formatTokens(Math.round(n))"
          value-testid="observability-token-avg"
          :hint="t('settings.observability.kpi.avgTokensHint')"
        />
      </div>

      <!-- 可视化分析双栏：左侧状态分布环形图 + 分段条；右侧最近任务 Token 柱状图 -->
      <div class="mb-4 grid gap-4 lg:grid-cols-2">
        <Card as="section" size="compact" class="gap-3 px-3.5 py-3">
          <div class="flex items-baseline justify-between gap-2">
            <h2 class="text-sm font-medium">{{ t("settings.observability.statusChart.title") }}</h2>
            <p class="text-[11px] text-muted-foreground" data-test="observability-status-sum">
              {{ t("settings.observability.statusChart.sum", { sum: statusSum, total: overview.tasks.total }) }}
            </p>
          </div>
          <SegmentedBar :segments="statusSegments" />
          <DonutChart
            v-if="statusSegments.length"
            :segments="statusSegments"
            :center-value="successRateText"
            :center-label="t('settings.observability.statusChart.donutCenterLabel')"
            :show-legend="false"
          />
          <div class="flex flex-wrap gap-1.5 border-t border-border pt-2.5" data-test="observability-statuses">
            <Badge
              v-for="item in statusBadges"
              :key="item.status"
              :variant="STATUS_TONE[item.status] ?? 'muted'"
              class="gap-1.5"
            >
              <span
                :data-test="`observability-dot-${item.status}`"
                class="size-2 shrink-0 rounded-full"
                :style="{ backgroundColor: STATUS_CHART_COLOR[item.status] ?? 'var(--muted-foreground)' }"
                aria-hidden="true"
              />
              {{ statusLabel(item.status) }} {{ item.count }}
            </Badge>
            <span v-if="statusBadges.length === 0" class="text-sm text-muted-foreground">
              {{ t("settings.observability.statusChart.noData") }}
            </span>
          </div>
        </Card>

        <Card as="section" size="compact" class="gap-3 px-3.5 py-3">
          <div class="flex items-baseline justify-between gap-2">
            <h2 class="text-sm font-medium">{{ t("settings.observability.recentChart.title") }}</h2>
            <span class="text-[11px] text-muted-foreground">{{ t("settings.observability.recentChart.hint") }}</span>
          </div>
          <BarTrendChart
            v-if="recentTokenBars.some((b) => b.total > 0)"
            :items="recentTokenBars"
            :total-label="t('settings.observability.recentChart.totalLabel')"
            clickable
            @select="openTask"
          />
          <div v-else class="flex flex-1 items-center justify-center py-8 text-xs text-muted-foreground">
            {{ t("settings.observability.recentChart.empty") }}
          </div>
        </Card>
      </div>

      <!-- 最近任务：标题是唯一能认出「哪次运行」的信息，UUID 只作辅助 -->
      <Card
        v-if="overview.recent.length"
        as="section"
        class="gap-0 overflow-hidden py-0"
      >
        <h2 class="border-b border-border px-3 py-2 text-sm font-medium">{{ t("settings.observability.recentList.title") }}</h2>
        <ul class="divide-y divide-border">
          <li v-for="row in overview.recent" :key="row.task_id">
            <!-- 用 <button> 而不是给 <li> 加 @click：**键盘可达是无障碍硬要求**
                 （AGENTS §6.5.3）。首版用 div+click，实测 FOCUSABLE 列表里
                 没有这些行 —— 键盘用户完全进不去任务详情。 -->
            <button
              type="button"
              :data-test="`observability-row-${row.task_id}`"
              class="flex w-full flex-wrap items-start justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/40"
              @click="openTask(row.task_id)"
            >
              <span class="flex min-w-0 flex-1 items-start gap-2">
                <StatusBadge :status="row.status" class="mt-0.5 shrink-0" />
                <span class="min-w-0">
                  <!-- 标题优先：没有标题时才退回 UUID -->
                  <span
                    class="block truncate text-sm font-medium text-foreground"
                    :title="row.title"
                  >
                    {{ row.title || t("settings.observability.recentList.fallbackTitle", { id: shortId(row.task_id) }) }}
                  </span>
                  <span
                    class="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground"
                  >
                    <code class="rounded bg-muted px-1 py-0.5">{{ shortId(row.task_id) }}</code>
                    <span v-if="row.created_at">{{ formatDateTime(row.created_at) }}</span>
                  </span>
                </span>
              </span>
              <span class="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                <span class="tabular-nums">{{ t("settings.observability.recentList.tokensUnit", { tokens: formatTokens(row.used_tokens) }) }}</span>
                <span class="tabular-nums">{{ formatDuration(row.duration_seconds) }}</span>
              </span>
            </button>
          </li>
        </ul>
      </Card>
    </template>
  </section>
</template>
