import api from "./client";
import type {
  ChunkStrategy,
  KnowledgeDocument,
  KnowledgeDocumentList,
  KnowledgeSearchInput,
  KnowledgeSearchOut,
  KnowledgeStats,
} from "./types";

// 知识库 API：multipart 上传（边界由 Axios 生成，客户端不写 content-type）
export const knowledgeApi = {
  upload: (
    file: File,
    title: string,
    strategy: ChunkStrategy = "recursive",
    onProgress?: (percent: number) => void,
    /**
     * 关联引用库条目的引用标识（全文获取 Phase B · Task B1）：
     * `doi:<归一化 DOI>` 或标题；为空时不传，后端按 DOI → 标题自行关联。
     */
    refId?: string | null
  ) => {
    const form = new FormData();
    form.append("file", file);
    form.append("title", title);
    form.append("strategy", strategy);
    if (refId) {
      form.append("ref_id", refId);
    }
    return api
      .post<KnowledgeDocument>("/knowledge/documents", form, {
        // 大文件（≤30MB）需完成解析、分块与向量嵌入，显式放宽至 180s
        timeout: 180000,
        onUploadProgress: (event) => {
          const total = event.total ?? 0;
          if (onProgress && total > 0) {
            onProgress(Math.round(((event.loaded ?? 0) / total) * 100));
          }
        },
      })
      .then((response) => response.data);
  },

  list: () =>
    api.get<KnowledgeDocumentList>("/knowledge/documents").then((response) => response.data),

  /** 取单个文档：上传后轮询解析进度用。 */
  get: (docId: string) =>
    api.get<KnowledgeDocument>(`/knowledge/documents/${docId}`).then((response) => response.data),

  /**
   * 轮询后台解析结果：`ready` 返回文档；`failed` 抛错（带失败原因）。
   *
   * 上传端点现在立即返回 201（`index_status="indexing"`），解析/分块/embedding
   * 在后台跑。大 PDF 可能要几分钟，所以默认最多等 10 分钟；超时不算失败 ——
   * 任务仍在后台继续，提示用户稍后到「知识库」查看即可。
   */
  waitForReady: async (
    docId: string,
    options: {
      timeoutMs?: number;
      intervalMs?: number;
      onTick?: (doc: KnowledgeDocument) => void;
    } = {}
  ): Promise<KnowledgeDocument> => {
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    const intervalMs = options.intervalMs ?? 2000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const doc = await knowledgeApi.get(docId);
      options.onTick?.(doc);
      if (doc.index_status === "ready") {
        return doc;
      }
      if (doc.index_status === "failed") {
        throw new Error(doc.failure_reason || "文档解析失败，请检查文件格式后重试");
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error("文档仍在后台解析中，稍后到「知识库」查看结果");
  },

  remove: (docId: string) =>
    api.delete<KnowledgeDocument>(`/knowledge/documents/${docId}`).then((response) => response.data),

  stats: () => api.get<KnowledgeStats>("/knowledge/stats").then((response) => response.data),

  search: (payload: KnowledgeSearchInput) =>
    api.post<KnowledgeSearchOut>("/knowledge/search", payload).then((response) => response.data),
};

export default knowledgeApi;
