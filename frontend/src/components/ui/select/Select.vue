<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { HTMLAttributes } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown } from "lucide-vue-next";

import { cn } from "@/lib/utils";

/**
 * 全站通用自定义下拉选项结构。
 */
export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

/**
 * 全站通用自定义下拉选择器：
 * 彻底替代原生 `<select>`，消除各系统/浏览器下的白三角与粗糙方框；
 * 提供单枚旋转箭头、圆角微影浮层、主题圆点勾选与完整键盘/捕获阶段 Escape 无障碍交互。
 */
const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: readonly SelectOption[];
    id?: string;
    placeholder?: string;
    disabled?: boolean;
    size?: "sm" | "md";
    align?: "left" | "right";
    placement?: "bottom" | "top";
    testId?: string;
    ariaLabel?: string;
    title?: string;
    class?: HTMLAttributes["class"];
    triggerClass?: HTMLAttributes["class"];
    menuClass?: HTMLAttributes["class"];
  }>(),
  {
    id: undefined,
    placeholder: undefined,
    disabled: false,
    size: "md",
    align: "left",
    placement: "bottom",
    testId: undefined,
    ariaLabel: undefined,
    title: undefined,
    class: undefined,
    triggerClass: undefined,
    menuClass: undefined,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
  change: [value: string];
}>();

defineOptions({ inheritAttrs: false });

const { t } = useI18n();
const menuOpen = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);

const fallbackUid = `vp-select-${Math.random().toString(36).slice(2, 9)}`;
const listboxId = computed(() => `${props.id ?? props.testId ?? fallbackUid}-listbox`);

const resolvedPlaceholder = computed(
  () => props.placeholder ?? t("common.actions.selectPlaceholder"),
);

const matchedOption = computed(() =>
  props.options.find((item) => item.value === props.modelValue),
);

const displayLabel = computed(() => matchedOption.value?.label ?? resolvedPlaceholder.value);
const isPlaceholderShown = computed(() => !matchedOption.value);

function optionTestId(value: string): string | undefined {
  if (!props.testId) return undefined;
  return `${props.testId}-option-${value === "" ? "__empty__" : value}`;
}

function setOpen(next: boolean) {
  if (props.disabled && next) return;
  menuOpen.value = next;
}

function toggleMenu() {
  setOpen(!menuOpen.value);
}

function selectOption(option: SelectOption) {
  if (option.disabled) return;
  emit("update:modelValue", option.value);
  emit("change", option.value);
  setOpen(false);
  triggerRef.value?.focus({ preventScroll: true });
}

function getEnabledOptionButtons(): HTMLButtonElement[] {
  const all = Array.from(
    wrapRef.value?.querySelectorAll<HTMLButtonElement>('[role="option"] button:not(:disabled)') ??
      [],
  );
  return all;
}

watch(menuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const selectedBtn = wrapRef.value?.querySelector<HTMLButtonElement>(
      '[role="option"][aria-selected="true"] button:not(:disabled)',
    );
    const targetBtn = selectedBtn ?? getEnabledOptionButtons()[0];
    targetBtn?.focus({ preventScroll: true });
  });
});

watch(
  () => props.disabled,
  (isDisabled) => {
    if (isDisabled) setOpen(false);
  },
);

function onTriggerKeydown(event: KeyboardEvent) {
  if (props.disabled || event.isComposing || event.keyCode === 229) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    setOpen(true);
  }
}

function onListboxKeydown(event: KeyboardEvent) {
  if (!menuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = getEnabledOptionButtons();
  if (!buttons.length) return;

  if (event.key === "Tab") {
    setOpen(false);
    return;
  }

  const activeEl = document.activeElement as HTMLElement | null;
  const currentIdx = buttons.findIndex((btn) => btn === activeEl);
  let nextIdx = -1;
  if (event.key === "ArrowDown") {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
  } else if (event.key === "ArrowUp") {
    nextIdx = currentIdx < 0 ? buttons.length - 1 : (currentIdx - 1 + buttons.length) % buttons.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = buttons.length - 1;
  }

  if (nextIdx >= 0) {
    event.preventDefault();
    buttons[nextIdx]?.focus({ preventScroll: true });
  }
}

function onDocumentPointerDown(event: Event) {
  if (!menuOpen.value) return;
  const target = event.target as Node | null;
  if (target && wrapRef.value?.contains(target)) return;
  setOpen(false);
}

/**
 * 捕获阶段拦截 Escape：确保弹层嵌套在 MotionDialog 内时只收起当前下拉，不误关外层弹窗。
 */
function onWindowKeydownCapture(event: KeyboardEvent) {
  if (!menuOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.value?.focus({ preventScroll: true });
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onWindowKeydownCapture, true);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onWindowKeydownCapture, true);
  }
});
</script>

<template>
  <div ref="wrapRef" :class="cn('relative', props.class)">
    <button
      :id="id"
      ref="triggerRef"
      type="button"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="menuOpen"
      :aria-controls="listboxId"
      :aria-label="ariaLabel"
      :title="title"
      :disabled="disabled"
      :data-test="testId"
      :data-value="modelValue"
      :class="
        cn(
          'inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border text-left shadow-2xs transition-[border-color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55',
          size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-sm',
          menuOpen
            ? 'border-primary/60 bg-background text-foreground ring-2 ring-primary/15'
            : 'border-input bg-background text-foreground hover:border-border-strong hover:bg-muted/35',
          triggerClass,
        )
      "
      @click="toggleMenu"
      @keydown="onTriggerKeydown"
    >
      <span
        :class="[
          'min-w-0 flex-1 truncate',
          isPlaceholderShown ? 'text-muted-foreground' : 'text-foreground',
        ]"
      >
        {{ displayLabel }}
      </span>
      <ChevronDown
        :size="14"
        :stroke-width="1.75"
        :class="[
          'shrink-0 transition-transform duration-150 motion-reduce:transition-none',
          menuOpen ? 'rotate-180 text-foreground' : 'text-muted-foreground',
        ]"
        aria-hidden="true"
      />
    </button>

    <Transition name="vp-fade-micro">
      <ul
        v-if="menuOpen"
        :id="listboxId"
        role="listbox"
        :data-test="testId ? `${testId}-menu` : undefined"
        :aria-label="ariaLabel || resolvedPlaceholder"
        :class="
          cn(
            'absolute z-50 max-h-60 w-full min-w-[160px] overflow-y-auto rounded-xl border border-border-strong/90 bg-popover p-1.5 text-popover-foreground shadow-raised dark:border-white/[0.11] dark:bg-[#14171D] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_44px_-12px_rgba(0,0,0,0.78)]',
            placement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
            align === 'right' ? 'right-0 left-auto' : 'left-0',
            menuClass,
          )
        "
        @keydown="onListboxKeydown"
      >
        <li
          v-for="option in options"
          :key="option.value"
          role="option"
          :data-value="option.value"
          :aria-selected="modelValue === option.value"
          :aria-disabled="option.disabled || undefined"
        >
          <button
            type="button"
            :disabled="option.disabled"
            :data-test="optionTestId(option.value)"
            :data-value="option.value"
            :class="[
              'group/opt flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              option.disabled
                ? 'cursor-not-allowed opacity-45'
                : modelValue === option.value
                  ? 'cursor-pointer bg-primary/[0.09] text-foreground dark:bg-primary/[0.15]'
                  : 'cursor-pointer text-foreground hover:bg-muted/70 dark:hover:bg-white/[0.06]',
            ]"
            @click="selectOption(option)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium leading-5 text-foreground">
                {{ option.label }}
              </span>
              <span
                v-if="option.description"
                class="mt-0.5 block text-[11px] leading-4 text-muted-foreground"
              >
                {{ option.description }}
              </span>
            </span>
            <span
              :class="[
                'mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full transition-all duration-150',
                modelValue === option.value
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : option.disabled
                    ? 'opacity-0'
                    : 'border border-border-strong/75 opacity-0 group-hover/opt:opacity-100',
              ]"
              aria-hidden="true"
            >
              <Check v-if="modelValue === option.value" :size="11" :stroke-width="2.6" />
            </span>
          </button>
        </li>
      </ul>
    </Transition>
  </div>
</template>
