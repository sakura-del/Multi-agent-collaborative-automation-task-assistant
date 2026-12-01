/**
 * 英文枚举 → 中文文案（Issue #78 #6）。
 *
 * 为什么集中在一个文件：
 * - CSL 编号/排序/locale、文献类型、反馈分类、任务事件类型在多个页面重复出现；
 * - 各页面各写一份映射必然漂移（一处改中文、另一处继续露英文）；
 * - 后端契约里这些字段仍是英文值（不改后端），只在展示层翻译。
 *
 * 未知值一律回退原值（不要吞成空串：未知枚举比英文更值得被看见）。
 */

export const CSL_NUMBERING_LABELS: Record<string, string> = {
  "citation-number": "顺序编码",
  none: "无编号",
};

export const CSL_ORDERING_LABELS: Record<string, string> = {
  "citation-order": "按引用顺序",
  "author-date": "著者-出版年",
};

export const LOCALE_LABELS: Record<string, string> = {
  "zh-CN": "中文",
  "en-US": "英文（美国）",
  "en-GB": "英文（英国）",
};

/** CSL 文献类型（`CslItem.type`）→ 中文。 */
export const CSL_TYPE_LABELS: Record<string, string> = {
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

/** 站内反馈分类（Issue #8）→ 中文。 */
export const FEEDBACK_CATEGORY_LABELS: Record<string, string> = {
  bug: "缺陷反馈",
  feature: "功能建议",
  ux: "体验优化",
  other: "其他",
};

/** 任务事件类型（`TaskEvent.event_type`）→ 中文，覆盖 TaskLog 与任务详情时间线。 */
export const TASK_EVENT_LABELS: Record<string, string> = {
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

/** 取映射文案；空值显示占位符，未知值保留原值便于发现遗漏。 */
export function enumLabel(
  labels: Record<string, string>,
  value: string | null | undefined,
  empty = "—"
): string {
  if (!value) return empty;
  return labels[value] ?? value;
}
