<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { getActivePinia } from "pinia";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  Activity,
  FileText,
  Moon,
  PanelLeftOpen,
  SlidersHorizontal,
  Sun,
  TextQuote,
  Upload,
} from "lucide-vue-next";

import AccountPopoverMenu from "@/components/layout/AccountPopoverMenu.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { useTheme } from "@/composables/useTheme";
import { DURATION, EASE_OUT } from "@/lib/ease";
import { useAuthStore } from "@/stores/auth";
import { useTaskStore } from "@/stores/tasks";

// 注意：Vue 3 对未指定默认值的 boolean prop 会自动强转为 false，
// 必须用 withDefaults 显式设默认 true，否则移动端菜单触发按钮不会渲染（Issue #64）。
const props = withDefaults(
  defineProps<{
    showMobileTrigger?: boolean;
  }>(),
  {
    showMobileTrigger: true,
  },
);

const emit = defineEmits<{
  (event: "openMobile"): void;
  (event: "openFeedback"): void;
  (event: "logout"): void;
}>();

const route = useRoute();
const reduced = useReducedMotion();
const hasPinia = Boolean(getActivePinia());
const taskStore = hasPinia ? useTaskStore() : null;
const authStore = hasPinia ? useAuthStore() : null;
// Issue #78 #5：只保留一个主题入口（两态快捷切换），删除重复的「主题模式」下拉。
const { mode, isDark, toggleTheme } = useTheme();

const activeTaskCount = computed(() => taskStore?.counts.active ?? 0);
const currentRouteName = computed(() => String(route.name ?? "tasks"));
const avatarInitial = computed(() => {
  const name = authStore?.user?.username?.trim() || "V";
  return name.slice(0, 1).toUpperCase();
});

const accountMenuOpen = ref(false);
const accountMenuWrapRef = ref<HTMLElement | null>(null);

function closeAccountMenu() {
  accountMenuOpen.value = false;
}

function toggleAccountMenu() {
  accountMenuOpen.value = !accountMenuOpen.value;
}

function onTopbarPointerDown(event: PointerEvent) {
  if (!accountMenuOpen.value) return;
  const target = event.target as Node | null;
  if (accountMenuWrapRef.value && target && !accountMenuWrapRef.value.contains(target)) {
    closeAccountMenu();
  }
}

function onTopbarKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && accountMenuOpen.value) {
    event.stopPropagation();
    closeAccountMenu();
  }
}

watch(
  () => route.fullPath,
  () => {
    accountMenuOpen.value = false;
  },
);

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onTopbarPointerDown);
    document.addEventListener("keydown", onTopbarKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onTopbarPointerDown);
    document.removeEventListener("keydown", onTopbarKeydown);
  }
});

const QUICK_TOOL_LINKS = [
  { name: "reference-import", label: "导入文献", icon: Upload },
  { name: "styles", label: "引用样式", icon: TextQuote },
  { name: "templates", label: "Word 模板", icon: FileText },
  { name: "models", label: "模型配置", icon: SlidersHorizontal },
  { name: "observability", label: "用量监控", icon: Activity },
] as const;

const toggleTitle = computed(() => {
  const currentText =
    mode.value === "system"
      ? `跟随系统（当前${isDark.value ? "深色" : "浅色"}）`
      : isDark.value
        ? "深色模式"
        : "浅色模式";
  const nextText = isDark.value ? "切换到浅色模式" : "切换到深色模式";
  return `${currentText} · ${nextText}`;
});

interface Crumb {
  label: string;
  fullTitle?: string;
  to?: { name: string; params?: Record<string, string> };
}

function clipTitle(raw: string, max = 28): string {
  const clean = raw.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const ROUTE_CRUMBS: Record<string, Crumb[]> = {
  tasks: [{ label: "科研任务大厅" }],
  chat: [{ label: "AI 助手" }],
  "task-detail": [{ label: "研究任务", to: { name: "tasks" } }, { label: "任务详情" }],
  "task-screening": [{ label: "研究任务", to: { name: "tasks" } }, { label: "PRISMA 筛选" }],
  knowledge: [{ label: "知识库" }],
  extractions: [{ label: "知识库", to: { name: "knowledge" } }, { label: "论文抽取表" }],
  styles: [{ label: "素材" }, { label: "引用样式" }],
  templates: [{ label: "素材" }, { label: "Word 模板" }],
  "manuscript-review": [
    { label: "研究任务", to: { name: "tasks" } },
    { label: "草稿预审" },
  ],
  "reference-import": [{ label: "素材" }, { label: "导入文献" }],
  "reference-library": [{ label: "素材" }, { label: "引用库" }],
  workspaces: [{ label: "协作" }, { label: "团队" }],
  "workspace-detail": [{ label: "团队", to: { name: "workspaces" } }, { label: "工作区详情" }],
  observability: [{ label: "协作" }, { label: "用量与健康" }],
  models: [{ label: "设置" }, { label: "我的模型" }],
  "api-keys": [{ label: "设置" }, { label: "API Key" }],
  plan: [{ label: "设置" }, { label: "我的套餐" }],
  "account-settings": [{ label: "设置" }, { label: "账号设置" }],
  "admin-console": [{ label: "管理" }, { label: "后台控制台" }],
  "admin-byok": [{ label: "管理", to: { name: "admin-console" } }, { label: "BYOK 看板" }],
  "account-verify": [{ label: "账号" }, { label: "邮箱验证" }],
};

const crumbs = computed<Crumb[]>(() => {
  const name = String(route.name ?? "tasks");
  const taskId = typeof route.params.taskId === "string" ? route.params.taskId : "";
  const snap = taskStore?.snapshot;
  const matchedTitle = taskId && snap?.task_id === taskId && snap.title ? snap.title : "";

  if (name === "task-detail" && matchedTitle) {
    return [
      { label: "研究任务", to: { name: "tasks" } },
      { label: clipTitle(matchedTitle), fullTitle: matchedTitle },
    ];
  }
  if (name === "task-screening" && taskId) {
    return [
      { label: "研究任务", to: { name: "tasks" } },
      {
        label: matchedTitle ? clipTitle(matchedTitle, 20) : "任务详情",
        fullTitle: matchedTitle || undefined,
        to: { name: "task-detail", params: { taskId } },
      },
      { label: "PRISMA 筛选" },
    ];
  }
  return ROUTE_CRUMBS[name] ?? [{ label: "工作台" }];
});
</script>

<template>
  <!-- 全宽悬浮水晶顶栏（直接从 VeriPaper 棱镜徽标起头，严禁假窗口三色圆点） -->
  <header
    class="vp-glass-navbar sticky top-3 z-20 mx-4 mt-3 flex h-12 shrink-0 items-center justify-between gap-3 rounded-2xl px-4 sm:px-5"
  >
    <div class="flex min-w-0 items-center gap-2.5">
      <button
        v-if="props.showMobileTrigger"
        type="button"
        data-test="nav-mobile-trigger"
        aria-label="打开导航"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground md:hidden"
        @click="emit('openMobile')"
      >
        <PanelLeftOpen :size="15" aria-hidden="true" />
      </button>

      <RouterLink
        :to="{ name: 'tasks' }"
        class="inline-flex shrink-0 items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <VeriPaperPrismLogo :size="24" />
        <span class="hidden text-[14px] font-bold tracking-tight text-foreground sm:inline">
          VeriPaper
        </span>
      </RouterLink>

      <span class="hidden h-4 w-px bg-border/80 sm:inline-block" aria-hidden="true" />

      <nav aria-label="面包屑" class="flex min-w-0 items-center gap-1.5 text-xs">
        <span class="hidden shrink-0 text-muted-foreground sm:inline">工作台</span>
        <template v-for="(crumb, index) in crumbs" :key="`${crumb.label}-${index}`">
          <span
            aria-hidden="true"
            class="shrink-0 text-muted-foreground/55"
            :class="index === 0 ? 'hidden sm:inline-block' : ''"
          >
            /
          </span>
          <RouterLink
            v-if="crumb.to && index < crumbs.length - 1"
            :to="crumb.to"
            :title="crumb.fullTitle"
            class="truncate rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
          >
            {{ crumb.label }}
          </RouterLink>
          <span
            v-else
            :title="crumb.fullTitle"
            class="truncate px-1 py-0.5 font-semibold text-foreground"
          >
            {{ crumb.label }}
          </span>
        </template>
      </nav>

      <RouterLink
        v-if="activeTaskCount > 0"
        :to="{ name: 'tasks', query: { filter: 'active' } }"
        data-test="topbar-live-tasks"
        class="vp-state-verified hidden shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums transition-opacity hover:opacity-90 lg:inline-flex"
      >
        <span class="size-1.5 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.85)]" aria-hidden="true" />
        <span>{{ activeTaskCount }} 项运行中</span>
      </RouterLink>
      <span
        v-else
        data-test="topbar-live-tasks"
        class="hidden shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground lg:inline-flex"
      >
        <span class="size-1.5 rounded-full bg-slate-400 dark:bg-slate-500" aria-hidden="true" />
        <span>队列就绪</span>
      </span>
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <!-- 顶栏右侧 5 枚零重复随手辅助工具胶囊（与左侧 6 大核心模块 0 重叠） -->
      <nav aria-label="快捷工具" class="hidden items-center gap-1 lg:flex xl:gap-1.5">
        <RouterLink
          v-for="tool in QUICK_TOOL_LINKS"
          :key="tool.name"
          :to="{ name: tool.name }"
          :data-test="`topbar-nav-${tool.name}`"
          class="inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] whitespace-nowrap transition-colors xl:px-3"
          :class="
            currentRouteName === tool.name
              ? 'border-slate-300/90 bg-white font-semibold text-slate-900 shadow-xs dark:border-white/25 dark:bg-white/16 dark:text-white'
              : 'border-slate-200/80 bg-white/75 font-medium text-slate-700 hover:bg-white hover:text-slate-950 dark:border-white/12 dark:bg-white/[0.05] dark:text-slate-200 dark:hover:bg-white/[0.10]'
          "
        >
          <component
            :is="tool.icon"
            :size="14"
            :stroke-width="1.75"
            class="shrink-0 text-slate-600 dark:text-slate-300"
            aria-hidden="true"
          />
          <span>{{ tool.label }}</span>
        </RouterLink>
      </nav>

      <!-- RECHECK-B2：保留两态快速切换守卫 AppLayout.test.ts -->
      <button
        type="button"
        data-test="theme-toggle"
        :aria-label="toggleTitle"
        :title="toggleTitle"
        class="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        @click="toggleTheme"
      >
        <AnimatePresence mode="wait" :initial="false">
          <Motion
            v-if="isDark"
            key="sun"
            as="span"
            class="inline-flex items-center justify-center"
            :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
          >
            <Sun :size="15" aria-hidden="true" />
          </Motion>
          <Motion
            v-else
            key="moon"
            as="span"
            class="inline-flex items-center justify-center"
            :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
          >
            <Moon :size="15" aria-hidden="true" />
          </Motion>
        </AnimatePresence>
      </button>

      <!-- 银白冰晶双环质感头像徽章 + 右上 7px 在线蓝点 + 共享账户气泡 -->
      <div ref="accountMenuWrapRef" class="relative shrink-0">
        <button
          type="button"
          data-test="topbar-account-trigger"
          :aria-expanded="accountMenuOpen"
          aria-haspopup="menu"
          aria-label="账号设置与菜单"
          title="账号设置、套餐与密钥管理"
          class="relative inline-flex size-8 items-center justify-center rounded-full border border-white/90 bg-gradient-to-br from-slate-100 via-white to-slate-200/90 text-[11.5px] font-bold text-slate-700 shadow-[0_2px_8px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-slate-300/60 transition-transform hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:border-white/25 dark:from-slate-700 dark:via-slate-800 dark:to-slate-900 dark:text-slate-100 dark:shadow-[0_2px_10px_rgba(2,6,23,0.45),inset_0_1px_0_rgba(255,255,255,0.22)] dark:ring-white/15"
          @click="toggleAccountMenu"
        >
          <span>{{ avatarInitial }}</span>
          <span
            class="absolute -top-0.5 -right-0.5 size-[7px] rounded-full bg-sky-500 ring-2 ring-white dark:bg-sky-400 dark:ring-slate-900"
            aria-hidden="true"
          />
        </button>

        <div
          v-if="accountMenuOpen"
          data-test="topbar-account-popover"
          role="menu"
          aria-label="账号操作"
          class="vp-glass-tray vp-command-hub-surface absolute top-11 right-0 z-40 w-56 rounded-[18px] p-2.5 shadow-xl"
        >
          <AccountPopoverMenu
            :username="authStore?.user?.username ?? '未登录'"
            :email="authStore?.user?.email ?? ''"
            :is-admin="authStore?.user?.role === 'admin'"
            test-prefix="topbar"
            @close="closeAccountMenu"
            @open-feedback="emit('openFeedback')"
            @logout="emit('logout')"
          />
        </div>
      </div>
    </div>
  </header>
</template>
