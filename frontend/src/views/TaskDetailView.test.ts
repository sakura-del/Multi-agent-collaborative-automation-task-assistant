import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";

import { listAnnotations } from "@/api/collaboration";
import { listScreeningRecords } from "@/api/screening";
import { taskApi } from "@/api/tasks";
import type { TaskSnapshot } from "@/api/types";
import TaskDetailView from "@/views/TaskDetailView.vue";

enableAutoUnmount(afterEach);

vi.mock("@/api/collaboration", () => ({
  listAnnotations: vi.fn().mockResolvedValue([]),
  createAnnotation: vi.fn(),
  resolveAnnotation: vi.fn(),
  reopenAnnotation: vi.fn(),
  deleteAnnotation: vi.fn(),
  updateAnnotation: vi.fn(),
}));

vi.mock("@/api/screening", () => ({
  listScreeningRecords: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/api/tasks", () => ({
  taskApi: {
    get: vi.fn(),
    approve: vi.fn(),
    control: vi.fn(),
    events: vi.fn(),
    wsTicket: vi.fn(),
    refreshes: vi.fn().mockResolvedValue([]),
    routine: vi.fn().mockResolvedValue(null),
  },
}));

const sessionStartSpy = vi.fn(
  async (
    _taskId: string,
    _after: number,
    _onEvent: (event: unknown) => void,
    _handlers?: {
      onSnapshot?: (snapshot: unknown) => void;
      onConnectionChange?: (state: "connected" | "reconnecting" | "polling", attempt?: number) => void;
    }
  ) => undefined
);

vi.mock("@/services/task-events", () => ({
  createTaskEventSession: () => ({
    start: sessionStartSpy,
    stop: vi.fn(),
  }),
}));

const COMPLETED_SNAPSHOT: TaskSnapshot = {
  task_id: "task-done-1",
  status: "completed",
  title: "RAG 综述完成态回归验证",
  plan_version: 1,
  revision: 6,
  plan: {
    version: 1,
    topic: "RAG 综述完成态回归验证",
    research_questions: ["RAG 评估基准有哪些？"],
    search_queries: ["RAG evaluation"],
    acceptance_criteria: ["引用可追溯"],
    nodes: [
      { id: "n1", type: "search", title: "检索学术文献", dependencies: [], input: {}, required_evidence: 0 },
      { id: "n2", type: "write", title: "撰写综述正文", dependencies: ["n1"], input: {}, required_evidence: 1 },
    ],
  },
  subtasks: [
    {
      node_id: "n1",
      title: "检索学术文献",
      status: "completed",
      retry_count: 0,
      output: null,
      error: null,
      started_at: "2026-11-24T01:00:00Z",
      completed_at: "2026-11-24T01:00:05Z",
    },
    {
      node_id: "n2",
      title: "撰写综述正文",
      status: "completed",
      retry_count: 0,
      output: null,
      error: null,
      started_at: "2026-11-24T01:00:05Z",
      completed_at: "2026-11-24T01:00:15Z",
    },
  ],
  artifacts: [],
  review_report: {
    final_markdown: "# 综述",
    bibliography: [],
    scores: {},
    issues: [],
    stats: {},
  },
  created_at: "2026-11-24T01:00:00Z",
  updated_at: "2026-11-24T01:00:15Z",
};

describe("TaskDetailView 规划 Tab 状态一致性（Issue #55）", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.mocked(taskApi.get).mockResolvedValue(COMPLETED_SNAPSHOT);
  });

  it("已完成任务进入规划 Tab 时隐藏确认按钮并同步真实步骤与 Completed 状态", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/tasks/:taskId",
          name: "task-detail",
          component: TaskDetailView,
          props: true,
        },
        {
          path: "/tasks/:taskId/screening",
          name: "task-screening",
          component: { template: "<div />" },
        },
      ],
    });
    await router.push({ name: "task-detail", params: { taskId: "task-done-1" }, query: { tab: "plan" } });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: {
          TaskRefreshPanel: true,
          AnnotationPanel: true,
          BeTimeline: true,
        },
      },
    });
    await flushPromises();

    // 不得再显示「确认规划」或「重新生成」按钮
    expect(wrapper.find('[data-test="plan-approve"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plan-regenerate"]').exists()).toBe(false);

    // BeAgentPlan 必须展示「已完成」与 2 个步骤，不再出现 Awaiting approval / No steps yet / 等待确认
    const agentPlan = wrapper.find('[data-test="agent-plan"]');
    expect(agentPlan.exists()).toBe(true);
    expect(agentPlan.find('[data-test="agent-plan-status"]').text()).toBe("已完成");
    expect(agentPlan.text()).toContain("检索学术文献");
    expect(agentPlan.text()).toContain("撰写综述正文");
    expect(agentPlan.text()).not.toContain("Awaiting approval");
    expect(agentPlan.text()).not.toContain("等待确认");
    expect(agentPlan.text()).not.toContain("No steps yet");
    expect(agentPlan.text()).not.toContain("暂无执行步骤");
    expect(agentPlan.text()).not.toContain("0/0 complete");
    expect(agentPlan.text()).not.toContain("已完成 0/0 步");

    // Issue #57：Tab 栏避免 -mb-px 触发纵向滚动箭头
    const tablist = wrapper.get('nav[role="tablist"]');
    expect(tablist.attributes("class")).toContain("overflow-y-hidden");
    expect(wrapper.get('[data-test="tab-plan"]').attributes("class")).not.toContain("-mb-px");
  });

  it("显示 WS 连接微指示器并在恢复后短暂提示", async () => {
    vi.useFakeTimers();
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({ name: "task-detail", params: { taskId: "task-done-1" }, query: { tab: "plan" } });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 正常 connected 时静默不渲染
    expect(wrapper.find('[data-test="ws-connection-indicator"]').exists()).toBe(false);

    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.connectionState = "reconnecting";
    await flushPromises();
    expect(wrapper.find('[data-test="ws-connection-indicator"]').text()).toContain("重连中");

    store.connectionState = "polling";
    await flushPromises();
    expect(wrapper.find('[data-test="ws-connection-indicator"]').text()).toContain("定时同步");

    store.connectionState = "connected";
    await flushPromises();
    expect(wrapper.find('[data-test="ws-connection-indicator"]').text()).toContain("已恢复");

    await vi.advanceTimersByTimeAsync(1600);
    await flushPromises();
    expect(wrapper.find('[data-test="ws-connection-indicator"]').exists()).toBe(false);
    vi.useRealTimers();
  });

  it("执行 Tab 展示轨迹瀑布图，禁用结果 Tab 时给出提示", async () => {
    vi.mocked(taskApi.get).mockResolvedValue({
      ...COMPLETED_SNAPSHOT,
      status: "running",
      review_report: null,
      error: null,
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "execution" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="trace-waterfall"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tab-result"]').attributes("title")).toContain("复盘后可用");
  });

  it("节点重试失败时不触发 refresh() 清空错误横幅，成功时刷新快照（C2）", async () => {
    const failedSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_human",
      review_report: null,
      error: null,
      subtasks: [
        COMPLETED_SNAPSHOT.subtasks[0],
        {
          ...COMPLETED_SNAPSHOT.subtasks[1],
          status: "failed",
          error: "节点检索超时",
        },
      ],
    };
    vi.mocked(taskApi.get).mockResolvedValue(failedSnapshot);
    vi.mocked(taskApi.control).mockRejectedValueOnce(new Error("当前状态不允许重试节点"));

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 展开失败节点行以展示行内「重试节点」按钮
    const stepButton = wrapper.findAll('[data-test="agent-plan"] button').find((b) =>
      b.text().includes("撰写综述正文"),
    );
    expect(stepButton).toBeDefined();
    await stepButton!.trigger("click");
    await flushPromises();

    // 失败场景：只应调用过 1 次初始 load，不能再调 refresh() 把错讯清空
    await wrapper.get('[data-test="agent-plan-retry"]').trigger("click");
    await flushPromises();

    expect(taskApi.get).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[data-test="plan-error"]').text()).toContain("当前状态不允许重试节点");

    // 成功场景：调用 control 成功后应刷新快照
    vi.mocked(taskApi.control).mockResolvedValueOnce({ ...failedSnapshot, status: "running" });
    await wrapper.get('[data-test="agent-plan-retry"]').trigger("click");
    await flushPromises();

    expect(taskApi.get).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="plan-error"]').exists()).toBe(false);
  });

  it("pending 期间禁用行内重试按钮且 handleControl 防重入不发出重复请求（C2）", async () => {
    const failedSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_human",
      review_report: null,
      error: null,
      subtasks: [
        COMPLETED_SNAPSHOT.subtasks[0],
        {
          ...COMPLETED_SNAPSHOT.subtasks[1],
          status: "failed",
          error: "节点检索超时",
        },
      ],
    };
    vi.mocked(taskApi.get).mockResolvedValue(failedSnapshot);

    let resolveControl!: (value: TaskSnapshot) => void;
    vi.mocked(taskApi.control).mockImplementationOnce(
      () =>
        new Promise<TaskSnapshot>((resolve) => {
          resolveControl = resolve;
        }),
    );

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    const stepButton = wrapper.findAll('[data-test="agent-plan"] button').find((b) =>
      b.text().includes("撰写综述正文"),
    );
    expect(stepButton).toBeDefined();
    await stepButton!.trigger("click");
    await flushPromises();

    const retryBtn = wrapper.get('[data-test="agent-plan-retry"]');
    await retryBtn.trigger("click");

    // 1. 首次请求飞行中：按钮必须处于 disabled 状态
    expect(retryBtn.attributes("disabled")).toBeDefined();
    expect(taskApi.control).toHaveBeenCalledTimes(1);

    // 2. 即使强行绕过按钮直接再触发 retry / command 事件，handleControl 也必须防重入拦截
    const BeAgentPlanComp = wrapper.findComponent({ name: "BeAgentPlan" });
    BeAgentPlanComp.vm.$emit("retry", "n2");
    await flushPromises();
    expect(taskApi.control).toHaveBeenCalledTimes(1);

    resolveControl({ ...failedSnapshot, status: "running" });
    await flushPromises();
    expect(taskApi.get).toHaveBeenCalledTimes(2);
  });

  it("任务处于 planning 阶段时提取最新 plan_progress 事件并透传给 PlanPanel 展示（Issue #69）", async () => {
    const planningSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      task_id: "task-planning-1",
      status: "planning",
      plan: null,
      subtasks: [],
      review_report: null,
      created_at: "2026-11-26T09:00:00Z",
      updated_at: "2026-11-26T09:00:05Z",
    };
    vi.mocked(taskApi.get).mockResolvedValue(planningSnapshot);
    sessionStartSpy.mockImplementationOnce(async (_taskId, _after, onEvent) => {
      onEvent({
        event_id: 1,
        task_id: "task-planning-1",
        event_type: "plan_progress",
        status: "planning",
        subtask_id: null,
        payload: {
          stage: "validating_contract",
          message: "正在校验研究问题数量与 DAG 依赖关系…",
        },
        occurred_at: "2026-11-26T09:00:08Z",
      });
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-planning-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-planning-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    const progress = wrapper.find('[data-test="plan-progress"]');
    expect(progress.exists()).toBe(true);
    expect(wrapper.find('[data-test="plan-progress-message"]').text()).toContain(
      "正在校验研究问题数量与 DAG 依赖关系",
    );
    expect(
      wrapper.get('[data-test="plan-progress-step-validating_contract"]').attributes("data-state"),
    ).toBe("active");
  });

  it("completed 但复盘尚未落库时结果 Tab 可用并显示加载占位（issue #77）", async () => {
    vi.mocked(taskApi.get).mockResolvedValue({
      ...COMPLETED_SNAPSHOT,
      status: "completed",
      review_report: null,
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "result" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    const resultTab = wrapper.get('[data-test="tab-result"]');
    expect(resultTab.attributes("disabled")).toBeUndefined();
    expect(resultTab.attributes("title")).toBeUndefined();
    expect(wrapper.find('[data-test="result-loading"]').exists()).toBe(true);
  });

  it("waiting_approval 但快照 plan 未到时显示加载占位而不是「暂无规划」（issue #77）", async () => {
    vi.mocked(taskApi.get).mockResolvedValue({
      ...COMPLETED_SNAPSHOT,
      status: "waiting_approval",
      plan: null,
      revision: 0,
      review_report: null,
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="plan-loading"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("暂无规划");
    expect(wrapper.find('[data-test="plan-approve"]').exists()).toBe(false);
  });

  it("批准规划后立刻重拉快照，避免步骤条/DAG 更新延迟（issue #77）", async () => {
    const waitingSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_approval",
      revision: 1,
      review_report: null,
    };
    vi.mocked(taskApi.get).mockResolvedValue(waitingSnapshot);
    vi.mocked(taskApi.approve).mockResolvedValue({
      ...waitingSnapshot,
      status: "running",
      revision: 2,
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();
    expect(taskApi.get).toHaveBeenCalledTimes(1);

    await wrapper.get('[data-test="plan-approve"]').trigger("click");
    await flushPromises();

    expect(taskApi.approve).toHaveBeenCalledTimes(1);
    expect(taskApi.get).toHaveBeenCalledTimes(2);
  });

  it("waiting_human 状态自动预选失败节点并在顶部提示条直显重试入口；首屏加载失败显示恢复卡片（Wave 1A）", async () => {
    const failedSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_human",
      review_report: null,
      waiting_reason: "撰写节点模型超时",
      error: null,
      subtasks: [
        COMPLETED_SNAPSHOT.subtasks[0],
        {
          ...COMPLETED_SNAPSHOT.subtasks[1],
          status: "failed",
          error: "节点检索超时",
        },
      ],
    };
    vi.mocked(taskApi.get)
      .mockRejectedValueOnce(new Error("网关 502"))
      .mockResolvedValueOnce(failedSnapshot);

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks", name: "tasks", component: { template: "<div />" } },
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 首屏失败时不显示伪 created 工具栏，显示恢复卡片并可点击重新加载
    expect(wrapper.find('[data-test="task-detail-load-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tab-plan"]').exists()).toBe(false);

    await wrapper.get('[data-test="task-detail-retry"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="task-detail-load-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="action-hint"]').text()).toContain("撰写综述正文");
    expect(wrapper.find('[data-test="hint-retry-node"]').exists()).toBe(true);
    // 自动预选失败节点后，工具栏上的「重试节点」立即可见
    expect(wrapper.find('[data-test="control-retry-node"]').exists()).toBe(true);
  });

  it("确认规划后自动切入 execution、运行完成提示条一键查看结果并注册上下文命令（Wave 2B）", async () => {
    vi.clearAllMocks();
    const waitingSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_approval",
      revision: 1,
      review_report: null,
    };
    const runningSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "running",
      revision: 2,
      review_report: null,
    };
    vi.mocked(taskApi.get)
      .mockResolvedValueOnce(waitingSnapshot)
      .mockResolvedValueOnce(runningSnapshot)
      .mockResolvedValueOnce(COMPLETED_SNAPSHOT);
    vi.mocked(taskApi.approve).mockResolvedValue(runningSnapshot);

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 确认规划后自动切往 execution 页签
    await wrapper.get('[data-test="plan-approve"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.tab).toBe("execution");

    // 模拟轮询/刷新跃迁到 completed：展示「综述已生成」提示条且可一键看结果
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    await store.load("task-done-1");
    await flushPromises();

    expect(wrapper.find('[data-test="task-completed-banner"]').exists()).toBe(true);
    await wrapper.get('[data-test="task-completed-goto-result"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.tab).toBe("result");

    // 上下文命令已注册到 useCommandRegistry，卸载后自动注销
    const { useRegisteredCommands } = await import("@/composables/useCommandRegistry");
    const registered = useRegisteredCommands();
    expect(registered.value.some((c) => c.id === "task-tab-execution")).toBe(true);
    wrapper.unmount();
    await flushPromises();
    expect(registered.value.some((c) => c.id === "task-tab-execution")).toBe(false);
  });

  it("Wave 4：检查器显示批注/PRISMA 计数与阶段主 CTA，Tablist 支持方向键切换，带要求重规划透传 instructions", async () => {
    vi.clearAllMocks();
    const waitingSnapshot: TaskSnapshot = {
      ...COMPLETED_SNAPSHOT,
      status: "waiting_approval",
      revision: 1,
      review_report: null,
    };
    vi.mocked(taskApi.get).mockResolvedValue(waitingSnapshot);
    vi.mocked(taskApi.control).mockResolvedValue({ ...waitingSnapshot, status: "planning", plan: null });
    vi.mocked(listAnnotations).mockResolvedValue([
      { annotation_id: "a1", task_id: "task-done-1", author_id: "u1", author_name: "导师", anchor_type: "task", anchor_key: null, content: "待改", resolved_at: null, created_at: "2026-12-01T00:00:00Z" },
      { annotation_id: "a2", task_id: "task-done-1", author_id: "u1", author_name: "导师", anchor_type: "task", anchor_key: null, content: "已改", resolved_at: "2026-12-01T01:00:00Z", created_at: "2026-12-01T00:00:00Z" },
    ] as never);
    vi.mocked(listScreeningRecords).mockResolvedValue([
      { record_id: "r1", current_verdict: null, current_stage: "title_abstract" },
      { record_id: "r2", current_verdict: "include", current_stage: "included" },
    ] as never);

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        { path: "/tasks/:taskId/screening", name: "task-screening", component: { template: "<div />" } },
      ],
    });
    await router.push({
      name: "task-detail",
      params: { taskId: "task-done-1" },
      query: { tab: "plan" },
    });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 1) 右侧检查器轻计数与主阶段 CTA
    expect(wrapper.get('[data-test="inspector-annotation-count"]').text()).toContain("1 待处理");
    expect(wrapper.get('[data-test="inspector-screening-count"]').text()).toContain("1/1");
    expect(wrapper.get('[data-test="inspector-stage-cta"]').text()).toContain("确认规划");

    // 2) Tablist ArrowRight 自动切到下一个可用页签（execution）
    await wrapper.get('nav[role="tablist"]').trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    expect(router.currentRoute.value.query.tab).toBe("execution");
    await wrapper.get('nav[role="tablist"]').trigger("keydown", { key: "Home" });
    await flushPromises();
    expect(router.currentRoute.value.query.tab).toBe("plan");

    // 3) 带要求重规划透传 instructions 给 backend control({ command: "replan", input: { instructions } })
    await wrapper.get('[data-test="plan-replan-custom-toggle"]').trigger("click");
    await wrapper.get('[data-test="plan-replan-instructions"]').setValue("补充近三年多模态综述对比");
    await wrapper.get('[data-test="plan-replan-custom-submit"]').trigger("click");
    await flushPromises();
    expect(taskApi.control).toHaveBeenCalledWith("task-done-1", {
      command: "replan",
      input: { instructions: "补充近三年多模态综述对比" },
    });
  });
});

describe("快照未就绪时不得伪造任务状态（Issue #190）", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("详情加载完成前不渲染「终止任务」，也不把状态显示成「已创建」", async () => {
    // 快照接口一直不返回：模拟慢网络/接口挂起，页面只剩「未就绪」状态。
    vi.mocked(taskApi.get).mockReturnValue(new Promise(() => undefined));

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks/:taskId", name: "task-detail", component: TaskDetailView, props: true },
        {
          path: "/tasks/:taskId/screening",
          name: "task-screening",
          component: { template: "<div />" },
        },
      ],
    });
    await router.push({ name: "task-detail", params: { taskId: "task-pending-1" } });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-pending-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    // 未知状态时给出任何「可执行控制」都是在赌：终止任务曾因此在已完成任务页闪现
    expect(wrapper.find('[data-test="control-cancel"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("终止任务");
    expect(wrapper.get('[data-test="toolbar-loading"]').text()).toContain("加载任务状态");
    // 侧栏徽标同样不能把未知状态画成「已创建」
    expect(wrapper.text()).not.toContain("已创建");
    expect(wrapper.text()).toContain("加载中");
  });
});

describe("TaskDetailView · Stage 5A 三舱布局与组件契约", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.mocked(taskApi.get).mockResolvedValue(COMPLETED_SNAPSHOT);
  });

  it("渲染多智能体实时进度条与 PRISMA 流向卡，且桌面结果页呈正文→PRISMA→证据导出三舱顺位", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/tasks/:taskId",
          name: "task-detail",
          component: TaskDetailView,
          props: true,
        },
        {
          path: "/tasks/:taskId/screening",
          name: "task-screening",
          component: { template: "<div />" },
        },
      ],
    });
    await router.push({ name: "task-detail", params: { taskId: "task-done-1" }, query: { tab: "result" } });
    await router.isReady();

    const wrapper = mount(TaskDetailView, {
      props: { taskId: "task-done-1" },
      global: {
        plugins: [router],
        stubs: { TaskRefreshPanel: true, AnnotationPanel: true, BeTimeline: true },
      },
    });
    await flushPromises();

    const progressStrip = wrapper.get('[data-test="agent-progress-strip"]');
    expect(progressStrip.text()).toContain("论点抽取");
    expect(progressStrip.text()).toContain("引文核验");
    expect(progressStrip.text()).toContain("偏倚与冲突检测");
    expect(progressStrip.text()).toContain("综述编织");

    const prismaCard = wrapper.get('[data-test="task-prisma-funnel"]');
    const openScreening = prismaCard.get('[data-test="open-screening"]');
    expect(openScreening.attributes("href")).toContain("/tasks/task-done-1/screening");

    const paperEl = wrapper.get('[data-test="result-paper"]').element;
    const prismaEl = prismaCard.element;
    const railEl = wrapper.get('[data-test="evidence-rail"]').element;
    expect(paperEl.compareDocumentPosition(prismaEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(prismaEl.compareDocumentPosition(railEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
