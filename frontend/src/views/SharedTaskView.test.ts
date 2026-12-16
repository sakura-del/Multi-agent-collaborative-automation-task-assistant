import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import SharedTaskView from "@/views/SharedTaskView.vue";
import { getSharedTask } from "@/api/share";
import type { SharedTask } from "@/api/types";

vi.mock("@/api/share", () => ({
  getSharedTask: vi.fn(),
}));

vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return {
    ...actual,
    useRoute: () => ({ params: { token: "public-token" } }),
  };
});

const sample: SharedTask = {
  token: "public-token",
  title: "多智能体文献综述的可追溯性研究",
  status: "completed",
  created_at: "2026-12-01T01:02:03Z",
  expires_at: "2027-01-01T00:00:00Z",
  final_output: "# 摘要\n\n本文研究 **可追溯性**。\n\n## 参考文献\n",
  references: [
    {
      index: 1,
      title: "Retrieval-Augmented Generation",
      authors: ["Lewis", "Perez"],
      year: 2020,
      venue: "NeurIPS",
      doi: "10.1000/example",
    },
  ],
  claims: [
    {
      sentence_text: "检索增强生成显著降低幻觉率。",
      verdict: "supported",
      confidence: 0.92,
      rationale: "证据池中的 E1 支持该论断",
      cited_ref_ids: ["E1"],
    },
    {
      sentence_text: "所有任务都能一次通过。",
      verdict: "unsupported",
      confidence: 0.2,
      rationale: "证据不足",
      cited_ref_ids: [],
    },
  ],
  claim_stats: { total: 2, supported: 1 },
  prisma: { identified_total: 120, duplicates_removed: 40, included: 10, corpus_locked: true },
};

function mountView() {
  return mount(SharedTaskView, {
    global: { stubs: { RouterLink: { template: "<a><slot /></a>" } } },
  });
}

describe("SharedTaskView（公开只读分享页 · Issue #172）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("渲染标题、正文、句级核验、PRISMA 统计与参考文献", async () => {
    vi.mocked(getSharedTask).mockResolvedValue(sample);
    const wrapper = mountView();
    await flushPromises();

    expect(getSharedTask).toHaveBeenCalledWith("public-token");
    expect(wrapper.get('[data-test="shared-task-title"]').text()).toContain("可追溯性");
    // 正文渲染链在 jsdom 下可能降级为 md-fallback（marked 的富文本路径依赖真实浏览器），
    // 这里断言用户可见文本，渲染细节由渲染器自身单测覆盖。
    expect(wrapper.get('[data-test="shared-task-markdown"]').text()).toContain("可追溯性");

    expect(wrapper.findAll('[data-test="shared-claim-item"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="shared-claims"]').text()).toContain("有据可依");
    expect(wrapper.get('[data-test="shared-claims"]').text()).toContain("无据可查");

    const prisma = wrapper.get('[data-test="shared-prisma"]');
    expect(prisma.text()).toContain("识别记录");
    expect(prisma.text()).toContain("120");
    // 布尔标记不是计数，不应渲染成数字卡片
    expect(prisma.text()).not.toContain("corpus_locked");

    expect(wrapper.get('[data-test="shared-references"]').text()).toContain(
      "Retrieval-Augmented Generation",
    );
  });

  it("链接无效/已撤销时展示 404 空态而不是错误", async () => {
    vi.mocked(getSharedTask).mockRejectedValue({ status: 404, message: "not found" });
    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="shared-not-found"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="shared-not-found"]').text()).toContain("链接无效或已撤销");
  });

  it("Stage 5A：渲染全屏学术长卷、4 张 PRISMA 统计晶卡并支持打印 / 导出 PDF", async () => {
    vi.mocked(getSharedTask).mockResolvedValue(sample);
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    try {
      const wrapper = mountView();
      await flushPromises();

      expect(wrapper.find('[data-test="shared-task-page"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="shared-prisma-card-0"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="shared-prisma-card-2"]').exists()).toBe(true);
      await wrapper.get('[data-test="shared-print-btn"]').trigger("click");
      expect(printSpy).toHaveBeenCalledTimes(1);
    } finally {
      printSpy.mockRestore();
    }
  });
});
