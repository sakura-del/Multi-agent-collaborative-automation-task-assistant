<script setup lang="ts">
/**
 * 管理员侧 BYOK 渗透率看板（Issue #15 P2）。
 *
 * ## 四个数各有分母，必须一起显示
 *
 * - BYOK 任务占比 = BYOK 任务 / 全部任务
 * - BYOK token 占比 = BYOK token / 全部 token
 * - BYOK 用户渗透率 = 跑过 BYOK 的用户 / 跑过任务的用户
 * - 有凭据用户占比 = 有凭据的用户 / 跑过任务的用户
 *
 * 只显示一个「渗透率」会让运营误判：用户可能配了 key 但一直跑平台模型
 * （有凭据 ≠ 用过），也可能没配 key 却全用平台。两个口径分开，才知道
 * 该优化接入流程还是该引导切换。
 *
 * ⚠️ 测试契约：`byok-refresh` / `byok-error` / `byok-days-<n>` /
 * `byok-task-share` / `byok-token-share` / `byok-user-penetration` /
 * `byok-credential-penetration` / `byok-credentials` / `byok-trend-row-<date>` /
 * `byok-provider-<provider>-<model>` / `byok-top-user-<username>` / `byok-empty`。
 */
import { computed, defineComponent, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RefreshCw, ShieldCheck } from "lucide-vue-next";

import { getByokOverview } from "@/api/admin";
import type { ByokOverview } from "@/api/types";
import BarTrendChart, { type BarTrendItem } from "@/components/charts/BarTrendChart.vue";
import DonutChart, { type DonutSegment } from "@/components/charts/DonutChart.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, StatCard } from "@/components/ui/card";
import EmptyState from "@/components/common/EmptyState.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { useAnimatedNumber } from "@/composables/useAnimatedNumber";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { getCurrentLocale } from "@/i18n";
import { toastSuccess } from "@/lib/toast";

const { locale, t } = useI18n();
const overview = ref<ByokOverview | null>(null);
// 与后台管理（/admin）统一默认统计近 7 天窗口（Issue #56）
const days = ref(7);
const loading = ref(true);
const showSkeleton = useDelayedLoading(loading);
const error = ref("");

/**
 * 局部百分比动态 KPI 卡（RECHECK-B4）：仅在 `v-else-if="overview"` 内挂载，
 * 保证首屏异步返回同步呈现目标值，仅后续切换时间窗口或手动刷新时平滑插值。
 */
const AnimatedPercentStatCard = defineComponent({
  name: "AnimatedPercentStatCard",
  props: {
    label: { type: String, required: true },
    share: { type: Number, required: true },
    hint: { type: String, default: undefined },
    valueTestid: { type: String, default: undefined },
  },
  setup(cardProps) {
    const animated = useAnimatedNumber(() => cardProps.share * 100);
    const displayValue = computed(() => `${animated.value.toFixed(1)}%`);
    return () =>
      h(StatCard, {
        label: cardProps.label,
        value: displayValue.value,
        hint: cardProps.hint,
        valueTestid: cardProps.valueTestid,
      });
  },
});

const DAY_OPTIONS = [7, 30, 90] as const;

const isEmpty = computed(() => (overview.value?.totals.tasks ?? 0) === 0);

/** 趋势只画最近 14 天：90 天全画在行内会变成噪音，完整数据在接口里。 */
const trend = computed(() => (overview.value?.trend ?? []).slice(-14));

const trendBars = computed<BarTrendItem[]>(() => {
  void locale.value;
  return trend.value.map((point) => ({
    key: point.date,
    label: point.date.slice(5),
    total: point.tokens,
    primary: point.byok_tokens,
    meta: t("settings.admin.byok.trend.pointMeta", { byok: point.byok_tasks, total: point.tasks }),
    testid: `byok-trend-row-${point.date}`,
  }));
});

const costSegments = computed<DonutSegment[]>(() => {
  void locale.value;
  const c = overview.value?.cost;
  if (!c) return [];
  const byok = Number(c.byok ?? 0);
  const platform = Number(c.platform ?? 0);
  if (!Number.isFinite(byok + platform) || byok + platform <= 0) return [];
  return [
    {
      id: "byok",
      label: t("settings.admin.byok.cost.donutByok"),
      value: byok,
      color: "var(--primary)",
      hint: formatUsd(c.byok),
    },
    {
      id: "platform",
      label: t("settings.admin.byok.cost.donutPlatform"),
      value: platform,
      color: "var(--muted-foreground)",
      hint: formatUsd(c.platform),
    },
  ];
});

function percent(value: number | undefined): string {
  return `${((value ?? 0) * 100).toFixed(1)}%`;
}

function formatTokens(tokens: number): string {
  const activeLocale = locale.value || getCurrentLocale();
  return tokens.toLocaleString(activeLocale === "en" ? "en-US" : "zh-CN");
}

/** 金额：小额 6 位、大额 4 位；null 是「未收录单价」，不是 0。 */
function formatUsd(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return t("settings.admin.byok.cost.unpriced");
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return "—";
  }
  return amount < 0.01 ? `$${amount.toFixed(6)}` : `$${amount.toFixed(4)}`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  const activeLocale = locale.value || getCurrentLocale();
  return Number.isNaN(parsed.getTime())
    ? "—"
    : parsed.toLocaleDateString(activeLocale === "en" ? "en-US" : "zh-CN");
}

async function load(manual = false): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    overview.value = await getByokOverview(days.value);
    if (manual) {
      toastSuccess(t("settings.admin.byok.refreshedToast"));
    }
  } catch (err) {
    error.value = (err as Error).message || t("settings.admin.byok.loadFailed");
  } finally {
    loading.value = false;
  }
}

function selectDays(value: number): void {
  if (days.value === value) return;
  days.value = value;
  void load(false);
}

onMounted(() => void load(false));
</script>

<template>
  <section>
    <PageHeader
      :eyebrow="t('settings.admin.byok.eyebrow')"
      :title="t('settings.admin.byok.title')"
      :description="t('settings.admin.byok.description')"
    >
      <div class="flex items-center gap-2">
        <div class="flex rounded-md border border-border p-0.5">
          <Button
            v-for="option in DAY_OPTIONS"
            :key="option"
            type="button"
            :variant="days === option ? 'default' : 'ghost'"
            size="sm"
            :data-test="`byok-days-${option}`"
            class="h-7 px-2 text-xs"
            @click="selectDays(option)"
          >
            {{ t("settings.admin.byok.daysOption", { n: option }) }}
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-test="byok-refresh"
          :disabled="loading"
          @click="load(true)"
        >
          <RefreshCw
            :size="13"
            :class="loading ? 'animate-spin motion-reduce:animate-none' : ''"
            aria-hidden="true"
          />
          {{ loading ? t("settings.admin.byok.refreshing") : t("settings.admin.byok.refresh") }}
        </Button>
      </div>
    </PageHeader>

    <ErrorBanner :message="error" testid="byok-error" @dismiss="error = ''" />

    <!-- 延迟骨架屏：匹配 4 卡渗透率 KPI + 成本与双栏图表 -->
    <div v-if="showSkeleton && !overview" class="mt-3 space-y-3" aria-busy="true" :aria-label="t('settings.admin.byok.loadingAria')">
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div
          v-for="idx in 4"
          :key="`byok-kpi-skel-${idx}`"
          class="h-24 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
        />
      </div>
      <div class="grid gap-4 lg:grid-cols-2">
        <div
          v-for="idx in 2"
          :key="`byok-chart-skel-${idx}`"
          class="h-56 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
        />
      </div>
    </div>

    <EmptyState
      v-else-if="!loading && !showSkeleton && overview && isEmpty"
      data-test="byok-empty"
      :title="t('settings.admin.byok.emptyTitle')"
      :description="t('settings.admin.byok.emptyDesc')"
    />

    <template v-else-if="overview">
      <!-- 四个渗透率：每个数字都带分母，避免「0%」歧义 -->
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <AnimatedPercentStatCard
          :label="t('settings.admin.byok.kpi.taskShare')"
          :share="overview.totals.byok_task_share"
          value-testid="byok-task-share"
          :hint="t('settings.admin.byok.kpi.taskShareHint', { byok: overview.totals.byok_tasks, total: overview.totals.tasks })"
        />

        <AnimatedPercentStatCard
          :label="t('settings.admin.byok.kpi.tokenShare')"
          :share="overview.totals.byok_token_share"
          value-testid="byok-token-share"
          :hint="t('settings.admin.byok.kpi.tokenShareHint', { byok: formatTokens(overview.totals.byok_tokens), total: formatTokens(overview.totals.tokens) })"
        />

        <AnimatedPercentStatCard
          :label="t('settings.admin.byok.kpi.userPenetration')"
          :share="overview.users.byok_penetration"
          value-testid="byok-user-penetration"
          :hint="t('settings.admin.byok.kpi.userPenetrationHint', { byok: overview.users.byok_active, active: overview.users.active })"
        />

        <AnimatedPercentStatCard
          :label="t('settings.admin.byok.kpi.credPenetration')"
          :share="overview.users.credential_penetration"
          value-testid="byok-credential-penetration"
          :hint="t('settings.admin.byok.kpi.credPenetrationHint', { withCreds: overview.users.with_credentials, active: overview.users.active })"
        />
      </div>

      <!-- 凭据健康：接入不等于可用，invalid 要能看见 -->
      <div
        data-test="byok-credentials"
        class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground"
      >
        <span class="inline-flex items-center gap-1 font-medium text-foreground">
          <ShieldCheck :size="13" aria-hidden="true" />
          {{ t("settings.admin.byok.credentialsSummary.total", { n: overview.credentials.total }) }}
        </span>
        <span>{{ t("settings.admin.byok.credentialsSummary.active", { n: overview.credentials.active }) }}</span>
        <span :class="overview.credentials.invalid > 0 ? 'text-warning' : ''">
          {{ t("settings.admin.byok.credentialsSummary.invalid", { n: overview.credentials.invalid }) }}
        </span>
        <span>{{ t("settings.admin.byok.credentialsSummary.disabled", { n: overview.credentials.disabled }) }}</span>
        <span class="ml-auto">
          {{ t("settings.admin.byok.credentialsSummary.usersWithActive", { n: overview.users.with_active_credentials }) }}
        </span>
      </div>

      <!-- 成本估算与分摊环形图 -->
      <div class="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-stretch">
        <div data-test="byok-cost" class="grid gap-2 sm:grid-cols-3">
          <StatCard
            :label="t('settings.admin.byok.cost.byokLabel')"
            size="md"
            :value="formatUsd(overview.cost.byok)"
            value-testid="byok-cost-byok"
            :hint="t('settings.admin.byok.cost.byokHint')"
          />
          <StatCard
            :label="t('settings.admin.byok.cost.platformLabel')"
            size="md"
            :value="formatUsd(overview.cost.platform)"
            value-testid="byok-cost-platform"
            :hint="t('settings.admin.byok.cost.platformHint')"
          />
          <StatCard
            :label="t('settings.admin.byok.cost.totalLabel')"
            size="md"
            :value="formatUsd(overview.cost.total)"
            value-testid="byok-cost-total"
          >
            <template #hint>
              <p
                v-if="overview.cost.unpriced_byok_tokens + overview.cost.unpriced_platform_tokens > 0"
                class="mt-0.5 text-[11px] text-warning"
              >
                {{
                  t("settings.admin.byok.cost.unpricedNotice", {
                    tokens: formatTokens(
                      overview.cost.unpriced_byok_tokens + overview.cost.unpriced_platform_tokens,
                    ),
                  })
                }}
              </p>
              <p v-else class="mt-0.5 text-[11px] text-muted-foreground">{{ t("settings.admin.byok.cost.usdPublicNotice") }}</p>
            </template>
          </StatCard>
        </div>

        <Card v-if="costSegments.length" size="compact" class="justify-center px-3.5 py-2.5">
          <DonutChart
            :segments="costSegments"
            :center-value="formatUsd(overview.cost.total)"
            :center-label="t('settings.admin.byok.cost.donutCenterLabel')"
            :size="108"
            :stroke-width="12"
          />
        </Card>
      </div>
      <p class="mt-1 text-[11px] text-muted-foreground">
        {{ t("settings.admin.byok.cost.disclaimer") }}
      </p>

      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <!-- 趋势：最近 14 天 SVG 堆叠柱状图 -->
        <Card class="rounded-lg">
          <CardHeader>
            <CardTitle class="flex items-baseline justify-between gap-2 text-base">
              <span>{{ t("settings.admin.byok.trend.title") }}</span>
              <span class="text-xs font-normal text-muted-foreground">{{ t("settings.admin.byok.trend.unit") }}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <BarTrendChart
              v-if="trendBars.length"
              :items="trendBars"
              :total-label="t('settings.admin.byok.trend.totalLabel')"
              :primary-label="t('settings.admin.byok.trend.primaryLabel')"
            />
            <p v-else class="text-sm text-muted-foreground">{{ t("settings.admin.byok.trend.empty") }}</p>
          </CardContent>
        </Card>

        <!-- 厂商分布：只统计 BYOK 任务 -->
        <Card class="rounded-lg">
          <CardHeader>
            <CardTitle class="text-base">{{ t("settings.admin.byok.providers.title") }}</CardTitle>
          </CardHeader>
          <CardContent>
            <p v-if="overview.providers.length === 0" class="text-sm text-muted-foreground">
              {{ t("settings.admin.byok.providers.empty") }}
            </p>
            <div v-else class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-border text-left text-xs text-muted-foreground">
                    <th class="py-1.5 pr-3 font-medium">{{ t("settings.admin.byok.providers.colProviderModel") }}</th>
                    <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.providers.colTasks") }}</th>
                    <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.providers.colTokens") }}</th>
                    <th class="py-1.5 text-right font-medium">{{ t("settings.admin.byok.providers.colCost") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in overview.providers"
                    :key="`${row.provider}-${row.model}`"
                    :data-test="`byok-provider-${row.provider}-${row.model}`"
                    class="border-b border-border/60 last:border-0"
                  >
                    <td class="py-1.5 pr-3">
                      <span class="font-medium">{{ row.provider }}</span>
                      <span class="text-muted-foreground"> / {{ row.model }}</span>
                    </td>
                    <td class="py-1.5 pr-3 text-right tabular-nums">{{ row.tasks }}</td>
                    <td class="py-1.5 pr-3 text-right tabular-nums">
                      {{ formatTokens(row.tokens) }}
                    </td>
                    <td class="py-1.5 text-right tabular-nums">
                      {{ row.cost === null ? t("settings.admin.byok.providers.unpricedShort") : formatUsd(row.cost) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      <!-- 配了但没用：推动切换的靶子名单（全站历史口径） -->
      <Card class="mt-4 rounded-lg" data-test="byok-dormant">
        <CardHeader>
          <CardTitle class="flex flex-wrap items-baseline justify-between gap-2 text-base">
            <span class="flex items-center gap-2">
              {{ t("settings.admin.byok.dormant.title") }}
              <Badge variant="warning">{{ overview.dormant_count }}</Badge>
            </span>
            <span class="text-xs font-normal text-muted-foreground">
              {{ t("settings.admin.byok.dormant.subtitle") }}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p
            v-if="overview.dormant_users.length === 0"
            data-test="byok-dormant-empty"
            class="text-sm text-muted-foreground"
          >
            {{ t("settings.admin.byok.dormant.empty") }}
          </p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="py-1.5 pr-3 font-medium">{{ t("settings.admin.byok.dormant.colUser") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.dormant.colCreds") }}</th>
                  <th class="py-1.5 pr-3 font-medium">{{ t("settings.admin.byok.dormant.colRecent") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.dormant.colPlatformTasks") }}</th>
                  <th class="py-1.5 text-right font-medium">{{ t("settings.admin.byok.dormant.colPlatformTokens") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="user in overview.dormant_users"
                  :key="user.user_id"
                  :data-test="`byok-dormant-${user.username}`"
                  class="border-b border-border/60 last:border-0"
                >
                  <td class="py-1.5 pr-3 font-medium">{{ user.username }}</td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">
                    {{ user.active_credentials }} / {{ user.credentials }}
                  </td>
                  <td class="py-1.5 pr-3 text-muted-foreground">
                    {{ formatDate(user.latest_credential_at) }}
                    <span v-if="user.days_since_credential !== null" class="text-[11px]">
                      {{ t("settings.admin.byok.dormant.daysAgo", { days: user.days_since_credential }) }}
                    </span>
                  </td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">{{ user.platform_tasks }}</td>
                  <td class="py-1.5 text-right tabular-nums">
                    {{ formatTokens(user.platform_tokens) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <!-- Top 用户：按 BYOK token 排序，没有 BYOK 的用户不在表里 -->
      <Card class="mt-4 rounded-lg">
        <CardHeader>
          <CardTitle class="flex items-baseline justify-between gap-2 text-base">
            <span>{{ t("settings.admin.byok.topUsers.title") }}</span>
            <Badge variant="outline">{{ t("settings.admin.byok.topUsers.badge") }}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p v-if="overview.top_users.length === 0" class="text-sm text-muted-foreground">
            {{ t("settings.admin.byok.topUsers.empty") }}
          </p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="py-1.5 pr-3 font-medium">{{ t("settings.admin.byok.topUsers.colUser") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.topUsers.colTasks") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.topUsers.colTokens") }}</th>
                  <th class="py-1.5 pr-3 text-right font-medium">{{ t("settings.admin.byok.topUsers.colCost") }}</th>
                  <th class="py-1.5 text-right font-medium">{{ t("settings.admin.byok.topUsers.colShare") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="user in overview.top_users"
                  :key="user.user_id"
                  :data-test="`byok-top-user-${user.username}`"
                  class="border-b border-border/60 last:border-0"
                >
                  <td class="py-1.5 pr-3 font-medium">{{ user.username }}</td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">
                    {{ user.byok_tasks }} / {{ user.tasks }}
                  </td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">
                    {{ formatTokens(user.byok_tokens) }}
                  </td>
                  <td class="py-1.5 pr-3 text-right tabular-nums">
                    {{ user.byok_cost === null ? t("settings.admin.byok.topUsers.unpricedShort") : formatUsd(user.byok_cost) }}
                  </td>
                  <td class="py-1.5 text-right tabular-nums">
                    {{ percent(user.byok_token_share) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </template>
  </section>
</template>
