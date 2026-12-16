<script lang="ts">
/** 分段胶囊指示圆点语义色 */
export type VpPillTabDot = "sage" | "sky" | "amber" | "neutral";
/** 分段胶囊尺寸规格 */
export type VpPillTabsSize = "sm" | "md";

/** 分段胶囊单项配置 */
export interface VpPillTabItem {
  /** 选项唯一值 */
  value: string;
  /** 选项显示文案 */
  label: string;
  /** 可选数量角标（开启等宽数字） */
  count?: number | string | null;
  /** 可选前置微圆点语义色 */
  dot?: VpPillTabDot;
  /** 是否禁用当前选项 */
  disabled?: boolean;
  /** 自动化测试定位钩子 */
  testId?: string;
}

const DOT_CLASS_MAP: Record<VpPillTabDot, string> = {
  sage: "bg-[#4A7C76] dark:bg-[#6FA8A0]",
  sky: "bg-sky-500 dark:bg-sky-400",
  amber: "bg-amber-600/80 dark:bg-amber-400/80",
  neutral: "bg-slate-400 dark:bg-slate-500",
};

const BUTTON_SIZE_MAP: Record<VpPillTabsSize, string> = {
  sm: "h-7 px-2.5 text-[11.5px] gap-1.5",
  md: "h-8 px-3 text-[12.5px] gap-1.5",
};
</script>

<script setup lang="ts">
import { ref } from "vue";

import { cn } from "@/lib/utils";

/**
 * 微凹分段胶囊切换槽。
 *
 * 严禁携带任何 backdrop-blur，使用 `--vp-glisse-recessed-bg` 凹槽与
 * `--vp-glisse-control-bg` 激活微晶胶囊，支持左右方向键无障碍切换。
 */
const props = withDefaults(
  defineProps<{
    /** 当前激活项值 */
    modelValue: string;
    /** 选项卡配置列表 */
    items: readonly VpPillTabItem[];
    /** 无障碍容器标签 */
    ariaLabel?: string;
    /** 胶囊尺寸 */
    size?: VpPillTabsSize;
  }>(),
  {
    ariaLabel: "视图筛选切换",
    size: "sm",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const buttonRefs = ref<(HTMLButtonElement | null)[]>([]);

function setButtonRef(index: number, el: unknown) {
  buttonRefs.value[index] = el instanceof HTMLButtonElement ? el : null;
}

function selectItem(item: VpPillTabItem) {
  if (item.disabled || item.value === props.modelValue) return;
  emit("update:modelValue", item.value);
}

function findNextEnabledIndex(startIndex: number, step: 1 | -1): number {
  const total = props.items.length;
  if (total === 0) return -1;
  for (let offset = 1; offset <= total; offset += 1) {
    const idx = (startIndex + offset * step + total) % total;
    if (!props.items[idx]?.disabled) {
      return idx;
    }
  }
  return -1;
}

function onButtonKeydown(index: number, event: KeyboardEvent) {
  let targetIndex = -1;
  if (event.key === "ArrowRight") {
    targetIndex = findNextEnabledIndex(index, 1);
  } else if (event.key === "ArrowLeft") {
    targetIndex = findNextEnabledIndex(index, -1);
  } else if (event.key === "Home") {
    targetIndex = props.items.findIndex((item) => !item.disabled);
  } else if (event.key === "End") {
    for (let i = props.items.length - 1; i >= 0; i -= 1) {
      if (!props.items[i]?.disabled) {
        targetIndex = i;
        break;
      }
    }
  }

  if (targetIndex < 0) return;
  event.preventDefault();
  const targetItem = props.items[targetIndex];
  if (targetItem) {
    emit("update:modelValue", targetItem.value);
    buttonRefs.value[targetIndex]?.focus();
  }
}
</script>

<template>
  <div
    role="group"
    :aria-label="props.ariaLabel"
    class="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-recessed-bg)] p-0.5 tabular-nums"
  >
    <button
      v-for="(item, index) in props.items"
      :key="item.value"
      :ref="(el) => setButtonRef(index, el)"
      type="button"
      :data-test="item.testId"
      :disabled="item.disabled"
      :aria-pressed="props.modelValue === item.value"
      :class="
        cn(
          'inline-flex shrink-0 items-center justify-center rounded-full whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
          BUTTON_SIZE_MAP[props.size],
          item.disabled
            ? 'cursor-not-allowed opacity-45'
            : 'cursor-pointer',
          props.modelValue === item.value
            ? 'bg-[var(--vp-glisse-control-bg)] font-semibold text-[var(--vp-glisse-text-primary)] shadow-xs'
            : 'font-medium text-[var(--vp-glisse-text-secondary)] hover:text-[var(--vp-glisse-text-primary)]',
        )
      "
      @click="selectItem(item)"
      @keydown="onButtonKeydown(index, $event)"
    >
      <span
        v-if="item.dot"
        class="size-1.5 shrink-0 rounded-full"
        :class="DOT_CLASS_MAP[item.dot]"
        aria-hidden="true"
      />
      <span>{{ item.label }}</span>
      <span
        v-if="item.count !== undefined && item.count !== null"
        class="rounded-full bg-[var(--vp-glisse-recessed-bg)] px-1.5 py-px text-[10.5px] font-medium text-[var(--vp-glisse-text-muted)] tabular-nums"
      >
        {{ item.count }}
      </span>
    </button>
  </div>
</template>
