import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { apiBase, demoCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

/**
 * issue #77 页面级回归（2026-12-01）。
 *
 * 覆盖体检报告里两处「入口被卸载 / 表格不可浏览」：
 * 1. /tasks 空筛选/空搜索时顶部筛选工具栏必须保留（否则用户无法换关键词或切回全部）；
 * 2. /extractions 列表页有「新建抽取表」入口，详情表格外层可滚动、表头纵向吸顶，
 *    移动端首列收窄不挤掉数据列。
 *
 * 会话列表可见性见 chat-kernel.spec.ts；工作区解散见 team-workspace.spec.ts。
 */

const API = apiBase();

async function login(page: Page, request: APIRequestContext): Promise<void> {
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");
}

test.describe("issue #77 页面级回归", () => {
  test("任务列表：筛选无结果时工具栏与视图切换轨常驻，可一键清除筛选", async ({
    page,
    request,
  }) => {
    await login(page, request);
    await expect(page.locator('[data-test="task-toolbar"]')).toBeVisible({ timeout: 30_000 });

    await page.route("**/api/v1/tasks*", async (route) => {
      if (route.request().url().includes("status_group=ended")) {
        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "application/json", "X-Total-Count": "0" },
          body: "[]",
        });
        return;
      }
      await route.continue();
    });

    await page.locator('[data-test="filter-ended"]').click();

    // 空结果：出现「筛选无结果」提示，但工具栏与视图切换必须还在
    await expect(page.locator('[data-test="filtered-empty"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-test="task-toolbar"]')).toBeVisible();
    await expect(page.locator('[data-test="view-mode-list"]')).toBeVisible();

    // 一键清除筛选：切回「全部」
    await page.locator('[data-test="reset-filters"]').click();
    await expect(page.locator('[data-test="filter-all"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-test="filtered-empty"]')).toHaveCount(0);
  });

  test("抽取表：列表页新建入口与表单可用，详情表格可滚动、表头吸顶、移动端首列收窄", async ({
    page,
    request,
  }) => {
    const { account, password } = demoCreds();
    const token = (await fetchAuthToken(request, account, password)).access_token;
    const headers = { Authorization: `Bearer ${token}` };

    await seedAuthByApi(page, request, account, password, "/extractions");

    // 列表页：新建入口打开表单，默认选中第一个模板，取消可收起
    await expect(page.locator('[data-test="extraction-create-open"]')).toBeVisible({
      timeout: 30_000,
    });
    await page.locator('[data-test="extraction-create-open"]').click();
    await expect(page.locator('[data-test="extraction-create-form"]')).toBeVisible();
    await expect(page.locator('[data-test="extraction-template-empirical"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.locator('[data-test="extraction-create-cancel"]').click();
    await expect(page.locator('[data-test="extraction-create-form"]')).toBeHidden();

    // 详情页：外层容器可滚动 + 表头 sticky
    const extResp = await request.get(`${API}/extractions`, { headers });
    expect(extResp.ok()).toBeTruthy();
    const extData = (await extResp.json()) as { items?: { id: string }[] };
    const extId = extData.items?.[0]?.id;
    expect(extId, "种子库应包含抽取表").toBeTruthy();

    await page.goto(`/extractions/${extId}`, { waitUntil: "domcontentloaded" });
    const scroll = page.locator('[data-test="extraction-table-scroll"]');
    await expect(scroll).toBeVisible({ timeout: 30_000 });

    const scrollMetrics = await scroll.evaluate((el) => ({
      overflow: getComputedStyle(el).overflow,
      overflowY: getComputedStyle(el).overflowY,
      clientHeight: el.clientHeight,
    }));
    expect(`${scrollMetrics.overflow} ${scrollMetrics.overflowY}`).toMatch(/auto|scroll/);
    expect(scrollMetrics.clientHeight).toBeGreaterThan(0);

    const stickyPositions = await page
      .locator('[data-test="extraction-table"] thead th')
      .evaluateAll((els) => els.slice(0, 3).map((el) => getComputedStyle(el).position));
    expect(stickyPositions.length).toBeGreaterThan(0);
    for (const position of stickyPositions) {
      expect(position).toBe("sticky");
    }

    // 移动端：首列收窄（w-40 = 160px 量级），不挤掉数据列
    if (test.info().project.name === "mobile-chrome") {
      const firstHeaderWidth = await page
        .locator('[data-test="extraction-sticky-header"]')
        .evaluate((el) => el.getBoundingClientRect().width);
      expect(firstHeaderWidth).toBeLessThanOrEqual(210);
    }
  });
});
