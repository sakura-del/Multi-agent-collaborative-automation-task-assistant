<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Brain, CircleAlert, Clock3, Repeat2, X } from "lucide-vue-next";

import StatusBadge from "@/components/common/StatusBadge.vue";
import { Button } from "@/components/ui/button";
import type { PlanNode, SubtaskSnapshot } from "@/api/types";
import { formatDateTime } from "@/utils/task-status";
import { formatDuration } from "@/utils/duration";
import { getCurrentLocale } from "@/i18n";

// 节点详情侧栏：beUI Trace Waterfall 的 **span 详情面板**复刻
// （https://asharca.github.io/ui/components/agents/agent-traces/ —— 详情侧栏：
//   Timing 条 + 状态徽章 + 错误 destructive + Attributes 列表 + tabular-nums）。
// 数据保持宿主持有：node + subtask 由 TaskDetailView 传入。
//
// ⚠️ 测试契约（不要改）：data-test="node-detail"。

const props = defineProps<{
  node: PlanNode | null;
  subtask?: SubtaskSnapshot | null;
  /** 全部子任务（用于 Timing 条的窗口占比） */
  siblings?: SubtaskSnapshot[];
}>();

defineEmits<{ close: [] }>();
const { t } = useI18n();

const KNOWN_KINDS = new Set(["planner", "search", "extract", "write", "validate", "review"]);

function kindLabel(type: string | undefined): string {
  if (!type) return "";
  return KNOWN_KINDS.has(type) ? t(`tasks.nodeDetail.kinds.${type}`) : type;
}

const attributes = computed(() => {
  const sep = getCurrentLocale() === "en" ? ", " : "、";
  const list: { key: string; label: string; value: string }[] = [
    { key: "nodeId", label: t("tasks.nodeDetail.attrs.nodeId"), value: props.node?.id ?? "" },
    {
      key: "nodeType",
      label: t("tasks.nodeDetail.attrs.nodeType"),
      value: kindLabel(props.node?.type),
    },
    {
      key: "dependencies",
      label: t("tasks.nodeDetail.attrs.dependencies"),
      value: props.node?.dependencies.length
        ? props.node.dependencies.join(sep)
        : t("tasks.nodeDetail.attrs.none"),
    },
    {
      key: "retryCount",
      label: t("tasks.nodeDetail.attrs.retryCount"),
      value: String(props.subtask?.retry_count ?? 0),
    },
  ];
  const output = props.subtask?.output;
  if (output && typeof output === "object") {
    list.push({
      key: "outputFields",
      label: t("tasks.nodeDetail.attrs.outputFields"),
      value: Object.keys(output).join(", "),
    });
  }
  return list.filter((item) => item.value !== "");
});

/** Timing 条：本 span 在全部兄弟 span 的时间窗口中的位置与宽度 */
const timing = computed(() => {
  const siblings = props.siblings ?? [];
  const self = props.subtask;
  if (!self?.started_at || !siblings.length) return null;
  const starts = siblings
    .filter((item) => item.started_at)
    .map((item) => new Date(item.started_at as string).getTime());
  const base = Math.min(...starts);
  const endCandidates = siblings.map((item) =>
    item.completed_at ? new Date(item.completed_at).getTime() : Date.now(),
  );
  const windowMs = Math.max(1, Math.max(...endCandidates) - base);
  const startMs = new Date(self.started_at as string).getTime() - base;
  const endMs = self.completed_at
    ? new Date(self.completed_at).getTime() - base
    : Date.now() - base;
  return {
    left: `${Math.min(100, (startMs / windowMs) * 100)}%`,
    width: `${Math.max(1.5, ((endMs - startMs) / windowMs) * 100)}%`,
    durationMs: Math.max(0, endMs - startMs),
  };
});

</script>

<template>
  <aside
    v-if="props.node"
    data-test="node-detail"
    class="w-full min-w-0 sm:min-w-72 overflow-clip rounded-2xl border border-border bg-background text-foreground"
  >
    <!-- Header：节点名称 + 类型 + 关闭 -->
    <header class="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
      <div class="min-w-0">
        <p class="font-mono text-[10px] text-muted-foreground">{{ props.node.id }}</p>
        <h2 class="mt-0.5 text-sm font-semibold leading-5">{{ props.node.title }}</h2>
        <div class="mt-1.5 flex items-center gap-1.5">
          <StatusBadge :status="props.subtask?.status ?? 'pending'" />
          <span
            class="inline-flex h-5 items-center gap-1 rounded-full bg-muted px-2 text-[10px] font-medium text-muted-foreground"
          >
            <Brain class="size-3" />
            {{ kindLabel(props.node.type) }}
          </span>
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        :title="t('common.actions.close')"
        :aria-label="t('common.actions.close')"
        @click="$emit('close')"
      >
        <X class="size-3.5" />
      </Button>
    </header>

    <div class="flex flex-col gap-3 px-4 py-3">
      <!-- Timing 区：Timing 条 + tabular-nums -->
      <section>
        <h3
          class="mb-1.5 flex items-center gap-1 text-[10px] font-medium tracking-wide text-muted-foreground"
        >
          <Clock3 class="size-3" />
          {{ t("tasks.nodeDetail.timingTitle") }}
        </h3>
        <div class="relative h-2 rounded-full bg-muted/40">
          <span
            v-if="timing"
            class="absolute top-0 h-full rounded-full bg-primary"
            :style="{ left: timing.left, width: timing.width }"
          />
        </div>
        <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt class="text-muted-foreground">{{ t("tasks.nodeDetail.startedAt") }}</dt>
          <dd class="font-mono tabular-nums">{{ formatDateTime(props.subtask?.started_at) }}</dd>
          <dt class="text-muted-foreground">{{ t("tasks.nodeDetail.completedAt") }}</dt>
          <dd class="font-mono tabular-nums">{{ formatDateTime(props.subtask?.completed_at) }}</dd>
          <dt class="text-muted-foreground">{{ t("tasks.nodeDetail.duration") }}</dt>
          <dd class="font-mono tabular-nums">
            {{ timing ? formatDuration(timing.durationMs) : "—" }}
          </dd>
        </dl>
      </section>

      <!-- 错误 -->
      <div
        v-if="props.subtask?.error"
        class="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2"
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0 text-destructive" />
        <p class="min-w-0 break-words text-[11px] leading-4 text-destructive">
          {{ props.subtask.error }}
        </p>
      </div>

      <!-- 属性列表 -->
      <section>
        <h3 class="mb-1.5 text-[10px] font-medium tracking-wide text-muted-foreground">
          {{ t("tasks.nodeDetail.attributesTitle") }}
        </h3>
        <dl class="flex flex-col gap-1">
          <div
            v-for="item in attributes"
            :key="item.key"
            class="flex items-start justify-between gap-2 rounded-md bg-muted/40 px-2 py-1"
          >
            <dt class="shrink-0 font-mono text-[10px] text-muted-foreground">{{ item.label }}</dt>
            <dd class="min-w-0 break-words text-right text-[11px]" :title="item.value">
              <Repeat2 v-if="item.key === 'retryCount'" class="mr-0.5 inline size-3" />
              {{ item.value }}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </aside>
</template>
