<script setup lang="ts">
/**
 * 空间玻璃窄轨导航（Stage 3 & 4 终极零重复收口）：
 * - 桌面端固定唯一 `w-[80px]` 悬浮圆角水晶窄轨，顶部 `justify-start pt-1 gap-2` 对齐主舞台；
 * - 上半区直达 6 大核心工作区（任务大厅 / 知识库 / 草稿预审 / 引用库 / 抽取矩阵 / 团队空间）；
 * - 底部贴底无分割线展示 `? 帮助` 与 `账号`（弹出含套餐 / API Key / 账号设置 / 意见反馈 / 退出登录的气泡）；
 * - 移动端保持完整滑出抽屉（`md:hidden`）。
 */
import AccountPopoverMenu from "@/components/layout/AccountPopoverMenu.vue";
import GlobalPromptEntry from "@/components/layout/GlobalPromptEntry.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  ChevronRight,
  CircleUserRound,
  HelpCircle,
  LogOut,
  MessageSquarePlus,
  Search,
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
  isAdmin?: boolean;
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
const accountPopoverOpen = ref(false);
const mobileOpenGroup = ref<string | null>(null);

function groupOfCurrent(): string | null {
  return props.groups.find((group) => group.items.some((item) => item.name === props.current))?.label ?? null;
}

const currentInGroup = (group: SidebarNavGroup) =>
  group.items.some((item) => item.name === props.current);

watch(
  () => props.current,
  () => {
    accountPopoverOpen.value = false;
    const label = groupOfCurrent();
    if (label) {
      mobileOpenGroup.value = label;
    }
  },
  { immediate: true },
);

function toggleAccountPopover() {
  accountPopoverOpen.value = !accountPopoverOpen.value;
}

function closeDesktopPopovers() {
  accountPopoverOpen.value = false;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!accountPopoverOpen.value) return;
  const target = event.target as Node | null;
  if (asideRef.value && target && !asideRef.value.contains(target)) {
    closeDesktopPopovers();
  }
}

function onDesktopKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && accountPopoverOpen.value) {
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
  workspaces: "团队空间",
};

const appVersion = typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
const appCommitSha = typeof __APP_COMMIT_SHA__ === "undefined" ? "dev" : __APP_COMMIT_SHA__;
const versionTitle = `VeriPaper v${appVersion} · 提交 ${appCommitSha}`;
</script>

<template>
  <!-- 桌面端：唯一固定 80px 悬浮圆角水晶窄轨（Glisse 铁律：外框禁 overflow-hidden，保留 z-30） -->
  <aside
    ref="asideRef"
    data-test="app-sidebar"
    aria-label="主导航"
    class="vp-glass-tray vp-command-hub-surface sticky top-[4.25rem] z-30 mt-3.5 hidden h-[calc(100dvh-5.25rem)] w-[80px] shrink-0 flex-col justify-between rounded-[26px] px-1.5 py-3 select-none md:flex"
  >
    <!-- 上半区：6 大核心工作区严格顶对齐 -->
    <nav class="app-nav__links flex flex-1 flex-col justify-start gap-2.5 pt-1.5" aria-label="主工作区导航">
      <RouterLink
        v-for="item in props.leaves"
        :key="item.name"
        :to="{ name: item.name }"
        :data-test="`nav-${item.name}`"
        :title="item.label"
        class="relative flex w-full flex-col items-center justify-center gap-1 rounded-[16px] px-1 py-2 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="
          props.current === item.name
            ? 'bg-[#DFECFF]/92 font-semibold text-[#1D4ED8] shadow-[0_2px_8px_-2px_rgba(37,99,235,0.18),inset_0_1px_0_rgba(255,255,255,0.92)] dark:bg-sky-500/22 dark:text-sky-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
            : 'font-medium text-muted-foreground hover:bg-white/55 hover:text-foreground dark:hover:bg-white/[0.06]'
        "
      >
        <!-- 任务大厅：圆角四宫格双色调 SVG -->
        <svg
          v-if="item.name === 'tasks'"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3.5"
            y="3.5"
            width="7.2"
            height="7.2"
            rx="2.1"
            fill="currentColor"
            fill-opacity="0.22"
            stroke="currentColor"
            stroke-width="1.75"
          />
          <rect
            x="13.3"
            y="3.5"
            width="7.2"
            height="7.2"
            rx="2.1"
            stroke="currentColor"
            stroke-width="1.75"
          />
          <rect
            x="3.5"
            y="13.3"
            width="7.2"
            height="7.2"
            rx="2.1"
            stroke="currentColor"
            stroke-width="1.75"
          />
          <rect
            x="13.3"
            y="13.3"
            width="7.2"
            height="7.2"
            rx="2.1"
            fill="currentColor"
            fill-opacity="0.22"
            stroke="currentColor"
            stroke-width="1.75"
          />
        </svg>
        <!-- 知识库：两竖一斜三册并排精装典籍 SVG -->
        <svg
          v-else-if="item.name === 'knowledge'"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.65"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4.5" width="4.2" height="15" rx="1" />
          <line x1="5.2" y1="8" x2="7" y2="8" stroke-width="1.3" opacity="0.65" />
          <rect x="9.6" y="3.5" width="4.4" height="16" rx="1" />
          <line x1="10.8" y1="7.2" x2="12.8" y2="7.2" stroke-width="1.3" opacity="0.65" />
          <path d="M15.4 5.5L19.1 4.8L21.1 18.8L17.4 19.5Z" />
          <line x1="16.5" y1="8.6" x2="18.3" y2="8.3" stroke-width="1.3" opacity="0.65" />
        </svg>
        <component v-else :is="item.icon" :size="20" :stroke-width="1.7" aria-hidden="true" />
        <span class="max-w-full truncate text-[11px] leading-none tracking-tight">
          {{ LEAF_SHORT_LABELS[item.name] ?? item.label }}
        </span>
      </RouterLink>
    </nav>

    <!-- 底部贴底：仅 ? 帮助 与 账号（无生硬分割横线） -->
    <div class="mt-2 flex shrink-0 flex-col gap-1.5 pt-1">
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
        title="账号、套餐与密钥管理"
        class="flex w-full flex-col items-center justify-center gap-1 rounded-[14px] px-1 py-1.5 text-muted-foreground transition-colors hover:bg-white/55 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:hover:bg-white/[0.06]"
        :class="accountPopoverOpen ? 'bg-white/60 text-foreground dark:bg-white/10' : ''"
        @click="toggleAccountPopover"
      >
        <CircleUserRound :size="18" aria-hidden="true" />
        <span class="text-[11px] leading-none font-medium tracking-tight">账号</span>
      </button>
    </div>

    <!-- 账号小气泡（高净度非嵌套晶浮层，避免二次 Backdrop Root 变灰） -->
    <div
      v-if="accountPopoverOpen"
      data-test="nav-account-popover"
      role="menu"
      aria-label="账号操作"
      class="absolute bottom-0 left-[92px] z-40 w-56 rounded-[18px] border border-slate-200/85 bg-white/96 p-2.5 shadow-xl dark:border-white/14 dark:bg-[#141D2E]/96"
    >
      <AccountPopoverMenu
        :username="props.username"
        :email="props.email"
        :is-admin="Boolean(props.isAdmin)"
        test-prefix="nav"
        @close="closeDesktopPopovers"
        @open-feedback="emit('openFeedback')"
        @logout="emit('logout')"
      />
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
