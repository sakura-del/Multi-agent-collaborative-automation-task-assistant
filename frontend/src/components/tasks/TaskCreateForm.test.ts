import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import TaskCreateForm from "@/components/tasks/TaskCreateForm.vue";
import type { CitationStyleOut } from "@/api/types";

vi.mock("@/api/client", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/api/knowledge", () => ({
  knowledgeApi: {
    upload: vi.fn(),
  },
}));

import api from "@/api/client";
import { knowledgeApi } from "@/api/knowledge";
import { saveTaskDraft, taskDraftStorageKey } from "@/lib/task-draft";

function mountForm(props: Record<string, unknown> = {}) {
  return mount(TaskCreateForm, {
    props: { pending: false, error: null, documents: [], ...props },
  });
}

function apiStyleRow(overrides: Partial<CitationStyleOut> = {}): CitationStyleOut {
  return {
    style_id: "gbt7714-2025-numeric",
    title: "GB/T 7714—2025（顺序编码制）",
    numbering: "citation-number",
    ordering: "citation-order",
    default_locale: "zh-CN",
    source: "preset",
    is_default: true,
    ...overrides,
  };
}

describe("TaskCreateForm · Stage 5A 左右双岛配置工坊", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api.get).mockRejectedValue(new Error("样式列表不可用"));
  });

  it("按 1:1 定稿图移除首屏旧关键词/文献数/四选一/推理模型块，并渲染双岛工坊核心结构", async () => {
    const wrapper = mountForm({ showCloseButton: true });
    await flushPromises();

    // 确认定稿图已删除的旧控件绝不出现在首屏 DOM 中
    expect(wrapper.find('[data-test="keyword-input"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="max-documents"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="offline"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="reference-library"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="model-select"]').exists()).toBe(false);

    // 确认左右双岛、3×2 预设、研究课题与范围、4 库、语料槽与管线预览到位
    expect(wrapper.find('[data-test="studio-left-island"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="studio-right-island"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="close-create-form"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="studio-scope"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="studio-dropzone"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="source-option-arxiv"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="source-option-pubmed"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="source-option-openalex"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="source-option-semantic_scholar"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("多智能体协同管线预览（4 智能体）");
    wrapper.unmount();
  });

  it("校验研究课题不少于 5 个字符，通过后自动推导关键词并组装规范化 payload", async () => {
    const wrapper = mountForm();
    await wrapper.get('[data-test="topic"]').setValue("短");
    await wrapper.get('[data-test="submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(wrapper.get('[data-test="validation-error"]').text()).toContain("5–200");

    await wrapper.get('[data-test="topic"]').setValue("图增强多智能体协同系统在科学发现中的机制研究");
    await wrapper
      .get('[data-test="studio-scope"]')
      .setValue("聚焦图神经网络建模、多智能体共识协议与可追溯证据抽取");
    await wrapper.get('[data-test="submit"]').trigger("click");

    const submitted = wrapper.emitted("submit");
    expect(submitted).toHaveLength(1);
    const payload = submitted![0][0] as Record<string, unknown>;
    expect(payload.topic).toBe("图增强多智能体协同系统在科学发现中的机制研究");
    expect(payload.workflow_preset).toBe("literature_review");
    expect(payload.max_documents).toBe(25);
    expect(Array.isArray(payload.keywords) && (payload.keywords as string[]).length).toBeGreaterThanOrEqual(1);
    expect(payload.idea_summary).toContain("图神经网络建模");
    expect(payload.literature_sources).toEqual(["arxiv", "pubmed", "openalex", "semantic_scholar"]);
    wrapper.unmount();
  });

  it("支持 5 类后端预设切换（验证引用 & 引文滚雪球按需输入）及「外文精译」触发对话", async () => {
    const wrapper = mountForm();
    expect(wrapper.find('[data-test="draft-text"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="seed-doi-input"]').exists()).toBe(false);

    // 切换至引文核验
    await wrapper.get('[data-test="preset-verify_citations"]').trigger("click");
    expect(wrapper.find('[data-test="draft-text"]').exists()).toBe(true);
    await wrapper.get('[data-test="submit"]').trigger("click");
    expect(wrapper.find('[data-test="validation-error"]').exists()).toBe(true);
    await wrapper.get('[data-test="draft-text"]').setValue("检索增强生成显著降低了临床报告幻觉率 [1]。");
    await wrapper.get('[data-test="submit"]').trigger("click");
    expect((wrapper.emitted("submit")![0][0] as { workflow_preset: string }).workflow_preset).toBe(
      "verify_citations",
    );

    // 切换至引文滚雪球
    await wrapper.get('[data-test="preset-citation_snowballing"]').trigger("click");
    expect(wrapper.find('[data-test="seed-doi-input"]').exists()).toBe(true);
    await wrapper.get('[data-test="topic"]').setValue("RAG 方法双向引文演化追踪研究");
    await wrapper.get('[data-test="seed-doi-input"]').setValue("10.48550/arXiv.2005.11401");
    await wrapper.get('[data-test="submit"]').trigger("click");
    const snowballPayload = wrapper.emitted("submit")![1][0] as {
      workflow_preset: string;
      seed_dois?: string[];
    };
    expect(snowballPayload.workflow_preset).toBe("citation_snowballing");
    expect(snowballPayload.seed_dois).toEqual(["10.48550/arXiv.2005.11401"]);

    // 点击「外文精译」触发 openTranslation
    await wrapper.get('[data-test="preset-paper_translation"]').trigger("click");
    expect(wrapper.emitted("openTranslation")).toHaveLength(1);
    wrapper.unmount();
  });

  it("右岛支持加载引用格式、切换仅限本地锁定语料与挂载/上传知识库文档", async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes("/citation-styles")) {
        return {
          data: {
            styles: [
              apiStyleRow(),
              apiStyleRow({ style_id: "apa-7th", title: "APA 7th", is_default: false }),
            ],
            default_style_id: "apa-7th",
          },
        };
      }
      throw new Error("not mocked");
    });
    vi.mocked(knowledgeApi.upload).mockResolvedValue({
      id: "doc-uploaded-1",
      title: "uploaded_paper.pdf",
      index_status: "ready",
    } as never);

    const wrapper = mountForm({
      documents: [
        { id: "doc-1", title: "multi_agent_survey.pdf" },
        { id: "doc-2", title: "refs.bib" },
      ],
    });
    await flushPromises();

    // 引用样式下拉自动选中后端 default_style_id
    expect((wrapper.get('[data-test="style-select"]').element as HTMLSelectElement).value).toBe("apa-7th");

    // 挂载知识库文档
    expect(wrapper.find('[data-test="studio-mounted-docs"]').exists()).toBe(true);
    await wrapper.get('[data-test="doc-doc-1"]').trigger("click");
    expect(wrapper.get('[data-test="doc-doc-1"]').attributes("aria-pressed")).toBe("true");

    // 开启仅限本地锁定语料 → 提交走 manual_collect 且不传外部检索源
    await wrapper.get('[data-test="local-locked-corpus-switch"]').trigger("click");
    await wrapper.get('[data-test="topic"]').setValue("本地锁定语料系统综述测试课题");
    await wrapper.get('[data-test="submit"]').trigger("click");
    const submitted = wrapper.emitted("submit")![0][0] as {
      corpus_mode?: string;
      document_ids?: string[];
      literature_sources?: string[];
    };
    expect(submitted.corpus_mode).toBe("manual_collect");
    expect(submitted.document_ids).toEqual(["doc-1"]);
    expect(submitted.literature_sources).toBeUndefined();

    // 选择参考文件上传自动挂载并派发 uploadedDocument
    const fakeFile = new File(["pdf-bytes"], "demo.pdf", { type: "application/pdf" });
    const fileInput = wrapper.get('input[type="file"]');
    Object.defineProperty(fileInput.element, "files", { value: [fakeFile], configurable: true });
    await fileInput.trigger("change");
    await flushPromises();
    expect(knowledgeApi.upload).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("uploadedDocument")).toHaveLength(1);
    wrapper.unmount();
  });

  it("支持保存草稿即时反馈、本地草稿恢复与点击返回指挥台", async () => {
    const wrapper = mountForm({ showCloseButton: true, draftUserId: "u-1" });
    await flushPromises();

    await wrapper.get('[data-test="topic"]').setValue("双岛工坊草稿保存校验课题");
    await wrapper.get('[data-test="save-draft-btn"]').trigger("click");
    expect(wrapper.get('[data-test="save-draft-btn"]').text()).toContain("✓ 草稿已保存");
    expect(localStorage.getItem(taskDraftStorageKey("u-1"))).toContain("双岛工坊草稿保存校验课题");

    await wrapper.get('[data-test="close-create-form"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();

    // 重新挂载应自动恢复本地草稿并允许清空
    saveTaskDraft("u-1", {
      workflowPreset: "research_gaps",
      topic: "恢复后的研究空白课题",
      keywords: [],
      keywordDraft: "",
      maxDocuments: 25,
      dateFrom: "",
      dateTo: "",
      language: "zh",
      synthesisStyle: "thematic",
      citationStyle: "gbt7714",
      offlineDataset: false,
      useReferenceLibrary: false,
      manualCollect: false,
      fullText: true,
      literatureSources: ["arxiv", "pubmed"],
      verifyReferences: true,
      modelSource: "platform",
      selectedCredential: "",
      selectedDocuments: [],
      draftText: "",
      seedDois: [],
      seedDraft: "",
      snowballDirection: "both",
    });

    const restoredWrapper = mountForm({ draftUserId: "u-1" });
    await flushPromises();
    expect(restoredWrapper.find('[data-test="draft-restored"]').exists()).toBe(true);
    expect((restoredWrapper.get('[data-test="topic"]').element as HTMLInputElement).value).toBe(
      "恢复后的研究空白课题",
    );
    await restoredWrapper.get('[data-test="draft-discard"]').trigger("click");
    expect((restoredWrapper.get('[data-test="topic"]').element as HTMLInputElement).value).toBe("");
    restoredWrapper.unmount();
  });

  it("Ctrl+Enter 快捷键触发提交，传入 initialSourceTaskId 时展现继承横幅", async () => {
    const wrapper = mountForm({
      initialPreset: "thesis_proposal",
      initialSourceTaskId: "t-parent-1",
      initialTopic: "继承开题报告课题示例",
    });
    await flushPromises();
    expect(wrapper.find('[data-test="proposal-inherit-hint"]').exists()).toBe(true);

    await wrapper.get("form").trigger("keydown", { key: "Enter", ctrlKey: true });
    const submitted = wrapper.emitted("submit")![0][0] as {
      source_task_id?: string;
      workflow_preset?: string;
    };
    expect(submitted.workflow_preset).toBe("thesis_proposal");
    expect(submitted.source_task_id).toBe("t-parent-1");
    wrapper.unmount();
  });
});
