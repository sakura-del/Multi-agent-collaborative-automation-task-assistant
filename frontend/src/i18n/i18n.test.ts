import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getCurrentLocale,
  isEnglishLocale,
  normalizeLocale,
  resolvePublicLocalePath,
  setLocale,
  t,
  detectInitialLocale,
  LOCALE_STORAGE_KEY,
} from "./index";
import enMessages from "./messages/en";
import zhMessages from "./messages/zh-CN";

function extractPlaceholders(text: string): string[] {
  const stripped = text.replace(/\{'[^']*'\}/g, "");
  const matches = stripped.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1, -1)))).sort();
}

function collectParityMismatches(
  zhNode: unknown,
  enNode: unknown,
  keyPath: string,
  out: string[],
): void {
  if (typeof zhNode !== typeof enNode) {
    out.push(`type:${keyPath}`);
    return;
  }
  if (Array.isArray(zhNode) && Array.isArray(enNode)) {
    if (zhNode.length !== enNode.length) {
      out.push(`length:${keyPath}`);
      return;
    }
    zhNode.forEach((item, idx) => collectParityMismatches(item, enNode[idx], `${keyPath}[${idx}]`, out));
    return;
  }
  if (zhNode && typeof zhNode === "object" && enNode && typeof enNode === "object") {
    const zhRec = zhNode as Record<string, unknown>;
    const enRec = enNode as Record<string, unknown>;
    const zhKeys = Object.keys(zhRec).sort();
    const enKeys = Object.keys(enRec).sort();
    if (zhKeys.join(",") !== enKeys.join(",")) {
      out.push(`keys:${keyPath}`);
      return;
    }
    for (const k of zhKeys) {
      collectParityMismatches(zhRec[k], enRec[k], `${keyPath}.${k}`, out);
    }
    return;
  }
  if (typeof zhNode === "string" && typeof enNode === "string") {
    if (extractPlaceholders(zhNode).join(",") !== extractPlaceholders(enNode).join(",")) {
      out.push(`placeholders:${keyPath}`);
    }
  }
}

describe("i18n core & parity", () => {
  beforeEach(() => {
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    setLocale("zh-CN", { persist: false });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    setLocale("zh-CN", { persist: false });
  });

  it("normalizes browser and query locale variants", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("en_GB")).toBe("en");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-TW")).toBe("zh-CN");
    expect(normalizeLocale("fr-FR")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
  });

  it("resolves public SEO routes bidirectionally and leaves workspace routes untouched", () => {
    expect(resolvePublicLocalePath("/", "en")).toBe("/en");
    expect(resolvePublicLocalePath("/en", "zh-CN")).toBe("/");
    expect(resolvePublicLocalePath("/login", "en")).toBe("/en/login");
    expect(resolvePublicLocalePath("/en/login", "zh-CN")).toBe("/login");
    expect(resolvePublicLocalePath("/share/tok-123", "en")).toBe("/en/share/tok-123");
    expect(resolvePublicLocalePath("/en/share/tok-123", "zh-CN")).toBe("/share/tok-123");
    expect(resolvePublicLocalePath("/tasks", "en")).toBeNull();
    expect(resolvePublicLocalePath("/settings/models", "zh-CN")).toBeNull();
  });

  it("updates reactive locale, document.documentElement.lang, and localStorage", () => {
    setLocale("en");
    expect(getCurrentLocale()).toBe("en");
    expect(isEnglishLocale()).toBe(true);
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(t("common.nav.items.tasks")).toBe("Research Tasks");

    setLocale("zh-CN");
    expect(getCurrentLocale()).toBe("zh-CN");
    expect(isEnglishLocale()).toBe(false);
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(t("common.nav.items.tasks")).toBe("研究任务");
  });

  it("locks Vitest test mode to zh-CN while prioritizing URL/storage/navigator outside test mode", () => {
    expect(detectInitialLocale()).toBe("zh-CN");

    vi.stubEnv("MODE", "production");
    window.history.replaceState({}, "", "/en/login");
    expect(detectInitialLocale()).toBe("en");

    window.history.replaceState({}, "", "/?lang=en");
    expect(detectInitialLocale()).toBe("en");

    window.history.replaceState({}, "", "/");
    localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    expect(detectInitialLocale()).toBe("en");

    localStorage.removeItem(LOCALE_STORAGE_KEY);
    const navLangSpy = vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
    expect(detectInitialLocale()).toBe("en");
    navLangSpy.mockReturnValue("zh-CN");
    expect(detectInitialLocale()).toBe("zh-CN");
    navLangSpy.mockRestore();
  });

  it("keeps zh-CN and en dictionaries 100% aligned across all keys and placeholders", () => {
    const mismatches: string[] = [];
    collectParityMismatches(zhMessages, enMessages, "root", mismatches);
    expect(mismatches).toEqual([]);
  });

  it("enables vue-i18n CSP-safe JIT compilation in vite.config.ts without relaxing _headers CSP", () => {
    const frontendRoot = path.resolve(__dirname, "../..");
    const viteConfigSource = fs.readFileSync(path.join(frontendRoot, "vite.config.ts"), "utf8");
    const headersSource = fs.readFileSync(path.join(frontendRoot, "public", "_headers"), "utf8");

    expect(viteConfigSource).toMatch(/__INTLIFY_JIT_COMPILATION__\s*:\s*true/);
    expect(viteConfigSource).toMatch(/__INTLIFY_DROP_MESSAGE_COMPILER__\s*:\s*false/);

    const cspMatch = headersSource.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
    expect(cspMatch).not.toBeNull();
    expect(cspMatch?.[1]).not.toContain("'unsafe-eval'");
  });

  it("formats escaped literals and placeholders in both locales without runtime Function evaluation", () => {
    setLocale("zh-CN", { persist: false });
    expect(t("public.auth.emailPlaceholder")).toBe("name@university.edu");
    expect(t("public.seo.landingTitle")).toContain("VeriPaper");

    setLocale("en", { persist: false });
    expect(t("public.auth.emailPlaceholder")).toBe("name@university.edu");
    expect(t("public.seo.landingTitle")).toContain("VeriPaper");
    expect(t("tasks.detail.failedNodePrefix", { title: "Search" })).toBe("Failed node: Search");
  });
});
