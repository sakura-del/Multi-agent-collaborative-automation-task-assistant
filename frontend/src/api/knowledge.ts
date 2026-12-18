import { isAxiosError } from "axios";

import api from "./client";
import { t } from "@/i18n";
import type {
  ChunkStrategy,
  KnowledgeDocument,
  KnowledgeDocumentList,
  KnowledgeSearchInput,
  KnowledgeSearchOut,
  KnowledgeStats,
} from "./types";

/** 断网恢复时，允许把「最近 N 分钟内同名文档」认作本次上传的结果。 */
const RECOVER_WINDOW_MS = 10 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 只认「请求发出去了但没收到响应」这一类网络错误（服务端可能已经处理成功）。 */
function isNetworkFailure(error: unknown): boolean {
  return (
    isAxiosError(error) &&
    error.response === undefined &&
    (error.code === "ERR_NETWORK" || error.message.trim().toLowerCase() === "network error")
  );
}

/**
 * 在最近窗口内按标题查找已入库的上传文档。
 *
 * 用途：上传/轮询因网络中断失败时，服务端其实可能已经成功——先核对再报失败，
 * 避免同一份文件被重复上传成多份。
 */
async function findRecentUpload(title: string): Promise<KnowledgeDocument | null> {
  try {
    const list = await knowledgeApi.list();
    const cutoff = Date.now() - RECOVER_WINDOW_MS;
    const matched = list.documents
      .filter((doc) => doc.title === title && doc.source === "upload")
      .filter((doc) => {
        const created = Date.parse(doc.created_at);
        return Number.isFinite(created) ? created >= cutoff : true;
      })
      .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0));
    return matched[0] ?? null;
  } catch {
    return null;
  }
}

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
    const postOnce = () =>
      api.post<KnowledgeDocument>("/knowledge/documents", form, {
        // 大文件（≤30MB）需完成解析、分块与向量嵌入，显式放宽至 180s
        timeout: 180000,
        onUploadProgress: (event) => {
          const total = event.total ?? 0;
          if (onProgress && total > 0) {
            onProgress(Math.round(((event.loaded ?? 0) / total) * 100));
          }
        },
      });

    // 上传连接中断后的自动恢复：
    //   1) 先查最近是否已经入库（请求可能已在服务端成功，只是响应丢了）；
    //   2) 没有再重传一次；
    //   3) 重传仍断，再查一次，仍没有才把错误抛给调用方。
    // 背景：2026-11-30 生产事故 —— 同步 ingest 撞 Cloudflare 100s 上限，客户端
    // 收到 ERR_NETWORK 但服务端随后仍落库，只报错会让用户重复上传。
    const run = async (): Promise<KnowledgeDocument> => {
      try {
        const response = await postOnce();
        return response.data;
      } catch (error) {
        if (!isNetworkFailure(error)) {
          throw error;
        }
        await sleep(1500);
        const recovered = await findRecentUpload(title);
        if (recovered) {
          return recovered;
        }
        try {
          const retried = await postOnce();
          return retried.data;
        } catch (retryError) {
          if (!isNetworkFailure(retryError)) {
            throw retryError;
          }
          await sleep(2500);
          const recoveredAfterRetry = await findRecentUpload(title);
          if (recoveredAfterRetry) {
            return recoveredAfterRetry;
          }
          throw new Error(t("knowledge.errors.networkUploadLost"));
        }
      }
    };

    return run();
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
    let networkFailures = 0;
    while (Date.now() < deadline) {
      try {
        const doc = await knowledgeApi.get(docId);
        networkFailures = 0;
        options.onTick?.(doc);
        if (doc.index_status === "ready") {
          return doc;
        }
        if (doc.index_status === "failed") {
          throw new Error(doc.failure_reason || t("knowledge.errors.parseFailed"));
        }
      } catch (error) {
        // 轮询期间的瞬时断网不应把「后台已成功解析」的文档判成失败（2026-12-01 事故）
        if (!isNetworkFailure(error)) {
          throw error;
        }
        networkFailures += 1;
        if (networkFailures >= 6) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(t("knowledge.errors.stillIndexing"));
  },

  /** 按标题查最近窗口内已入库的上传文档（上传/轮询断网后的核对）。 */
  findRecentUpload: (title: string) => findRecentUpload(title),

  remove: (docId: string) =>
    api.delete<KnowledgeDocument>(`/knowledge/documents/${docId}`).then((response) => response.data),

  stats: () => api.get<KnowledgeStats>("/knowledge/stats").then((response) => response.data),

  search: (payload: KnowledgeSearchInput) =>
    api.post<KnowledgeSearchOut>("/knowledge/search", payload).then((response) => response.data),
};

export default knowledgeApi;
