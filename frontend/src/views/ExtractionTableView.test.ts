import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { routerKey } from "vue-router";

import * as toastLib from "@/lib/toast";
import ExtractionTableView from "@/views/ExtractionTableView.vue";
import type { ExtractionTableOut } from "@/api/extractions";

vi.mock("@/api/extractions", () => ({
  listExtractionTables: vi.fn(),
  getExtractionTable: vi.fn(),
  addExtractionColumn: vi.fn(),
  runExtractionTable: vi.fn(),
  deleteExtractionTable: vi.fn(),
  exportExtractionTableCsv: vi.fn(),
  createExtractionTable: vi.fn(),
}));

vi.mock("@/api/knowledge", () => ({
  knowledgeApi: {
    list: vi.fn(),
  },
}));

import {
  addExtractionColumn,
  createExtractionTable,
  deleteExtractionTable,
  exportExtractionTableCsv,
  getExtractionTable,
  listExtractionTables,
  runExtractionTable,
} from "@/api/extractions";
import { knowledgeApi } from "@/api/knowledge";

const SAMPLE_TABLE: ExtractionTableOut = {
  id: "tbl-1",
  task_id: null,
  title: "RAG 论文对比表",
  status: "completed",
  error: null,
  columns: [
    { key: "sample_size", label: "样本量", prompt: "提取总样本量" },
    { key: "limitations", label: "局限性", prompt: "提取局限性" },
  ],
  sources: [
    {
      source_type: "knowledge_doc",
      source_id: "doc-1",
      title: "Multi-Agent RAG Benchmark",
      year: 2026,
      source_url: null,
    },
    {
      source_type: "screening_record",
      source_id: "rec-1",
      title: "Abstract Only Study",
      year: null,
      source_url: "https://doi.org/10.1000/test",
    },
  ],
  cells: [
    {
      source_type: "knowledge_doc",
      source_id: "doc-1",
      column_key: "sample_size",
      status: "extracted",
      value: "N=320",
      quote: "总样本量 N=320",
      passage: "在 3.2 实验设置中，Table 2 汇总了总样本量 N=320 的分组结果。",
      locator: {
        page_start: 5,
        page_end: 5,
        section_title: "3.2 实验设置",
        table_ref: "Table 2",
      },
      evidence_scope: "full_text",
      confidence: 0.94,
    },
    {
      source_type: "knowledge_doc",
      source_id: "doc-1",
      column_key: "limitations",
      status: "not_reported",
      value: null,
      quote: null,
      passage: null,
      locator: null,
      evidence_scope: "full_text",
      confidence: null,
    },
    {
      source_type: "screening_record",
      source_id: "rec-1",
      column_key: "sample_size",
      status: "not_reported",
      value: null,
      quote: null,
      passage: null,
      locator: null,
      evidence_scope: "abstract_only",
      confidence: null,
    },
  ],
  created_at: "2026-11-24T05:00:00Z",
  updated_at: "2026-11-24T05:05:00Z",
};

describe("ExtractionTableView（Issue #36）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getExtractionTable).mockResolvedValue(SAMPLE_TABLE);
  });

  it("渲染横向对比表与 not_reported 灰态文案，点击已抽取格滑出原文抽屉并高亮 quote 与页码定位", async () => {
    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="extraction-table"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="extraction-row-doc-1"]').text()).toContain("全文");
    expect(wrapper.find('[data-test="extraction-row-rec-1"]').text()).toContain("摘要");

    const notReported = wrapper.findAll('[data-test="cell-not-reported"]');
    expect(notReported.length).toBe(2);
    expect(notReported[0].text()).toContain("未报告");
    expect(notReported[0].text()).toContain("基于全文");
    expect(notReported[1].text()).toContain("基于摘要");

    // 点击已抽取单元格，打开右侧原文抽屉
    await wrapper.find('[data-test="cell-extracted-doc-1-sample_size"]').trigger("click");
    const drawer = wrapper.find('[data-test="extraction-evidence-drawer"]');
    expect(drawer.exists()).toBe(true);
    expect(drawer.find('[data-test="extraction-drawer-value"]').text()).toBe("N=320");
    expect(drawer.find('[data-test="extraction-cell-locator"]').text()).toBe(
      "出处定位：PDF 第 5 页 · 3.2 实验设置 · Table 2",
    );
    expect(drawer.find('[data-test="claim-highlight"]').text()).toBe("总样本量 N=320");
  });

  it("点击导出 CSV 触发下载请求，并透传 include_quotes 选项", async () => {
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-csv");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.mocked(exportExtractionTableCsv).mockResolvedValue({
      blob: new Blob(["\ufeffa,b\n1,2"], { type: "text/csv" }),
      filename: "RAG 论文对比表.csv",
    });

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    await wrapper.find('[data-test="extraction-export-csv"]').trigger("click");
    await flushPromises();
    expect(exportExtractionTableCsv).toHaveBeenCalledWith("tbl-1", true);

    await wrapper.find('[data-test="extraction-export-include-quotes"]').setValue(false);
    await wrapper.find('[data-test="extraction-export-csv"]').trigger("click");
    await flushPromises();
    expect(exportExtractionTableCsv).toHaveBeenLastCalledWith("tbl-1", false);

    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });

  it("添加列后仅对新列调用 /run 补抽，不重跑旧列", async () => {
    const withNewCol: ExtractionTableOut = {
      ...SAMPLE_TABLE,
      columns: [
        ...SAMPLE_TABLE.columns,
        { key: "code_url", label: "开源代码", prompt: "提取代码仓库地址" },
      ],
    };
    vi.mocked(addExtractionColumn).mockResolvedValue(withNewCol);
    vi.mocked(runExtractionTable).mockResolvedValue({ ...withNewCol, status: "running" });

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    await wrapper.find('[data-test="extraction-add-col-toggle"]').trigger("click");
    await wrapper.find('[data-test="new-col-label"]').setValue("开源代码");
    await wrapper.find('[data-test="new-col-key"]').setValue("code_url");
    await wrapper.find('[data-test="new-col-prompt"]').setValue("提取代码仓库地址");
    await wrapper.find('[data-test="new-col-submit"]').trigger("click");
    await flushPromises();

    expect(addExtractionColumn).toHaveBeenCalledWith("tbl-1", {
      column: { key: "code_url", label: "开源代码", prompt: "提取代码仓库地址" },
      auto_run: false,
    });
    expect(runExtractionTable).toHaveBeenCalledWith("tbl-1", {
      column_keys: ["code_url"],
    });
  });

  it("固定首列使用实色背景与清晰边框分割，不采用模糊渐隐（Issue #56）", async () => {
    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    const stickyHeader = wrapper.get('[data-test="extraction-sticky-header"]');
    const className = stickyHeader.attributes("class") ?? "";
    expect(className).toContain("bg-[#F4F8FC]");
    expect(className).toContain("dark:bg-[#142033]");
    expect(className).not.toContain("bg-muted/90");
    expect(className).not.toContain("backdrop-blur");
  });

  it("加载详情后默认自动激活首个已抽取格，点击关闭按钮收起检查器，再次点击单元格恢复溯源", async () => {
    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    // 首屏默认自动激活首个已抽取单元格，拒绝右岛留白
    expect(wrapper.find('[data-test="extraction-evidence-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="extraction-drawer-value"]').text()).toBe("N=320");
    expect(wrapper.get('[data-test="cell-extracted-doc-1-sample_size"]').attributes("data-active")).toBe(
      "true",
    );

    // 点击关闭后退出检查器激活态，呈现引导占位
    await wrapper.get('[data-test="extraction-drawer-close"]').trigger("click");
    expect(wrapper.find('[data-test="extraction-evidence-drawer"]').exists()).toBe(false);

    // 再次点击已抽取格恢复检查器
    await wrapper.get('[data-test="cell-extracted-doc-1-sample_size"]').trigger("click");
    expect(wrapper.find('[data-test="extraction-evidence-drawer"]').exists()).toBe(true);
  });

  it("列表模式卡片操作栏在移动端左对齐避让右下角悬浮会话球，并支持 5 秒撤回删除（Issue #63 / Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      const toastSpy = vi.spyOn(toastLib, "toastInfo");
      vi.mocked(listExtractionTables).mockResolvedValue([
        {
          id: "tbl-1",
          task_id: null,
          title: "RAG 论文对比表",
          status: "completed",
          column_count: 2,
          source_count: 3,
          created_at: "2026-11-24T05:00:00Z",
          updated_at: "2026-11-24T05:05:00Z",
        },
        {
          id: "tbl-2",
          task_id: null,
          title: "多智能体评测表",
          status: "draft",
          column_count: 4,
          source_count: 5,
          created_at: "2026-11-24T06:00:00Z",
          updated_at: "2026-11-24T06:05:00Z",
        },
      ]);
      vi.mocked(deleteExtractionTable).mockResolvedValue(undefined);

      const wrapper = mount(ExtractionTableView, {
        global: { stubs: { Teleport: true } },
      });
      await flushPromises();

      expect(wrapper.find('[data-test="extraction-table-list"]').exists()).toBe(true);
      const actions = wrapper.findAll('[data-test="extraction-card-actions"]');
      expect(actions).toHaveLength(2);

      const actionClasses = (actions[0].attributes("class") ?? "").split(/\s+/);
      expect(actionClasses).toContain("justify-start");
      expect(actionClasses).toContain("sm:justify-between");
      expect(actionClasses).not.toContain("justify-between");

      // 点击删除立即乐观移除，5 秒内点撤回原位恢复且不发请求
      await wrapper.get('[data-test="extraction-delete-tbl-1"]').trigger("click");
      expect(wrapper.find('[data-test="extraction-list-item-tbl-1"]').exists()).toBe(false);
      expect(deleteExtractionTable).not.toHaveBeenCalled();

      const undoAction = toastSpy.mock.calls.at(-1)?.[1]?.action as
        | { label: string; onClick: () => void }
        | undefined;
      expect(undoAction?.label).toBe("撤回");
      undoAction?.onClick();
      await flushPromises();
      expect(wrapper.find('[data-test="extraction-list-item-tbl-1"]').exists()).toBe(true);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteExtractionTable).not.toHaveBeenCalled();

      // 再次删除并等待 5 秒真正调用后端删除
      await wrapper.get('[data-test="extraction-delete-tbl-1"]').trigger("click");
      expect(wrapper.find('[data-test="extraction-list-item-tbl-1"]').exists()).toBe(false);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteExtractionTable).toHaveBeenCalledWith("tbl-1");
      expect(wrapper.find('[data-test="extraction-list-item-tbl-2"]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("列表页可新建抽取表：选模板与已就绪文档后提交（issue #77）", async () => {
    vi.mocked(listExtractionTables).mockResolvedValue([]);
    vi.mocked(knowledgeApi.list).mockResolvedValue({
      documents: [
        { id: "doc-1", title: "RAG 论文", index_status: "ready" },
        { id: "doc-2", title: "未就绪论文", index_status: "indexing" },
      ],
    } as never);
    vi.mocked(createExtractionTable).mockResolvedValue({
      ...SAMPLE_TABLE,
      id: "tbl-new",
      title: "新抽取表",
    });

    const wrapper = mount(ExtractionTableView, {
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="extraction-create-open"]').exists()).toBe(true);
    await wrapper.get('[data-test="extraction-create-open"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="extraction-create-form"]').exists()).toBe(true);
    // 只列出已就绪文档；未就绪的不进入可选列表
    expect(wrapper.find('[data-test="extraction-create-doc-doc-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="extraction-create-doc-doc-2"]').exists()).toBe(false);

    await wrapper.get('[data-test="extraction-create-title"]').setValue("新抽取表");
    await wrapper.get('[data-test="extraction-create-doc-doc-1"]').trigger("click");
    await wrapper.get('[data-test="extraction-create-submit"]').trigger("click");
    await flushPromises();

    expect(createExtractionTable).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "新抽取表",
        sources: [{ source_type: "knowledge_doc", source_id: "doc-1" }],
        auto_run: true,
      }),
    );
    // 创建成功后直接打开新表
    expect(getExtractionTable).toHaveBeenCalledWith("tbl-new");
  });

  it("列表卡片展示基于 scaleX 的单元抽取进度条，并在无 total_cells 时保持兼容", async () => {
    vi.mocked(listExtractionTables).mockResolvedValue([
      {
        id: "tbl-progress",
        task_id: null,
        title: "进度测试表",
        status: "running",
        column_count: 2,
        source_count: 5,
        completed_cells: 6,
        failed_cells: 1,
        total_cells: 10,
        created_at: "2026-11-24T05:00:00Z",
        updated_at: "2026-11-24T05:05:00Z",
      },
      {
        id: "tbl-legacy",
        task_id: null,
        title: "旧摘要表",
        status: "draft",
        column_count: 2,
        source_count: 2,
        created_at: "2026-11-24T05:00:00Z",
        updated_at: "2026-11-24T05:05:00Z",
      },
    ]);

    const wrapper = mount(ExtractionTableView, {
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    const progressItem = wrapper.get('[data-test="extraction-list-item-tbl-progress"]');
    const progressBar = progressItem.find('[data-test="extraction-progress-bar-tbl-progress"]');
    expect(progressBar.exists()).toBe(true);
    expect(progressBar.attributes("style")).toContain("scaleX(0.7)");
    expect(progressItem.text()).toContain("6/10");
    expect(progressItem.text()).toContain("失败 1");

    const legacyItem = wrapper.get('[data-test="extraction-list-item-tbl-legacy"]');
    expect(legacyItem.find('[data-test="extraction-progress-bar-tbl-legacy"]').exists()).toBe(false);
  });

  it("添加列时仅填中文名与指令可自动派生 key 并提交", async () => {
    const withDerivedCol: ExtractionTableOut = {
      ...SAMPLE_TABLE,
      columns: [
        ...SAMPLE_TABLE.columns,
        { key: "col_000000", label: "基线方法", prompt: "提取论文中的基线对比方法" },
      ],
    };
    vi.mocked(addExtractionColumn).mockResolvedValue(withDerivedCol);
    vi.mocked(runExtractionTable).mockResolvedValue({ ...withDerivedCol, status: "running" });

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    await wrapper.find('[data-test="extraction-add-col-toggle"]').trigger("click");
    await wrapper.find('[data-test="new-col-label"]').setValue("基线方法");
    await wrapper.find('[data-test="new-col-prompt"]').setValue("提取论文中的基线对比方法");
    await wrapper.find('[data-test="new-col-submit"]').trigger("click");
    await flushPromises();

    expect(addExtractionColumn).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(addExtractionColumn).mock.calls[0][1];
    expect(payload.column.key).toMatch(/^col_[0-9a-f]{6}$/);
    expect(payload.column.label).toBe("基线方法");
  });

  it("列表加载挂起期间不显示空态（!loading 守卫）", async () => {
    vi.mocked(listExtractionTables).mockReturnValue(new Promise(() => {}) as never);
    const wrapper = mount(ExtractionTableView, {
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="extraction-list-empty"]').exists()).toBe(false);
  });

  it("添加列时若 label 合法但 prompt 为空且隐藏 key 非法，不误展开技术标识区并聚焦 prompt（R4）", async () => {
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const wrapper = mount(ExtractionTableView, {
      attachTo: hostEl,
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    try {
      await flushPromises();

      await wrapper.get('[data-test="extraction-add-col-toggle"]').trigger("click");
      await wrapper.get('[data-test="new-col-label"]').setValue("实验配置");
      await wrapper.get('[data-test="new-col-key"]').setValue("123-bad");
      await wrapper.get('[data-test="new-col-prompt"]').setValue(" ");
      await wrapper.get('[data-test="new-col-submit"]').trigger("click");
      await flushPromises();

      expect(addExtractionColumn).not.toHaveBeenCalled();
      const keyInput = wrapper.get('[data-test="new-col-key"]');
      const promptInput = wrapper.get('[data-test="new-col-prompt"]');
      expect(keyInput.element.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(promptInput.attributes("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(promptInput.element);
    } finally {
      wrapper.unmount();
      hostEl.remove();
    }
  });

  it("添加列时若主字段均合法仅隐藏 key 非法，自动展开技术标识区并聚焦 key（R4）", async () => {
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const wrapper = mount(ExtractionTableView, {
      attachTo: hostEl,
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    try {
      await flushPromises();

      await wrapper.get('[data-test="extraction-add-col-toggle"]').trigger("click");
      await wrapper.get('[data-test="new-col-label"]').setValue("实验配置");
      await wrapper.get('[data-test="new-col-prompt"]').setValue("提取核心超参数与硬件环境");
      await wrapper.get('[data-test="new-col-key"]').setValue("123-bad");

      const keyInput = wrapper.get('[data-test="new-col-key"]');
      expect(keyInput.element.closest('[aria-hidden="true"]')).not.toBeNull();

      await wrapper.get('[data-test="new-col-submit"]').trigger("click");
      await flushPromises();

      expect(addExtractionColumn).not.toHaveBeenCalled();
      expect(keyInput.element.closest('[aria-hidden="true"]')).toBeNull();
      expect(keyInput.attributes("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(keyInput.element);
    } finally {
      wrapper.unmount();
      hostEl.remove();
    }
  });

  it("新增列落库成功但自动补抽失败时，立即更新表头、收起并清空表单且提示「重跑全部」（C3）", async () => {
    const withNewCol: ExtractionTableOut = {
      ...SAMPLE_TABLE,
      columns: [
        ...SAMPLE_TABLE.columns,
        { key: "code_url", label: "开源代码", prompt: "提取代码仓库地址" },
      ],
    };
    vi.mocked(addExtractionColumn).mockResolvedValue(withNewCol);
    vi.mocked(runExtractionTable).mockRejectedValue(new Error("模型限流"));

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    await wrapper.get('[data-test="extraction-add-col-toggle"]').trigger("click");
    await wrapper.get('[data-test="new-col-label"]').setValue("开源代码");
    await wrapper.get('[data-test="new-col-key"]').setValue("code_url");
    await wrapper.get('[data-test="new-col-prompt"]').setValue("提取代码仓库地址");
    await wrapper.get('[data-test="new-col-submit"]').trigger("click");
    await flushPromises();

    // 1. 新列表头已立即展示
    expect(wrapper.get('[data-test="extraction-table"]').text()).toContain("开源代码");

    // 2. 新增列表单已收起（AnimatedCollapse aria-hidden="true"），再次打开时输入值已被清空
    expect(wrapper.get('[data-test="new-col-submit"]').element.closest('[aria-hidden="true"]')).not.toBeNull();
    await wrapper.get('[data-test="extraction-add-col-toggle"]').trigger("click");
    expect(wrapper.get('[data-test="new-col-submit"]').element.closest('[aria-hidden="true"]')).toBeNull();
    expect((wrapper.get('[data-test="new-col-label"]').element as HTMLInputElement).value).toBe("");
    expect((wrapper.get('[data-test="new-col-prompt"]').element as HTMLInputElement).value).toBe("");

    // 3. 错误横幅保留并给出列已添加与「重跑全部」指引
    const errText = wrapper.get('[data-test="extraction-error"]').text();
    expect(errText).toContain("已添加");
    expect(errText).toContain("重跑全部");
    expect(errText).toContain("模型限流");
  });

  it("关联了 task_id 的抽取表详情展示「返回所属任务」并可跳转任务详情（Wave 2B）", async () => {
    vi.mocked(getExtractionTable).mockResolvedValueOnce({ ...SAMPLE_TABLE, task_id: "task-9" });
    const pushMock = vi.fn();

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: {
        provide: { [routerKey as symbol]: { push: pushMock } },
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    await wrapper.get('[data-test="extraction-back-task"]').trigger("click");
    expect(pushMock).toHaveBeenCalledWith({
      name: "task-detail",
      params: { taskId: "task-9" },
    });
  });

  it("Wave 3B：支持精准补抽失败/待抽格而不重跑已成功格，重跑全部有轻确认弹窗且 12 列给提示", async () => {
    const partialErrorTable: ExtractionTableOut = {
      ...SAMPLE_TABLE,
      columns: Array.from({ length: 12 }, (_, idx) => ({
        key: idx === 0 ? "sample_size" : idx === 1 ? "limitations" : `col_${idx}`,
        label: idx === 0 ? "样本量" : idx === 1 ? "局限性" : `字段${idx}`,
        prompt: "提取内容",
      })),
      cells: [
        ...SAMPLE_TABLE.cells.filter((c) => c.column_key !== "limitations" || c.source_id !== "rec-1"),
        {
          source_type: "screening_record",
          source_id: "rec-1",
          column_key: "limitations",
          status: "error",
          value: null,
          quote: null,
          passage: null,
          locator: null,
          evidence_scope: "abstract_only",
          confidence: null,
        },
      ],
    };
    vi.mocked(getExtractionTable).mockResolvedValueOnce(partialErrorTable);
    vi.mocked(runExtractionTable).mockResolvedValue({ ...partialErrorTable, status: "running" });

    const wrapper = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    // 1) 12 列禁用加显式原因提示
    const addColBtn = wrapper.get('[data-test="extraction-add-col-toggle"]');
    expect(addColBtn.attributes("disabled")).toBeDefined();
    expect(addColBtn.attributes("title")).toContain("12 列");

    // 2) 精准补抽按钮只针对失败与缺失格，不触发整表空参数重跑
    const retryBtn = wrapper.get('[data-test="extraction-retry-failed"]');
    expect(retryBtn.text()).toContain("补抽");
    expect(retryBtn.text()).toContain("待定格");
    await retryBtn.trigger("click");
    await flushPromises();
    expect(runExtractionTable).toHaveBeenCalledWith("tbl-1", {
      column_keys: ["limitations"],
      source_ids: ["rec-1"],
    });
    expect(runExtractionTable).not.toHaveBeenCalledWith("tbl-1", {
      column_keys: ["sample_size"],
      source_ids: expect.anything(),
    });

    // 3) 有已完成格时点「重跑全部」弹轻确认弹窗
    vi.mocked(runExtractionTable).mockClear();
    await wrapper.setProps({ tableId: "tbl-1" });
    await flushPromises();
    vi.mocked(getExtractionTable).mockResolvedValueOnce(SAMPLE_TABLE);
    // 重新挂载 SAMPLE_TABLE 状态验证重跑弹窗
    const wrapper2 = mount(ExtractionTableView, {
      props: { tableId: "tbl-1" },
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();

    await wrapper2.get('[data-test="extraction-rerun-all"]').trigger("click");
    expect(wrapper2.find('[data-test="extraction-rerun-all-dialog"]').exists()).toBe(true);
    expect(runExtractionTable).not.toHaveBeenCalled();

    await wrapper2.get('[data-test="extraction-rerun-all-confirm"]').trigger("click");
    await flushPromises();
    expect(runExtractionTable).toHaveBeenCalledWith("tbl-1", {});
  });
});
