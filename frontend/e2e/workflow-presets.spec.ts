import { expect, test } from "@playwright/test";

import { demoCreds } from "./support/env";
import { seedAuthByApi } from "./support/auth";

// 工作流预设 E2E（Issue #79）：5 类预设切换时专属输入区动态显隐，
// 并用「开题报告 + 离线语料」走一遍真实创建链路（跳转任务详情）。
//
// 登录预算（Issue #79 红线）：demo 账号只做 1 次页面登录（seedAuthByApi 内部 API 登录 + 页面注入）。

const PRESET_IDS = [
  "literature_review",
  "research_gaps",
  "verify_citations",
  "citation_snowballing",
  "thesis_proposal",
] as const;

test("工作流预设：5 类预设切换与开题报告创建链路（Issue #79）", async ({ page, request }) => {
  const demo = demoCreds();
  await seedAuthByApi(page, request, demo.account, demo.password, "/tasks");
  await expect(page.locator('[data-test="new-task"]')).toBeVisible({ timeout: 30_000 });

  await page.locator('[data-test="new-task"]').click();
  await expect(page.locator('[data-test="topic"]')).toBeVisible({ timeout: 15_000 });

  // ===== ① 5 个预设卡片：单选语义 + 专属输入区显隐 =====
  await expect(page.locator('[role="radio"][data-test^="preset-"]')).toHaveCount(5);
  for (const presetId of PRESET_IDS) {
    const radio = page.locator(`[data-test="preset-${presetId}"]`);
    await expect(radio).toBeVisible();
    await radio.click();
    await expect(radio).toHaveAttribute("aria-checked", "true");

    // 只有「验证引用」需要粘贴待核验草稿
    if (presetId === "verify_citations") {
      await expect(page.locator('[data-test="draft-text"]')).toBeVisible();
    } else {
      await expect(page.locator('[data-test="draft-text"]')).toHaveCount(0);
    }
    // 只有「引文滚雪球」需要种子 DOI
    if (presetId === "citation_snowballing") {
      await expect(page.locator('[data-test="seed-doi-input"]')).toBeVisible();
    } else {
      await expect(page.locator('[data-test="seed-doi-input"]')).toHaveCount(0);
    }
  }

  // 开题报告的选题占位提示（用户能感知到预设已切换）
  await expect(page.locator('[data-test="topic"]')).toHaveAttribute("placeholder", /STM32/);

  // ===== ② 开题报告 + 离线语料：真实创建并跳转任务详情 =====
  await page.locator('[data-test="topic"]').fill("基于 STM32 的低功耗运动手环心率监测系统设计");
  await page.locator('[data-test="keyword-input"]').fill("STM32");
  await page.locator('[data-test="keyword-add-btn"]').click();
  await page.locator('[data-test="toggle-advanced-options"]').click();
  await expect(page.locator('[data-test="offline"]')).toBeEnabled();
  await page.locator('[data-test="offline"]').check();

  await page.locator('[data-test="submit"]').click();
  await page.waitForURL(/\/tasks\/[0-9a-f-]{36}$/, { timeout: 90_000 });
  await expect(page.locator('[data-test="tab-plan"]')).toBeVisible({ timeout: 30_000 });
});
