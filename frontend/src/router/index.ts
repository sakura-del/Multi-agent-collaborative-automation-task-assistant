import { watch } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import type { RouteLocationNormalizedLoaded } from "vue-router";

import { getAccessToken, getRefreshToken } from "@/api/client";
import { SITE_URL } from "@/config/site";
import {
  getCurrentLocale,
  isEnglishLocale,
  normalizeLocale,
  resolvePublicLocalePath,
  setLocale,
  t,
  type AppLocale,
} from "@/i18n";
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
        titleKey: "public.seo.landingTitle",
        descriptionKey: "public.seo.landingDesc",
      },
    },
    {
      path: "/en",
      name: "landing-en",
      component: LandingView,
      meta: {
        public: true,
        indexable: true,
        locale: "en",
        titleKey: "public.seo.landingTitle",
        descriptionKey: "public.seo.landingDesc",
      },
    },
    {
      path: "/landing",
      name: "landing-preview",
      component: LandingView,
      meta: {
        public: true,
        titleKey: "public.seo.landingTitle",
        descriptionKey: "public.seo.landingDesc",
      },
    },
    {
      path: "/en/landing",
      name: "landing-preview-en",
      component: LandingView,
      meta: {
        public: true,
        locale: "en",
        titleKey: "public.seo.landingTitle",
        descriptionKey: "public.seo.landingDesc",
      },
    },
    {
      path: "/login",
      name: "login",
      component: LoginView,
      meta: { public: true, titleKey: "public.seo.loginTitle" },
    },
    {
      path: "/en/login",
      name: "login-en",
      component: LoginView,
      meta: { public: true, locale: "en", titleKey: "public.seo.loginTitle" },
    },
    // 注册页签的独立地址（Issue #26-2）：对外分享的注册链接曾直接落回 /login?redirect=/tasks，
    // 收件人还要自己找到「注册」页签。两个路由共用同一个组件，页签由路由名决定。
    {
      path: "/register",
      name: "register",
      component: LoginView,
      meta: { public: true, titleKey: "public.seo.loginTitle" },
    },
    {
      path: "/en/register",
      name: "register-en",
      component: LoginView,
      meta: { public: true, locale: "en", titleKey: "public.seo.loginTitle" },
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
      path: "/en/demo",
      name: "demo-en",
      redirect: () => {
        const auth = useAuthStore();
        const hasToken = Boolean(getAccessToken() || getRefreshToken());
        const targetName = auth.authenticated || hasToken ? "landing-preview-en" : "landing-en";
        return { name: targetName, hash: "#stage-manuscript" };
      },
      meta: { public: true, locale: "en" },
    },
    {
      path: "/privacy",
      name: "privacy",
      component: PrivacyView,
      meta: {
        public: true,
        indexable: true,
        titleKey: "public.seo.privacyTitle",
        descriptionKey: "public.seo.privacyDesc",
      },
    },
    {
      path: "/en/privacy",
      name: "privacy-en",
      component: PrivacyView,
      meta: {
        public: true,
        indexable: true,
        locale: "en",
        titleKey: "public.seo.privacyTitle",
        descriptionKey: "public.seo.privacyDesc",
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
        titleKey: "public.seo.termsTitle",
        descriptionKey: "public.seo.termsDesc",
      },
    },
    {
      path: "/en/terms",
      name: "terms-en",
      component: TermsView,
      meta: {
        public: true,
        indexable: true,
        locale: "en",
        titleKey: "public.seo.termsTitle",
        descriptionKey: "public.seo.termsDesc",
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
        titleKey: "public.seo.shareTitle",
        descriptionKey: "public.seo.shareDesc",
      },
    },
    {
      path: "/en/share/:token",
      name: "shared-task-en",
      component: SharedTaskView,
      meta: {
        public: true,
        indexable: true,
        locale: "en",
        titleKey: "public.seo.shareTitle",
        descriptionKey: "public.seo.shareDesc",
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
      meta: { public: true, titleKey: "public.seo.verifyEmailTitle" },
    },
    {
      path: "/en/verify-email",
      name: "verify-email-en",
      component: VerifyEmailView,
      props: (route) => ({ token: typeof route.query.token === "string" ? route.query.token : "" }),
      meta: { public: true, locale: "en", titleKey: "public.seo.verifyEmailTitle" },
    },
    {
      path: "/password-reset",
      name: "password-reset",
      component: PasswordResetView,
      props: (route) => ({ token: typeof route.query.token === "string" ? route.query.token : "" }),
      meta: { public: true, titleKey: "public.seo.resetPasswordTitle" },
    },
    {
      path: "/en/password-reset",
      name: "password-reset-en",
      component: PasswordResetView,
      props: (route) => ({ token: typeof route.query.token === "string" ? route.query.token : "" }),
      meta: { public: true, locale: "en", titleKey: "public.seo.resetPasswordTitle" },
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
  // 1) URL 参数 ?lang= 或公开 /en/* 前缀优先同步语言（测试环境不因路由自动篡改外，明确 /en* 仍尊重）
  const queryLang = typeof to.query.lang === "string" ? normalizeLocale(to.query.lang) : null;
  if (queryLang) {
    setLocale(queryLang, { persist: true });
  } else if ((to.meta as { locale?: AppLocale }).locale === "en") {
    setLocale("en", { persist: false });
  }

  const auth = useAuthStore();
  if (to.meta.public) {
    const isAuthRedirectRoute =
      to.name === "landing" ||
      to.name === "landing-en" ||
      to.name === "login" ||
      to.name === "login-en" ||
      to.name === "register" ||
      to.name === "register-en";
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
            (cur === "landing" ||
              cur === "landing-en" ||
              cur === "login" ||
              cur === "login-en" ||
              cur === "register" ||
              cur === "register-en")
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
    return {
      name: isEnglishLocale() ? "login-en" : "login",
      query: { redirect: to.fullPath },
    };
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

function upsertMeta(attr: "name" | "property", key: string, content: string): void {
  let tag = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute(attr, key);
    document.head.appendChild(tag);
  }
  tag.content = content;
}

function upsertAlternateLink(hreflang: string, href: string | null): void {
  const selector = `link[rel="alternate"][hreflang="${hreflang}"]`;
  const existing = document.head.querySelector<HTMLLinkElement>(selector);
  if (!href) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.href = href;
    return;
  }
  const link = document.createElement("link");
  link.rel = "alternate";
  link.hreflang = hreflang;
  link.href = href;
  document.head.appendChild(link);
}

/**
 * 路由级双语 SEO 同步（Issue #170 + 公开页 /en 国际化）：
 * 公开页按当前 locale 动态写入 title/description/og:locale 与 hreflang alternate；
 * 登录后工作台默认 noindex。
 */
function applySeoMeta(to: RouteLocationNormalizedLoaded): void {
  const meta = to.meta as {
    title?: string;
    description?: string;
    titleKey?: string;
    descriptionKey?: string;
    indexable?: boolean;
  };
  const indexable = meta.indexable === true;
  const title = meta.titleKey
    ? t(meta.titleKey)
    : meta.title?.trim()
      ? meta.title.trim()
      : t("public.seo.landingTitle");
  const description = meta.descriptionKey
    ? t(meta.descriptionKey)
    : meta.description?.trim()
      ? meta.description.trim()
      : t("public.seo.landingDesc");
  document.title = title;
  upsertMeta("name", "description", description);
  upsertMeta("name", "robots", indexable ? "index,follow" : "noindex,follow");
  upsertMeta("property", "og:title", title);
  upsertMeta("property", "og:description", description);
  upsertMeta("property", "og:locale", getCurrentLocale() === "en" ? "en_US" : "zh_CN");
  upsertMeta("property", "og:url", `${SITE_URL}${to.fullPath}`);
  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.rel = "canonical";
    document.head.appendChild(canonical);
  }
  canonical.href = `${SITE_URL}${to.path === "/" ? "/" : to.path}`;

  if (indexable) {
    const zhPath = resolvePublicLocalePath(to.path, "zh-CN");
    const enPath = resolvePublicLocalePath(to.path, "en");
    upsertAlternateLink("zh-CN", zhPath ? `${SITE_URL}${zhPath}` : null);
    upsertAlternateLink("en", enPath ? `${SITE_URL}${enPath}` : null);
    upsertAlternateLink("x-default", zhPath ? `${SITE_URL}${zhPath}` : null);
  } else {
    upsertAlternateLink("zh-CN", null);
    upsertAlternateLink("en", null);
    upsertAlternateLink("x-default", null);
  }
}

router.afterEach((to) => {
  applySeoMeta(to);
});

watch(
  () => getCurrentLocale(),
  () => {
    applySeoMeta(router.currentRoute.value);
  },
);

export default router;
