import { createRouter, createWebHistory } from "vue-router";
import type { RouteLocationNormalizedLoaded } from "vue-router";

import { getAccessToken, getRefreshToken } from "@/api/client";
import { SITE_URL } from "@/config/site";
import { isJwtExpired, useAuthStore } from "@/stores/auth";

// 工作台壳子懒加载：避免未登录打开 /、/login、/password-reset 时提前下载侧栏、命令面板与动效依赖
const AppLayout = () => import("@/layouts/AppLayout.vue");

const AccountSettingsView = () => import("@/views/AccountSettingsView.vue");
const AdminByokView = () => import("@/views/AdminByokView.vue");
const AdminConsoleView = () => import("@/views/AdminConsoleView.vue");
const DesignTimelineView = () => import("@/views/DesignTimelineView.vue");
const ApiKeyView = () => import("@/views/ApiKeyView.vue");
const PlanView = () => import("@/views/PlanView.vue");
const ExtractionTableView = () => import("@/views/ExtractionTableView.vue");
const KnowledgeView = () => import("@/views/KnowledgeView.vue");
const LandingView = () => import("@/views/LandingView.vue");
const ManuscriptReviewView = () => import("@/views/ManuscriptReviewView.vue");
const LoginView = () => import("@/views/LoginView.vue");
const ChatView = () => import("@/views/ChatView.vue");
const ModelSettingsView = () => import("@/views/ModelSettingsView.vue");
const OAuthCallbackView = () => import("@/views/OAuthCallbackView.vue");
const ObservabilityView = () => import("@/views/ObservabilityView.vue");
const PasswordResetView = () => import("@/views/PasswordResetView.vue");
const PrivacyView = () => import("@/views/PrivacyView.vue");
const ReferenceImportView = () => import("@/views/ReferenceImportView.vue");
const ReferenceLibraryView = () => import("@/views/ReferenceLibraryView.vue");
const ScreeningView = () => import("@/views/ScreeningView.vue");
const SharedTaskView = () => import("@/views/SharedTaskView.vue");
const StyleView = () => import("@/views/StyleView.vue");
const TaskDetailView = () => import("@/views/TaskDetailView.vue");
const TaskListView = () => import("@/views/TaskListView.vue");
const TemplateView = () => import("@/views/TemplateView.vue");
const TermsView = () => import("@/views/TermsView.vue");
const VerifyEmailView = () => import("@/views/VerifyEmailView.vue");
const WorkspaceDetailView = () => import("@/views/WorkspaceDetailView.vue");
const WorkspaceView = () => import("@/views/WorkspaceView.vue");

// 页面：登录、任务列表、任务详情、知识库、引用样式、Word 模板、参考文献导入，
// 以及账号生命周期两页（邮箱验证 / 密码重置）；工作台页面统一挂在 AppLayout 下。
// 账号生命周期两页是 **public**：邮件链接进入时通常未登录。
export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) {
      return savedPosition;
    }
    if (to.hash) {
      const prefersReduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      return {
        el: to.hash,
        top: 72,
        behavior: prefersReduced ? "auto" : "smooth",
      };
    }
    if (to.path === from.path) {
      return false;
    }
    return { top: 0 };
  },
  routes: [
    // 公开产品落地页（Elicit 风格）：未登录访问 / 展示交互式落地页；已登录访问 / 直达 /tasks
    // /landing 始终可访问，便于登录态下随时预览落地页
    {
      path: "/",
      name: "landing",
      component: LandingView,
      meta: {
        public: true,
        indexable: true,
        title: "VeriPaper · 每一句综述皆有出处",
        description:
          "面向严肃研究的证据驱动文献综述工作台：多库检索、PRISMA 2020 初筛、四态引用核验与 GB/T 7714-2025 / Word 模板导出。",
      },
    },
    {
      path: "/landing",
      name: "landing-preview",
      component: LandingView,
      meta: { public: true },
    },
    {
      path: "/login",
      name: "login",
      component: LoginView,
      meta: { public: true },
    },
    // 注册页签的独立地址（Issue #26-2）：对外分享的注册链接曾直接落回 /login?redirect=/tasks，
    // 收件人还要自己找到「注册」页签。两个路由共用同一个组件，页签由路由名决定。
    {
      path: "/register",
      name: "register",
      component: LoginView,
      meta: { public: true },
    },
    // 独立 /demo 页退役，统一由落地页 #stage-manuscript 承载；按登录态决定落到 / 或 /landing，
    // 防止已登录用户访问 /demo 时被 beforeEach 拦截踢回 /tasks
    {
      path: "/demo",
      name: "demo",
      redirect: () => {
        const auth = useAuthStore();
        const hasToken = Boolean(getAccessToken() || getRefreshToken());
        const targetName = auth.authenticated || hasToken ? "landing-preview" : "landing";
        return { name: targetName, hash: "#stage-manuscript" };
      },
      meta: { public: true },
    },
    {
      path: "/privacy",
      name: "privacy",
      component: PrivacyView,
      meta: {
        public: true,
        indexable: true,
        title: "隐私政策 · VeriPaper",
        description:
          "VeriPaper 隐私政策：我们收集哪些数据、如何使用与保存，以及如何删除账号、导出或注销个人数据。",
      },
    },
    {
      path: "/terms",
      name: "terms",
      component: TermsView,
      meta: {
        public: true,
        indexable: true,
        // 与页面正文标题、页脚链接、注册页同意文案统一为「用户协议」（Issue #199）
        title: "用户协议 · VeriPaper",
        description: "VeriPaper 用户协议：账号责任、使用规范、生成内容与知识产权、免责声明与支持渠道。",
      },
    },
    // 只读公开分享页（Issue #172）：页面不含账号/配置/凭据，允许索引以利于学术传播
    {
      path: "/share/:token",
      name: "shared-task",
      component: SharedTaskView,
      meta: {
        public: true,
        indexable: true,
        title: "综述分享 · VeriPaper",
        description: "VeriPaper 只读综述分享：正文、参考文献、句级证据核验与 PRISMA 筛选统计。",
      },
    },
    // 内部设计演示页（不进导航）：仅管理员鉴权访问，禁止生产匿名暴露（Issue #62）
    {
      path: "/design/timeline",
      name: "design-timeline",
      component: DesignTimelineView,
      meta: { requiresAdmin: true },
    },
    {
      path: "/verify-email",
      name: "verify-email",
      component: VerifyEmailView,
      props: (route) => ({ token: typeof route.query.token === "string" ? route.query.token : "" }),
      meta: { public: true },
    },
    {
      path: "/password-reset",
      name: "password-reset",
      component: PasswordResetView,
      props: (route) => ({ token: typeof route.query.token === "string" ? route.query.token : "" }),
      meta: { public: true },
    },
    {
      path: "/auth/callback",
      name: "oauth-callback",
      component: OAuthCallbackView,
      meta: { public: true },
    },
    // 工作台布局路由：必须保持 path: "/"（不能写 ""，否则 Vue Router 4 评分高于 "/" 会抢占首页）
    // 且排在 landing 之后，保证访问 "/" 精确命中公开落地页，访问 "/tasks" 等命中对应子路由
    {
      path: "/",
      component: AppLayout,
      children: [
        { path: "tasks", name: "tasks", component: TaskListView },
        // 会话全屏页（Issue #8 P0）：三形态之一，与小窗共用 store
        { path: "chat", name: "chat", component: ChatView },
        {
          path: "tasks/:taskId",
          name: "task-detail",
          component: TaskDetailView,
          props: true,
        },
        // PRISMA 筛选工作台：挂在任务之下（筛选数据跟着任务走）
        {
          path: "tasks/:taskId/screening",
          name: "task-screening",
          component: ScreeningView,
          props: true,
        },
        { path: "knowledge", name: "knowledge", component: KnowledgeView },
        {
          path: "extractions/:tableId?",
          name: "extractions",
          component: ExtractionTableView,
          props: true,
        },
        { path: "styles", name: "styles", component: StyleView },
        { path: "templates", name: "templates", component: TemplateView },
        // Issue #87 主线 A：草稿智能预审（独立工作台页面）
        { path: "review", name: "manuscript-review", component: ManuscriptReviewView },
        { path: "references/import", name: "reference-import", component: ReferenceImportView },
        // 引用库（2026-10-26）：导入的文献存下来，可作为任务文献源
        {
          path: "references/library",
          name: "reference-library",
          component: ReferenceLibraryView,
        },
        // 用量与健康看板（Phase 2 可观测性）：owner-scoped，只显示自己的任务统计
        { path: "observability", name: "observability", component: ObservabilityView },
        // 团队工作区（Phase 2 协作）：列表 + 成员/席位管理
        { path: "workspaces", name: "workspaces", component: WorkspaceView },
        {
          path: "workspaces/:id",
          name: "workspace-detail",
          component: WorkspaceDetailView,
        },
        // 我的模型（Issue #15 BYOK）：用户自带 API Key
        { path: "settings/models", name: "models", component: ModelSettingsView },
        // API Key 管理（Phase 2 开放 API）
        { path: "settings/api-keys", name: "api-keys", component: ApiKeyView },
        // 我的套餐（Phase 2 计费套餐）
        { path: "settings/plan", name: "plan", component: PlanView },
        // 账号设置（Issue #170）：账号信息查看 + 自助注销
        {
          path: "settings/account",
          name: "account-settings",
          component: AccountSettingsView,
        },
        // 后台管理控制台（Issue #12）：全站 KPI + 跨用户任务/用户
        {
          path: "admin",
          name: "admin-console",
          component: AdminConsoleView,
          meta: { requiresAdmin: true },
        },
        // 管理员侧 BYOK 渗透率看板（Issue #15 P2）：仅 admin
        {
          path: "admin/byok",
          name: "admin-byok",
          component: AdminByokView,
          meta: { requiresAdmin: true },
        },
        // 登录后也可从这里重发验证邮件（无 token 时展示重发按钮）
        { path: "account/verify", name: "account-verify", component: VerifyEmailView },
      ],
    },
    { path: "/:pathMatch(.*)*", redirect: { name: "tasks" } },
  ],
});

// 鉴权守卫：公开页首帧零阻塞（避免旧 refresh_token 触发长达数秒的白屏等待）；
// 受保护页面等待会话恢复完成（ready）后再决定放行/跳转。
router.beforeEach(async (to, from) => {
  const auth = useAuthStore();
  if (to.meta.public) {
    const isAuthRedirectRoute =
      to.name === "landing" || to.name === "login" || to.name === "register";
    if (!auth.ready) {
      const accessToken = getAccessToken();
      const refreshToken = getRefreshToken();
      const needsNetworkRefresh = Boolean(refreshToken && (!accessToken || isJwtExpired(accessToken)));
      if (isAuthRedirectRoute && !needsNetworkRefresh) {
        await auth.bootstrap();
      } else {
        void auth.bootstrap().then(() => {
          const cur = router.currentRoute.value.name;
          if (
            auth.authenticated &&
            (cur === "landing" || cur === "login" || cur === "register")
          ) {
            void router.replace({ name: "tasks" });
          }
        });
        return true;
      }
    }
    if (auth.authenticated && isAuthRedirectRoute) {
      return { name: "tasks" };
    }
    return true;
  }

  if (!auth.ready) {
    await auth.bootstrap();
  }
  if (!auth.authenticated) {
    return { name: "login", query: { redirect: to.fullPath } };
  }
  // 管理员页面：非 admin 直接回任务列表，不暴露「有这一页」的错误信息
  if (to.meta.requiresAdmin && auth.user?.role !== "admin") {
    return { name: "tasks" };
  }
  // 路由级并行业务预取：在下载懒加载页面 JS chunk 的同时启动接口请求
  if (auth.authenticated) {
    if (to.name === "tasks" && from.name !== "tasks") {
      void import("@/stores/tasks").then(({ useTaskStore }) => useTaskStore().prefetchList());
    } else if (
      to.name === "task-detail" &&
      typeof to.params.taskId === "string" &&
      (from.name !== "task-detail" || from.params.taskId !== to.params.taskId)
    ) {
      const taskId = to.params.taskId;
      void import("@/stores/tasks").then(({ useTaskStore }) => useTaskStore().prefetchDetail(taskId));
    }
  }
  return true;
});

const DEFAULT_TITLE = "VeriPaper · 每一句综述皆有出处";
const DEFAULT_DESCRIPTION =
  "面向严肃研究的证据驱动文献综述工作台：多库检索、PRISMA 2020 初筛、四态引用核验与 GB/T 7714-2025 / Word 模板导出。";

function upsertMeta(attr: "name" | "property", key: string, content: string): void {
  let tag = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute(attr, key);
    document.head.appendChild(tag);
  }
  tag.content = content;
}

/**
 * 路由级 SEO 同步（Issue #170）：公开页用各自 title/description 并允许索引，
 * 登录后的工作台页面默认 noindex，避免任务内容被搜索引擎收录。
 */
function applySeoMeta(to: RouteLocationNormalizedLoaded): void {
  const meta = to.meta as { title?: string; description?: string; indexable?: boolean };
  const indexable = meta.indexable === true;
  const title = meta.title?.trim() ? meta.title.trim() : DEFAULT_TITLE;
  const description = meta.description?.trim() ? meta.description.trim() : DEFAULT_DESCRIPTION;
  document.title = title;
  upsertMeta("name", "description", description);
  upsertMeta("name", "robots", indexable ? "index,follow" : "noindex,follow");
  upsertMeta("property", "og:title", title);
  upsertMeta("property", "og:description", description);
  upsertMeta("property", "og:url", `${SITE_URL}${to.fullPath}`);
  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.rel = "canonical";
    document.head.appendChild(canonical);
  }
  canonical.href = `${SITE_URL}${to.path === "/" ? "/" : to.path}`;
}

router.afterEach((to) => {
  applySeoMeta(to);
});

export default router;
