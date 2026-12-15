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
      { path: "/admin", name: "admin-console", component: stub },
      { path: "/admin/byok", name: "admin-byok", component: stub },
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

describe("AppLayout 空间玻璃 80px 窄轨", () => {
  it("保留 app-nav__links 契约类名与固定 80px 悬浮窄轨，桌面不含 GlobalPromptEntry", async () => {
    const wrapper = await mountLayout();
    const sidebar = wrapper.get('[data-test="app-sidebar"]');
    expect(sidebar.classes()).toContain("w-[80px]");
    expect(sidebar.classes()).toContain("z-30");
    expect(sidebar.find(".app-nav__links").exists()).toBe(true);
    expect(sidebar.find('[data-test="nav-collapse"]').exists()).toBe(false);
    expect(sidebar.find('[data-test="nav-expand"]').exists()).toBe(false);
    expect(sidebar.find('[data-test="global-prompt"]').exists()).toBe(false);
    expect(sidebar.html()).not.toContain("transition-all");
    expect(sidebar.html()).not.toContain("max-w-0");
  });

  it("上半区渲染 6 大核心工作区直达 RouterLink 且严格顶对齐，无设置冗余弹窗与橙饼角标", async () => {
    const wrapper = await mountLayout();
    const navEl = wrapper.get('[data-test="app-sidebar"] .app-nav__links');
    expect(navEl.classes()).toContain("justify-start");

    const tasksLink = wrapper.get('[data-test="nav-tasks"]');
    expect(tasksLink.element.tagName).toBe("A");
    expect(tasksLink.text()).toContain("任务大厅");
    expect(tasksLink.classes().join(" ")).toContain("bg-[#DFECFF]/92");

    expect(wrapper.get('[data-test="nav-knowledge"]').text()).toContain("知识库");
    expect(wrapper.get('[data-test="nav-manuscript-review"]').text()).toContain("草稿预审");
    expect(wrapper.get('[data-test="nav-reference-library"]').text()).toContain("引用库");
    expect(wrapper.get('[data-test="nav-extractions"]').text()).toContain("抽取矩阵");
    expect(wrapper.get('[data-test="nav-workspaces"]').text()).toContain("团队空间");
    expect(wrapper.find('[data-test="nav-settings-trigger"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-settings-popover"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-badge-tasks"]').exists()).toBe(false);

    const current = wrapper.findAll('.app-nav__links [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].text()).toContain("任务大厅");
  });

  it("顶栏 5 枚随手工具胶囊与左轨 6 项 0 重复，账号气泡包含套餐/API Key/账号设置/意见反馈/退出登录及管理员入口", async () => {
    const wrapper = await mountLayout();

    // 顶栏 5 枚零重复随手工具
    const topbarLinks = [
      wrapper.get('[data-test="topbar-nav-reference-import"]'),
      wrapper.get('[data-test="topbar-nav-styles"]'),
      wrapper.get('[data-test="topbar-nav-templates"]'),
      wrapper.get('[data-test="topbar-nav-models"]'),
      wrapper.get('[data-test="topbar-nav-observability"]'),
    ];
    const topbarLabels = topbarLinks.map((l) => l.text().trim());
    const sidebarLabels = wrapper
      .findAll('.app-nav__links a')
      .map((l) => l.text().trim());
    for (const label of topbarLabels) {
      expect(sidebarLabels).not.toContain(label);
    }

    // 点左轨账号弹出账户菜单
    await wrapper.get('[data-test="nav-account-trigger"]').trigger("click");
    await flushPromises();
    const accountPopover = wrapper.get('[data-test="nav-account-popover"]');
    expect(accountPopover.find('[data-test="nav-plan"]').exists()).toBe(true);
    expect(accountPopover.find('[data-test="nav-api-keys"]').exists()).toBe(true);
    expect(accountPopover.find('[data-test="nav-account-settings"]').exists()).toBe(true);
    expect(accountPopover.find('[data-test="nav-feedback"]').exists()).toBe(true);
    expect(accountPopover.find('button[aria-label="退出登录"]').exists()).toBe(true);
    expect(accountPopover.find('[data-test="nav-admin-console"]').exists()).toBe(false);

    // 管理员角色可见后台管理与 BYOK 看板
    const { useAuthStore } = await import("@/stores/auth");
    const auth = useAuthStore();
    auth.user = { id: "u-admin", username: "admin", email: "a@vp.me", role: "admin" } as never;
    await flushPromises();
    expect(accountPopover.find('[data-test="nav-admin-console"]').exists()).toBe(true);
    expect(accountPopover.find('[data-test="nav-admin-byok"]').exists()).toBe(true);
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
    expect(mobileNav?.textContent).toContain("任务大厅");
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


describe("顶栏与全局命令面板", () => {
  it("展示顶栏面包屑（细斜杠 / 科研任务大厅）、无命令冗余按钮且支持主题切换", async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    const wrapper = await mountLayout();

    const breadcrumb = wrapper.get('nav[aria-label="面包屑"]');
    expect(breadcrumb.text()).toContain("工作台");
    expect(breadcrumb.text()).toContain("科研任务大厅");
    expect(wrapper.find('[data-test="open-command-palette"]').exists()).toBe(false);

    const toggle = wrapper.get('[data-test="theme-toggle"]');
    await toggle.trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("vp:theme")).toBe("dark");

    await toggle.trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("vp:theme")).toBe("light");
  });

  it("按 Ctrl+K 可打开命令面板且搜索「抽取」直达论文抽取表（Issue #55）", async () => {
    setActivePinia(createPinia());
    const router = buildRouter();
    await router.push("/tasks");
    await router.isReady();
    const wrapper = mount(AppLayout, {
      global: { plugins: [router], stubs: { RouterView: true } },
    });
    await flushPromises();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flushPromises();

    const dialog = document.body.querySelector('[data-test="command-palette"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("知识库");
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
    expect(main.classes()).toContain("pt-3.5");
    expect(main.classes()).toContain("pb-20");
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

  it("移动端抽屉保留快速搜索、GlobalPromptEntry 与可折叠分组", async () => {
    const wrapper = await mountLayout();

    await wrapper.get('[data-test="nav-mobile-trigger"]').trigger("click");
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"][aria-label="导航"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("证据驱动的学术综述");
    expect(dialog.textContent).not.toContain("EVIDENCE-LED WRITING");

    const mobilePrompt = dialog.querySelector('[data-test="global-prompt"]') as HTMLTextAreaElement;
    expect(mobilePrompt).not.toBeNull();

    const mobileNav = dialog.querySelector('[aria-label="移动端导航"]') as HTMLElement;
    const settingsBtn = Array.from(mobileNav.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("设置"),
    );
    expect(settingsBtn).toBeDefined();
    expect(mobileNav.textContent).not.toContain("模型配置");
    settingsBtn?.click();
    await flushPromises();
    expect(mobileNav.textContent).toContain("模型配置");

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

  it("子路由侧栏高亮父级（无橙饼角标），TopBar 动态呈现匹配任务标题（Wave 2B）", async () => {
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

    // 子路由 /tasks/t-wave2b 高亮父级任务导航且不渲染橙饼角标
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-[#DFECFF]/92");
    expect(wrapper.find('[data-test="nav-badge-tasks"]').exists()).toBe(false);

    // 切到筛选子路由仍高亮任务，且面包屑包含指向任务详情的真实标题
    await router.push("/tasks/t-wave2b/screening");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-tasks"]').classes().join(" ")).toContain("bg-[#DFECFF]/92");
    const breadcrumb = wrapper.get('nav[aria-label="面包屑"]');
    expect(breadcrumb.text()).toContain("多智能体 RAG 综述实验");
    expect(breadcrumb.text()).toContain("PRISMA 筛选");

    // /workspaces/w1 直接高亮左轨「团队空间」一级入口
    await router.push("/workspaces/w1");
    await flushPromises();
    expect(wrapper.get('[data-test="nav-workspaces"]').classes().join(" ")).toContain("bg-[#DFECFF]/92");
    wrapper.unmount();
  });

  it("Wave 3B：存在活跃 AI 流或草稿时通过账号气泡退出登录先弹窗保护，确认才退出", async () => {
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

    await wrapper.get('[data-test="nav-account-trigger"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="nav-logout"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="logout-confirm-dialog"]').exists()).toBe(true);
    expect(router.currentRoute.value.path).toBe("/tasks");

    // 取消留在当前页
    await wrapper.get('[data-test="logout-cancel"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="logout-confirm-dialog"]').exists()).toBe(false);
    expect(router.currentRoute.value.path).toBe("/tasks");

    // 再次点击确认退出
    await wrapper.get('[data-test="nav-account-trigger"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="nav-logout"]').trigger("click");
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

    // 3) 底部 38px 袖珍微胶囊存在且内嵌矢量四叶结键帽与纸飞机 SVG 图标，点击展开底部居中 ChatShell
    const fab = document.body.querySelector('[data-test="chat-fab"]') as HTMLButtonElement | null;
    expect(fab).not.toBeNull();
    expect(fab?.className).toContain("h-[38px]");
    expect(fab?.className).toContain("rounded-full");
    expect(fab?.className.split(/\s+/)).toContain("z-30");
    expect(fab?.querySelectorAll("svg").length).toBeGreaterThanOrEqual(3);
    const fabKbd = fab?.querySelector("kbd");
    expect(fabKbd?.querySelector("svg")).not.toBeNull();
    expect(fabKbd?.textContent ?? "").not.toContain("^");
    expect(fabKbd?.textContent ?? "").not.toContain("⌃");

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
