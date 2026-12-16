<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { getActivePinia } from "pinia";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import { ChevronRight, Command, Moon, PanelLeftOpen, Sun } from "lucide-vue-next";

import { useTheme } from "@/composables/useTheme";
import { DURATION, EASE_OUT } from "@/lib/ease";
import { useTaskStore } from "@/stores/tasks";
import { formatShortcut } from "@/utils/platform";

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
  (event: "openCommand"): void;
}>();

const route = useRoute();
const reduced = useReducedMotion();
const taskStore = getActivePinia() ? useTaskStore() : null;
// Issue #78 #5：只保留一个主题入口（两态快捷切换），删除重复的「主题模式」下拉。
const { mode, isDark, toggleTheme } = useTheme();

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
  tasks: [{ label: "研究任务" }],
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
  <header
    class="sticky top-0 z-20 flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-sm md:px-6"
  >
    <div class="flex min-w-0 items-center gap-2">
      <button
        v-if="props.showMobileTrigger"
        type="button"
        data-test="nav-mobile-trigger"
        aria-label="打开导航"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
        @click="emit('openMobile')"
      >
        <PanelLeftOpen :size="15" aria-hidden="true" />
      </button>

      <nav aria-label="面包屑" class="flex min-w-0 items-center gap-1 text-xs">
        <RouterLink
          :to="{ name: 'tasks' }"
          class="hidden shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline-block"
        >
          VeriPaper
        </RouterLink>
        <template v-for="(crumb, index) in crumbs" :key="`${crumb.label}-${index}`">
          <ChevronRight
            :size="12"
            aria-hidden="true"
            class="shrink-0 text-muted-foreground/60"
            :class="index === 0 ? 'hidden sm:inline-block' : ''"
          />
          <RouterLink
            v-if="crumb.to && index < crumbs.length - 1"
            :to="crumb.to"
            :title="crumb.fullTitle"
            class="truncate rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {{ crumb.label }}
          </RouterLink>
          <span
            v-else
            :title="crumb.fullTitle"
            class="truncate px-1.5 py-0.5 font-medium text-foreground"
          >
            {{ crumb.label }}
          </span>
        </template>
      </nav>
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-test="open-command-palette"
        aria-label="打开命令面板"
        class="inline-flex h-7 items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        @click="emit('openCommand')"
      >
        <Command :size="12" aria-hidden="true" />
        <span class="hidden sm:inline">命令</span>
        <kbd class="hidden rounded border border-border bg-background px-1 font-mono text-[10px] text-muted-foreground sm:inline">
          {{ formatShortcut("K") }}
        </kbd>
      </button>

      <!-- RECHECK-B2：保留两态快速切换守卫 AppLayout.test.ts:231-238 -->
      <button
        type="button"
        data-test="theme-toggle"
        :aria-label="toggleTitle"
        :title="toggleTitle"
        class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
            <Sun :size="14" aria-hidden="true" />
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
            <Moon :size="14" aria-hidden="true" />
          </Motion>
        </AnimatePresence>
      </button>

    </div>
  </header>
</template>
