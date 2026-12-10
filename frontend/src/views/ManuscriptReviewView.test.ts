import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import ManuscriptReviewView from "./ManuscriptReviewView.vue";
import type { ManuscriptReviewReport } from "@/api/types";
import { MANUSCRIPT_REVIEW_PREFILL_KEY } from "@/utils/prompt-router";

const reviewManuscriptMock = vi.fn();
const exportMarkdownMock = vi.fn();
const toastInfoMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock("@/api/manuscript", () => ({
  reviewManuscript: (...args: unknown[]) => reviewManuscriptMock(...args),
  exportManuscriptReviewMarkdown: (...args: unknown[]) => exportMarkdownMock(...args),
}));

vi.mock("@/lib/toast", () => ({
  toastInfo: (...args: unknown[]) => toastInfoMock(...args),
  toastSuccess: (...args: unknown[]) => toastSuccessMock(...args),
  toastError: (...args: unknown[]) => toastErrorMock(...args),
}));

const SAMPLE_REPORT: ManuscriptReviewReport = {
  review_id: "rev-1",
  filename: "draft.md",
  char_count: 1200,
  reviewed_at: "2026-12-09T08:00:00Z",
  overall_readiness: "minor_revision",
  summary: "整体结构清晰，部分引用需核验。",
  counts_by_severity: { critical: 0, major: 1, minor: 1 },
  findings: [
    {
      finding_id: "f1",
      severity: "major",
      category: "citation",
      location: "第 2 节",
      issue: "缺少关键对照实验引文",
      suggestion: "补充近两年对照实验文献",
      evidence_excerpt: null,
      source: "llm_reviewer",
    },
  ],
  revision_checklist: ["补充第 2 节对照实验引用"],
  reference_audit_summary: {
    available: true,
    total: 5,
    verified: 4,
    metadata_mismatch: 1,
    not_found: 0,
    unverified: 0,
  },
  llm_degraded: false,
};

describe("ManuscriptReviewView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("使用语义 Token 渲染严重度统计，并在移除文件/报告后支持 5 秒撤回恢复", async () => {
    reviewManuscriptMock.mockResolvedValue(SAMPLE_REPORT);
    const wrapper = mount(ManuscriptReviewView);

    const fileInput = wrapper.get('[data-test="manuscript-file-input"]');
    const file = new File(["# Title\nBody"], "draft.md", { type: "text/markdown" });
    Object.defineProperty(fileInput.element, "files", {
      value: [file],
      configurable: true,
    });
    await fileInput.trigger("change");
    await wrapper.get('[data-test="manuscript-submit"]').trigger("click");
    await flushPromises();

    // 使用语义 token（支持深浅色对比度），不再出现硬编码 bg-amber-50
    const majorCard = wrapper.get('[data-test="manuscript-count-major"]');
    expect(majorCard.classes().join(" ")).toContain("bg-warning/10");
    expect(majorCard.classes().join(" ")).not.toContain("bg-amber-50");

    // 点击移除文件：文件与预审报告同时清空，并弹出带撤回按钮的 5s Toast
    await wrapper.get('[data-test="manuscript-clear-file"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="manuscript-selected-file"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="manuscript-review-summary"]').exists()).toBe(false);

    const toastOptions = toastInfoMock.mock.calls.at(-1)?.[1] as {
      duration?: number;
      action?: { label: string; onClick: () => void };
    };
    expect(toastOptions?.duration).toBe(5000);
    expect(toastOptions?.action?.label).toBe("撤回");

    toastOptions.action?.onClick();
    await flushPromises();

    expect(wrapper.find('[data-test="manuscript-selected-file"]').text()).toContain("draft.md");
    expect(wrapper.find('[data-test="manuscript-review-summary"]').exists()).toBe(true);
  });

  it("从综述结果页一键送审进入时自动载入 Markdown 文件与来源横幅并消费暂存键（Wave 2B）", async () => {
    sessionStorage.setItem(
      MANUSCRIPT_REVIEW_PREFILL_KEY,
      JSON.stringify({
        taskId: "task-99",
        title: "大模型综述",
        markdown: "## 摘要\n测试综述正文。",
      }),
    );
    try {
      const wrapper = mount(ManuscriptReviewView);
      await flushPromises();

      expect(sessionStorage.getItem(MANUSCRIPT_REVIEW_PREFILL_KEY)).toBeNull();
      expect(wrapper.get('[data-test="manuscript-prefill-banner"]').text()).toContain("大模型综述");
      expect(wrapper.get('[data-test="manuscript-selected-file"]').text()).toContain("大模型综述.md");
    } finally {
      sessionStorage.removeItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
    }
  });

  it("Wave 3A：英文 finding.category 汉化展示，且预审等待期间展示实时秒表", async () => {
    let resolveReview!: (val: ManuscriptReviewReport) => void;
    reviewManuscriptMock.mockImplementationOnce(
      () => new Promise<ManuscriptReviewReport>((resolve) => { resolveReview = resolve; }),
    );
    const wrapper = mount(ManuscriptReviewView);
    const fileInput = wrapper.get('[data-test="manuscript-file-input"]');
    const file = new File(["# Title"], "draft.md", { type: "text/markdown" });
    Object.defineProperty(fileInput.element, "files", { value: [file], configurable: true });
    await fileInput.trigger("change");

    await wrapper.get('[data-test="manuscript-submit"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="manuscript-elapsed"]').text()).toContain("已等待 0s");

    resolveReview(SAMPLE_REPORT);
    await flushPromises();
    expect(wrapper.get('[data-test="manuscript-finding-category-f1"]').text()).toBe("引用规范");
  });
});
