<script lang="ts">
/** 浮层水平对齐方向 */
export type VpGlassPopoverAlign = "left" | "right";
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

import { cn } from "@/lib/utils";

/**
 * 次要操作收纳气泡与轻确认浮层。
 *
 * 采用高对比实底微晶浮层（日间 `bg-white/96`、夜间 `#152238`），
 * 严禁携带任何 `backdrop-blur` 或 `.vp-glass-*` 以防在父玻璃岛内触发嵌套 Backdrop Root；
 * 支持 `Esc` 键关闭、点击外部关闭以及 `prefers-reduced-motion` 无动画瞬切降级。
 */
const props = withDefaults(
  defineProps<{
    /** 浮层展开状态 */
    open: boolean;
    /** 水平对齐方向 */
    align?: VpGlassPopoverAlign;
    /** 面板宽度类名 */
    widthClass?: string;
    /** 无障碍区域名称 */
    ariaLabel?: string;
    /** 面板 data-test 钩子 */
    panelTestId?: string;
  }>(),
  {
    align: "right",
    widthClass: "w-60",
    ariaLabel: "更多操作浮层",
    panelTestId: undefined,
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const rootRef = ref<HTMLElement | null>(null);

function close() {
  if (!props.open) return;
  emit("update:open", false);
}

function onDocumentPointerDown(event: Event) {
  if (!props.open) return;
  const target = event.target as Node | null;
  if (rootRef.value && target && !rootRef.value.contains(target)) {
    close();
  }
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (!props.open) return;
  if (event.key === "Escape") {
    event.stopPropagation();
    close();
  }
}

onMounted(() => {
  if (typeof document === "undefined") return;
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("mousedown", onDocumentPointerDown);
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  if (typeof document === "undefined") return;
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  document.removeEventListener("mousedown", onDocumentPointerDown);
  document.removeEventListener("keydown", onDocumentKeydown);
});
</script>

<template>
  <div ref="rootRef" class="relative inline-flex">
    <slot name="trigger" />

    <Transition name="vp-fade-micro">
      <div
        v-if="props.open"
        role="dialog"
        :aria-label="props.ariaLabel"
        :data-test="props.panelTestId"
        :class="
          cn(
            'absolute top-full z-40 mt-2 rounded-[16px] border border-[var(--vp-glisse-hairline)] bg-white/96 p-3 text-[var(--vp-glisse-text-primary)] shadow-xl dark:border-white/[0.12] dark:bg-[#152238]',
            props.align === 'left' ? 'left-0' : 'right-0',
            props.widthClass,
          )
        "
      >
        <slot />
      </div>
    </Transition>
  </div>
</template>
