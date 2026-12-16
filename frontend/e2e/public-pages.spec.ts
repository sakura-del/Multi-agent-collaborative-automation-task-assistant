import { expect, test } from "@playwright/test";

// 公开页 UI 打磨（Issue #26）+ 2026-11-23 登录入口统一的浏览器级验收。
// 全部只读：不发验证码、不提交表单，不依赖任何账号。
//
// 运行：E2E_BASE_URL=http://<test-host>:48081 pnpm exec playwright test e2e/public-pages.spec.ts
test.describe("公开页（Issue #26）", () => {
  test("/register 分享链接仍直达统一入口，不再有独立注册表单", async ({ page }) => {
    await page.goto("/register");

    // 对外分享的注册链接不能被弹回 /login（#26-2）
    await expect(page).toHaveURL(/\/register$/);
    // 注册已并入邮箱验证码一体流，/register 明确区分「创建账号」与「已有账号登录」（Issue #61 P1-4）
    await expect(page.locator('[data-test="auth-title"]')).toHaveText("创建 VeriPaper 账号");
    // 「自动建号」与额度口径只在下方 callout 出现一次，副标题不再重复（Issue #153）
    await expect(page.locator('[data-test="auth-hint"]')).not.toContainText("自动建号");
    await expect(page.locator('[data-test="auth-hint"]')).not.toContainText("体验额度");
    await expect(page.locator('[data-test="auth-unified-callout"]')).toContainText("自动建号");
    await expect(page.locator('[data-test="auth-unified-callout"]')).toContainText("每月免费获得 3 篇额度");
    await expect(page.locator('[data-test="auth-switch-login"]')).toBeVisible();
    await expect(page.locator('[data-test="otp-email-input"]')).toBeVisible();
    // 旧的「用户名 + 邮箱 + 密码」注册表单已退役，不能只改文案却留着旧字段
    await expect(page.locator("#username")).toHaveCount(0);
  });

  test("默认是邮箱验证码入口，密码表单是兜底且可往返", async ({ page }) => {
    await page.goto("/login");

    await expect(page.locator('[data-test="auth-title"]')).toHaveText("登录或创建账号");
    await expect(page.locator('[data-test="otp-email-input"]')).toBeVisible();
    await expect(page.locator('[data-test="oauth-google-btn"]')).toBeVisible();
    await expect(page.locator('[data-test="oauth-github-btn"]')).toBeVisible();
    // 密码表单不是默认步：未切换前不该渲染 #account（否则用户会以为系统仍要求密码）
    await expect(page.locator("#account")).toHaveCount(0);

    await page.locator('[data-test="toggle-password-login"]').click();
    await expect(page.locator("#account")).toBeVisible();
    await expect(page.locator("#password")).toBeVisible();
    await expect(page.locator('[data-test="forgot-password"]')).toBeVisible();

    await page.locator('[data-test="back-to-otp"]').click();
    await expect(page.locator('[data-test="otp-email-input"]')).toBeVisible();
    await expect(page.locator("#account")).toHaveCount(0);
  });

  test("Logo 是链接，「证据可回溯」是标签而不是假链接", async ({ page }) => {
    await page.goto("/login");

    await expect(page.locator('a[data-test="brand-home"]').first()).toHaveAttribute("href", "/");

    const tag = page.locator('[data-test="proof-traceable-tag"]');
    await expect(tag).toHaveCount(1);
    // 示例卡片在左栏，窄屏整栏隐藏；可见性只在桌面视口要求
    if (test.info().project.name === "chromium") {
      await expect(tag).toBeVisible();
    }
    expect(await tag.evaluate((el) => el.tagName)).toBe("SPAN");
    expect(await tag.evaluate((el) => el.closest("a") === null)).toBe(true);
    expect(await tag.evaluate((el) => getComputedStyle(el).cursor)).not.toBe("pointer");
  });

  test("中文文案没有逗号后空格", async ({ page }) => {
    await page.goto("/login");

    // 路由懒加载且 App.vue 包裹路由过渡，先用 Web-first 自动重试断言等待目标视图挂载就位
    await expect(page.locator('[data-test="auth-title"]')).toBeVisible();
    await expect(page.locator("body")).toContainText("你负责判断，系统负责");

    // 用 textContent 而不是 innerText：`<br>` 在 innerText 里是换行，
    // 会被 /，\s/ 误判成「逗号后空格」（这正是巡检报告里标题那条的来源）。
    const text = (await page.locator("body").textContent()) ?? "";
    expect(text).not.toMatch(/[\u4e00-\u9fa5]，\s/);
    expect(text).toContain("你负责判断，系统负责");
  });

  test("重置密码页有品牌页头与「返回登录」入口", async ({ page }) => {
    await page.goto("/password-reset");

    await expect(page.getByRole("heading", { name: "重置密码" })).toBeVisible();
    await expect(page.locator('a[aria-label="VeriPaper 首页"]:visible').first()).toBeVisible();

    const back = page.locator('[data-test="reset-back-to-login"]');
    await expect(back).toBeVisible();
    // 页脚与 /login 一致：隐私政策 / 用户协议链接（Issue #101）
    await expect(page.locator('[data-test="reset-privacy-link"]')).toHaveAttribute("href", "/privacy");
    await expect(page.locator('[data-test="reset-terms-link"]')).toHaveAttribute("href", "/terms");
    await back.click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('[data-test="auth-title"]')).toHaveText("登录或创建账号");
  });

  test("Issue #61 公开页：免登录示例 /demo、隐私政策 /privacy、用户协议 /terms 与移动端无横向溢出", async ({ page }) => {
    for (const path of ["/", "/demo", "/login", "/register", "/password-reset", "/privacy", "/terms"]) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `${path} 存在横向溢出`).toBe(false);
    }

    await page.goto("/demo");
    await expect(page.locator('[data-test="demo-report-title"]')).toBeVisible();
    await page.locator('[data-test="demo-page-marker-2"]').click();
    await expect(page.locator('[data-test="demo-page-verifier"]')).toContainText("10.1016/j.jbi.2025.104612");

    // 矩阵视角的百分比口径与报告 / PRISMA 一致（Issue #101）
    await page.locator('[data-test="demo-tab-matrix"]').click();
    await expect(page.locator('[data-test="demo-panel-matrix"]')).toContainText("68.2%");

    await page.goto("/privacy");
    await expect(page.locator('[data-test="privacy-title"]')).toBeVisible();
    await expect(page.locator("body")).toContainText("绝不");

    await page.goto("/terms");
    await expect(page.locator('[data-test="terms-title"]')).toBeVisible();
  });
});
