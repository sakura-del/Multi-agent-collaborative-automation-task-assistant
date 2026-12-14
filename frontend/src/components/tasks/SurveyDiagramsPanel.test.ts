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

  it("加载态展示全宽堆叠的骨架屏与无障碍属性，完成后渲染内容", async () => {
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
    expect(skeleton.classes()).toContain("grid");
    // Issue #189：三张图改为纵向全宽堆叠，不再在宽面板内挤成三列（导致文字缩到不可读）。
    expect(skeleton.classes()).not.toContain("@2xl:grid-cols-2");
    expect(skeleton.classes()).not.toContain("@5xl:grid-cols-3");

    resolveDiagrams({ diagrams: [] });
    await flushPromises();

    expect(wrapper.find('[data-test="diagrams-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="diagram-timeline"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="diagram-heatmap"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="diagram-taxonomy"]').exists()).toBe(true);
  });

  it("时间轴无年份数据时说「无法生成时间轴」，不冒充渲染失败（Issue #190）", async () => {
    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValue({
      diagrams: [
        {
          kind: "timeline",
          title: "研究演进时间轴",
          mermaid_code: "",
          chart_data: { available: false, buckets: [], total: 0, min_year: null, max_year: null },
        },
        {
          kind: "taxonomy_mermaid",
          title: "方法分类树",
          mermaid_code: "",
          chart_data: {},
        },
      ],
    } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1", disableMermaid: true },
    });
    await flushPromises();

    const empty = wrapper.get('[data-test="timeline-empty"]');
    expect(empty.text()).toContain("暂无带年份的文献数据");
    expect(empty.text()).toContain("无法生成时间轴");

    const download = wrapper.get('[data-test="download-diagram-timeline"]');
    expect((download.element as HTMLButtonElement).disabled).toBe(true);
    expect(download.attributes("title")).toBe("暂无带年份的文献数据，无法生成时间轴");
    const zoom = wrapper.get('[data-test="zoom-diagram-timeline"]');
    expect(zoom.attributes("title")).toBe("暂无带年份的文献数据，无法生成时间轴");

    // 「没有章节」与「渲染失败」必须区分：无 mermaid_code 时不得声称渲染失败。
    expect(wrapper.get('[data-test="download-diagram-taxonomy"]').attributes("title")).toBe(
      "报告暂无可分类章节",
    );
  });

  it("热力图行标签按词换行并保留完整文本，不再 22 字硬截断（Issue #189）", async () => {
    const question = "What are the primary research questions addressed by the reviewed studies?";
    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValue({
      diagrams: [
        {
          kind: "evidence_heatmap",
          title: "证据强度与空白热力图",
          mermaid_code: "",
          chart_data: {
            available: true,
            questions: [question],
            buckets: ["strong", "weak_or_caveat", "conflicting", "gap"],
            bucket_labels: {
              strong: "强证据",
              weak_or_caveat: "弱证据/需限定",
              conflicting: "存在冲突",
              gap: "研究空白",
            },
            cells: [{ question_index: 0, bucket: "strong", count: 8 }],
          },
        },
      ],
    } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1", disableMermaid: true },
    });
    await flushPromises();

    const svg = wrapper.get('[data-test="diagram-heatmap"] svg').html();
    expect(svg).toContain(`<title>${question}</title>`);
    expect(svg).toContain("What are the primary research");
    expect(svg).not.toContain("What are the primary …");
    expect((svg.match(/<tspan/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // 完整问题必须以「studies?」收尾，说明 4 行内没有硬截断。
    expect(svg).toContain("studies?");
    // 250 标签列 + 4×120 单元格 + 24 右边距，保证 840px 宽幅面板内不横向滚动。
    expect(svg).toContain('width="754"');
  });

  it("点击「放大」在弹窗内按原始尺寸展示配图，可关闭（Issue #189）", async () => {
    vi.mocked(taskApi.getSurveyDiagrams).mockResolvedValue({
      diagrams: [
        {
          kind: "evidence_heatmap",
          title: "证据强度与空白热力图",
          mermaid_code: "",
          chart_data: {
            available: true,
            questions: ["What are the primary research questions?"],
            buckets: ["strong", "weak_or_caveat", "conflicting", "gap"],
            bucket_labels: {
              strong: "强证据",
              weak_or_caveat: "弱证据/需限定",
              conflicting: "存在冲突",
              gap: "研究空白",
            },
            cells: [{ question_index: 0, bucket: "strong", count: 2 }],
          },
        },
      ],
    } as never);

    const wrapper = mount(SurveyDiagramsPanel, {
      props: { taskId: "task-1", disableMermaid: true },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="diagram-zoom-dialog"]').exists()).toBe(false);
    await wrapper.get('[data-test="zoom-diagram-heatmap"]').trigger("click");
    await flushPromises();

    const dialog = wrapper.get('[data-test="diagram-zoom-dialog"]');
    expect(dialog.text()).toContain("证据强度与空白热力图");
    expect(dialog.find('[data-test="zoom-diagram-heatmap"] svg').exists()).toBe(true);

    await wrapper.get('[data-test="diagram-zoom-close"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="diagram-zoom-dialog"]').exists()).toBe(false);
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
