import { config } from "@vue/test-utils";
import { afterEach, beforeEach } from "vitest";

import { i18n, setLocale } from "@/i18n";

// 全局注入 i18n 实例并在测试模式下默认锁定 zh-CN，保证现有全部中文断言单测零回归
config.global.plugins = [i18n];

beforeEach(() => {
  setLocale("zh-CN", { persist: false });
});

// 每个用例结束后清空本地存储并恢复默认语言，避免 token/locale 在用例之间泄漏
afterEach(() => {
  localStorage.clear();
  setLocale("zh-CN", { persist: false });
});
