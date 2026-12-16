<script lang="ts">
/**
 * 顶层指挥横岛排版密度。
 * - `single`: 单行紧凑工作条
 * - `double`: 双行呼吸布局，避免多胶囊与筛选控件强行挤在一行截断文字
 */
export type VpCommandBarDensity = "single" | "double";
</script>

<script setup lang="ts">
import { useSlots } from "vue";

/**
 * 顶层单层毛玻璃指挥横岛（Backdrop Root）。
 *
 * 挂载 `.vp-glass-tray vp-command-hub-surface`，由 `liquid-glass.ts`
 * 自动接管 9-Slice 棱边与斯涅尔折射；内部子组件严禁再次使用 backdrop-blur。
 */
const props = withDefaults(
  defineProps<{
    /** 主标题 */
    title: string;
    /** 可选副标题或统计摘要 */
    subtitle?: string;
    /** 排版密度（single | double） */
    density?: VpCommandBarDensity;
  }>(),
  {
    subtitle: undefined,
    density: "single",
  },
);

const slots = useSlots();
</script>

<template>
  <header
    class="vp-glass-tray vp-command-hub-surface shrink-0 rounded-[22px]"
    :class="props.density === 'double' ? 'px-4 py-3' : 'px-4 py-2.5'"
    :data-density="props.density"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
      <div class="flex min-w-0 items-center gap-2.5">
        <div v-if="slots.leading" class="flex shrink-0 items-center">
          <slot name="leading" />
        </div>

        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h1
              class="truncate text-[15px] font-semibold tracking-tight text-[var(--vp-glisse-text-primary)]"
            >
              {{ props.title }}
            </h1>
            <slot name="badge" />
          </div>
          <p
            v-if="props.subtitle"
            class="mt-0.5 truncate text-[12px] text-[var(--vp-glisse-text-muted)]"
          >
            {{ props.subtitle }}
          </p>
        </div>
      </div>

      <div
        v-if="slots.center"
        class="flex min-w-0 flex-wrap items-center gap-2"
      >
        <slot name="center" />
      </div>

      <div
        v-if="slots.actions"
        class="flex shrink-0 flex-wrap items-center justify-end gap-2"
      >
        <slot name="actions" />
      </div>
    </div>

    <div
      v-if="props.density === 'double' && slots.secondary"
      class="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--vp-glisse-hairline)] pt-2.5"
    >
      <slot name="secondary" />
    </div>

    <div
      v-if="slots.drawer"
      class="mt-2.5 border-t border-[var(--vp-glisse-hairline)] pt-2.5"
    >
      <slot name="drawer" />
    </div>
  </header>
</template>
