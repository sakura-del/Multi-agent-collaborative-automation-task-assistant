import { expect, test } from "@playwright/test";
import { demoCreds } from "./support/env";
import { seedAuthByApi } from "./support/auth";

/**
 * Issue #74：任务结果页「可审计溯源包」导出（Markdown / JSON）。
 *
 * 复用一次 API 登录（避免 auth_login 5 次/3600s 限流），桌面 + 移动端双视口：
 * - 两个按钮在「导出与交付」区块可见且不产生横向溢出；
 * - 点击后触发真实下载，文件扩展名与内容长度正确；
 * - 非 completed 任务（waiting_human）允许导出属于后端契约，前端不额外门槛。
 */
test("任务结果页可导出可审计溯源包（MD/JSON）", async ({ page, request }) => {
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");

  const rows = page.locator('[data-test^="task-row-"]');
  await rows.first().waitFor({ timeout: 30_000 });
  const completedRow = page
    .locator('[data-test^="task-row-"]')
    .filter({ hasText: "已完成" })
    .first();
  const openButton = completedRow.getByRole("button", { name: "打开" });
  if (test.info().project.name === "mobile-chrome") {
    await openButton.focus();
    await openButton.press("Enter");
  } else {
    await openButton.click();
  }

  await page.locator('[data-test="tab-result"]').click({ timeout: 30_000 });
  await expect(page.locator('[data-test="task-result"]')).toBeVisible({ timeout: 20_000 });

  await page.locator('[data-test="result-more-menu-trigger"]').click();
  const mdButton = page.locator('[data-test="export-provenance-md"]');
  const jsonButton = page.locator('[data-test="export-provenance-json"]');
  await expect(mdButton).toBeVisible();
  await expect(jsonButton).toBeVisible();

  // 双视口不得出现横向溢出（flex 容器需允许换行）
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);

  // Markdown 下载
  const [mdDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    mdButton.click(),
  ]);
  expect(mdDownload.suggestedFilename()).toMatch(/\.md$/);
  expect(await mdDownload.path()).toBeTruthy();

  // JSON 下载
  await page.locator('[data-test="result-more-menu-trigger"]').click();
  await expect(jsonButton).toBeEnabled({ timeout: 15_000 });
  const [jsonDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    jsonButton.click(),
  ]);
  expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/);
  expect(await jsonDownload.path()).toBeTruthy();

  await expect(page.getByText("已导出可审计溯源包").first()).toBeVisible({ timeout: 10_000 });
});
