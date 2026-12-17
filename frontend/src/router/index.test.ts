import { describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import { ACCESS_TOKEN_KEY } from "@/api/client";
import { router } from "@/router";

describe("router 权限边界（Issue #62）", () => {
  it("内部设计预览页 /design/timeline 不得对匿名用户公开，且仅限管理员访问", () => {
    const resolved = router.resolve("/design/timeline");
    expect(resolved.name).toBe("design-timeline");
    expect(resolved.meta.public).not.toBe(true);
    expect(resolved.meta.requiresAdmin).toBe(true);
  });

  it("账号设置页需要登录，且不对外索引（Issue #170）", () => {
    const resolved = router.resolve("/settings/account");
    expect(resolved.name).toBe("account-settings");
    expect(resolved.meta.public).not.toBe(true);
    expect(resolved.meta.indexable).not.toBe(true);
  });

  it("scrollBehavior 还原 savedPosition、同路径改 query 保持原位、跨页归顶（Wave 2B）", () => {
    const sb = router.options.scrollBehavior;
    expect(sb).toBeTypeOf("function");
    type RouteArg = Parameters<NonNullable<typeof sb>>[0];
    const asRoute = (path: string) => router.resolve(path) as unknown as RouteArg;
    const saved = { left: 0, top: 240 };
    expect(sb?.(asRoute("/tasks"), asRoute("/tasks/1"), saved)).toEqual(saved);
    expect(sb?.(asRoute("/tasks?filter=active"), asRoute("/tasks?filter=all"), null)).toBe(false);
    expect(sb?.(asRoute("/knowledge"), asRoute("/tasks"), null)).toEqual({ top: 0 });
  });

  it("公开页 afterEach 同步 SEO：privacy 可索引并设置 canonical，登录页默认 noindex（Issue #170）", async () => {
    setActivePinia(createPinia());
    await router.push("/privacy");
    await router.isReady();
    expect(document.title).toContain("隐私政策");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "index,follow",
    );
    const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    expect(canonical?.href).toBe("https://veripaper.me/privacy");

    await router.push("/terms");
    // Issue #199：标题、正文、页脚、注册同意文案统一为「用户协议」
    expect(document.title).toContain("用户协议");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "index,follow",
    );

    // 工作台页面默认 noindex（未登录访问会被守卫重定向到登录页，同样 noindex）
    await router.push("/tasks");
    await router.isReady();
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex,follow",
    );
  });

  it("/demo 按登录态兼容重定向至落地页 #stage-manuscript（未登录走 /，已登录走 /landing）", async () => {
    localStorage.clear();
    setActivePinia(createPinia());

    await router.push("/demo");
    await router.isReady();
    expect(router.currentRoute.value.name).toBe("landing");
    expect(router.currentRoute.value.hash).toBe("#stage-manuscript");

    // 模拟已持有访问令牌的登录态：访问 /demo 应落到 /landing#stage-manuscript 而非被拦截回 /tasks
    localStorage.setItem(ACCESS_TOKEN_KEY, "fake.jwt.token");
    await router.push("/demo");
    await router.isReady();
    expect(router.currentRoute.value.name).toBe("landing-preview");
    expect(router.currentRoute.value.hash).toBe("#stage-manuscript");
    localStorage.clear();
  });

  it("scrollBehavior 支持 hash 锚点偏移滚动（预留 sticky 顶栏高度 72px）", () => {
    const sb = router.options.scrollBehavior;
    expect(sb).toBeTypeOf("function");
    type RouteArg = Parameters<NonNullable<typeof sb>>[0];
    const asRoute = (path: string) => router.resolve(path) as unknown as RouteArg;
    const result = sb?.(asRoute("/#stage-manuscript"), asRoute("/"), null);
    expect(result).toMatchObject({
      el: "#stage-manuscript",
      top: 72,
    });
    expect(["smooth", "auto"]).toContain((result as { behavior?: string }).behavior);
  });
});
