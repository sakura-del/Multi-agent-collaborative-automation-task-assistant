import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";

import ErrorBanner from "./ErrorBanner.vue";

describe("ErrorBanner", () => {
  it("retryable=true 时渲染重试按钮并在点击时触发 @retry", async () => {
    const wrapper = mount(ErrorBanner, {
      props: {
        message: "后端网关超时",
        retryable: true,
        retryLabel: "重新加载",
      },
    });

    const retryBtn = wrapper.get('[data-test="error-banner-retry"]');
    expect(retryBtn.text()).toBe("重新加载");
    await retryBtn.trigger("click");
    expect(wrapper.emitted("retry")).toHaveLength(1);
  });

  it("retrying=true 时禁用重试按钮并展示加载态文案", () => {
    const wrapper = mount(ErrorBanner, {
      props: {
        message: "加载失败",
        retryable: true,
        retrying: true,
      },
    });

    const retryBtn = wrapper.get('[data-test="error-banner-retry"]');
    expect(retryBtn.attributes("disabled")).toBeDefined();
    expect(retryBtn.text()).toBe("重试中…");
  });
});
