import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import { mount } from "@vue/test-utils";

import { useDebouncedCallback, useDebouncedRef } from "./useDebouncedRef";

describe("useDebouncedRef & useDebouncedCallback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("useDebouncedRef 在 300ms 内连续变更仅触发一次同步，清空输入立即复位", async () => {
    const source = ref("");
    let captured!: ReturnType<typeof useDebouncedRef<string>>;

    const Comp = defineComponent({
      setup() {
        captured = useDebouncedRef(source, { delay: 300, immediateOnEmpty: true });
        return {};
      },
      template: "<div />",
    });

    const wrapper = mount(Comp);
    expect(captured.debounced.value).toBe("");

    source.value = "a";
    await nextTick();
    vi.advanceTimersByTime(150);
    expect(captured.debounced.value).toBe("");

    source.value = "ab";
    await nextTick();
    vi.advanceTimersByTime(299);
    expect(captured.debounced.value).toBe("");

    vi.advanceTimersByTime(1);
    expect(captured.debounced.value).toBe("ab");

    // 清空输入（含纯空白）立即同步，无需等待 300ms
    source.value = "   ";
    await nextTick();
    expect(captured.debounced.value).toBe("   ");

    source.value = "";
    await nextTick();
    expect(captured.debounced.value).toBe("");

    wrapper.unmount();
  });

  it("useDebouncedRef 支持 cancel / flush 并在卸载时清理挂起定时器", async () => {
    const source = ref("init");
    let captured!: ReturnType<typeof useDebouncedRef<string>>;

    const Comp = defineComponent({
      setup() {
        captured = useDebouncedRef(source, { delay: 300 });
        return {};
      },
      template: "<div />",
    });

    const wrapper = mount(Comp);

    source.value = "pending";
    await nextTick();
    captured.cancel();
    vi.advanceTimersByTime(500);
    expect(captured.debounced.value).toBe("init");

    source.value = "flushed";
    await nextTick();
    captured.flush();
    expect(captured.debounced.value).toBe("flushed");

    // 卸载时清理未触发的定时器
    source.value = "after-unmount";
    await nextTick();
    wrapper.unmount();
    vi.advanceTimersByTime(500);
    expect(captured.debounced.value).toBe("flushed");
  });

  it("useDebouncedCallback 合并高频调用、支持 cancel 与卸载自动清理", () => {
    const fn = vi.fn();
    let controls!: ReturnType<typeof useDebouncedCallback>;

    const Comp = defineComponent({
      setup() {
        controls = useDebouncedCallback(fn, 300);
        return {};
      },
      template: "<div />",
    });

    const wrapper = mount(Comp);

    controls.run();
    vi.advanceTimersByTime(200);
    controls.run();
    vi.advanceTimersByTime(299);
    expect(fn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);

    controls.run();
    controls.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledTimes(1);

    controls.run();
    wrapper.unmount();
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
