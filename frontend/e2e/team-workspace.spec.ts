import { expect, test, type Page } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apiBase, demoCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

// 团队工作区 + 席位 + 导师批注走查（Phase 2）
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "screenshots");
const API = apiBase();

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: resolve(SHOTS, `team-${name}-${test.info().project.name}.png`),
    fullPage: true,
  });
}

test("团队页：创建团队 + 席位用量展示", async ({ page, request }) => {
  // 唯一名字（双视口 + 重跑都不冲突）
  const stamp = `${Date.now()}-${test.info().project.name}`;
  const teamName = `E2E 团队 ${stamp}`;
  const slug = `e2e-team-${stamp}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");

  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/workspaces");

  await expect(page.getByRole("heading", { name: "团队" })).toBeVisible({ timeout: 30_000 });
  await shot(page, "list");

  await page.getByRole("button", { name: /创建团队/ }).click();
  const form = page.locator('[data-test="workspace-create-form"]');
  await expect(form).toBeVisible();

  // **先填 slug 再填名字**：名字的 blur 会触发自动派生，
  // 若此时 slug 还没被用户"碰过"，派生值会覆盖/拼接用户输入。
  // 反过来先填 slug（触发 input → slugTouched=true）就完全避免了这条路径。
  await page.locator("#ws-slug").fill(slug);
  await page.locator("#ws-name").fill(teamName);
  await expect(page.locator("#ws-slug")).toHaveValue(slug);
  await form.getByRole("button", { name: "创建" }).click();

  // 用唯一名字定位，绝不会匹配到多个
  const row = page.locator('[data-test^="workspace-row-"]').filter({ hasText: teamName });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("席位 1/");
  await shot(page, "created");

  await row.getByRole("link", { name: "管理成员" }).click();
  await expect(page.locator('[data-test="workspace-detail-name"]')).toHaveText(teamName);
  await expect(page.locator('[data-test="workspace-seat-usage"]')).toContainText("席位 1/");
  await shot(page, "detail");

  // 生成邀请码（只显示一次）
  await page.locator('[data-test="workspace-generate-invite"]').click();
  const invite = page.locator('[data-test="workspace-detail-invite"]');
  await expect(invite).toBeVisible({ timeout: 30_000 });
  await expect(invite).toContainText("只显示这一次");
  const code = (await invite.locator("code").textContent())?.trim() ?? "";
  expect(code.length).toBeGreaterThan(10);
  await shot(page, "invite");

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test("任务详情页展示导师批注面板", async ({ page, request }) => {
  const stamp = `${Date.now()}-${test.info().project.name}`;
  const content = `E2E 批注 ${stamp}`;

  const { account, password } = demoCreds();
  const token = (await fetchAuthToken(request, account, password)).access_token;
  const headers = { Authorization: `Bearer ${token}` };

  const tasks = await request.get(`${API}/tasks?limit=50`, { headers });
  const list = (await tasks.json()) as { task_id: string; status: string }[];
  const completed = list.find((item) => item.status === "completed");
  expect(completed, "demo 账号应有已完成任务").toBeTruthy();
  const taskId = completed!.task_id;

  await seedAuthByApi(page, request, account, password, `/tasks/${taskId}`);

  // 2026-10-23 重设计：批注从「每个 tab 底部常驻」改为**侧边抽屉，默认收起**
  // （旧版挂在四个 tab 下面，含大块空态，把结果/日志挤得很长）。
  // 所以先断言抽屉默认关闭，点开后再断言面板内容。
  await expect(page.locator('[data-test="annotation-drawer"]')).toHaveCount(0);
  await page.locator('[data-test="toggle-annotation"]').click();

  await expect(page.getByRole("heading", { name: "导师批注" })).toBeVisible({
    timeout: 30_000,
  });
  await shot(page, "annotation-panel");

  // 写一条批注（内容唯一）
  await page.locator('[data-test="annotation-input"]').fill(content);
  await page.locator('[data-test="annotation-submit"]').click();

  const listLocator = page.locator('[data-test="annotation-list"]');
  await expect(listLocator).toContainText(content, { timeout: 30_000 });
  await shot(page, "annotation-created");

  // 用唯一内容定位这一行（不用位置索引，避免受历史批注影响）
  const row = listLocator.locator("li").filter({ hasText: content });
  await expect(row).toHaveCount(1);

  // 标记已解决 → 徽标出现
  await row.getByRole("button", { name: "标记已解决" }).click();
  await expect(row).toContainText("已解决", { timeout: 30_000 });
  await shot(page, "annotation-resolved");

  // 删除 → ConfirmBar 二次确认（先取消保留，再确认删除）
  await row.getByRole("button", { name: "删除" }).click();
  const confirmBtn = row.locator('[data-test^="annotation-delete-confirm-"]');
  const cancelBtn = row.locator('[data-test^="annotation-delete-cancel-"]');
  await expect(confirmBtn).toBeVisible();
  await cancelBtn.click();
  await expect(confirmBtn).toHaveCount(0);
  await expect(listLocator.locator("li").filter({ hasText: content })).toHaveCount(1);

  await row.getByRole("button", { name: "删除" }).click();
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(listLocator.locator("li").filter({ hasText: content })).toHaveCount(0, {
    timeout: 30_000,
  });
});

test("团队页：拥有者解散团队需二次确认，解散后列表消失且接口 404（issue #77）", async ({
  page,
  request,
}) => {
  const stamp = `${Date.now()}-${test.info().project.name}`;
  const teamName = `E2E 解散 ${stamp}`;
  const slug = `e2e-dissolve-${stamp}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const { account, password } = demoCreds();
  const token = (await fetchAuthToken(request, account, password)).access_token;
  const headers = { Authorization: `Bearer ${token}` };

  await seedAuthByApi(page, request, account, password, "/workspaces");
  await expect(page.getByRole("heading", { name: "团队" })).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: /创建团队/ }).click();
  const form = page.locator('[data-test="workspace-create-form"]');
  await expect(form).toBeVisible();
  await page.locator("#ws-slug").fill(slug);
  await page.locator("#ws-name").fill(teamName);
  await form.getByRole("button", { name: "创建" }).click();

  const row = page.locator('[data-test^="workspace-row-"]').filter({ hasText: teamName });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await row.getByRole("link", { name: "管理成员" }).click();
  await expect(page.locator('[data-test="workspace-detail-name"]')).toHaveText(teamName);

  const matched = page.url().match(/workspaces\/([0-9a-f-]{36})/);
  expect(matched, "详情页 URL 应包含 workspace_id").not.toBeNull();
  const workspaceId = matched![1];

  // 拥有者看到的是「解散团队」而不是「退出该团队」
  await expect(page.locator('[data-test="workspace-dissolve"]')).toBeVisible();
  await expect(page.locator('[data-test="workspace-leave"]')).toHaveCount(0);

  // 二次确认 → 解散 → 回列表且该团队消失
  await page.locator('[data-test="workspace-dissolve"]').click();
  await expect(page.locator('[data-test="workspace-dissolve-confirm"]')).toBeVisible();
  await page.locator('[data-test="workspace-dissolve-confirm"]').click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await expect(
    page.locator('[data-test^="workspace-row-"]').filter({ hasText: teamName }),
  ).toHaveCount(0, { timeout: 30_000 });

  const detailResp = await request.get(`${API}/workspaces/${workspaceId}`, { headers });
  expect(detailResp.status()).toBe(404);
});
