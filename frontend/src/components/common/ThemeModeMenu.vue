<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, Monitor, Moon, Sun } from "lucide-vue-next";
import { useReducedMotion } from "motion-v";

import { useTheme, type ThemeMode } from "@/composables/useTheme";

/**
 * 公共三态主题切换胶囊（浅色 / 深色 / 跟随系统）+ 无爆闪双向 View Transitions 开关灯光圈。
 */
const props = withDefaults(
  defineProps<{
    testPrefix?: string;
    variant?: "pill" | "icon";
    placement?: "bottom-end" | "top-end" | "top-start";
  }>(),
  {
    testPrefix: "theme-mode",
    variant: "pill",
    placement: "bottom-end",
  },
);

const menuPositionClass = computed(() => {
  if (props.placement === "top-end") return "right-0 bottom-full mb-1.5";
  if (props.placement === "top-start") return "left-0 bottom-full mb-1.5";
  return "right-0 top-full mt-1.5";
});

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void | Promise<void>) => ViewTransitionLike;
};

const THEME_OPTIONS: readonly { value: ThemeMode; labelKey: string }[] = [
  { value: "light", labelKey: "common.theme.light" },
  { value: "dark", labelKey: "common.theme.dark" },
  { value: "system", labelKey: "common.theme.system" },
];

const { t } = useI18n();
const { mode, isDark, setTheme } = useTheme();
const reduced = useReducedMotion();

const themeMenuOpen = ref(false);
const themeSwitchPulse = ref(false);
const themeMenuWrap = ref<HTMLElement | null>(null);
const themeModeTrigger = ref<HTMLButtonElement | null>(null);

const themeModeLabel = computed(() => {
  if (mode.value === "system") return t("common.theme.system");
  return mode.value === "dark" ? t("common.theme.dark") : t("common.theme.light");
});

let themePulseTimer: ReturnType<typeof setTimeout> | null = null;
let activeThemeAnim: Animation | null = null;

function clearThemeTransitionState() {
  if (activeThemeAnim) {
    try {
      activeThemeAnim.cancel();
    } catch {
      // 忽略已销毁动画句柄
    }
    activeThemeAnim = null;
  }
  if (typeof document !== "undefined") {
    document.documentElement.removeAttribute("data-vp-theme-transition");
  }
}

function resolveTargetDark(next: ThemeMode): boolean {
  if (next === "dark") return true;
  if (next === "light") return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

function triggerThemeSwitchPulse() {
  if (reduced.value) return;
  if (themePulseTimer !== null) clearTimeout(themePulseTimer);
  themeSwitchPulse.value = true;
  themePulseTimer = setTimeout(() => {
    themeSwitchPulse.value = false;
    themePulseTimer = null;
  }, 460);
}

/**
 * 开关灯光圈波纹（Circular Lamp Reveal）：
 * - 开灯（深→浅）：从主题按钮圆心向全屏绽放暖白灯光（new 层 0 → maxR）
 * - 关灯（浅→深）：暖白灯光从全屏向主题按钮圆心收拢熄灭（old 层 maxR → 0），露出曜石黑夜幕
 * - 动画结束或卸载时立即 cancel WAAPI 句柄，防止 fill: "both" 残留污染下一次切换的旧帧快照
 */
function selectThemeMode(next: ThemeMode) {
  const wasDark = isDark.value;
  const willBeDark = resolveTargetDark(next);

  const commit = () => {
    setTheme(next);
    themeMenuOpen.value = false;
  };

  const doc = typeof document !== "undefined" ? (document as DocumentWithViewTransition) : null;
  const canAnimate =
    Boolean(doc?.startViewTransition) &&
    typeof window !== "undefined" &&
    !reduced.value &&
    wasDark !== willBeDark;

  if (!canAnimate || !doc?.startViewTransition) {
    commit();
    themeModeTrigger.value?.focus({ preventScroll: true });
    return;
  }

  clearThemeTransitionState();

  const triggerRect = themeModeTrigger.value?.getBoundingClientRect();
  const cx = triggerRect ? triggerRect.left + triggerRect.width * 0.5 : window.innerWidth - 160;
  const cy = triggerRect ? triggerRect.top + triggerRect.height * 0.5 : 28;
  const endRadius = Math.hypot(
    Math.max(cx, window.innerWidth - cx),
    Math.max(cy, window.innerHeight - cy),
  );

  const direction = willBeDark ? "to-dark" : "to-light";
  doc.documentElement.setAttribute("data-vp-theme-transition", direction);
  triggerThemeSwitchPulse();

  try {
    const transition = doc.startViewTransition(async () => {
      commit();
      await nextTick();
    });

    void transition.ready
      .then(() => {
        const startCircle = `circle(0px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
        const fullCircle = `circle(${endRadius.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
        if (willBeDark) {
          activeThemeAnim = doc.documentElement.animate(
            { clipPath: [fullCircle, startCircle] },
            {
              duration: 480,
              easing: "cubic-bezier(0.32, 0.04, 0.2, 1)",
              pseudoElement: "::view-transition-old(root)",
              fill: "both",
            },
          );
        } else {
          activeThemeAnim = doc.documentElement.animate(
            { clipPath: [startCircle, fullCircle] },
            {
              duration: 520,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)",
              fill: "both",
            },
          );
        }
      })
      .catch(() => {
        clearThemeTransitionState();
      });

    void transition.finished.finally(() => {
      clearThemeTransitionState();
      themeModeTrigger.value?.focus({ preventScroll: true });
    });
  } catch {
    clearThemeTransitionState();
    commit();
    themeModeTrigger.value?.focus({ preventScroll: true });
  }
}

watch(themeMenuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const activeBtn = themeMenuWrap.value?.querySelector<HTMLButtonElement>(
      `[data-test="${props.testPrefix}-${mode.value}"]`,
    );
    activeBtn?.focus?.({ preventScroll: true });
  });
});

function onListboxKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = Array.from(
    themeMenuWrap.value?.querySelectorAll<HTMLButtonElement>(`[data-test^="${props.testPrefix}-"]`) ?? [],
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
  if (!themeMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && themeMenuWrap.value?.contains(target)) return;
  themeMenuOpen.value = false;
}

function onThemeMenuKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    themeMenuOpen.value = false;
    themeModeTrigger.value?.focus({ preventScroll: true });
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onThemeMenuKeydown);
  }
});

onBeforeUnmount(() => {
  if (themePulseTimer !== null) {
    clearTimeout(themePulseTimer);
    themePulseTimer = null;
  }
  clearThemeTransitionState();
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onThemeMenuKeydown);
  }
});
</script>

<template>
  <div ref="themeMenuWrap" class="relative">
    <button
      ref="themeModeTrigger"
      type="button"
      :data-test="`${testPrefix}-select`"
      aria-haspopup="listbox"
      :aria-expanded="themeMenuOpen"
      :aria-label="t('common.theme.ariaLabel', { label: themeModeLabel })"
      :title="t('common.theme.ariaLabel', { label: themeModeLabel })"
      :class="[
        props.variant === 'icon'
          ? 'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          : 'inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[#E5E7EB] bg-white/85 px-2 text-[11px] font-medium text-[#4B5563] transition-[border-color,color,box-shadow] duration-200 hover:border-[#0F4C3A]/30 hover:text-[#111827] dark:border-white/[0.1] dark:bg-[#14171C] dark:text-[#B4BAC5] dark:hover:border-white/[0.2] dark:hover:text-[#F7F8F8]',
        themeSwitchPulse
          ? props.variant === 'icon'
            ? 'ring-2 ring-primary/40'
            : 'ring-2 ring-[#10B981]/45 dark:ring-[#6E95FF]/55'
          : '',
      ]"
      @click="themeMenuOpen = !themeMenuOpen"
    >
      <Monitor v-if="mode === 'system'" :size="props.variant === 'icon' ? 16 : 13" aria-hidden="true" />
      <Moon v-else-if="mode === 'dark'" :size="props.variant === 'icon' ? 16 : 13" aria-hidden="true" />
      <Sun v-else :size="props.variant === 'icon' ? 16 : 13" aria-hidden="true" />
      <template v-if="props.variant === 'pill'">
        <span class="hidden sm:inline">{{ themeModeLabel }}</span>
        <ChevronDown :size="11" aria-hidden="true" />
      </template>
    </button>

    <Transition name="vp-fade-micro">
      <ul
        v-if="themeMenuOpen"
        key="theme-mode-menu"
        role="listbox"
        :aria-label="t('common.theme.menuAria')"
        class="absolute z-50 w-32 rounded-lg border border-[#E5E7EB] bg-white p-1 text-[#111827] shadow-raised dark:border-white/[0.12] dark:bg-[#14171C] dark:text-[#F7F8F8] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_20px_40px_-12px_rgba(0,0,0,0.85)]"
        :class="menuPositionClass"
        @keydown="onListboxKeydown"
      >
        <li
          v-for="option in THEME_OPTIONS"
          :key="option.value"
          role="option"
          :aria-selected="mode === option.value"
        >
          <button
            type="button"
            :data-test="`${testPrefix}-${option.value}`"
            class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors"
            :class="
              mode === option.value
                ? 'bg-[#0F4C3A]/10 font-medium text-[#0F4C3A] dark:bg-white/[0.09] dark:text-[#F7F8F8]'
                : 'text-[#111827] hover:bg-black/5 dark:text-[#B4BAC5] dark:hover:bg-white/[0.06] dark:hover:text-[#F7F8F8]'
            "
            @click="selectThemeMode(option.value)"
          >
            <span>{{ t(option.labelKey) }}</span>
            <Check v-if="mode === option.value" :size="12" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </Transition>
  </div>
</template>

<style>
/* 开关灯光圈波纹（Circular Lamp Reveal）：仅在主动触发主题切换期间挂到 html，零副作用 */
html[data-vp-theme-transition] *,
html[data-vp-theme-transition] *::before,
html[data-vp-theme-transition] *::after {
  transition-duration: 0s !important;
}

html[data-vp-theme-transition]::view-transition-old(root),
html[data-vp-theme-transition]::view-transition-new(root) {
  animation: none;
  mix-blend-mode: normal;
}

html[data-vp-theme-transition="to-light"]::view-transition-old(root) {
  z-index: 1;
}

html[data-vp-theme-transition="to-light"]::view-transition-new(root) {
  z-index: 9999;
}

html[data-vp-theme-transition="to-dark"]::view-transition-new(root) {
  z-index: 1;
}

html[data-vp-theme-transition="to-dark"]::view-transition-old(root) {
  z-index: 9999;
}
</style>
