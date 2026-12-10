import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import SurveyDiagramsPanel from "./SurveyDiagramsPanel.vue";

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock("mermaid", () => ({ default: mermaidMock }));

vi.mock("@/api/tasks", () => ({
  taskApi: {
    getSurveyDiagrams: vi.fn(),
  },
}));

vi.mock("@/lib/toast", () => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

import { taskApi } from "@/api/tasks";

describe("SurveyDiagramsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mermaidMock.initialize.mockReset();
    mermaidMock.render.mockReset();
  });

  it("加载态展示贴合三列栅格的骨架屏与无障碍属性，完成后渲染内容", async () => {
    let resolveDiagrams!: (value: { diagrams: unknown[] }) => void;
    vi.mocked(taskApi.getSurveyDiagrams).mockReturnValue(
      new Promise((resolve) => {
        resolveDiagrams = resolve;
      }) as never,
    );

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1", disableMermaid: true },
    });

    const panel = wrapper.find('[data-test="survey-diagrams"]');
    expect(panel.classes()).toContain("@container");

    const skeleton = wrapper.find('[data-test="diagrams-skeleton"]');
    expect(skeleton.exists()).toBe(true);
    expect(skeleton.attributes("role")).toBe("status");
    expect(skeleton.attributes("aria-busy")).toBe("true");
    expect(skeleton.classes()).toContain("@2xl:grid-cols-2");
    expect(skeleton.classes()).toContain("@5xl:grid-cols-3");

    resolveDiagrams({ diagrams: [] });
    await flushPromises();

    expect(wrapper.find('[data-test="diagrams-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="diagram-timeline"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="diagram-heatmap"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="diagram-taxonomy"]').exists()).toBe(true);
  });

  it("切换 taskId 时清空旧图重新拉取，且失败态支持点击重试与 Mermaid 未就绪时禁用下载 PNG（Wave 1A）", async () => {
    vi.mocked(taskApi.getSurveyDiagrams)
      .mockRejectedValueOnce(new Error("配图生成超时"))
      .mockResolvedValueOnce({
        diagrams: [
          {
            kind: "taxonomy_mermaid",
            title: "分类树",
            mermaid_code: "graph TD; A-->B;",
            chart_data: {},
          },
        ],
      } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1", disableMermaid: true },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="diagrams-error"]').text()).toContain("配图生成超时");
    await wrapper.get('[data-test="diagrams-retry"]').trigger("click");
    await flushPromises();

    expect(taskApi.getSurveyDiagrams).toHaveBeenCalledTimes(2);
    // Mermaid 被跳过（svg 未生成），下载 PNG 按钮必须禁用防误点报错
    expect(
      wrapper.get('[data-test="download-diagram-taxonomy"]').attributes("disabled"),
    ).toBeDefined();

    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValueOnce({ diagrams: [] } as never);
    await wrapper.setProps({ taskId: "task-2" });
    await flushPromises();
    expect(taskApi.getSurveyDiagrams).toHaveBeenLastCalledWith("task-2");
    expect(wrapper.find('[data-test="taxonomy-mermaid-source"]').exists()).toBe(false);
  });

  it("分类树首次渲染遇到瞬时加载失败时自动重试一次并恢复渲染（Issue #154）", async () => {
    mermaidMock.render
      .mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module: mermaid"))
      .mockResolvedValueOnce({ svg: '<svg data-test="taxonomy-rendered"></svg>' });
    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValue({
      diagrams: [
        {
          kind: "taxonomy_mermaid",
          title: "方法分类树",
          mermaid_code: 'flowchart LR\n  ROOT["方法分类树"]',
          chart_data: { available: true },
          source_ref_ids: [],
        },
      ],
    } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1" },
    });
    await flushPromises();

    await vi.waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(wrapper.find('[data-test="diagram-taxonomy"] svg').exists()).toBe(true);
    expect(wrapper.find('[data-test="taxonomy-render-error"]').exists()).toBe(false);
    expect(
      wrapper.get('[data-test="download-diagram-taxonomy"]').attributes("disabled"),
    ).toBeUndefined();
  });

  it("分类树持续失败时展示具体错误摘要并保留源码，手动重试可恢复（Issue #154）", async () => {
    mermaidMock.render.mockRejectedValue(new Error("Parse error on line 2: Expecting 'SQE'"));
    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValue({
      diagrams: [
        {
          kind: "taxonomy_mermaid",
          title: "方法分类树",
          mermaid_code: "flowchart LR\n  ROOT -->",
          chart_data: { available: true },
          source_ref_ids: [],
        },
      ],
    } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1" },
    });
    await flushPromises();

    await vi.waitFor(
      () => expect(wrapper.find('[data-test="taxonomy-render-error"]').exists()).toBe(true),
      { timeout: 3000 },
    );
    expect(wrapper.get('[data-test="taxonomy-render-error"]').text()).toContain(
      "Parse error on line 2",
    );
    expect(wrapper.find('[data-test="taxonomy-mermaid-source"]').exists()).toBe(true);
    expect(
      wrapper.get('[data-test="download-diagram-taxonomy"]').attributes("disabled"),
    ).toBeDefined();

    mermaidMock.render.mockResolvedValueOnce({ svg: '<svg data-test="taxonomy-recovered"></svg>' });
    await wrapper.get('[data-test="taxonomy-render-retry"]').trigger("click");

    await vi.waitFor(
      () => expect(wrapper.find('[data-test="diagram-taxonomy"] svg').exists()).toBe(true),
      { timeout: 3000 },
    );
    expect(wrapper.find('[data-test="taxonomy-render-error"]').exists()).toBe(false);
  });
});
