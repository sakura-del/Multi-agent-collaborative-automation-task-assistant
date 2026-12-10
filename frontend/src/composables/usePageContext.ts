import { getActivePinia } from "pinia";
import { computed, inject, type ComputedRef } from "vue";
import { routeLocationKey } from "vue-router";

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

export const DEFAULT_CHAT_SEED_PROMPTS: ChatSeedPrompt[] = [
  { label: "综述 RAG 质量评估方法", action: "submit" },
  { label: "我的套餐还剩几篇？", action: "submit" },
  { label: "导入这篇 BibTeX", action: "prefill" },
];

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
        const title = snap.title?.trim() || "当前任务";
        const shortTitle = truncateTitle(title);
        const tab = typeof route?.query?.tab === "string" ? route.query.tab : "plan";
        const statusLabel = taskStatusLabel(snap.status);
        const seedPrompts: ChatSeedPrompt[] =
          snap.status === "failed" || snap.status === "waiting_human"
            ? [
                { label: "分析当前任务卡住或失败的原因", action: "submit" },
                { label: "帮我检查该如何重试或调整检索词", action: "submit" },
                { label: "查一下我本月还剩多少额度", action: "submit" },
              ]
            : snap.status === "completed"
              ? [
                  { label: "总结这篇综述的核心局限与研究空白", action: "submit" },
                  { label: "基于当前结果可以延伸什么开题方向？", action: "submit" },
                  { label: "列出综述中最关键的几篇支撑文献", action: "submit" },
                ]
              : [
                  { label: "解释当前任务规划的检索与写作步骤", action: "submit" },
                  { label: "如何调整才能提高本次综述证据强度？", action: "submit" },
                  { label: "总结当前任务的推进状态", action: "submit" },
                ];

        return {
          key: `task:${snap.task_id}`,
          badgeLabel: `当前任务：${shortTitle}`,
          promptPrefix: `[页面上下文：当前正在查看任务「${title}」（task_id=${snap.task_id}，状态：${statusLabel}，页签：${tab}）]`,
          seedPrompts,
        };
      }
    }

    if (routeName === "knowledge") {
      const docCount = piniaReady ? useKnowledgeStore().documents.length : 0;
      return {
        key: "page:knowledge",
        badgeLabel: docCount > 0 ? `当前页面：知识库（${docCount} 篇）` : "当前页面：知识库",
        promptPrefix: `[页面上下文：用户正在浏览文献知识库，当前共有 ${docCount} 篇文档]`,
        seedPrompts: [
          { label: "帮我检索知识库里最核心的几篇文献", action: "submit" },
          { label: "如何基于知识库文档快速生成一份综述？", action: "submit" },
          { label: "我的套餐还剩几篇？", action: "submit" },
        ],
      };
    }

    if (routeName === "manuscript-review") {
      return {
        key: "page:manuscript-review",
        badgeLabel: "当前页面：草稿预审",
        promptPrefix: "[页面上下文：用户正在草稿预审工作台核查论文引文与论证强度]",
        seedPrompts: [
          { label: "常见「弱支持/无法核验」引文该怎么补救？", action: "submit" },
          { label: "综述提交前需要重点检查哪几项合规指标？", action: "submit" },
          { label: "导入这篇 BibTeX", action: "prefill" },
        ],
      };
    }

    return null;
  });
}
