import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

import { useAuthStore } from "@/stores/auth";
import LandingView from "./LandingView.vue";

async function mountLanding(authenticated = false) {
  const stub = { template: "<div />" };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "landing", component: LandingView },
      { path: "/demo", name: "demo", component: stub },
      { path: "/login", name: "login", component: stub },
      { path: "/register", name: "register", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
      { path: "/privacy", name: "privacy", component: stub },
      { path: "/terms", name: "terms", component: stub },
    ],
  });
  await router.push("/");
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
  const wrapper = mount(LandingView, {
    global: { plugins: [router, pinia] },
  });
  await flushPromises();
  return { wrapper, router };
}

describe("LandingView（v2.0 流体毛玻璃与 1:1 纯净首页）", () => {
  it("渲染悬浮胶囊极简顶栏：保留棱镜徽标、无框日夜切换与单行不折行 CTA", async () => {
    const { wrapper } = await mountLanding(false);

    const brand = wrapper.get('[data-test="landing-brand"]');
    expect(brand.attributes("class")?.split(/\s+/)).toContain("shrink-0");
    expect(brand.find("img").exists()).toBe(true);

    // 极简顶栏：不含多余的顶栏 GitHub 图标与三态下拉框
    expect(wrapper.find('[data-test="landing-github"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="landing-theme-mode-select"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="landing-theme-toggle"]').exists()).toBe(true);

    const loginClasses = (wrapper.get('[data-test="landing-login"]').attributes("class") ?? "").split(/\s+/);
    expect(loginClasses).toContain("whitespace-nowrap");
    expect(loginClasses).toContain("shrink-0");

    const registerClasses = (wrapper.get('[data-test="landing-register"]').attributes("class") ?? "").split(/\s+/);
    expect(registerClasses).toContain("whitespace-nowrap");
    expect(registerClasses).toContain("shrink-0");
    wrapper.unmount();
  });

  it("已登录态顶栏直接展示进入工作台入口", async () => {
    const { wrapper } = await mountLanding(true);
    expect(wrapper.find('[data-test="landing-login"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="landing-register"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="landing-dashboard"]').attributes("href")).toBe("/tasks");
    wrapper.unmount();
  });

  it("渲染 Hero 双行主标题、5 枚核心信任微标且无第二排冗余按钮", async () => {
    const { wrapper } = await mountLanding();

    const eyebrow = wrapper.get('[data-test="landing-eyebrow"]');
    const eyebrowClasses = (eyebrow.attributes("class") ?? "").split(/\s+/);
    expect(eyebrowClasses).toContain("inline-flex");
    expect(eyebrowClasses).toContain("max-w-full");
    expect(eyebrowClasses).not.toContain("flex-wrap");
    expect(wrapper.get('[data-test="landing-eyebrow-text"]').text()).toContain("四智能体自主文献合成");

    const titleText = wrapper.get('[data-test="landing-title"]').text();
    expect(titleText).toContain("证据驱动的文献综述");
    expect(titleText).toContain("精确核验至每一句原文");

    const subtitle = wrapper.find("main section p.mx-auto.mt-4");
    expect(subtitle.exists()).toBe(true);
    expect(subtitle.attributes("class")?.split(/\s+/)).toContain("max-w-3xl");
    expect(subtitle.attributes("class")?.split(/\s+/)).toContain("text-balance");

    // 凹陷搜索舱输入课题后，主 CTA 携带 ?topic=... 跳转 /register
    const cta = wrapper.get('[data-test="landing-cta-primary"]');
    expect(cta.text()).toContain("开始综述");
    expect(cta.attributes("href")).toBe("/register");
    await wrapper.get('input[aria-label="输入研究课题"]').setValue("LLM Radiology");
    expect(cta.attributes("href")).toBe("/register?topic=LLM+Radiology");

    // 搜索框下方唯一一行 5 枚学术源微标
    const trustItems = wrapper.findAll('[data-test="landing-trust-bar"] li');
    expect(trustItems).toHaveLength(5);
    const trustText = wrapper.get('[data-test="landing-trust-bar"]').text();
    expect(trustText).toContain("arXiv");
    expect(trustText).toContain("PubMed");
    expect(trustText).toContain("OpenAlex");
    expect(trustText).toContain("Semantic Scholar");
    expect(trustText).toContain("BibTeX / RIS / PDF 证据库");
    wrapper.unmount();
  });

  it("渲染首屏 2×2 四核 Bento 矩阵与 Banana WebP 视觉资产", async () => {
    const { wrapper } = await mountLanding();
    const bento = wrapper.get('[data-test="landing-bento-grid"]');
    expect(bento.text()).toContain("四智能体协同流水线");
    expect(bento.text()).toContain("交互式 PRISMA 筛选漏斗");
    expect(bento.text()).toContain("四态引文核验印章");
    expect(bento.text()).toContain("结构化研究空白矩阵");

    // 3 枚光纤连接器 + 1 枚花瓣防伪印章均以 img 渲染（不再手搓复杂几何 SVG）
    const imgs = bento.findAll("img");
    expect(imgs.length).toBe(4);

    // 左上 4 阶段光纤连接器：3 条交叉/平行/汇聚 + 1 条尾端 = 12 条底层常驻线 + 12 条流光脉冲
    expect(bento.findAll('[data-test="fiber-strand"]')).toHaveLength(12);
    expect(bento.findAll('[data-test="fiber-pulse"]')).toHaveLength(12);

    // 右上 PRISMA 宽进严出流光桥：3 段桥内脉冲条数依次收敛为 3 -> 2 -> 1
    const bridges = bento.findAll('[data-test="prisma-flow-bridge"]');
    expect(bridges).toHaveLength(3);
    expect(bridges.map((b) => b.findAll('[data-test="prisma-bridge-pulse"]').length)).toEqual([3, 2, 1]);

    // 右上 PRISMA 悬停/聚焦实时留存率切换
    const summary = bento.get('[data-test="prisma-funnel-summary"]');
    expect(summary.text()).toBe("3,420 → 52 篇纳入");
    const stageCards = bento.findAll('[data-test="prisma-stage-card"]');
    expect(stageCards).toHaveLength(4);
    await stageCards[0]!.trigger("mouseenter");
    expect(summary.text()).toContain("100%");
    await stageCards[1]!.trigger("focusin");
    expect(summary.text()).toContain("53.8%");
    await stageCards[2]!.trigger("mouseenter");
    expect(summary.text()).toContain("12.3%");
    await stageCards[3]!.trigger("focusin");
    expect(summary.text()).toContain("精选 1.5%");
    await stageCards[3]!.trigger("mouseleave");
    expect(summary.text()).toBe("3,420 → 52 篇纳入");
    wrapper.unmount();
  });

  it("工作台默认激活 Tab 3（可溯源综述与 CSL 导出），支持内联竖线 CSL 切换与引文联动", async () => {
    const { wrapper } = await mountLanding();

    // 默认激活 review 面板，且彻底移除原生 <select>
    expect(wrapper.find('[data-test="showcase-panel-review"]').exists()).toBe(true);
    expect(wrapper.find('select[data-test="demo-csl-select"]').exists()).toBe(false);

    // 默认高亮 [1] + GB/T 7714-2025
    expect(wrapper.get('[data-test="citation-verifier-panel"]').text()).toContain("10.18653/v1/2025.findings-acl.418");
    expect(wrapper.get('[data-test="demo-csl-output"]').text()).toContain("LIN Y");

    // 点击内联 APA 7th 标签切换输出
    await wrapper.get('[data-test="demo-csl-btn-apa"]').trigger("click");
    expect(wrapper.get('[data-test="demo-csl-output"]').text()).toContain("Lin, Y., Chen, W., & Patel, R. (2025)");

    // 点击正文 [2] 切换右侧核验文献
    await wrapper.get('[data-test="citation-marker-2"]').trigger("click");
    expect(wrapper.get('[data-test="citation-verifier-panel"]').text()).toContain("10.1016/j.jbi.2025.104612");

    // 导出提示展示与关闭
    await wrapper.get('[data-test="demo-export-docx"]').trigger("click");
    expect(wrapper.find('[data-test="demo-export-notice"]').exists()).toBe(true);
    await wrapper.get('[data-test="demo-export-notice-close"]').trigger("click");
    expect(wrapper.find('[data-test="demo-export-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("支持切换 Tab 1 PRISMA 实时计数联动、Tab 2 矩阵原文定位与播放流程演示", async () => {
    const { wrapper } = await mountLanding();

    // Tab 1 PRISMA 筛选联动
    await wrapper.get('[data-test="showcase-tab-prisma"]').trigger("click");
    const counter = wrapper.get('[data-test="prisma-included-counter"]');
    expect(counter.text()).toContain("18");
    await wrapper.get('[data-test="demo-verdict-p3-include"]').trigger("click");
    expect(counter.text()).toContain("19");
    await wrapper.get('[data-test="demo-verdict-p1-exclude"]').trigger("click");
    expect(counter.text()).toContain("18");

    // Tab 2 矩阵单元格定位
    await wrapper.get('[data-test="showcase-tab-matrix"]').trigger("click");
    expect(wrapper.find('[data-test="showcase-panel-matrix"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="matrix-quote-panel"]').exists()).toBe(false);
    await wrapper.get('[data-test="matrix-cell-m1-finding"]').trigger("click");
    const quotePanel = wrapper.get('[data-test="matrix-quote-panel"]');
    expect(quotePanel.text()).toContain("18.6%");
    expect(quotePanel.text()).toContain("1.2%");

    // 播放流程演示切换 aria-pressed
    const replayBtn = wrapper.get('[data-test="showcase-replay-toggle"]');
    expect(replayBtn.text()).toContain("播放流程演示");
    await replayBtn.trigger("click");
    expect(replayBtn.attributes("aria-pressed")).toBe("true");
    await replayBtn.trigger("click");
    expect(replayBtn.attributes("aria-pressed")).toBe("false");
    wrapper.unmount();
  });

  it("顶栏无框日夜切换按钮实时更新 dark 类与 localStorage", async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    const { wrapper } = await mountLanding();

    const toggleBtn = wrapper.get('[data-test="landing-theme-toggle"]');
    await toggleBtn.trigger("click");
    expect(localStorage.getItem("vp:theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await toggleBtn.trigger("click");
    expect(localStorage.getItem("vp:theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    wrapper.unmount();
  });

  it("保留中英文双源 FAQ、底部示范报告跳转与透明页脚契约", async () => {
    const { wrapper } = await mountLanding();

    expect(wrapper.get('[data-test="landing-cta-demo"]').attributes("href")).toBe("/demo");
    expect(wrapper.get('[data-test="landing-footer-demo"]').attributes("href")).toBe("/demo");
    expect(wrapper.get('[data-test="landing-footer-privacy"]').attributes("href")).toBe("/privacy");
    expect(wrapper.get('[data-test="landing-footer-terms"]').attributes("href")).toBe("/terms");
    expect(wrapper.get('[data-test="landing-footer-version"]').text()).toMatch(/^v\S+ · \S+$/);

    const faq = wrapper.get('[data-test="landing-sources-faq"]').text();
    expect(faq).toContain("arXiv");
    expect(faq).toContain("PubMed");
    expect(faq).toContain("OpenAlex");
    expect(faq).toContain("知网");
    expect(faq).toContain("BibTeX");
    wrapper.unmount();
  });
});
