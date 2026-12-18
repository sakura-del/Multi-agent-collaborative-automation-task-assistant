import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";

import { Select, type SelectOption } from "./index";

const SAMPLE_OPTIONS: SelectOption[] = [
  { value: "", label: "全部" },
  { value: "alpha", label: "选项一", description: "基础说明" },
  { value: "beta", label: "选项二（禁用）", disabled: true },
  { value: "gamma", label: "选项三" },
];

describe("ui/select/Select.vue", () => {
  it("渲染默认选中值、展开浮层并支持选中触发 update:modelValue 与 change", async () => {
    const wrapper = mount(Select, {
      props: {
        modelValue: "alpha",
        options: SAMPLE_OPTIONS,
        testId: "demo-select",
        ariaLabel: "示例选择",
      },
      attachTo: document.body,
    });

    const trigger = wrapper.get('[data-test="demo-select"]');
    expect(trigger.attributes("data-value")).toBe("alpha");
    expect(trigger.text()).toContain("选项一");
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(false);

    await trigger.trigger("click");
    const menu = wrapper.get('[data-test="demo-select-menu"]');
    expect(menu.isVisible()).toBe(true);
    expect(wrapper.get('[data-test="demo-select-option-__empty__"]').text()).toContain("全部");

    await wrapper.get('[data-test="demo-select-option-gamma"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["gamma"]]);
    expect(wrapper.emitted("change")).toEqual([["gamma"]]);
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(false);

    wrapper.unmount();
  });

  it("禁用项不可点击选中", async () => {
    const wrapper = mount(Select, {
      props: {
        modelValue: "alpha",
        options: SAMPLE_OPTIONS,
        testId: "demo-select",
      },
      attachTo: document.body,
    });

    await wrapper.get('[data-test="demo-select"]').trigger("click");
    const disabledOpt = wrapper.get('[data-test="demo-select-option-beta"]');
    expect(disabledOpt.attributes("disabled")).toBeDefined();
    await disabledOpt.trigger("click");

    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(true);

    wrapper.unmount();
  });

  it("外部 pointerdown 关闭且捕获阶段 Escape 优先拦截不冒泡", async () => {
    const wrapper = mount(Select, {
      props: {
        modelValue: "alpha",
        options: SAMPLE_OPTIONS,
        testId: "demo-select",
      },
      attachTo: document.body,
    });

    const bubbleSpy = vi.fn();
    window.addEventListener("keydown", bubbleSpy);

    await wrapper.get('[data-test="demo-select"]').trigger("click");
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(false);
    expect(bubbleSpy).not.toHaveBeenCalled();

    // 再次展开并用外部 pointerdown 关闭
    await wrapper.get('[data-test="demo-select"]').trigger("click");
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(true);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(wrapper.find('[data-test="demo-select-menu"]').exists()).toBe(false);

    window.removeEventListener("keydown", bubbleSpy);
    wrapper.unmount();
  });
});
