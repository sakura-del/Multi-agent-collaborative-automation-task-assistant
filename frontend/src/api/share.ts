import api from "./client";
import type { SharedTask, TaskShareLink, TaskShareMeta } from "./types";

/**
 * 只读公开分享（Issue #172）。
 *
 * 安全约定：创建接口只在该响应里返回一次明文 token，列表/详情只返回哈希元信息；
 * 因此「已有链接」时前端只能显示元信息 + 重新生成（轮换）或撤销。
 */
export const createTaskShareLink = (taskId: string, expiresDays?: number | null) =>
  api
    .post<TaskShareLink>(`/tasks/${taskId}/share`, { expires_days: expiresDays ?? null })
    .then((response) => response.data);

export const getTaskShareMeta = (taskId: string) =>
  api.get<TaskShareMeta>(`/tasks/${taskId}/share`).then((response) => response.data);

export const revokeTaskShareLinks = (taskId: string) =>
  api.delete(`/tasks/${taskId}/share`);

export const getSharedTask = (token: string) =>
  api
    .get<SharedTask>(`/share/${encodeURIComponent(token)}`)
    .then((response) => response.data);
