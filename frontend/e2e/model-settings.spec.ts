import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { apiBase, demoCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

// 我的模型页 E2E（Issue #15 BYOK）。
//
// 验的是**用户真实路径**：登录 → 接入一把 key → 列表里能看到脱敏值 →
// 「测试连接」失败时不假装成功 → 删除需要二次确认（含取消保留）。
//
// 清理：用例前后都调用 API 删除本 spec 创建的凭据，避免污染目标库。

const API = apiBase();
const NAME_PREFIX = "E2E 模型凭据";
const PLAINTEXT = "sk-e2e-0123456789abcdefghij";

async function login(page: Page, request: APIRequestContext) {
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");
}

async function bearer(request: APIRequestContext): Promise<string> {
  const { account, password } = demoCreds();
  return (await fetchAuthToken(request, account, password)).access_token;
}

/** 清掉历史残留 + 本次创建（上次跑挂时可能留下）。 */
async function cleanup(request: APIRequestContext) {
  const token = await bearer(request);
  const headers = { Authorization: `Bearer ${token}` };
  const resp = await request.get(`${API}/llm-credentials`, { headers });
  if (!resp.ok()) {
    return;
  }
  for (const item of (await resp.json()) as { credential_id: string; name: string }[]) {
    if (item.name.startsWith(NAME_PREFIX)) {
      await request.delete(`${API}/llm-credentials/${item.credential_id}`, { headers });
    }
  }
}

test("我的模型：接入 / 脱敏 / 测试失败不伪装 / 二次确认删除", async ({ page, request }) => {
  const name = `${NAME_PREFIX} ${Date.now()}`;

  await cleanup(request);
  try {
    await login(page, request);
    await page.goto("/settings/models");
    await expect(page.locator('[data-test="model-create-open"]')).toBeVisible({ timeout: 30_000 });

    // ① 接入：自定义端点 + 假 key（保存不做联网校验，所以能存进去）
    await page.locator('[data-test="model-create-open"]').click();
    await page.locator('[data-test="model-name"]').fill(name);
    await page.locator('[data-test="model-provider"]').click();
    await page.locator('[data-test="model-provider-option-custom"]').click();
    await page.locator('[data-test="model-base-url"]').fill("https://byok-e2e.invalid/v1");
    await page.locator('[data-test="model-id"]').fill("e2e-model");
    await page.locator('[data-test="model-key"]').fill(PLAINTEXT);

    // ② 测试连接：域名不解析 → 必须明确显示失败，而不是弹「连接成功」
    await page.locator('[data-test="model-probe"]').click();
    const probeResult = page.locator('[data-test="model-probe-result"]');
    await expect(probeResult).toBeVisible({ timeout: 30_000 });
    await expect(probeResult).toContainText("连接失败");

    await page.locator('[data-test="model-submit"]').click();

    // ③ 列表：名称在、明文不在、只显示脱敏值
    const row = page.locator('[data-test="models-list"] li', { hasText: name });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText("e2e-model");
    await expect(row).not.toContainText(PLAINTEXT);
    await expect(row).toContainText("sk-");

    // ④ 删除：从「⋯ 更多操作」展开后进入 ConfirmBar，取消保留，再确认删除
    await row.locator('button[data-test^="model-actions-"]').click();
    await row.getByRole("menuitem", { name: "删除" }).click();
    await expect(row.getByRole("button", { name: /确认删除/ })).toBeVisible();
    await row.getByRole("button", { name: "取消" }).click();
    await expect(row.getByRole("button", { name: /确认删除/ })).toHaveCount(0);
    await expect(page.locator('[data-test="models-list"] li', { hasText: name })).toHaveCount(1);

    await row.locator('button[data-test^="model-actions-"]').click();
    await row.getByRole("menuitem", { name: "删除" }).click();
    await expect(row.getByRole("button", { name: /确认删除/ })).toBeVisible();
    await row.getByRole("button", { name: /确认删除/ }).click();
    await expect(page.locator('[data-test="models-list"] li', { hasText: name })).toHaveCount(0, {
      timeout: 30_000,
    });
  } finally {
    await cleanup(request);
  }
});

test("侧栏：折叠成图标轨，图标可切页", async ({ page, request }) => {
  // 移动端侧栏是抽屉（nav-mobile-trigger 打开），没有「折叠成图标轨」这个形态
  test.skip(test.info().project.name === "mobile-chrome", "移动端侧栏为抽屉，无折叠轨");
  await login(page, request);

  const sidebar = page.locator('[data-test="app-sidebar"]');
  await expect(sidebar).toBeVisible();
  const expanded = await sidebar.boundingBox();

  await page.locator('[data-test="nav-collapse"]').click();
  await expect(page.locator('[data-test="nav-expand"]')).toBeVisible();
  await page.waitForTimeout(700);
  const collapsed = await sidebar.boundingBox();
  expect(collapsed?.width ?? 0).toBeLessThan(expanded?.width ?? 0);

  // 折叠态图标仍是链接：直接点就能切页（快速导航已移除）
  await expect(page.locator('[data-test="nav-picker-trigger"]')).toHaveCount(0);
  await page.locator('[data-test="nav-knowledge"]').click();
  await page.waitForURL("**/knowledge", { timeout: 10_000 });

  // Ctrl/Cmd+B 展开
  await page.keyboard.press("Control+b");
  await expect(page.locator('[data-test="nav-collapse"]')).toBeVisible({ timeout: 5_000 });
});

// 万方中文文献源 BYOK（Issue #79 补盲）。
//
// 只验证「保存 → 脱敏回显 → 删除恢复未配置」这条管理链路：
// 不创建任务、不触发任何真实万方外呼（隔离栈里 save 只落库加密，不联网校验）。
// 登录预算：seedAuthByApi 内 fetchAuthToken 在 worker 级缓存，本 test 不额外请求 /auth/login。
const WANFANG_KEY = "38704_e2e-only-0123456789abcdef";

test("万方 BYOK：保存后只回显脱敏掩码，删除恢复未配置（Issue #79）", async ({ page, request }) => {
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/settings/models");

  const token = await page.evaluate(
    () => localStorage.getItem("access_token") ?? "",
  );
  const headers = { Authorization: `Bearer ${token}` };

  async function resetWanfang() {
    await request.delete(`${API}/data-source-credentials/wanfang`, { headers });
  }
  async function getWanfang() {
    const resp = await request.get(`${API}/data-source-credentials`, { headers });
    expect(resp.ok()).toBeTruthy();
    const text = await resp.text();
    const list = JSON.parse(text) as {
      provider: string;
      configured: boolean;
      key_mask?: string | null;
    }[];
    return {
      text,
      item: list.find((entry) => entry.provider === "wanfang"),
    };
  }

  await resetWanfang();
  try {
    const card = page.locator('[data-test="wanfang-byok-card"]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText("未配置");

    // ① 保存：只显示脱敏掩码，明文既不在响应体也不在页面 DOM
    await page.locator('[data-test="wanfang-key"]').fill(WANFANG_KEY);
    await page.locator('[data-test="wanfang-save"]').click();
    await expect(page.locator('[data-test="wanfang-message"]')).toContainText("已保存", {
      timeout: 30_000,
    });
    await expect(card).toContainText("已配置");

    const saved = await getWanfang();
    expect(saved.item?.configured).toBe(true);
    expect(saved.item?.key_mask).toBeTruthy();
    expect(saved.text).not.toContain(WANFANG_KEY);
    await expect(page.locator("body")).not.toContainText(WANFANG_KEY);

    // ② 刷新后回显：仍是已配置 + 掩码，明文不出现
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-test="wanfang-byok-card"]')).toContainText("已配置", {
      timeout: 30_000,
    });
    await expect(page.locator('[data-test="wanfang-byok-card"]')).toContainText(
      saved.item!.key_mask!,
    );
    await expect(page.locator("body")).not.toContainText(WANFANG_KEY);

    // ③ 删除需二次确认，确认后恢复未配置
    await page.locator('[data-test="wanfang-delete"]').click();
    await expect(page.locator('[data-test="wanfang-confirm-delete-confirm"]')).toBeVisible();
    await page.locator('[data-test="wanfang-confirm-delete-confirm"]').click();
    await expect(page.locator('[data-test="wanfang-message"]')).toContainText("已删除", {
      timeout: 30_000,
    });
    await expect(page.locator('[data-test="wanfang-byok-card"]')).toContainText("未配置");
    const removed = await getWanfang();
    expect(removed.item?.configured).toBe(false);
  } finally {
    await resetWanfang();
  }
});
