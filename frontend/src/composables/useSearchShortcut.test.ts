import { defineComponent, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";

import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { pushOverlay, removeOverlay } from "@/lib/overlay";

enableAutoUnmount(afterEach);

describe("useSearchShortcut", () => {
  it("非输入态按 / 时阻止默认行为并聚焦搜索框", () => {
    const Comp = defineComponent({
      setup() {
        const searchRef = ref<HTMLInputElement | null>(null);
        useSearchShortcut(() => searchRef.value);
        return { searchRef };
      },
      template: '<div><input ref="searchRef" data-test="search" /><button>触发</button></div>',
    });

    const wrapper = mount(Comp, { attachTo: document.body });
    const searchEl = wrapper.get('[data-test="search"]').element as HTMLInputElement;
    const focusSpy = vi.spyOn(searchEl, "focus");

    const evt = new KeyboardEvent("keydown", { key: "/", cancelable: true });
    window.dispatchEvent(evt);

    expect(evt.defaultPrevented).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it("焦点已在输入框或存在活跃弹层时不劫持 / 按键", () => {
    const Comp = defineComponent({
      setup() {
        const searchRef = ref<HTMLInputElement | null>(null);
        useSearchShortcut(() => searchRef.value);
        return { searchRef };
      },
      template: '<div><input ref="searchRef" data-test="search" /><input data-test="other" /></div>',
    });

    const wrapper = mount(Comp, { attachTo: document.body });
    const searchEl = wrapper.get('[data-test="search"]').element as HTMLInputElement;
    const otherEl = wrapper.get('[data-test="other"]').element as HTMLInputElement;
    const focusSpy = vi.spyOn(searchEl, "focus");

    // 焦点在其他 input 上触发 /
    const inputEvt = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    otherEl.dispatchEvent(inputEvt);
    expect(inputEvt.defaultPrevented).toBe(false);
    expect(focusSpy).not.toHaveBeenCalled();

    // 存在活跃弹层时不触发
    const token = Symbol("modal");
    pushOverlay(token);
    try {
      const overlayEvt = new KeyboardEvent("keydown", { key: "/", cancelable: true });
      window.dispatchEvent(overlayEvt);
      expect(overlayEvt.defaultPrevented).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
    } finally {
      removeOverlay(token);
    }

    // 带修饰键不触发
    const metaEvt = new KeyboardEvent("keydown", { key: "/", metaKey: true, cancelable: true });
    window.dispatchEvent(metaEvt);
    expect(metaEvt.defaultPrevented).toBe(false);
    expect(focusSpy).not.toHaveBeenCalled();
  });
});
