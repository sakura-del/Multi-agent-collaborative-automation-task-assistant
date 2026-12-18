import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { routerKey } from "vue-router";

import KnowledgeView from "@/views/KnowledgeView.vue";
import DocumentTable from "@/components/knowledge/DocumentTable.vue";
import type { KnowledgeDocument, KnowledgeStats } from "@/api/types";

/**
 * 知识库页重设计（2026-10-23）。
 *
 * ## 现状问题（截图实测）
 *
 * 1. **索引状态是假的**：`/knowledge/stats` 硬编码 `vector_index_ready=True`，
 *    页面若展示「索引就绪」，就是展示谎言（本会话已因同类问题导致向量检索
 *    静默失效）。
 * 2. **没有搜索/筛选**：11 篇还能扫，100+ 不可用。
 * 3. **标题与文件名两行重复**：`title` 基本等于 `original_name` 去扩展名，
 *    第二行是噪音。
 * 4. **来源列常量**：全部是 `upload`，一列不传递任何信息。
 * 5. **没有汇总**：只有一行「11 篇文档 · 2835 个分块」。
 *
 * ## 本文件锁什么
 *
 * 锁**信息架构与真实性**，不锁版式：
 * - 汇总卡必须用真实 stats（索引失败数、就绪状态）；
 * - 搜索/类型筛选可用；
 * - 标题与文件名重复时不渲染多余行；
 * - 来源列全相同时隐藏；
 * - 保留既有 `data-test` 契约（E2E 依赖）。
 */

function doc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "d1",
    title: "RAG 评估方法综述",
    doc_type: "pdf",
    index_status: "ready",
    chunk_count: 120,
    created_at: "2026-10-18T19:45:51Z",
    source: "upload",
    original_name: "RAG 评估方法综述.pdf",
    failure_reason: null,
    ...overrides,
  };
}

function stats(overrides: Partial<KnowledgeStats> = {}): KnowledgeStats {
  return {
    total_docs: 1,
    total_chunks: 120,
    vector_index_ready: true,
    bm25_index_ready: true,
    index_failed_count: 0,
    indexing_count: 0,
    ...overrides,
  } as KnowledgeStats;
}

async function mountWith(
  documents: KnowledgeDocument[],
  stat: KnowledgeStats = stats(),
  options: { skipTable?: boolean; routerPush?: ReturnType<typeof vi.fn> } = {},
) {
  setActivePinia(createPinia());
  const { useKnowledgeStore } = await import("@/stores/knowledge");
  const store = useKnowledgeStore();
  store.documents = documents;
  store.stats = stat;
  store.loadAll = async () => {};
  store.loading = false;

  const wrapper = mount(KnowledgeView, {
    global: {
      provide: {
        [routerKey as symbol]: options.routerPush ? { push: options.routerPush } : {},
      },
      stubs: {
        DocumentUpload: true,
        ...(options.skipTable ? { DocumentTable: true } : {}),
      },
    },
  });
  return wrapper;
}

describe("汇总：索引状态必须真实", () => {
  it("展示文档数与分块数", async () => {
    const wrapper = await mountWith(
      [doc()],
      stats({ total_docs: 11, total_chunks: 2835 }),
    );

    // 文档数与分块数合在同一张卡里（`11 / 2,835`），两个数字都要在
    const card = wrapper.find('[data-test="kb-stat-docs"]');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain("11");
    expect(card.text()).toContain("2,835");
  });

  it("索引失败数 > 0 时醒目提示（这是唯一需要用户动手的）", async () => {
    const wrapper = await mountWith(
      [doc({ index_status: "failed", failure_reason: "解析失败" })],
      stats({ index_failed_count: 2 }),
    );

    const card = wrapper.find('[data-test="kb-stat-failed"]');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain("2");
    // 必须用警示色（提醒要处理），而不是中性色
    expect(card.html()).toMatch(/warning/);
  });

  it("**核心**：索引未就绪时不能显示「就绪」", async () => {
    const wrapper = await mountWith(
      [doc()],
      stats({ vector_index_ready: false }),
    );

    const status = wrapper.find('[data-test="kb-index-status"]');
    expect(status.exists()).toBe(true);
    // 注意断言写法：「未就绪」本身含「就绪」子串，所以不能断言
    // `not.toContain("就绪")`。要断言的是它处于**未就绪**表述。
    expect(status.text()).toContain("未就绪");
  });

  it("索引就绪时才显示「就绪」", async () => {
    const wrapper = await mountWith([doc()], stats({ vector_index_ready: true }));
    expect(wrapper.find('[data-test="kb-index-status"]').text()).toContain("就绪");
  });

  it("空知识库（0 篇文档 / 0 分块）不误报「向量与分块不一致」", async () => {
    const wrapper = await mountWith(
      [],
      stats({ total_docs: 0, total_chunks: 0, vector_index_ready: false }),
    );
    const status = wrapper.find('[data-test="kb-index-status"]');
    expect(status.text()).toContain("未就绪");
    expect(status.text()).toContain("暂无文档");
    expect(status.text()).not.toContain("不一致");
  });
});

describe("搜索与筛选", () => {
  it("按标题搜索（大小写不敏感）", async () => {
    const wrapper = await mountWith([
      doc({ id: "a", title: "RAG 评估综述", original_name: "RAG 评估综述.pdf" }),
      doc({ id: "b", title: "多智能体协作", original_name: "多智能体协作.pdf" }),
    ]);

    await wrapper.find('[data-test="kb-search"]').setValue("rag");

    expect(wrapper.find('[data-test="document-row-a"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-b"]').exists()).toBe(false);
  });

  it("搜索也匹配原始文件名（用户可能记得文件名而不是标题）", async () => {
    const wrapper = await mountWith([
      doc({ id: "a", title: "我的综述", original_name: "10_EVOR_2402.12317v2.pdf" }),
      doc({ id: "b", title: "另一篇", original_name: "05_FactCheck_2404.pdf" }),
    ]);

    await wrapper.find('[data-test="kb-search"]').setValue("evor");

    expect(wrapper.find('[data-test="document-row-a"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-b"]').exists()).toBe(false);
  });

  it("按类型筛选", async () => {
    const wrapper = await mountWith([
      doc({ id: "p", title: "论文一", doc_type: "pdf" }),
      doc({ id: "t", title: "笔记一", doc_type: "txt" }),
    ]);

    await wrapper.find('[data-test="kb-filter-txt"]').trigger("click");

    expect(wrapper.find('[data-test="document-row-t"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-p"]').exists()).toBe(false);
  });

  it("筛选后无结果时给出可读引导（不是空白）", async () => {
    const wrapper = await mountWith([doc({ doc_type: "pdf" })]);
    await wrapper.find('[data-test="kb-search"]').setValue("不存在的关键词");

    const empty = wrapper.find('[data-test="kb-filtered-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("没有");
  });
});

describe("标题与列的信息密度", () => {
  it("标题与文件名重复时不渲染第二行（去噪）", async () => {
    // title = original_name 去扩展名 → 第二行纯属重复
    const wrapper = await mountWith([
      doc({ id: "dup", title: "RAG 评估方法综述", original_name: "RAG 评估方法综述.pdf" }),
    ]);
    const table = mount(DocumentTable, {
      props: { documents: [doc({ id: "dup", title: "RAG 评估方法综述", original_name: "RAG 评估方法综述.pdf" })] },
    });
    void wrapper;

    expect(table.find('[data-test="doc-original-name-dup"]').exists()).toBe(false);
  });

  it("标题与文件名不同时保留第二行（信息不丢）", async () => {
    const table = mount(DocumentTable, {
      props: {
        documents: [doc({ id: "diff", title: "我的综述", original_name: "10_EVOR_2402.12317v2.pdf" })],
      },
    });

    const second = table.find('[data-test="doc-original-name-diff"]');
    expect(second.exists()).toBe(true);
    expect(second.text()).toContain("10_EVOR");
  });

  it("来源列全为 upload 时隐藏该列（常量列无信息量）", async () => {
    const table = mount(DocumentTable, {
      props: {
        documents: [
          doc({ id: "x", source: "upload" }),
          doc({ id: "y", source: "upload" }),
        ],
      },
    });

    expect(table.find('[data-test="doc-col-source"]').exists()).toBe(false);
  });

  it("列表模式下存在跨库来源差异时保留来源列", async () => {
    const table = mount(DocumentTable, {
      props: {
        viewMode: "list",
        documents: [
          doc({ id: "x", source: "upload" }),
          doc({ id: "y", source: "arxiv" }),
        ],
      },
    });

    expect(table.find('[data-test="doc-col-source"]').exists()).toBe(true);
  });
});

describe("既有契约与方案 C 双视图保留", () => {
  it("保留 document-table / document-row-<id>，并通过 ⋯ 菜单收纳移出动作", async () => {
    const wrapper = await mountWith([doc({ id: "keep" })]);

    expect(wrapper.find('[data-test="document-table"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-keep"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-delete-keep"]').exists()).toBe(false);

    await wrapper.get('[data-test="document-actions-keep"]').trigger("click");
    expect(wrapper.find('[data-test="document-delete-keep"]').exists()).toBe(true);
  });

  it("支持 Bento 卡片网格 ↔ 列表双视图切换与记忆", async () => {
    localStorage.removeItem("vp:kb:view");
    const wrapper = await mountWith([doc({ id: "v1" })]);

    expect(wrapper.get('[data-test="document-table"]').element.tagName).toBe("DIV");
    await wrapper.get('[data-test="kb-view-list"]').trigger("click");
    expect(wrapper.get('[data-test="document-table"]').element.tagName).toBe("TABLE");
    expect(localStorage.getItem("vp:kb:view")).toBe("list");

    await wrapper.get('[data-test="kb-view-grid"]').trigger("click");
    expect(wrapper.get('[data-test="document-table"]').element.tagName).toBe("DIV");
  });

  it("保留空态 knowledge-empty", async () => {
    const wrapper = await mountWith([]);
    expect(wrapper.find('[data-test="knowledge-empty"]').exists()).toBe(true);
  });

  it("上传表单常驻（E2E literature-review 直接操作它，不折叠）", async () => {
    const wrapper = await mountWith([doc()]);
    // DocumentUpload 被 stub，这里断言它被渲染（没有被 v-if 收起）
    expect(wrapper.findComponent({ name: "DocumentUpload" }).exists()).toBe(true);
  });
});

describe("Issue #36：勾选就绪文档新建论文抽取表", () => {
  it("知识库页提供「论文抽取表」常驻入口，并导航到列表", async () => {
    const push = vi.fn();
    const wrapper = await mountWith([doc()], stats(), { routerPush: push });
    const button = wrapper.find('[data-test="kb-view-extractions"]');
    expect(button.exists()).toBe(true);
    expect(button.text()).toContain("论文抽取表");
    await button.trigger("click");
    expect(push).toHaveBeenCalledWith({ name: "extractions" });
  });

  it("仅允许勾选 ready 文档，选中后显示「新建抽取表（已选 N 篇）」按钮", async () => {
    const wrapper = await mountWith([
      doc({ id: "ready-1", title: "已就绪论文", index_status: "ready" }),
      doc({ id: "failed-1", title: "失败论文", index_status: "failed" }),
    ]);

    expect(wrapper.find('[data-test="kb-create-extraction"]').exists()).toBe(false);
    expect(
      wrapper.find('[data-test="document-select-failed-1"]').attributes("disabled"),
    ).toBeDefined();

    await wrapper.find('[data-test="document-select-ready-1"]').setValue(true);
    const btn = wrapper.find('[data-test="kb-create-extraction"]');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toContain("新建抽取表（已选 1 篇）");
  });

  it("加载挂起期间不渲染空态（!store.loading 守卫）", async () => {
    setActivePinia(createPinia());
    const { useKnowledgeStore } = await import("@/stores/knowledge");
    const store = useKnowledgeStore();
    store.documents = [];
    store.stats = stats();
    store.loading = true;
    store.loadAll = vi.fn().mockReturnValue(new Promise(() => {}));

    const wrapper = mount(KnowledgeView, {
      global: {
        provide: { [routerKey as symbol]: {} },
        stubs: { DocumentUpload: true },
      },
    });
    expect(wrapper.find('[data-test="knowledge-empty"]').exists()).toBe(false);
  });
});

describe("Issue #71：全页拖拽文件与文件夹导入", () => {
  it("页面拖入显示全屏蒙层，拖出隐藏，松手转交 DocumentUpload.enqueueFiles", async () => {
    setActivePinia(createPinia());
    const { useKnowledgeStore } = await import("@/stores/knowledge");
    const store = useKnowledgeStore();
    store.documents = [];
    store.stats = stats({ total_docs: 0, total_chunks: 0, vector_index_ready: false });
    store.loadAll = async () => {};
    store.loading = false;

    const enqueueFiles = vi.fn();
    const wrapper = mount(KnowledgeView, {
      global: {
        provide: { [routerKey as symbol]: {} },
        stubs: {
          DocumentUpload: {
            name: "DocumentUpload",
            template: "<div data-test='stub-upload' />",
            methods: { enqueueFiles },
          },
        },
      },
    });

    const section = wrapper.find("section");
    await section.trigger("dragenter", { dataTransfer: { types: ["Files"] } });
    expect(wrapper.find('[data-test="kb-drop-overlay"]').exists()).toBe(true);

    await section.trigger("dragleave");
    expect(wrapper.find('[data-test="kb-drop-overlay"]').exists()).toBe(false);

    const file = new File(["hello"], "dragged.pdf", { type: "application/pdf" });
    await section.trigger("dragenter", { dataTransfer: { types: ["Files"] } });
    await section.trigger("drop", { dataTransfer: { files: [file], types: ["Files"] } });
    await Promise.resolve();
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test="kb-drop-overlay"]').exists()).toBe(false);
    expect(enqueueFiles).toHaveBeenCalledTimes(1);
    expect(enqueueFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["dragged.pdf"]);
  });

  it("点击「需要处理」统计卡可过滤索引失败文档，且选中就绪文档支持「新建综述任务」携带 docIds 跳转（#148 #2）", async () => {
    const routerPush = vi.fn();
    const wrapper = await mountWith(
      [
        doc({ id: "doc-ok", title: "正常论文", index_status: "ready" }),
        doc({ id: "doc-fail", title: "解析失败论文", index_status: "failed", failure_reason: "损坏" }),
      ],
      stats({ total_docs: 2, index_failed_count: 1 }),
      { routerPush },
    );

    const failedCard = wrapper.get('[data-test="kb-stat-failed"]');
    expect(failedCard.attributes("role")).toBe("button");
    await failedCard.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="document-row-doc-fail"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-doc-ok"]').exists()).toBe(false);

    // 取消失败筛选并勾选就绪文档发起新建综述任务
    await failedCard.trigger("click");
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-test="document-select-doc-ok"]').setValue(true);
    await wrapper.vm.$nextTick();

    const createTaskBtn = wrapper.get('[data-test="kb-create-task"]');
    expect(createTaskBtn.text()).toContain("已选 1 篇");
    await createTaskBtn.trigger("click");
    expect(routerPush).toHaveBeenCalledWith({
      name: "tasks",
      query: { action: "create", docIds: "doc-ok" },
    });
  });

  it("删除文档进行中给对应行加行级锁定态与加载图标，防止二次误点（Wave 3B）", async () => {
    let resolveRemove!: () => void;
    const wrapper = await mountWith([doc({ id: "doc-del", title: "待删论文" })]);
    const { useKnowledgeStore } = await import("@/stores/knowledge");
    const store = useKnowledgeStore();
    store.remove = vi.fn().mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveRemove = resolve; }),
    );

    await wrapper.get('[data-test="document-actions-doc-del"]').trigger("click");
    await wrapper.get('[data-test="document-delete-doc-del"]').trigger("click");
    await wrapper.get('[data-test="document-delete-confirm-doc-del"]').trigger("click");
    await wrapper.vm.$nextTick();

    const row = wrapper.get('[data-test="document-row-doc-del"]');
    expect(row.attributes("data-deleting")).toBe("true");
    expect(row.attributes("aria-busy")).toBe("true");
    expect(row.classes()).toContain("opacity-50");
    expect(wrapper.get('[data-test="document-actions-doc-del"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="document-actions-doc-del"] svg.animate-spin').exists()).toBe(true);

    resolveRemove();
    await Promise.resolve();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="document-row-doc-del"]').attributes("data-deleting")).toBeUndefined();
  });
});
