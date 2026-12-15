import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

const mocks = vi.hoisted(() => ({
  requestEmailOtp: vi.fn(),
  verifyEmailOtp: vi.fn(),
  login: vi.fn(),
  me: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("@/api/growth", () => ({
  trackEvent: mocks.trackEvent,
}));

vi.mock("@/api/auth", () => ({
  authApi: {
    requestEmailOtp: mocks.requestEmailOtp,
    verifyEmailOtp: mocks.verifyEmailOtp,
    getOAuthAuthorizeUrl: (provider: string) => `/api/v1/auth/oauth/${provider}/authorize`,
    exchangeOAuthCode: vi.fn(),
    login: mocks.login,
    me: mocks.me,
    register: vi.fn(),
    refresh: vi.fn(),
  },
  default: {
    requestEmailOtp: mocks.requestEmailOtp,
    verifyEmailOtp: mocks.verifyEmailOtp,
    getOAuthAuthorizeUrl: (provider: string) => `/api/v1/auth/oauth/${provider}/authorize`,
    login: mocks.login,
    me: mocks.me,
  },
}));

vi.mock("@/api/client", () => ({
  default: {
    get: vi.fn(),
    defaults: { baseURL: "http://api.test" },
  },
  getAccessToken: () => null,
  getRefreshToken: () => null,
  persistTokens: vi.fn(),
  clearTokens: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
}));

import LoginView from "@/views/LoginView.vue";

function buildRouter() {
  const stub = { template: "<div />" };
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: stub },
      { path: "/demo", name: "demo", component: stub },
      { path: "/login", name: "login", component: stub },
      { path: "/register", name: "register", component: stub },
      { path: "/privacy", name: "privacy", component: stub },
      { path: "/terms", name: "terms", component: stub },
      { path: "/password-reset", name: "password-reset", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
    ],
  });
}

async function mountLogin(path = "/login") {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = buildRouter();
  await router.push(path);
  await router.isReady();
  const wrapper = mount(LoginView, {
    global: { plugins: [pinia, router] },
  });
  await flushPromises();
  return { wrapper, router };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestEmailOtp.mockResolvedValue({
    message: "验证码已发送至你的邮箱，请查收。",
    cooldown_seconds: 60,
  });
  mocks.verifyEmailOtp.mockResolvedValue({
    access_token: "acc-123",
    refresh_token: "ref-123",
    token_type: "bearer",
    expires_in: 1800,
  });
  mocks.me.mockResolvedValue({
    id: "u1",
    username: "alice_1234",
    email: "alice@example.com",
    role: "user",
    is_active: true,
    email_verified: true,
  });
});

describe("登录/注册一体流（Email OTP + Magic Link）", () => {
  it("首屏展示 Google / GitHub OAuth 入口与统一邮箱输入，不再区分登录/注册 Tab", async () => {
    const { wrapper } = await mountLogin();

    expect(wrapper.get('[data-test="auth-title"]').text()).toBe("登录或创建账号");
    expect(wrapper.get('[data-test="oauth-google-btn"]').attributes("href")).toBe(
      "/api/v1/auth/oauth/google/authorize",
    );
    expect(wrapper.get('[data-test="oauth-github-btn"]').attributes("href")).toBe(
      "/api/v1/auth/oauth/github/authorize",
    );
    expect(wrapper.find('[data-test="otp-email-input"]').exists()).toBe(true);
    expect(wrapper.find('[role="tab"]').exists()).toBe(false);
  });

  it("提交邮箱后发送验证码并进入 6 位验证码输入态，验证通过跳转工作台", async () => {
    const { wrapper, router } = await mountLogin();

    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    expect(mocks.requestEmailOtp).toHaveBeenCalledWith("alice@example.com");
    expect(wrapper.get('[data-test="auth-title"]').text()).toBe("输入邮箱验证码");
    const sentNotice = wrapper.get('[data-test="otp-sent-notice"]');
    expect(sentNotice.text()).toContain("6 位验证码与一键登录链接已发至");
    expect(sentNotice.text()).toContain("alice@example.com");
    expect(sentNotice.find(".truncate").exists()).toBe(false);
    expect(sentNotice.find(".break-all").exists()).toBe(true);
    // #169：等待页必须给出垃圾箱与 OAuth 兜底引导，避免新用户卡在收信环节
    const spamHint = wrapper.get('[data-test="otp-spam-hint"]');
    expect(spamHint.text()).toContain("垃圾邮件");
    expect(spamHint.text()).toContain("Google");
    expect(spamHint.text()).toContain("GitHub");

    await wrapper.get('[data-test="otp-code-input"]').setValue("123456");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    expect(mocks.verifyEmailOtp).toHaveBeenCalledWith({
      email: "alice@example.com",
      code: "123456",
    });
    expect(router.currentRoute.value.name).toBe("tasks");
  });

  it("URL 带 magic_token 时自动核验并跳转工作台", async () => {
    const { router } = await mountLogin("/login?magic_token=token-abc-1234567890");
    expect(mocks.verifyEmailOtp).toHaveBeenCalledWith({
      magic_token: "token-abc-1234567890",
    });
    expect(router.currentRoute.value.name).toBe("tasks");
  });

  it("点击底部「使用账号密码登录」可展开密码表单（兼容管理员与忘记密码）", async () => {
    const { wrapper } = await mountLogin();

    await wrapper.get('[data-test="toggle-password-login"]').trigger("click");
    await flushPromises();

    expect(wrapper.find("#account").exists()).toBe(true);
    expect(wrapper.find("#password").exists()).toBe(true);
    expect(wrapper.get("#password").attributes("placeholder")).toBe("请输入密码");
    expect(wrapper.find('[data-test="forgot-password"]').exists()).toBe(true);
  });

  it("Logo 是可点的首页链接，左侧玻璃能力岛展示 3 张能力子卡且不含旧版色值或 SVG 壳", async () => {
    const { wrapper } = await mountLogin();

    const brand = wrapper.get('[data-test="brand-home"]');
    expect(brand.element.tagName).toBe("A");
    expect(brand.attributes("href")).toBe("/");

    const tag = wrapper.get('[data-test="proof-traceable-tag"]');
    expect(tag.element.tagName).toBe("SPAN");
    expect(tag.element.closest("a")).toBeNull();

    const showcase = wrapper.get('[data-test="auth-glass-showcase"]');
    expect(showcase.text()).toContain("证据驱动的综述合成");
    expect(showcase.text()).toContain("四智能体自主交叉核验");
    expect(showcase.text()).toContain("98.6% Crossref & OpenAlex DOI 审计");
    expect(showcase.text()).toContain("PRISMA 2020 与 GB/T 7714-2025 就绪");

    const html = wrapper.html();
    expect(html).not.toContain("#FAF9F6");
    expect(html).not.toContain("#0F4C3A");
    expect(html).not.toContain("/logo.svg");
  });

  it("Step 2 展示 6 格毛玻璃验证码晶格，支持逐位输入与虚/实线态区分", async () => {
    const { wrapper } = await mountLogin();
    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    // 初始 6 格均为空槽（border-dashed + 真实 6px 几何圆点，无 placeholder 字体圆点）
    const d0 = wrapper.get('[data-test="otp-digit-0"]');
    const d4 = wrapper.get('[data-test="otp-digit-4"]');
    const d5 = wrapper.get('[data-test="otp-digit-5"]');
    expect(d0.classes()).toContain("border-dashed");
    expect(d5.classes()).toContain("border-dashed");
    expect(d5.attributes("placeholder")).toBeUndefined();
    expect(wrapper.findAll('[data-test="otp-empty-dot"]')).toHaveLength(6);

    // 逐位输入前 4 位，切换为实线已填格，未填格保持虚线
    for (const [idx, ch] of ["4", "8", "2", "9"].entries()) {
      await wrapper.get(`[data-test="otp-digit-${idx}"]`).setValue(ch);
    }
    expect(d0.classes()).toContain("border-solid");
    expect(d5.classes()).toContain("border-dashed");
    expect((wrapper.get('[data-test="otp-code-input"]').element as HTMLInputElement).value).toBe("4829");

    // 聚焦第 5 格时切换为强青蓝实线聚焦框并隐藏中心空槽圆点
    await d4.trigger("focus");
    expect(d4.classes()).toContain("border-solid");
    expect(wrapper.findAll('[data-test="otp-empty-dot"]')).toHaveLength(1);
  });

  it("URL 携带 ?topic= 参数时，认证成功后透传跳转至工作台", async () => {
    const { wrapper, router } = await mountLogin("/login?topic=LLM+Radiology");

    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();
    await wrapper.get('[data-test="otp-code-input"]').setValue("123456");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    expect(router.currentRoute.value.name).toBe("tasks");
    expect(router.currentRoute.value.query.topic).toBe("LLM Radiology");
  });

  it("OAuth 入口文案全中文化，验证码重发按钮带 tabular-nums 与最小宽度防抖，ErrorBanner 可关闭复位", async () => {
    const { wrapper } = await mountLogin();

    expect(wrapper.get('[data-test="oauth-google-btn"]').text()).toBe("使用 Google 账号继续");
    expect(wrapper.get('[data-test="oauth-github-btn"]').text()).toBe("使用 GitHub 账号继续");

    // 验证码步骤检查倒计时防抖类与 ErrorBanner @dismiss
    mocks.verifyEmailOtp.mockRejectedValue(new Error("验证码错误"));
    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    const resendBtn = wrapper.get('[data-test="otp-resend-btn"]');
    expect(resendBtn.classes()).toContain("tabular-nums");
    expect(resendBtn.classes()).toContain("min-w-[6.5rem]");

    await wrapper.get('[data-test="otp-code-input"]').setValue("000000");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain("验证码错误");

    await wrapper.get('[role="alert"] button').trigger("click");
    await flushPromises();
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toContain("验证码错误");
  });

  it("从 Step 2（验证码）点击「更换邮箱」返回 Step 1 时不触发运行时崩溃", async () => {
    const { wrapper } = await mountLogin();

    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();
    expect(wrapper.find('[data-test="otp-code-input"]').exists()).toBe(true);

    await wrapper.get('[data-test="otp-change-email"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="otp-email-input"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="otp-code-input"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="auth-title"]').text()).toBe("登录或创建账号");
  });

  it("Step 2 切换无外框悬浮水晶双岛（顶栏常驻、无假窗口与三圆点、经「更换邮箱」回 Step 1 再切密码零崩溃）", async () => {
    const { wrapper } = await mountLogin();

    await wrapper.get('[data-test="otp-email-input"]').setValue("alice@example.com");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();
    expect(wrapper.find('[data-test="otp-code-input"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="auth-workbench-window"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="auth-workbench-preview"]').exists()).toBe(true);
    expect(wrapper.find("header.sticky").exists()).toBe(true);
    expect(wrapper.find('[data-test="toggle-password-login"]').exists()).toBe(false);

    const html = wrapper.html();
    for (const hex of ["FF5F56", "FFBD2E", "27C93F"]) {
      expect(html).not.toContain(`#${hex}`);
    }

    // 4 枚智能体开口进度弧圆章 + 3 枚弧端圆珠 + 1 枚琥珀警示三角
    const arcs = wrapper.findAll('[data-test="agent-progress-arc"]');
    expect(arcs).toHaveLength(4);
    for (const arc of arcs) {
      const dash = arc.attributes("stroke-dasharray") ?? "";
      const [lenStr, circStr] = dash.split(/\s+/);
      expect(Number(lenStr)).toBeGreaterThan(0);
      expect(Number(lenStr)).toBeLessThan(Number(circStr));
    }
    expect(wrapper.findAll('[data-test="agent-arc-dot"]')).toHaveLength(3);
    expect(wrapper.findAll('[data-test="agent-warning-triangle"]')).toHaveLength(1);

    await wrapper.get('[data-test="otp-change-email"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="auth-glass-showcase"]').exists()).toBe(true);

    await wrapper.get('[data-test="toggle-password-login"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("#account").exists()).toBe(true);
    expect(wrapper.find('[data-test="otp-code-input"]').exists()).toBe(false);

    await wrapper.get('[data-test="back-to-otp"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="otp-email-input"]').exists()).toBe(true);
    expect(wrapper.find("#account").exists()).toBe(false);
    expect(wrapper.get('[data-test="auth-title"]').text()).toBe("登录或创建账号");
  });

  it("页面仅存在 1 个主标题 <h1>（左侧品牌面板降级为 <p>，W7）", async () => {
    const { wrapper } = await mountLogin("/login");
    expect(wrapper.findAll("h1")).toHaveLength(1);
    expect(wrapper.get("h1").attributes("data-test")).toBe("auth-title");
  });

  it("/register 展示创建账号文案与「已有账号登录」入口，底部挂载隐私政策与用户协议（Issue #61 P1-4/5）", async () => {
    const { wrapper } = await mountLogin("/register");
    expect(wrapper.get('[data-test="auth-title"]').text()).toBe("创建 VeriPaper 账号");
    expect(wrapper.get('[data-test="auth-switch-login"]').attributes("href")).toBe("/login");
    // Issue #200：注册语境底部改为「已有账号？去登录」，不再出现密码登录切换
    expect(wrapper.get('[data-test="auth-switch-login-footer"]').attributes("href")).toBe("/login");
    expect(wrapper.find('[data-test="toggle-password-login"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="login-privacy-link"]').attributes("href")).toBe("/privacy");
    expect(wrapper.get('[data-test="login-terms-link"]').attributes("href")).toBe("/terms");
    // 免费额度文案只保留一处（副标题不再重复额度），避免同屏重复（Issue #101）
    expect(wrapper.get('[data-test="auth-hint"]').text()).not.toContain("体验额度");
    // 「自动建号」与额度口径只在 callout 出现一次，副标题不再重复（Issue #153）
    expect(wrapper.get('[data-test="auth-hint"]').text()).not.toContain("自动建号");
    expect(wrapper.get('[data-test="auth-unified-callout"]').text()).toContain("自动建号");
    expect(wrapper.get('[data-test="auth-unified-callout"]').text()).toContain("每月免费获得 3 篇额度");
  });

  it("账号密码登录成功后上报 auth_success（Issue #168 渠道漏斗）", async () => {
    mocks.login.mockResolvedValue({
      access_token: "acc-123",
      refresh_token: "ref-123",
      token_type: "bearer",
      expires_in: 1800,
    });
    const { wrapper } = await mountLogin();

    await wrapper.get('[data-test="toggle-password-login"]').trigger("click");
    await wrapper.get("#account").setValue("alice_1234");
    await wrapper.get("#password").setValue("password123");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    expect(mocks.trackEvent).toHaveBeenCalledWith("auth_success", {
      method: "password",
      is_new_user: false,
    });
  });
});
