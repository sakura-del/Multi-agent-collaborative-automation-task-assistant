import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

vi.mock("@/api/growth", () => ({
  trackEvent: vi.fn(),
  initUmami: vi.fn(),
  submitFeedback: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

import DemoReviewView from "./DemoReviewView.vue";
import { trackEvent } from "@/api/growth";
import { toastInfo } from "@/lib/toast";
import { useAuthStore } from "@/stores/auth";

async function mountDemo(authenticated = false) {
  const stub = { template: "<div />" };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "landing", component: stub },
      { path: "/demo", name: "demo", component: DemoReviewView },
      { path: "/login", name: "login", component: stub },
      { path: "/register", name: "register", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
      { path: "/privacy", name: "privacy", component: stub },
      { path: "/terms", name: "terms", component: stub },
    ],
  });
  await router.push("/demo");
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
  const wrapper = mount(DemoReviewView, { global: { plugins: [router, pinia] } });
  await flushPromises();
  return wrapper;
}

describe("DemoReviewView（v2.0 毛玻璃免登录只读示例综述页 · Stage 1.5）", () => {
  it("渲染只读示范标牌、无旧横幅与原生 select、三视角切换、内联 CSL 与矩阵溯源", async () => {
    const wrapper = await mountDemo(false);

    expect(trackEvent).toHaveBeenCalledWith("demo_view");
    expect(wrapper.get('[data-test="demo-readonly-badge"]').text()).toContain("免登录只读示例");
    expect(wrapper.get('[data-test="demo-report-title"]').text()).toContain("检索增强生成");

    // v2.0 断舍离：旧版独立绿底横幅与原生 CSL 下拉框彻底移除
    expect(wrapper.find('[data-test="demo-banner"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="demo-page-csl-select"]').exists()).toBe(false);

    // 切换角标 [2] 联动右侧证据详情
    await wrapper.get('[data-test="demo-page-marker-2"]').trigger("click");
    expect(wrapper.get('[data-test="demo-page-verifier"]').text()).toContain("10.1016/j.jbi.2025.104612");

    // 点击内联 CSL 竖线切换按钮到 APA 7th
    await wrapper.get('[data-test="demo-csl-btn-apa"]').trigger("click");
    expect(wrapper.get('[data-test="demo-page-citation-text"]').text()).toContain("Lin, Y., Chen, W., & Patel, R.");

    // 切到 PRISMA 与 矩阵视角
    await wrapper.get('[data-test="demo-tab-prisma"]').trigger("click");
    expect(wrapper.find('[data-test="demo-panel-prisma"]').exists()).toBe(true);
    await wrapper.get('[data-test="demo-tab-matrix"]').trigger("click");
    expect(wrapper.find('[data-test="demo-panel-matrix"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="demo-panel-matrix"]').text()).toContain("68.2%");

    // 矩阵单元格点击联动底部青蓝原文定位条
    expect(wrapper.find('[data-test="demo-matrix-provenance"]').exists()).toBe(true);
    await wrapper.get('[data-test="demo-matrix-cell-m2-finding"]').trigger("click");
    expect(wrapper.get('[data-test="demo-matrix-provenance"]').text()).toContain(
      "At the 95% recall target, human workload decreased by 68.2%",
    );

    // 页脚构建版本与四态核验指标口径一致
    expect(wrapper.get('[data-test="demo-footer-version"]').text()).toMatch(/^v\S+ · \S+$/);
    const pageText = wrapper.text();
    expect(pageText).toContain("严格核验通过");
    expect(pageText).toContain("部分匹配 / 存疑拦截");
    expect(pageText).toContain("16 / 18 条");
    expect(pageText).toContain("2 / 0 条");

    wrapper.unmount();
  });

  it("正文段落里的数字角标可点击并联动右侧证据卡（issue #78 #8）", async () => {
    const wrapper = await mountDemo();

    const markers = wrapper.findAll('[data-test="demo-panel-report"] button[data-cite]');
    expect(markers.length).toBeGreaterThan(0);

    const marker2 = wrapper.get('[data-test="demo-panel-report"] button[data-cite="2"]');
    await marker2.trigger("click");
    expect(wrapper.get('[data-test="demo-page-verifier"]').text()).toContain(
      "10.1016/j.jbi.2025.104612",
    );

    wrapper.unmount();
  });

  it("支持顶栏日/夜间主题切换与 .docx 模板导出提示交互", async () => {
    document.documentElement.classList.remove("dark");
    const wrapper = await mountDemo();

    await wrapper.get('[data-test="demo-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await wrapper.get('[data-test="demo-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    await wrapper.get('[data-test="demo-export-docx"]').trigger("click");
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="demo-export-feedback"]').exists()).toBe(true);

    wrapper.unmount();
  });

  it("已登录态隐藏顶栏登录链接并引导跳转工作台", async () => {
    const wrapper = await mountDemo(true);
    expect(wrapper.find('[data-test="demo-login"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="demo-top-cta"]').attributes("href")).toBe("/tasks");
    expect(wrapper.get('[data-test="demo-bottom-cta"]').attributes("href")).toBe("/tasks");
    wrapper.unmount();
  });

  it("index.html 包含首屏骨架壳与微信/QQ 分享 OG 标签，且 public/og-cover.png 存在（P0-1 & P2-9）", () => {
    const htmlPath = path.resolve(__dirname, "../../index.html");
    const html = fs.readFileSync(htmlPath, "utf-8");
    expect(html).toContain('class="vp-boot"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('property="og:description"');
    expect(html).toContain('property="og:image"');
    expect(html).toContain("og-cover.png");

    const ogImg = path.resolve(__dirname, "../../public/og-cover.png");
    expect(fs.existsSync(ogImg)).toBe(true);
    expect(fs.statSync(ogImg).size).toBeGreaterThan(1000);
  });
});
