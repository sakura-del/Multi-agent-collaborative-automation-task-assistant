<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { getActivePinia } from "pinia";
import { ArrowLeft, PanelLeftOpen, Search } from "lucide-vue-next";

import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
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
  (event: "openCommand"): void;
}>();

const { t } = useI18n();
const route = useRoute();
const taskStore = getActivePinia() ? useTaskStore() : null;

interface BackTarget {
  label: string;
  to: { name: string; params?: Record<string, string> };
  currentTitle?: string;
}

function clipTitle(raw: string, max = 32): string {
  const clean = raw.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * 仿 Gemini 无框隐形顶栏返航规则：
 * - 一级主视图（任务/知识库/草稿预审/设置等）左上角保持干净留白；
 * - 仅在二级子页面（任务详情、PRISMA 筛选、抽取表、工作区详情、BYOK 看板、账号验证）出现精简返回入口。
 */
const backTarget = computed<BackTarget | null>(() => {
  const name = String(route.name ?? "tasks");
  const taskId = typeof route.params.taskId === "string" ? route.params.taskId : "";
  const snap = taskStore?.snapshot;
  const matchedTitle = taskId && snap?.task_id === taskId && snap.title ? snap.title : "";

  if (name === "task-detail") {
    return {
      label: t("common.nav.topbar.backToTasks"),
      to: { name: "tasks" },
      currentTitle: matchedTitle ? clipTitle(matchedTitle) : undefined,
    };
  }
  if (name === "task-screening") {
    return taskId
      ? {
          label: t("common.nav.topbar.backToTaskDetail"),
          to: { name: "task-detail", params: { taskId } },
          currentTitle: t("common.nav.topbar.prismaScreening"),
        }
      : {
          label: t("common.nav.topbar.backToTasks"),
          to: { name: "tasks" },
          currentTitle: t("common.nav.topbar.prismaScreening"),
        };
  }
  if (name === "extractions") {
    return {
      label: t("common.nav.topbar.backToKnowledge"),
      to: { name: "knowledge" },
      currentTitle: t("common.nav.topbar.extractions"),
    };
  }
  if (name === "workspace-detail") {
    return {
      label: t("common.nav.topbar.backToWorkspaces"),
      to: { name: "workspaces" },
      currentTitle: t("common.nav.topbar.workspaceDetail"),
    };
  }
  if (name === "admin-byok") {
    return {
      label: t("common.nav.topbar.backToAdmin"),
      to: { name: "admin-console" },
      currentTitle: t("common.nav.topbar.adminByok"),
    };
  }
  if (name === "account-verify") {
    return {
      label: t("common.nav.topbar.backToAccount"),
      to: { name: "account-settings" },
      currentTitle: t("common.nav.topbar.emailVerify"),
    };
  }
  return null;
});
</script>

<template>
  <header
    data-test="app-topbar"
    class="sticky top-0 z-20 h-12 shrink-0 items-center justify-between gap-3 bg-background/80 px-4 backdrop-blur-sm md:px-6"
    :class="backTarget ? 'flex' : 'flex md:hidden'"
  >
    <div class="flex min-w-0 items-center gap-2">
      <button
        v-if="props.showMobileTrigger"
        type="button"
        data-test="nav-mobile-trigger"
        :aria-label="t('common.nav.sidebar.openNavTrigger')"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
        @click="emit('openMobile')"
      >
        <PanelLeftOpen :size="16" aria-hidden="true" />
      </button>

      <nav
        v-if="backTarget"
        :aria-label="t('common.nav.topbar.backNavAria')"
        class="flex min-w-0 items-center gap-2 text-xs"
      >
        <RouterLink
          :to="backTarget.to"
          data-test="topbar-back"
          class="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft :size="14" aria-hidden="true" />
          <span>{{ backTarget.label }}</span>
        </RouterLink>
        <span
          v-if="backTarget.currentTitle"
          class="hidden truncate text-muted-foreground/70 sm:inline"
          :title="backTarget.currentTitle"
        >
          / {{ backTarget.currentTitle }}
        </span>
      </nav>
    </div>

    <div class="flex shrink-0 items-center gap-1 md:hidden">
      <button
        type="button"
        data-test="mobile-topbar-command"
        :aria-label="t('common.nav.sidebar.openCommand')"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="emit('openCommand')"
      >
        <Search :size="16" aria-hidden="true" />
      </button>

      <!-- 移动端沿用无边框纯图标语言切换与开关灯主题切换菜单 -->
      <LocaleSwitcher test-prefix="topbar-locale" variant="icon" placement="bottom-end" />
      <ThemeModeMenu test-prefix="mobile-theme-mode" variant="icon" placement="bottom-end" />
    </div>
  </header>
</template>
