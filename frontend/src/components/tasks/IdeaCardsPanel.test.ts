import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import IdeaCardsPanel from "./IdeaCardsPanel.vue";

const getIdeaCards = vi.fn();
const generateIdeaCards = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/api/tasks", () => ({
  taskApi: {
    getIdeaCards: (...args: unknown[]) => getIdeaCards(...args),
    generateIdeaCards: (...args: unknown[]) => generateIdeaCards(...args),
  },
}));

vi.mock("@/lib/toast", () => ({
  toastSuccess: (...args: unknown[]) => toastSuccess(...args),
  toastError: (...args: unknown[]) => toastError(...args),
}));

const CARD = {
  card_id: "idea-1",
  title: "面向长综述的断言级引用回查",
  problem: "段落级引用无法定位到原文页码，导师无法抽查",
  insight: "抽取阶段已产出机制三元组，可复用为核验锚点",
  proposed_mechanism: "在写作节点前插入断言-页码绑定与批量核验",
  validation_plan: "用 15 课题语料做 A/B，比较错误引用率与人工抽查耗时",
  cited_ref_ids: ["E1", "E3"],
  locators: [{ page_start: 5, page_end: 6 }],
  novelty_rationale: "把页码级证据前置到写作阶段，而非事后审计",
};

function mountPanel() {
  return mount(IdeaCardsPanel, { props: { taskId: "task-1" } });
}

describe("IdeaCardsPanel", () => {
  beforeEach(() => {
    getIdeaCards.mockReset();
    generateIdeaCards.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });

  it("mounts by reading cached cards without triggering generation", async () => {
    getIdeaCards.mockResolvedValue({
      task_id: "task-1",
      cards: [CARD],
      generated_at: "2026-12-07T00:00:00Z",
    });

    const wrapper = mountPanel();
    await flushPromises();

    expect(getIdeaCards).toHaveBeenCalledWith("task-1");
    expect(generateIdeaCards).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-test="idea-card"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="idea-card-ref"]').text()).toBe("[E1]");
    expect(wrapper.text()).toContain("第 5–6 页");
  });

  it("shows empty state when no cards are cached", async () => {
    getIdeaCards.mockResolvedValue({ task_id: "task-1", cards: [], generated_at: "" });

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="idea-cards-empty"]').exists()).toBe(true);
  });

  it("generates cards on click and emits use-card", async () => {
    getIdeaCards.mockResolvedValue({ task_id: "task-1", cards: [], generated_at: "" });
    generateIdeaCards.mockResolvedValue({
      task_id: "task-1",
      cards: [CARD],
      generated_at: "2026-12-07T00:00:00Z",
    });

    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.find('[data-test="generate-idea-cards-btn"]').trigger("click");
    await flushPromises();

    expect(generateIdeaCards).toHaveBeenCalledWith("task-1", false);
    expect(wrapper.findAll('[data-test="idea-card"]')).toHaveLength(1);
    expect(toastSuccess).toHaveBeenCalled();

    await wrapper.find('[data-test="use-idea-card-proposal-btn"]').trigger("click");
    expect(wrapper.emitted("useCard")?.[0]?.[0]).toMatchObject({ card_id: "idea-1" });
  });

  it("surfaces generation failure as an inline error", async () => {
    getIdeaCards.mockResolvedValue({ task_id: "task-1", cards: [], generated_at: "" });
    generateIdeaCards.mockRejectedValue(new Error("选题构思卡片生成失败：模型输出无法通过校验"));

    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.find('[data-test="generate-idea-cards-btn"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="idea-cards-error"]').text()).toContain("生成失败");
    expect(toastError).toHaveBeenCalled();
  });

  it("falls back to cached cards when the generation request dies at the gateway", async () => {
    // 首次挂载读缓存为空；生成请求被网关断开（网络错误），但后端已落库。
    getIdeaCards
      .mockResolvedValueOnce({ task_id: "task-1", cards: [], generated_at: "" })
      .mockResolvedValueOnce({
        task_id: "task-1",
        cards: [CARD],
        generated_at: "2026-12-07T00:00:00Z",
      });
    generateIdeaCards.mockRejectedValue(new Error("网络连接中断，未能收到服务端响应"));

    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.find('[data-test="generate-idea-cards-btn"]').trigger("click");
    await flushPromises();

    expect(getIdeaCards).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('[data-test="idea-card"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="idea-cards-error"]').exists()).toBe(false);
    expect(toastSuccess).toHaveBeenCalledWith("生成完成，已加载最新选题构思卡片");
  });

  it("切换 taskId 时清空旧卡片并重新请求，避免任务间串数据（Wave 1A）", async () => {
    getIdeaCards
      .mockResolvedValueOnce({ task_id: "task-1", cards: [CARD], generated_at: "2026-12-07T00:00:00Z" })
      .mockResolvedValueOnce({ task_id: "task-2", cards: [], generated_at: "" });

    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.findAll('[data-test="idea-card"]')).toHaveLength(1);

    await wrapper.setProps({ taskId: "task-2" });
    await flushPromises();
    expect(getIdeaCards).toHaveBeenLastCalledWith("task-2");
    expect(wrapper.findAll('[data-test="idea-card"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="idea-cards-empty"]').exists()).toBe(true);
  });

  it("点击选题卡片中的 [refId] 按钮触发 openCitation 联动来源核验抽屉（Wave 2B）", async () => {
    getIdeaCards.mockResolvedValueOnce({
      task_id: "task-1",
      cards: [CARD],
      generated_at: "2026-12-07T00:00:00Z",
    });

    const wrapper = mountPanel();
    await flushPromises();

    const refBtn = wrapper.get('[data-test="idea-card-ref"]');
    expect(refBtn.element.tagName).toBe("BUTTON");
    await refBtn.trigger("click");

    expect(wrapper.emitted("openCitation")).toEqual([[CARD.cited_ref_ids[0]]]);
  });
});
