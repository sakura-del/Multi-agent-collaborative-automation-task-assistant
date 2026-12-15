import { afterEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";

import AppLayout from "@/layouts/AppLayout.vue";
import { hasActiveOverlays } from "@/lib/overlay";

enableAutoUnmount(afterEach);

/**
 * 工作台侧栏（beUI 视觉语言重设计，2026-10-23）。
 *
 * 这些断言锁的是**导航结构与 E2E 契约**，不是版式细节：
 * - 分组顺序（日常用的在上，配一次就不动的沉到底部）；
 * - 所有 11 个目的地都还在（重设计不能丢页面入口）；
 * - `app-nav__links` 类名必须保留 —— `e2e/phase1-pages.spec.ts`
 *   的 resetScroll 依赖它把横向滚动归位。
 */
function buildRouter() {
  const stub = { template: "<div />" };
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: stub },
      { path: "/login", name: "login", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
      { path: "/tasks/:taskId", name: "task-detail", component: stub },
      { path: "/tasks/:taskId/screening", name: "task-screening", component: stub },
      { path: "/chat", name: "chat", component: stub },
      { path: "/knowledge", name: "knowledge", component: stub },
      { path: "/review", name: "manuscript-review", component: stub },
      { path: "/extractions/:tableId?", name: "extractions", component: stub },
      { path: "/styles", name: "styles", component: stub },
      { path: "/templates", name: "templates", component: stub },
      { path: "/reference-import", name: "reference-import", component: stub },
      { path: "/reference-library", name: "reference-library", component: stub },
      { path: "/workspaces", name: "workspaces", component: stub },
      { path: "/workspaces/:id", name: "workspace-detail", component: stub },
      { path: "/observability", name: "observability", component: stub },
      { path: "/settings/models", name: "models", component: stub },
      { path: "/settings/api-keys", name: "api-keys", component: stub },
      { path: "/settings/plan", name: "plan", component: stub },
      { path: "/settings/account", name: "account-settings", component: stub },
    ],
  });
}

async function mountLayout() {
  setActivePinia(createPinia());
  const router = buildRouter();
  // 先解析到 /tasks 并等 ready，再挂载 —— RouterLink 只在挂载时
  // 读取一次当前路由来算 active 类，顺序反了会拿不到。
  await router.push("/tasks");
  await router.isReady();
  const wrapper = mount(AppLayout, {
    global: { plugins: [router], stubs: { RouterView: true } },
  });
  await flushPromises();
  return wrapper;
}

describe("AppLayout 侧栏", () => {
  it("保留 app-nav__links 契约类名（E2E resetScroll 依赖）", async () => {
    const wrapper = await mountLayout();
    expect(wrapper.find(".app-nav__links").exists()).toBe(true);
  });

  it("导航目的地齐全：两个叶子 + 三个可展开分组", async () => {
    const wrapper = await mountLayout();
    // 叶子项直接渲染
    // E2E 登录后按 role=link 等「任务」，叶子项必须是 <a>，不能是按钮
    const tasksLink = wrapper.get('[data-test="nav-tasks"]');
    expect(tasksLink.element.tagName).toBe("A");
    expect(tasksLink.text()).toContain("任务");
    expect(wrapper.get('[data-test="nav-knowledge"]').text()).toContain("知识库");
    expect(wrapper.get('[data-test="nav-manuscript-review"]').text()).toContain("草稿预审");

    // 分组默认收起；展开后子项才进入 DOM（morph 菜单）
    for (const [group, children] of [
      ["素材", ["引用样式", "Word 模板", "导入文献", "引用库"]],
      ["协作", ["团队", "用量"]],
      ["设置", ["我的模型", "API Key", "我的套餐", "账号设置"]],
    ] as const) {
      const groupButton = wrapper.get(`[data-test="nav-group-${group}"] button`);
      expect(groupButton.text()).toContain(group);
      await groupButton.trigger("click");
      await flushPromises();
      const text = wrapper.get(`[data-test="nav-group-${group}"]`).text();
      for (const child of children) expect(text).toContain(child);
    }
  });

  it("分组顺序：素材 → 协作 → 设置，设置排最后", async () => {
    const wrapper = await mountLayout();
    const groups = wrapper.findAll(".app-nav__links > div");
    expect(groups).toHaveLength(3);
    expect(groups[0].text()).toContain("素材");
    expect(groups[1].text()).toContain("协作");
    expect(groups[2].text()).toContain("设置");

    await wrapper.get('[data-test="nav-group-设置"] button').trigger("click");
    await flushPromises();
    const last = wrapper.get('[data-test="nav-group-设置"]').text();
    expect(last).toContain("我的模型");
    expect(last).toContain("API Key");
    expect(last).toContain("我的套餐");
  });

  it("当前路由项标记为当前页（aria-current）", async () => {
    const wrapper = await mountLayout();
    const current = wrapper.findAll('.app-nav__links [aria-current="page"]');
    expect(current.length).toBe(1);
    expect(current[0].text()).toContain("任务");
  });

  it("显示当前用户名与登出按钮", async () => {
    const wrapper = await mountLayout();
    const logout = wrapper.find('button[aria-label="退出登录"]');
    expect(logout.exists()).toBe(true);
  });

  it("顶栏默认渲染移动端导航触发按钮，点击可展开并关闭移动端抽屉（Issue #64）", async () => {
    const wrapper = await mountLayout();
    const trigger = wrapper.find('[data-test="nav-mobile-trigger"]');
    expect(trigger.exists()).toBe(true);
    expect(document.body.querySelector('[aria-label="移动端导航"]')).toBeNull();

    await trigger.trigger("click");
    await flushPromises();
    const mobileNav = document.body.querySelector('[aria-label="移动端导航"]');
    expect(mobileNav).not.toBeNull();
    expect(mobileNav?.textContent).toContain("任务");
    expect(mobileNav?.textContent).toContain("草稿预审");

    const closeBtn = document.body.querySelector<HTMLButtonElement>(
      '[role="dialog"][aria-label="导航"] button[aria-label="关闭导航"]',
    );
    expect(closeBtn).not.toBeNull();
    closeBtn?.click();
    await flushPromises();
    expect(document.body.querySelector('[aria-label="移动端导航"]')).toBeNull();
    wrapper.unmount();
  });
});

describe("登录页产品身份", () => {
  it("登录前展示价值主张（窄屏由 CSS 隐藏，DOM 必须在）", async () => {
    setActivePinia(createPinia());
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/login", name: "login", component: { template: "<div/>" } },
        { path: "/password-reset", name: "password-reset", component: { template: "<div/>" } },
      ],
    });
    await router.push("/login");
    await router.isReady();

    const LoginView = (await import("@/views/LoginView.vue")).default;
    const wrapper = mount(LoginView, {
      global: { plugins: [router] },
    });

    const text = wrapper.text();
    expect(text).toContain("证据驱动的综述合成");
    expect(text).toContain("零虚构学术引文");
    expect(text).toContain("PRISMA 2020");
    expect(text).toContain("GB/T 7714-2025");
    const showcase = wrapper.find('[data-test="auth-glass-showcase"]');
    expect(showcase.exists()).toBe(true);
    expect(showcase.text()).toContain("Crossref & OpenAlex DOI 审计");
  });

  it("保留登录所需的邮箱输入与密码兜底入口（E2E 与自动化脚本依赖）", async () => {
    setActivePinia(createPinia());
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/login", name: "login", component: { template: "<div/>" } },
        { path: "/password-reset", name: "password-reset", component: { template: "<div/>" } },
      ],
    });
    await router.push("/login");
    await router.isReady();

    const LoginView = (await import("@/views/LoginView.vue")).default;
    const wrapper = mount(LoginView, { global: { plugins: [router] } });

    expect(wrapper.find("#otp-email").exists()).toBe(true);
    await wrapper.get('[data-test="toggle-password-login"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("#account").exists()).toBe(true);
    expect(wrapper.find("#password").exists()).toBe(true);
    expect(wrapper.find('[data-test="forgot-password"]').exists()).toBe(true);
  });
});


describe("AppLayout 侧栏折叠", () => {
  it("折叠后只剩图标轨，仍可点图标切页", async () => {
    localStorage.clear();
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    await wrapper.get('[data-test="nav-collapse"]').trigger("click");
    await flushPromises();
    const expand = wrapper.get('[data-test="nav-expand"]');
    // 展开入口与品牌图标融合，不再占底部一整行
    expect(expand.element.closest('[data-test="nav-brand"]')).not.toBeNull();

    // 快速导航已移除：折叠态不应再有选择器入口
    expect(wrapper.find('[data-test="nav-picker-trigger"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-arc-picker"]').exists()).toBe(false);

    // 折叠态底部只有头像：登出按钮不能留在 68px 窄轨里（会溢出成半截图标）
    expect(wrapper.find('[data-test="nav-avatar"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="退出登录"]').exists()).toBe(false);

    // 折叠态图标仍是链接，点击可直接切页
    await wrapper.get('[data-test="nav-knowledge"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("knowledge");
  });
});

describe("Linear / Notion 顶栏与命令面板", () => {
  it("展示顶栏面包屑与主题切换按钮，点击可切换 dark 类", async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    const wrapper = await mountLayout();

    const breadcrumb = wrapper.get('nav[aria-label="面包屑"]');
    expect(breadcrumb.text()).toContain("研究任务");

    const toggle = wrapper.get('[data-test="theme-toggle"]');
    await toggle.trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("vp:theme")).toBe("dark");

    await toggle.trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("vp:theme")).toBe("light");
  });

  it("点击顶栏命令按钮可打开命令面板（Teleport 到 body）", async () => {
    const wrapper = await mountLayout();
    await wrapper.get('[data-test="open-command-palette"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[data-test="command-palette"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("知识库");
    wrapper.unmount();
  });

  it("命令面板收录论文抽取表且搜索「抽取」可直接跳转（Issue #55）", async () => {
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();
    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    await wrapper.get('[data-test="open-command-palette"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[data-test="command-palette"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "抽取";
    input.dispatchEvent(new Event("input"));
    await flushPromises();

    expect(dialog.textContent).toContain("论文抽取表");
    expect(dialog.textContent).not.toContain("没有匹配的页面或命令");

    const optionBtn = dialog.querySelector('li[role="option"] button') as HTMLButtonElement;
    optionBtn.click();
    await flushPromises();

    expect(router.currentRoute.value.name).toBe("extractions");
    wrapper.unmount();
  });
});

describe("AppLayout M2 UX 与动效改造验证", () => {
  afterEach(() => {
    vi.doUnmock("@/components/chat/ChatShell.vue");
    vi.resetModules();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.classList.remove("dark");
    document.body.innerHTML = "";
  });

  it("route.name === 'chat' 时 main 改为 py-0 消除双滚动条，切回 /tasks 恢复", async () => {
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/chat");
    await router.isReady();

    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    const main = wrapper.get("main");
    expect(main.classes()).toContain("py-0");
    expect(main.classes()).not.toContain("pt-5");
    expect(main.classes()).not.toContain("pb-20");
    expect(main.classes()).not.toContain("pb-24");

    await router.push("/tasks");
    await flushPromises();
    expect(main.classes()).toContain("pt-5");
    expect(main.classes()).toContain("pb-24");
    expect(main.classes()).not.toContain("py-0");
    wrapper.unmount();
  });

  it("点击 chat-fab 懒加载 ChatShell 期间渲染 data-test='chat-shell-loading'，禁止抢占 chat-shell", async () => {
    let resolveShell!: (mod: { __esModule: true; default: unknown }) => void;
    vi.resetModules();
    vi.doMock("@/components/chat/ChatShell.vue", () => {
      return new Promise((resolve) => {
        resolveShell = resolve;
      });
    });

    const FreshAppLayout = (await import("@/layouts/AppLayout.vue")).default;
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(FreshAppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    // chat-fab 必须 Teleport 到 body，避免被 App.vue 路由过渡 Motion 的 transform 困住定位
    expect(wrapper.find('[data-test="chat-fab"]').exists()).toBe(false);
    const fabBtn = document.body.querySelector('[data-test="chat-fab"]') as HTMLButtonElement | null;
    expect(fabBtn).not.toBeNull();
    // W2 层级守卫：chat-fab 处于 z-30（高于 TopBar z-20，低于弹层遮罩 z-50）
    expect(fabBtn!.className.split(/\s+/)).toContain("z-30");
    expect(fabBtn!.className).not.toContain("z-[200]");
    fabBtn!.click();
    await flushPromises();

    const loadingShell = wrapper.find('[data-test="chat-shell-loading"]');
    expect(loadingShell.exists()).toBe(true);
    expect(loadingShell.classes()).toContain("z-40");
    expect(loadingShell.classes()).not.toContain("z-[200]");
    expect(wrapper.find('[data-test="chat-shell"]').exists()).toBe(false);

    resolveShell({
      __esModule: true,
      default: { name: "ChatShell", template: `<section data-test="chat-shell">loaded</section>` },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="chat-shell-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="chat-shell"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("ChatShell 异步加载失败渲染 data-test='chat-shell-error' 兜底并提供重试与收起（#146 #6）", async () => {
    let attempts = 0;
    vi.resetModules();
    vi.doMock("@/components/chat/ChatShell.vue", () => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.reject(new Error("Chunk 404"));
      }
      return Promise.resolve({
        __esModule: true,
        default: { name: "ChatShell", template: `<section data-test="chat-shell">recovered</section>` },
      });
    });

    const FreshAppLayout = (await import("@/layouts/AppLayout.vue")).default;
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(FreshAppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    const fab = document.body.querySelector('[data-test="chat-fab"]') as HTMLButtonElement;
    fab.click();
    await flushPromises();

    expect(wrapper.find('[data-test="chat-shell-error"]').exists()).toBe(true);
    await wrapper.get('[data-test="chat-shell-retry"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="chat-shell-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="chat-shell"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("桌面端 Dock 模式打开时右侧主内容按分级宽度让渡空间，避免遮挡页面控件（#142 #1）", async () => {
    localStorage.setItem("vp:chat:open", "1");
    localStorage.setItem("vp:chat:variant", "dock");
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [router],
        stubs: { RouterView: true, ChatShell: { template: '<div data-test="chat-shell" />' } },
      },
    });
    await flushPromises();

    const contentCol = wrapper.find(".md\\:pr-\\[360px\\].xl\\:pr-\\[440px\\]");
    expect(contentCol.exists()).toBe(true);

    // 切往 /chat 全屏页时取消右侧 pr-[360px]/pr-[440px] 并锁定视口高度容器
    await router.push("/chat");
    await flushPromises();
    expect(wrapper.find(".md\\:pr-\\[360px\\]").exists()).toBe(false);
    expect(wrapper.find(".xl\\:pr-\\[440px\\]").exists()).toBe(false);
    expect((wrapper.element as HTMLElement).className).toContain("h-dvh");
    wrapper.unmount();
  });

  it("窄桌面（768px-1279px）打开 Dock 时无损临时折叠侧栏，支持手动展开且退出 Dock 后自动复位", async () => {
    const origMatchMedia = window.matchMedia;
    let compactMatches = true;
    const compactListeners = new Set<(event: MediaQueryListEvent) => void>();
    window.matchMedia = vi.fn().mockImplementation((query: string) => {
      const isCompactQuery = query === "(min-width: 768px) and (max-width: 1279px)";
      const bucket = isCompactQuery
        ? compactListeners
        : new Set<(event: MediaQueryListEvent) => void>();
      return {
        matches: isCompactQuery ? compactMatches : false,
        media: query,
        onchange: null,
        addEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) => bucket.add(cb),
        removeEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) =>
          bucket.delete(cb),
        addListener: (cb: (event: MediaQueryListEvent) => void) => bucket.add(cb),
        removeListener: (cb: (event: MediaQueryListEvent) => void) => bucket.delete(cb),
        dispatchEvent: () => false,
      };
    }) as typeof window.matchMedia;

    try {
      localStorage.clear();
      setActivePinia(createPinia());
      const router = buildRouter();
      await router.push("/tasks");
      await router.isReady();

      const wrapper = mount(AppLayout, {
        global: {
          plugins: [router],
          stubs: { RouterView: true, ChatShell: { template: '<div data-test="chat-shell" />' } },
        },
      });
      await flushPromises();

      // 初始未开启 Dock：侧栏处于展开态
      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("expanded");

      // 在窄桌面打开 Dock：自动折叠为图标轨，且绝不污染 localStorage 用户偏好
      const { useChatStore } = await import("@/stores/chat");
      const chat = useChatStore();
      chat.setShellVariant("dock");
      chat.openShell();
      await flushPromises();

      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("collapsed");
      expect(localStorage.getItem("vp:nav-collapsed")).toBeNull();

      // 窄桌面 Dock 状态下仍可手动点 nav-expand 展开侧栏
      await wrapper.get('[data-test="nav-expand"]').trigger("click");
      await flushPromises();
      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("expanded");

      // 切回浮窗后再切回 Dock：自动折叠策略复位生效
      chat.setShellVariant("floating");
      await flushPromises();
      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("expanded");

      chat.setShellVariant("dock");
      await flushPromises();
      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("collapsed");

      // 收起 Dock 后自动恢复原本展开态，且未触发监听器泄漏
      chat.closeShell();
      await flushPromises();
      expect(wrapper.get('[data-test="app-sidebar"]').attributes("data-state")).toBe("expanded");

      compactMatches = false;
      for (const listener of compactListeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }
      await flushPromises();
      wrapper.unmount();
      expect(compactListeners.size).toBe(0);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("桌面侧栏消除 transition-all 与 max-w-0；移动端抽屉补齐快速搜索、全局 AI 入口与可折叠分组", async () => {
    const wrapper = await mountLayout();
    const desktopHtml = wrapper.get('[data-test="app-sidebar"]').html();
    expect(desktopHtml).not.toContain("transition-all");
    expect(desktopHtml).not.toContain("max-w-0");

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"][aria-label="导航"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    // W7：移动端抽屉副标题统一为中文，不出现英文 EVIDENCE-LED WRITING
    expect(dialog.textContent).toContain("证据驱动的学术综述");
    expect(dialog.textContent).not.toContain("EVIDENCE-LED WRITING");

    // 移动端抽屉内包含 GlobalPromptEntry 输入框
    const mobilePrompt = dialog.querySelector('[data-test="global-prompt"]') as HTMLTextAreaElement;
    expect(mobilePrompt).not.toBeNull();

    // 移动端分组可点击展开/收起（先展开设置组）
    const mobileNav = dialog.querySelector('[aria-label="移动端导航"]') as HTMLElement;
    const settingsBtn = Array.from(mobileNav.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("设置"),
    );
    expect(settingsBtn).toBeDefined();
    expect(mobileNav.textContent).not.toContain("我的模型");
    settingsBtn?.click();
    await flushPromises();
    expect(mobileNav.textContent).toContain("我的模型");

    // 点击移动端快速搜索按钮：关闭抽屉并打开命令面板
    const mobileCmdBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("快速搜索"),
    );
    expect(mobileCmdBtn).toBeDefined();
    mobileCmdBtn?.click();
    await flushPromises();

    expect(document.body.querySelector('[role="dialog"][aria-label="导航"]')).toBeNull();
    expect(document.body.querySelector('[data-test="command-palette"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("打开移动抽屉后直接按 Ctrl+K 叠加/切换 CommandPalette，再按 Esc 全关后 body.style.overflow 必须归位为空字符串（探针 2C）", async () => {
    document.body.style.overflow = "";
    const wrapper = await mountLayout();

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][aria-label="导航"]')).not.toBeNull();
    expect(document.body.style.overflow).toBe("hidden");

    // 抽屉开启期间直接按 Ctrl+K
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(document.body.querySelector('[data-test="command-palette"]')).not.toBeNull();

    // 逐层或一次性按 Esc 直到全部弹层关闭
    for (let i = 0; i < 2; i += 1) {
      if (
        !document.body.querySelector('[data-test="command-palette"]') &&
        !document.body.querySelector('[role="dialog"][aria-label="导航"]')
      ) {
        break;
      }
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await flushPromises();
    }

    expect(document.body.querySelector('[data-test="command-palette"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"][aria-label="导航"]')).toBeNull();
    expect(document.body.style.overflow).toBe("");
    wrapper.unmount();
  });

  it("移动抽屉内点击 GlobalPromptEntry 任务条跳转路由后自动关闭抽屉并释放滚动锁（D2-c）", async () => {
    document.body.style.overflow = "";
    sessionStorage.setItem(
      "vp:global-prompt:active-tasks",
      JSON.stringify([{ task_id: "tid-nav-1", title: "抽屉内导航任务", status: "completed" }]),
    );
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"][aria-label="导航"]');
    expect(dialog).not.toBeNull();
    expect(hasActiveOverlays()).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");

    const taskRow = dialog?.querySelector('[data-test="global-prompt-task"]') as HTMLElement | null;
    expect(taskRow).not.toBeNull();
    taskRow?.click();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/tasks/tid-nav-1");
    expect(document.body.querySelector('[role="dialog"][aria-label="导航"]')).toBeNull();
    expect(hasActiveOverlays()).toBe(false);
    expect(document.body.style.overflow).toBe("");
    wrapper.unmount();
  });

  it("已处于目标任务路由 /tasks/tid-same 时，移动抽屉内点击同一 GlobalPromptEntry 任务条仍自动关闭抽屉并释放滚动锁（E4-b）", async () => {
    document.body.style.overflow = "";
    sessionStorage.setItem(
      "vp:global-prompt:active-tasks",
      JSON.stringify([{ task_id: "tid-same", title: "当前页同路由任务", status: "completed" }]),
    );
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks/tid-same");
    await router.isReady();

    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"][aria-label="导航"]');
    expect(dialog).not.toBeNull();
    expect(hasActiveOverlays()).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");

    const taskRow = dialog?.querySelector('[data-test="global-prompt-task"]') as HTMLElement | null;
    expect(taskRow).not.toBeNull();
    taskRow?.click();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/tasks/tid-same");
    expect(document.body.querySelector('[role="dialog"][aria-label="导航"]')).toBeNull();
    expect(hasActiveOverlays()).toBe(false);
    expect(document.body.style.overflow).toBe("");
    wrapper.unmount();
  });

  it("Cmd/Ctrl+J 在非对话页开关 AI 侧边壳层，在 /chat 页保持无操作（Wave 2A）", async () => {
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const pinia = createPinia();
    setActivePinia(pinia);
    const { useChatStore } = await import("@/stores/chat");
    const chat = useChatStore();

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [pinia, router],
        stubs: { RouterView: true, ChatShell: { template: '<div data-test="chat-shell" />' } },
      },
    });
    await flushPromises();

    expect(chat.shellOpen).toBe(false);
    expect(wrapper.find('[data-test="chat-shell"]').exists()).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(chat.shellOpen).toBe(true);
    expect(wrapper.find('[data-test="chat-shell"]').exists()).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(chat.shellOpen).toBe(false);

    await router.push("/chat");
    await flushPromises();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(chat.shellOpen).toBe(false);
    wrapper.unmount();
  });

  it("Shift+? 打开快捷键速查弹窗，输入框内按键不误触（Wave 2A）", async () => {
    const wrapper = await mountLayout();

    // 在输入框里按 ? 不应触发帮助弹窗
    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true, cancelable: true }),
      );
      await flushPromises();
      expect(document.body.querySelector('[data-test="shortcuts-help-dialog"]')).toBeNull();
    } finally {
      input.remove();
    }

    // 非可编辑区按 ? 打开速查弹窗
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(document.body.querySelector('[data-test="shortcuts-help-dialog"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("子路由侧栏高亮父级、显示待办角标且 TopBar 动态呈现匹配任务标题（Wave 2B）", async () => {
    const router = buildRouter();
    await router.push("/tasks/t-wave2b");
    await router.isReady();

    const pinia = createPinia();
    setActivePinia(pinia);
    const { useTaskStore } = await import("@/stores/tasks");
    const taskStore = useTaskStore();
    taskStore.counts.needs_me = 4;
    taskStore.snapshot = {
      task_id: "t-wave2b",
      title: "多智能体 RAG 综述实验",
      status: "completed",
    } as never;

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [pinia, router],
        stubs: { RouterView: true, ChatShell: true },
      },
    });
    await flushPromises();

    // 子路由 /tasks/t-wave2b 高亮父级任务导航
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-sidebar-accent");
    expect(wrapper.get('[data-test="nav-badge-tasks"]').text()).toBe("4");

    // 切到筛选子路由仍高亮任务，且面包屑包含指向任务详情的真实标题
    await router.push("/tasks/t-wave2b/screening");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-sidebar-accent");
    const breadcrumb = wrapper.get('nav[aria-label="面包屑"]');
    expect(breadcrumb.text()).toContain("多智能体 RAG 综述实验");
    expect(breadcrumb.text()).toContain("PRISMA 筛选");

    // /workspaces/w1 高亮团队分组导航
    await router.push("/workspaces/w1");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-workspaces"]').classes().join(" ")).toContain("bg-sidebar-accent");
    wrapper.unmount();
  });

  it("Wave 3B：存在活跃 AI 流或草稿时退出登录先弹窗保护，确认才退出", async () => {
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const pinia = createPinia();
    setActivePinia(pinia);
    const { useChatStore } = await import("@/stores/chat");
    const chat = useChatStore();
    chat.draft = "尚未发送的关键提问";

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [pinia, router],
        stubs: { RouterView: true, ChatShell: true, Teleport: true },
      },
    });
    await flushPromises();

    await wrapper.get('button[aria-label="退出登录"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="logout-confirm-dialog"]').exists()).toBe(true);
    expect(router.currentRoute.value.path).toBe("/tasks");

    // 取消留在当前页
    await wrapper.get('[data-test="logout-cancel"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="logout-confirm-dialog"]').exists()).toBe(false);
    expect(router.currentRoute.value.path).toBe("/tasks");

    // 再次点击确认退出
    await wrapper.get('button[aria-label="退出登录"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="logout-confirm"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("login");
    wrapper.unmount();
  });

  it("Stage 4：全屏挂载极光背景、TopBar 无假窗口三圆点，且底栏 38px 袖珍微胶囊可展开 ChatShell", async () => {
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();

    const pinia = createPinia();
    setActivePinia(pinia);
    const { useChatStore } = await import("@/stores/chat");
    const chat = useChatStore();
    chat.closeShell();

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [pinia, router],
        stubs: { RouterView: true },
      },
      attachTo: document.body,
    });
    await flushPromises();

    // 1) 全屏根容器挂载 .vp-aurora-canvas
    expect(wrapper.find(".vp-aurora-canvas").exists()).toBe(true);

    // 2) TopBar 不渲染任何 macOS 苹果三色圆点（动态拼串防止自身命中静态扫描）
    const macDots = ["FF5F56", "FFBD2E", "27C93F"].map((hex) => `#${hex}`);
    const headerHtml = wrapper.get("header").html();
    for (const dot of macDots) {
      expect(headerHtml.toUpperCase()).not.toContain(dot);
    }

    // 3) 底部 38px 袖珍微胶囊存在，点击展开底部居中 ChatShell
    const fab = document.body.querySelector('[data-test="chat-fab"]') as HTMLButtonElement | null;
    expect(fab).not.toBeNull();
    expect(fab?.className).toContain("h-[38px]");
    expect(fab?.className).toContain("rounded-full");
    expect(fab?.className.split(/\s+/)).toContain("z-30");

    fab?.click();
    await flushPromises();
    expect(chat.shellOpen).toBe(true);
    await vi.waitFor(() => {
      const shellEl =
        wrapper.find('[data-test="chat-shell"]').exists() ||
        document.body.querySelector('[data-test="chat-shell"]') !== null;
      expect(shellEl).toBe(true);
    });

    wrapper.unmount();
  });
});

// 避免未使用告警（vi 在 watch 版断言时会用到）
void vi;
