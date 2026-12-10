import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import ApiKeyView from "@/views/ApiKeyView.vue";

vi.mock("@/api/api-keys", () => ({
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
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

vi.mock("@/api/billing", () => ({
  getBillingUsage: vi.fn(),
}));

import { getBillingUsage } from "@/api/billing";
import { createApiKey, listApiKeys, revokeApiKey } from "@/api/api-keys";

function keyInfo(overrides: Record<string, unknown> = {}) {
  return {
    key_id: "k1",
    name: "我的同步脚本",
    prefix: "maa_7Kx9mQ2p",
    scopes: ["tasks:read", "tasks:write"],
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    created_at: "2026-10-21T10:00:00Z",
    ...overrides,
  };
}

function mountView() {
  return mount(ApiKeyView);
}

beforeEach(() => {
  vi.mocked(listApiKeys).mockReset();
  vi.mocked(createApiKey).mockReset();
  vi.mocked(revokeApiKey).mockReset();
  vi.mocked(getBillingUsage).mockReset();
  // 既有用例默认按「套餐含开放 API」走；门禁用例各自覆盖
  vi.mocked(getBillingUsage).mockResolvedValue({ allow_api_access: true } as never);
  toastSuccess.mockReset();
});

describe("ApiKeyView", () => {
  it("展示 Key 列表（前缀 + 中文与权限码双显 scope + 状态）", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([keyInfo()] as never);

    const wrapper = mountView();
    await flushPromises();

    const row = wrapper.find('[data-test="apikey-row-k1"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("我的同步脚本");
    expect(row.text()).toContain("maa_7Kx9mQ2p");
    expect(row.text()).toContain("读取任务 (tasks:read)");
    expect(row.text()).toContain("创建与控制任务 (tasks:write)");
    expect(row.text()).toContain("可用");
  });

  it("空态给出「生成一个 Key」的引导", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);

    const wrapper = mountView();
    await flushPromises();

    const empty = wrapper.find('[data-test="apikeys-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("生成");
  });

  it("加载失败显示错误而非空态", async () => {
    vi.mocked(listApiKeys).mockRejectedValue(new Error("后端 500"));

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="apikeys-error"]').text()).toContain("后端 500");
    expect(wrapper.find('[data-test="apikeys-empty"]').exists()).toBe(false);
  });

  it("生成后展示明文并明确「只显示一次」", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(createApiKey).mockResolvedValue({
      ...keyInfo(),
      key: "maa_FULL_PLAINTEXT_VALUE_HERE",
    } as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");

    await wrapper.get('[data-test="apikey-name"]').setValue("我的同步脚本");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    const created = wrapper.find('[data-test="apikey-created"]');
    expect(created.exists()).toBe(true);
    expect(created.text()).toContain("maa_FULL_PLAINTEXT_VALUE_HERE");
    // 必须明确告知「只显示一次」，否则用户关掉后会反复寻找
    expect(created.text()).toContain("只显示这一次");
  });

  it("已复制后点「我已保存」立即清空明文，未复制先点则弹出防误关确认", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(createApiKey).mockResolvedValue({
      ...keyInfo(),
      key: "maa_FULL_PLAINTEXT_VALUE_HERE",
    } as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");
    await wrapper.get('[data-test="apikey-name"]').setValue("k");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    // 1) 未复制直接点「我已保存」：弹出防误关轻确认条，保留明文与 curl/MCP 示例
    expect(wrapper.get('[data-test="apikey-quickstart"]').text()).toContain("maa_FULL_PLAINTEXT_VALUE_HERE");
    await wrapper.get('[data-test="apikey-dismiss"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="apikey-dismiss-confirm-bar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="apikey-created"]').exists()).toBe(true);

    // 2) 点击「仍要关闭」后彻底销毁明文；再测「复制示例后直接关闭」
    await wrapper.get('[data-test="apikey-dismiss-force"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="apikey-created"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("maa_FULL_PLAINTEXT_VALUE_HERE");

    vi.mocked(createApiKey).mockResolvedValue({
      ...keyInfo({ key_id: "k2" }),
      key: "maa_SECOND_KEY_HERE",
    } as never);
    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");
    await wrapper.get('[data-test="apikey-name"]').setValue("k2");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    await wrapper.get('[data-test="apikey-copy-curl"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="apikey-dismiss"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="apikey-created"]').exists()).toBe(false);
  });

  it("默认勾选 tasks:read + tasks:write", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(createApiKey).mockResolvedValue({ ...keyInfo(), key: "maa_x" } as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");

    expect(
      (wrapper.get('[data-test="apikey-scope-tasks:read"]').element as HTMLInputElement).checked
    ).toBe(true);
    expect(
      (wrapper.get('[data-test="apikey-scope-tasks:write"]').element as HTMLInputElement).checked
    ).toBe(true);
    // 默认不给产物下载权限（最小权限）
    expect(
      (wrapper.get('[data-test="apikey-scope-artifacts:read"]').element as HTMLInputElement).checked
    ).toBe(false);
  });

  it("取消勾选后提交的 scope 不含该项", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(createApiKey).mockResolvedValue({ ...keyInfo(), key: "maa_x" } as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");
    await wrapper.get('[data-test="apikey-name"]').setValue("只读脚本");
    // 取消 tasks:write
    await wrapper.get('[data-test="apikey-scope-tasks:write"]').trigger("change");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    expect(createApiKey).toHaveBeenCalledWith({
      name: "只读脚本",
      scopes: ["tasks:read"],
    });
  });

  it("一个 scope 都不选时拒绝提交", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");
    await wrapper.get('[data-test="apikey-name"]').setValue("k");
    await wrapper.get('[data-test="apikey-scope-tasks:read"]').trigger("change");
    await wrapper.get('[data-test="apikey-scope-tasks:write"]').trigger("change");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    expect(createApiKey).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="apikeys-error"]').text()).toContain("权限范围");
  });

  it("吊销需 ConfirmBar 二次确认：可取消，确认后才吊销并刷新列表", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([keyInfo()] as never);
    vi.mocked(revokeApiKey).mockResolvedValue(undefined as never);

    const wrapper = mountView();
    await flushPromises();

    // 首次点击吊销仅弹出 ConfirmBar，不立即调用接口
    await wrapper.get('[data-test="apikey-revoke-k1"]').trigger("click");
    await flushPromises();
    expect(revokeApiKey).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="apikey-revoke-confirm-k1"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="apikey-row-k1"]').text()).toContain("401");

    // 点击取消销毁 ConfirmBar，且恢复吊销按钮
    await wrapper.get('[data-test="apikey-revoke-cancel-k1"]').trigger("click");
    await flushPromises();
    expect(revokeApiKey).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="apikey-revoke-confirm-k1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="apikey-revoke-k1"]').exists()).toBe(true);

    // 再次触发并确认吊销
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    await wrapper.get('[data-test="apikey-revoke-k1"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="apikey-revoke-confirm-k1"]').trigger("click");
    await flushPromises();

    expect(revokeApiKey).toHaveBeenCalledWith("k1");
    expect(toastSuccess).toHaveBeenCalled();
    expect(wrapper.find('[data-test="apikey-row-k1"]').exists()).toBe(false);
  });

  it("复制密钥触发 toastSuccess，且 ErrorBanner 关闭可复位错误状态", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(createApiKey).mockResolvedValue({
      ...keyInfo(),
      key: "maa_COPY_TEST_KEY",
    } as never);

    const wrapper = mountView();
    await flushPromises();

    // 触发校验错误，验证 ErrorBanner 关闭后可复现同文错误
    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("生成 Key"))!
      .trigger("click");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();
    expect(wrapper.find('[data-test="apikeys-error"]').text()).toContain("请填写 Key 名称");

    await wrapper.get('[data-test="apikeys-error"] button').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();
    expect(wrapper.find('[data-test="apikeys-error"]').text()).toContain("请填写 Key 名称");

    // 创建并复制
    await wrapper.get('[data-test="apikey-name"]').setValue("复制测试");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    await wrapper.get('[data-test="apikey-copy"]').trigger("click");
    await flushPromises();
    expect(toastSuccess).toHaveBeenCalledWith("已复制密钥");
    expect(wrapper.get('[data-test="apikey-copy"]').text()).toContain("已复制");
  });

  it("已吊销的 Key 显示「已吊销」且不显示吊销按钮", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([
      keyInfo({ revoked_at: "2026-10-21T12:00:00Z" }),
    ] as never);

    const wrapper = mountView();
    await flushPromises();

    const row = wrapper.find('[data-test="apikey-row-k1"]');
    expect(row.text()).toContain("已吊销");
    expect(wrapper.find('[data-test="apikey-revoke-k1"]').exists()).toBe(false);
  });

  it("过期的 Key 显示「已过期」", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([
      keyInfo({ expires_at: "2020-01-01T00:00:00Z" }),
    ] as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="apikey-row-k1"]').text()).toContain("已过期");
  });

  it("套餐不含开放 API 时展示升级引导、收起生成入口且隐藏矛盾的「生成 Key」空态（issue #76 / #146）", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(getBillingUsage).mockResolvedValue({
      allow_api_access: false,
      plan_id: "free",
      plan_name: "免费版",
    } as never);

    const wrapper = mountView();
    await flushPromises();

    const gate = wrapper.find('[data-test="apikeys-plan-gate"]');
    expect(gate.exists()).toBe(true);
    expect(gate.text()).toContain("当前套餐不含开放 API");
    expect(gate.text()).toContain("升级");
    expect(wrapper.find('[data-test="apikeys-create-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="apikey-create-form"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="apikeys-empty"]').exists()).toBe(false);
  });

  it("后端不返回 allow_api_access 时按可用处理（旧后端兼容）", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    vi.mocked(getBillingUsage).mockResolvedValue({} as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="apikeys-plan-gate"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="apikeys-create-toggle"]').exists()).toBe(true);
  });

  it("创建被后端 403 PLAN_FEATURE_UNAVAILABLE 拦下时切换为升级引导", async () => {
    vi.mocked(listApiKeys).mockResolvedValue([] as never);
    const blocked = Object.assign(new Error("当前套餐不含开放 API（开放 API）"), {
      code: "PLAN_FEATURE_UNAVAILABLE",
    });
    vi.mocked(createApiKey).mockRejectedValue(blocked);

    const wrapper = mountView();
    await flushPromises();

    await wrapper.get('[data-test="apikeys-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="apikey-name"]').setValue("越权尝试");
    await wrapper.get('[data-test="apikey-create-form"]').trigger("submit");
    await flushPromises();

    expect(createApiKey).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="apikeys-plan-gate"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="apikeys-create-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="apikeys-error"]').text()).toContain("当前套餐不含开放 API");
  });
});
