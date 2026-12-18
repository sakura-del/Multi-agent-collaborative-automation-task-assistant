import { expect, test } from "@playwright/test";

// 英文浏览器首访、/en/* SEO 路由、隐藏中文专属源与中英切换只读 E2E（不发送邮件、不提交任务）。
test.use({ locale: "en-US" });

test.describe("English i18n & SEO routes", () => {
  test("auto-detects English on / for non-Chinese browser and hides CNKI/Wanfang", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("body")).toContainText("Every claim,");
    await expect(page.locator("body")).not.toContainText("万方");
    await expect(page.locator("body")).not.toContainText("CNKI");
  });

  test("serves /en with hreflang SEO alternates and mirrors /en/login", async ({ page }) => {
    await page.goto("/en");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator('link[rel="alternate"][hreflang="zh-CN"]')).toHaveCount(1);
    await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveCount(1);
    await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveCount(1);
    await expect(page.locator("body")).not.toContainText("万方");
    await expect(page.locator("body")).not.toContainText("CNKI");

    // 跳转到英文登录页
    await page.goto("/en/login");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator('[data-test="auth-title"]')).toHaveText("Sign in or create an account");
    await expect(page.locator('[data-test="otp-email-input"]')).toBeVisible();
  });

  test("switches back from /en to / via LocaleSwitcher", async ({ page }) => {
    await page.goto("/en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    await page.locator('[data-test="landing-locale-select"]').click();
    await page.locator('[data-test="landing-locale-zh-CN"]').click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.locator("body")).toContainText("每一句综述");
    await expect(page.locator("body")).toContainText("CNKI");
  });
});
