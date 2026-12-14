import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

import { useAuthStore } from "@/stores/auth";
import PrivacyView from "./PrivacyView.vue";
import TermsView from "./TermsView.vue";

function buildRouter() {
  const stub = { template: "<div />" };
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "landing", component: stub },
      { path: "/demo", name: "demo", component: stub },
      { path: "/login", name: "login", component: stub },
      { path: "/register", name: "register", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
      { path: "/privacy", name: "privacy", component: PrivacyView },
      { path: "/terms", name: "terms", component: TermsView },
      { path: "/settings/account", name: "account-settings", component: stub },
    ],
  });
}

async function mountLegalView(
  view: typeof PrivacyView | typeof TermsView,
  initialPath: "/privacy" | "/terms",
  authenticated = false,
) {
  const router = buildRouter();
  await router.push(initialPath);
  await router.isReady();
  const pinia = createPinia();
  setActivePinia(pinia);
  if (authenticated) {
    const auth = useAuthStore(pinia);
    auth.user = {
      id: "user-1",
      username: "researcher",
      email: "researcher@example.com",
      role: "user",
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    };
  }
  const wrapper = mount(view, { global: { plugins: [router, pinia] } });
  await flushPromises();
  return { wrapper, router };
}

describe("PrivacyView & TermsView（v2.0 毛玻璃法务阅读壳层 · Stage 1.6）", () => {
  it("隐私政策页接入极光毛玻璃体系并保留文献隔离存储与绝不用于训练承诺", async () => {
    const { wrapper } = await mountLegalView(PrivacyView, "/privacy");

    expect(wrapper.find(".vp-aurora-canvas").exists()).toBe(true);
    expect(wrapper.find(".vp-glass-tray").exists()).toBe(true);
    expect(wrapper.findAll(".vp-glass-tray .vp-glass-card").length).toBeGreaterThanOrEqual(4);
    expect(wrapper.html()).not.toContain("#FAF9F6");
    expect(wrapper.html()).not.toContain("#0F4C3A");

    expect(wrapper.get('[data-test="privacy-title"]').text()).toContain("隐私政策");
    const text = wrapper.text();
    expect(text).toContain("绝不");
    expect(text).toContain("训练");
    expect(text).toContain("PostgreSQL");
    expect(text).toContain("加密");
    expect(text).toContain("support@veripaper.me");
    expect(text).toContain("账号设置");
    expect(wrapper.get('[data-test="legal-footer-version"]').text()).toMatch(/^v\S+ · \S+$/);

    wrapper.unmount();
  });

  it("用户协议页对称渲染三项承诺卡片、免费额度与学术合规责任条款", async () => {
    const { wrapper } = await mountLegalView(TermsView, "/terms");

    expect(wrapper.find(".vp-aurora-canvas").exists()).toBe(true);
    expect(wrapper.html()).not.toContain("#FAF9F6");
    expect(wrapper.html()).not.toContain("#0F4C3A");

    expect(wrapper.get('[data-test="terms-title"]').text()).toContain("用户协议");
    const text = wrapper.text();
    expect(text).toContain("每月 3 篇");
    expect(text).toContain("学术");
    expect(text).toContain("账号注销");
    expect(text).toContain("support@veripaper.me");
    expect(wrapper.get('[data-test="legal-footer-version"]').text()).toMatch(/^v\S+ · \S+$/);

    wrapper.unmount();
  });

  it("支持顶栏内联双胶囊协议互切与日/夜间主题切换", async () => {
    document.documentElement.classList.remove("dark");
    const { wrapper, router } = await mountLegalView(PrivacyView, "/privacy");

    await wrapper.get('[data-test="legal-switch-terms"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/terms");

    await wrapper.get('[data-test="legal-switch-privacy"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/privacy");

    await wrapper.get('[data-test="legal-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await wrapper.get('[data-test="legal-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    wrapper.unmount();
  });

  it("已登录态隐藏顶栏登录入口并引导进入工作台", async () => {
    const { wrapper } = await mountLegalView(PrivacyView, "/privacy", true);
    expect(wrapper.find('[data-test="legal-login"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="legal-top-cta"]').attributes("href")).toBe("/tasks");
    wrapper.unmount();
  });
});
