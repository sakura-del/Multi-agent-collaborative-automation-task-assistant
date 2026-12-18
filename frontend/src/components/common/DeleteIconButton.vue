<script setup lang="ts">
import { computed } from "vue";
import { Loader2, Trash2 } from "lucide-vue-next";

/**
 * 全站统一精致删除图标按钮：
 * - 默认呈柔和极简低存在感，hover / 聚焦时浮现淡红破坏警示；
 * - 使用 1.5px 细线图标替换原有生硬裸露垃圾桶，并保持所有测试契约与无障碍标签透传。
 */
const props = withDefaults(
  defineProps<{
    size?: "xs" | "sm" | "md";
    loading?: boolean;
    disabled?: boolean;
    iconSize?: number;
  }>(),
  {
    size: "sm",
    loading: false,
    disabled: false,
    iconSize: undefined,
  },
);

const SIZE_MAP: Record<"xs" | "sm" | "md", string> = {
  xs: "size-6 rounded-md",
  sm: "size-7 rounded-lg",
  md: "size-8 rounded-lg",
};

const ICON_SIZE_MAP: Record<"xs" | "sm" | "md", number> = {
  xs: 12,
  sm: 14,
  md: 15,
};

const resolvedIconSize = computed(() => props.iconSize ?? ICON_SIZE_MAP[props.size]);
</script>

<template>
  <button
    type="button"
    :disabled="disabled || loading"
    :class="[
      'inline-flex shrink-0 cursor-pointer items-center justify-center text-muted-foreground/55 transition-colors duration-150 hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40',
      SIZE_MAP[size],
    ]"
  >
    <Loader2
      v-if="loading"
      :size="resolvedIconSize"
      class="animate-spin motion-reduce:animate-none"
      aria-hidden="true"
    />
    <Trash2
      v-else
      :size="resolvedIconSize"
      :stroke-width="1.5"
      aria-hidden="true"
    />
  </button>
</template>
