<script setup lang="ts">
/**
 * 设计演示页（不进导航、不接生产数据）。
 *
 * 目的：在动生产页面之前，先把「新配色 + beUI 时间线 + 新表面」的手感
 * 做出来给你确认。配色在这里用局部 token 覆盖，**不影响**其它页面的
 * 现有青绿主题。
 *
 * 路由：`/design/timeline`（requiresAdmin，仅管理员可访问，Issue #62）。
 * 确认后再把 token 提升为全局，并按方案逐页迁移。
 */
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeft } from "lucide-vue-next";

import BeTimeline, { type BeTimelineEvent } from "@/components/motion/BeTimeline.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type DemoStatus = "running" | "completed" | "needs-review" | "failed";

interface DemoTask extends BeTimelineEvent {
  kind: string;
  status: DemoStatus;
  progress: number;
  meta: string;
}

const { locale, t } = useI18n();

const TASK_META: readonly { id: string; date: string; status: DemoStatus; progress: number }[] = [
  { id: "t-0927", date: "2025-09-27", status: "completed", progress: 100 },
  { id: "t-1103", date: "2025-11-03", status: "completed", progress: 100 },
  { id: "t-0118", date: "2026-01-18", status: "completed", progress: 100 },
  { id: "t-0406", date: "2026-04-06", status: "failed", progress: 62 },
  { id: "t-0712", date: "2026-07-12", status: "completed", progress: 100 },
  { id: "t-0930", date: "2026-09-30", status: "needs-review", progress: 88 },
  { id: "t-1108", date: "2026-11-08", status: "completed", progress: 100 },
  { id: "t-1116", date: "2026-11-16", status: "running", progress: 68 },
];

const tasks = computed<DemoTask[]>(() => {
  void locale.value;
  return TASK_META.map((item, idx) => ({
    ...item,
    title: t(`settings.designTimeline.tasks.${idx}.title`),
    kind: t(`settings.designTimeline.tasks.${idx}.kind`),
    meta: t(`settings.designTimeline.tasks.${idx}.meta`),
  }));
});

const ALERT_VARIANTS = ["info", "success", "warning", "destructive"] as const;
const alerts = computed(() => {
  void locale.value;
  return ALERT_VARIANTS.map((variant, idx) => ({
    variant,
    title: t(`settings.designTimeline.alertsSection.items.${idx}.title`),
    description: t(`settings.designTimeline.alertsSection.items.${idx}.description`),
  }));
});

const SWATCH_VALUES = ["#FFFFFF", "#17181A", "#2F5BFF", "#E9EEFF"] as const;
const swatches = computed(() => {
  void locale.value;
  return SWATCH_VALUES.map((value, idx) => ({
    value,
    name: t(`settings.designTimeline.swatchesSection.items.${idx}.name`),
  }));
});

const alertVersion = ref(0);
/** 演示 selected 视觉：点击卡片切换。 */
const cardSelected = ref(true);
/** 分页演示：20 页足够看到两组省略号。 */
const demoPage = ref(1);

function statusLabel(status: DemoStatus): string {
  return t(`settings.designTimeline.statusLabels.${status}`);
}

function mediaTone(status: DemoStatus): string {
  if (status === "running") return "bg-primary/10 text-primary";
  if (status === "needs-review") return "bg-warning/15 text-warning";
  if (status === "failed") return "bg-destructive/15 text-destructive";
  return "bg-muted text-muted-foreground";
}

function barColor(status: DemoStatus): string {
  if (status === "running") return "bg-primary";
  if (status === "needs-review") return "bg-warning";
  if (status === "failed") return "bg-destructive";
  return "bg-foreground";
}

function onSelect(id: string) {
  void id;
}
</script>

<template>
  <div
    class="min-h-screen overflow-x-hidden bg-background px-5 py-10 text-foreground sm:px-8"
  >
    <div class="mx-auto w-full max-w-6xl">
      <header class="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p class="mb-2 text-[10px] font-semibold tracking-[0.16em] text-primary uppercase">
            {{ t("settings.designTimeline.eyebrow") }}
          </p>
          <h1 class="font-display text-3xl font-medium tracking-[-0.035em]">
            {{ t("settings.designTimeline.title") }}
          </h1>
          <p class="mt-2 max-w-xl text-sm text-muted-foreground">
            {{ t("settings.designTimeline.description") }}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          @click="$router.back()"
        >
          <ArrowLeft :size="13" aria-hidden="true" />
          {{ t("settings.designTimeline.back") }}
        </Button>
      </header>

      <div class="rounded-3xl border border-border bg-card p-2">
        <BeTimeline
          :events="tasks"
          :height="560"
          :item-width="340"
          :aria-label="t('settings.designTimeline.timelineAria')"
          @activate="onSelect"
        >
          <template #media="{ event }">
            <div
              class="flex h-full w-full flex-col justify-between p-3"
              :class="mediaTone((event as DemoTask).status)"
            >
              <div class="flex items-center justify-between text-xs font-medium">
                <span>{{ (event as DemoTask).kind }}</span>
                <span class="tabular-nums">{{ (event as DemoTask).progress }}%</span>
              </div>
              <div>
                <p class="text-[11px] font-medium tracking-wide uppercase">
                  {{ statusLabel((event as DemoTask).status) }}
                </p>
                <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-foreground/10">
                  <div
                    class="h-full w-full origin-left rounded-full transition-transform duration-200 ease-out motion-reduce:transition-none"
                    :class="barColor((event as DemoTask).status)"
                    :style="{ transform: `scaleX(${(event as DemoTask).progress / 100})` }"
                  />
                </div>
              </div>
            </div>
          </template>
          <template #meta="{ event }">
            <span>{{ (event as DemoTask).meta }}</span>
          </template>
        </BeTimeline>
        <p class="px-4 pb-2 text-xs text-muted-foreground">
          {{ t("settings.designTimeline.timelineHint") }}
        </p>
      </div>

      <!-- 新表面：统计卡、按钮与色板，确认后推广到其余页面 -->
      <section class="mt-8 grid gap-4 lg:grid-cols-3">
        <div class="rounded-3xl border border-border bg-card p-5">
          <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {{ t("settings.designTimeline.stats.monthTasksLabel") }}
          </p>
          <p class="mt-1 font-display text-4xl leading-none tabular-nums">86</p>
          <p class="mt-2 text-xs text-muted-foreground">{{ t("settings.designTimeline.stats.monthTasksDesc") }}</p>
        </div>
        <div class="rounded-3xl border border-border bg-card p-5">
          <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {{ t("settings.designTimeline.stats.byokShareLabel") }}
          </p>
          <p class="mt-1 font-display text-4xl leading-none tabular-nums">12.4%</p>
          <p class="mt-2 text-xs text-muted-foreground">{{ t("settings.designTimeline.stats.byokShareDesc") }}</p>
        </div>
        <div class="rounded-3xl border border-border bg-card p-5">
          <p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {{ t("settings.designTimeline.stats.estCostLabel") }}
          </p>
          <p class="mt-1 font-display text-4xl leading-none tabular-nums">$0.63</p>
          <p class="mt-2 text-xs text-muted-foreground">{{ t("settings.designTimeline.stats.estCostDesc") }}</p>
        </div>
      </section>

      <section class="mt-6 flex flex-wrap items-center gap-3">
        <Button type="button" class="rounded-xl">
          {{ t("settings.designTimeline.actions.newTask") }}
        </Button>
        <Button type="button" variant="outline" class="rounded-xl">
          {{ t("settings.designTimeline.actions.secondary") }}
        </Button>
        <span class="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
          {{ t("settings.designTimeline.actions.running") }}
        </span>
        <span class="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
          {{ t("settings.designTimeline.actions.completed") }}
        </span>
      </section>

      <section class="mt-10">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-xs text-muted-foreground">{{ t("settings.designTimeline.alertsSection.title") }}</p>
            <p class="mt-1 text-sm text-muted-foreground">
              {{ t("settings.designTimeline.alertsSection.desc") }}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            @click="alertVersion += 1"
          >
            {{ t("settings.designTimeline.alertsSection.replay") }}
          </Button>
        </div>
        <div class="grid gap-2">
          <Alert
            v-for="item in alerts"
            :key="`${item.variant}-${alertVersion}`"
            :variant="item.variant"
            :title="item.title"
            :description="item.description"
          />
        </div>
      </section>

      <section class="mt-10">
        <p class="mb-2 text-xs text-muted-foreground">{{ t("settings.designTimeline.paginationSection.title") }}</p>
        <p class="text-xs text-muted-foreground">
          {{ t("settings.designTimeline.paginationSection.desc") }}
        </p>
        <div class="mt-3 flex flex-col items-start gap-2">
          <Pagination v-model="demoPage" :total-pages="20" :aria-label="t('settings.designTimeline.paginationSection.aria')" />
          <p class="text-xs tabular-nums text-muted-foreground">
            {{ t("settings.designTimeline.paginationSection.pageCounter", { page: demoPage }) }}
          </p>
        </div>
      </section>

      <section class="mt-10">
        <p class="mb-2 text-xs text-muted-foreground">
          {{ t("settings.designTimeline.cardsSection.title") }}
        </p>
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle as="h3">{{ t("settings.designTimeline.cardsSection.defaultCard.title") }}</CardTitle>
              <CardDescription>{{ t("settings.designTimeline.cardsSection.defaultCard.desc") }}</CardDescription>
              <CardAction>
                <span
                  class="rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground"
                >
                  {{ t("settings.designTimeline.cardsSection.defaultCard.badge") }}
                </span>
              </CardAction>
            </CardHeader>
            <CardContent class="text-muted-foreground">
              {{ t("settings.designTimeline.cardsSection.defaultCard.content") }}
            </CardContent>
            <CardFooter class="justify-end">
              <Button type="button" variant="outline" size="sm">
                {{ t("settings.designTimeline.cardsSection.defaultCard.cancel") }}
              </Button>
              <Button type="button" size="sm">
                {{ t("settings.designTimeline.cardsSection.defaultCard.confirm") }}
              </Button>
            </CardFooter>
          </Card>

          <Card
            variant="muted"
            size="compact"
            interactive
            :selected="cardSelected"
            data-test="design-card-interactive"
            @click="cardSelected = !cardSelected"
          >
            <CardHeader>
              <CardTitle as="h3">{{ t("settings.designTimeline.cardsSection.interactiveCard.title") }}</CardTitle>
              <CardDescription>{{ t("settings.designTimeline.cardsSection.interactiveCard.desc") }}</CardDescription>
            </CardHeader>
            <CardContent class="text-muted-foreground">
              {{ cardSelected ? t("settings.designTimeline.cardsSection.interactiveCard.selected") : t("settings.designTimeline.cardsSection.interactiveCard.unselected") }}{{ t("settings.designTimeline.cardsSection.interactiveCard.contentSuffix") }}
            </CardContent>
          </Card>

          <Card variant="muted" size="compact">
            <CardHeader>
              <CardTitle as="h3">{{ t("settings.designTimeline.cardsSection.compactCard.title") }}</CardTitle>
              <CardDescription>{{ t("settings.designTimeline.cardsSection.compactCard.desc") }}</CardDescription>
            </CardHeader>
            <CardContent class="text-muted-foreground">
              {{ t("settings.designTimeline.cardsSection.compactCard.content") }}
            </CardContent>
          </Card>
        </div>
      </section>

      <section class="mt-8">
        <p class="mb-2 text-xs text-muted-foreground">{{ t("settings.designTimeline.swatchesSection.title") }}</p>
        <div class="flex flex-wrap gap-2">
          <div
            v-for="swatch in swatches"
            :key="swatch.value"
            class="w-28 rounded-xl border border-border bg-card p-2"
          >
            <div
              class="h-10 rounded-lg border border-border"
              :style="{ background: swatch.value }"
            />
            <p class="mt-1.5 text-xs text-muted-foreground">
              {{ swatch.name }} {{ swatch.value }}
            </p>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
