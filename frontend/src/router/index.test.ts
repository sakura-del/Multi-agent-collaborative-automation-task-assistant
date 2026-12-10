import { describe, expect, it } from "vitest";

import { router } from "@/router";

describe("router 权限边界（Issue #62）", () => {
  it("内部设计预览页 /design/timeline 不得对匿名用户公开，且仅限管理员访问", () => {
    const resolved = router.resolve("/design/timeline");
    expect(resolved.name).toBe("design-timeline");
    expect(resolved.meta.public).not.toBe(true);
    expect(resolved.meta.requiresAdmin).toBe(true);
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
});
