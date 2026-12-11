import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import AccountSettingsView from "@/views/AccountSettingsView.vue";
import { deleteCurrentAccount } from "@/api/account";
import type { ApiError } from "@/api/client";

vi.mock("@/api/account", () => ({
  deleteCurrentAccount: vi.fn(),
}));

const { toastSuccess } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toastSuccess,
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
}));

const { logout } = vi.hoisted(() => ({ logout: vi.fn() }));
vi.mock("@/stores/auth", () => ({
  useAuthStore: () => ({
    user: {
      id: "u-1",
      username: "alice",
      email: "alice@example.com",
      role: "user",
      is_active: true,
      email_verified_at: "2026-01-02T03:04:05Z",
      created_at: "2026-01-02T03:04:05Z",
    },
    logout,
  }),
}));

const push = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return { ...actual, useRouter: () => ({ push, replace: push }) };
});

function mountView() {
  return mount(AccountSettingsView, {
    global: { stubs: { RouterLink: { template: "<a><slot /></a>" } } },
  });
}

describe("AccountSettingsView（账号设置 · 自助注销 · Issue #170）", () => {
  it("展示账号信息：用户名、邮箱、已验证徽标、角色与注册时间", () => {
    const wrapper = mountView();

    expect(wrapper.get('[data-test="account-username"]').text()).toBe("alice");
    expect(wrapper.get('[data-test="account-email"]').text()).toBe("alice@example.com");
    expect(wrapper.get('[data-test="account-profile-card"]').text()).toContain("已验证");
    expect(wrapper.get('[data-test="account-role"]').text()).toBe("普通用户");
  });

  it("用户名未匹配时注销按钮禁用，避免误操作", async () => {
    const wrapper = mountView();
    const button = wrapper.get('[data-test="account-delete-btn"]');
    expect(button.attributes("disabled")).toBeDefined();

    await wrapper.get('[data-test="account-confirm-username"]').setValue("bob");
    expect(button.attributes("disabled")).toBeDefined();

    await wrapper.get('[data-test="account-confirm-username"]').setValue("alice");
    expect(button.attributes("disabled")).toBeUndefined();
  });

  it("二次确认后携带用户名/密码调用注销 API，成功后清登录态并跳转落地页", async () => {
    vi.mocked(deleteCurrentAccount).mockResolvedValue({
      message: "ok",
      deleted_documents: 2,
      deleted_files: 3,
      deleted_bytes: 1024,
      removed_vectors: 12,
    });

    const wrapper = mountView();
    await wrapper.get('[data-test="account-confirm-username"]').setValue("alice");
    await wrapper.get('[data-test="account-confirm-password"]').setValue("secret-123");
    await wrapper.get('[data-test="account-delete-btn"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="account-delete-confirm"]').exists()).toBe(true);
    await wrapper.get('[data-test="account-delete-confirm"]').trigger("click");
    await flushPromises();

    expect(deleteCurrentAccount).toHaveBeenCalledWith({
      confirm_username: "alice",
      password: "secret-123",
    });
    expect(logout).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({ name: "landing" });
    expect(toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining("已清理 2 篇文档"),
    );
  });

  it("后端拒绝（如密码错误）时展示错误横幅且不清登录态", async () => {
    const error = new Error("密码不正确") as ApiError;
    vi.mocked(deleteCurrentAccount).mockRejectedValue(error);

    const wrapper = mountView();
    await wrapper.get('[data-test="account-confirm-username"]').setValue("alice");
    await wrapper.get('[data-test="account-delete-btn"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="account-delete-confirm"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="account-delete-error"]').text()).toContain("密码不正确");
    expect(logout).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});
