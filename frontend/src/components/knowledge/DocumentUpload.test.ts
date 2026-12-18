import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";

import { knowledgeApi } from "@/api/knowledge";
import * as toastLib from "@/lib/toast";
import DocumentUpload from "@/components/knowledge/DocumentUpload.vue";
import DocumentTable from "@/components/knowledge/DocumentTable.vue";
import type { KnowledgeDocument } from "@/api/types";

vi.mock("@/api/client", () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  },
}));

// store 只做接线，真实上传逻辑由 api 层测试覆盖
const knowledgeStore = {
  documents: [],
  stats: null,
  loading: false,
  uploading: false,
  uploadProgress: 0,
  error: null as string | null,
  loadAll: vi.fn(),
  upload: vi.fn(),
  uploadBatch: vi.fn(),
  remove: vi.fn(),
};
vi.mock("@/stores/knowledge", () => ({
  useKnowledgeStore: () => knowledgeStore,
}));

import api from "@/api/client";

function pdfFile(name = "paper.pdf", sizeInBytes = 1024): File {
  const file = new File(["x"], name, { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: sizeInBytes });
  return file;
}

function documentRow(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    title: "RAG 综述",
    doc_type: "pdf",
    index_status: "ready",
    chunk_count: 42,
    created_at: "2026-10-18T03:00:00Z",
    source: "upload",
    original_name: "rag.pdf",
    failure_reason: null,
    ...overrides,
  };
}

/** happy-dom 下无法通过 trigger 设置 target.files，直接挂到 input 元素上 */
async function chooseFile(wrapper: ReturnType<typeof mount>, file: File) {
  const inputWrapper = wrapper.find('[data-test="document-file"]');
  Object.defineProperty(inputWrapper.element, "files", {
    value: [file],
    writable: false,
    configurable: true,
  });
  await inputWrapper.trigger("change");
}

describe("knowledge api", () => {
  it("builds multipart fields without setting the content type", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: documentRow() });

    await knowledgeApi.upload(pdfFile(), "RAG 综述", "recursive");

    const [url, body, config] = vi.mocked(api.post).mock.calls[0];
    expect(url).toBe("/knowledge/documents");
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("title")).toBe("RAG 综述");
    expect(form.get("strategy")).toBe("recursive");
    expect((form.get("file") as File).name).toBe("paper.pdf");
    // 边界由 Axios 生成；客户端不得写死 content-type，也不得传文件路径字段
    expect(form.get("file_path")).toBeNull();
    const headers = (config?.headers ?? {}) as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    // 大文件解析+向量化耗时较长，上传超时必须显著大于默认 15s
    expect(config?.timeout).toBeGreaterThanOrEqual(120000);
  });

  it("forwards upload progress to the caller", async () => {
    const onProgress = vi.fn();
    vi.mocked(api.post).mockImplementation(async (_url, _body, config) => {
      config?.onUploadProgress?.({ loaded: 50, total: 100 } as never);
      return { data: documentRow() };
    });

    await knowledgeApi.upload(pdfFile(), "RAG 综述", "recursive", onProgress);

    expect(onProgress).toHaveBeenCalledWith(50);
  });

  it("appends ref_id only when a reference id is provided", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: documentRow() });

    await knowledgeApi.upload(
      pdfFile(),
      "RAG 综述",
      "recursive",
      undefined,
      "doi:10.1000/xyz.1",
    );

    const form = vi.mocked(api.post).mock.calls[0][1] as FormData;
    expect(form.get("ref_id")).toBe("doi:10.1000/xyz.1");

    await knowledgeApi.upload(pdfFile(), "RAG 综述", "recursive");

    const omitted = vi.mocked(api.post).mock.calls[1][1] as FormData;
    // 无 ref_id 时不得发空字段：后端会把它当成真实引用键去关联
    expect(omitted.get("ref_id")).toBeNull();
    expect(omitted.has("ref_id")).toBe(false);
  });

  it("mirrors the read routes", async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { documents: [documentRow()] } });
    vi.mocked(api.delete).mockResolvedValue({ data: documentRow() });

    const list = await knowledgeApi.list();
    await knowledgeApi.remove("doc-1");

    expect(api.get).toHaveBeenCalledWith("/knowledge/documents");
    expect(api.delete).toHaveBeenCalledWith("/knowledge/documents/doc-1");
    expect(list.documents).toHaveLength(1);
  });
});

describe("DocumentUpload", () => {
  it("rejects unsupported extensions before uploading", async () => {
    const wrapper = mount(DocumentUpload);

    await chooseFile(wrapper, pdfFile("malware.exe"));
    await wrapper.find("form").trigger("submit");

    expect(knowledgeStore.upload).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="upload-error"]').text()).toContain("支持");
  });

  it("rejects files larger than 30 MB client-side", async () => {
    const wrapper = mount(DocumentUpload);

    await chooseFile(wrapper, pdfFile("huge.pdf", 31 * 1024 * 1024));
    await wrapper.find("form").trigger("submit");

    expect(knowledgeStore.upload).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="upload-error"]').text()).toContain("30 MB");
  });

  it("explains that CAJ is unsupported instead of a generic format error", async () => {
    const wrapper = mount(DocumentUpload);

    await chooseFile(wrapper, pdfFile("知网文献.caj"));
    await wrapper.find("form").trigger("submit");

    expect(knowledgeStore.upload).not.toHaveBeenCalled();
    // 后端只收 pdf/docx/md/txt：CAJ 必须给「先去官网下载 PDF」的可执行指引
    expect(wrapper.find('[data-test="upload-error"]').text()).toContain(
      "知网 CAJ 格式暂不支持，请先在官网下载 PDF 再上传",
    );
  });

  it("uploads with the chosen title and strategy, then refreshes the list", async () => {
    const wrapper = mount(DocumentUpload);

    await chooseFile(wrapper, pdfFile());
    await wrapper.find('[data-test="document-title"]').setValue("RAG 综述");
    await wrapper.find("form").trigger("submit");
    await wrapper.vm.$nextTick();

    expect(knowledgeStore.upload).toHaveBeenCalledTimes(1);
    expect(knowledgeStore.upload.mock.calls[0][1]).toBe("RAG 综述");
    expect(wrapper.emitted("uploaded")).toHaveLength(1);
  });

  it("shows the server error next to the form", async () => {
    const wrapper = mount(DocumentUpload);
    knowledgeStore.upload.mockRejectedValueOnce(new Error("文件签名校验失败"));

    await chooseFile(wrapper, pdfFile());
    await wrapper.find('[data-test="document-title"]').setValue("RAG 综述");
    await wrapper.find("form").trigger("submit");
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test="upload-error"]').text()).toBeTruthy();
  });

  it("分块策略选项以中文展示并保留标准 value", async () => {
    const wrapper = mount(DocumentUpload);
    const trigger = wrapper.get('[data-test="document-strategy"]');
    expect(trigger.text()).toContain("智能分段");

    await trigger.trigger("click");
    const menu = wrapper.get('[data-test="document-strategy-menu"]');
    const options = menu.findAll('[role="option"]');
    expect(options.map((o) => o.attributes("data-value"))).toEqual([
      "recursive",
      "fixed",
      "semantic",
    ]);
    expect(options[0].attributes("aria-selected")).toBe("true");
    expect(options[0].text()).toContain("智能分段");
    expect(options[0].text()).toContain("推荐");
    expect(options[1].text()).toContain("固定长度分段");
    expect(options[2].text()).toContain("按语义分段");

    await wrapper.get('[data-test="document-strategy-option-semantic"]').trigger("click");
    expect(wrapper.find('[data-test="document-strategy-menu"]').exists()).toBe(false);
    expect(trigger.text()).toContain("按语义分段");
  });

  it("分块策略下拉菜单支持 Escape 关闭", async () => {
    const wrapper = mount(DocumentUpload);
    const trigger = wrapper.get('[data-test="document-strategy"]');
    await trigger.trigger("click");
    expect(trigger.attributes("aria-expanded")).toBe("true");

    await wrapper.get('[data-test="document-strategy-menu"]').trigger("keydown", { key: "Escape" });
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="document-strategy-menu"]').exists()).toBe(false);
  });

  it("文件上传到 100% 且仍在等待服务端索引时展示阶段提示", () => {
    knowledgeStore.uploading = true;
    knowledgeStore.uploadProgress = 100;
    try {
      const wrapper = mount(DocumentUpload);
      expect(wrapper.find('[data-test="document-submit"]').text()).toContain("正在解析与索引");
    } finally {
      knowledgeStore.uploading = false;
      knowledgeStore.uploadProgress = 0;
    }
  });

  it("支持多文件选择：过滤非法格式展示忽略提示、渲染待上传队列并调用 uploadBatch", async () => {
    knowledgeStore.uploadBatch.mockResolvedValueOnce({ succeeded: 2, failed: 0 });
    const wrapper = mount(DocumentUpload);

    const inputWrapper = wrapper.find('[data-test="document-file"]');
    Object.defineProperty(inputWrapper.element, "files", {
      value: [pdfFile("a.pdf"), pdfFile("b.docx"), pdfFile("pic.png")],
      writable: false,
      configurable: true,
    });
    await inputWrapper.trigger("change");
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test="upload-queue"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="upload-skipped"]').text()).toContain("pic.png");
    expect((wrapper.find('[data-test="document-title"]').element as HTMLInputElement).disabled).toBe(
      true,
    );

    await wrapper.find("form").trigger("submit");
    await wrapper.vm.$nextTick();

    expect(knowledgeStore.uploadBatch).toHaveBeenCalledTimes(1);
    expect(knowledgeStore.uploadBatch.mock.calls[0][0]).toHaveLength(2);
    expect(wrapper.emitted("uploaded")).toHaveLength(1);
  });

  it("支持选择文件夹与拖拽文件进入队列，且部分失败时保留失败项", async () => {
    knowledgeStore.uploadBatch.mockImplementationOnce(async (items, _strategy, opts) => {
      opts?.onItemDone?.(items[0].id, true);
      opts?.onItemDone?.(items[1].id, false, "索引超时");
      return { succeeded: 1, failed: 1 };
    });

    const wrapper = mount(DocumentUpload);
    const folderInput = wrapper.find('[data-test="document-folder-input"]');
    Object.defineProperty(folderInput.element, "files", {
      value: [pdfFile("ok.pdf"), pdfFile("bad.pdf")],
      writable: false,
      configurable: true,
    });
    await folderInput.trigger("change");
    await wrapper.vm.$nextTick();

    await wrapper.find("form").trigger("submit");
    await wrapper.vm.$nextTick();

    const queueText = wrapper.find('[data-test="upload-queue"]').exists()
      ? wrapper.find('[data-test="upload-queue"]').text()
      : wrapper.text();
    expect(queueText).toContain("索引超时");
    expect(wrapper.find('[data-test="upload-error"]').text()).toContain("1 篇");

    // 卡片级拖拽加入新文件
    await wrapper.find('[data-test="document-upload"]').trigger("drop", {
      dataTransfer: { files: [pdfFile("drop.md")] },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="upload-queue"]').text()).toContain("drop.md");
  });
});

describe("DocumentTable", () => {
  it("shows title, type, status, chunks and created time", () => {
    const wrapper = mount(DocumentTable, {
      props: { documents: [documentRow()] },
    });

    const row = wrapper.find('[data-test="document-row-doc-1"]');
    expect(row.text()).toContain("RAG 综述");
    // 类型用徽标展示（`pdf` → `PDF`，2026-10-23 重设计）
    expect(row.text()).toContain("PDF");
    expect(row.text()).toContain("42");
    // 来源列在「来源全相同」时隐藏（实测 11 篇全是 upload，该列无信息量）
    expect(row.text()).not.toContain("upload");
    expect(wrapper.find('[data-test="doc-col-source"]').exists()).toBe(false);
  });

  it("keeps the source column in list view when sources actually differ", () => {
    const wrapper = mount(DocumentTable, {
      props: {
        viewMode: "list",
        documents: [
          documentRow(),
          { ...documentRow(), id: "doc-2", source: "arxiv", title: "另一篇" },
        ],
      },
    });

    expect(wrapper.find('[data-test="doc-col-source"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="document-row-doc-2"]').text()).toContain("arxiv");
  });

  it("requires confirmation inside action menu before deleting", async () => {
    const wrapper = mount(DocumentTable, {
      props: { documents: [documentRow()] },
    });

    await wrapper.find('[data-test="document-actions-doc-1"]').trigger("click");
    await wrapper.find('[data-test="document-delete-doc-1"]').trigger("click");
    expect(wrapper.emitted("remove")).toBeUndefined();

    await wrapper.find('[data-test="document-delete-confirm-doc-1"]').trigger("click");
    expect(wrapper.emitted("remove")).toEqual([["doc-1"]]);
  });

  it("删除确认支持点击取消安全收回且不触发 remove", async () => {
    const wrapper = mount(DocumentTable, {
      props: { documents: [documentRow()] },
    });

    await wrapper.find('[data-test="document-actions-doc-1"]').trigger("click");
    await wrapper.find('[data-test="document-delete-doc-1"]').trigger("click");
    expect(wrapper.find('[data-test="document-delete-confirm-doc-1"]').exists()).toBe(true);
    await wrapper.find('[data-test="document-delete-cancel-doc-1"]').trigger("click");

    expect(wrapper.emitted("remove")).toBeUndefined();
    expect(wrapper.find('[data-test="document-delete-confirm-doc-1"]').exists()).toBe(false);
  });

  it("shows a concise failure reason without a stack trace", () => {
    const wrapper = mount(DocumentTable, {
      props: {
        documents: [
          documentRow({
            index_status: "failed",
            chunk_count: 0,
            failure_reason: "文档索引失败：不支持的文档类型",
          }),
        ],
      },
    });

    const text = wrapper.find('[data-test="document-row-doc-1"]').text();
    expect(text).toContain("索引失败");
    expect(text).toContain("不支持的文档类型");
    expect(text).not.toContain("Traceback");
  });

  it("Wave 3A：分块策略展示场景说明，多文件被忽略时支持展开查看全部明细", async () => {
    const wrapper = mount(DocumentUpload);

    expect(wrapper.get('[data-test="strategy-hint"]').text()).toContain("通用学术论文首选");
    await wrapper.get('[data-test="document-strategy"]').trigger("click");
    await wrapper.get('[data-test="document-strategy-option-semantic"]').trigger("click");
    expect(wrapper.get('[data-test="strategy-hint"]').text()).toContain("公式密集");

    const fileInput = wrapper.get('[data-test="document-file"]');
    const bad1 = new File(["x"], "paper1.caj", { type: "application/octet-stream" });
    const bad2 = new File(["y"], "virus.exe", { type: "application/octet-stream" });
    Object.defineProperty(fileInput.element, "files", {
      value: [bad1, bad2],
      configurable: true,
    });
    await fileInput.trigger("change");
    await wrapper.vm.$nextTick();

    const toggle = wrapper.get('[data-test="upload-skipped-toggle"]');
    expect(toggle.text()).toContain("查看全部 2 项");
    expect(wrapper.find('[data-test="upload-skipped-list"]').exists()).toBe(false);

    await toggle.trigger("click");
    const listText = wrapper.get('[data-test="upload-skipped-list"]').text();
    expect(listText).toContain("paper1.caj");
    expect(listText).toContain("virus.exe");
  });

  it("Wave 3B：清空队列与移除单文件提供 5 秒可撤回恢复", async () => {
    const toastSpy = vi.spyOn(toastLib, "toastInfo");
    const wrapper = mount(DocumentUpload);

    const f1 = pdfFile("alpha.pdf");
    const f2 = pdfFile("beta.pdf");
    const fileInput = wrapper.get('[data-test="document-file"]');
    Object.defineProperty(fileInput.element, "files", {
      value: [f1, f2],
      configurable: true,
    });
    await fileInput.trigger("change");
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="upload-queue"]').exists()).toBe(true);

    // 移除单文件后可从 Toast 撤回
    await wrapper.get('button[aria-label="移除该文件"]').trigger("click");
    expect(wrapper.text()).not.toContain("alpha.pdf");
    const undoSingle = toastSpy.mock.calls.at(-1)?.[1]?.action as
      | { label: string; onClick: () => void }
      | undefined;
    expect(undoSingle?.label).toBe("撤回");
    undoSingle?.onClick();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("alpha.pdf");

    // 清空整个队列后可从 Toast 撤回完整列表
    await wrapper.get('[data-test="upload-queue-clear"]').trigger("click");
    expect(wrapper.find('[data-test="upload-queue"]').exists()).toBe(false);
    const undoClear = toastSpy.mock.calls.at(-1)?.[1]?.action as
      | { label: string; onClick: () => void }
      | undefined;
    expect(undoClear?.label).toBe("撤回");
    undoClear?.onClick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="upload-queue"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("alpha.pdf");
    expect(wrapper.text()).toContain("beta.pdf");
  });
});
