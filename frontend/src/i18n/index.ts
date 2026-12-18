import { createI18n } from "vue-i18n";

import en from "./messages/en";
import zhCN, { type MessageSchema } from "./messages/zh-CN";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  type AppLocale,
} from "./types";

/**
 * 首次初始化语言探测（严格遵循决策 2.A + 测试锁定）：
 * 1. 测试模式（Vitest）强制默认 `zh-CN`，保障既有单测零回归；
 * 2. 公开 URL 前缀 `/en` / `/en/*` 或 `?lang=en|zh-CN`；
 * 3. `localStorage` 用户显式记忆；
 * 4. 浏览器 `navigator.language`（非 `zh*` 时自动展示英文）。
 */
export function detectInitialLocale(): AppLocale {
  if (import.meta.env.MODE === "test") {
    return DEFAULT_LOCALE;
  }

  if (typeof window !== "undefined") {
    const pathname = window.location.pathname || "/";
    if (pathname === "/en" || pathname.startsWith("/en/")) {
      return "en";
    }
    const params = new URLSearchParams(window.location.search);
    const queryLocale = normalizeLocale(params.get("lang"));
    if (queryLocale) {
      return queryLocale;
    }
  }

  try {
    if (typeof localStorage !== "undefined") {
      const saved = normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
      if (saved) return saved;
    }
  } catch {
    // 无痕/受限存储忽略
  }

  if (typeof navigator !== "undefined") {
    const navLocale = normalizeLocale(navigator.language);
    if (navLocale) return navLocale;
    if (navigator.language && !navigator.language.toLowerCase().startsWith("zh")) {
      return "en";
    }
  }

  return DEFAULT_LOCALE;
}

export const i18n = createI18n<[MessageSchema], AppLocale>({
  legacy: false,
  locale: detectInitialLocale(),
  fallbackLocale: DEFAULT_LOCALE,
  messages: {
    "zh-CN": zhCN as MessageSchema,
    en,
  },
});

/** 同步更新 `<html lang>` 属性，保证无障碍阅读器与 CSS `:lang()` 选择器生效。 */
export function syncDocumentLang(locale: AppLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
  }
}

export function initLocale(): AppLocale {
  const initial = detectInitialLocale();
  (i18n.global as unknown as { locale: { value: AppLocale } }).locale.value = initial;
  syncDocumentLang(initial);
  return initial;
}

export function getCurrentLocale(): AppLocale {
  return (i18n.global as unknown as { locale: { value: AppLocale } }).locale.value;
}

export function isEnglishLocale(): boolean {
  return getCurrentLocale() === "en";
}

export function hasSavedLocalePreference(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY)) !== null;
  } catch {
    return false;
  }
}

export function setLocale(
  next: AppLocale,
  options: { persist?: boolean } = {},
): void {
  const { persist = true } = options;
  (i18n.global as unknown as { locale: { value: AppLocale } }).locale.value = next;
  syncDocumentLang(next);
  if (persist) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(LOCALE_STORAGE_KEY, next);
      }
    } catch {
      // 忽略存储限制
    }
  }
}

/**
 * 供非 `.vue` 模块（`client.ts`、`router/index.ts`、`utils/*.ts`）调用的全局翻译助手。
 */
export function t(key: string, params?: Record<string, string | number>): string {
  const translator = i18n.global as unknown as {
    t: (k: string, p?: Record<string, string | number>) => string;
  };
  return params ? translator.t(key, params) : translator.t(key);
}

export * from "./types";
