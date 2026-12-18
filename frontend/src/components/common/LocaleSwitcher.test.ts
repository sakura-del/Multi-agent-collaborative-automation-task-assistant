import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getCurrentLocale, setLocale } from "@/i18n";

import LocaleSwitcher from "./LocaleSwitcher.vue";

function createTestRouter(initialPath = "/") {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "landing", component: { template: "<div />" } },
      { path: "/en", name: "landing-en", component: { template: "<div />" } },
      { path: "/tasks", name: "tasks", component: { template: "<div />" } },
    ],
  });
  return { router, initialPath };
}

describe("LocaleSwitcher.vue", () => {
  let pinia: ReturnType<typeof createPinia>;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    setLocale("zh-CN", { persist: false });
  });

  afterEach(() => {
    setLocale("zh-CN", { persist: false });
  });

  it("opens dropdown, switches locale to English, mirrors public route, and closes on Escape", async () => {
    const { router } = createTestRouter("/");
    await router.push("/");
    await router.isReady();

    const wrapper = mount(LocaleSwitcher, {
      props: {
        variant: "pill",
        testPrefix: "test-locale",
      },
      global: {
        plugins: [pinia, router],
      },
    });

    const trigger = wrapper.get('[data-test="test-locale-select"]');
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(trigger.attributes("data-locale")).toBe("zh-CN");

    await trigger.trigger("click");
    expect(trigger.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-test="test-locale-menu"]').exists()).toBe(true);

    // 按 Escape 关闭菜单
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find('[data-test="test-locale-menu"]').exists()).toBe(false);

    // 再次打开并切换至英文
    await trigger.trigger("click");
    await wrapper.get('[data-test="test-locale-en"]').trigger("click");
    await flushPromises();
    await nextTick();

    expect(getCurrentLocale()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(router.currentRoute.value.path).toBe("/en");
    expect(trigger.attributes("data-locale")).toBe("en");
    expect(wrapper.find('[data-test="test-locale-menu"]').exists()).toBe(false);

    // 切换回简体中文
    await trigger.trigger("click");
    await wrapper.get('[data-test="test-locale-zh-CN"]').trigger("click");
    await flushPromises();
    await nextTick();
    expect(getCurrentLocale()).toBe("zh-CN");
    expect(router.currentRoute.value.path).toBe("/");

    wrapper.unmount();
  });

  it("switches workspace locale in-place without changing route path", async () => {
    const { router } = createTestRouter("/tasks");
    await router.push("/tasks");
    await router.isReady();

    const wrapper = mount(LocaleSwitcher, {
      props: {
        variant: "icon",
        testPrefix: "sidebar-locale",
      },
      global: {
        plugins: [pinia, router],
      },
    });

    await wrapper.get('[data-test="sidebar-locale-select"]').trigger("click");
    await wrapper.get('[data-test="sidebar-locale-en"]').trigger("click");
    await flushPromises();
    await nextTick();

    expect(getCurrentLocale()).toBe("en");
    expect(router.currentRoute.value.path).toBe("/tasks");
    wrapper.unmount();
  });
});
