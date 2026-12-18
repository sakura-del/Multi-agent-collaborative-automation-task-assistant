import { afterEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";

import AppLayout from "@/layouts/AppLayout.vue";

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

  it("导航目的地齐全：五个主轨直达入口 + 「更多」浮层分组（素材、协作与账户）", async () => {
    const wrapper = await mountLayout();
    const tasksLink = wrapper.get('[data-test="nav-tasks"]');
    expect(tasksLink.element.tagName).toBe("A");
    expect(tasksLink.text()).toContain("任务");
    expect(wrapper.get('[data-test="nav-knowledge"]').text()).toContain("知识库");
    expect(wrapper.get('[data-test="nav-manuscript-review"]').text()).toContain("草稿预审");
    expect(wrapper.get('[data-test="nav-reference-library"]').text()).toContain("引用库");
    expect(wrapper.get('[data-test="nav-models"]').text()).toContain("我的模型");

    // 低频功能默认收进 X 式「更多」浮层，主轨不显式堆叠子分组
    expect(wrapper.find('[data-test="nav-more-popover"]').exists()).toBe(false);
    await wrapper.get('[data-test="nav-more-trigger"]').trigger("click");
    await flushPromises();

    const popover = wrapper.get('[data-test="nav-more-popover"]');
    for (const [group, children] of [
      ["素材", ["引用样式", "Word 模板", "导入文献"]],
      ["协作与账户", ["团队", "用量", "API Key", "我的套餐", "账号设置"]],
    ] as const) {
      const groupEl = popover.get(`[data-test="nav-group-${group}"]`);
      expect(groupEl.text()).toContain(group);
      for (const child of children) expect(groupEl.text()).toContain(child);
    }
    expect(popover.find('[data-test="nav-group-管理"]').exists()).toBe(false);

    // Esc 关闭浮层
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(wrapper.find('[data-test="nav-more-popover"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("「更多」浮层分组顺序：素材 → 协作与账户", async () => {
    const wrapper = await mountLayout();
    await wrapper.get('[data-test="nav-more-trigger"]').trigger("click");
    await flushPromises();

    const groups = wrapper.findAll('[data-test="nav-more-popover"] > div');
    expect(groups).toHaveLength(2);
    expect(groups[0].text()).toContain("素材");
    expect(groups[1].text()).toContain("协作与账户");

    const accountGroup = wrapper.get('[data-test="nav-group-协作与账户"]').text();
    expect(accountGroup).toContain("API Key");
    expect(accountGroup).toContain("我的套餐");
    expect(accountGroup).toContain("账号设置");
    wrapper.unmount();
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
    expect(text).toContain("每一句论断");
    expect(text).toContain("皆有出处");
    expect(text).toContain("PRISMA 2020");
    expect(text).toContain("GB/T 7714-2025");
    const proof = wrapper.find('[data-test="login-evidence-proof"]');
    expect(proof.exists()).toBe(true);
    expect(proof.text()).toContain("Crossref DOI 已核验");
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

    // 折叠态底部只有头像：登出按钮不能留在 64px 窄轨里（会溢出成半截图标）
    expect(wrapper.find('[data-test="nav-avatar"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="退出登录"]').exists()).toBe(false);

    // 折叠态仍保留唯一的搜索入口、「更多」触发器与主题切换图标
    expect(wrapper.findAll('[data-test="open-command-palette"]').length).toBe(1);
    expect(wrapper.findAll('[data-test="nav-more-trigger"]').length).toBe(1);
    expect(wrapper.findAll('[data-test="sidebar-theme-mode-select"]').length).toBe(1);

    // 折叠态支持向右侧弹出「更多」浮层
    await wrapper.get('[data-test="nav-more-trigger"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-more-popover"]').exists()).toBe(true);

    // 折叠态图标仍是链接，点击可直接切页
    await wrapper.get('[data-test="nav-knowledge"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("knowledge");
  });
});

describe("桌面零顶栏、侧栏命令入口与无框主题切换", () => {
  it("一级页桌面隐藏顶栏且无冗余面包屑，侧栏底部支持无框三态主题开关", async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    const wrapper = await mountLayout();

    const topbarClasses = wrapper.get('[data-test="app-topbar"]').classes();
    expect(topbarClasses).toContain("md:hidden");
    expect(wrapper.find('[data-test="topbar-back"]').exists()).toBe(false);
    expect(wrapper.find('nav[aria-label="面包屑"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="topbar-theme-mode-select"]').exists()).toBe(false);

    const trigger = wrapper.get('[data-test="sidebar-theme-mode-select"]');
    await trigger.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="sidebar-theme-mode-dark"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("vp:theme")).toBe("dark");

    await trigger.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="sidebar-theme-mode-light"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("vp:theme")).toBe("light");
  });

  it("点击侧栏顶部搜索图标可打开命令面板（Teleport 到 body）", async () => {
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

  it("桌面侧栏移除冗余问答入口与重复搜索框；移动端抽屉展示平铺分组与命令搜索", async () => {
    const wrapper = await mountLayout();
    const desktopSidebar = wrapper.get('[data-test="app-sidebar"]');
    const desktopHtml = desktopSidebar.html();
    expect(desktopHtml).not.toContain("transition-all");
    expect(desktopHtml).not.toContain("max-w-0");
    expect(desktopSidebar.find('[data-test="global-prompt"]').exists()).toBe(false);
    expect(desktopSidebar.text()).not.toContain("快速跳转");

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"][aria-label="导航"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    // W7：移动端抽屉副标题统一为中文，不出现英文 EVIDENCE-LED WRITING
    expect(dialog.textContent).toContain("证据驱动的学术综述");
    expect(dialog.textContent).not.toContain("EVIDENCE-LED WRITING");

    // 移动端抽屉移除问答框，但平铺展示所有二级菜单与命令搜索入口
    expect(dialog.querySelector('[data-test="global-prompt"]')).toBeNull();
    const mobileNav = dialog.querySelector('[aria-label="移动端导航"]') as HTMLElement;
    expect(mobileNav.textContent).toContain("我的模型");

    const mobileCmdBtn = dialog.querySelector('[data-test="mobile-open-command"]') as HTMLButtonElement;
    expect(mobileCmdBtn).not.toBeNull();
    mobileCmdBtn.click();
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

    // 子路由 /tasks/t-wave2b 高亮父级任务导航且 TopBar 展示返航导航（桌面可见）
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-sidebar-accent");
    expect(wrapper.get('[data-test="nav-badge-tasks"]').text()).toBe("4");
    expect(wrapper.get('[data-test="app-topbar"]').classes()).not.toContain("md:hidden");
    expect(wrapper.get('[data-test="topbar-back"]').text()).toContain("返回研究任务");
    expect(wrapper.get('nav[aria-label="返回导航"]').text()).toContain("多智能体 RAG 综述实验");

    // 切到筛选子路由仍高亮任务，且 TopBar 显示返回任务详情引导
    await router.push("/tasks/t-wave2b/screening");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-sidebar-accent");
    const backNav = wrapper.get('nav[aria-label="返回导航"]');
    expect(backNav.text()).toContain("返回任务详情");
    expect(backNav.text()).toContain("PRISMA 筛选");

    // /workspaces/w1 高亮主轨「更多」入口（并显示当前子页名称），打开浮层后高亮「团队」
    await router.push("/workspaces/w1");
    await flushPromises();
    const moreTrigger = wrapper.get('[data-test="nav-more-trigger"]');
    expect(moreTrigger.classes().join(" ")).toContain("bg-sidebar-accent");
    expect(moreTrigger.text()).toContain("团队");
    await moreTrigger.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-workspaces"]').classes().join(" ")).toContain("bg-accent");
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
});

// 避免未使用告警（vi 在 watch 版断言时会用到）
void vi;
