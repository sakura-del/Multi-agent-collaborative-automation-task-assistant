import { expect, test } from "@playwright/test";

import { demoCreds } from "./support/env";
import { seedAuthByApi } from "./support/auth";

// 知识库同名重传去重 E2E（Issue #79 补盲）：
// 连续两次上传同名文档 → 后端复用已有记录，列表里只出现 1 条（不产生重复行）。
// 测试结束删除本次上传的文档，避免污染种子库。
//
// 登录预算（Issue #79 红线）：demo 账号 1 次页面登录（seedAuthByApi 内含 API 登录）。

test("知识库：同名文档连续上传两次只保留一条记录（Issue #79）", async ({ page, request }) => {
  const demo = demoCreds();
  await seedAuthByApi(page, request, demo.account, demo.password, "/knowledge");
  await expect(page.getByRole("heading", { name: "知识库" })).toBeVisible({ timeout: 30_000 });

  const title = `E2E 去重测试 ${Date.now()}`;
  const markdown = new TextEncoder().encode(
    "# E2E 去重测试文档\n\n这是用于验证同名上传复用逻辑的测试文档。\n",
  );
  const form = {
    title,
    file: {
      name: "e2e-dedupe.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(markdown),
    },
  };

  const token = await page.evaluate(() => {
    const raw = localStorage.getItem("access_token") ?? "";
    return raw;
  });
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  // 直接走 API 上传两次（避开文件选择框，双视口稳定）；页面只负责展示与清理。
  const first = await request.post("/api/v1/knowledge/documents", {
    headers,
    multipart: form,
  });
  expect(first.ok()).toBeTruthy();
  const firstDoc = (await first.json()) as { id: string; title: string };
  expect(firstDoc.title).toBe(title);

  const second = await request.post("/api/v1/knowledge/documents", {
    headers,
    multipart: form,
  });
  expect(second.ok()).toBeTruthy();
  const secondDoc = (await second.json()) as { id: string };
  expect(secondDoc.id, "同名重传应复用同一条记录，而不是新建").toBe(firstDoc.id);

  try {
    // 页面刷新后，同名标题只出现一次
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "知识库" })).toBeVisible({ timeout: 30_000 });
    const rows = page.locator('[data-test^="document-row-"]').filter({ hasText: title });
    await expect(rows).toHaveCount(1, { timeout: 30_000 });
  } finally {
    await request.delete(`/api/v1/knowledge/documents/${firstDoc.id}`, { headers });
  }
});
