import { expect, test } from "@playwright/test";

import { apiBase, demoCreds, secondaryCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

// 权限回归 E2E（Issue #79 补盲）：
// ① API Key 作用域：tasks:read Key 只能读，不能写，也不能进管理接口；吊销后立即 401。
// ② 免费版用尽：创建任务被套餐配额拦截（PLAN_QUOTA_EXCEEDED）。
// ③ 管理路由：非 admin 用户访问 /admin、/admin/byok、/design/timeline 静默回任务列表。
//
// 登录预算（Issue #79 红线）：
// - demo：1 次 API 登录（JWT 操作 Key）
// - e2efull：1 次 API 登录 + 1 次页面登录
const API = apiBase();

test("权限：API Key 作用域、免费版配额拦截与管理路由回退（Issue #79）", async ({
  page,
  request,
}) => {
  const demo = demoCreds();
  const demoToken = (await fetchAuthToken(request, demo.account, demo.password)).access_token;
  const jwtHeaders = { Authorization: `Bearer ${demoToken}` };

  const createdKeyIds: string[] = [];
  try {
    // ===== ① 窄作用域 Key：只读 tasks:read =====
    const createResp = await request.post(`${API}/api-keys`, {
      headers: jwtHeaders,
      data: { name: `E2E 权限 Key ${Date.now()}`, scopes: ["tasks:read"] },
    });
    expect(createResp.ok()).toBeTruthy();
    const created = (await createResp.json()) as { key_id: string; key: string; scopes: string[] };
    createdKeyIds.push(created.key_id);
    expect(created.key.startsWith("vp_")).toBeTruthy();
    expect(created.scopes).toEqual(["tasks:read"]);
    const keyHeaders = { "X-API-Key": created.key };

    // 读任务：允许
    const readResp = await request.get(`${API}/tasks?limit=5`, { headers: keyHeaders });
    expect(readResp.status()).toBe(200);

    // 写任务：缺 tasks:write → 403 且提示缺哪个 scope
    const writeResp = await request.post(`${API}/tasks`, {
      headers: keyHeaders,
      data: { topic: "E2E 权限测试任务（不应创建成功）", keywords: ["E2E"] },
    });
    expect(writeResp.status()).toBe(403);
    expect(await writeResp.text()).toContain("tasks:write");

    // 管理接口：API Key 通道无管理权限（401/403 都可，但不能 200）
    const adminResp = await request.get(`${API}/admin/console/overview`, { headers: keyHeaders });
    expect([401, 403]).toContain(adminResp.status());

    // 吊销后立即 401
    const revokeResp = await request.delete(`${API}/api-keys/${created.key_id}`, {
      headers: jwtHeaders,
    });
    expect([200, 204]).toContain(revokeResp.status());
    createdKeyIds.pop();
    const afterRevoke = await request.get(`${API}/tasks?limit=5`, { headers: keyHeaders });
    expect(afterRevoke.status()).toBe(401);
  } finally {
    for (const keyId of createdKeyIds) {
      await request.delete(`${API}/api-keys/${keyId}`, { headers: jwtHeaders });
    }
  }

  // ===== ② 免费版用尽：创建任务被套餐配额拦截 =====
  const sec = secondaryCreds();
  const secToken = (await fetchAuthToken(request, sec.account, sec.password)).access_token;
  const quotaResp = await request.post(`${API}/tasks`, {
    headers: { Authorization: `Bearer ${secToken}` },
    data: { topic: "E2E 免费版超额任务（不应创建成功）", keywords: ["E2E"] },
  });
  // 套餐篇数用尽：后端 PlanQuotaExceeded.status_code = 429（不是 403）。
  expect(quotaResp.status()).toBe(429);
  expect(await quotaResp.text()).toContain("PLAN_QUOTA_EXCEEDED");

  // ===== ③ 非 admin 用户：管理路由静默回任务列表 =====
  await seedAuthByApi(page, request, sec.account, sec.password, "/tasks");
  for (const path of ["/admin", "/admin/byok", "/design/timeline"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/tasks$/, { timeout: 30_000 });
    await expect(page.locator('[data-test="research-command-hub"]')).toBeVisible({ timeout: 30_000 });
  }
});
