/** 前端支持语言枚举。 */
export type AppLocale = "zh-CN" | "en";

export const DEFAULT_LOCALE: AppLocale = "zh-CN";
export const LOCALE_STORAGE_KEY = "veripaper_locale";

/**
 * 公开页中英文路径映射表（单一数据源，供路由、SEO 与语言切换器共用）。
 */
export const PUBLIC_EN_PATH_PREFIX = "/en";

export const PUBLIC_ROUTE_NAMES = new Set<string>([
  "landing",
  "landing-preview",
  "demo",
  "login",
  "register",
  "privacy",
  "terms",
  "password-reset",
  "verify-email",
  "shared-task",
  "landing-en",
  "landing-preview-en",
  "demo-en",
  "login-en",
  "register-en",
  "privacy-en",
  "terms-en",
  "password-reset-en",
  "verify-email-en",
  "shared-task-en",
]);

/** 判断一段原始语言标识是否指向英文。 */
export function normalizeLocale(raw: string | null | undefined): AppLocale | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "en" || lower.startsWith("en-") || lower.startsWith("en_")) {
    return "en";
  }
  if (lower === "zh" || lower === "zh-cn" || lower.startsWith("zh-")) {
    return "zh-CN";
  }
  return null;
}

/** 将公开页路径映射到指定语言对应的公开页路径（保持 query 与 hash 不变由调用方拼接）。 */
export function resolvePublicLocalePath(pathname: string, target: AppLocale): string | null {
  const clean = pathname || "/";
  const isEnPath = clean === "/en" || clean.startsWith("/en/");
  const zhEquivalent = isEnPath ? clean.slice(3) || "/" : clean;

  const isSupportedPublic =
    zhEquivalent === "/" ||
    zhEquivalent === "/landing" ||
    zhEquivalent === "/demo" ||
    zhEquivalent === "/login" ||
    zhEquivalent === "/register" ||
    zhEquivalent === "/privacy" ||
    zhEquivalent === "/terms" ||
    zhEquivalent === "/password-reset" ||
    zhEquivalent === "/verify-email" ||
    zhEquivalent.startsWith("/share/");

  if (!isSupportedPublic) return null;
  if (target === "en") {
    return zhEquivalent === "/" ? "/en" : `/en${zhEquivalent}`;
  }
  return zhEquivalent;
}
