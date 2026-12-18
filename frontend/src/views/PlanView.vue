<script setup lang="ts">
/**
 * 我的套餐（Phase 2 · 计费套餐 · 2026-10-26 重设计）。
 *
 * ## 两类 429 必须分开提示
 *
 * | 错误码 | 含义 | 用户该做什么 |
 * | --- | --- | --- |
 * | `PLAN_QUOTA_EXCEEDED` | 本月篇数用尽 | 升级套餐 / 等下月 |
 * | `TOKEN_BUDGET_EXCEEDED` | 今日 token 预算用尽 | **明天再试**（买套餐没用） |
 *
 * 都显示「额度不足」会让用户误以为升级就能解决。
 *
 * ## 这次重设计修的 6 个真实缺陷（都是取证得到的，不是版式偏好）
 *
 * 取证方式：服务器真实接口 + Playwright 结构导出（几何/文本/颜色/可点元素）。
 *
 * | # | 缺陷 | 取证证据 |
 * | --- | --- | --- |
 * | 1 | **当前套餐卡没有任何权益** | `mentionsTeam/Api/Seats/Workspace` 全 false，只有「机构版 2026-10 3 / 不限 篇」。用户判断「该不该升级」得自己去下面四张卡里对照找 |
 * | 2 | **没有订阅到期日** | 页面只有 `2026-10`（用量周期）。两者含义不同：用量按月重置，订阅按购买日+30天到期。用户会以为 10 月底才续费 |
 * | 3 | **额度用尽进度条还是健康蓝** | `backgroundColor = oklch(0.62 0.19 250)`（= `--primary`）。100% 用尽与用了一半长得一样 |
 * | 4 | **说「升级」但没有升级入口** | 页面上可点元素只有导航链接 + 一个空按钮。文案写「升级套餐可立即继续」，用户**没有任何办法升级** |
 * | 5 | **加载中空白** | 两个接口各延迟 3s 时，页面 `textLen = 8`（只有两个标题），无 loading/骨架/spinner |
 * | 6 | **usage 失败连累套餐列表** | `usage` 返回 500 时 `planCardCount = 0`，而 `plans` 其实成功了。用户在最需要看套餐时看不到套餐 |
 *
 * ## 为什么权益字段必须来自后端

 * 「当前套餐卡」直接渲染 `usage.allow_team` 等字段，**不**拿 `plan_id` 去
 * `plans` 列表里找。后者等于前端维护第二份套餐配置 —— 后端改权益/改价时
 * 前端会静默显示旧值。这些字段后端 `Plan` 表本来就有，只是之前没返回。
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useReducedMotion } from "motion-v";
import { ArrowUpRight, Check, Download, X } from "lucide-vue-next";
import DonutChart, { type DonutSegment } from "@/components/charts/DonutChart.vue";
import FeedbackDialog from "@/components/common/FeedbackDialog.vue";
import PageHeader from "@/components/common/PageHeader.vue";

import {
  exportBillingUsageCsv,
  getBillingUsage,
  getBillingUsageCost,
  listBillingPlans,
  redeemBillingCode,
} from "@/api/billing";
import type { ApiError } from "@/api/client";
import type { BillingPlan, BillingUsage, ModelCost } from "@/api/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { getCurrentLocale } from "@/i18n";
import { toastSuccess } from "@/lib/toast";

const reduced = useReducedMotion();
const { locale, t } = useI18n();

const usage = ref<BillingUsage | null>(null);
const plans = ref<BillingPlan[]>([]);
/** 成本估算（可选数据；失败不影响套餐与用量展示）。 */
const cost = ref<ModelCost | null>(null);
const loading = ref(true);
const error = ref("");
/** 导出进行中（防重复点击）。 */
const exporting = ref(false);
/** 套餐对比区的锚点：升级引导按钮滚到这里。 */
const plansSection = ref<HTMLElement | null>(null);
/** 套餐升级申请反馈弹窗（#148 项 7） */
const upgradeDialogOpen = ref(false);
const upgradeTargetPlan = ref<BillingPlan | null>(null);

/** 兑换码自助升级（Issue #167 Phase A）。 */
const redeemCode = ref("");
const redeeming = ref(false);
const redeemError = ref("");
/** 最近一次兑换成功（用于即时反馈，不等 reload 的接口返回）。 */
const lastRedeemed = ref<{ planName: string; periodEnd: string } | null>(null);

/** 本地化日期展示；非法值给「—」而不是伪造日期。 */
function formatLocalDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  const activeLocale = locale.value || getCurrentLocale();
  return parsed.toLocaleDateString(activeLocale === "en" ? "en-US" : "zh-CN");
}

async function submitRedeem() {
  const code = redeemCode.value.trim();
  if (!code) {
    redeemError.value = t("settings.plan.redeem.errRequired");
    return;
  }
  redeeming.value = true;
  redeemError.value = "";
  try {
    const result = await redeemBillingCode(code);
    redeemCode.value = "";
    lastRedeemed.value = {
      planName: result.plan_name,
      periodEnd: result.period_end,
    };
    toastSuccess(t("settings.plan.redeem.toastSuccess", { planName: result.plan_name }));
    // 兑换会改变套餐与用量口径，刷新整页数据；失败只影响本次反馈，不阻塞其它卡片。
    await load();
  } catch (err) {
    redeemError.value = (err as ApiError)?.message || t("settings.plan.redeem.errFailed");
  } finally {
    redeeming.value = false;
  }
}

function requestPlanUpgrade(targetPlan: BillingPlan) {
  upgradeTargetPlan.value = targetPlan;
  upgradeDialogOpen.value = true;
}

const upgradePrefillContent = computed(() => {
  const target = upgradeTargetPlan.value;
  if (!target) return "";
  const currentName = usage.value?.plan_name ?? t("settings.plan.plansList.currentPlanFallback");
  return t("settings.plan.plansList.upgradePrefill", {
    current: currentName,
    target: target.name,
    price: formatPrice(target.price_cents),
  });
});

/** 不限篇数的哨兵值（与后端 `UNLIMITED_REVIEWS` 对齐）。 */
const UNLIMITED = -1;

const isUnlimited = computed(() => usage.value?.monthly_reviews === UNLIMITED);

/**
 * 额度是否已用尽。
 *
 * 用 `reviews_remaining === 0` 判定，**不自己算** `used >= limit`：
 * 剩余量的口径（含下限 0）在服务端定义，前端重算会漂移。
 */
const isExhausted = computed(() => usage.value?.reviews_remaining === 0);

const usedPercent = computed(() => {
  const current = usage.value;
  // 不限篇数 / 免费档 0 额度都不画进度条，这里返回 0 只是兜底
  if (!current || current.monthly_reviews <= 0) return 0;
  const percent = (current.reviews_used / current.monthly_reviews) * 100;
  return Math.min(100, Math.max(0, Math.round(percent)));
});

/**
 * 进度条配色：**只在用尽时变警示色**。
 *
 * 为什么不是「越高越红」：工作台里 80% 是常态，天天红色会让警示失去意义。
 * 只有「已经不能再跑任务」这个状态才需要立刻吸引注意。
 */
const progressBarClass = computed(() =>
  isExhausted.value ? "bg-warning" : "bg-primary"
);

/** 额度用尽时给升级引导（不是「联系管理员」这种无用提示）。 */
const showUpgradeHint = computed(() => isExhausted.value);

/** 当前套餐的权益列表（全部来自后端 `usage`，不查 `plans`）。 */
const entitlements = computed(() => {
  const current = usage.value;
  if (!current) return [];
  return [
    {
      key: "team",
      label: t("settings.plan.entitlements.team"),
      enabled: Boolean(current.allow_team),
      detail: current.allow_team
        ? t("settings.plan.entitlements.supported")
        : t("settings.plan.entitlements.unsupported"),
    },
    {
      key: "api",
      label: t("settings.plan.entitlements.api"),
      enabled: Boolean(current.allow_api_access),
      detail: current.allow_api_access
        ? t("settings.plan.entitlements.supported")
        : t("settings.plan.entitlements.unsupported"),
    },
    {
      key: "workspaces",
      label: t("settings.plan.entitlements.workspaces"),
      enabled: (current.max_workspaces ?? 0) > 0,
      detail:
        (current.max_workspaces ?? 0) > 0
          ? t("settings.plan.entitlements.workspaceCount", { n: current.max_workspaces ?? 0 })
          : t("settings.plan.entitlements.unavailable"),
    },
    {
      key: "seats",
      label: t("settings.plan.entitlements.seats"),
      enabled: (current.max_seats_per_workspace ?? 0) > 0,
      detail:
        (current.max_seats_per_workspace ?? 0) > 0
          ? t("settings.plan.entitlements.seatsPerWorkspace", { n: current.max_seats_per_workspace ?? 0 })
          : t("settings.plan.entitlements.unavailable"),
    },
  ];
});

/** 订阅到期日文本；免费档没有到期概念（`period_end` 为 null）。 */
const periodEndText = computed(() => {
  const value = usage.value?.period_end;
  if (!value) {
    return t("settings.plan.periodEndFree");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  const activeLocale = locale.value || getCurrentLocale();
  const formatted = parsed.toLocaleDateString(activeLocale === "en" ? "en-US" : "zh-CN");
  return t("settings.plan.periodEndAt", { date: formatted });
});

/**
 * 模型用量分账（Issue #15 P2）。
 *
 * 旧后端可能不返回 `model_usage`（滚动发布窗口），此时整块不渲染，
 * 而不是显示一排 0 让用户以为「本月没跑过任务」。
 */
const modelUsage = computed(() => usage.value?.model_usage ?? null);
const modelTotalTokens = computed(() => modelUsage.value?.total.tokens ?? 0);
const platformPercent = computed(() => {
  const total = modelTotalTokens.value;
  if (total <= 0) return 0;
  return Math.round(((modelUsage.value?.platform.tokens ?? 0) / total) * 100);
});
const byokPercent = computed(() => {
  const total = modelTotalTokens.value;
  if (total <= 0) return 0;
  return 100 - platformPercent.value;
});

function formatTokens(tokens: number): string {
  const activeLocale = locale.value || getCurrentLocale();
  return tokens.toLocaleString(activeLocale === "en" ? "en-US" : "zh-CN");
}

/**
 * 金额展示：小额保留 6 位，大额 4 位。
 *
 * `null` 是「未收录单价」，**不是 0**，必须显式区分。
 */
function formatUsd(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return t("settings.plan.cost.unpriced");
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return "—";
  }
  return amount < 0.01 ? `$${amount.toFixed(6)}` : `$${amount.toFixed(4)}`;
}

/**
 * 下载本月账单 CSV。
 *
 * 必须走 `fetch → blob → a[download]`：端点要 `Authorization` 头，
 * 直接 `<a href>` 带不上，只会拿到 401。
 */
async function exportUsage() {
  const current = modelUsage.value;
  if (!current || exporting.value) {
    return;
  }
  exporting.value = true;
  error.value = "";
  try {
    const blob = await exportBillingUsageCsv(current.period_key);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `veripaper-usage-${current.period_key}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toastSuccess(t("settings.plan.modelUsage.exportedToast"));
  } catch (err) {
    error.value = (err as Error).message || t("settings.plan.modelUsage.exportFailed");
  } finally {
    exporting.value = false;
  }
}

/** 分 → 元。免费档显示「免费」。 */
function formatPrice(cents: number | undefined): string {
  if (!cents) return t("settings.plan.freePrice");
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? `¥${yuan}` : `¥${yuan.toFixed(2)}`;
}

const modelUsageSegments = computed<DonutSegment[]>(() => {
  const m = modelUsage.value;
  if (!m || m.platform.tokens + m.byok.tokens <= 0) return [];
  return [
    {
      id: "platform",
      label: t("settings.plan.modelUsage.platformLabel"),
      value: m.platform.tokens,
      color: "var(--primary)",
      hint: `${formatTokens(m.platform.tokens)} (${platformPercent.value}%)`,
    },
    {
      id: "byok",
      label: t("settings.plan.modelUsage.byokLabel"),
      value: m.byok.tokens,
      color: "var(--success)",
      hint: `${formatTokens(m.byok.tokens)} (${byokPercent.value}%)`,
    },
  ];
});

function formatReviews(reviews: number): string {
  return reviews === UNLIMITED
    ? t("settings.plan.unlimited")
    : t("settings.plan.reviewsPerMonth", { n: reviews });
}

function formatWorkspaces(count: number): string {
  return count > 0
    ? t("settings.plan.plansList.workspacesCount", { n: count })
    : t("settings.plan.plansList.noTeam");
}

/** 滚动到套餐对比区（升级引导的落地动作）。 */
function scrollToPlans() {
  const prefersReduced =
    reduced.value ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  plansSection.value?.scrollIntoView({
    behavior: prefersReduced ? "auto" : "smooth",
    block: "start",
  });
}

/**
 * 加载数据。
 *
 * ## 两个接口**分别**处理失败（重设计缺陷 6）
 *
 * 原先用 `Promise.all` —— 任一失败就整体进 catch，`plans` 明明成功了也被丢掉，
 * 于是 4 张套餐卡全部消失。而用户恰恰在「额度出问题」时最需要看套餐。
 *
 * 现在用 `allSettled`：谁的错谁报，能显示的照常显示。
 */
async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const [usageResult, plansResult, costResult] = await Promise.allSettled([
      getBillingUsage(),
      listBillingPlans(),
      getBillingUsageCost(),
    ]);

    if (plansResult.status === "fulfilled") {
      plans.value = plansResult.value;
    }
    if (usageResult.status === "fulfilled") {
      usage.value = usageResult.value;
    }
    // 成本是附加信息：失败就隐藏这张卡，不拖累套餐与用量
    if (costResult.status === "fulfilled") {
      cost.value = costResult.value;
    }

    // 错误消息：优先报用量（用户更关心「我这个月还能不能跑」）
    const failures = [
      usageResult.status === "rejected" ? t("settings.plan.errors.usageLabel") : null,
      plansResult.status === "rejected" ? t("settings.plan.errors.plansLabel") : null,
    ].filter(Boolean);
    if (failures.length) {
      const reason =
        usageResult.status === "rejected"
          ? usageResult.reason
          : plansResult.status === "rejected"
            ? plansResult.reason
            : null;
      const detail = reason instanceof Error ? reason.message : "";
      const items = failures.join(t("settings.plan.errors.joiner"));
      error.value = detail
        ? t("settings.plan.errors.loadFailedWithDetail", { items, detail })
        : t("settings.plan.errors.loadFailed", { items });
    }
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      :eyebrow="t('settings.plan.eyebrow')"
      :title="t('settings.plan.title')"
      :description="t('settings.plan.description')"
    />

    <ErrorBanner
      :message="error"
      :retryable="true"
      :retrying="loading"
      @dismiss="error = ''"
      @retry="load()"
    />

    <!-- 加载态：0ms 即刻占位且不用 useDelayedLoading（守卫 PlanView.test.ts:473-482），结构匹配当前套餐卡 + 4 张对比卡 -->
    <div
      v-if="loading"
      data-test="plan-loading"
      aria-busy="true"
      class="space-y-6"
    >
      <span class="sr-only">{{ t("settings.plan.loadingSr") }}</span>
      <div class="h-56 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none" />
      <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div
          v-for="idx in 4"
          :key="`plan-skel-${idx}`"
          class="h-52 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
        />
      </div>
    </div>

    <template v-else>
      <Card v-if="usage" class="rounded-lg" data-test="plan-current">
        <!-- 当前套餐：名字 + 月费 + 用量 + **权益** + 到期日 -->
        <CardHeader>
          <CardTitle class="flex flex-wrap items-center gap-2 text-base">
            <span>{{ usage.plan_name }}</span>
            <Badge variant="success">{{ t("settings.plan.currentBadge") }}</Badge>
            <span class="text-sm font-normal text-muted-foreground">
              {{ formatPrice(usage.price_cents) }}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-4">
          <!-- 用量 -->
          <div>
            <div class="flex flex-wrap items-baseline gap-2 text-sm">
              <span class="text-2xl font-semibold tabular-nums">{{ usage.reviews_used }}</span>
              <span class="text-muted-foreground">
                / {{ isUnlimited ? t("settings.plan.unlimited") : usage.monthly_reviews }}{{ t("settings.plan.reviewsUnit") }}
              </span>
              <span
                v-if="!isUnlimited"
                :class="['text-muted-foreground', isExhausted ? 'text-warning' : '']"
              >
                {{ t("settings.plan.remaining", { n: usage.reviews_remaining }) }}
              </span>
              <span
                data-test="plan-period-key"
                class="ml-auto text-xs text-muted-foreground tabular-nums"
              >
                {{ t("settings.plan.periodKey", { key: usage.period_key }) }}
              </span>
            </div>

            <div
              v-if="!isUnlimited"
              class="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              :aria-valuenow="usedPercent"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <!-- 用尽才变警示色（缺陷 3）：语义 token，统一 GPU scaleX 动画，兼顾 '--progress' 测试断言 -->
              <div
                data-test="plan-progress-bar"
                :class="[
                  'h-full w-full origin-left rounded-full transition-transform duration-200 ease-out motion-reduce:transition-none',
                  progressBarClass,
                ]"
                :style="{
                  transform: `scaleX(${usedPercent / 100})`,
                  '--progress': `${usedPercent}%`,
                }"
              />
            </div>
          </div>

          <!-- 权益：四项全部来自后端 usage 字段（缺陷 1） -->
          <div data-test="plan-entitlements" class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div
              v-for="item in entitlements"
              :key="item.key"
              :data-test="`plan-entitlement-${item.key}`"
              class="rounded-md border border-border px-2.5 py-2"
            >
              <p class="flex items-center gap-1 text-[11px] text-muted-foreground">
                <component
                  :is="item.enabled ? Check : X"
                  :size="11"
                  :class="item.enabled ? 'text-success' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                {{ item.label }}
              </p>
              <p
                :class="[
                  'mt-0.5 text-sm font-medium tabular-nums',
                  item.enabled ? 'text-foreground' : 'text-muted-foreground',
                ]"
              >
                {{ item.detail }}
              </p>
            </div>
          </div>

          <!-- 订阅到期日（缺陷 2）：与用量周期分开显示 -->
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span data-test="plan-period-end">{{ periodEndText }}</span>
            <span v-if="usage.max_documents_per_task">
              {{ t("settings.plan.maxDocsPerTask", { n: usage.max_documents_per_task }) }}
            </span>
            <span v-if="usage.seats_purchased">
              {{ t("settings.plan.seatsPurchased", { n: usage.seats_purchased }) }}
            </span>
          </div>

          <!-- 额度用尽：文案 + **可点的升级入口**（缺陷 4） -->
          <div
            v-if="showUpgradeHint"
            data-test="plan-upgrade-hint"
            class="flex flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/8 px-3 py-2"
          >
            <p class="text-sm text-foreground">
              {{ t("settings.plan.exhaustedHint", { key: usage.period_key }) }}
            </p>
            <Button
              type="button"
              size="sm"
              data-test="plan-upgrade-action"
              class="bg-foreground text-background hover:bg-foreground/90 focus:outline-solid focus:outline-2 focus:outline-ring focus:outline-offset-2 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
              @click="scrollToPlans"
            >
              {{ t("settings.plan.viewPlansBtn") }}
              <ArrowUpRight :size="12" aria-hidden="true" />
            </Button>
          </div>
        </CardContent>
      </Card>

      <EmptyState
        v-else-if="!error"
        testid="plan-empty"
        :title="t('settings.plan.emptyTitle')"
        :description="t('settings.plan.emptyDesc')"
      />

      <!-- 兑换码自助升级（Issue #167 Phase A）：不依赖在线支付，管理员先售卖/发放兑换码 -->
      <Card v-if="!loading" class="rounded-lg" data-test="plan-redeem">
        <CardHeader>
          <CardTitle class="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span>{{ t("settings.plan.redeem.title") }}</span>
            <span class="text-xs font-normal text-muted-foreground">
              {{ t("settings.plan.redeem.subtitle") }}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-2">
          <form class="flex flex-wrap items-start gap-2" @submit.prevent="submitRedeem">
            <div class="min-w-0 flex-1">
              <label for="redeem-code" class="sr-only">{{ t("settings.plan.redeem.inputLabel") }}</label>
              <input
                id="redeem-code"
                v-model="redeemCode"
                data-test="redeem-code-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                :placeholder="t('settings.plan.redeem.placeholder')"
                class="h-8 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
                :disabled="redeeming"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              data-test="redeem-code-submit"
              :disabled="redeeming || !redeemCode.trim()"
            >
              {{ redeeming ? t("settings.plan.redeem.submitting") : t("settings.plan.redeem.submit") }}
            </Button>
          </form>
          <p v-if="redeemError" data-test="redeem-code-error" class="text-xs text-destructive">
            {{ redeemError }}
          </p>
          <p
            v-else-if="lastRedeemed"
            data-test="redeem-code-success"
            class="text-xs text-success"
          >
            {{ t("settings.plan.redeem.successLine", { planName: lastRedeemed.planName, date: formatLocalDate(lastRedeemed.periodEnd) }) }}
          </p>
          <p class="text-xs text-muted-foreground">
            {{ t("settings.plan.redeem.hint") }}
          </p>
        </CardContent>
      </Card>

      <!-- 模型用量分账（Issue #15 P2）：平台模型 vs 自带模型 -->
      <Card v-if="usage && modelUsage" class="rounded-lg" data-test="plan-model-usage">
        <CardHeader>
          <CardTitle class="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span>{{ t("settings.plan.modelUsage.title") }}</span>
            <div class="ml-auto flex flex-wrap items-center gap-2">
              <span class="text-xs font-normal text-muted-foreground">
                {{ t("settings.plan.modelUsage.subtitle", { key: modelUsage.period_key }) }}
              </span>
              <Button
                variant="secondary"
                size="sm"
                :disabled="exporting"
                data-test="export-usage-csv"
                @click="exportUsage"
              >
                <Download />
                {{ exporting ? t("settings.plan.modelUsage.exporting") : t("settings.plan.modelUsage.exportCsv") }}
              </Button>
            </div>
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-3">
          <div class="grid gap-2 sm:grid-cols-2">
            <div
              data-test="model-usage-platform"
              class="rounded-md border border-border px-2.5 py-2"
            >
              <p class="text-[11px] text-muted-foreground">{{ t("settings.plan.modelUsage.platformLabel") }}</p>
              <p class="mt-0.5 text-sm font-medium tabular-nums">
                {{ formatTokens(modelUsage.platform.tokens) }} tokens
                <span class="font-normal text-muted-foreground">
                  {{ t("settings.plan.modelUsage.tasksCount", { n: modelUsage.platform.tasks }) }}
                </span>
              </p>
            </div>
            <div data-test="model-usage-byok" class="rounded-md border border-border px-2.5 py-2">
              <p class="text-[11px] text-muted-foreground">{{ t("settings.plan.modelUsage.byokLabel") }}</p>
              <p class="mt-0.5 text-sm font-medium tabular-nums">
                {{ formatTokens(modelUsage.byok.tokens) }} tokens
                <span class="font-normal text-muted-foreground">
                  {{ t("settings.plan.modelUsage.tasksCount", { n: modelUsage.byok.tasks }) }}
                </span>
              </p>
            </div>
          </div>

          <div
            v-if="modelTotalTokens > 0"
            class="flex h-2 w-full overflow-hidden rounded-full bg-muted"
            role="img"
            :aria-label="t('settings.plan.modelUsage.ariaLabel', { platform: platformPercent, byok: byokPercent })"
          >
            <div
              data-test="model-usage-platform-bar"
              class="h-full bg-primary"
              :style="{ width: `${platformPercent}%` }"
            />
            <div
              data-test="model-usage-byok-bar"
              class="h-full bg-success"
              :style="{ width: `${byokPercent}%` }"
            />
          </div>

          <DonutChart
            v-if="modelUsageSegments.length"
            class="border-t border-border pt-3"
            :segments="modelUsageSegments"
            :center-value="formatTokens(modelTotalTokens)"
            :center-label="t('settings.plan.modelUsage.donutCenterLabel')"
            :size="112"
            :stroke-width="12"
          />

          <p class="text-xs text-muted-foreground">
            {{ t("settings.plan.modelUsage.summary", { tokens: formatTokens(modelTotalTokens), tasks: modelUsage.total.tasks }) }}
          </p>
        </CardContent>
      </Card>

      <!-- 按模型单价估算成本（Issue #15 P2）：估算值，不是结算账单 -->
      <Card v-if="cost" class="rounded-lg" data-test="plan-model-cost">
        <CardHeader>
          <CardTitle class="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span class="flex items-center gap-2">
              {{ t("settings.plan.cost.title") }}
              <Badge variant="outline">{{ t("settings.plan.cost.badge") }}</Badge>
            </span>
            <span class="text-xs font-normal text-muted-foreground">
              {{ t("settings.plan.cost.subtitle", { key: cost.period_key }) }}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-3">
          <div class="flex flex-wrap items-baseline gap-2">
            <span data-test="cost-total" class="text-2xl font-semibold tabular-nums">
              {{ formatUsd(cost.total_cost) }}
            </span>
            <span class="text-xs text-muted-foreground">{{ t("settings.plan.cost.pricedTotalHint") }}</span>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="py-1.5 pr-3 font-medium">{{ t("settings.plan.cost.colModel") }}</th>
                  <th class="py-1.5 pr-3 font-medium">{{ t("settings.plan.cost.colSource") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.plan.cost.colTokens") }}</th>
                  <th class="py-1.5 text-right font-medium">{{ t("settings.plan.cost.colCost") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in cost.models"
                  :key="`${row.provider}-${row.model}-${row.is_byok}`"
                  :data-test="`cost-row-${row.provider}-${row.model}`"
                  class="border-b border-border/60 last:border-0"
                >
                  <td class="py-1.5 pr-3 font-medium">{{ row.model || t("settings.plan.cost.unknownModel") }}</td>
                  <td class="py-1.5 pr-3 text-muted-foreground">
                    {{ row.is_byok ? t("settings.plan.cost.byokSource") : t("settings.plan.cost.platformSource") }}
                    <span v-if="row.model_source === 'platform_default'" class="text-[11px]">
                      {{ t("settings.plan.cost.defaultModelEstimate") }}
                    </span>
                  </td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">
                    {{ formatTokens(row.total_tokens) }}
                  </td>
                  <td
                    class="py-1.5 text-right tabular-nums"
                    :class="row.priced ? '' : 'text-warning'"
                  >
                    {{ formatUsd(row.total_cost) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-if="cost.unpriced_tokens > 0" data-test="cost-unpriced" class="text-xs text-warning">
            {{ t("settings.plan.cost.unpricedNotice", { tokens: formatTokens(cost.unpriced_tokens) }) }}
          </p>
          <p class="text-xs text-muted-foreground">
            {{ t("settings.plan.cost.disclaimer") }}
            <span v-if="cost.split_estimated_tokens > 0">
              {{ t("settings.plan.cost.splitEstimated", { tokens: formatTokens(cost.split_estimated_tokens) }) }}
            </span>
          </p>
        </CardContent>
      </Card>

      <!-- 套餐对比区 -->
      <section ref="plansSection" class="space-y-3">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h2 class="text-base font-medium">{{ t("settings.plan.plansList.title") }}</h2>
          <p class="text-xs text-muted-foreground">
            {{ t("settings.plan.plansList.subtitle") }}
          </p>
        </div>

        <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Card
            v-for="item in plans"
            :key="item.plan_id"
            :data-test="`plan-card-${item.plan_id}`"
            :data-current="String(usage?.plan_id === item.plan_id)"
            :class="usage?.plan_id === item.plan_id ? 'border-primary/40 ring-1 ring-primary/20' : ''"
          >
            <CardHeader>
              <CardTitle class="flex items-center justify-between text-base">
                {{ item.name }}
                <Badge v-if="usage?.plan_id === item.plan_id" variant="success">{{ t("settings.plan.currentCardBadge") }}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2 text-sm">
              <p class="text-lg font-semibold tabular-nums">{{ formatPrice(item.price_cents) }}</p>
              <p class="text-muted-foreground">{{ formatReviews(item.monthly_reviews) }}</p>
              <p class="flex items-center gap-1 text-muted-foreground">
                <component
                  :is="item.allow_team ? Check : X"
                  :size="14"
                  :class="item.allow_team ? 'text-success' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                {{ formatWorkspaces(item.max_workspaces) }}
              </p>
              <p class="flex items-center gap-1 text-muted-foreground">
                <component
                  :is="item.max_seats_per_workspace > 0 ? Check : X"
                  :size="14"
                  :class="item.max_seats_per_workspace > 0 ? 'text-success' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                {{
                  item.max_seats_per_workspace > 0
                    ? t("settings.plan.plansList.seatsPerWorkspace", { n: item.max_seats_per_workspace })
                    : t("settings.plan.plansList.noSeats")
                }}
              </p>
              <p class="flex items-center gap-1 text-muted-foreground">
                <component
                  :is="item.allow_api_access ? Check : X"
                  :size="14"
                  :class="item.allow_api_access ? 'text-success' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                {{ t("settings.plan.plansList.apiPrefix") }}{{ item.allow_api_access ? t("settings.plan.entitlements.supported") : t("settings.plan.entitlements.unsupported") }}
              </p>
              <p v-if="item.description" class="pt-1 text-xs text-muted-foreground">
                {{ item.description }}
              </p>
              <div
                v-if="usage && item.plan_id !== usage.plan_id && item.price_cents > (usage.price_cents ?? 0)"
                class="pt-2"
              >
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  class="w-full"
                  :data-test="`plan-apply-upgrade-${item.plan_id}`"
                  @click="requestPlanUpgrade(item)"
                >
                  {{ t("settings.plan.plansList.applyUpgrade") }}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>
    </template>

    <FeedbackDialog
      v-model:open="upgradeDialogOpen"
      initial-category="question"
      :initial-content="upgradePrefillContent"
      :dialog-title="t('settings.plan.upgradeDialog.title')"
      :dialog-description="t('settings.plan.upgradeDialog.description')"
    />
  </div>
</template>
