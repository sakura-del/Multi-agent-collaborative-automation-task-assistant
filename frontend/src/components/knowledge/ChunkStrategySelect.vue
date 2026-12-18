<script lang="ts">
import type { ChunkStrategy } from "@/api/types";
import { t as globalT } from "@/i18n";

export interface ChunkStrategyOption {
  value: ChunkStrategy;
  label: string;
  shortLabel: string;
  recommended: boolean;
  hint: string;
  icon: "sparkles" | "align" | "layers";
}

type TranslateFn = (key: string) => string;

/** 动态构建分块策略选项，确保运行时切换语言立即生效。 */
export function buildChunkStrategyOptions(
  translate: TranslateFn = globalT,
): readonly ChunkStrategyOption[] {
  return [
    {
      value: "recursive",
      label: translate("knowledge.upload.strategies.recursive.label"),
      shortLabel: translate("knowledge.upload.strategies.recursive.shortLabel"),
      recommended: true,
      hint: translate("knowledge.upload.strategies.recursive.hint"),
      icon: "sparkles",
    },
    {
      value: "fixed",
      label: translate("knowledge.upload.strategies.fixed.label"),
      shortLabel: translate("knowledge.upload.strategies.fixed.shortLabel"),
      recommended: false,
      hint: translate("knowledge.upload.strategies.fixed.hint"),
      icon: "align",
    },
    {
      value: "semantic",
      label: translate("knowledge.upload.strategies.semantic.label"),
      shortLabel: translate("knowledge.upload.strategies.semantic.shortLabel"),
      recommended: false,
      hint: translate("knowledge.upload.strategies.semantic.hint"),
      icon: "layers",
    },
  ];
}

/** 按策略值查询展示元数据，供上传表单标签、摘要与问号说明复用（单一数据源）。 */
export function getChunkStrategyOption(
  value: ChunkStrategy,
  translate: TranslateFn = globalT,
): ChunkStrategyOption {
  const options = buildChunkStrategyOptions(translate);
  return options.find((item) => item.value === value) ?? options[0];
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlignJustify, Check, ChevronDown, Layers, Sparkles } from "lucide-vue-next";

/**
 * 自定义分块策略下拉选择器：
 * 彻底替代原生 `<select>`，消除 Windows/Chromium 下的双箭头、系统方框与粗黑勾选，
 * 提供统一的圆角浮层卡片、微图标、推荐胶囊与完整键盘/外部点击无障碍交互。
 */
const props = withDefaults(
  defineProps<{
    modelValue: ChunkStrategy;
    id?: string;
    disabled?: boolean;
  }>(),
  {
    id: "document-strategy",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: ChunkStrategy];
  openChange: [open: boolean];
}>();

const { t } = useI18n();
const menuOpen = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);

const listboxId = computed(() => `${props.id}-listbox`);
const strategyOptions = computed(() => buildChunkStrategyOptions(t));
const currentOption = computed(() => getChunkStrategyOption(props.modelValue, t));

function iconFor(kind: ChunkStrategyOption["icon"]) {
  if (kind === "sparkles") return Sparkles;
  if (kind === "align") return AlignJustify;
  return Layers;
}

function setOpen(next: boolean) {
  if (props.disabled && next) return;
  if (menuOpen.value === next) return;
  menuOpen.value = next;
  emit("openChange", next);
}

function toggleMenu() {
  setOpen(!menuOpen.value);
}

function selectOption(value: ChunkStrategy) {
  emit("update:modelValue", value);
  setOpen(false);
  triggerRef.value?.focus({ preventScroll: true });
}

function focusOptionButton(index: number) {
  const buttons = Array.from(
    wrapRef.value?.querySelectorAll<HTMLButtonElement>('[data-test^="document-strategy-option-"]') ??
      [],
  );
  if (!buttons.length) return;
  const clamped = ((index % buttons.length) + buttons.length) % buttons.length;
  buttons[clamped]?.focus({ preventScroll: true });
}

watch(menuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const selectedBtn = wrapRef.value?.querySelector<HTMLButtonElement>(
      `[data-test="document-strategy-option-${props.modelValue}"]`,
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
    if (!menuOpen.value) {
      setOpen(true);
    } else {
      const idx = strategyOptions.value.findIndex((o) => o.value === props.modelValue);
      focusOptionButton(event.key === "ArrowDown" ? idx + 1 : idx - 1);
    }
  } else if (event.key === "Escape" && menuOpen.value) {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  }
}

function onListboxKeydown(event: KeyboardEvent) {
  if (!menuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = Array.from(
    wrapRef.value?.querySelectorAll<HTMLButtonElement>('[data-test^="document-strategy-option-"]') ??
      [],
  );
  if (!buttons.length) return;

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.value?.focus({ preventScroll: true });
    return;
  }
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

function onWindowKeydown(event: KeyboardEvent) {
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
    window.addEventListener("keydown", onWindowKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onWindowKeydown);
  }
});
</script>

<template>
  <div ref="wrapRef" class="relative">
    <button
      :id="id"
      ref="triggerRef"
      type="button"
      data-test="document-strategy"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="menuOpen"
      :aria-controls="listboxId"
      :disabled="disabled"
      :class="[
        'inline-flex h-9 w-full min-w-[208px] cursor-pointer items-center justify-between gap-2.5 rounded-lg border px-3 text-left text-sm shadow-2xs transition-[border-color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        menuOpen
          ? 'border-primary/60 bg-background text-foreground ring-2 ring-primary/15'
          : 'border-input bg-background text-foreground hover:border-border-strong hover:bg-muted/35',
      ]"
      @click="toggleMenu"
      @keydown="onTriggerKeydown"
    >
      <span class="flex min-w-0 items-center gap-2 whitespace-nowrap">
        <component
          :is="iconFor(currentOption.icon)"
          :size="14"
          :stroke-width="1.75"
          class="shrink-0 text-primary/85"
          aria-hidden="true"
        />
        <span class="truncate font-normal text-foreground">{{ currentOption.label }}</span>
        <span
          v-if="currentOption.recommended"
          class="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary"
        >
          {{ t("knowledge.upload.strategies.recursive.recommendedBadge") }}
        </span>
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
        key="strategy-listbox"
        role="listbox"
        data-test="document-strategy-menu"
        :aria-label="t('knowledge.upload.selectStrategyAria')"
        class="absolute left-0 top-full z-40 mt-1.5 w-[min(308px,calc(100vw-2rem))] rounded-xl border border-border-strong/90 bg-popover p-1.5 text-popover-foreground shadow-raised dark:border-white/[0.11] dark:bg-[#14171D] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_20px_44px_-12px_rgba(0,0,0,0.78)] sm:left-auto sm:right-0"
        @keydown="onListboxKeydown"
      >
        <li
          v-for="option in strategyOptions"
          :key="option.value"
          role="option"
          :data-value="option.value"
          :aria-selected="modelValue === option.value"
        >
          <button
            type="button"
            :data-test="`document-strategy-option-${option.value}`"
            :data-value="option.value"
            :class="[
              'group/opt flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              modelValue === option.value
                ? 'bg-primary/[0.09] text-foreground dark:bg-primary/[0.15]'
                : 'text-foreground hover:bg-muted/70 dark:hover:bg-white/[0.06]',
            ]"
            @click="selectOption(option.value)"
          >
            <span
              :class="[
                'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border transition-colors',
                modelValue === option.value
                  ? 'border-primary/25 bg-primary/12 text-primary'
                  : 'border-border/80 bg-muted/45 text-muted-foreground group-hover/opt:border-border-strong group-hover/opt:text-foreground',
              ]"
            >
              <component :is="iconFor(option.icon)" :size="13" :stroke-width="1.75" aria-hidden="true" />
            </span>

            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-1.5">
                <span class="text-[13px] font-medium leading-4 text-foreground">{{ option.label }}</span>
                <span
                  v-if="option.recommended"
                  class="rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary"
                >
                  {{ t("knowledge.upload.strategies.recursive.recommendedBadge") }}
                </span>
              </span>
              <p class="mt-1 text-[11px] leading-[1.45] text-muted-foreground">
                {{ option.hint }}
              </p>
            </span>

            <span
              :class="[
                'mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full transition-all duration-150',
                modelValue === option.value
                  ? 'bg-primary text-primary-foreground shadow-2xs'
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
