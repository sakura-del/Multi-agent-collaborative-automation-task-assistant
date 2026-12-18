<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown } from "lucide-vue-next";

import ProviderIcon from "@/components/models/ProviderIcon.vue";
import type { LLMProviderKey, LLMProviderOption } from "@/api/types";

/**
 * 自定义模型厂商下拉选择器：
 * 彻底替代原生 `<select>`，消除系统白色三角与粗糙下拉框，展示官方品牌 SVG 图标、单枚旋转箭头与精致选中圆点对勾。
 */
const props = withDefaults(
  defineProps<{
    modelValue: LLMProviderKey;
    options: LLMProviderOption[];
    id?: string;
    disabled?: boolean;
  }>(),
  {
    id: "model-provider",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: LLMProviderKey];
}>();

const { t } = useI18n();

function fallbackLabel(key: LLMProviderKey): string {
  const knownKeys: readonly LLMProviderKey[] = [
    "deepseek",
    "openai",
    "moonshot",
    "qwen",
    "siliconflow",
    "glm",
    "custom",
  ];
  return knownKeys.includes(key)
    ? t(`settings.providerSelect.fallbackLabels.${key}`)
    : key;
}

const menuOpen = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);

const listboxId = computed(() => `${props.id}-listbox`);
const displayOptions = computed<LLMProviderOption[]>(() => {
  if (props.options.length > 0) return props.options;
  return [
    {
      provider: props.modelValue,
      label: fallbackLabel(props.modelValue),
      base_url: null,
      requires_base_url: props.modelValue === "custom",
    },
  ];
});

const currentLabel = computed(() => {
  const matched = displayOptions.value.find((item) => item.provider === props.modelValue);
  return matched?.label ?? fallbackLabel(props.modelValue);
});

function setOpen(next: boolean) {
  if (props.disabled && next) return;
  menuOpen.value = next;
}

function toggleMenu() {
  setOpen(!menuOpen.value);
}

function selectProvider(value: LLMProviderKey) {
  emit("update:modelValue", value);
  setOpen(false);
  triggerRef.value?.focus({ preventScroll: true });
}

watch(menuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const selectedBtn = wrapRef.value?.querySelector<HTMLButtonElement>(
      `[data-test="model-provider-option-${props.modelValue}"]`,
    );
    selectedBtn?.focus({ preventScroll: true });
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
  const buttons = Array.from(
    wrapRef.value?.querySelectorAll<HTMLButtonElement>('[data-test^="model-provider-option-"]') ??
      [],
  );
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

/** 捕获阶段优先拦截 Escape：先收起厂商浮层，绝不穿透关闭外层 MotionDialog。 */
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
  <div ref="wrapRef" class="relative">
    <button
      :id="id"
      ref="triggerRef"
      type="button"
      data-test="model-provider"
      :data-value="modelValue"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="menuOpen"
      :aria-controls="listboxId"
      :disabled="disabled"
      :class="[
        'inline-flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm shadow-2xs transition-[border-color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
        menuOpen
          ? 'border-primary/60 bg-background text-foreground ring-2 ring-primary/15'
          : 'border-input bg-background text-foreground hover:border-border-strong hover:bg-muted/35',
      ]"
      @click="toggleMenu"
      @keydown="onTriggerKeydown"
    >
      <span class="flex min-w-0 items-center gap-2">
        <ProviderIcon :provider="modelValue" :size="16" />
        <span class="truncate text-foreground">{{ currentLabel }}</span>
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
        key="provider-listbox"
        role="listbox"
        data-test="model-provider-menu"
        :aria-label="t('settings.providerSelect.menuAria')"
        class="absolute top-full left-0 z-50 mt-1.5 max-h-64 w-full min-w-[230px] overflow-y-auto rounded-xl border border-border-strong/90 bg-popover p-1.5 text-popover-foreground shadow-raised dark:border-white/[0.11] dark:bg-[#14171D] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_44px_-12px_rgba(0,0,0,0.78)]"
        @keydown="onListboxKeydown"
      >
        <li
          v-for="item in displayOptions"
          :key="item.provider"
          role="option"
          :data-value="item.provider"
          :aria-selected="modelValue === item.provider"
        >
          <button
            type="button"
            :data-test="`model-provider-option-${item.provider}`"
            :data-value="item.provider"
            :class="[
              'group/opt flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              modelValue === item.provider
                ? 'bg-primary/[0.09] text-foreground dark:bg-primary/[0.15]'
                : 'text-foreground hover:bg-muted/70 dark:hover:bg-white/[0.06]',
            ]"
            @click="selectProvider(item.provider)"
          >
            <span
              :class="[
                'flex size-6 shrink-0 items-center justify-center rounded-md border transition-colors',
                modelValue === item.provider
                  ? 'border-primary/25 bg-primary/10'
                  : 'border-border/80 bg-muted/45 group-hover/opt:border-border-strong',
              ]"
            >
              <ProviderIcon :provider="item.provider" :size="14" />
            </span>

            <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
              {{ item.label }}
            </span>

            <span
              :class="[
                'flex size-[18px] shrink-0 items-center justify-center rounded-full transition-all duration-150',
                modelValue === item.provider
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : 'border border-border-strong/75 opacity-0 group-hover/opt:opacity-100',
              ]"
              aria-hidden="true"
            >
              <Check v-if="modelValue === item.provider" :size="11" :stroke-width="2.6" />
            </span>
          </button>
        </li>
      </ul>
    </Transition>
  </div>
</template>
