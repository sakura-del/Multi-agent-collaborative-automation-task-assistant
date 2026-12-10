import { onBeforeUnmount, onMounted } from "vue";

import { hasActiveOverlays } from "@/lib/overlay";

/**
 * 为列表/管理页注册 `/` 全局聚焦搜索框快捷键（#143）。
 *
 * 约定：
 * - 仅在无修饰键、非 IME 组合输入、当前焦点不在输入框/文本域/下拉/可编辑区、
 *   且不存在活跃弹窗/抽屉时生效；
 * - 兼容组件实例（带 `$el`）或 CSS 选择器/回调函数，聚焦后全选或置入光标。
 */
export type SearchTargetResolver =
  | (() => HTMLElement | { $el?: HTMLElement | null } | string | null | undefined)
  | string;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return target.isContentEditable;
}

function resolveInputElement(resolver: SearchTargetResolver): HTMLInputElement | HTMLElement | null {
  if (typeof document === "undefined") return null;
  if (typeof resolver === "string") {
    return document.querySelector<HTMLElement>(resolver);
  }
  const raw = resolver();
  if (!raw) return null;
  const el = typeof raw === "string"
    ? document.querySelector<HTMLElement>(raw)
    : raw instanceof HTMLElement
      ? raw
      : raw.$el ?? null;
  if (!el) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el;
  }
  return el.querySelector<HTMLInputElement>("input, textarea") ?? el;
}

export function useSearchShortcut(resolver: SearchTargetResolver): void {
  function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "/") return;
    if (isTypingTarget(event.target)) return;
    if (hasActiveOverlays()) return;

    const inputEl = resolveInputElement(resolver);
    if (!inputEl) return;
    event.preventDefault();
    inputEl.focus({ preventScroll: false });
  }

  onMounted(() => {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", onKeydown);
    }
  });

  onBeforeUnmount(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeydown);
    }
  });
}
