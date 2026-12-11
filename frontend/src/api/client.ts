import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";

import { resolveApiBase } from "@/config/endpoint";

import type { TokenOut } from "./types";

// 单一 Axios 实例：统一 baseURL、token 注入与 401 单飞刷新
export const ACCESS_TOKEN_KEY = "access_token";
export const REFRESH_TOKEN_KEY = "refresh_token";

/** 标记已重试过的请求，避免 401 → 刷新 → 401 的死循环 */
type RetriableConfig = InternalAxiosRequestConfig & { _retry?: boolean };

// 基地址集中解析（见 @/config/endpoint）：
// 未配置环境变量时是相对路径 `/api/v1`，保持 nginx 同源部署不变；
// 部署到 Cloudflare Pages 时由 VITE_API_BASE_URL 注入绝对地址。
const API_BASE = resolveApiBase();

/** 刷新专用实例：不带拦截器，避免 401 触发递归刷新 */
const refreshClient = axios.create({ baseURL: API_BASE, timeout: 15000 });

let refreshPromise: Promise<string> | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function persistTokens(tokens: TokenOut): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, tokens.access_token);
  localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refresh_token);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

/** 刷新失败时由应用注册的登出副作用（清状态 + 跳登录页） */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/**
 * 凭据类端点：401 表示「这次提交的账号/密码/验证码不对」，
 * 不是「access_token 过期」，因此不能触发令牌刷新。
 *
 * 历史缺陷（2026-12-01）：登录页密码错误返回 401 时，拦截器仍会尝试
 * rotateTokens()；本地没有 refresh_token 就抛「缺少 refresh_token，请重新登录」，
 * 把真正的「账号或密码错误」覆盖掉，用户完全看不出是密码错了。
 */
const CREDENTIAL_ENDPOINTS = [
  "/auth/login",
  "/auth/register",
  "/auth/email-otp/verify",
  "/auth/oauth/exchange",
] as const;

function isCredentialCall(url?: string): boolean {
  if (!url) return false;
  return CREDENTIAL_ENDPOINTS.some((endpoint) => url.includes(endpoint));
}

/**
 * 归一化 API 错误：message 之外保留后端的 `error_code` 与 `details`。
 *
 * 登录页要据 `code === "EMAIL_NOT_VERIFIED"` 展示「查收验证邮件 + 重发」，
 * 而不是引导用户反复试密码（2026-11-13）。
 */
export interface ApiError extends Error {
  code?: string;
  details?: Record<string, unknown>;
  /**
   * 原始 HTTP 状态码。调用方需要区分「404 链接不存在」这类语义时不能只看
   * message（message 会被后端文案覆盖），必须保留 status（Issue #172 分享页）。
   */
  status?: number;
}

const MAX_DETAIL_DEPTH = 3;

const HTTP_STATUS_MESSAGES: Record<number, string> = {
  400: "请求参数有误",
  401: "登录状态已失效，请重新登录",
  403: "没有权限执行该操作",
  404: "请求的资源不存在",
  408: "请求超时，请稍后重试",
  422: "提交的数据格式或校验未通过",
  429: "操作过于频繁，请稍后再试",
  500: "服务暂时不可用，请稍后重试",
  502: "服务暂时不可用，请稍后重试",
  503: "服务暂时不可用，请稍后重试",
  504: "服务暂时不可用，请稍后重试",
};

function mapHttpStatusToMessage(status?: number): string | null {
  if (typeof status !== "number") return null;
  if (status in HTTP_STATUS_MESSAGES) {
    return HTTP_STATUS_MESSAGES[status];
  }
  if (status >= 400) {
    return `请求失败（HTTP ${status}）`;
  }
  return null;
}

function resolveFallbackMessage(rawMessage: string, status?: number): string {
  const trimmed = rawMessage.trim();
  if (!trimmed || /^Request failed with status code \d+/i.test(trimmed)) {
    return mapHttpStatusToMessage(status) ?? "请求失败，请稍后重试";
  }
  return trimmed;
}

function extractDetailMessage(detail: unknown, depth = 0): string | null {
  if (depth >= MAX_DETAIL_DEPTH || detail === null || detail === undefined) {
    return null;
  }

  if (typeof detail === "string") {
    const trimmed = detail.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (Array.isArray(detail)) {
    if (detail.length === 0) return null;
    const first = detail[0] as { loc?: unknown; msg?: unknown; type?: unknown } | unknown;
    if (first && typeof first === "object" && ("loc" in first || "msg" in first || "type" in first)) {
      const item = first as { loc?: unknown; msg?: unknown; type?: unknown };
      const locParts = Array.isArray(item.loc)
        ? item.loc
            .map((part) => String(part))
            .filter((part) => !["body", "query", "path", "header", "cookie"].includes(part))
        : [];
      const field = locParts.join(".");
      const rawMsg = typeof item.msg === "string" ? item.msg.trim() : "";
      let cleanMsg = rawMsg.replace(/^Value error,\s*/i, "").trim();
      if (cleanMsg.toLowerCase() === "field required" || item.type === "missing") {
        cleanMsg = "该字段为必填项";
      }
      if (field && cleanMsg) return `${field}：${cleanMsg}`;
      if (cleanMsg) return cleanMsg;
      if (field) return `${field} 参数校验失败`;
    }
    return extractDetailMessage(first, depth + 1);
  }

  if (typeof detail === "object") {
    const obj = detail as Record<string, unknown>;
    for (const key of ["message", "msg", "detail", "error"]) {
      const val = obj[key];
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed.length > 0) return trimmed;
      } else if (val !== undefined && val !== null) {
        const nested = extractDetailMessage(val, depth + 1);
        if (nested) return nested;
      }
    }
  }

  return null;
}

/**
 * 归一化 API 错误：兼容 `data.message`、FastAPI `data.detail`（含 422 校验数组）与超时提示。
 */
export function normalizeError(error: unknown): ApiError {
  if (axios.isCancel(error) || (error instanceof AxiosError && error.code === "ERR_CANCELED")) {
    const canceled = new Error("请求已取消") as ApiError & { __CANCEL__?: boolean };
    canceled.name = "CanceledError";
    canceled.code = "ERR_CANCELED";
    canceled.__CANCEL__ = true;
    return canceled;
  }
  if (error instanceof AxiosError) {
    if (error.code === "ECONNABORTED" || error.message.toLowerCase().includes("timeout")) {
      return new Error("请求超时，请稍后重试") as ApiError;
    }

    const status = error.response?.status;
    if (
      status === undefined &&
      (error.code === "ERR_NETWORK" || error.message.trim().toLowerCase() === "network error")
    ) {
      return new Error(
        "网络连接中断，未能收到服务端响应；若正在上传大文件或本地文件正被占用，请关闭占用程序并刷新页面确认是否已入库后重试",
      ) as ApiError;
    }

    const rawData = error.response?.data;
    if (typeof rawData === "string") {
      const trimmed = rawData.trim();
      const message =
        trimmed.length > 0 && !/^\s*</.test(trimmed)
          ? trimmed
          : resolveFallbackMessage(error.message, status);
      const apiError = new Error(message) as ApiError;
      apiError.status = status;
      return apiError;
    }

    const data = (rawData ?? {}) as {
      message?: unknown;
      detail?: unknown;
      error_code?: unknown;
      details?: Record<string, unknown>;
    };

    const primaryMessage =
      typeof data.message === "string" && data.message.trim().length > 0
        ? data.message.trim()
        : null;
    const fallbackDetail = extractDetailMessage(data.detail);
    const resolvedMessage = resolveFallbackMessage(
      primaryMessage ?? fallbackDetail ?? error.message,
      status,
    );

    const apiError = new Error(resolvedMessage) as ApiError;
    apiError.status = status;
    if (typeof data.error_code === "string") apiError.code = data.error_code;
    if (data.details && typeof data.details === "object") apiError.details = data.details;
    return apiError;
  }
  return error instanceof Error ? (error as ApiError) : new Error(String(error));
}

async function rotateTokens(): Promise<string> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    throw new Error("缺少 refresh_token，请重新登录");
  }
  const { data } = await refreshClient.post<TokenOut>("/auth/refresh", {
    refresh_token: refreshToken,
  });
  persistTokens(data);
  return data.access_token;
}

export const api = axios.create({
  // 开发期 vite proxy 转发 /api 到后端；生产期 nginx 反代；
  // 跨域部署（Cloudflare Pages）时由 VITE_API_BASE_URL 提供绝对地址
  baseURL: API_BASE,
  timeout: 15000,
});

api.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetriableConfig | undefined;
    const isRefreshCall = Boolean(config?.url?.includes("/auth/refresh"));

    if (
      error.response?.status === 401 &&
      config &&
      !config._retry &&
      !isRefreshCall &&
      !isCredentialCall(config.url)
    ) {
      config._retry = true;
      try {
        // 单飞：并发 401 只发起一次刷新，其余请求等待同一个 Promise
        refreshPromise = refreshPromise ?? rotateTokens().finally(() => {
          refreshPromise = null;
        });
        const accessToken = await refreshPromise;
        config.headers.Authorization = `Bearer ${accessToken}`;
        return await api.request(config);
      } catch (refreshError) {
        clearTokens();
        unauthorizedHandler?.();
        return Promise.reject(normalizeError(refreshError));
      }
    }

    return Promise.reject(normalizeError(error));
  }
);

export default api;
