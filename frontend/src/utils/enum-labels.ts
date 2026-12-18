import { isEnglishLocale } from "@/i18n";

/**
 * 英文枚举 → 界面展示文案（Issue #78 #6 + i18n 双语支持）。
 *
 * - 默认返回中文，英文模式下动态返回对应英文学术表达；
 * - 未知值一律回退原值。
 */

/* i18n-ignore-start */
const CSL_NUMBERING_LABELS_ZH: Record<string, string> = {
  "citation-number": "顺序编码",
  none: "无编号",
};
/* i18n-ignore-end */
const CSL_NUMBERING_LABELS_EN: Record<string, string> = {
  "citation-number": "Numeric",
  none: "Unnumbered",
};
export const CSL_NUMBERING_LABELS: Record<string, string> = new Proxy(CSL_NUMBERING_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? CSL_NUMBERING_LABELS_EN : CSL_NUMBERING_LABELS_ZH)[prop];
  },
});

/* i18n-ignore-start */
const CSL_ORDERING_LABELS_ZH: Record<string, string> = {
  "citation-order": "按引用顺序",
  "author-date": "著者-出版年",
};
/* i18n-ignore-end */
const CSL_ORDERING_LABELS_EN: Record<string, string> = {
  "citation-order": "Citation order",
  "author-date": "Author-date",
};
export const CSL_ORDERING_LABELS: Record<string, string> = new Proxy(CSL_ORDERING_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? CSL_ORDERING_LABELS_EN : CSL_ORDERING_LABELS_ZH)[prop];
  },
});

/* i18n-ignore-start */
const LOCALE_LABELS_ZH: Record<string, string> = {
  "zh-CN": "中文",
  "en-US": "英文（美国）",
  "en-GB": "英文（英国）",
};
/* i18n-ignore-end */
const LOCALE_LABELS_EN: Record<string, string> = {
  "zh-CN": "Chinese (zh-CN)",
  "en-US": "English (US)",
  "en-GB": "English (UK)",
};
export const LOCALE_LABELS: Record<string, string> = new Proxy(LOCALE_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? LOCALE_LABELS_EN : LOCALE_LABELS_ZH)[prop];
  },
});

/** CSL 文献类型（`CslItem.type`）→ 展示文案。 */
/* i18n-ignore-start */
const CSL_TYPE_LABELS_ZH: Record<string, string> = {
  article: "期刊论文",
  "article-journal": "期刊论文",
  "article-magazine": "期刊论文",
  "article-newspaper": "报纸文章",
  "paper-conference": "会议论文",
  "article-conference": "会议论文",
  thesis: "学位论文",
  book: "专著",
  "book-section": "图书章节",
  chapter: "图书章节",
  report: "报告",
  speech: "报告",
  patent: "专利",
  standard: "标准",
  manuscript: "预印本",
  webpage: "网页",
  "post-weblog": "网页",
  dataset: "数据集",
};
/* i18n-ignore-end */
const CSL_TYPE_LABELS_EN: Record<string, string> = {
  article: "Journal Article",
  "article-journal": "Journal Article",
  "article-magazine": "Magazine Article",
  "article-newspaper": "Newspaper Article",
  "paper-conference": "Conference Paper",
  "article-conference": "Conference Paper",
  thesis: "Thesis",
  book: "Book",
  "book-section": "Book Section",
  chapter: "Book Chapter",
  report: "Report",
  speech: "Presentation",
  patent: "Patent",
  standard: "Standard",
  manuscript: "Preprint",
  webpage: "Web Page",
  "post-weblog": "Web Article",
  dataset: "Dataset",
};
export const CSL_TYPE_LABELS: Record<string, string> = new Proxy(CSL_TYPE_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? CSL_TYPE_LABELS_EN : CSL_TYPE_LABELS_ZH)[prop];
  },
});

/** 站内反馈分类（Issue #8）→ 展示文案。 */
/* i18n-ignore-start */
const FEEDBACK_CATEGORY_LABELS_ZH: Record<string, string> = {
  bug: "缺陷反馈",
  feature: "功能建议",
  ux: "体验优化",
  other: "其他",
};
/* i18n-ignore-end */
const FEEDBACK_CATEGORY_LABELS_EN: Record<string, string> = {
  bug: "Bug Report",
  feature: "Feature Request",
  ux: "UX Polish",
  other: "Other",
};
export const FEEDBACK_CATEGORY_LABELS: Record<string, string> = new Proxy(
  FEEDBACK_CATEGORY_LABELS_ZH,
  {
    get(_, prop: string) {
      return (isEnglishLocale() ? FEEDBACK_CATEGORY_LABELS_EN : FEEDBACK_CATEGORY_LABELS_ZH)[prop];
    },
  },
);

/** 任务事件类型（`TaskEvent.event_type`）→ 展示文案，覆盖 TaskLog 与任务详情时间线。 */
/* i18n-ignore-start */
const TASK_EVENT_LABELS_ZH: Record<string, string> = {
  task_created: "任务创建",
  plan_ready: "规划就绪",
  plan_progress: "规划进度",
  plan_approved: "规划已确认",
  task_status: "任务状态变更",
  task_waiting_human: "等待人工介入",
  task_completed: "任务完成",
  task_failed: "任务失败",
  task_cancelled: "任务已终止",
  subtask_state_transition: "子任务状态流转",
  subtask_status: "子任务状态",
  subtask_started: "子任务开始",
  subtask_completed: "子任务完成",
  subtask_failed: "子任务失败",
  node_status: "节点状态",
  node_completed: "节点完成",
  node_failed: "节点失败",
  stage_progress: "阶段进度",
  ready: "已就绪",
};
/* i18n-ignore-end */
const TASK_EVENT_LABELS_EN: Record<string, string> = {
  task_created: "Task Created",
  plan_ready: "Plan Ready",
  plan_progress: "Planning Progress",
  plan_approved: "Plan Approved",
  task_status: "Task Status Changed",
  task_waiting_human: "Awaiting Intervention",
  task_completed: "Task Completed",
  task_failed: "Task Failed",
  task_cancelled: "Task Cancelled",
  subtask_state_transition: "Subtask Transition",
  subtask_status: "Subtask Status",
  subtask_started: "Subtask Started",
  subtask_completed: "Subtask Completed",
  subtask_failed: "Subtask Failed",
  node_status: "Node Status",
  node_completed: "Node Completed",
  node_failed: "Node Failed",
  stage_progress: "Stage Progress",
  ready: "Ready",
};
export const TASK_EVENT_LABELS: Record<string, string> = new Proxy(TASK_EVENT_LABELS_ZH, {
  get(_, prop: string) {
    return (isEnglishLocale() ? TASK_EVENT_LABELS_EN : TASK_EVENT_LABELS_ZH)[prop];
  },
});

/** 取映射文案；空值显示占位符，未知值保留原值便于发现遗漏。 */
export function enumLabel(
  labels: Record<string, string>,
  value: string | null | undefined,
  empty = "—"
): string {
  if (!value) return empty;
  return labels[value] ?? value;
}
