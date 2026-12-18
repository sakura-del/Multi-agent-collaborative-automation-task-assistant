import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import TaskCorpusPanel from "@/components/tasks/TaskCorpusPanel.vue";
import type { CorpusItem, CorpusListOut, KnowledgeDocument } from "@/api/types";

// 语料锁定面板（2026-11-30 语料锁定计划 §5）。
// 锁的是「清单怎么渲染、状态徽标怎么变、什么时候允许锁定、上传后打哪个接口」，
// 不锁版式细节；后端配对/锁定语义由 backend/tests/test_task_corpus.py 负责。
const toastSuccess = vi.fn();
const toastInfo = vi.fn();

vi.mock("@/api/tasks", () => ({
  taskApi: {
    getTaskCorpus: vi.fn(),
    addTaskCorpusItems: vi.fn(),
    matchTaskCorpusDocs: vi.fn(),
    confirmTaskCorpus: vi.fn(),
  },
}));
vi.mock("@/api/knowledge", () => ({
  knowledgeApi: {
    upload: vi.fn(),
    waitForReady: vi.fn(),
    findRecentUpload: vi.fn(),
  },
}));
vi.mock("@/api/references", () => ({
  importReferences: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toastSuccess: (...args: unknown[]) => toastSuccess(...args),
  toastInfo: (...args: unknown[]) => toastInfo(...args),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toast: vi.fn(),
}));

// store 只做接线：候选下拉读取 documents，上传后调用 loadAll
const knowledgeStore = {
  documents: [] as KnowledgeDocument[],
  loadAll: vi.fn(),
};
vi.mock("@/stores/knowledge", () => ({
  useKnowledgeStore: () => knowledgeStore,
}));

import { knowledgeApi } from "@/api/knowledge";
import { taskApi } from "@/api/tasks";

const mocked = vi.mocked(taskApi);
const mockedKnowledge = vi.mocked(knowledgeApi);

function corpusItem(overrides: Partial<CorpusItem> = {}): CorpusItem {
  return {
    item_id: "item-1",
    title: "多智能体协作综述",
    authors: ["张三", "李四"],
    year: 2024,
    journal: "软件学报",
    doi: "10.1234/jos.2024.001",
    url: "https://example.com/paper-1",
    abstract: null,
    status: "fulltext_ready",
    doc_id: "doc-1",
    doc_title: "paper-1.pdf",
    ...overrides,
  };
}

function corpusList(
  items: CorpusItem[],
  searchTerms: string[] = [],
  searchQueries: string[] = [],
): CorpusListOut {
  return {
    items,
    total: items.length,
    pending_pdf: items.filter((item) => item.status === "pending_pdf").length,
    fulltext_ready: items.filter((item) => item.status === "fulltext_ready").length,
    abstract_only: items.filter((item) => item.status === "abstract_only").length,
    search_terms: searchTerms,
    search_queries: searchQueries,
  };
}

function knowledgeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-9",
    title: "paper",
    doc_type: "pdf",
    index_status: "ready",
    chunk_count: 12,
    created_at: "2026-11-30T03:00:00Z",
    source: "upload",
    original_name: "paper.pdf",
    failure_reason: null,
    ...overrides,
  };
}

function pdfFile(name = "paper.pdf", sizeInBytes = 1024): File {
  const file = new File(["x"], name, { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: sizeInBytes });
  return file;
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(TaskCorpusPanel, {
    props: { taskId: "task-1", topic: "多智能体协作", ...props },
  });
}

/** happy-dom 下无法通过 trigger 设置 target.files，直接挂到 input 元素上 */
async function chooseFiles(wrapper: ReturnType<typeof mount>, files: File[]) {
  const input = wrapper.find('[data-test="corpus-file-input"]');
  Object.defineProperty(input.element, "files", {
    value: files,
    writable: false,
    configurable: true,
  });
  await input.trigger("change");
}

beforeEach(() => {
  vi.clearAllMocks();
  knowledgeStore.documents = [];
  knowledgeStore.loadAll.mockResolvedValue(undefined);
  mocked.getTaskCorpus.mockResolvedValue(corpusList([]));
  mocked.matchTaskCorpusDocs.mockResolvedValue({ matched: [], unmatched_document_ids: [] });
  mocked.confirmTaskCorpus.mockResolvedValue(corpusList([]));
  // 上传端点现在「立即 201 + 后台解析」：默认桩直接返回 ready，避免每个用例都要写
  mockedKnowledge.waitForReady.mockImplementation(async (docId: string) =>
    knowledgeDoc({ id: docId }),
  );
  mockedKnowledge.findRecentUpload.mockResolvedValue(null as never);
});

describe("TaskCorpusPanel 清单渲染与状态徽标", () => {
  it("按题录渲染清单行，题名新窗口直达原页并标出配对状态", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem(),
        corpusItem({
          item_id: "item-2",
          title: "证据约束生成",
          authors: ["王五"],
          year: 2023,
          url: "https://example.com/paper-2",
          status: "pending_pdf",
          doc_id: null,
          doc_title: null,
        }),
        corpusItem({
          item_id: "item-3",
          title: "引用可追溯性",
          authors: [],
          year: null,
          url: null,
          journal: null,
          status: "abstract_only",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    expect(mocked.getTaskCorpus).toHaveBeenCalledWith("task-1");
    expect(wrapper.findAll('[data-test^="corpus-row-"]')).toHaveLength(3);

    const statuses = wrapper
      .findAll('[data-test="corpus-status"]')
      .map((node) => node.text());
    expect(statuses).toEqual(["✓ 全文就绪", "待传 PDF", "仅用摘要"]);

    const link = wrapper.find('[data-test="corpus-title-link"]');
    expect(link.text()).toBe("多智能体协作综述");
    expect(link.attributes("href")).toBe("https://example.com/paper-1");
    expect(link.attributes("target")).toBe("_blank");

    expect(wrapper.find('[data-test="corpus-bound-doc"]').text()).toContain("paper-1.pdf");
    expect(wrapper.find('[data-test="corpus-summary"]').text()).toContain("共 3 篇");
    // 作者未录入时不留空单元格
    expect(wrapper.text()).toContain("作者未录入");
  });

  it("加载失败时给出重试入口", async () => {
    mocked.getTaskCorpus.mockRejectedValueOnce(new Error("网络不可用"));

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-load-error"]').text()).toContain("网络不可用");
    mocked.getTaskCorpus.mockResolvedValueOnce(corpusList([corpusItem()]));
    await wrapper.find('[data-test="corpus-retry"]').trigger("click");
    await flushPromises();

    expect(wrapper.findAll('[data-test^="corpus-row-"]')).toHaveLength(1);
  });
});

describe("TaskCorpusPanel 确认锁定按钮", () => {
  it("还有待传 PDF 时禁用并说明原因，移除该条目后启用", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem(),
        corpusItem({
          item_id: "item-2",
          title: "证据约束生成",
          status: "pending_pdf",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    const confirm = wrapper.find('[data-test="corpus-confirm"]');
    expect(confirm.attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="corpus-confirm-hint"]').text()).toContain(
      "还有 1 篇待传 PDF",
    );

    await wrapper.find('[data-test="corpus-row-item-2"] [data-test="corpus-remove"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-confirm"]').attributes("disabled")).toBeUndefined();
    expect(wrapper.find('[data-test="corpus-confirm"]').text()).toContain("共 1 篇全文 + 0 篇摘要");
    expect(wrapper.find('[data-test="corpus-confirm-hint"]').exists()).toBe(false);
  });

  it("清单为空时不允许锁定，并提示先导入题录", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="corpus-confirm"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="corpus-confirm-hint"]').text()).toContain("先导入题录");
  });

  it("「改仅用摘要」暂存后徽标变化，确认时把条目 ID 交给后端", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({
          item_id: "item-2",
          title: "证据约束生成",
          abstract: "本文提出证据约束生成方法……",
          status: "pending_pdf",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('[data-test="corpus-mark-abstract"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-status"]').text()).toBe("仅用摘要");
    expect(wrapper.find('[data-test="corpus-undo-abstract"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="corpus-confirm"]').text()).toContain("0 篇全文 + 1 篇摘要");

    await wrapper.find('[data-test="corpus-confirm"]').trigger("click");
    await flushPromises();

    expect(mocked.confirmTaskCorpus).toHaveBeenCalledWith("task-1", ["item-2"], []);
    expect(wrapper.emitted("confirmed")).toHaveLength(1);
    expect(toastSuccess).toHaveBeenCalled();
  });

  it("服务端已是「仅用摘要」的条目，确认时同样允许通过", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({
          item_id: "item-3",
          title: "引用可追溯性",
          abstract: "摘要内容",
          status: "abstract_only",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('[data-test="corpus-confirm"]').trigger("click");
    await flushPromises();

    expect(mocked.confirmTaskCorpus).toHaveBeenCalledWith("task-1", ["item-3"], []);
  });

  it("确认失败时展示后端原因且不触发刷新", async () => {
    mocked.getTaskCorpus.mockResolvedValue(corpusList([corpusItem()]));
    mocked.confirmTaskCorpus.mockRejectedValueOnce(new Error("锁定语料为空"));

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('[data-test="corpus-confirm"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-confirm-error"]').text()).toContain("锁定语料为空");
    expect(wrapper.emitted("confirmed")).toBeUndefined();
  });
});

describe("TaskCorpusPanel 全文上传与自动配对", () => {
  it("选择 PDF 上传后自动调用 match-docs 并刷新清单", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({
          item_id: "item-2",
          title: "证据约束生成",
          status: "pending_pdf",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );
    mockedKnowledge.upload.mockImplementation(async (_file, title, _strategy, onProgress) => {
      onProgress?.(100);
      return knowledgeDoc({ title: String(title) });
    });

    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [pdfFile()]);
    await flushPromises();

    // 上传走既有知识库管线，标题取文件名；参数形状与 DocumentUpload 一致
    expect(mockedKnowledge.upload).toHaveBeenCalledWith(
      expect.any(File),
      "paper",
      "recursive",
      expect.any(Function),
    );
    // 上传完必须自动配对，否则用户得自己猜该点哪一行
    expect(mocked.matchTaskCorpusDocs).toHaveBeenCalledWith("task-1", ["doc-9"], {});
    // 配对后重拉清单（挂载时一次 + 配对后一次）
    expect(mocked.getTaskCorpus).toHaveBeenCalledTimes(2);
    expect(knowledgeStore.loadAll).toHaveBeenCalled();
  });

  it("后端立即返回 indexing 时先等后台解析就绪，再用就绪文档配对", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({
          item_id: "item-2",
          title: "证据约束生成",
          status: "pending_pdf",
          doc_id: null,
          doc_title: null,
        }),
      ]),
    );
    mockedKnowledge.upload.mockResolvedValue(
      knowledgeDoc({ id: "doc-async", index_status: "indexing", chunk_count: 0 }),
    );
    mockedKnowledge.waitForReady.mockResolvedValueOnce(knowledgeDoc({ id: "doc-async" }));

    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [pdfFile()]);
    await flushPromises();

    expect(mockedKnowledge.waitForReady).toHaveBeenCalledWith("doc-async");
    expect(mocked.matchTaskCorpusDocs).toHaveBeenCalledWith("task-1", ["doc-async"], {});
  });

  it("后台解析失败时提示具体原因且不进行配对", async () => {
    mockedKnowledge.upload.mockResolvedValue(
      knowledgeDoc({ id: "doc-bad", index_status: "indexing", chunk_count: 0 }),
    );
    mockedKnowledge.waitForReady.mockRejectedValueOnce(
      new Error("文档解析失败：扫描件无文本层"),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [pdfFile()]);
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-upload-error"]').text()).toContain(
      "扫描件无文本层",
    );
    expect(mocked.matchTaskCorpusDocs).not.toHaveBeenCalled();
  });

  it("轮询断网后核对到已入库文档，不误报失败并正常配对", async () => {
    mockedKnowledge.upload.mockResolvedValue(
      knowledgeDoc({ id: "doc-net-lost", index_status: "indexing" }),
    );
    mockedKnowledge.waitForReady.mockRejectedValueOnce(new Error("Network Error"));
    mockedKnowledge.findRecentUpload.mockResolvedValueOnce(
      knowledgeDoc({ id: "doc-net-lost", index_status: "ready" }),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [pdfFile()]);
    await flushPromises();

    expect(mockedKnowledge.findRecentUpload).toHaveBeenCalledWith("paper");
    expect(mocked.matchTaskCorpusDocs).toHaveBeenCalledWith("task-1", ["doc-net-lost"], {});
    expect(wrapper.find('[data-test="corpus-upload-error"]').exists()).toBe(false);
  });

  it("整夹拖拽上传同样触发配对", async () => {
    mockedKnowledge.upload.mockResolvedValue(knowledgeDoc());

    const wrapper = mountPanel();
    await flushPromises();

    // happy-dom 的 DragEvent 不保证透传 dataTransfer：手工构造事件并挂上属性，
    // 这样走到的是真实 @drop 处理器而不是测试专用入口
    const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: unknown;
    };
    Object.defineProperty(dropEvent, "dataTransfer", {
      value: { items: [], files: [pdfFile("论文全文.pdf")] },
    });
    wrapper.find('[data-test="corpus-dropzone"]').element.dispatchEvent(dropEvent);
    await flushPromises();

    expect(mockedKnowledge.upload).toHaveBeenCalledTimes(1);
    expect(mocked.matchTaskCorpusDocs).toHaveBeenCalledWith("task-1", ["doc-9"], {});
  });

  it("知网 CAJ 被拦下并给出转 PDF 指引", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [new File(["x"], "论文.caj", { type: "application/octet-stream" })]);
    await flushPromises();

    expect(mockedKnowledge.upload).not.toHaveBeenCalled();
    expect(mocked.matchTaskCorpusDocs).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="corpus-skipped"]').text()).toContain("CAJ");
  });

  it("配对失败只提示错误，不回滚已上传文档", async () => {
    mockedKnowledge.upload.mockResolvedValue(knowledgeDoc());
    mocked.matchTaskCorpusDocs.mockRejectedValueOnce(new Error("配对服务不可用"));

    const wrapper = mountPanel();
    await flushPromises();

    await chooseFiles(wrapper, [pdfFile()]);
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-upload-error"]').text()).toContain(
      "文档已上传，但自动配对失败",
    );
    expect(mockedKnowledge.upload).toHaveBeenCalledTimes(1);
  });
});

describe("TaskCorpusPanel 知网检索式", () => {
  it("展示任务关键词（不是标题），按知网规则构造检索式并直接打开知网检索", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([corpusItem()], ["运动手环", "低功耗设计"]),
    );

    const wrapper = mountPanel({ topic: "基于 STM32 运动手环设计与实现的智能监测系统" });
    await flushPromises();

    const chips = wrapper.findAll('[data-test^="corpus-search-term-"]');
    expect(chips.map((node) => node.text())).toEqual(["运动手环", "低功耗设计"]);
    // 任务标题只是完整研究主题，不能混进检索词
    expect(wrapper.find('[data-test="corpus-search-terms"]').text()).not.toContain("STM32");
    // 没有技术锚点时用主题字段或运算（实测比关键词 AND 更能出结果）
    expect(wrapper.find('[data-test="corpus-cnki-expression"]').text()).toContain(
      "运动手环 + 低功耗设计",
    );
    expect(wrapper.find('[data-test="corpus-cnki-expression"]').text()).toContain("主题·或运算");

    await wrapper.find('[data-test="corpus-copy-search-terms"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("运动手环 + 低功耗设计");

    await wrapper.find('[data-test="corpus-open-search"]').trigger("click");
    expect(open).toHaveBeenCalledWith(
      `https://kns.cnki.net/kns8s/defaultresult/index?korder=SU&kw=${encodeURIComponent(
        "运动手环 + 低功耗设计",
      )}&crossids=YSTT4HG0,LSTPFY1C,JUP3MUPD`,
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("含技术锚点时用篇关摘做「锚点 * 概念组合」检索", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([], [
        "STM32微控制器",
        "运动手环设计",
        "智能穿戴设备",
        "嵌入式系统实现",
        "STM32 microcontroller",
        "wearable health monitoring",
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    // 实测：STM32 * (运动手环设计 + 智能穿戴设备) 在知网命中 43 条，首条即目标文献
    expect(wrapper.find('[data-test="corpus-cnki-expression"]').text()).toContain(
      "STM32 * (运动手环设计 + 智能穿戴设备)",
    );
    expect(wrapper.find('[data-test="corpus-cnki-expression"]').text()).toContain(
      "篇关摘·锚点组合",
    );

    await wrapper.find('[data-test="corpus-open-search"]').trigger("click");
    expect(open).toHaveBeenCalledWith(
      `https://kns.cnki.net/kns8s/defaultresult/index?korder=TKA&kw=${encodeURIComponent(
        "STM32 * (运动手环设计 + 智能穿戴设备)",
      )}&crossids=YSTT4HG0,LSTPFY1C,JUP3MUPD`,
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("含空格或特殊符号的关键词按知网规则加半角引号", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([], ["STM32 microcontroller", "运动手环设计", "8-姜酚"]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    // STM32 识别为锚点；8-姜酚 含连字符必须加半角引号
    expect(wrapper.find('[data-test="corpus-cnki-expression"]').text()).toContain(
      "STM32 * (运动手环设计 + '8-姜酚')",
    );

    await wrapper.find('[data-test="corpus-copy-search-terms"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("STM32 * (运动手环设计 + '8-姜酚')");
  });

  it("检索式超过知网 120 字符上限时按顺序截断", async () => {
    const manyTerms = Array.from({ length: 12 }, (_, index) => `关键词${index}一二三四五六`);
    mocked.getTaskCorpus.mockResolvedValue(corpusList([], manyTerms));

    const wrapper = mountPanel();
    await flushPromises();

    const expression = wrapper.find('[data-test="corpus-cnki-expression"] code').text();
    expect(expression.length).toBeLessThanOrEqual(120);
    const parts = expression.split(" + ");
    // 保留前若干个关键词，且最后一个词完整（不截断到半个词）
    expect(manyTerms).toContain(parts[parts.length - 1]);
    expect(parts.length).toBeLessThan(manyTerms.length);
  });

  it("没有关键词时禁用检索按钮，不拿标题冒充检索词", async () => {
    mocked.getTaskCorpus.mockResolvedValue(corpusList([]));

    const wrapper = mountPanel({ topic: "基于 STM32 运动手环设计与实现的智能监测系统" });
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-search-terms"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="corpus-copy-search-terms"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="corpus-open-search"]').attributes("disabled")).toBeDefined();
  });

  it("后端下发子维度检索式时提供单独的子维度检索入口", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList(
        [],
        ["多智能体协作", "任务编排"],
        ["multi-agent task orchestration", "multi-agent scheduling"],
      ),
    );

    const wrapper = mountPanel();
    await flushPromises();

    const subtopic = wrapper.find('[data-test="corpus-cnki-option-subtopic-0"]');
    expect(subtopic.exists()).toBe(true);
    // 含连字符的词按知网规则加半角引号
    expect(subtopic.text()).toContain("'multi-agent' + task + orchestration");
    expect(subtopic.text()).toContain("子维度 1");

    await wrapper.find('[data-test="corpus-cnki-open-subtopic-0"]').trigger("click");
    expect(open).toHaveBeenCalledWith(
      `https://kns.cnki.net/kns8s/defaultresult/index?korder=SU&kw=${encodeURIComponent(
        "'multi-agent' + task + orchestration",
      )}&crossids=YSTT4HG0,LSTPFY1C,JUP3MUPD`,
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });
  it("精确/宽泛检索的词条可单独点击复制（复制原始词，不带引号）", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([], ["STM32微控制器", "运动手环设计", "智能穿戴设备", "8-姜酚"]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    const preciseTerms = wrapper.findAll('[data-test^="corpus-cnki-term-precise-"]');
    expect(preciseTerms.map((node) => node.text())).toEqual([
      "STM32",
      "运动手环设计",
      "智能穿戴设备",
    ]);

    await wrapper.find('[data-test="corpus-cnki-term-precise-1"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenLastCalledWith("运动手环设计");

    // 宽泛档包含全部关键词；带特殊符号的词复制原始词（不是加引号的检索式片段）
    const balancedTerms = wrapper.findAll('[data-test^="corpus-cnki-term-balanced-"]');
    expect(balancedTerms.map((node) => node.text())).toContain("8-姜酚");
    const specialIndex = balancedTerms.findIndex((node) => node.text() === "8-姜酚");
    await wrapper
      .find(`[data-test="corpus-cnki-term-balanced-${specialIndex}"]`)
      .trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenLastCalledWith("8-姜酚");
  });
});

describe("TaskCorpusPanel 复制题名（WebVPN 下载用）", () => {
  function stubClipboard() {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    return writeText;
  }

  it("一键复制全部待下载题名（每行一条，去重且跳过已暂存移除项）", async () => {
    const writeText = stubClipboard();
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({ item_id: "item-1", title: "基于STM32的智能运动健康监测手环设计" }),
        corpusItem({ item_id: "item-2", title: "基于STM32的居家老人智能检测手环设计" }),
        corpusItem({ item_id: "item-3", title: "基于STM32的智能运动健康监测手环设计" }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('[data-test="corpus-copy-all-titles"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith(
      "基于STM32的智能运动健康监测手环设计\n基于STM32的居家老人智能检测手环设计",
    );
    expect(toastSuccess).toHaveBeenCalled();
  });

  it("逐行复制题名，便于粘贴到知网/维普检索下载", async () => {
    const writeText = stubClipboard();
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({ item_id: "item-1", title: "多智能体协作综述" }),
        corpusItem({ item_id: "item-2", title: "证据约束生成", url: null }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('[data-test="corpus-copy-title-item-2"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith("证据约束生成");
    expect(toastSuccess).toHaveBeenCalled();
  });

  it("清单为空时不渲染复制全部按钮", async () => {
    mocked.getTaskCorpus.mockResolvedValue(corpusList([]));

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="corpus-copy-all-titles"]').exists()).toBe(false);
  });

  it("Wave 3A：已有导入题录时步骤 1 自动收折为单行摘要并支持手动重新展开", async () => {
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({ item_id: "i1", title: "文献 A" }),
        corpusItem({ item_id: "i2", title: "文献 B" }),
      ]),
    );

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.get('[data-test="corpus-step1-summary"]').text()).toContain("已导入 2 条题录");
    const toggle = wrapper.get('[data-test="corpus-step1-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-test="corpus-step1-summary"]').exists()).toBe(false);
  });

  it("Wave 3B：手动关联 PDF 期间行内即时展现「关联中（文档名）」与加载态", async () => {
    knowledgeStore.documents = [knowledgeDoc({ id: "doc-9", title: "实验全文.pdf" })];
    mocked.getTaskCorpus.mockResolvedValue(
      corpusList([
        corpusItem({ item_id: "i1", status: "pending_pdf", doc_id: null, doc_title: null }),
      ]),
    );
    let resolveMatch!: (v: unknown) => void;
    mocked.matchTaskCorpusDocs.mockImplementationOnce(
      () => new Promise((r) => { resolveMatch = r; }) as never,
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-test="corpus-bind-i1"]').trigger("click");
    await wrapper.get('[data-test="corpus-bind-i1-option-doc-9"]').trigger("click");
    await wrapper.vm.$nextTick();

    const badge = wrapper.get('[data-test="corpus-status"]');
    expect(badge.text()).toContain("关联中（实验全文.pdf）");
    expect(badge.find("svg.animate-spin").exists()).toBe(true);

    resolveMatch({});
    await flushPromises();
  });
});
