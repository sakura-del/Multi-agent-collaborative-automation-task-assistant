import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import AdminConsoleView from "@/views/AdminConsoleView.vue";

vi.mock("@/api/admin", () => ({
  getAdminErrors: vi.fn(),
  getAdminOverview: vi.fn(),
  getAdminFunnel: vi.fn(),
  listAdminFeedback: vi.fn(),
  listAdminTasks: vi.fn(),
  listAdminUsers: vi.fn(),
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

import {
  getAdminErrors,
  getAdminFunnel,
  getAdminOverview,
  listAdminFeedback,
  listAdminTasks,
  listAdminUsers,
} from "@/api/admin";

function overview(overrides: Record<string, unknown> = {}) {
  return {
    days: 7,
    users: { total: 12, new_in_window: 3, active_in_window: 5 },
    tasks: {
      total: 40,
      created_in_window: 9,
      by_status: { completed: 20, failed: 4, running: 2 },
      failed_in_window: 2,
      finished_in_window: 8,
      failure_rate: 0.25,
      pending_action: 3,
    },
    tokens_used_in_window: 123456,
    byok_tasks_in_window: 2,
    byok_ratio: 0.2222,
    active_credentials: 4,
    ...overrides,
  };
}

const taskPage = {
  total: 2,
  items: [
    {
      task_id: "11111111-1111-1111-1111-111111111111",
      title: "平台模型任务",
      status: "completed",
      owner_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      owner_username: "alice",
      is_byok: false,
      model_label: null,
      used_tokens: 100,
      created_at: "2026-11-19T10:00:00Z",
      updated_at: "2026-11-19T10:10:00Z",
    },
    {
      task_id: "22222222-2222-2222-2222-222222222222",
      title: "BYOK 任务",
      status: "failed",
      owner_id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      owner_username: "bob",
      is_byok: true,
      model_label: "DeepSeek 官方（deepseek-chat）",
      used_tokens: 50,
      created_at: "2026-11-20T09:00:00Z",
      updated_at: "2026-11-20T09:05:00Z",
    },
  ],
};

const userPage = {
  total: 1,
  items: [
    {
      user_id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      username: "alice",
      email: "alice@example.com",
      role: "admin",
      is_active: true,
      created_at: "2026-11-01T00:00:00Z",
      plan_name: "专业版",
      task_count: 7,
      credential_count: 2,
    },
  ],
};

describe("AdminConsoleView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAdminOverview).mockResolvedValue(overview() as never);
    vi.mocked(listAdminTasks).mockResolvedValue(taskPage as never);
    vi.mocked(listAdminUsers).mockResolvedValue(userPage as never);
    vi.mocked(getAdminErrors).mockResolvedValue({
      days: 7,
      total_reports: 0,
      groups: [],
    } as never);
    // 防止前序用例遗留的 pending mock（clearAllMocks 不清实现）把 growth 加载卡在骨架屏
    vi.mocked(getAdminFunnel).mockResolvedValue({
      days: 7,
      landing_visitors: 0,
      demo_views: 0,
      register_views: 0,
      registered_users: 0,
      task_creators: 0,
      task_completed_users: 0,
      demo_task_clicks: 0,
      channels: [],
    } as never);
    vi.mocked(listAdminFeedback).mockResolvedValue({ total: 0, items: [] } as never);
  });

  it("使用 Pagination 分页（点击 admin-next 翻页）并在手动刷新后调用 toastSuccess", async () => {
    vi.mocked(listAdminTasks).mockResolvedValue({ ...taskPage, total: 45 } as never);
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    // 使用 Pagination 组件（含 nav[aria-label='任务列表分页'] 与 admin-next）
    expect(wrapper.find('nav[aria-label="任务列表分页"]').exists()).toBe(true);
    await wrapper.get('[data-test="admin-next"]').trigger("click");
    await flushPromises();
    expect(listAdminTasks).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 20, limit: 20 }),
    );

    // 手动刷新触发 toastSuccess
    expect(toastSuccess).not.toHaveBeenCalled();
    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("刷新"))!
      .trigger("click");
    await flushPromises();
    expect(toastSuccess).toHaveBeenCalledWith("已刷新后台数据");
  });

  it("ErrorBanner 关闭后可复现同文报错", async () => {
    vi.mocked(getAdminOverview).mockRejectedValue(new Error("权限失效"));
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    expect(wrapper.get('[data-test="admin-error"]').text()).toContain("权限失效");
    await wrapper.get('[data-test="admin-error"] button').trigger("click");
    await flushPromises();

    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("刷新"))!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="admin-error"]').text()).toContain("权限失效");
  });

  it("渲染 6 张 KPI 卡", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    expect(wrapper.get('[data-test="admin-kpi-users"]').text()).toBe("12");
    expect(wrapper.get('[data-test="admin-kpi-tasks"]').text()).toBe("40");
    expect(wrapper.get('[data-test="admin-kpi-failure"]').text()).toBe("25.0%");
    expect(wrapper.get('[data-test="admin-kpi-pending"]').text()).toBe("3");
    expect(wrapper.get('[data-test="admin-kpi-tokens"]').text()).toBe(
      123456..toLocaleString("zh-CN")
    );
    expect(wrapper.get('[data-test="admin-kpi-byok"]').text()).toBe("22.2%");
    // Issue #213：「待处理任务」与个人页「待我处理」同名不同口径，改为显式说明
    expect(wrapper.text()).toContain("待人工处理");
    expect(wrapper.text()).toContain("待确认规划 + 待人工（不含已暂停）");
    expect(wrapper.text()).not.toContain("待处理任务");
  });

  it("任务表展示所有者/状态/模型与分页总数", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    const rows = wrapper.findAll('[data-test="admin-task-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("平台模型任务");
    expect(rows[0].text()).toContain("alice");
    expect(rows[0].text()).toContain("已完成");
    expect(rows[0].text()).toContain("平台模型");
    expect(rows[1].text()).toContain("BYOK");
    expect(rows[1].text()).toContain("失败");
    expect(rows[1].text()).toContain("DeepSeek 官方（deepseek-chat）");
    expect(wrapper.get('[data-test="admin-total"]').text()).toContain("2");
  });

  it("状态筛选回第一页并重新查询", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();
    vi.mocked(listAdminTasks).mockClear();

    await wrapper.get('[data-test="admin-task-status"]').trigger("click");
    await wrapper.get('[data-test="admin-task-status-option-failed"]').trigger("click");
    await flushPromises();

    expect(listAdminTasks).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", offset: 0 })
    );
  });

  it("切到用户表时加载并展示套餐与计数", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    await wrapper.get('[data-test="admin-tab-users"]').trigger("click");
    await flushPromises();

    expect(listAdminUsers).toHaveBeenCalledTimes(1);
    const rows = wrapper.findAll('[data-test="admin-user-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain("alice");
    expect(rows[0].text()).toContain("管理员");
    expect(rows[0].text()).toContain("专业版");
    expect(rows[0].text()).toContain("7");
    expect(rows[0].text()).toContain("2");
  });

  it("状态筛选包含「已暂停」，且首屏加载完成前不误报共 0 条（Issue #56）", async () => {
    let resolveTasks!: (value: unknown) => void;
    vi.mocked(listAdminTasks).mockReturnValue(
      new Promise((resolve) => {
        resolveTasks = resolve;
      }) as never
    );

    const wrapper = mount(AdminConsoleView);
    expect(wrapper.get('[data-test="admin-total"]').text()).toContain("加载中");
    expect(wrapper.get('[data-test="admin-total"]').text()).not.toContain("共 0 条");

    await wrapper.get('[data-test="admin-task-status"]').trigger("click");
    const options = wrapper
      .findAll('[data-test^="admin-task-status-option-"]')
      .map((opt) => ({ value: opt.attributes("data-value"), label: opt.text() }));
    expect(options).toContainEqual({ value: "paused", label: "已暂停" });

    resolveTasks(taskPage);
    await flushPromises();
    expect(wrapper.get('[data-test="admin-total"]').text()).toContain("共 2 条");
  });

  it("任务与用户搜索支持 300ms 自动防抖、清空立即复位与回车去重", async () => {
    vi.useFakeTimers();
    try {
      const wrapper = mount(AdminConsoleView);
      await flushPromises();
      vi.mocked(listAdminTasks).mockClear();

      // 任务搜索 300ms 防抖
      await wrapper.get('[data-test="admin-task-search"]').setValue("RAG");
      vi.advanceTimersByTime(200);
      await flushPromises();
      expect(listAdminTasks).not.toHaveBeenCalled();

      vi.advanceTimersByTime(100);
      await flushPromises();
      expect(listAdminTasks).toHaveBeenCalledTimes(1);
      expect(listAdminTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "RAG", offset: 0 })
      );

      // 按回车立即触发，同时取消挂起的防抖定时器避免重复发请求
      vi.mocked(listAdminTasks).mockClear();
      await wrapper.get('[data-test="admin-task-search"]').setValue("Agent");
      await wrapper.get('[data-test="admin-task-search"]').trigger("keyup.enter");
      await flushPromises();
      vi.advanceTimersByTime(400);
      await flushPromises();
      expect(listAdminTasks).toHaveBeenCalledTimes(1);
      expect(listAdminTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "Agent", offset: 0 })
      );

      // 清空立即重置
      vi.mocked(listAdminTasks).mockClear();
      await wrapper.get('[data-test="admin-task-search"]').setValue("");
      await flushPromises();
      expect(listAdminTasks).toHaveBeenCalledTimes(1);
      expect(listAdminTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: undefined, offset: 0 })
      );

      // 用户搜索同样支持 300ms 防抖
      await wrapper.get('[data-test="admin-tab-users"]').trigger("click");
      await flushPromises();
      vi.mocked(listAdminUsers).mockClear();

      await wrapper.get('[data-test="admin-user-search"]').setValue("alice");
      vi.advanceTimersByTime(300);
      await flushPromises();
      expect(listAdminUsers).toHaveBeenCalledTimes(1);
      expect(listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "alice", offset: 0 })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("请求竞态保护：任务列表慢请求晚于快请求返回时被丢弃", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    let resolveSlow!: (v: unknown) => void;
    let resolveFast!: (v: unknown) => void;
    vi.mocked(listAdminTasks)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }) as never
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFast = resolve;
          }) as never
      );

    await wrapper.get('[data-test="admin-task-search"]').setValue("slow");
    await wrapper.get('[data-test="admin-task-search"]').trigger("keyup.enter");
    await wrapper.get('[data-test="admin-task-search"]').setValue("fast");
    await wrapper.get('[data-test="admin-task-search"]').trigger("keyup.enter");

    resolveFast({
      total: 1,
      items: [
        {
          ...taskPage.items[0],
          task_id: "fast-task-1",
          title: "最新快请求任务",
        },
      ],
    });
    await flushPromises();
    expect(wrapper.text()).toContain("最新快请求任务");

    resolveSlow({
      total: 1,
      items: [
        {
          ...taskPage.items[0],
          task_id: "slow-task-1",
          title: "过期慢请求任务",
        },
      ],
    });
    await flushPromises();
    expect(wrapper.text()).toContain("最新快请求任务");
    expect(wrapper.text()).not.toContain("过期慢请求任务");
  });

  it("漏斗与反馈页签加载态展示带无障碍语义的骨架屏", async () => {
    vi.mocked(getAdminFunnel).mockReturnValue(new Promise(() => undefined) as never);
    vi.mocked(listAdminFeedback).mockReturnValue(new Promise(() => undefined) as never);

    const wrapper = mount(AdminConsoleView);
    await flushPromises();

    await wrapper.get('[data-test="admin-tab-growth"]').trigger("click");
    await wrapper.vm.$nextTick();

    const skeleton = wrapper.find('[data-test="admin-growth-skeleton"]');
    expect(skeleton.exists()).toBe(true);
    expect(skeleton.attributes("role")).toBe("status");
    expect(skeleton.attributes("aria-busy")).toBe("true");
  });

  it("展示按 utm_source 拆分的渠道漏斗与脱敏后的异常聚合（Issue #168）", async () => {
    vi.mocked(getAdminFunnel).mockResolvedValue({
      days: 7,
      landing_visitors: 120,
      demo_views: 30,
      register_views: 12,
      registered_users: 5,
      task_creators: 4,
      task_completed_users: 3,
      demo_task_clicks: 8,
      channels: [
        {
          utm_source: "zhihu",
          visitors: 80,
          registered_users: 4,
          task_creators: 3,
          task_completed_users: 2,
        },
        {
          utm_source: "",
          visitors: 40,
          registered_users: 1,
          task_creators: 1,
          task_completed_users: 1,
        },
      ],
    } as never);
    vi.mocked(getAdminErrors).mockResolvedValue({
      days: 7,
      total_reports: 3,
      groups: [
        {
          fingerprint: "f".repeat(32),
          source: "frontend",
          error_type: "TypeError",
          message: "Cannot read properties of undefined (reading 'title')",
          route: "task-detail",
          app_version: "0.7.0",
          count: 3,
          first_seen: "2026-12-10T10:00:00Z",
          last_seen: "2026-12-10T10:05:00Z",
        },
      ],
    } as never);

    const wrapper = mount(AdminConsoleView);
    await flushPromises();
    await wrapper.get('[data-test="admin-tab-growth"]').trigger("click");
    await flushPromises();

    const channelRows = wrapper.findAll('[data-test="admin-funnel-channel-row"]');
    expect(channelRows).toHaveLength(2);
    expect(channelRows[0].text()).toContain("zhihu");
    expect(channelRows[0].text()).toContain("80");
    expect(channelRows[1].text()).toContain("直接访问（无归因）");

    const errorRows = wrapper.findAll('[data-test="admin-error-group-row"]');
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0].text()).toContain("前端");
    expect(errorRows[0].text()).toContain("TypeError");
    expect(errorRows[0].text()).toContain("3 次");

    // source 过滤按钮触发一次带 source 的请求
    await wrapper.get('[data-test="admin-error-source-frontend"]').trigger("click");
    await flushPromises();
    expect(getAdminErrors).toHaveBeenLastCalledWith({ days: 7, source: "frontend" });
  });

  it("无异常上报时展示异常面板空态（Issue #168）", async () => {
    const wrapper = mount(AdminConsoleView);
    await flushPromises();
    await wrapper.get('[data-test="admin-tab-growth"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="admin-errors-empty"]').exists()).toBe(true);
  });

  it("已有数据时切换时间窗期间保留旧 KPI 卡片并叠加弱化过渡，不出现 0~180ms 布局塌陷（Wave 2B）", async () => {
    vi.mocked(getAdminOverview).mockResolvedValueOnce(overview() as never);
    vi.mocked(listAdminTasks).mockResolvedValueOnce({ total: 1, items: [] } as never);

    const wrapper = mount(AdminConsoleView);
    await flushPromises();
    expect(wrapper.find('[data-test="admin-kpi-users"]').exists()).toBe(true);

    // 切换时间窗时挂起二次请求
    let resolveNext!: (val: unknown) => void;
    vi.mocked(getAdminOverview).mockImplementationOnce(
      () => new Promise((resolve) => { resolveNext = resolve; }) as never,
    );
    await wrapper.get('[data-test="admin-days-30"]').trigger("click");
    await wrapper.vm.$nextTick();

    // 旧 KPI 卡片必须依然保留在 DOM 中且容器带上 opacity-60，不能被卸载成空白
    expect(wrapper.find('[data-test="admin-kpi-users"]').exists()).toBe(true);
    const kpiSection = wrapper.find('[data-test="admin-kpi-users"]').element.closest("section");
    expect(kpiSection?.className).toContain("opacity-60");

    resolveNext(overview({ days: 30, users: { total: 99, new_in_window: 10, active_in_window: 20 } }));
    await flushPromises();
    expect(wrapper.get('[data-test="admin-kpi-users"]').text()).toContain("99");
  });
});
