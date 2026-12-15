<script setup lang="ts">
/**
 * 空间玻璃窄轨导航（Stage 3 & 4 1:1 终态）：
 * - 桌面端固定唯一 `w-[80px]` 悬浮圆角水晶窄轨（图标 + 下方 11px 短标签），彻底移除旧 232px 宽侧栏、搜索框与 GlobalPromptEntry；
 * - 点击「设置」在窄轨右侧 `left-[92px]` 弹出 `.vp-glass-tray` 二级浮层菜单；
 * - 底部贴底保留 `? 帮助` 与 `👤 账号`（点击弹出账号设置与退出登录气泡）；
 * - 移动端保持完整滑出抽屉（`md:hidden`）。
 */
import GlobalPromptEntry from "@/components/layout/GlobalPromptEntry.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  ChevronRight,
  HelpCircle,
  LogOut,
  MessageSquarePlus,
  Search,
  Settings2,
  UserRound,
  X,
} from "lucide-vue-next";

import {
  DURATION,
  EASE_DRAWER,
  EASE_IN,
  EASE_OUT,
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
import { formatShortcut } from "@/utils/platform";

import type { SidebarNavGroup, SidebarNavItem } from "./sidebar-types";

const props = defineProps<{
  leaves: SidebarNavItem[];
  groups: SidebarNavGroup[];
  current: string;
  mobileOpen: boolean;
  username: string;
  email: string;
}>();

const emit = defineEmits<{
  (event: "update:mobileOpen", value: boolean): void;
  (event: "openCommand"): void;
  (event: "openShortcuts"): void;
  (event: "openFeedback"): void;
  (event: "logout"): void;
}>();

const reduced = useReducedMotion();

const asideRef = ref<HTMLElement | null>(null);
const settingsPopoverOpen = ref(false);
const accountPopoverOpen = ref(false);
const mobileOpenGroup = ref<string | null>(null);

function groupOfCurrent(): string | null {
  return props.groups.find((group) => group.items.some((item) => item.name === props.current))?.label ?? null;
}

const currentInGroup = (group: SidebarNavGroup) =>
  group.items.some((item) => item.name === props.current);

const isAnyGroupCurrent = () =>
  props.groups.some((group) => currentInGroup(group));

watch(
  () => props.current,
  () => {
    settingsPopoverOpen.value = false;
    accountPopoverOpen.value = false;
    const label = groupOfCurrent();
    if (label) {
      mobileOpenGroup.value = label;
    }
  },
  { immediate: true },
);

function toggleSettingsPopover() {
  accountPopoverOpen.value = false;
  settingsPopoverOpen.value = !settingsPopoverOpen.value;
}

function toggleAccountPopover() {
  settingsPopoverOpen.value = false;
  accountPopoverOpen.value = !accountPopoverOpen.value;
}

function closeDesktopPopovers() {
  settingsPopoverOpen.value = false;
  accountPopoverOpen.value = false;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!settingsPopoverOpen.value && !accountPopoverOpen.value) return;
  const target = event.target as Node | null;
  if (asideRef.value && target && !asideRef.value.contains(target)) {
    closeDesktopPopovers();
  }
}

function onDesktopKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && (settingsPopoverOpen.value || accountPopoverOpen.value)) {
    event.stopPropagation();
    closeDesktopPopovers();
  }
}

function toggleMobileGroup(group: SidebarNavGroup) {
  mobileOpenGroup.value = mobileOpenGroup.value === group.label ? null : group.label;
}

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
    document.addEventListener("pointerdown", onDocumentPointerDown);
    document.addEventListener("keydown", onDesktopKeydown);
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
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    document.removeEventListener("keydown", onDesktopKeydown);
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

const LEAF_SHORT_LABELS: Record<string, string> = {
  tasks: "任务大厅",
  knowledge: "知识库",
  "manuscript-review": "草稿预审",
  "reference-library": "引用库",
  extractions: "抽取矩阵",
};

const appVersion = typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
const appCommitSha = typeof __APP_COMMIT_SHA__ === "undefined" ? "dev" : __APP_COMMIT_SHA__;
const versionTitle = `VeriPaper v${appVersion} · 提交 ${appCommitSha}`;
</script>

<template>
  <!-- 桌面端：唯一固定 80px 悬浮圆角水晶窄轨（Glisse 铁律：外框禁 overflow-hidden） -->
  <aside
    ref="asideRef"
    data-test="app-sidebar"
    aria-label="主导航"
    class="vp-glass-tray sticky top-[4.25rem] z-30 mt-3.5 hidden h-[calc(100dvh-5.25rem)] w-[80px] shrink-0 flex-col justify-between rounded-[26px] px-1.5 py-3 select-none md:flex"
  >
    <!-- 上半区：6 枚垂直居中的图标 + 11px 短标签 -->
    <nav class="app-nav__links flex flex-1 flex-col justify-center gap-1" aria-label="主工作区导航">
      <RouterLink
        v-for="item in props.leaves"
        :key="item.name"
        :to="{ name: item.name }"
        :data-test="`nav-${item.name}`"
        :title="item.label"
        class="relative flex w-full flex-col items-center justify-center gap-1 rounded-[16px] px-1 py-2 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="
          props.current === item.name
            ? 'bg-sky-500/12 font-semibold text-sky-700 ring-1 ring-sky-400/30 dark:bg-sky-400/16 dark:text-sky-200'
            : 'font-medium text-muted-foreground hover:bg-white/55 hover:text-foreground dark:hover:bg-white/[0.06]'
        "
      >
        <component :is="item.icon" :size="18" aria-hidden="true" />
        <span class="max-w-full truncate text-[11px] leading-none tracking-tight">
          {{ LEAF_SHORT_LABELS[item.name] ?? item.label }}
        </span>
        <!-- 激活态右上角小蓝点，或待办计数微徽标 -->
        <span
          v-if="item.badge && item.badge > 0"
          :data-test="`nav-badge-${item.name}`"
          class="absolute top-1 right-1.5 inline-flex min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 py-0.2 text-[9.5px] font-bold text-white tabular-nums shadow-2xs"
        >
          {{ item.badge > 99 ? "99+" : item.badge }}
        </span>
        <span
          v-else-if="props.current === item.name"
          class="absolute top-1.5 right-2 size-1.5 rounded-full bg-blue-500 shadow-[0_0_6px_rgba(59,130,246,0.75)]"
          aria-hidden="true"
        />
      </RouterLink>

      <!-- 第 6 枚：设置（点击在右侧 left-[92px] 弹出二级水晶菜单） -->
      <button
        type="button"
        data-test="nav-settings-trigger"
        :aria-expanded="settingsPopoverOpen"
        aria-haspopup="menu"
        title="工作区设置与更多工具"
        class="relative flex w-full flex-col items-center justify-center gap-1 rounded-[16px] px-1 py-2 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="
          settingsPopoverOpen || isAnyGroupCurrent()
            ? 'bg-sky-500/12 font-semibold text-sky-700 ring-1 ring-sky-400/30 dark:bg-sky-400/16 dark:text-sky-200'
            : 'font-medium text-muted-foreground hover:bg-white/55 hover:text-foreground dark:hover:bg-white/[0.06]'
        "
        @click="toggleSettingsPopover"
      >
        <Settings2 :size="18" aria-hidden="true" />
        <span class="text-[11px] leading-none tracking-tight">设置</span>
        <span
          v-if="isAnyGroupCurrent()"
          class="absolute top-1.5 right-2 size-1.5 rounded-full bg-blue-500 shadow-[0_0_6px_rgba(59,130,246,0.75)]"
          aria-hidden="true"
        />
      </button>
    </nav>

    <!-- 底部贴底：仅 ? 帮助 与 👤 账号 -->
    <div class="mt-2 flex shrink-0 flex-col gap-1 border-t border-black/8 pt-2.5 dark:border-white/10">
      <button
        type="button"
        data-test="nav-help"
        aria-label="快捷键与帮助"
        title="快捷键与帮助 (Shift + ?)"
        class="flex w-full flex-col items-center justify-center gap-1 rounded-[14px] px-1 py-1.5 text-muted-foreground transition-colors hover:bg-white/55 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:hover:bg-white/[0.06]"
        @click="
          closeDesktopPopovers();
          emit('openShortcuts');
        "
      >
        <HelpCircle :size="18" aria-hidden="true" />
        <span class="text-[11px] leading-none font-medium tracking-tight">帮助</span>
      </button>

      <button
        type="button"
        data-test="nav-account-trigger"
        :aria-expanded="accountPopoverOpen"
        aria-haspopup="menu"
        aria-label="账号与退出"
        title="账号设置与退出登录"
        class="flex w-full flex-col items-center justify-center gap-1 rounded-[14px] px-1 py-1.5 text-muted-foreground transition-colors hover:bg-white/55 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:hover:bg-white/[0.06]"
        :class="accountPopoverOpen ? 'bg-white/60 text-foreground dark:bg-white/10' : ''"
        @click="toggleAccountPopover"
      >
        <UserRound :size="18" aria-hidden="true" />
        <span class="text-[11px] leading-none font-medium tracking-tight">账号</span>
      </button>
    </div>

    <!-- 设置二级水晶浮层菜单（窄轨右侧 left-[92px]） -->
    <div
      v-if="settingsPopoverOpen"
      data-test="nav-settings-popover"
      role="menu"
      aria-label="设置与更多功能"
      class="vp-glass-tray absolute top-3 left-[92px] z-40 w-60 rounded-[22px] p-3 shadow-2xl"
    >
      <div class="space-y-3 overflow-hidden rounded-[inherit]">
        <div v-for="group in props.groups" :key="group.label" class="space-y-1">
          <p class="px-2 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
            {{ group.label }}
          </p>
          <div class="grid grid-cols-1 gap-0.5">
            <RouterLink
              v-for="item in group.items"
              :key="item.name"
              :to="{ name: item.name }"
              :data-test="`nav-${item.name}`"
              role="menuitem"
              class="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors"
              :class="
                props.current === item.name
                  ? 'bg-sky-500/14 font-semibold text-sky-700 dark:bg-sky-400/18 dark:text-sky-200'
                  : 'text-foreground/85 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.07]'
              "
              @click="closeDesktopPopovers"
            >
              <component :is="item.icon" :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="truncate">{{ item.label }}</span>
            </RouterLink>
          </div>
        </div>
      </div>
    </div>

    <!-- 账号小气泡（窄轨右下 left-[92px]） -->
    <div
      v-if="accountPopoverOpen"
      data-test="nav-account-popover"
      role="menu"
      aria-label="账号操作"
      class="vp-glass-tray absolute bottom-0 left-[92px] z-40 w-52 rounded-[18px] p-2.5 shadow-xl"
    >
      <div class="space-y-2 overflow-hidden rounded-[inherit]">
        <div class="border-b border-black/8 px-2 pb-2 dark:border-white/10">
          <p class="truncate text-xs font-semibold text-foreground">{{ props.username }}</p>
          <p v-if="props.email" class="truncate text-[11px] text-muted-foreground">{{ props.email }}</p>
        </div>
        <div class="flex flex-col gap-0.5">
          <RouterLink
            :to="{ name: 'account-settings' }"
            data-test="nav-account-settings"
            role="menuitem"
            class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
            @click="closeDesktopPopovers"
          >
            <UserRound :size="13" aria-hidden="true" />
            <span>账号设置</span>
          </RouterLink>
          <button
            type="button"
            data-test="nav-feedback"
            role="menuitem"
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
            @click="
              closeDesktopPopovers();
              emit('openFeedback');
            "
          >
            <MessageSquarePlus :size="13" aria-hidden="true" />
            <span>意见反馈</span>
          </button>
          <button
            type="button"
            data-test="nav-logout"
            aria-label="退出登录"
            role="menuitem"
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
            @click="
              closeDesktopPopovers();
              emit('logout');
            "
          >
            <LogOut :size="13" aria-hidden="true" />
            <span>退出登录</span>
          </button>
        </div>
      </div>
    </div>
  </aside>

  <!-- 移动端 sheet（md:hidden 完整保留快速搜索、GlobalPromptEntry 与可折叠分组） -->
  <Teleport to="body">
    <AnimatePresence :initial="false">
      <div v-if="props.mobileOpen" class="fixed inset-0 z-50 md:hidden">
        <Motion
          as="button"
          aria-label="关闭导航"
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
          aria-label="导航"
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
          class="vp-glass-tray absolute inset-y-0 left-0 flex w-[18rem] max-w-[88vw] flex-col rounded-r-[24px] shadow-2xl"
          @keydown="onSheetKeydown"
        >
          <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
            <div class="flex min-h-14 shrink-0 items-center gap-2.5 border-b border-border/60 px-4">
              <VeriPaperPrismLogo :size="28" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-semibold tracking-tight">VeriPaper</p>
                <p class="text-[10px] tracking-wide text-muted-foreground">证据驱动的学术综述</p>
              </div>
              <button
                type="button"
                aria-label="关闭导航"
                class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                @click="emit('update:mobileOpen', false)"
              >
                <X :size="16" aria-hidden="true" />
              </button>
            </div>

            <div class="shrink-0 space-y-1.5 border-b border-border/60 px-3 py-2">
              <button
                type="button"
                data-test="mobile-open-command"
                :aria-label="`快速搜索 (${formatShortcut('K')})`"
                class="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                @click="openMobileCommand"
              >
                <span class="flex items-center gap-1.5">
                  <Search :size="13" aria-hidden="true" />
                  <span>快速搜索…</span>
                </span>
                <kbd class="font-mono text-[10px] text-muted-foreground">{{ formatShortcut("K") }}</kbd>
              </button>
              <GlobalPromptEntry :collapsed="false" @navigate="closeMobileIfOpen" />
            </div>

            <nav class="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-2" aria-label="移动端导航">
              <RouterLink
                v-for="item in props.leaves"
                :key="item.name"
                :to="{ name: item.name }"
                class="flex min-h-10 items-center gap-2.5 rounded-xl px-3 text-left text-sm font-medium transition-colors"
                :class="
                  props.current === item.name
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-muted/60'
                "
                @click="closeMobileIfOpen"
              >
                <component :is="item.icon" :size="16" aria-hidden="true" />
                <span class="truncate">{{ item.label }}</span>
                <span
                  v-if="item.badge && item.badge > 0"
                  class="ml-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums"
                >
                  {{ item.badge > 99 ? "99+" : item.badge }}
                </span>
              </RouterLink>
              <div v-for="group in props.groups" :key="group.label" class="mt-1">
                <button
                  type="button"
                  :aria-expanded="mobileOpenGroup === group.label"
                  class="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-xs font-medium transition-colors"
                  :class="
                    currentInGroup(group)
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  "
                  @click="toggleMobileGroup(group)"
                >
                  <span class="flex items-center gap-2">
                    <component :is="group.icon" :size="14" aria-hidden="true" />
                    <span>{{ group.label }}</span>
                  </span>
                  <Motion
                    as="span"
                    :animate="{ rotate: mobileOpenGroup === group.label ? 90 : 0 }"
                    :transition="reduced ? { duration: 0 } : { duration: DURATION.fast, ease: EASE_OUT }"
                    class="shrink-0 text-muted-foreground"
                  >
                    <ChevronRight :size="12" aria-hidden="true" />
                  </Motion>
                </button>
                <AnimatePresence :initial="false">
                  <Motion
                    v-if="mobileOpenGroup === group.label"
                    as="ul"
                    :initial="{ opacity: 0, clipPath: 'inset(0 0 100% 0 round 6px)' }"
                    :animate="{ opacity: 1, clipPath: 'inset(0 0 0% 0 round 6px)' }"
                    :exit="{ opacity: 0, clipPath: 'inset(0 0 100% 0 round 6px)' }"
                    :transition="{ duration: reduced ? DURATION.micro : DURATION.fast, ease: EASE_OUT }"
                    class="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-border pl-2"
                  >
                    <li v-for="item in group.items" :key="item.name">
                      <RouterLink
                        :to="{ name: item.name }"
                        class="flex min-h-9 w-full items-center gap-2 rounded-lg px-3 text-left text-xs transition-colors"
                        :class="
                          props.current === item.name
                            ? 'bg-muted/70 font-medium text-foreground'
                            : 'text-muted-foreground hover:bg-muted/60'
                        "
                        @click="closeMobileIfOpen"
                      >
                        <component :is="item.icon" :size="13" aria-hidden="true" />
                        {{ item.label }}
                      </RouterLink>
                    </li>
                  </Motion>
                </AnimatePresence>
              </div>
            </nav>

            <div class="flex items-center gap-2 border-t border-border px-4 py-3">
              <span class="grid size-8 place-items-center rounded-full bg-primary/15 text-xs text-primary">
                {{ props.username.slice(0, 1) || "V" }}
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-medium">{{ props.username }}</p>
                <p class="truncate text-[10px] text-muted-foreground">{{ props.email }}</p>
              </div>
              <button
                type="button"
                data-test="nav-feedback-mobile"
                aria-label="意见反馈"
                title="意见反馈"
                class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                @click="
                  closeMobileIfOpen();
                  emit('openFeedback');
                "
              >
                <MessageSquarePlus :size="14" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="退出登录"
                class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                @click="emit('logout')"
              >
                <LogOut :size="14" aria-hidden="true" />
              </button>
            </div>

            <p
              data-test="app-version-mobile"
              class="shrink-0 border-t border-border/60 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center font-mono text-[10px] text-muted-foreground/70"
              :title="versionTitle"
            >
              v{{ appVersion }} · {{ appCommitSha }}
            </p>
          </div>
        </Motion>
      </div>
    </AnimatePresence>
  </Teleport>
</template>
