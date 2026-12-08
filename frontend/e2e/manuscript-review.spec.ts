import { expect, test, type Page } from "@playwright/test";

import { seedAuthByApi } from "./support/auth";
import { demoCreds } from "./support/env";

// Issue #87 主线 A：草稿智能预审（/review）
//
// 覆盖：登录 → 打开 /review → 上传带问题的 Markdown 草稿 → 真实调用预审 API
//       → 渲染 Critical/Major 分级意见与统计 → 严重度过滤 → 导出 Markdown。
//
// 说明：隔离栈里平台模型是 deterministic（返回非 JSON），后端会走
// `llm_degraded` 降级路径，只展示确定性审计 finds；本用例上传的草稿
// 故意缺少文献 [9]（正文引用但参考表缺失），确保一定有 Critical 意见，
// 与 LLM 是否可用无关。

const MANUSCRIPT = `# 多智能体文献综述系统草稿

## 1 引言

大语言模型在文献综述任务中面临幻觉与引用漂移问题[9]，已有研究提出多智能体流水线[1]与检索增强生成方案[2, 3]。

## 2 方法

系统采用证据约束的四角色流水线[1-3]，所有论断以 [E#] 标记证据。作者(2020)开始作者(2021)开始作者(2022)开始作者(2023)开始作者(2024)开始，这一段用于触发写作质量审计的连续复述判定边界。

## 3 实验

我们在 120 条 run 上评估系统。结果表明引用可核验率显著提升[2]。

## 参考文献

[1] A Survey of Multi-Agent Systems. 2024.
[2] Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks. 2023.
`;

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, "页面不应出现横向溢出").toBe(false);
}

test.describe.configure({ mode: "serial" });

test.describe("草稿智能预审", () => {
  test("上传草稿 → 分级意见 → 过滤 → 导出 Markdown", async ({ page, request }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const creds = demoCreds();
    await seedAuthByApi(page, request, creds.account, creds.password, "/review");

    await expect(page.locator('[data-test="manuscript-dropzone"]')).toBeVisible({
      timeout: 20_000,
    });
    await expectNoHorizontalOverflow(page);

    await page.locator('[data-test="manuscript-file-input"]').setInputFiles({
      name: "draft.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(MANUSCRIPT, "utf-8"),
    });
    await expect(page.locator('[data-test="manuscript-selected-file"]')).toContainText(
      "draft.md",
    );
    await page.locator('[data-test="manuscript-verify-references"] input').uncheck();
    await page.locator('[data-test="manuscript-submit"]').click();

    // 预审包含参考表切分与确定性审计，通常 1–5s；给真实网络留出余量。
    const result = page.locator('[data-test="manuscript-review-result"]');
    await expect(result.locator('[data-test="manuscript-review-summary"]')).toBeVisible({
      timeout: 120_000,
    });
    await expect(page.locator('[data-test="manuscript-finding"]').first()).toBeVisible({
      timeout: 120_000,
    });

    // 缺 [9] 条目 → critical 至少 1 条
    const criticalCount = page.locator('[data-test="manuscript-count-critical"]');
    await expect(criticalCount).toBeVisible();
    const criticalText = (await criticalCount.innerText()).replace(/\D+/g, "");
    expect(Number(criticalText || "0")).toBeGreaterThanOrEqual(1);

    // 严重度过滤：切到 Major 后仍展示对应卡片或空态
    await page.locator('[data-test="manuscript-filter-major"]').click();
    await expect(
      page
        .locator('[data-test="manuscript-finding"], [data-test="manuscript-findings-empty"]')
        .first(),
    ).toBeVisible();
    await page.locator('[data-test="manuscript-filter-all"]').click();

    // 导出 Markdown（真实下载）
    const downloadPromise = page.waitForEvent("download", { timeout: 120_000 });
    await page.locator('[data-test="manuscript-review-export"]').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.md$/);

    await expectNoHorizontalOverflow(page);
    expect(pageErrors, `页面不应有未捕获异常: ${pageErrors.join("; ")}`).toEqual([]);
  });
});
