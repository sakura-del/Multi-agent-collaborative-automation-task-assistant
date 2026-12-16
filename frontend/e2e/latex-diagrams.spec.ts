import { expect, test, type Page } from "@playwright/test";

import { demoCreds } from "./support/env";
import { seedAuthByApi } from "./support/auth";

/**
 * Issue #106：Overleaf-ready LaTeX 工程包直出 + 声明式综述配图。
 *
 * 两个能力都挂在任务结果页：
 * 1. 「导出与交付」里的 `export-latex-btn` → 选择模板 → 下载 .zip；
 * 2. 结果页下方的 `survey-diagrams` 面板（时间轴 / 证据热力图 / 方法分类树）。
 *
 * 只用种子数据里的「已完成」任务，不新建任务（省去 25 分钟真实流水线等待）。
 * 单条用例只登录一次：`auth_login` 限流为 5 次 / 3600s，拆 test 会撞 429。
 */

async function openFirstCompletedTask(page: Page): Promise<void> {
  await page.goto("/tasks");
  const rows = page.locator('[data-test^="task-row-"]');
  await rows.first().waitFor({ timeout: 30_000 });
  const count = await rows.count();
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    if ((await row.innerText()).includes("已完成")) {
      const openButton = row.getByRole("button", { name: "打开" });
      if (test.info().project.name === "mobile-chrome") {
        await openButton.focus();
        await openButton.press("Enter");
      } else {
        await openButton.click();
      }
      await expect(page.locator('[data-test="tab-plan"]')).toBeVisible({ timeout: 20_000 });
      return;
    }
  }
  throw new Error("种子数据中找不到已完成任务");
}

test("LaTeX 工程包可下载，声明式配图面板在双视口可用", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");

  await openFirstCompletedTask(page);
  await page.locator('[data-test="tab-result"]').click({ timeout: 30_000 });
  await expect(page.locator('[data-test="task-result"]')).toBeVisible({ timeout: 20_000 });

  // ---- Phase 1：LaTeX 工程包 ----
  await page.locator('[data-test="result-more-menu-trigger"]').click();
  const latexButton = page.locator('[data-test="export-latex-btn"]');
  await expect(latexButton).toBeVisible();
  await latexButton.focus();
  await latexButton.press("Enter");

  const dialog = page.locator('[data-test="latex-template-dialog"]');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const defaultOption = page.locator('[data-test="latex-template-generic_ctex"]');
  await expect(defaultOption).toHaveAttribute("aria-checked", "true");

  const ieeeOption = page.locator('[data-test="latex-template-ieee"]');
  // 移动端弹层动画期间遮罩可能拦截指针事件；直接派发 click，状态断言随后验证。
  await ieeeOption.dispatchEvent("click");
  await expect(ieeeOption).toHaveAttribute("aria-checked", "true");

  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.locator('[data-test="latex-export-confirm"]').dispatchEvent("click"),
  ]);
  const path = await download.path();
  expect(path).toBeTruthy();
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  await expect(dialog).toBeHidden({ timeout: 10_000 });

  // ---- Phase 2：声明式配图面板 ----
  await page.locator('[data-test="result-more-menu-trigger"]').click();
  await page.locator('[data-test="toggle-evidence-rail"]').click();
  const panel = page.locator('[data-test="survey-diagrams"]');
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-test="diagram-timeline"]')).toBeVisible();
  await expect(page.locator('[data-test="diagram-heatmap"]')).toBeVisible();
  await expect(page.locator('[data-test="diagram-taxonomy"]')).toBeVisible();

  // 种子任务带 bibliography 年份与 evidence_matrix，时间轴/热力图应有 SVG 内容；
  // 分类树为异步 Mermaid 渲染，渲染失败时组件会降级展示源码，两者都接受。
  await expect
    .poll(
      async () => await panel.locator("svg").count(),
      { timeout: 30_000, message: "配图面板应渲染出 SVG（时间轴/热力图/Mermaid）" },
    )
    .toBeGreaterThanOrEqual(2);
  const taxonomy = page.locator('[data-test="diagram-taxonomy"]');
  const taxonomySvg = taxonomy.locator("div.overflow-x-auto svg").first();
  const taxonomySource = taxonomy.locator('[data-test="taxonomy-mermaid-source"]');
  await expect(taxonomySvg.or(taxonomySource)).toBeVisible({ timeout: 30_000 });

  // 横向滚动容器内可滚动，但页面本身不得被撑宽
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
