/**
 * 前端异常统一上报（Issue #168）。
 *
 * 捕获三类来源：Vue 渲染/生命周期异常、window.error、未处理的 Promise rejection；
 * 经 `scrubContext` 脱敏后以 `POST /telemetry/errors` 上报，后端按 fingerprint 聚合。
 *
 * 保护策略：
 * - 每个页面会话最多上报 `MAX_REPORTS_PER_PAGE` 条，防止循环报错刷爆后端；
 * - 链路失败静默（监控不能反过来影响用户主流程）；
 * - 上报本身不 await，不阻塞错误处理。
 */
import type { App } from "vue";

import { api } from "@/api/client";
import { getOrCreateVisitorId } from "@/api/growth";
import router from "@/router";
import { scrubContext, scrubText } from "@/utils/error-scrub";

const MAX_REPORTS_PER_PAGE = 10;
const MAX_MESSAGE_CHARS = 2000;
const MAX_STACK_CHARS = 8000;

let installed = false;
let reportCount = 0;

/** 仅测试使用：重置单页上报计数（不卸载已注册的全局监听器）。 */
export function resetErrorReporterForTests(): void {
  reportCount = 0;
}

function currentVersion(): string {
  try {
    return typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
  } catch {
    return "dev";
  }
}

function currentRoute(): string | undefined {
  try {
    const route = router.currentRoute.value;
    return (route.name ? String(route.name) : route.path) || undefined;
  } catch {
    return undefined;
  }
}

function truncate(value: string, maxChars: number): string {
  return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

function errorTypeOf(error: unknown): string {
  if (error instanceof Error) return error.name || "Error";
  if (typeof error === "string") return "Error";
  return "UnknownError";
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name || "Error";
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? "Unknown error";
  } catch {
    return "Unknown error";
  }
}

function stackOf(error: unknown): string | undefined {
  return error instanceof Error && error.stack ? error.stack : undefined;
}

/** 上报一条异常（内部使用，已消费调用方传入的原始错误）。 */
export function reportFrontendError(
  error: unknown,
  extraContext: Record<string, unknown> = {},
): void {
  if (reportCount >= MAX_REPORTS_PER_PAGE) return;
  if (typeof window === "undefined") return;
  // 监控上报链路自身出错时静默退出
  try {
    reportCount += 1;
    const payload = {
      error_type: errorTypeOf(error),
      message: truncate(scrubText(messageOf(error)), MAX_MESSAGE_CHARS),
      ...(stackOf(error)
        ? { stack: truncate(scrubText(stackOf(error) as string), MAX_STACK_CHARS) }
        : {}),
      ...(currentRoute() ? { route: currentRoute() } : {}),
      app_version: currentVersion(),
      visitor_id: getOrCreateVisitorId(),
      context: scrubContext({ path: window.location?.pathname, ...extraContext }),
    };
    void api.post("/telemetry/errors", payload).catch(() => {
      /* 上报失败不打扰用户 */
    });
  } catch {
    /* 忽略上报链路异常 */
  }
}

/**
 * 安装全局异常捕获（main.ts 在 mount 前调用）。
 * 幂等：重复调用只安装一次。
 */
export function installErrorReporting(app: App): void {
  if (installed) return;
  installed = true;

  app.config.errorHandler = (error, _instance, info) => {
    reportFrontendError(error, { kind: "vue", info });
    // 开发环境保留控制台可见性
    if (import.meta.env.DEV) {
      console.error("[error-reporter] Vue error:", error, info);
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("error", (event) => {
      reportFrontendError(event.error ?? event.message, {
        kind: "window-error",
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    });
    window.addEventListener("unhandledrejection", (event) => {
      reportFrontendError(event.reason, { kind: "unhandled-rejection" });
    });
  }
}
