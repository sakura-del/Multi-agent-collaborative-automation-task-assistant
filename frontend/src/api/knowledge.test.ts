import { describe, expect, it, vi, beforeEach } from "vitest";

import { knowledgeApi } from "@/api/knowledge";

vi.mock("@/api/client", () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  },
}));

import api from "@/api/client";

const file = new File(["pdf-bytes"], "sample.pdf", { type: "application/pdf" });

function doc(overrides: Record<string, unknown> = {}) {
  return {
    id: "doc-1",
    title: "sample",
    doc_type: "pdf",
    index_status: "indexing",
    chunk_count: 0,
    created_at: new Date().toISOString(),
    source: "upload",
    original_name: "sample.pdf",
    failure_reason: null,
    ...overrides,
  };
}

/** 构造 axios 网络错误：请求已发出但未收到响应（响应丢失场景）。 */
function networkError() {
  const error = new Error("Network Error") as Error & {
    isAxiosError: boolean;
    code: string;
    response?: unknown;
  };
  error.isAxiosError = true;
  error.code = "ERR_NETWORK";
  error.response = undefined;
  return error;
}

function httpError(status: number, message: string) {
  const error = new Error(message) as Error & {
    isAxiosError: boolean;
    code: string;
    response?: unknown;
  };
  error.isAxiosError = true;
  error.code = "ERR_BAD_REQUEST";
  error.response = { status, data: { detail: message } };
  return error;
}

// 上传恢复契约（2026-11-30 生产事故修复）：
//   响应丢失时先按「最近同名文档」核对是否已入库，再重传一次；
//   服务端明确返回 4xx 时不重试；全部恢复失败才把可读错误抛给调用方。

describe("knowledgeApi.upload 断网自动恢复", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("正常上传：直接返回 201 文档", async () => {
    vi.mocked(api.post).mockResolvedValue({ status: 201, data: doc() });

    const result = await knowledgeApi.upload(file, "sample");

    expect(result.id).toBe("doc-1");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalled();
  });

  it("响应丢失但服务端已入库：按最近同名文档恢复，不重复上传", async () => {
    vi.mocked(api.post).mockRejectedValue(networkError());
    vi.mocked(api.get).mockResolvedValue({
      status: 200,
      data: { documents: [doc({ id: "doc-recovered", title: "sample" })] },
    });

    const result = await knowledgeApi.upload(file, "sample");

    expect(result.id).toBe("doc-recovered");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("两次都断网且未入库：重传一次后抛可读错误", async () => {
    vi.mocked(api.post).mockRejectedValue(networkError());
    vi.mocked(api.get).mockResolvedValue({ status: 200, data: { documents: [] } });

    await expect(knowledgeApi.upload(file, "sample")).rejects.toThrow(/网络连接中断/);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("服务端 4xx（非网络错误）不重试", async () => {
    vi.mocked(api.post).mockRejectedValue(httpError(422, "不支持的文档格式"));

    await expect(knowledgeApi.upload(file, "sample")).rejects.toThrow("不支持的文档格式");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalled();
  });
});

// 轮询契约（2026-12-01 生产事故修复）：后台解析期间瞬时断网不应把文档判失败。
describe("knowledgeApi.waitForReady 轮询容错", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("轮询遇到瞬时断网会重试，不把已完成的文档判失败", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce({ status: 200, data: doc({ index_status: "ready" }) });

    const result = await knowledgeApi.waitForReady("doc-1", { intervalMs: 1 });

    expect(result.index_status).toBe("ready");
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("连续断网超过阈值才抛错", async () => {
    vi.mocked(api.get).mockRejectedValue(networkError());

    await expect(
      knowledgeApi.waitForReady("doc-1", { intervalMs: 1, timeoutMs: 500 }),
    ).rejects.toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(6);
  });
});
