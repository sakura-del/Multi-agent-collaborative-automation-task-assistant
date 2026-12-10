import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  default: { post: vi.fn().mockResolvedValue({ data: {} }) },
}));

import api from "@/api/client";
import {
  getOrCreateVisitorId,
  getUtmAttribution,
  initUtmAttribution,
  trackEvent,
} from "@/api/growth";

const UTM_KEY = "vp:utm";

function setUrl(search: string): void {
  window.history.replaceState({}, "", `/landing${search}`);
}

function setReferrer(value: string): void {
  Object.defineProperty(document, "referrer", {
    configurable: true,
    get: () => value,
  });
}

describe("growth UTM 归因与漏斗上报（Issue #168）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    setUrl("");
    setReferrer("");
  });

  it("首次落地记录 utm_* 参数到 sessionStorage", () => {
    setUrl("?utm_source=zhihu&utm_medium=social&utm_campaign=launch");
    initUtmAttribution();

    expect(getUtmAttribution()).toMatchObject({
      utm_source: "zhihu",
      utm_medium: "social",
      utm_campaign: "launch",
    });
    expect(window.sessionStorage.getItem(UTM_KEY)).toBeTruthy();
  });

  it("已存归因不被后续站内跳转覆盖；首次只有 referrer 时允许补全真实 utm", () => {
    setUrl("?utm_source=zhihu");
    initUtmAttribution();

    // 站内跳转到带其它 utm 的页面：首次有效值优先，不覆盖
    setUrl("?utm_source=weibo");
    initUtmAttribution();
    expect(getUtmAttribution().utm_source).toBe("zhihu");

    // 新会话：先只有外站 referrer，随后出现 utm_source，应补全
    window.sessionStorage.clear();
    setUrl("");
    setReferrer("https://www.google.com/search?q=veripaper");
    initUtmAttribution();
    expect(getUtmAttribution().referrer).toBe("www.google.com");
    expect(getUtmAttribution().utm_source).toBeUndefined();

    setUrl("?utm_source=baidu");
    initUtmAttribution();
    expect(getUtmAttribution()).toMatchObject({
      utm_source: "baidu",
      referrer: "www.google.com",
    });
  });

  it("trackEvent 把 utm 归因并入 meta，并始终带稳定 visitor_id", async () => {
    setUrl("?utm_source=zhihu&utm_campaign=launch");
    initUtmAttribution();

    trackEvent("landing_view", { page: "landing" });
    await Promise.resolve();

    const calls = vi.mocked(api.post).mock.calls;
    expect(calls).toHaveLength(1);
    const [url, rawPayload] = calls[0]!;
    const payload = rawPayload as Record<string, unknown>;
    expect(url).toBe("/analytics/events");
    expect(payload).toMatchObject({
      event_name: "landing_view",
      meta: { utm_source: "zhihu", utm_campaign: "launch", page: "landing" },
    });
    expect(typeof payload.visitor_id).toBe("string");
    expect(String(payload.visitor_id).length).toBeGreaterThan(10);
    // 同一会话 visitor_id 稳定
    expect(getOrCreateVisitorId()).toBe(payload.visitor_id);
  });

  it("没有归因与业务 meta 时 meta 上报为 null（保持旧契约）", async () => {
    trackEvent("demo_view");
    await Promise.resolve();

    expect(api.post).toHaveBeenCalledWith(
      "/analytics/events",
      expect.objectContaining({ event_name: "demo_view", meta: null }),
    );
  });
});
