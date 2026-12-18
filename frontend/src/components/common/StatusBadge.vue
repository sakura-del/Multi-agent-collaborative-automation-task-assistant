<script setup lang="ts">
// 通用状态徽标：任务/子任务状态 → 多语言标签 + 语义色调
// 样式走 shadcn Badge 变体（AGENTS.md §6.5.3），不再自研配色。
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import { Badge } from "@/components/ui/badge";
import type { BadgeVariants } from "@/components/ui/badge";

const props = defineProps<{ status: string; label?: string }>();
const { t } = useI18n();

/** 语义色调：把业务状态映射到 Badge 的 variant（而不是直接给颜色）。 */
type Tone = NonNullable<BadgeVariants["variant"]>;

const TONES: Record<string, Tone> = {
  created: "muted",
  planning: "default",
  waiting_approval: "warning",
  running: "default",
  reviewing: "default",
  retrying: "warning",
  paused: "warning",
  waiting_human: "warning",
  completed: "success",
  failed: "destructive",
  cancelled: "muted",
  terminated: "muted",
  validating: "default",
  ready: "muted",
  pending: "muted",
};

const KNOWN_STATUS_KEYS = new Set(Object.keys(TONES));

const tone = computed<Tone>(() => TONES[props.status] ?? "muted");
const text = computed(() => {
  if (props.label) return props.label;
  if (KNOWN_STATUS_KEYS.has(props.status)) {
    return t(`common.status.badge.${props.status}`);
  }
  return props.status;
});
</script>

<template>
  <Badge data-test="status-badge" :variant="tone">{{ text }}</Badge>
</template>
