import { expect, test, type Page } from "@playwright/test";

import { demoCreds } from "./support/env";
import { seedAuthByApi } from "./support/auth";

/**
 * Issue #85：结果页「选题构思卡片」。
 *
 * 覆盖链路：读取缓存空态 → 触发生成（stub LLM 输出）→ 卡片渲染（痛点/洞见/方案/
 * 验证 + [E#] 引用徽章）→ 点击「以此选题生成开题报告」→ 跳转建任务页并携带
 * `preset/sourceTaskId/topic/ideaSummary` 参数。
 *
 * 生成动作在后端是一次真实 LLM 调用；E2E 用 `page.route` 桩掉 POST 响应，
 * 只验证前端契约与跳转，不让测试依赖模型可用性。
 */

const CARD = {
  card_id: "idea-e2e-1",
  title: "面向长综述的页码级证据回查",
  problem: "段落级引用无法定位到原文页码，导师抽查成本高",
  insight: "抽取阶段的机制三元组可复用为核验锚点",
  proposed_mechanism: "在写作节点前插入断言-页码绑定与批量核验",
  validation_plan: "15 课题语料 A/B 对比错误引用率与人工抽查耗时",
  cited_ref_ids: ["E1", "E2"],
  locators: [{ page_start: 5, page_end: 6 }],
  novelty_rationale: "把页码级证据前置到写作阶段，而非事后审计",
};

const STUB_RESPONSE = {
  task_id: "stub-task",
  cards: [CARD],
  generated_at: "2026-12-07T00:00:00Z",
};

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

test("选题构思卡片可生成并带入开题任务", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");

  // 只桩 POST 生成；GET 缓存读取走真实后端（种子任务未生成过 → 空态）。
  await page.route(/\/api\/v1\/tasks\/[^/]+\/idea-cards(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(STUB_RESPONSE),
    });
  });

  await openFirstCompletedTask(page);
  await page.locator('[data-test="tab-result"]').click({ timeout: 30_000 });
  await expect(page.locator('[data-test="task-result"]')).toBeVisible({ timeout: 20_000 });

  const panel = page.locator('[data-test="idea-cards-panel"]');
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toBeVisible({ timeout: 20_000 });

  // 空态：种子任务没有缓存卡片
  await expect(page.locator('[data-test="idea-cards-empty"]')).toBeVisible({ timeout: 20_000 });

  const generateButton = page.locator('[data-test="generate-idea-cards-btn"]');
  await generateButton.focus();
  await generateButton.press("Enter");

  await expect(page.locator('[data-test="idea-card"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-test="idea-card-title"]')).toContainText("页码级证据回查");
  await expect(page.locator('[data-test="idea-card-ref"]').first()).toHaveText("[E1]");

  // 页面不得被卡片撑出横向滚动
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);

  const useButton = page.locator('[data-test="use-idea-card-proposal-btn"]');
  await useButton.scrollIntoViewIfNeeded();
  await useButton.dispatchEvent("click");
  await expect(page).toHaveURL(/preset=thesis_proposal/, { timeout: 20_000 });
  await expect(page).toHaveURL(/sourceTaskId=/);
  await expect(page).toHaveURL(/ideaSummary=/);
  await expect(page.locator('[data-test="idea-summary-hint"]')).toBeVisible({ timeout: 20_000 });
});
