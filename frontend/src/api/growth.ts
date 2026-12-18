import api from "./client";
import { API_PREFIX, resolveApiBase } from "@/config/endpoint";

export type FunnelEventName =
  | "landing_view"
  | "demo_view"
  | "register_view"
  | "auth_success"
  | "task_created"
  | "task_completed"
  | "demo_task_clicked";

export type FeedbackCategory = "bug" | "suggestion" | "question" | "other";

export interface FeedbackAttachment {
  id: string;
  filename: string;
  content_type: string;
  kind: "image" | "video";
  size: number;
  storage_key: string;
  url: string;
}

export interface FeedbackSubmitInput {
  category: FeedbackCategory;
  content: string;
  page_path?: string;
  attachments?: FeedbackAttachment[];
}

export interface FeedbackOut {
  id: string;
  category: string;
  content: string;
  page_path: string | null;
  attachments?: FeedbackAttachment[];
  status: string;
  created_at: string | null;
}

const VISITOR_ID_KEY = "vp:visitor_id";
const UTM_KEY = "vp:utm";
let umamiInitialized = false;

/** 首屏落地时截获的推广归因（sessionStorage，首次有效值优先，Issue #168）。 */
export interface UtmAttribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  referrer?: string;
}

function trimLimited(value: string | null | undefined, maxLength = 120): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  return text.slice(0, maxLength);
}

function readStoredUtm(): UtmAttribution {
  try {
    const raw = sessionStorage.getItem(UTM_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as UtmAttribution) : {};
  } catch {
    return {};
  }
}

function readUtmFromLocation(): UtmAttribution {
  const params = new URLSearchParams(window.location.search);
  const attribution: UtmAttribution = {
    utm_source: trimLimited(params.get("utm_source")),
    utm_medium: trimLimited(params.get("utm_medium")),
    utm_campaign: trimLimited(params.get("utm_campaign")),
    utm_content: trimLimited(params.get("utm_content")),
  };
  if (document.referrer) {
    try {
      const referrerUrl = new URL(document.referrer);
      // 站内跳转不算推广来源，只记外站 hostname / 站点路径
      attribution.referrer =
        referrerUrl.origin === window.location.origin
          ? trimLimited(referrerUrl.pathname)
          : trimLimited(referrerUrl.hostname);
    } catch {
      attribution.referrer = trimLimited(document.referrer);
    }
  }
  return attribution;
}

function hasAttribution(attribution: UtmAttribution): boolean {
  return Boolean(
    attribution.utm_source ||
      attribution.utm_medium ||
      attribution.utm_campaign ||
      attribution.utm_content ||
      attribution.referrer,
  );
}

/**
 * 首屏调用：把 `?utm_source=...` 与外部 referrer 存进 sessionStorage。
 *
 * 规则（Issue #168 验收 b）：
 * - **首次有效值优先**：同一会话内已存过归因就不再覆盖，避免用户站内跳转时
 *   referrer 变成自家域名把真实渠道冲掉；
 * - 首次只拿到 referrer（没有 utm_*）时，后续如果出现真正的 utm_source，
 *   允许补全 utm_*（`{...stored, ...current}` 且保留已存值与新 utm 字段）。
 */
export function initUtmAttribution(): void {
  if (typeof window === "undefined") return;
  try {
    const stored = readStoredUtm();
    const current = readUtmFromLocation();
    if (!hasAttribution(current)) return;
    if (!hasAttribution(stored)) {
      sessionStorage.setItem(UTM_KEY, JSON.stringify(current));
      return;
    }
    if (!stored.utm_source && !stored.utm_medium && !stored.utm_campaign && !stored.utm_content) {
      sessionStorage.setItem(UTM_KEY, JSON.stringify({ ...stored, ...current }));
    }
  } catch {
    /* sessionStorage 不可用时静默跳过（隐私模式等） */
  }
}

/** 读取当前会话的推广归因（`trackEvent` 自动并入 meta）。 */
export function getUtmAttribution(): UtmAttribution {
  if (typeof window === "undefined") return {};
  return readStoredUtm();
}

export function getOrCreateVisitorId(): string {
  try {
    if (typeof localStorage === "undefined") return "anon-ssr";
    const existing = localStorage.getItem(VISITOR_ID_KEY);
    if (existing && existing.length >= 4) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(VISITOR_ID_KEY, generated);
    return generated;
  } catch {
    return "anon-fallback";
  }
}

/**
 * 预留 Umami 环境变量接入：仅在显式配置 `VITE_UMAMI_SCRIPT_URL` 与
 * `VITE_UMAMI_WEBSITE_ID` 时异步挂载脚本，未配置时零外呼。
 */
export function initUmami(): void {
  if (umamiInitialized || typeof document === "undefined") return;
  const scriptUrl = (import.meta.env.VITE_UMAMI_SCRIPT_URL as string | undefined)?.trim();
  const websiteId = (import.meta.env.VITE_UMAMI_WEBSITE_ID as string | undefined)?.trim();
  if (!scriptUrl || !websiteId) return;
  umamiInitialized = true;
  const script = document.createElement("script");
  script.defer = true;
  script.src = scriptUrl;
  script.dataset.websiteId = websiteId;
  document.head.appendChild(script);
}

/**
 * 上报轻量产品漏斗事件（站内入库 + 可选 Umami 双写；静默容错，不阻塞主流程）。
 */
export function trackEvent(
  eventName: FunnelEventName,
  meta?: Record<string, unknown>,
): void {
  if (typeof window === "undefined") return;
  const path = typeof window.location?.pathname === "string" ? window.location.pathname : undefined;
  // 推广归因随事件上报（meta.utm_source 供管理台按渠道拆分漏斗）
  const enrichedMeta: Record<string, unknown> = {
    ...getUtmAttribution(),
    ...(meta ?? {}),
  };
  const hasMeta = Object.keys(enrichedMeta).length > 0;

  const umami = (window as unknown as { umami?: { track?: (n: string, d?: Record<string, unknown>) => void } }).umami;
  if (umami && typeof umami.track === "function") {
    try {
      umami.track(eventName, hasMeta ? enrichedMeta : undefined);
    } catch {
      /* 忽略第三方探针异常 */
    }
  }

  if (!api || typeof api.post !== "function") return;

  try {
    void Promise.resolve(
      api.post("/analytics/events", {
        event_name: eventName,
        visitor_id: getOrCreateVisitorId(),
        path,
        meta: hasMeta ? enrichedMeta : null,
      }),
    ).catch(() => {
      /* 埋点失败绝不弹窗打扰用户 */
    });
  } catch {
    /* 测试环境 mock 不完整时静默跳过 */
  }
}

/**
 * 将相对 `/api/v1/...` 附件签名路径适配为跨域名 API 绝对地址（如 Cloudflare Pages 部署）。
 */
export function resolveFeedbackAttachmentUrl(rawUrl: string): string {
  if (!rawUrl || !rawUrl.startsWith("/")) return rawUrl;
  const base = resolveApiBase();
  if (!/^https?:\/\//i.test(base)) return rawUrl;
  const origin = base.endsWith(API_PREFIX) ? base.slice(0, base.length - API_PREFIX.length) : base;
  return `${origin.replace(/\/+$/, "")}${rawUrl}`;
}

/**
 * 上传单张反馈截图或 MP4/WebM 视频附件。
 */
export async function uploadFeedbackAttachment(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<FeedbackAttachment> {
  const form = new FormData();
  form.append("file", file);
  const response = await api.post<FeedbackAttachment>("/feedback/attachments", form, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120_000,
    onUploadProgress: (evt) => {
      if (!onProgress || !evt.total) return;
      onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
    },
  });
  return response.data;
}

/**
 * 提交站内意见反馈。
 */
export async function submitFeedback(payload: FeedbackSubmitInput): Promise<FeedbackOut> {
  const response = await api.post<FeedbackOut>("/feedback", payload);
  return response.data;
}
