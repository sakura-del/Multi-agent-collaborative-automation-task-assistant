/**
 * 平台相关快捷键展示（Issue #78 #5）。
 *
 * 之前命令面板在 macOS / Windows 上都显示 `⌘K`，Windows 用户按不到。
 * 这里统一按平台给出修饰键，供 TopBar / 侧栏等位置复用。
 */

const PLATFORM_HINT =
  typeof navigator === "undefined" ? "" : `${navigator.platform} ${navigator.userAgent}`;

/** 是否 macOS / iOS（快捷键用 ⌘）。 */
export const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(PLATFORM_HINT);

/** 主修饰键：「⌘」或「Ctrl+」。 */
export const SHORTCUT_MOD = IS_MAC ? "⌘" : "Ctrl+";

/** 组合快捷键展示，例如 `formatShortcut("K")` → `⌘K` / `Ctrl+K`。 */
export function formatShortcut(key: string): string {
  return `${SHORTCUT_MOD}${key}`;
}
