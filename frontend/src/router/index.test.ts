import { describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";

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
});
