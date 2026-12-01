import { describe, expect, it } from "vitest";

import {
  CSL_NUMBERING_LABELS,
  CSL_ORDERING_LABELS,
  CSL_TYPE_LABELS,
  FEEDBACK_CATEGORY_LABELS,
  LOCALE_LABELS,
  TASK_EVENT_LABELS,
  enumLabel,
} from "./enum-labels";

/**
 * Issue #78 #6：页面上不再出现 `citation-number` / `article-journal` /
 * `bug` / `ready` 这类后端枚举原文。这里锁住「常用值有中文」，
 * 同时保证未知值保留原值（不吞成空串，方便发现漏译）。
 */
describe("enum-labels", () => {
  it("CSL 编号/排序/locale 有中文文案", () => {
    expect(enumLabel(CSL_NUMBERING_LABELS, "citation-number")).toBe("顺序编码");
    expect(enumLabel(CSL_NUMBERING_LABELS, "none")).toBe("无编号");
    expect(enumLabel(CSL_ORDERING_LABELS, "citation-order")).toBe("按引用顺序");
    expect(enumLabel(CSL_ORDERING_LABELS, "author-date")).toBe("著者-出版年");
    expect(enumLabel(LOCALE_LABELS, "zh-CN")).toBe("中文");
    expect(enumLabel(LOCALE_LABELS, "en-US")).toBe("英文（美国）");
  });

  it("文献类型与反馈分类不露英文枚举", () => {
    expect(enumLabel(CSL_TYPE_LABELS, "article-journal")).toBe("期刊论文");
    expect(enumLabel(CSL_TYPE_LABELS, "paper-conference")).toBe("会议论文");
    expect(enumLabel(FEEDBACK_CATEGORY_LABELS, "bug")).toBe("缺陷反馈");
    expect(enumLabel(FEEDBACK_CATEGORY_LABELS, "ux")).toBe("体验优化");
  });

  it("任务事件覆盖状态流转类事件", () => {
    expect(enumLabel(TASK_EVENT_LABELS, "task_status")).toBe("任务状态变更");
    expect(enumLabel(TASK_EVENT_LABELS, "plan_approved")).toBe("规划已确认");
    expect(enumLabel(TASK_EVENT_LABELS, "node_status")).toBe("节点状态");
    expect(enumLabel(TASK_EVENT_LABELS, "ready")).toBe("已就绪");
  });

  it("空值显示占位符，未知值保留原值", () => {
    expect(enumLabel(CSL_TYPE_LABELS, null)).toBe("—");
    expect(enumLabel(CSL_TYPE_LABELS, "")).toBe("—");
    expect(enumLabel(CSL_TYPE_LABELS, "some-new-type")).toBe("some-new-type");
  });
});
