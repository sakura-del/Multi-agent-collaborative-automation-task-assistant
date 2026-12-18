<script setup lang="ts">
/**
 * 工作台侧边栏（高频 5+1 主轨 + X 式「更多」浮层）：
 *
 * - 桌面展开宽度 16rem (256px) ↔ 折叠图标轨 4rem (64px)；
 * - 主轨仅保留 5 个高频核心入口 + 「更多」弹出菜单，彻底告别折叠态密集图标与竖滚动条；
 * - 低频素材、协作账户与管理员后台统一收进「更多」分组浮层。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  CircleEllipsis,
  LogOut,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  X,
} from "lucide-vue-next";

import {
  DURATION,
  EASE_DRAWER,
  EASE_IN,
  EASE_OUT,
  SPRING_MORPH,
} from "@/lib/ease";
import {
  acquireScrollLock,
  deferFocusRestore,
  getFocusableElements,
  hasActiveOverlays,
  isTopOverlay,
  pushOverlay,
  releaseScrollLock,
  removeOverlay,
} from "@/lib/overlay";
import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
import { formatShortcut } from "@/utils/platform";

import type { SidebarNavGroup, SidebarNavItem } from "./sidebar-types";

const props = defineProps<{
  leaves: SidebarNavItem[];
  groups: SidebarNavGroup[];
  current: string;
  collapsed: boolean;
  mobileOpen: boolean;
  username: string;
  email: string;
}>();

const emit = defineEmits<{
  (event: "update:collapsed", value: boolean): void;
  (event: "update:mobileOpen", value: boolean): void;
  (event: "openCommand"): void;
  (event: "openFeedback"): void;
  (event: "logout"): void;
}>();

const { t } = useI18n();
const reduced = useReducedMotion();

// ===== X 式「更多」浮层控制 =====
const moreOpen = ref(false);
const moreWrapRef = ref<HTMLElement | null>(null);
const moreTriggerRef = ref<HTMLButtonElement | null>(null);

const activeMoreItem = computed<SidebarNavItem | null>(() => {
  for (const group of props.groups) {
    const hit = group.items.find((item) => item.name === props.current);
    if (hit) return hit;
  }
  return null;
});

function onMorePointerDown(event: Event) {
  if (!moreOpen.value) return;
  const target = event.target as Node | null;
  if (target && moreWrapRef.value?.contains(target)) return;
  moreOpen.value = false;
}

function onMoreKeydown(event: KeyboardEvent) {
  if (!moreOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    moreOpen.value = false;
    moreTriggerRef.value?.focus({ preventScroll: true });
  }
}

watch([() => props.current, () => props.collapsed], () => {
  moreOpen.value = false;
});

function closeMobileIfOpen() {
  if (props.mobileOpen) emit("update:mobileOpen", false);
}

async function openMobileCommand() {
  emit("update:mobileOpen", false);
  await nextTick();
  emit("openCommand");
}

const sheet = ref<HTMLElement | null>(null);
const drawerOverlayToken = Symbol("AppSidebarDrawer");
let isDrawerActive = false;
let previousFocus: HTMLElement | null = null;

/** Motion 的 ref 是组件实例，取 $el；普通元素直接用。 */
function setSheet(el: unknown) {
  if (el && typeof el === "object" && "$el" in el) {
    sheet.value = (el as { $el?: HTMLElement }).$el ?? null;
  } else {
    sheet.value = (el as HTMLElement | null) ?? null;
  }
}

function onDrawerWindowKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (!props.mobileOpen || !isTopOverlay(drawerOverlayToken)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("update:mobileOpen", false);
  }
}

async function activateDrawerOverlay() {
  if (isDrawerActive || typeof document === "undefined") return;
  isDrawerActive = true;
  previousFocus = document.activeElement as HTMLElement | null;
  acquireScrollLock(drawerOverlayToken);
  pushOverlay(drawerOverlayToken);
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onDrawerWindowKeydown);
  }
  await nextTick();
  if (props.mobileOpen && sheet.value) {
    const firstFocusable = getFocusableElements(sheet.value)[0];
    firstFocusable?.focus({ preventScroll: true });
  }
}

function deactivateDrawerOverlay() {
  if (!isDrawerActive) return;
  isDrawerActive = false;
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onDrawerWindowKeydown);
  }
  removeOverlay(drawerOverlayToken);
  releaseScrollLock(drawerOverlayToken);
  const toRestore = previousFocus;
  previousFocus = null;
  if (toRestore && toRestore.isConnected) {
    if (!hasActiveOverlays()) {
      toRestore.focus({ preventScroll: true });
    } else {
      deferFocusRestore(toRestore);
    }
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onMorePointerDown);
    window.addEventListener("keydown", onMoreKeydown);
  }
  if (props.mobileOpen) {
    void activateDrawerOverlay();
  }
});

watch(
  () => props.mobileOpen,
  (open) => {
    if (open) {
      void activateDrawerOverlay();
    } else {
      deactivateDrawerOverlay();
    }
  },
);

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onMorePointerDown);
    window.removeEventListener("keydown", onMoreKeydown);
  }
  deactivateDrawerOverlay();
});

function onSheetKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    if (!isTopOverlay(drawerOverlayToken)) return;
    event.preventDefault();
    event.stopPropagation();
    emit("update:mobileOpen", false);
    return;
  }
  if (event.key !== "Tab" || !sheet.value) return;
  const focusable = getFocusableElements(sheet.value);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && (active === first || !sheet.value.contains(active))) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && (active === last || !sheet.value.contains(active))) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

const width = computed(() => (props.collapsed ? "4rem" : "16rem"));

const appVersion = typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
const appCommitSha = typeof __APP_COMMIT_SHA__ === "undefined" ? "dev" : __APP_COMMIT_SHA__;
const versionTitle = computed(() =>
  t("common.brand.versionTitle", { version: appVersion, sha: appCommitSha }),
);
</script>

<template>
  <!-- 桌面侧栏（16rem 平铺分区） -->
  <Motion
    as="aside"
    :initial="false"
    :animate="{ width: reduced ? (props.collapsed ? '4rem' : '16rem') : width }"
    :transition="reduced ? { duration: 0 } : SPRING_MORPH"
    class="sticky top-0 z-30 hidden h-svh shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex"
    :data-state="props.collapsed ? 'collapsed' : 'expanded'"
    data-test="app-sidebar"
  >
    <!-- 品牌头：Logo + 搜索图标 + 折叠开关 -->
    <div data-test="nav-brand" class="flex h-12 shrink-0 items-center gap-2.5 overflow-hidden px-3.5">
      <button
        v-if="props.collapsed"
        type="button"
        data-test="nav-expand"
        :aria-label="t('common.nav.sidebar.expand')"
        :title="t('common.nav.sidebar.expand')"
        class="group/brand relative mx-auto size-9 shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="emit('update:collapsed', false)"
      >
        <img
          src="/logo.svg"
          alt=""
          aria-hidden="true"
          class="mx-auto size-7 transition-opacity duration-150 group-hover/brand:opacity-0 group-focus-visible/brand:opacity-0"
        />
        <span
          class="absolute inset-0 grid place-items-center rounded-lg text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/brand:bg-sidebar-accent group-hover/brand:opacity-100 group-focus-visible/brand:bg-sidebar-accent group-focus-visible/brand:opacity-100"
        >
          <PanelLeftOpen :size="16" aria-hidden="true" />
        </span>
      </button>
      <img v-else src="/logo.svg" alt="" aria-hidden="true" class="size-7 shrink-0" />
      <div
        v-if="!props.collapsed"
        class="min-w-0 flex-1 overflow-hidden"
      >
        <p class="truncate text-[15px] font-semibold tracking-tight text-foreground">VeriPaper</p>
      </div>
      <div v-if="!props.collapsed" class="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          data-test="open-command-palette"
          :aria-label="t('common.nav.sidebar.openCommand')"
          :title="t('common.nav.sidebar.commandShortcut', { shortcut: formatShortcut('K') })"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="emit('openCommand')"
        >
          <Search :size="16" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-test="nav-collapse"
          :aria-label="t('common.nav.sidebar.collapse')"
          :title="t('common.nav.sidebar.collapseShortcut', { shortcut: formatShortcut('B') })"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          @click="emit('update:collapsed', true)"
        >
          <PanelLeftClose :size="16" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- 折叠态搜索入口（与展开态互斥，确保桌面端唯一触发点） -->
    <div v-if="props.collapsed" class="flex justify-center px-2 pt-1">
      <button
        type="button"
        data-test="open-command-palette"
        :aria-label="t('common.nav.sidebar.openCommand')"
        :title="t('common.nav.sidebar.commandShortcut', { shortcut: formatShortcut('K') })"
        class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="emit('openCommand')"
      >
        <Search :size="16" aria-hidden="true" />
      </button>
    </div>

    <!-- 高频 5 + 1 主轨菜单区（保持 overflow-visible 以免裁切 X 式浮层） -->
    <nav
      class="app-nav__links flex min-w-0 flex-1 flex-col gap-1 px-3 py-2"
      :aria-label="t('common.nav.sidebar.navAria')"
    >
      <RouterLink
        v-for="item in props.leaves"
        :key="item.name"
        :to="{ name: item.name }"
        :data-test="`nav-${item.name}`"
        :aria-label="
          props.collapsed
            ? item.badge && item.badge > 0
              ? t('common.nav.sidebar.taskBadge', { label: item.label, count: item.badge })
              : item.label
            : undefined
        "
        :title="
          props.collapsed
            ? item.badge && item.badge > 0
              ? t('common.nav.sidebar.taskBadge', { label: item.label, count: item.badge })
              : item.label
            : undefined
        "
        class="relative flex min-h-10 w-full items-center gap-3 overflow-hidden rounded-lg px-3 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
        :class="[
          props.collapsed ? 'justify-center px-0' : '',
          props.current === item.name
            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
        ]"
        @click="closeMobileIfOpen"
      >
        <component :is="item.icon" :size="18" aria-hidden="true" class="shrink-0" />
        <span
          v-if="props.collapsed && item.badge && item.badge > 0"
          aria-hidden="true"
          class="absolute top-2 right-2.5 size-1.5 rounded-full bg-warning"
        />
        <span
          v-if="!props.collapsed"
          class="truncate whitespace-nowrap transition-opacity duration-150"
        >{{ item.label }}</span>
        <span
          v-if="!props.collapsed && item.badge && item.badge > 0"
          :data-test="`nav-badge-${item.name}`"
          class="ml-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-warning tabular-nums"
        >
          {{ item.badge > 99 ? "99+" : item.badge }}
        </span>
      </RouterLink>

      <!-- X 式「··· 更多」触发按钮与分组浮层 -->
      <div ref="moreWrapRef" class="relative">
        <button
          ref="moreTriggerRef"
          type="button"
          data-test="nav-more-trigger"
          aria-haspopup="menu"
          :aria-expanded="moreOpen"
          :aria-label="
            props.collapsed
              ? activeMoreItem
                ? t('common.nav.sidebar.moreActiveAria', { label: activeMoreItem.label })
                : t('common.nav.sidebar.moreShort')
              : undefined
          "
          :title="
            props.collapsed
              ? activeMoreItem
                ? t('common.nav.sidebar.moreActiveTitle', { label: activeMoreItem.label })
                : t('common.nav.sidebar.moreShort')
              : undefined
          "
          class="relative flex min-h-10 w-full cursor-pointer items-center gap-3 overflow-hidden rounded-lg px-3 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
          :class="[
            props.collapsed ? 'justify-center px-0' : '',
            moreOpen || activeMoreItem
              ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
              : 'text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
          ]"
          @click="moreOpen = !moreOpen"
        >
          <CircleEllipsis :size="18" aria-hidden="true" class="shrink-0" />
          <span
            v-if="props.collapsed && activeMoreItem"
            aria-hidden="true"
            class="absolute top-2 right-2.5 size-1.5 rounded-full bg-primary"
          />
          <span v-if="!props.collapsed" class="truncate whitespace-nowrap">{{
            t("common.nav.sidebar.moreShort")
          }}</span>
          <span
            v-if="!props.collapsed && activeMoreItem"
            class="ml-auto max-w-[92px] truncate rounded-md bg-background/70 px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground"
          >
            {{ activeMoreItem.label }}
          </span>
        </button>

        <Transition name="vp-fade-micro">
          <div
            v-if="moreOpen"
            data-test="nav-more-popover"
            role="menu"
            :aria-label="t('common.nav.sidebar.more')"
            class="absolute z-50 max-h-[min(68vh,460px)] overflow-y-auto rounded-2xl border border-border-strong bg-popover p-2 text-popover-foreground shadow-raised"
            :class="
              props.collapsed
                ? 'left-full top-0 ml-2 w-60'
                : 'left-0 top-full mt-1.5 w-[232px]'
            "
          >
            <div
              v-for="(group, groupIdx) in props.groups"
              :key="group.label"
              :data-test="`nav-group-${group.label}`"
              :class="groupIdx > 0 ? 'mt-2 border-t border-border/70 pt-2' : ''"
            >
              <p class="px-2.5 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground/75">
                {{ group.label }}
              </p>
              <ul class="flex flex-col gap-0.5">
                <li v-for="item in group.items" :key="item.name">
                  <RouterLink
                    :to="{ name: item.name }"
                    :data-test="`nav-${item.name}`"
                    role="menuitem"
                    class="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
                    :class="
                      props.current === item.name
                        ? 'bg-accent font-medium text-accent-foreground'
                        : 'text-popover-foreground/85 hover:bg-muted/70 hover:text-popover-foreground'
                    "
                    @click="
                      moreOpen = false;
                      closeMobileIfOpen();
                    "
                  >
                    <component :is="item.icon" :size="16" aria-hidden="true" class="shrink-0" />
                    <span class="truncate">{{ item.label }}</span>
                  </RouterLink>
                </li>
              </ul>
            </div>
          </div>
        </Transition>
      </div>
    </nav>

    <!-- 底部工具区：意见反馈 + 语言切换 + 无框纯图标主题切换 -->
    <div
      v-if="!props.collapsed"
      class="flex items-center gap-1 px-3 pb-2"
    >
      <button
        type="button"
        data-test="nav-feedback"
        class="flex min-h-9 min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-lg px-3 text-left text-[13.5px] text-sidebar-foreground/85 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground"
        @click="emit('openFeedback')"
      >
        <MessageSquarePlus :size="16" aria-hidden="true" class="shrink-0" />
        <span class="truncate">{{ t("common.nav.sidebar.feedback") }}</span>
      </button>
      <LocaleSwitcher test-prefix="sidebar-locale" variant="icon" placement="top-end" />
      <ThemeModeMenu test-prefix="sidebar-theme-mode" variant="icon" placement="top-end" />
    </div>
    <div
      v-else
      class="flex flex-col items-center gap-1 px-2 pb-2"
    >
      <LocaleSwitcher test-prefix="sidebar-locale" variant="icon" placement="top-start" />
      <ThemeModeMenu test-prefix="sidebar-theme-mode" variant="icon" placement="top-start" />
      <button
        type="button"
        data-test="nav-feedback"
        :aria-label="t('common.nav.sidebar.feedback')"
        :title="t('common.nav.sidebar.feedback')"
        class="flex size-9 items-center justify-center rounded-lg text-sidebar-foreground/85 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground"
        @click="emit('openFeedback')"
      >
        <MessageSquarePlus :size="16" aria-hidden="true" class="shrink-0" />
      </button>
    </div>

    <!-- 用户尾 -->
    <div
      class="flex items-center gap-2.5 overflow-hidden border-t border-sidebar-border py-3"
      :class="props.collapsed ? 'justify-center px-2' : 'px-3'"
    >
      <button
        v-if="props.collapsed"
        type="button"
        data-test="nav-avatar"
        :aria-label="t('common.nav.sidebar.avatarExpand', { username: props.username })"
        :title="t('common.nav.sidebar.avatarExpand', { username: props.username })"
        class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-xs font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="emit('update:collapsed', false)"
      >
        {{ props.username.slice(0, 1) || "V" }}
      </button>
      <span
        v-else
        class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-xs font-medium text-primary"
        aria-hidden="true"
      >
        {{ props.username.slice(0, 1) || "V" }}
      </span>
      <div
        v-if="!props.collapsed"
        class="min-w-0 flex-1 overflow-hidden"
      >
        <p class="truncate text-[13px] font-medium text-foreground" :title="props.email">{{ props.username }}</p>
        <p class="truncate text-[11px] text-muted-foreground" :title="props.email">{{ props.email }}</p>
      </div>
      <button
        v-if="!props.collapsed"
        type="button"
        :aria-label="t('common.nav.sidebar.logout')"
        :title="t('common.nav.sidebar.logout')"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        @click="emit('logout')"
      >
        <LogOut :size="15" aria-hidden="true" />
      </button>
    </div>

    <!-- 版本标识（Issue #139）：低调展示，hover 查看完整版本与提交信息 -->
    <div
      v-if="!props.collapsed"
      data-test="app-version"
      class="shrink-0 overflow-hidden border-t border-sidebar-border px-3 py-1.5"
    >
      <p
        class="truncate text-center font-mono text-[10px] leading-4 text-muted-foreground/70"
        :title="versionTitle"
      >
        v{{ appVersion }} · {{ appCommitSha }}
      </p>
    </div>
  </Motion>

  <!-- 移动端 sheet -->
  <Teleport to="body">
    <AnimatePresence :initial="false">
      <div v-if="props.mobileOpen" class="fixed inset-0 z-50 md:hidden">
        <Motion
          as="button"
          :aria-label="t('common.nav.sidebar.mobileNavClose')"
          :initial="{ opacity: 0 }"
          :animate="{ opacity: 1 }"
          :exit="{ opacity: 0, transition: { duration: reduced ? DURATION.micro : DURATION.fast, ease: EASE_IN } }"
          :transition="{ duration: reduced ? DURATION.micro : DURATION.normal, ease: EASE_OUT }"
          class="absolute inset-0 bg-foreground/30"
          @click="emit('update:mobileOpen', false)"
        />
        <Motion
          as="div"
          :ref="setSheet"
          role="dialog"
          aria-modal="true"
          :aria-label="t('common.nav.sidebar.mobileNavDrawerAria')"
          :initial="{ x: reduced ? 0 : '-100%', opacity: reduced ? 0 : 1 }"
          :animate="{ x: 0, opacity: 1 }"
          :exit="{
            x: reduced ? 0 : '-100%',
            opacity: reduced ? 0 : 1,
            transition: { duration: reduced ? DURATION.micro : DURATION.normal, ease: EASE_IN },
          }"
          :transition="{
            duration: reduced ? DURATION.micro : DURATION.panel,
            ease: reduced ? EASE_OUT : EASE_DRAWER,
          }"
          class="absolute inset-y-0 left-0 flex w-[18rem] max-w-[88vw] flex-col border-r border-border bg-card shadow-raised"
          @keydown="onSheetKeydown"
        >
          <div class="flex min-h-14 shrink-0 items-center gap-2.5 px-4">
            <img src="/logo.svg" alt="" aria-hidden="true" class="size-8" />
            <div class="min-w-0 flex-1">
              <p class="text-[15px] font-semibold tracking-tight">{{ t("common.brand.name") }}</p>
              <p class="text-[11px] tracking-wide text-muted-foreground">
                {{ t("common.brand.evidenceTagline") }}
              </p>
            </div>
            <button
              type="button"
              :aria-label="t('common.nav.sidebar.mobileNavClose')"
              class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              @click="emit('update:mobileOpen', false)"
            >
              <X :size="16" aria-hidden="true" />
            </button>
          </div>

          <div class="shrink-0 px-3 pb-2">
            <button
              type="button"
              data-test="mobile-open-command"
              :aria-label="t('common.nav.sidebar.mobileQuickSearch', { shortcut: formatShortcut('K') })"
              class="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              @click="openMobileCommand"
            >
              <span class="flex items-center gap-2">
                <Search :size="14" aria-hidden="true" />
                <span>{{ t("common.nav.sidebar.mobileOpenCommand") }}</span>
              </span>
              <kbd class="font-mono text-[10px] text-muted-foreground">{{ formatShortcut("K") }}</kbd>
            </button>
          </div>

          <nav
            class="app-nav__links flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-2"
            :aria-label="t('common.nav.sidebar.mobileNavAria')"
          >
            <RouterLink
              v-for="item in props.leaves"
              :key="item.name"
              :to="{ name: item.name }"
              :data-test="`mobile-nav-${item.name}`"
              class="flex min-h-10 items-center gap-3 rounded-lg px-3 text-left text-sm font-medium transition-colors"
              :class="
                props.current === item.name
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
              "
              @click="closeMobileIfOpen"
            >
              <component :is="item.icon" :size="18" aria-hidden="true" />
              <span class="truncate">{{ item.label }}</span>
              <span
                v-if="item.badge && item.badge > 0"
                class="ml-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-warning tabular-nums"
              >
                {{ item.badge > 99 ? "99+" : item.badge }}
              </span>
            </RouterLink>
            <div v-for="group in props.groups" :key="group.label">
              <p class="px-3 pt-4 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground/75">
                {{ group.label }}
              </p>
              <ul class="flex flex-col gap-0.5">
                <li v-for="item in group.items" :key="item.name">
                  <RouterLink
                    :to="{ name: item.name }"
                    class="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[13.5px] transition-colors"
                    :class="
                      props.current === item.name
                        ? 'bg-muted/70 font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    "
                    @click="closeMobileIfOpen"
                  >
                    <component :is="item.icon" :size="16" aria-hidden="true" />
                    {{ item.label }}
                  </RouterLink>
                </li>
              </ul>
            </div>
          </nav>

          <div class="flex items-center gap-2.5 border-t border-border px-4 py-3">
            <span class="grid size-8 place-items-center rounded-lg bg-primary/15 text-xs text-primary">
              {{ props.username.slice(0, 1) || "V" }}
            </span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-[13px] font-medium">{{ props.username }}</p>
              <p class="truncate text-[11px] text-muted-foreground">{{ props.email }}</p>
            </div>
            <button
              type="button"
              data-test="nav-feedback-mobile"
              :aria-label="t('common.nav.sidebar.feedback')"
              :title="t('common.nav.sidebar.feedback')"
              class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
              @click="
                closeMobileIfOpen();
                emit('openFeedback');
              "
            >
              <MessageSquarePlus :size="15" aria-hidden="true" />
            </button>
            <button
              type="button"
              :aria-label="t('common.nav.sidebar.logout')"
              class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
              @click="emit('logout')"
            >
              <LogOut :size="15" aria-hidden="true" />
            </button>
          </div>

          <!-- 版本标识（Issue #139） -->
          <p
            data-test="app-version-mobile"
            class="shrink-0 border-t border-border px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center font-mono text-[10px] text-muted-foreground/70"
            :title="versionTitle"
          >
            v{{ appVersion }} · {{ appCommitSha }}
          </p>
        </Motion>
      </div>
    </AnimatePresence>
  </Teleport>
</template>
