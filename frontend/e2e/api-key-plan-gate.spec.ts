import { expect, test } from "@playwright/test";

import { fetchAuthToken, seedAuthByApi } from "./support/auth";
import { apiBase, demoCreds, reconnectCreds, secondaryCreds } from "./support/env";

const API = apiBase();

/**
 * issue #76 ③：API Key 的套餐门禁。
 *
 * 免费版/学生版 `allow_api_access=False`，此前只在「持 Key 调业务接口」时被拦，
 * 仍能创建 Key —— 前端也完全没有提示。这里同时锁住 UI 与后端的拒绝语义。
 */
test.describe("API Key 套餐门禁（issue #76）", () => {
  test("免费版：设置页展示升级引导，绕过 UI 直接创建也被后端 403 拦截", async ({
    page,
    request,
  }) => {
    const { account, password } = secondaryCreds();
    const tokens = await seedAuthByApi(page, request, account, password, "/settings/api-keys");

    const gate = page.locator('[data-test="apikeys-plan-gate"]');
    await expect(gate).toBeVisible({ timeout: 30_000 });
    await expect(gate).toContainText("当前套餐不含开放 API");
    await expect(gate.locator('[data-test="apikeys-upgrade"]')).toBeVisible();
    // 未开通时不应再提供创建入口
    await expect(page.locator('[data-test="apikeys-create-toggle"]')).toHaveCount(0);

    const blocked = await request.post(`${API}/api-keys`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      data: { name: "e2e-free-should-fail" },
    });
    expect(blocked.status()).toBe(403);
    const body = (await blocked.json()) as { error_code?: string };
    expect(body.error_code).toBe("PLAN_FEATURE_UNAVAILABLE");
  });

  test("专业版：无门禁卡，可创建 Key 并用于开放 API 调用", async ({ page, request }) => {
    const { account, password } = reconnectCreds();
    const tokens = await seedAuthByApi(page, request, account, password, "/settings/api-keys");

    await expect(page.locator('[data-test="apikeys-create-toggle"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-test="apikeys-plan-gate"]')).toHaveCount(0);

    const created = await request.post(`${API}/api-keys`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      data: { name: "e2e-pro-gate-key" },
    });
    expect(created.status()).toBe(201);
    const createdBody = (await created.json()) as { key_id: string; key: string };
    // Issue #79：新签发的 Key 统一使用 vp_ 前缀（历史 maa_ Key 仍继续有效）。
    expect(createdBody.key.startsWith("vp_")).toBe(true);

    // 创建出来的 Key 必须真能用（X-API-Key 双通道鉴权）
    const openApi = await request.get(`${API}/tasks?limit=5`, {
      headers: { "X-API-Key": createdBody.key },
    });
    expect(openApi.status(), await openApi.text()).toBe(200);

    // 清理：吊销本次创建的 Key，避免污染种子账号
    const revoked = await request.delete(`${API}/api-keys/${createdBody.key_id}`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    expect([200, 204]).toContain(revoked.status());
  });

  test("机构版管理员：创建 Key 回归不受门禁影响", async ({ request }) => {
    const { account, password } = demoCreds();
    const tokens = await fetchAuthToken(request, account, password);

    const created = await request.post(`${API}/api-keys`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      data: { name: "e2e-admin-gate-key" },
    });
    expect(created.status()).toBe(201);
    const body = (await created.json()) as { key_id: string };
    await request.delete(`${API}/api-keys/${body.key_id}`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
  });
});
