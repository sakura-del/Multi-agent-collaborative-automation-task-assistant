import api from "./client";
import { t } from "@/i18n";
import { saveRejectionDetail } from "./reference-library";
import type {
  CorpusItemInput,
  CorpusListOut,
  CorpusMatchResultOut,
  MatrixFillGapInput,
  MatrixFillGapOut,
  TaskControl,
  TaskCreate,
  TaskCreateOut,
  TaskEventPage,
  TaskRefreshRun,
  TaskRoutine,
  TaskRoutineInput,
  SaveTaskReferencesOut,
  TaskSnapshot,
  TaskSummary,
  WsTicket,
} from "./types";

/** 声明式综述配图（Issue #106 Phase 2）：单张图的确定性数据契约。 */
export interface SurveyDiagramItem {
  diagram_id: string;
  kind: "timeline" | "evidence_heatmap" | "taxonomy_mermaid";
  title: string;
  mermaid_code: string | null;
  chart_data: Record<string, unknown>;
  source_ref_ids: string[];
}

export interface SurveyDiagramsResponse {
  task_id: string;
  diagrams: SurveyDiagramItem[];
}

/** 选题构思卡片（Issue #85）：可追溯的「痛点 → 洞见 → 拟方案 → 验证思路」。 */
export interface IdeaCardLocator {
  page_start?: number | null;
  page_end?: number | null;
  section_title?: string | null;
  table_ref?: string | null;
}

export interface IdeaCard {
  card_id: string;
  title: string;
  problem: string;
  insight: string;
  proposed_mechanism: string;
  validation_plan: string;
  cited_ref_ids: string[];
  locators: IdeaCardLocator[];
  novelty_rationale?: string;
}

export interface IdeaCardsResponse {
  task_id: string;
  cards: IdeaCard[];
  generated_at: string;
}

/** 与后端 `/tasks?status_group=` 一一对应；语义见 utils/task-status.ts。 */
export type TaskStatusGroup = "all" | "needs_me" | "active" | "done" | "ended";

export interface TaskCounts {
  all: number;
  needs_me: number;
  active: number;
  done: number;
  /** 终态但未成功（失败 / 已终止）；`all` == needs_me + active + done + ended。 */
  ended: number;
}

export interface TaskListPage {
  items: TaskSummary[];
  /** 可见任务总数（来自 X-Total-Count）；后端没给时退化为本页条数。 */
  total: number;
}

/** 建任务云端草稿载荷（与后端 `TaskDraftPayload` 白名单一致，Issue #68）。 */
export interface TaskDraftPayload {
  workflow_preset?: string | null;
  topic?: string;
  keywords?: string[];
  max_documents?: number | null;
  date_from?: string | null;
  date_to?: string | null;
  output_language?: "zh" | "en" | null;
  citation_style?: string | null;
  offline_dataset?: boolean | null;
  reference_library?: boolean | null;
  manual_collect?: boolean | null;
  full_text?: boolean | null;
  verify_references?: boolean | null;
  synthesis_style?: "thematic" | "consensus_debate" | null;
  document_ids?: string[];
  literature_sources?: string[];
  model_source?: "platform" | "byok" | null;
  llm_credential_id?: string | null;
  draft_text?: string | null;
  seed_dois?: string[];
  snowball_direction?: "both" | "backward" | "forward" | null;
}

export interface TaskDraftOut {
  payload: Record<string, unknown>;
  revision: number;
  updated_at: string;
}

// 任务 API：对接后端 /api/v1/tasks/*（视图层一律通过 store 调用）
export const taskApi = {
  /**
   * 分页列出任务。
   *
   * 后端 body 仍是数组（老客户端不受影响），总数在 `X-Total-Count` 头里。
   * 读不到头时（跨域未 expose / 旧版本后端）退化为本页条数——这样最坏
   * 情况是「只有一页」，而不是 NaN 页把分页渲染成空白。
   */
  list: async (params?: {
    skip?: number;
    limit?: number;
    status_group?: TaskStatusGroup;
    q?: string;
  }): Promise<TaskListPage> => {
    const response = await api.get<TaskSummary[]>("/tasks", { params });
    const header = Number.parseInt(String(response.headers["x-total-count"] ?? ""), 10);
    return {
      items: response.data,
      total: Number.isFinite(header) ? header : response.data.length,
    };
  },

  /** 分组计数（服务端全量）：分页后不能再用当前页条数当统计。 */
  counts: (params?: { q?: string }) =>
    api.get<TaskCounts>("/tasks/counts", { params }).then((response) => response.data),

  create: (payload: TaskCreate) =>
    api.post<TaskCreateOut>("/tasks", payload).then((response) => response.data),

  get: (taskId: string) =>
    api.get<TaskSnapshot>(`/tasks/${taskId}`).then((response) => response.data),

  /**
   * 读取人工收集模式的语料清单与配对状态（语料锁定计划 §3.4）。
   *
   * 只读：任务不存在/跨用户为 404；状态不匹配不报错（详情页轮询始终拿得到）。
   */
  getTaskCorpus: (taskId: string) =>
    api.get<CorpusListOut>(`/tasks/${taskId}/corpus`).then((response) => response.data),

  /** 向语料清单追加题录（按归一化题名/DOI 幂等去重）。 */
  addTaskCorpusItems: (taskId: string, items: CorpusItemInput[]) =>
    api
      .post<CorpusListOut>(`/tasks/${taskId}/corpus/items`, { items })
      .then((response) => response.data),

  /**
   * 把已上传的知识库文档与语料条目配对（手动绑定优先，其余自动匹配）。
   *
   * @param documentIds 本次上传/选择的知识库文档 ID（1..50）
   * @param manualBindings item_id → document_id 的手动绑定
   */
  matchTaskCorpusDocs: (
    taskId: string,
    documentIds: string[],
    manualBindings: Record<string, string> = {},
  ) =>
    api
      .post<CorpusMatchResultOut>(`/tasks/${taskId}/corpus/match-docs`, {
        document_ids: documentIds,
        manual_bindings: manualBindings,
      })
      .then((response) => response.data),

  /**
   * 确认锁定语料并启动规划（202 + 锁定后的清单）。
   *
   * @param allowAbstractOnlyIds 允许以「仅摘要」状态进入锁定的条目 ID
   * @param removeItemIds 确认前剔除的条目 ID
   */
  confirmTaskCorpus: (
    taskId: string,
    allowAbstractOnlyIds: string[] = [],
    removeItemIds: string[] = [],
  ) =>
    api
      .post<CorpusListOut>(`/tasks/${taskId}/corpus/confirm`, {
        allow_abstract_only_ids: allowAbstractOnlyIds,
        remove_item_ids: removeItemIds,
      })
      .then((response) => response.data),

  approve: (taskId: string, revision: number) =>
    api
      .post<TaskSnapshot>(`/tasks/${taskId}/plan/approve`, { revision })
      .then((response) => response.data),

  control: (taskId: string, payload: TaskControl) =>
    api.post<TaskSnapshot>(`/tasks/${taskId}/control`, payload).then((response) => response.data),

  events: (taskId: string, after: number) =>
    api
      .get<TaskEventPage>(`/tasks/${taskId}/events`, { params: { after } })
      .then((response) => response.data),

  wsTicket: (taskId: string) =>
    api.post<WsTicket>("/ws-ticket", { task_id: taskId }).then((response) => response.data),

  /** 增量检索新文献（Issue #27，手动触发）；返回 running 记录，结果需轮询 refreshes。 */
  startRefresh: (taskId: string) =>
    api.post<TaskRefreshRun>(`/tasks/${taskId}/refresh`).then((response) => response.data),

  /** 研究空白矩阵空格子定向补检索（Issue #32 Phase 3）。 */
  fillMatrixGap: (taskId: string, payload: MatrixFillGapInput) =>
    api
      .post<MatrixFillGapOut>(`/tasks/${taskId}/matrix/fill-gap`, payload)
      .then((response) => response.data),

  /** 刷新历史（最新在前）。 */
  refreshes: (taskId: string, limit = 20) =>
    api
      .get<TaskRefreshRun[]>(`/tasks/${taskId}/refreshes`, { params: { limit } })
      .then((response) => response.data),

  /** 定时重跑排期（没有则 null）。 */
  routine: (taskId: string) =>
    api.get<TaskRoutine | null>(`/tasks/${taskId}/routine`).then((response) => response.data),

  saveRoutine: (taskId: string, payload: TaskRoutineInput) =>
    api.put<TaskRoutine>(`/tasks/${taskId}/routine`, payload).then((response) => response.data),

  deleteRoutine: (taskId: string) =>
    api.delete(`/tasks/${taskId}/routine`).then(() => undefined),

  /** 下载产物：以 blob 拉取，文件名优先取服务端 Content-Disposition */
  downloadArtifact: (taskId: string, artifactId: string) =>
    api
      .get<Blob>(`/tasks/${taskId}/artifacts/${artifactId}`, { responseType: "blob" })
      .then((response) => ({
        blob: response.data,
        filename: filenameFromDisposition(response.headers?.["content-disposition"]),
      })),

  /** 导出可审计溯源包（Issue #74）：JSON / Markdown blob，文件名取 Content-Disposition */
  downloadProvenance: (taskId: string, format: "markdown" | "json") =>
    api
      .get<Blob>(`/tasks/${taskId}/export/provenance`, {
        params: { format },
        responseType: "blob",
      })
      .then((response) => ({
        blob: response.data,
        filename:
          filenameFromDisposition(response.headers?.["content-disposition"]) ??
          `provenance.${format === "json" ? "json" : "md"}`,
      })),

  /** Overleaf-ready LaTeX 工程包（Issue #106 Phase 1）：zip 直出。 */
  downloadLatexBundle: (
    taskId: string,
    template: "generic_ctex" | "ieee" | "acl" = "generic_ctex",
    includeProvenance = false,
  ) =>
    api
      .get<Blob>(`/tasks/${taskId}/export/latex`, {
        params: { template, include_provenance_appendix: includeProvenance },
        responseType: "blob",
      })
      .then((response) => ({
        blob: response.data,
        filename: filenameFromDisposition(response.headers?.["content-disposition"]),
      })),

  /** 声明式综述配图（Issue #106 Phase 2）：timeline / evidence_heatmap / taxonomy。 */
  getSurveyDiagrams: (taskId: string) =>
    api
      .get<SurveyDiagramsResponse>(`/tasks/${taskId}/diagrams`)
      .then((response) => response.data),

  /** 选题构思卡片（Issue #85）：读取已生成卡片（未生成返回空列表）。 */
  getIdeaCards: (taskId: string) =>
    api.get<IdeaCardsResponse>(`/tasks/${taskId}/idea-cards`).then((response) => response.data),

  /**
   * 生成 / 重算选题构思卡片（一次 LLM 调用，结果缓存到任务报告）。
   *
   * 平台模型是思考型模型（reasoning 会占用输出预算），单次生成实测约 55–90s，
   * 远超客户端默认 15s 超时；这里为这一个请求单独放宽到 180s。
   */
  generateIdeaCards: (taskId: string, regenerate = false) =>
    api
      .post<IdeaCardsResponse>(`/tasks/${taskId}/idea-cards`, null, {
        params: { regenerate },
        timeout: 180_000,
      })
      .then((response) => response.data),

  /**
   * 将任务参考文献一键沉淀入「我的引用库」（Issue #99）。
   *
   * 后端直接读 `review_report.bibliography`，默认过滤撤稿条目；
   * 部分失败仍 201，全部失败 400 —— 400 时用 `saveRejectionDetail` 提取可读原因。
   */
  async saveReferencesToLibrary(
    taskId: string,
    options?: { exclude_retracted?: boolean }
  ): Promise<SaveTaskReferencesOut> {
    const response = await api.post<SaveTaskReferencesOut>(
      `/tasks/${encodeURIComponent(taskId)}/save-to-library`,
      options ?? { exclude_retracted: true },
      { validateStatus: (status) => status < 400 || status === 400 }
    );
    if (response.status === 400) {
      throw new Error(saveRejectionDetail(response.data) ?? t("tasks.api.saveToLibraryFailed"));
    }
    return response.data;
  },

  /** 读取当前用户的建任务云端草稿（没有则 null，Issue #68）。 */
  getDraft: () => api.get<TaskDraftOut | null>("/tasks/draft").then((response) => response.data),

  /** 保存/更新建任务云端草稿（带 base_revision 乐观锁，null = 强制覆盖）。 */
  saveDraft: (payload: TaskDraftPayload, baseRevision: number | null) =>
    api
      .put<TaskDraftOut>("/tasks/draft", { payload, base_revision: baseRevision })
      .then((response) => response.data),

  /** 清除建任务云端草稿。 */
  deleteDraft: () => api.delete("/tasks/draft").then(() => undefined),
};

/** 解析 `attachment; filename="x.md"`（含 RFC 5987 的 filename*） */
function filenameFromDisposition(header: unknown): string | null {
  if (typeof header !== "string" || !header) {
    return null;
  }
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1]);
    } catch {
      return null;
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : null;
}

export default taskApi;
