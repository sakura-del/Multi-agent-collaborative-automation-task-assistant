import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

vi.mock("@/api/growth", () => ({
  trackEvent: vi.fn(),
  initUmami: vi.fn(),
  submitFeedback: vi.fn(),
}));

import { trackEvent } from "@/api/growth";
import LandingView from "./LandingView.vue";

async function mountLanding(initialPath = "/") {
  const stub = { template: "<div />" };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "landing", component: LandingView },
      { path: "/landing", name: "landing-preview", component: LandingView },
      { path: "/login", name: "login", component: stub },
      { path: "/register", name: "register", component: stub },
      { path: "/privacy", name: "privacy", component: stub },
      { path: "/terms", name: "terms", component: stub },
    ],
  });
  await router.push(initialPath);
  await router.isReady();
  const wrapper = mount(LandingView, {
    global: { plugins: [router, createPinia()] },
  });
  await flushPromises();
  return { wrapper, router };
}

describe("LandingView（三合一滚动浮现与页内成稿落地页）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("渲染四段式 Hero 文案、[1] 上标、首屏微倾浮卡、学术数据源信任条，且无虚构定价与逗号后空格", async () => {
    const { wrapper } = await mountLanding();

    const eyebrow = wrapper.get('[data-test="landing-eyebrow"]').text();
    expect(eyebrow).toContain("arXiv");
    expect(eyebrow).toContain("GB/T 7714-2025");
    expect(eyebrow).not.toContain("支持");

    const title = wrapper.get('[data-test="landing-title"]');
    expect(title.text()).toContain("每一句综述");
    expect(title.text()).toContain("皆有出处");
    expect(wrapper.get('[data-test="landing-title-cite"]').text()).toBe("[1]");

    expect(wrapper.get('[data-test="landing-cta-primary"]').text()).toBe("开始免费综述");
    expect(wrapper.get('[data-test="landing-cta-primary"]').attributes("href")).toBe("/register");
    expect(wrapper.get('[data-test="landing-cta-scroll-demo"]').text()).toContain("向下滑动逐层溯源");
    expect(wrapper.get('[data-test="landing-bottom-cta-submit"]').text()).toBe("免费生成同款综述");
    expect(wrapper.get('[data-test="landing-hero-preview"]').text()).not.toContain("→");

    // 顶栏导航严格收敛为 3 项（无冗余「完整示例」与虚构「定价」），明暗切换合并为单一控件
    const navText = wrapper.get("header nav").text();
    expect(navText).not.toContain("定价");
    expect(navText).not.toContain("完整示例");
    expect(wrapper.findAll("header nav button").length).toBe(3);
    expect(wrapper.find('[data-test="landing-theme-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="landing-theme-mode-select"]').exists()).toBe(true);

    // 首屏微倾三联浮卡：支持 [1]/[2] 试切
    const preview = wrapper.get('[data-test="landing-hero-preview"]');
    expect(preview.text()).toContain("18.6%");
    expect(preview.text()).toContain("1.2%");
    expect(wrapper.get('[data-test="hero-verify-badge"]').text()).toContain("98.8%");
    await wrapper.get('[data-test="hero-claim-switch-2"]').trigger("click");
    expect(preview.text()).toContain("68.2%");
    expect(wrapper.get('[data-test="hero-verify-badge"]').text()).toContain("97.4%");

    // 学术数据源品牌 Logo 墙（6 家官方矢量 SVG 平台 + 2 枚学术规范标准印记）
    const trustBar = wrapper.get('[data-test="landing-trust-bar"]');
    const trust = trustBar.text();
    expect(trust).toContain("Trusted Academic Sources");
    expect(trust).toContain("arXiv");
    expect(trust).toContain("PubMed");
    expect(trust).toContain("PRISMA 2020");
    expect(trust).toContain("CSL 1.0");
    expect(trust).toContain("GB/T 7714-2025");
    expect(trustBar.findAll("svg").length).toBeGreaterThanOrEqual(6);

    // 显影点阵微光层与底部收尾卡极光层存在，且三幕标题右侧不再展示开发式操作说明文案
    expect(wrapper.find('[data-test="landing-cursor-spotlight"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="landing-cta-aurora"]').exists()).toBe(true);

    // 合规检查：全页无中文逗号后空格、无虚构 ICP 备案号、无开发式交互说明文案
    const fullText = wrapper.element.textContent ?? "";
    expect(fullText).not.toMatch(/[\u4e00-\u9fa5]，\s/);
    expect(fullText).not.toContain("ICP备");
    expect(fullText).not.toContain("90ms 防误触");
    expect(fullText).not.toContain("牵引光弧实时咬合");
    expect(fullText).not.toContain("操作右侧纳排按钮实时联动漏斗计数");

    wrapper.unmount();
  });

  it("01 PRISMA 筛选：默认聚焦 2 张主卡（p1/p3），支持翻页、展开全部 4 篇与实时计数联动", async () => {
    const { wrapper } = await mountLanding();

    const counter = wrapper.get('[data-test="prisma-included-counter"]');
    expect(counter.text()).toContain("18");

    // 默认首批展示 2 张主卡（p1 + p3）
    expect(wrapper.findAll('[data-test^="demo-paper-"]').length).toBe(2);
    expect(wrapper.find('[data-test="demo-paper-p1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="demo-paper-p3"]').exists()).toBe(true);

    // 把原本「待定」的 p3 改为「纳入」→ 18 变 19
    await wrapper.get('[data-test="demo-verdict-p3-include"]').trigger("click");
    expect(counter.text()).toContain("19");

    // 把原本「纳入」的 p1 改为「排除」→ 19 变 18
    await wrapper.get('[data-test="demo-verdict-p1-exclude"]').trigger("click");
    expect(counter.text()).toContain("18");

    // 一键翻看下一批（p2 + p4）与展开全部 4 篇
    await wrapper.get('[data-test="prisma-deck-next"]').trigger("click");
    expect(wrapper.find('[data-test="demo-paper-p2"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="demo-paper-p4"]').exists()).toBe(true);

    await wrapper.get('[data-test="prisma-deck-expand"]').trigger("click");
    expect(wrapper.findAll('[data-test^="demo-paper-"]').length).toBe(4);

    wrapper.unmount();
  });

  it("02 结构化矩阵提取：默认激活 m2 破框放大行（68.2%），悬停/点击切换至 m1 原文定位", async () => {
    const { wrapper } = await mountLanding();

    const matrix = wrapper.get('[data-test="stage-matrix"]');
    expect(matrix.text()).toContain("68.2%");

    // 默认激活第 2 行（m2）并展示 [提取放大] 明细条
    expect(wrapper.get('[data-test="matrix-row-m2"]').attributes("aria-expanded")).toBe("true");
    const initialDetail = wrapper.get('[data-test="matrix-breakout-detail"]');
    expect(initialDetail.text()).toContain("提取放大");
    expect(initialDetail.text()).toContain("Section 3.3");

    // 悬停或点击 m1 行与结论单元格切换激活行并定位原文 18.6% -> 1.2%
    await wrapper.get('[data-test="matrix-cell-m1-finding"]').trigger("click");
    expect(wrapper.get('[data-test="matrix-row-m1"]').attributes("aria-expanded")).toBe("true");
    const quotePanel = wrapper.get('[data-test="matrix-quote-panel"]');
    expect(quotePanel.text()).toContain("18.6%");
    expect(quotePanel.text()).toContain("1.2%");

    wrapper.unmount();
  });

  it("03 成稿舞台：默认折叠前 2 节、支持原地展开全部 4 节、正文角标联动与 CSL 实时切换", async () => {
    const { wrapper } = await mountLanding();

    const reportPanel = wrapper.get('[data-test="demo-panel-report"]');
    expect(reportPanel.text()).toContain("VERIPAPER · REVIEW MANUSCRIPT");
    expect(wrapper.get('[data-test="demo-report-title"]').text()).toContain("检索增强生成");

    // Issue #200 四态指标口径一致
    expect(reportPanel.text()).toContain("严格核验通过");
    expect(reportPanel.text()).toContain("部分匹配 / 存疑拦截");
    expect(reportPanel.text()).toContain("16 / 18 条");
    expect(reportPanel.text()).toContain("2 / 0 条");
    // Issue #213：引文核验条数与 PRISMA 纳入文献篇数分开口径，节选题录显式标注
    expect(reportPanel.text()).toContain("严格核验通过（引文）");
    expect(reportPanel.text()).toContain("部分匹配 / 存疑拦截（引文）");
    expect(reportPanel.text()).toContain("PRISMA 最终纳入（文献）");
    expect(wrapper.get('[data-test="manuscript-expand-toggle"]').text()).toContain("节选题录");

    // 默认折叠态仅渲染前 2 节，不渲染展开容器
    expect(wrapper.find('[data-test="manuscript-expanded-body"]').exists()).toBe(false);
    expect(reportPanel.text()).toContain("1. 引言与研究动机");

    // 默认高亮 [1] + GB/T 7714-2025
    expect(wrapper.get('[data-test="citation-verifier-panel"]').text()).toContain(
      "10.18653/v1/2025.findings-acl.418",
    );
    expect(wrapper.get('[data-test="demo-csl-output"]').text()).toContain("LIN Y");

    // 点击原地展开按钮 → 展示完整 4 节正文
    await wrapper.get('[data-test="manuscript-expand-toggle"]').trigger("click");
    const expandedBody = wrapper.get('[data-test="manuscript-expanded-body"]');
    expect(expandedBody.text()).toContain("2. 多智能体 PRISMA 2020 筛选架构");
    expect(expandedBody.text()).toContain("3. 证据绑定与跨库引文核验");
    expect(expandedBody.get('[data-test="demo-references-heading"]').text()).toContain("节选展示");
    expect(expandedBody.get('[data-test="demo-references-scope"]').text()).toContain(
      "示范稿节选展示 2 条题录",
    );
    expect(expandedBody.get('[data-test="demo-references-scope"]').text()).toContain(
      "完整示范任务核验 18 条引文",
    );
    expect(expandedBody.get('[data-test="demo-references-scope"]').text()).toContain(
      "PRISMA 纳入 18 篇文献",
    );

    // 切换 CSL 到 APA 7th（在点击 [2] 前先验证 [1] 的 APA 输出）并测试一键复制反馈
    await wrapper.get('[data-test="demo-csl-pill-apa"]').trigger("click");
    expect(wrapper.get('[data-test="demo-csl-output"]').text()).toContain(
      "Lin, Y., Chen, W., & Patel, R. (2025)",
    );
    await wrapper.get('[data-test="demo-csl-copy"]').trigger("click");
    expect(wrapper.get('[data-test="demo-csl-copy"]').text()).toContain("已复制");

    // 点击正文内 button[data-cite="2"] 联动右侧核验浮卡至 DOI 10.1016/j.jbi.2025.104612
    const marker2 = wrapper.get('[data-test="demo-panel-report"] button[data-cite="2"]');
    await marker2.trigger("click");
    expect(wrapper.get('[data-test="citation-verifier-panel"]').text()).toContain(
      "10.1016/j.jbi.2025.104612",
    );
    expect(wrapper.get('[data-test="demo-page-verifier"]').text()).toContain(
      "10.1016/j.jbi.2025.104612",
    );

    wrapper.unmount();
  });

  it("手动触发「10秒溯源导览」可展示进度控制条、联动第一步并在点击停止后交还控制权", async () => {
    const { wrapper } = await mountLanding();

    const toggleBtn = wrapper.get('[data-test="landing-tour-toggle"]');
    expect(toggleBtn.text()).toContain("10秒溯源导览");
    await toggleBtn.trigger("click");
    await flushPromises();

    expect(toggleBtn.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find('[data-test="landing-tour-pill"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="prisma-included-counter"]').text()).toContain("19");

    await wrapper.get('[data-test="landing-tour-stop"]').trigger("click");
    expect(wrapper.find('[data-test="landing-tour-pill"]').exists()).toBe(false);
    expect(toggleBtn.attributes("aria-pressed")).toBe("false");

    wrapper.unmount();
  });

  it("初始路由带 #stage-manuscript 时自动展开完整 4 节正文并触发 demo_view 埋点", async () => {
    const { wrapper } = await mountLanding("/#stage-manuscript");

    expect(wrapper.find('[data-test="manuscript-expanded-body"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="manuscript-expand-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(trackEvent).toHaveBeenCalledWith("demo_view");

    wrapper.unmount();
  });

  it("Hero 顶部特性胶囊在窄屏不将绿点与文本拆成上下两行（Issue #63）", async () => {
    const { wrapper } = await mountLanding();

    const eyebrow = wrapper.get('[data-test="landing-eyebrow"]');
    const eyebrowClasses = (eyebrow.attributes("class") ?? "").split(/\s+/);
    expect(eyebrowClasses).toContain("inline-flex");
    expect(eyebrowClasses).toContain("max-w-full");
    expect(eyebrowClasses).not.toContain("flex-wrap");

    const dotClasses = (
      wrapper.get('[data-test="landing-eyebrow-dot"]').attributes("class") ?? ""
    ).split(/\s+/);
    expect(dotClasses).toContain("shrink-0");

    const textEl = wrapper.get('[data-test="landing-eyebrow-text"]');
    const textClasses = (textEl.attributes("class") ?? "").split(/\s+/);
    expect(textClasses).toContain("min-w-0");
    expect(textEl.text()).toContain("arXiv");
    expect(textEl.text()).toContain("GB/T 7714-2025");

    wrapper.unmount();
  });

  it("支持三态主题模式选择（light / dark / system）、导出提示关闭与底部课题预填跳转", async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    const { wrapper, router } = await mountLanding();

    const modeTrigger = wrapper.get('[data-test="landing-theme-mode-select"]');
    await modeTrigger.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="landing-theme-mode-dark"]').trigger("click");
    expect(localStorage.getItem("vp:theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await modeTrigger.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="landing-theme-mode-light"]').trigger("click");
    expect(localStorage.getItem("vp:theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    // 验证支持 View Transitions API 时连续双向切换均触发光圈波纹并在 finished 后 cancel 清理句柄，避免 fill:"both" 污染下次旧帧
    const cancelSpy = vi.fn();
    const animateSpy = vi.fn((_keyframes: unknown, _options?: KeyframeAnimationOptions) => ({
      cancel: cancelSpy,
    }));
    const origAnimate = document.documentElement.animate;
    const origStartVt = (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    document.documentElement.animate = animateSpy as unknown as typeof document.documentElement.animate;
    (document as unknown as { startViewTransition?: unknown }).startViewTransition = (
      cb: () => void | Promise<void>,
    ) => {
      const done = Promise.resolve(cb());
      return { ready: done, finished: done };
    };
    try {
      await modeTrigger.trigger("click");
      await flushPromises();
      await wrapper.get('[data-test="landing-theme-mode-dark"]').trigger("click");
      await flushPromises();
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(animateSpy).toHaveBeenCalledTimes(1);
      expect(animateSpy.mock.calls[0]?.[1]).toMatchObject({ pseudoElement: "::view-transition-old(root)" });
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(document.documentElement.hasAttribute("data-vp-theme-transition")).toBe(false);

      await modeTrigger.trigger("click");
      await flushPromises();
      await wrapper.get('[data-test="landing-theme-mode-light"]').trigger("click");
      await flushPromises();
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(animateSpy).toHaveBeenCalledTimes(2);
      expect(animateSpy.mock.calls[1]?.[1]).toMatchObject({ pseudoElement: "::view-transition-new(root)" });
      expect(cancelSpy).toHaveBeenCalledTimes(2);
      expect(document.documentElement.hasAttribute("data-vp-theme-transition")).toBe(false);
    } finally {
      document.documentElement.animate = origAnimate;
      (document as unknown as { startViewTransition?: unknown }).startViewTransition = origStartVt;
      document.documentElement.classList.remove("dark");
      localStorage.clear();
    }

    // 导出提示打开与关闭
    await wrapper.get('[data-test="demo-export-docx"]').trigger("click");
    expect(wrapper.find('[data-test="demo-export-notice"]').exists()).toBe(true);
    await wrapper.get('[data-test="demo-export-notice-close"]').trigger("click");
    expect(wrapper.find('[data-test="demo-export-notice"]').exists()).toBe(false);

    // 点击底部快捷示例课题胶囊自动填入，再提交跳转注册页携带 topic query
    await wrapper.get('[data-test="landing-topic-preset-0"]').trigger("click");
    expect((wrapper.get('[data-test="landing-topic-input"]').element as HTMLInputElement).value).toContain("引文忠实度");
    await wrapper.get('[data-test="landing-topic-input"]').setValue("大语言模型引文核验");
    await wrapper.get('[data-test="landing-bottom-cta"] form').trigger("submit");
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("register");
    expect(router.currentRoute.value.query.topic).toBe("大语言模型引文核验");

    wrapper.unmount();
  });

  it("顶栏导航按钮单行不折行，Hero 副标题使用 max-w-3xl text-balance 防孤立折行（W6）", async () => {
    const { wrapper } = await mountLanding();

    const brandClasses = (wrapper.get('[data-test="landing-brand"]').attributes("class") ?? "").split(/\s+/);
    expect(brandClasses).toContain("shrink-0");

    const loginClasses = (wrapper.get('[data-test="landing-login"]').attributes("class") ?? "").split(/\s+/);
    expect(loginClasses).toContain("whitespace-nowrap");
    expect(loginClasses).toContain("shrink-0");

    const registerClasses = (wrapper.get('[data-test="landing-register"]').attributes("class") ?? "").split(/\s+/);
    expect(registerClasses).toContain("whitespace-nowrap");
    expect(registerClasses).toContain("shrink-0");

    const subtitle = wrapper.find("main section p.mx-auto.mt-5");
    expect(subtitle.exists()).toBe(true);
    const subClasses = (subtitle.attributes("class") ?? "").split(/\s+/);
    expect(subClasses).toContain("max-w-3xl");
    expect(subClasses).toContain("text-balance");

    wrapper.unmount();
  });

  it("提供页内完整示例入口、知网/中文文献正面说明与隐私协议页脚链接（Issue #61）", async () => {
    const { wrapper } = await mountLanding();

    expect(wrapper.get('[data-test="landing-footer-demo"]').attributes("href")).toBe("/#stage-manuscript");
    expect(wrapper.get('[data-test="landing-footer-privacy"]').attributes("href")).toBe("/privacy");
    expect(wrapper.get('[data-test="landing-footer-terms"]').attributes("href")).toBe("/terms");
    // Issue #199：公开页脚补构建版本（与登录后侧栏一致），便于反馈问题时定位版本
    expect(wrapper.get('[data-test="landing-footer-version"]').text()).toMatch(/^v\S+ · \S+$/);

    const faq = wrapper.get('[data-test="landing-sources-faq"]').text();
    expect(faq).toContain("arXiv");
    expect(faq).toContain("PubMed");
    expect(faq).toContain("OpenAlex");
    expect(faq).toContain("知网");
    expect(faq).toContain("BibTeX");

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
