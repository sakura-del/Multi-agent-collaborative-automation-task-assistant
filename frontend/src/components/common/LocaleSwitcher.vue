<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, Globe } from "lucide-vue-next";

import type { AppLocale } from "@/i18n";
import { useLocale } from "@/i18n/useLocale";

/**
 * 统一中英文语言切换组件（与 ThemeModeMenu 同源胶囊/图标轨视觉，支持公开页路径镜像与工作台实时热切）。
 */
const props = withDefaults(
  defineProps<{
    testPrefix?: string;
    variant?: "pill" | "icon";
    placement?: "bottom-end" | "top-end" | "top-start";
  }>(),
  {
    testPrefix: "locale",
    variant: "pill",
    placement: "bottom-end",
  },
);

const { locale, t, switchLocale } = useLocale();
const menuOpen = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);

const LOCALE_OPTIONS: readonly { value: AppLocale; labelKey: string; badge: string }[] = [
  { value: "zh-CN", labelKey: "common.locale.zhCN", badge: "中" }, // i18n-ignore
  { value: "en", labelKey: "common.locale.en", badge: "EN" },
];

const currentShortLabel = computed(() =>
  locale.value === "en" ? t("common.locale.shortEn") : t("common.locale.shortZh"),
);
const currentFullLabel = computed(() =>
  locale.value === "en" ? t("common.locale.en") : t("common.locale.zhCN"),
);

const menuPositionClass = computed(() => {
  if (props.placement === "top-end") return "right-0 bottom-full mb-1.5";
  if (props.placement === "top-start") return "left-0 bottom-full mb-1.5";
  return "right-0 top-full mt-1.5";
});

async function selectLocale(next: AppLocale) {
  menuOpen.value = false;
  await switchLocale(next);
  triggerRef.value?.focus({ preventScroll: true });
}

watch(menuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const activeBtn = wrapRef.value?.querySelector<HTMLButtonElement>(
      `[data-test="${props.testPrefix}-${locale.value}"]`,
    );
    activeBtn?.focus?.({ preventScroll: true });
  });
});

function onListboxKeydown(event: KeyboardEvent) {
  if (!menuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = Array.from(
    wrapRef.value?.querySelectorAll<HTMLButtonElement>(`[role="option"] button`) ?? [],
  );
  if (!buttons.length) return;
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
    buttons[nextIdx]?.focus?.({ preventScroll: true });
  }
}

function onDocumentPointerDown(event: Event) {
  if (!menuOpen.value) return;
  const target = event.target as Node | null;
  if (target && wrapRef.value?.contains(target)) return;
  menuOpen.value = false;
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!menuOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    menuOpen.value = false;
    triggerRef.value?.focus({ preventScroll: true });
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onWindowKeydown, true);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onWindowKeydown, true);
  }
});
</script>

<template>
  <div ref="wrapRef" class="relative">
    <button
      ref="triggerRef"
      type="button"
      :data-test="`${testPrefix}-select`"
      :data-locale="locale"
      aria-haspopup="listbox"
      :aria-expanded="menuOpen"
      :aria-label="t('common.locale.ariaLabel', { label: currentFullLabel })"
      :title="t('common.locale.ariaLabel', { label: currentFullLabel })"
      :class="
        props.variant === 'icon'
          ? 'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          : 'inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[#E5E7EB] bg-white/85 px-2 text-[11px] font-medium text-[#4B5563] transition-[border-color,color,box-shadow] duration-200 hover:border-[#0F4C3A]/30 hover:text-[#111827] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.1] dark:bg-[#14171C] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]'
      "
      @click="menuOpen = !menuOpen"
    >
      <Globe :size="props.variant === 'icon' ? 16 : 13" aria-hidden="true" />
      <template v-if="props.variant === 'pill'">
        <span>{{ currentShortLabel }}</span>
        <ChevronDown :size="11" aria-hidden="true" />
      </template>
    </button>

    <Transition name="vp-fade-micro">
      <ul
        v-if="menuOpen"
        key="locale-menu"
        role="listbox"
        :data-test="`${testPrefix}-menu`"
        :aria-label="t('common.locale.menuAria')"
        class="absolute z-50 w-36 rounded-lg border border-[#E5E7EB] bg-white p-1 text-[#111827] shadow-raised dark:border-white/[0.12] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_20px_40px_-12px_rgba(0,0,0,0.85)]"
        :class="menuPositionClass"
        @keydown="onListboxKeydown"
      >
        <li
          v-for="option in LOCALE_OPTIONS"
          :key="option.value"
          role="option"
          :aria-selected="locale === option.value"
        >
          <button
            type="button"
            :data-test="`${testPrefix}-${option.value}`"
            class="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
            :class="
              locale === option.value
                ? 'bg-[#0F4C3A]/10 font-medium text-[#0F4C3A] dark:bg-white/[0.09] dark:text-[#F7F8F8]'
                : 'text-[#111827] hover:bg-black/5 dark:text-[#B4BAC5] dark:hover:bg-white/[0.06] dark:hover:text-[#F7F8F8]'
            "
            @click="selectLocale(option.value)"
          >
            <span class="flex items-center gap-2">
              <span class="inline-flex min-w-5 items-center justify-center rounded bg-black/[0.05] px-1 py-0.5 font-mono text-[10px] dark:bg-white/[0.08]">
                {{ option.badge }}
              </span>
              <span>{{ t(option.labelKey) }}</span>
            </span>
            <Check v-if="locale === option.value" :size="12" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </Transition>
  </div>
</template>
