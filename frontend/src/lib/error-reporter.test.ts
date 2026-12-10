import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "vue";

vi.mock("@/api/client", () => ({
  api: { post: vi.fn().mockResolvedValue({ data: {} }) },
}));
vi.mock("@/api/growth", () => ({
  getOrCreateVisitorId: vi.fn(() => "visitor-abcdef123456"),
}));
vi.mock("@/router", () => ({
  default: { currentRoute: { value: { name: "tasks", path: "/tasks" } } },
}));

import { api } from "@/api/client";
import { installErrorReporting, resetErrorReporterForTests } from "@/lib/error-reporter";

const fakeApp = { config: {} } as unknown as App;

function lastPayload(): Record<string, unknown> {
  const calls = vi.mocked(api.post).mock.calls;
  return calls[calls.length - 1]![1] as Record<string, unknown>;
}

function dispatchWindowError(error: unknown): void {
  window.dispatchEvent(new ErrorEvent("error", { error }));
}

describe("前端异常上报（Issue #168）", () => {
  beforeAll(() => {
    installErrorReporting(fakeApp);
  });

  beforeEach(() => {
    resetErrorReporterForTests();
    vi.mocked(api.post).mockClear();
  });

  it("Vue errorHandler 捕获异常，上报字段完整且敏感参数被脱敏", () => {
    fakeApp.config.errorHandler!(
      new Error("failed at https://x.test/cb?token=abc123"),
      null,
      "mounted",
    );

    expect(api.post).toHaveBeenCalledTimes(1);
    const [url, payload] = vi.mocked(api.post).mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(url).toBe("/telemetry/errors");
    expect(payload).toMatchObject({
      error_type: "Error",
      message: "failed at https://x.test/cb?token=[REDACTED]",
      route: "tasks",
      visitor_id: "visitor-abcdef123456",
      context: expect.objectContaining({ kind: "vue", info: "mounted" }),
    });
    expect(typeof payload.app_version).toBe("string");
    expect(String(payload.app_version)).not.toBe("");
    expect(String(payload.message)).not.toContain("abc123");
  });

  it("window.error 与 unhandledrejection 均被捕获", () => {
    dispatchWindowError(new TypeError("window boom"));

    const rejection = new Event("unhandledrejection") as Event & { reason?: unknown };
    rejection.reason = new Error("promise boom");
    window.dispatchEvent(rejection);

    expect(api.post).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.post).mock.calls[0]![1]).toMatchObject({
      error_type: "TypeError",
      message: "window boom",
      context: expect.objectContaining({ kind: "window-error" }),
    });
    expect(vi.mocked(api.post).mock.calls[1]![1]).toMatchObject({
      error_type: "Error",
      message: "promise boom",
      context: expect.objectContaining({ kind: "unhandled-rejection" }),
    });
  });

  it("单页上报数量封顶（防循环报错刷屏）", () => {
    for (let index = 0; index < 15; index += 1) {
      dispatchWindowError(new Error(`loop ${index}`));
    }

    expect(api.post).toHaveBeenCalledTimes(10);
  });
});
