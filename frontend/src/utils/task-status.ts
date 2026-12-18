import type { TaskStatus } from "@/api/types";
import { getCurrentLocale, isEnglishLocale } from "@/i18n";

// 任务状态 → 粗略进度（列表页展示用；精确进度来自子任务快照）
const PROGRESS: Record<TaskStatus, number> = {
  created: 5,
  planning: 15,
  waiting_approval: 25,
  running: 55,
  retrying: 55,
  paused: 55,
  reviewing: 85,
  waiting_human: 60,
  completed: 100,
  failed: 100,
  cancelled: 100,
};

export function taskProgress(status: TaskStatus): number {
  return PROGRESS[status] ?? 0;
}

/** 是否处于终态（用于列表筛选/操作禁用） */
export function isTerminal(status: TaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/**
 * 是否「终态但未成功」（执行失败 / 已终止）。
 *
 * 与后端 `STATUS_GROUPS["ended"]` 一一对应：这四个分组覆盖全部状态，
 * 所以「全部」永远等于「待我处理 + 进行中 + 已完成 + 失败/取消」。
 * 少了它，失败与取消的任务会只出现在总数里，用户找不到（Issue #188）。
 */
export function isEnded(status: TaskStatus): boolean {
  return status === "failed" || status === "cancelled";
}

/**
 * 是否「需要我行动」。
 *
 * 三个状态真正卡在用户这边（与后端 `STATUS_GROUPS["needs_me"]` 与 `TaskStatusIcon` 一致）：
 * - `waiting_approval`：规划生成完毕，等用户确认才能执行；
 * - `waiting_human`：校验失败转人工，等用户介入；
 * - `paused`：已暂停，等用户手动恢复或终止（系统不会自行推进）。
 *
 * 其余状态都是系统自己推进或已终结。任务列表的「待我处理」汇总就基于它——
 * 这是列表里**唯一**需要用户行动的信息，必须比其它计数更醒目。
 */
export function needsUserAction(status: TaskStatus): boolean {
  return (
    status === "waiting_approval" ||
    status === "waiting_human" ||
    status === "paused"
  );
}

/** 是否「进行中」（系统正在推进，用户无需操作） */
export function isActive(status: TaskStatus): boolean {
  return !isTerminal(status) && !needsUserAction(status);
}

/**
 * 是否允许「确认规划」。
 *
 * 只有 `waiting_approval` 能确认：后端 `approve_plan` 硬校验状态，
 * 其它状态一律 422（Issue #23 实测：执行失败转 waiting_human 后，
 * 旧规划仍留在快照里，面板照常渲染，用户点确认必然失败）。
 *
 * `waiting_human` 有两种来源，必须靠「plan 是否存在」区分：
 * - 规划从未成功（无 plan）→ 只能「重新生成」；
 * - 执行中节点失败（plan 已确认过）→ 只能去执行页重试节点。
 * 所以本函数只管状态，plan 的有无由组件层判断。
 */
export function canApprovePlan(status: TaskStatus): boolean {
  return status === "waiting_approval";
}

/**
 * 把任务标题拆成「主标题 + 次级标记」。
 *
 * ## 为什么需要
 *
 * 实测任务列表 20 行里 19 行标题几乎一样：
 * `检索增强生成评估方法综述（Issue #6 复验 #3）`。括号里的标记是**唯一**的区分依据，
 * 却和主题同样权重，视觉上是一堵同质化的墙。
 *
 * 拆开后主行只留主题，标记降到次级灰字 —— 信息一条不少，但层级清楚了。
 *
 * ## 只拆最外层括号
 *
 * `综述（第一轮（含附录））` → main=`综述`, meta=`第一轮（含附录）`。
 * 用括号深度计数而不是正则，嵌套时不会把主题切碎。
 * 全角 `（）` 与半角 `()` 都识别（中文标题里两种都常见）。
 */
export function splitTaskTitle(title: string): { main: string; meta: string | null } {
  const text = (title ?? "").trim();
  if (!text) {
    return { main: "", meta: null };
  }

  // 从末尾找闭合括号，再按深度找配对的开启括号
  const closing = text[text.length - 1];
  const pairs: Record<string, string> = { "）": "（", ")": "(" };
  const opening = pairs[closing];
  if (!opening) {
    return { main: text, meta: null };
  }

  let depth = 0;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index];
    if (char === closing) {
      depth += 1;
    } else if (char === opening) {
      depth -= 1;
      if (depth === 0) {
        // 只有「括号在标题末尾」才算标记；`摘要（草稿）补充` 这种不动
        if (index === 0) {
          return { main: text, meta: null };
        }
        const main = text.slice(0, index).trim();
        const meta = text.slice(index + 1, -1).trim();
        if (!main || !meta) {
          return { main: text, meta: null };
        }
        return { main, meta };
      }
    }
  }
  return { main: text, meta: null };
}

/** ISO 时间 → 本地可读文本；空值返回占位符 */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  return getCurrentLocale() === "en"
    ? parsed.toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : parsed.toLocaleString("zh-CN", { hour12: false });
}

/* i18n-ignore-start */
const TASK_STATUS_LABELS_ZH: Record<string, string> = {
  created: "已创建",
  planning: "规划中",
  waiting_approval: "待确认规划",
  running: "执行中",
  retrying: "重试中",
  paused: "已暂停",
  reviewing: "复盘中",
  waiting_human: "待人工介入",
  completed: "已完成",
  failed: "执行失败",
  cancelled: "已终止",
};
/* i18n-ignore-end */

const TASK_STATUS_LABELS_EN: Record<string, string> = {
  created: "Created",
  planning: "Planning",
  waiting_approval: "Awaiting Approval",
  running: "Running",
  retrying: "Retrying",
  paused: "Paused",
  reviewing: "Reviewing",
  waiting_human: "Needs Attention",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** 全站统一任务状态标签（随界面语言动态切换） */
export const TASK_STATUS_LABELS: Record<string, string> = new Proxy(TASK_STATUS_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? TASK_STATUS_LABELS_EN : TASK_STATUS_LABELS_ZH)[prop];
  },
});

/** 获取任务状态的展示标签；未知状态安全回退原值 */
export function taskStatusLabel(status: string): string {
  return (isEnglishLocale() ? TASK_STATUS_LABELS_EN : TASK_STATUS_LABELS_ZH)[status] ?? status;
}
