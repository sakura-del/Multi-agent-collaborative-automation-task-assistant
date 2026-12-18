<script setup lang="ts">
import {
  Activity,
  BookMarked,
  Cpu,
  CreditCard,
  FileInput,
  FileText,
  // 移除未使用的 Folder 导入
  Gauge,
  KeyRound,
  LayoutDashboard,
  Library,
  ListChecks,
  Loader2,
  MessageSquare,
  Palette,
  RotateCcw,
  UserRound,
  Users,
  X,
} from "lucide-vue-next";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import { computed, defineAsyncComponent, defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { getActivePinia } from "pinia";

import AppSidebar from "@/components/layout/AppSidebar.vue";
import CommandPalette from "@/components/layout/CommandPalette.vue";
import FeedbackDialog from "@/components/common/FeedbackDialog.vue";
import ShortcutsHelpDialog from "@/components/layout/ShortcutsHelpDialog.vue";
import TopBar from "@/components/layout/TopBar.vue";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { DURATION, EASE_IN, EASE_OUT, OFFSET } from "@/lib/ease";
import { hasActiveOverlays } from "@/lib/overlay";
import { useAuthStore } from "@/stores/auth";
import { useChatStore } from "@/stores/chat";
import { useTaskStore } from "@/stores/tasks";

const { t } = useI18n();
const auth = useAuthStore();
const chat = useChatStore();
const taskStore = getActivePinia() ? useTaskStore() : null;
const router = useRouter();
const route = useRoute();
const reduced = useReducedMotion();

const chatShellRetryKey = ref(0);

function chatPanelCls(): string {
  return chat.shellVariant === "dock"
    ? "fixed right-0 top-0 z-40 flex h-svh w-full md:w-[360px] xl:w-[440px] flex-col border-l border-border-strong bg-background shadow-raised"
    : "fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-40 flex h-[min(580px,calc(100svh-2rem))] max-h-[min(580px,calc(100svh-2rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-raised";
}

function retryChatShell() {
  chatShellRetryKey.value += 1;
}

/**
 * 异步加载 ChatShell 期间的轻量化过渡骨架壳层：
 * 严禁占用 data-test="chat-shell"，避免 E2E 抢先命中占位壳。
 */
const ChatShellLoading = defineComponent({
  name: "ChatShellLoading",
  setup() {
    const { t: translate } = useI18n();
    return () =>
      h(
        "section",
        {
          "data-test": "chat-shell-loading",
          "aria-label": translate("common.chat.loadingAria"),
          class: chatPanelCls(),
        },
        [
          h(
            "header",
            { class: "flex items-center justify-between gap-2 border-b border-border px-3 py-2.5" },
            [
              h("div", { class: "flex items-center gap-2 text-sm font-medium text-foreground" }, [
                h(Loader2, {
                  class: "size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none",
                  "aria-hidden": "true",
                }),
                h("span", translate("common.chat.loadingText")),
              ]),
              h(
                "button",
                {
                  type: "button",
                  "aria-label": translate("common.chat.loadingCloseAria"),
                  class:
                    "inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                  onClick: () => chat.resetShellHydration(),
                },
                [h(X, { class: "size-3.5", "aria-hidden": "true" })],
              ),
            ],
          ),
          h("div", { class: "flex flex-1 flex-col gap-3 p-4" }, [
            h("div", {
              class: "h-4 w-2/3 animate-pulse rounded bg-muted/60 motion-reduce:animate-none",
            }),
            h("div", {
              class: "h-16 w-full animate-pulse rounded-xl bg-muted/60 motion-reduce:animate-none",
            }),
            h("div", {
              class: "ml-auto h-12 w-3/4 animate-pulse rounded-xl bg-muted/60 motion-reduce:animate-none",
            }),
          ]),
        ],
      );
  },
});

/**
 * 异步加载 ChatShell 失败/超时时的兜底恢复壳层（#146 #6）：
 * 同样不占用 data-test="chat-shell"，提供重试与收起入口。
 */
const ChatShellError = defineComponent({
  name: "ChatShellError",
  setup() {
    const { t: translate } = useI18n();
    return () =>
      h(
        "section",
        {
          "data-test": "chat-shell-error",
          role: "alert",
          "aria-label": translate("common.chat.errorAria"),
          class: chatPanelCls(),
        },
        [
          h(
            "header",
            { class: "flex items-center justify-between gap-2 border-b border-border px-3 py-2.5" },
            [
              h("span", { class: "text-sm font-medium text-foreground" }, translate("common.chat.title")),
              h(
                "button",
                {
                  type: "button",
                  "data-test": "chat-shell-error-close",
                  "aria-label": translate("common.chat.closeDrawer"),
                  class:
                    "inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                  onClick: () => chat.resetShellHydration(),
                },
                [h(X, { class: "size-3.5", "aria-hidden": "true" })],
              ),
            ],
          ),
          h(
            "div",
            { class: "flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" },
            [
              h(
                "p",
                { class: "text-sm font-medium text-foreground" },
                translate("common.chat.errorTitle"),
              ),
              h(
                "p",
                { class: "text-xs leading-5 text-muted-foreground" },
                translate("common.chat.errorDesc"),
              ),
              h("div", { class: "flex items-center gap-2" }, [
                h(
                  "button",
                  {
                    type: "button",
                    "data-test": "chat-shell-retry",
                    class:
                      "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90",
                    onClick: retryChatShell,
                  },
                  [h(RotateCcw, { class: "size-3.5", "aria-hidden": "true" }), translate("common.chat.errorRetry")],
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class:
                      "inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                    onClick: () => chat.resetShellHydration(),
                  },
                  translate("common.chat.collapseBtn"),
                ),
              ]),
            ],
          ),
        ],
      );
  },
});

// 异步加载：聊天模块（marked 扩展/katex/mermaid）任何加载期异常不得拖垮全站
const ChatShell = defineAsyncComponent({
  loader: () => import("@/components/chat/ChatShell.vue"),
  loadingComponent: ChatShellLoading,
  errorComponent: ChatShellError,
  delay: 0,
  timeout: 15_000,
});

// ===== 侧栏折叠 =====

const COLLAPSE_KEY = "vp:nav-collapsed";
const COMPACT_DESKTOP_QUERY = "(min-width: 768px) and (max-width: 1279px)";
const navCollapsed = ref(localStorage.getItem(COLLAPSE_KEY) === "1");
const mobileOpen = ref(false);
const commandOpen = ref(false);
const shortcutsOpen = ref(false);
const feedbackOpen = ref(false);
const isCompactDesktop = ref(false);
const userExpandedWithDock = ref(false);
let compactMedia: MediaQueryList | null = null;

function onCompactMediaChange(event: MediaQueryListEvent | MediaQueryList) {
  isCompactDesktop.value = event.matches;
}

const isChatPage = computed(() => route.name === "chat");
const isDockActive = computed(
  () => !isChatPage.value && chat.shellOpen && chat.shellVariant === "dock",
);
const autoCollapseForDock = computed(
  () => isDockActive.value && isCompactDesktop.value && !userExpandedWithDock.value,
);
const effectiveNavCollapsed = computed(
  () => navCollapsed.value || autoCollapseForDock.value,
);

watch([isDockActive, isCompactDesktop], ([dock, compact]) => {
  if (!dock || !compact) {
    userExpandedWithDock.value = false;
  }
});

function handleSidebarCollapsedUpdate(nextCollapsed: boolean) {
  if (isDockActive.value && isCompactDesktop.value) {
    userExpandedWithDock.value = !nextCollapsed;
  }
  navCollapsed.value = nextCollapsed;
}

watch(navCollapsed, (value) => {
  localStorage.setItem(COLLAPSE_KEY, value ? "1" : "0");
});

// 任意途径跳转路由（含 GlobalPromptEntry 与程序化导航）后自动收起移动端抽屉并释放滚动锁
watch(
  () => route.fullPath,
  () => {
    mobileOpen.value = false;
  },
);

const leafItems = computed(() =>
  visibleItems(navGroups.value.find((group) => !group.label)?.items ?? []).map((item) => {
    if (item.name === "tasks" && (taskStore?.counts.needs_me ?? 0) > 0) {
      return { ...item, badge: taskStore?.counts.needs_me };
    }
    return item;
  }),
);
const sidebarGroups = computed(() =>
  navGroups.value
    .filter((group) => group.label)
    .map((group) => ({
      label: group.label,
      icon: group.icon,
      items: visibleItems(group.items),
    }))
    .filter((group) => group.items.length > 0),
);
const NAV_PARENT_MAP: Record<string, string> = {
  "task-detail": "tasks",
  "task-screening": "tasks",
  extractions: "knowledge",
  "workspace-detail": "workspaces",
};
const currentNav = computed(() => {
  const raw = String(route.name ?? "tasks");
  return NAV_PARENT_MAP[raw] ?? raw;
});

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.altKey) return;
  if (event.key === "Escape") {
    if (event.defaultPrevented || hasActiveOverlays()) return;
    mobileOpen.value = false;
    commandOpen.value = false;
    shortcutsOpen.value = false;
    return;
  }
  // Ctrl/Cmd+K：打开命令面板（若移动抽屉开启，先收起避免叠层冲突）
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!commandOpen.value && mobileOpen.value) {
      mobileOpen.value = false;
    }
    commandOpen.value = !commandOpen.value;
    return;
  }
  // Ctrl/Cmd+J：在非全屏聊天页快捷唤起 / 收起 AI 助手
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
    if (isChatPage.value) return;
    event.preventDefault();
    if (chat.shellOpen) {
      chat.closeShell();
    } else {
      chat.openShell();
    }
    return;
  }
  // Ctrl/Cmd+B：桌面折叠侧栏，移动端开关 sheet
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
    event.preventDefault();
    if (window.matchMedia("(max-width: 767px)").matches) {
      mobileOpen.value = !mobileOpen.value;
    } else {
      handleSidebarCollapsedUpdate(!effectiveNavCollapsed.value);
    }
    return;
  }
  // Shift + ?：非编辑态弹出快捷键速查
  if (
    event.key === "?" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !isEditableTarget(event.target) &&
    !hasActiveOverlays()
  ) {
    event.preventDefault();
    shortcutsOpen.value = true;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    compactMedia = window.matchMedia(COMPACT_DESKTOP_QUERY);
    isCompactDesktop.value = compactMedia.matches;
    if (typeof compactMedia.addEventListener === "function") {
      compactMedia.addEventListener("change", onCompactMediaChange);
    } else if (typeof compactMedia.addListener === "function") {
      compactMedia.addListener(onCompactMediaChange);
    }
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  if (compactMedia) {
    if (typeof compactMedia.removeEventListener === "function") {
      compactMedia.removeEventListener("change", onCompactMediaChange);
    } else if (typeof compactMedia.removeListener === "function") {
      compactMedia.removeListener(onCompactMediaChange);
    }
    compactMedia = null;
  }
});

type NavItem = {
  name: string;
  label: string;
  icon: typeof ListChecks;
  /** 仅管理员可见（服务端仍会鉴权，这里只是不展示入口） */
  adminOnly?: boolean;
};

/** 导航分组：高频 5 项直达主轨 + 其余按用途收进 X 式「更多」浮层分组。 */
const navGroups = computed<{ label: string; icon: typeof ListChecks; items: NavItem[] }[]>(() => [
  {
    label: "",
    icon: ListChecks,
    items: [
      { name: "tasks", label: t("common.nav.sidebarItems.tasks"), icon: ListChecks },
      { name: "knowledge", label: t("common.nav.sidebarItems.knowledge"), icon: Library },
      {
        name: "manuscript-review",
        label: t("common.nav.sidebarItems.manuscriptReview"),
        icon: FileText,
      },
      {
        name: "reference-library",
        label: t("common.nav.sidebarItems.referenceLibrary"),
        icon: BookMarked,
      },
      { name: "models", label: t("common.nav.sidebarItems.models"), icon: Cpu },
    ],
  },
  {
    label: t("common.nav.sections.assets"),
    icon: Palette,
    items: [
      { name: "styles", label: t("common.nav.sidebarItems.styles"), icon: Palette },
      { name: "templates", label: t("common.nav.sidebarItems.templates"), icon: FileText },
      {
        name: "reference-import",
        label: t("common.nav.sidebarItems.referenceImport"),
        icon: FileInput,
      },
    ],
  },
  {
    label: t("common.nav.sections.collabAccount"),
    icon: Users,
    items: [
      { name: "workspaces", label: t("common.nav.sidebarItems.workspaces"), icon: Users },
      { name: "observability", label: t("common.nav.sidebarItems.observability"), icon: Activity },
      { name: "api-keys", label: t("common.nav.sidebarItems.apiKeys"), icon: KeyRound },
      { name: "plan", label: t("common.nav.sidebarItems.plan"), icon: CreditCard },
      // 账号设置（Issue #170）：账号信息查看 + 自助注销
      {
        name: "account-settings",
        label: t("common.nav.sidebarItems.accountSettings"),
        icon: UserRound,
      },
    ],
  },
  {
    label: t("common.nav.sections.adminGroup"),
    icon: LayoutDashboard,
    items: [
      {
        name: "admin-console",
        label: t("common.nav.sidebarItems.adminConsole"),
        icon: LayoutDashboard,
        adminOnly: true,
      },
      {
        name: "admin-byok",
        label: t("common.nav.sidebarItems.adminByok"),
        icon: Gauge,
        adminOnly: true,
      },
    ],
  },
]);

/** 导航过滤：adminOnly 项只对管理员展示。 */
function visibleItems(items: NavItem[]): NavItem[] {
  return items.filter((item) => !item.adminOnly || auth.user?.role === "admin");
}

function openChatShell() {
  chat.openShell();
}

const logoutConfirmOpen = ref(false);
const hasActiveChatWork = computed(
  () =>
    chat.sending ||
    Boolean(chat.streamingMessageId) ||
    chat.draft.trim().length > 0 ||
    chat.attachments.length > 0,
);

function executeLogout() {
  logoutConfirmOpen.value = false;
  if (chat.streamingMessageId) {
    void chat.stopStream();
  }
  auth.logout();
  void router.push({ name: "login" });
}

function handleLogout() {
  if (hasActiveChatWork.value) {
    logoutConfirmOpen.value = true;
    return;
  }
  executeLogout();
}
</script>

<template>
  <div
    class="flex bg-background text-foreground"
    :class="isChatPage ? 'h-dvh overflow-hidden' : 'min-h-dvh'"
  >
    <AppSidebar
      :leaves="leafItems"
      :groups="sidebarGroups"
      :current="currentNav"
      :collapsed="effectiveNavCollapsed"
      :mobile-open="mobileOpen"
      :username="auth.user?.username ?? t('common.nav.sidebar.guestUser')"
      :email="auth.user?.email ?? ''"
      @update:collapsed="handleSidebarCollapsedUpdate"
      @update:mobile-open="mobileOpen = $event"
      @open-command="commandOpen = true"
      @open-feedback="feedbackOpen = true"
      @logout="handleLogout"
    />

    <div
      class="flex min-w-0 flex-1 flex-col bg-background transition-[padding] duration-200 motion-reduce:transition-none"
      :class="isDockActive ? 'md:pr-[360px] xl:pr-[440px]' : ''"
    >
      <TopBar
        @open-mobile="mobileOpen = true"
        @open-command="commandOpen = true"
      />
      <main
        class="min-w-0 flex-1"
        :class="
          isChatPage
            ? 'flex min-h-0 flex-col px-4 py-0 md:px-8'
            : isDockActive
              ? 'px-4 pt-5 pb-24 xl:px-8 md:pt-6 md:pb-24'
              : 'px-4 pt-5 pb-24 md:px-8 md:pt-6 md:pb-24'
        "
      >
        <div
          class="mx-auto w-full max-w-[1440px]"
          :class="isChatPage ? 'flex min-h-0 flex-1 flex-col' : ''"
        >
          <RouterView v-slot="{ Component, route: childRoute }">
            <AnimatePresence mode="wait" :initial="false">
              <Motion
                v-if="Component"
                :key="childRoute.path"
                :class="isChatPage ? 'flex min-h-0 flex-1 flex-col' : ''"
                :initial="{ opacity: 0, y: reduced ? 0 : OFFSET.microY }"
                :animate="{
                  opacity: 1,
                  y: 0,
                  transition: { duration: reduced ? DURATION.micro : 0.18, ease: EASE_OUT },
                }"
                :exit="{
                  opacity: 0,
                  transition: { duration: reduced ? DURATION.micro : 0.1, ease: EASE_IN },
                }"
              >
                <component :is="Component" />
              </Motion>
            </AnimatePresence>
          </RouterView>
        </div>
      </main>
    </div>

    <CommandPalette
      v-model:open="commandOpen"
      @logout="handleLogout"
      @open-shortcuts="shortcutsOpen = true"
    />
    <ShortcutsHelpDialog v-model:open="shortcutsOpen" />
    <FeedbackDialog v-model:open="feedbackOpen" />
    <MotionDialog
      v-model:open="logoutConfirmOpen"
      :title="t('common.nav.logoutConfirm.title')"
      :aria-label="t('common.nav.logoutConfirm.ariaLabel')"
      :panel-attrs="{ 'data-test': 'logout-confirm-dialog', class: 'p-4' }"
    >
      <p class="text-sm leading-relaxed text-muted-foreground">
        {{
          chat.streamingMessageId || chat.sending
            ? t("common.nav.logoutConfirm.streamingMessage")
            : t("common.nav.logoutConfirm.draftMessage")
        }}
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="logout-cancel"
          @click="logoutConfirmOpen = false"
        >
          {{ t("common.nav.logoutConfirm.stay") }}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-test="logout-confirm"
          @click="executeLogout"
        >
          {{ t("common.nav.logoutConfirm.confirm") }}
        </Button>
      </div>
    </MotionDialog>

    <!-- 全局会话小窗（Issue #8 P0）：默认收起时仅渲染轻量 FAB，避免首屏加载 292KB ChatShell 并抢占并发带宽 -->
    <template v-if="!isChatPage">
      <ChatShell v-if="chat.shellHydrated" :key="chatShellRetryKey" />
      <Teleport v-else to="body">
        <button
          type="button"
          data-test="chat-fab"
          class="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-5 z-30 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-raised transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100"
          :aria-label="t('common.chat.fabLabel')"
          :title="t('common.chat.fabLabel')"
          @click="openChatShell"
        >
          <MessageSquare class="size-5" />
        </button>
      </Teleport>
    </template>
  </div>
</template>
