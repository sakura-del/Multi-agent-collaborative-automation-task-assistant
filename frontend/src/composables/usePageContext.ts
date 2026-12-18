import { getActivePinia } from "pinia";
import { computed, inject, type ComputedRef } from "vue";
import { routeLocationKey } from "vue-router";

import { t } from "@/i18n";
import { useKnowledgeStore } from "@/stores/knowledge";
import { useTaskStore } from "@/stores/tasks";
import { taskStatusLabel } from "@/utils/task-status";

export interface ChatSeedPrompt {
  label: string;
  action: "submit" | "prefill";
}

export interface PageContextSummary {
  key: string;
  badgeLabel: string;
  promptPrefix: string;
  seedPrompts: ChatSeedPrompt[];
}

/** 按当前界面语言动态返回默认会话引导提示词，避免模块加载期固化静态文案。 */
export function getDefaultChatSeedPrompts(): ChatSeedPrompt[] {
  return [
    { label: t("common.chat.pageContext.defaultSeeds.ragEval"), action: "submit" },
    { label: t("common.chat.pageContext.defaultSeeds.quota"), action: "submit" },
    { label: t("common.chat.pageContext.defaultSeeds.importBib"), action: "prefill" },
  ];
}

function truncateTitle(raw: string, maxLen = 24): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/**
 * 感知当前页面与核心实体状态，为 AI 助手提供场景化推荐语与可开关上下文胶囊（#147 #1）。
 */
export function usePageContext(): ComputedRef<PageContextSummary | null> {
  const route = inject(routeLocationKey, null);

  return computed<PageContextSummary | null>(() => {
    const routeName = typeof route?.name === "string" ? route.name : "";
    const piniaReady = Boolean(getActivePinia());

    if (routeName === "task-detail" && piniaReady) {
      const taskStore = useTaskStore();
      const snap = taskStore.snapshot;
      if (snap) {
        const title = snap.title?.trim() || t("common.chat.pageContext.currentTaskFallback");
        const shortTitle = truncateTitle(title);
        const tab = typeof route?.query?.tab === "string" ? route.query.tab : "plan";
        const statusLabel = taskStatusLabel(snap.status);
        const seedPrompts: ChatSeedPrompt[] =
          snap.status === "failed" || snap.status === "waiting_human"
            ? [
                { label: t("common.chat.pageContext.taskSeedsFailed.whyBlocked"), action: "submit" },
                { label: t("common.chat.pageContext.taskSeedsFailed.howRetry"), action: "submit" },
                { label: t("common.chat.pageContext.taskSeedsFailed.checkQuota"), action: "submit" },
              ]
            : snap.status === "completed"
              ? [
                  {
                    label: t("common.chat.pageContext.taskSeedsCompleted.limitations"),
                    action: "submit",
                  },
                  {
                    label: t("common.chat.pageContext.taskSeedsCompleted.nextDirections"),
                    action: "submit",
                  },
                  { label: t("common.chat.pageContext.taskSeedsCompleted.keyRefs"), action: "submit" },
                ]
              : [
                  {
                    label: t("common.chat.pageContext.taskSeedsActive.explainPlan"),
                    action: "submit",
                  },
                  {
                    label: t("common.chat.pageContext.taskSeedsActive.improveEvidence"),
                    action: "submit",
                  },
                  {
                    label: t("common.chat.pageContext.taskSeedsActive.summarizeProgress"),
                    action: "submit",
                  },
                ];

        return {
          key: `task:${snap.task_id}`,
          badgeLabel: t("common.chat.pageContext.taskBadge", { title: shortTitle }),
          promptPrefix: t("common.chat.pageContext.taskPrefix", {
            title,
            taskId: snap.task_id,
            status: statusLabel,
            tab,
          }),
          seedPrompts,
        };
      }
    }

    if (routeName === "knowledge") {
      const docCount = piniaReady ? useKnowledgeStore().documents.length : 0;
      return {
        key: "page:knowledge",
        badgeLabel:
          docCount > 0
            ? t("common.chat.pageContext.knowledgeBadgeWithCount", { count: docCount })
            : t("common.chat.pageContext.knowledgeBadge"),
        promptPrefix: t("common.chat.pageContext.knowledgePrefix", { count: docCount }),
        seedPrompts: [
          { label: t("common.chat.pageContext.knowledgeSeeds.findCore"), action: "submit" },
          { label: t("common.chat.pageContext.knowledgeSeeds.quickReview"), action: "submit" },
          { label: t("common.chat.pageContext.knowledgeSeeds.quota"), action: "submit" },
        ],
      };
    }

    if (routeName === "manuscript-review") {
      return {
        key: "page:manuscript-review",
        badgeLabel: t("common.chat.pageContext.reviewBadge"),
        promptPrefix: t("common.chat.pageContext.reviewPrefix"),
        seedPrompts: [
          { label: t("common.chat.pageContext.reviewSeeds.fixWeak"), action: "submit" },
          { label: t("common.chat.pageContext.reviewSeeds.compliance"), action: "submit" },
          { label: t("common.chat.pageContext.reviewSeeds.importBib"), action: "prefill" },
        ],
      };
    }

    return null;
  });
}
