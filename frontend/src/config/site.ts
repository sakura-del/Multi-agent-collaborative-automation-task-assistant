/**
 * 站点级常量（Issue #170）。
 *
 * 集中维护对外可索引的公开信息：站点域名、官方支持邮箱与仓库地址。
 * 页面与 SEO 逻辑统一从这里取值，避免支持邮箱散落在多个组件里。
 */

export const SITE_URL = "https://veripaper.me";

/** 官方支持邮箱：隐私政策、服务条款与页脚统一使用。 */
export const SUPPORT_EMAIL = "support@veripaper.me";

export const SUPPORT_EMAIL_HREF = `mailto:${SUPPORT_EMAIL}`;

export const GITHUB_REPO_URL =
  "https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant";

export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

/** 自注册入口：落地页与登录页复用。 */
export const REGISTER_URL = "/register";
