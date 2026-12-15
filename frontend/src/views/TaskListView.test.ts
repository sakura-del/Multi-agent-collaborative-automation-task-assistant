import { describe, expect, it, beforeEach, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";

import TaskListView from "@/views/TaskListView.vue";
import { getLibrarySummary } from "@/api/reference-library";
import type { TaskSummary } from "@/api/types";
import { saveTaskDraft, taskDraftStorageKey } from "@/lib/task-draft";

// 真实渲染 TaskCreateForm 时它会在 onMounted 拉「引用库可用篇数 / 引用样式 /
// 模型凭据」。单测里不能让它发真请求（happy-dom 会报 AsyncTaskManager 中止的
// 未处理拒绝）。
const getDraftSpy = vi.fn(async () => null as unknown);
const getTaskSpy = vi.fn(async (_taskId: string) => null as unknown);
const downloadArtifactSpy = vi.fn(async () => ({
  blob: new Blob(["docx"]),
  filename: "report.docx",
}));
vi.mock("@/api/tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tasks")>();
  return {
    ...actual,
    taskApi: {
      ...actual.taskApi,
      get: (taskId: string) => getTaskSpy(taskId),
      downloadArtifact: (...args: unknown[]) => downloadArtifactSpy(...(args as [])),
      getDraft: () => getDraftSpy(),
      saveDraft: vi.fn(async () => ({ payload: {}, revision: 1, updated_at: "" })),
      deleteDraft: vi.fn(async () => undefined),
    },
  };
});
vi.mock("@/api/intent", () => ({
  classifyIntent: vi.fn(async () => ({
    intent: "literature_review",
    topic: "",
    keywords: [],
    source: "fallback",
    workflow_preset: "literature_review",
  })),
}));
vi.mock("@/api/reference-library", () => ({
  getLibrarySummary: vi.fn(async () => ({ total: 0, usable_as_source: 0 })),
}));
vi.mock("@/api/citation-styles", () => ({
  listCitationStyles: vi.fn(async () => []),
}));
vi.mock("@/api/llm-credentials", () => ({
  listLLMCredentials: vi.fn(async () => []),
}));
vi.mock("@/api/billing", () => ({
  getBillingUsage: vi.fn(async () => null),
}));
vi.mock("@/api/data-source-credentials", () => ({
  listDataSourceCredentials: vi.fn(async () => []),
}));

/**
 * 任务列表页重设计（2026-10-23 第二阶段）。
 *
 * ## 为什么要重设计
 *
 * 实测：20 行里 19 行标题几乎一样，唯一区分是括号后缀，而它被排成普通正文
 * ——视觉上是一堵同质化的墙。更严重的是「进度」列：
 *
 * ```ts
 * failed: 100,      // 失败也显示 100% 满格蓝
 * completed: 100,   // 与完成视觉完全相同
 * ```
 *
 * `taskProgress()` 是从状态映射的百分比，不是真实进度 —— 这一列几乎不传递信息。
 *
 * ## 本文件锁什么
 *
 * 锁**信息架构与可操作性**，不锁版式细节：
 * 1. 标题拆成「主标题 + 次级标记」（括号后缀降级，不再与主题同权重）；
 * 2. 进度条移除（不再有说谎的百分比），改用状态图标区分终态；
 * 3. 有汇总统计（「待我确认」单独突出 —— 它是唯一需要用户行动的）；
 * 4. 有状态筛选与标题搜索；
 * 5. 保留全部既有测试契约（`data-test`）。
 */

const stub = { template: "<div />" };

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: stub },
      { path: "/tasks", name: "tasks", component: stub },
      { path: "/tasks/:taskId", name: "task-detail", component: stub },
    ],
  });
}

function task(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    task_id: "t1",
    title: "检索增强生成评估方法综述（Issue #6 复验 #3）",
    status: "completed",
    plan_version: 1,
    revision: 2,
    created_at: "2026-10-19T11:28:17Z",
    updated_at: "2026-10-19T11:28:17Z",
    ...overrides,
  } as TaskSummary;
}

async function mountWith(
  tasks: TaskSummary[],
  options?: {
    total?: number;
    page?: number;
    /** 用真实 TaskCreateForm（默认为 stub），用于验证「新建表单」相关接线。 */
    realForm?: boolean;
    documents?: Array<{ id: string; title: string }>;
    /** 注入登录用户（草稿按用户 id 隔离，自动展开要在挂载时就能读到 auth.user）。 */
    user?: { id: string } | null;
    /** 首轮请求挂起（验证加载期间不闪空态）。 */
    pendingLoad?: boolean;
    /** 自定义初始路由地址（含 query 参数）。 */
    routePath?: string;
  },
) {
  setActivePinia(createPinia());
  const router = makeRouter();
  await router.push(options?.routePath ?? "/tasks");
  await router.isReady();

  // 登录态：草稿命名空间与「有草稿 → 自动展开表单」都依赖 auth.user.id
  const { useAuthStore } = await import("@/stores/auth");
  const auth = useAuthStore();
  if (options?.user) {
    auth.user = options.user as never;
  }

  // 直接注入 store 状态，避免打网络。
  // `loadList` 必须 stub 掉：组件 `onMounted` 会调它，真跑会尝试连后端
  // （ECONNREFUSED 后把 items 清空，空态用例因此看不到 empty-state）。
  const { useTaskStore } = await import("@/stores/tasks");
  const { needsUserAction, isActive, isEnded } = await import("@/utils/task-status");
  const store = useTaskStore();
  store.items = tasks;
  store.listTotal = options?.total ?? tasks.length;
  store.listPage = options?.page ?? 1;
  // 统计现在来自服务端全量；测试直接注入等价结果，避免打网络
  store.counts = {
    all: tasks.length,
    needs_me: tasks.filter((item) => needsUserAction(item.status)).length,
    active: tasks.filter((item) => isActive(item.status)).length,
    done: tasks.filter((item) => item.status === "completed").length,
    ended: tasks.filter((item) => isEnded(item.status)).length,
  };
  store.loadList = async () => {};
  store.loadCounts = async () => {};
  store.listLoading = false;
  if (options?.pendingLoad) {
    store.loadList = () => new Promise<void>(() => {});
    store.loadCounts = () => new Promise<void>(() => {});
    store.listLoading = true;
  }

  // 新建表单接线（P2 回归）：真实表单需要知识库文档列表；直接注入状态，
  // 避免展开表单时发请求。默认仍 stub 掉 TaskCreateForm，保证既有用例零网络。
  const { useKnowledgeStore } = await import("@/stores/knowledge");
  const knowledge = useKnowledgeStore();
  knowledge.loadAll = async () => {};
  if (options?.realForm) {
    knowledge.documents = (options.documents ?? []) as never;
  }

  const wrapper = mount(TaskListView, {
    global: {
      plugins: [router],
      stubs: options?.realForm ? {} : { TaskCreateForm: true },
    },
  });
  // 等首轮加载的 loaded 标记落地，否则「空态」用例会看到骨架（issue #77）
  await flushPromises();
  return wrapper;
}

describe("标题拆分：主标题 + 次级标记", () => {
  it("把括号后缀拆到次级标记里，不与主题同量级", async () => {
    const wrapper = await mountWith([task()]);

    // 主标题只保留主题部分
    const main = wrapper.find('[data-test="task-title-main"]');
    expect(main.exists()).toBe(true);
    expect(main.text()).toContain("检索增强生成评估方法综述");
    expect(main.text()).not.toContain("Issue #6");

    // 后缀进次级标记（更小、更淡）
    const meta = wrapper.find('[data-test="task-title-meta"]');
    expect(meta.exists()).toBe(true);
    expect(meta.text()).toContain("Issue #6 复验 #3");
    expect(meta.classes().some((c) => c.includes("muted-foreground"))).toBe(true);
  });

  it("没有括号后缀时，次级标记不渲染（不留空占位）", async () => {
    const wrapper = await mountWith([task({ title: "P1D 配额验收任务 481869" })]);

    expect(wrapper.find('[data-test="task-title-main"]').text()).toBe("P1D 配额验收任务 481869");
    expect(wrapper.find('[data-test="task-title-meta"]').exists()).toBe(false);
  });

  it("嵌套括号也只拆最外层（不能把主题也切碎）", async () => {
    const wrapper = await mountWith([
      task({ title: "综述（第一轮（含附录））" }),
    ]);
    expect(wrapper.find('[data-test="task-title-main"]').text()).toBe("综述");
    expect(wrapper.find('[data-test="task-title-meta"]').text()).toContain("第一轮（含附录）");
  });
});

describe("进度列：不再有说谎的百分比进度条", () => {
  it("不再渲染 progressbar（旧实现失败状态也显示 100%）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "failed", title: "失败的（x）" }),
      task({ task_id: "b", status: "completed", title: "完成的（y）" }),
    ]);

    expect(wrapper.findAll('[role="progressbar"]')).toHaveLength(0);
  });

  it("失败与完成在视觉上可区分（终态用图标）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "failed", title: "失败的（x）" }),
      task({ task_id: "b", status: "completed", title: "完成的（y）" }),
    ]);

    const failedRow = wrapper.find('[data-test="task-row-a"]');
    const doneRow = wrapper.find('[data-test="task-row-b"]');

    // 两个终态都必须渲染状态图标，且不能是同一个图标
    const failedIcon = failedRow.find('[data-test="status-icon"]');
    const doneIcon = doneRow.find('[data-test="status-icon"]');
    expect(failedIcon.exists()).toBe(true);
    expect(doneIcon.exists()).toBe(true);
    expect(failedIcon.attributes("data-state")).toBe("failed");
    expect(doneIcon.attributes("data-state")).toBe("completed");
  });

  it("进行中才显示细进度条（此时百分比有意义）", async () => {
    const wrapper = await mountWith([task({ status: "running" })]);
    expect(wrapper.findAll('[role="progressbar"]')).toHaveLength(1);
  });

  it("终态同时显示形状图标与可见文字（2026-10-27 设计变更）", async () => {
    // 旧设计只显示绿色勾，扫读长列表时语义不够明确；新设计恢复可见文字。
    // 既有 E2E 仍按行文本含「已完成」定位，因此这一变更同时保留 E2E 契约。
    const wrapper = await mountWith([
      task({ task_id: "done", status: "completed", title: "完成的（x）" }),
      task({ task_id: "wait", status: "waiting_approval", title: "待确认的（y）" }),
    ]);

    const doneRow = wrapper.find('[data-test="task-row-done"]');
    const visibleLabel = doneRow.find('[data-test="terminal-status-label"]');
    expect(visibleLabel.exists()).toBe(true);
    expect(visibleLabel.classes()).not.toContain("sr-only");
    expect(visibleLabel.text()).toBe("已完成");
    expect(doneRow.find('[data-test="status-icon"]').attributes("data-state")).toBe("completed");

    // 非终态仍需可见的文字徽标（用户要看懂系统正在做什么）
    expect(wrapper.find('[data-test="task-row-wait"]').text()).toContain("待确认规划");
  });
});

describe("汇总统计", () => {
  it("待人工介入时明确等待判断，不误导为尚未开始", async () => {
    const wrapper = await mountWith([task({ task_id: "human", status: "waiting_human" })]);
    const action = wrapper.find('[data-test="attention-needs-me"]');

    // b629900 改版后文案为「N 项等待你的判断 / 筛选待办 →」，仍是「等你处理」而不是「未开始」
    expect(action.text()).toContain("等待你的判断");
    expect(action.text()).not.toContain("开始检索");
  });

  it("待办行动区只筛选需要我处理的任务", async () => {
    const wrapper = await mountWith([
      task({ task_id: "wait", status: "waiting_approval" }),
      task({ task_id: "done", status: "completed" }),
    ]);

    const action = wrapper.find('[data-test="attention-needs-me"]');
    expect(action.exists()).toBe(true);
    expect(action.text()).toContain("1");
    await action.trigger("click");

    expect(wrapper.find('[data-test="task-row-wait"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-done"]').exists()).toBe(false);
  });

  it("把「待我确认」单独统计（唯一需要用户行动的状态）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "waiting_approval" }),
      task({ task_id: "b", status: "waiting_human" }),
      task({ task_id: "c", status: "running" }),
      task({ task_id: "d", status: "completed" }),
    ]);

    const needsMe = wrapper.find('[data-test="stat-needs-me"]');
    expect(needsMe.exists()).toBe(true);
    expect(needsMe.text()).toContain("2");
  });

  it("展示进行中 / 已完成 / 全部三个计数", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "running" }),
      task({ task_id: "b", status: "planning" }),
      task({ task_id: "c", status: "completed" }),
    ]);

    expect(wrapper.find('[data-test="stat-active"]').text()).toContain("2");
    expect(wrapper.find('[data-test="stat-done"]').text()).toContain("1");
    expect(wrapper.find('[data-test="stat-total"]').text()).toContain("3");
  });

  it("统计为 0 时也显示（不能因空值隐藏卡片）", async () => {
    const wrapper = await mountWith([task({ status: "completed" })]);
    expect(wrapper.find('[data-test="stat-needs-me"]').text()).toContain("0");
  });
});

describe("筛选与搜索", () => {
  it("有「待我确认」快捷筛选，且只显示该状态", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "waiting_approval", title: "待确认的（x）" }),
      task({ task_id: "b", status: "completed", title: "完成的（y）" }),
    ]);

    const chip = wrapper.find('[data-test="filter-needs-me"]');
    expect(chip.exists()).toBe(true);
    await chip.trigger("click");

    expect(wrapper.find('[data-test="task-row-a"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-b"]').exists()).toBe(false);
  });

  it("搜索按标题过滤（含被拆到次级标记里的后缀）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", title: "综述甲（Issue #6）" }),
      task({ task_id: "b", title: "综述乙（Issue #7）" }),
    ]);

    vi.useFakeTimers();
    try {
      const input = wrapper.find('[data-test="task-search"]');
      expect(input.exists()).toBe(true);
      await input.setValue("Issue #7");

      // 防抖窗口内保持当前列表不突变；300ms 到期后应用过滤
      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();

      expect(wrapper.find('[data-test="task-row-a"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="task-row-b"]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("筛选后无结果时给出可读提示（不是空白表格）", async () => {
    const wrapper = await mountWith([task({ status: "completed" })]);
    await wrapper.find('[data-test="filter-needs-me"]').trigger("click");

    const empty = wrapper.find('[data-test="filtered-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("没有");
  });

  it("筛选/搜索无结果时顶部工具栏不被卸载，仍可切回全部（issue #77）", async () => {
    const wrapper = await mountWith([task({ status: "completed" })]);
    await wrapper.find('[data-test="filter-needs-me"]').trigger("click");

    expect(wrapper.find('[data-test="filtered-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-toolbar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-search"]').exists()).toBe(true);

    await wrapper.find('[data-test="reset-filters"]').trigger("click");
    expect(wrapper.find('[data-test="task-toolbar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="filter-all"]').attributes("aria-pressed")).toBe("true");
  });
});

describe("既有测试契约必须保留", () => {
  it("首轮加载未完成时显示骨架，不闪空态（issue #77）", async () => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/tasks", component: TaskListView }] });
    await router.push("/tasks");
    await router.isReady();

    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.items = [];
    store.listLoading = true;
    store.loadList = async () => {};
    store.loadCounts = async () => {};

    const wrapper = mount(TaskListView, {
      global: { plugins: [router], stubs: { TaskCreateForm: true } },
    });

    // 首帧：空态被 loaded 守卫拦住；骨架按既有 180ms 延迟展示（不闪烁但有占位）
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="task-toolbar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-search"]').exists()).toBe(true);

    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(wrapper.find('[data-test="task-list-skeleton"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(false);
    vi.useRealTimers();
  });

  it("保留 new-task / task-row-<id> / empty-state", async () => {
    const wrapper = await mountWith([task({ task_id: "keep-me" })]);

    expect(wrapper.find('[data-test="new-task"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-keep-me"]').exists()).toBe(true);
  });

  it("真正无任务时仍用 empty-state（区别于筛选无结果）", async () => {
    const wrapper = await mountWith([]);
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(true);
  });

  it("空任务列表也保留筛选工具栏与搜索入口（issue #77）", async () => {
    const wrapper = await mountWith([]);
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-toolbar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-search"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="filter-all"]').exists()).toBe(true);
  });

  it("整行可点击进入详情，且行内有具名的「打开」按钮", async () => {
    const wrapper = await mountWith([task({ task_id: "click-me" })]);
    const row = wrapper.find('[data-test="task-row-click-me"]');

    // 行本身可点击（cursor-pointer + @click）
    expect(row.classes()).toContain("cursor-pointer");

    // **关键**：必须有一个可访问名称是「打开」的按钮。
    // E2E（m2-result-preview / m2-all-preview）用
    // `getByRole("button", { name: "打开" })` 定位，这是既有契约。
    const openButton = row.find('button[aria-label="打开"]');
    expect(openButton.exists()).toBe(true);

    // 行本身**不能**是 role=button：否则同一行有两个 button 角色，
    // `getByRole` 会命中多个，E2E 报二义性（实测踩过）。
    expect(row.attributes("role")).not.toBe("button");
  });
});

describe("服务端分页", () => {
  it("总数超过一页时显示分页与真实总数", async () => {
    const wrapper = await mountWith([task()], { total: 61 });

    const summary = wrapper.find('[data-test="task-page-summary"]');
    expect(summary.exists()).toBe(true);
    // 必须是服务端总数，不能是当前页条数（1）
    expect(summary.text()).toContain("61");
    expect(summary.text()).toContain("第 1 / 4 页");
  });

  it("只有一页时不显示分页（避免 1/1 噪声）", async () => {
    const wrapper = await mountWith([task()], { total: 1 });
    expect(wrapper.find('[data-test="task-page-summary"]').exists()).toBe(false);
  });

  it("筛选/搜索无结果时隐藏旧页脚与分页（Issue #94 / #146）", async () => {
    const wrapper = await mountWith([task({ title: "文献综述" })], { total: 23, page: 1 });
    expect(wrapper.find('[data-test="task-page-summary"]').exists()).toBe(true);

    vi.useFakeTimers();
    try {
      const search = wrapper.find('[data-test="task-search"]');
      await search.setValue("zzz-no-match-xyz123");
      await nextTick();

      // 300ms 防抖窗口内不抢跑闪现假空态
      expect(wrapper.find('[data-test="filtered-empty"]').exists()).toBe(false);

      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();

      expect(wrapper.find('[data-test="filtered-empty"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="task-page-summary"]').exists()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("筛选切换加载中不闪现假空态，也不展示旧分页（Issue #94）", async () => {
    const wrapper = await mountWith([task({ status: "completed" })], { total: 45, page: 1 });
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.loadList = () => new Promise<void>(() => {});
    store.listLoading = true;

    await wrapper.find('[data-test="filter-needs-me"]').trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="filtered-empty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="task-page-summary"]').exists()).toBe(false);
  });

  it("已暂停任务归入「待我处理」，不再出现在「进行中」筛选（Issue #94）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "p1", status: "paused", title: "暂停任务" }),
      task({ task_id: "r1", status: "running", title: "运行中任务" }),
    ]);

    await wrapper.find('[data-test="filter-active"]').trigger("click");
    expect(wrapper.find('[data-test="task-row-r1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-p1"]').exists()).toBe(false);

    await wrapper.find('[data-test="filter-needs-me"]').trigger("click");
    expect(wrapper.find('[data-test="task-row-p1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-r1"]').exists()).toBe(false);
  });

  it("失败与取消归入「失败/取消」，全部等于各分组之和（Issue #188）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "f1", status: "failed", title: "失败任务" }),
      task({ task_id: "c1", status: "cancelled", title: "已取消任务" }),
      task({ task_id: "ok1", status: "completed", title: "完成任务" }),
    ]);

    // 统计口径：全部 == 待我处理 + 进行中 + 已完成 + 失败/取消
    expect(wrapper.find('[data-test="stat-total"]').text()).toContain("3");
    expect(wrapper.find('[data-test="stat-ended"]').text()).toContain("2");

    const chip = wrapper.find('[data-test="filter-ended"]');
    expect(chip.text()).toContain("失败/取消");
    // 每个数字怎么算出来的要能查到（悬停提示），否则用户只能猜差额
    expect(chip.attributes("title")).toContain("执行失败");

    await chip.trigger("click");
    expect(wrapper.find('[data-test="task-row-f1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-c1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-ok1"]').exists()).toBe(false);
  });

  it("第 2 页时隐藏「最近任务」时间线（那里只该放全局最新）", async () => {
    const wrapper = await mountWith(
      [
        task({ task_id: "old-1", created_at: "2026-01-01T00:00:00Z" }),
        task({ task_id: "old-2", created_at: "2026-01-02T00:00:00Z" }),
      ],
      { total: 40, page: 2 },
    );

    expect(wrapper.find('[data-test="be-timeline"]').exists()).toBe(false);
  });
});

describe("新建表单：指定知识库文档（Issue #35 验收发现的 P2）", () => {
  it("展开表单时把可用的知识库文档传给表单，用户可以直接勾选", async () => {
    // 回归点：TaskListView 曾漏传 `:documents`，而 TaskCreateForm 的字段集是
    // `v-if="props.documents.length"` → 生产上这一整块永远不渲染。
    const wrapper = await mountWith([task()], {
      realForm: true,
      documents: [{ id: "doc-1", title: "RAG 原文" }],
    });

    await wrapper.find('[data-test="new-task"]').trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="doc-doc-1"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("指定知识库文档（可选）");
    expect(wrapper.text()).toContain("RAG 原文");
  });

  it("知识库没有文档时不渲染空字段集", async () => {
    const wrapper = await mountWith([task()], { realForm: true, documents: [] });

    await wrapper.find('[data-test="new-task"]').trigger("click");
    await nextTick();

    expect(wrapper.text()).not.toContain("指定知识库文档（可选）");
  });
});

describe("M3 任务列表 UX 与动效收口", () => {
  it("使用「待我处理」筛选且移除顶部重复统计条", async () => {
    const wrapper = await mountWith([
      task({ task_id: "a", status: "waiting_approval" }),
      task({ task_id: "b", status: "completed" }),
    ]);

    expect(wrapper.find('[data-test="filter-needs-me"]').text()).toContain("待我处理");
    expect(wrapper.findAll('[data-test="stat-needs-me"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="stat-total"]')).toHaveLength(1);
  });

  it("待办为 0 时 attention-needs-me 仍保留「等待你的判断」语义锚点", async () => {
    const wrapper = await mountWith([task({ status: "completed" })]);
    const action = wrapper.find('[data-test="attention-needs-me"]');
    expect(action.exists()).toBe(true);
    expect(action.text()).toContain("等待你的判断");
  });

  it("筛选无结果时工具栏仍保持渲染（不消失）", async () => {
    const wrapper = await mountWith([task({ status: "completed" })]);
    await wrapper.find('[data-test="filter-needs-me"]').trigger("click");

    expect(wrapper.find('[data-test="filtered-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="filter-all"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-search"]').exists()).toBe(true);
  });

  it("切换到时间线视图且在第 1 页有任务时不重复渲染下方表格", async () => {
    const wrapper = await mountWith([
      task({ task_id: "t-1", status: "running" }),
      task({ task_id: "t-2", status: "completed" }),
    ]);

    await wrapper.find('[data-test="view-mode-timeline"]').trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="be-timeline"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="task-row-t-1"]').exists()).toBe(false);
    // 时间线进度条采用 scaleX 变换
    const progressEl = wrapper.find('[data-test="be-timeline"] [style*="scaleX"]');
    expect(progressEl.exists()).toBe(true);
  });

  it("加载超过 180ms 显示骨架屏且不闪现空态", async () => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    const router = makeRouter();
    await router.push("/tasks");
    await router.isReady();

    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.items = [];
    store.listLoading = true;
    store.loadList = async () => {};
    store.loadCounts = async () => {};

    const wrapper = mount(TaskListView, {
      global: { plugins: [router], stubs: { TaskCreateForm: true } },
    });

    // 0ms 时：不显示空态也不闪烁骨架屏
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="task-list-skeleton"]').exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(wrapper.find('[data-test="task-list-skeleton"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="empty-state"]').exists()).toBe(false);
    vi.useRealTimers();
  });

  it("展开新建表单提交失败时仅在表单内展示 1 个错误横幅，不与列表页顶部重复（C5）", async () => {
    const wrapper = await mountWith([task()], { realForm: true });
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.create = vi.fn().mockRejectedValue(new Error("配额已满，请升级套餐"));

    await wrapper.get('[data-test="new-task"]').trigger("click");
    await nextTick();

    await wrapper.get('[data-test="topic"]').setValue("去重错误横幅验证主题");
    await wrapper.get('[data-test="keyword-input"]').setValue("RAG");
    await wrapper.get('[data-test="keyword-add-btn"]').trigger("click");
    await wrapper.get('[data-test="submit"]').trigger("click");
    await flushPromises();
    await nextTick();

    const alerts = wrapper.findAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].attributes("data-test")).toBe("form-error");
    expect(alerts[0].text()).toContain("配额已满，请升级套餐");
  });

  it("新用户首次进入科研指挥台时展示免费额度胶囊，并支持一键运行示例任务（Stage 3）", async () => {
    localStorage.setItem("vp:welcome_banner", "1");
    const wrapper = await mountWith([]);
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    const createSpy = vi.fn().mockResolvedValue({ task_id: "demo-1", status: "planning" });
    store.create = createSpy;

    expect(wrapper.find('[data-test="hub-quota-capsule"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="run-demo-task"]').exists()).toBe(true);

    await wrapper.get('[data-test="run-demo-task"]').trigger("click");
    await flushPromises();

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        offline_dataset: true,
        is_demo: true,
        verify_references: false,
      }),
    );
    expect(localStorage.getItem("vp:welcome_banner")).toBeNull();
    localStorage.clear();
  });
});

// 草稿保留（2026-11-26 用户反馈）：从导入文献页回来 / 刷新后，
// 建任务页要自动展开并回填上次未提交的内容；提交成功后清草稿。
describe("任务创建草稿保留", () => {
  const draftUser = { id: "user-draft-tasklist" };

  function draftValues(overrides: Record<string, unknown> = {}) {
    return {
      workflowPreset: "literature_review",
      topic: "导入文献回来后应当自动恢复的综述草稿主题",
      draftText: "",
      seedDois: [],
      seedDraft: "",
      snowballDirection: "both",
      keywords: ["RAG"],
      keywordDraft: "",
      maxDocuments: 15,
      dateFrom: "",
      dateTo: "",
      language: "zh",
      citationStyle: "gbt7714",
      offlineDataset: false,
      useReferenceLibrary: false,
      verifyReferences: false,
      modelSource: "platform",
      selectedCredential: "",
      selectedDocuments: [],
      ...overrides,
    };
  }

  beforeEach(() => {
    localStorage.clear();
    getDraftSpy.mockReset();
    getDraftSpy.mockResolvedValue(null);
  });

  it("存在未提交草稿时自动展开表单并回填内容", async () => {
    saveTaskDraft(draftUser.id, draftValues() as never);

    const wrapper = await mountWith([task()], { realForm: true, user: draftUser });
    await flushPromises();

    expect(wrapper.find('[data-test="draft-restored"]').exists()).toBe(true);
    expect(
      (wrapper.find('[data-test="topic"]').element as HTMLInputElement).value,
    ).toBe("导入文献回来后应当自动恢复的综述草稿主题");
  });

  it("没有草稿时保持收起，不凭空展开表单", async () => {
    const wrapper = await mountWith([task()], { realForm: true, user: draftUser });
    await flushPromises();

    expect(wrapper.find('[data-test="topic"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="draft-restored"]').exists()).toBe(false);
  });

  it("创建成功后清除草稿，下次新建不再回填旧内容", async () => {
    saveTaskDraft(draftUser.id, draftValues() as never);
    const wrapper = await mountWith([task()], { realForm: true, user: draftUser });
    await flushPromises();

    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    store.create = vi.fn().mockResolvedValue({ task_id: "t-created" }) as never;

    await wrapper.get('[data-test="submit"]').trigger("click");
    await flushPromises();

    expect(store.create).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(taskDraftStorageKey(draftUser.id))).toBeNull();
  });

  it("本地无草稿但云端存在非空草稿时自动展开表单并恢复内容（Issue #68）", async () => {
    getDraftSpy.mockResolvedValue({
      payload: {
        workflow_preset: "literature_review",
        topic: "另一台设备填写并保存到云端的主题",
        keywords: ["CrossDevice"],
      },
      revision: 2,
      updated_at: "2026-11-26T09:20:00Z",
    });

    const wrapper = await mountWith([task()], { realForm: true, user: draftUser });
    await flushPromises();

    expect(wrapper.find('[data-test="draft-restored"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="draft-restored"]').text()).toContain("已恢复云端草稿");
    expect((wrapper.get('[data-test="topic"]').element as HTMLInputElement).value).toBe(
      "另一台设备填写并保存到云端的主题",
    );
  });

  it("携带 ?action=create&source=library&docIds=doc-a 进入时自动展开并带源勾选（Wave 2A）", async () => {
    vi.mocked(getLibrarySummary).mockResolvedValueOnce({ total: 3, usable_as_source: 3 });

    const wrapper = await mountWith([task()], {
      realForm: true,
      user: draftUser,
      documents: [
        { id: "doc-a", title: "参考论文 A" },
        { id: "doc-b", title: "参考论文 B" },
      ],
      routePath: "/tasks?action=create&source=library&docIds=doc-a",
    });
    await flushPromises();

    expect(wrapper.find('[data-test="topic"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="draft-restored"]').exists()).toBe(false);
    expect(
      (wrapper.get('[data-test="reference-library"]').element as HTMLInputElement).checked,
    ).toBe(true);
    expect((wrapper.get('[data-test="doc-doc-a"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    expect((wrapper.get('[data-test="doc-doc-b"]').element as HTMLInputElement).checked).toBe(
      false,
    );
    wrapper.unmount();
  });

  it("从 URL query 初始化恢复筛选/页码/关键词/视图并双向同步筛选变化（Wave 2B）", async () => {
    const router = makeRouter();
    await router.push("/tasks?filter=needs-me&page=2&q=RAG&view=timeline");
    await router.isReady();

    setActivePinia(createPinia());
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    const loadListSpy = vi.fn(async () => {});
    const loadCountsSpy = vi.fn(async () => {});
    store.loadList = loadListSpy;
    store.loadCounts = loadCountsSpy;

    const wrapper = mount(TaskListView, {
      global: { plugins: [router], stubs: { TaskCreateForm: true } },
    });
    await flushPromises();

    expect(loadListSpy).toHaveBeenCalledWith(2, { group: "needs_me", query: "RAG" });
    expect((wrapper.get('[data-test="task-search"]').element as HTMLInputElement).value).toBe("RAG");

    // 切换筛选条件应回写 URL query（去掉 defaults 后 filter=done，页码重置不带 page）
    await wrapper.get('[data-test="filter-done"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.filter).toBe("done");
    expect(router.currentRoute.value.query.page).toBeUndefined();
    wrapper.unmount();
  });
});

describe("Stage 3 科研指挥台与 2×2 Bento 卡片", () => {
  beforeEach(() => {
    getTaskSpy.mockReset();
    getTaskSpy.mockResolvedValue(null);
    downloadArtifactSpy.mockReset();
    downloadArtifactSpy.mockResolvedValue({
      blob: new Blob(["docx"]),
      filename: "report.docx",
    });
  });

  it("渲染 6 枚科研指挥台磁贴，点击「外文精译」唤起 ChatShell 会话而非新建任务", async () => {
    const wrapper = await mountWith([]);
    const { useTaskStore } = await import("@/stores/tasks");
    const { useChatStore } = await import("@/stores/chat");
    const store = useTaskStore();
    const chat = useChatStore();
    const createSpy = vi.fn();
    store.create = createSpy as never;
    const openShellSpy = vi.spyOn(chat, "openShell");

    expect(wrapper.findAll('[data-test^="hub-tile-"]')).toHaveLength(6);
    await wrapper.get('[data-test="hub-tile-paper_translation"]').trigger("click");
    await flushPromises();

    expect(openShellSpy).toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(chat.draft).toContain("高保真中文精译");
    wrapper.unmount();
  });

  it("在快捷输入框键入课题后点击「文献综述」磁贴直接发起创建请求", async () => {
    const wrapper = await mountWith([]);
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    const createSpy = vi.fn().mockResolvedValue({ task_id: "hub-created-1", status: "planning" });
    store.create = createSpy as never;

    await wrapper.get('[data-test="hub-quick-input"]').setValue("多模态 RAG 在临床诊断中的幻觉治理");
    await wrapper.get('[data-test="hub-tile-literature_review"]').trigger("click");
    await flushPromises();

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        workflow_preset: "literature_review",
        topic: "多模态 RAG 在临床诊断中的幻觉治理",
      }),
    );
    wrapper.unmount();
  });

  it("待确认卡片支持在列表页直接一键批准规划（携带真实 revision）", async () => {
    const wrapper = await mountWith([
      task({ task_id: "t-wait", status: "waiting_approval", revision: 4 }),
    ]);
    const { useTaskStore } = await import("@/stores/tasks");
    const store = useTaskStore();
    const approveSpy = vi.fn().mockResolvedValue({ task_id: "t-wait", status: "running", revision: 5 });
    store.approve = approveSpy as never;

    await wrapper.get('[data-test="quick-approve-t-wait"]').trigger("click");
    await flushPromises();

    expect(approveSpy).toHaveBeenCalledWith("t-wait", 4);
    wrapper.unmount();
  });

  it("已完成卡片水合快照后展示引文核验率、PRISMA 纳入数，并支持一键下载 .docx", async () => {
    getTaskSpy.mockResolvedValue({
      task_id: "t-done-snap",
      status: "completed",
      title: "临床 NLP 偏差基准综述",
      plan_version: 1,
      revision: 3,
      plan: null,
      subtasks: [],
      artifacts: [
        {
          artifact_id: "art-docx-1",
          kind: "docx",
          filename: "clinical-nlp.docx",
          download_name: "clinical-nlp.docx",
          size: 1024,
          sha256: "abc",
          created_at: "2026-12-10T00:00:00Z",
        },
      ],
      review_report: {
        final_markdown: "# Summary",
        bibliography: [{ title: "Ref 1" }, { title: "Ref 2" }, { title: "Ref 3" }],
        scores: {},
        issues: [],
        stats: {},
        claim_stats: { total: 20, supported: 19, supported_rate: 0.95 },
      },
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T01:00:00Z",
    });

    const createUrlOrig = URL.createObjectURL;
    const revokeUrlOrig = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-docx");
    URL.revokeObjectURL = vi.fn();

    try {
      const wrapper = await mountWith([
        task({ task_id: "t-done-snap", status: "completed", title: "临床 NLP 偏差基准综述" }),
      ]);
      await flushPromises();

      const card = wrapper.get('[data-test="task-row-t-done-snap"]');
      expect(card.text()).toContain("95% 引文已核验");
      expect(card.text()).toContain("PRISMA 纳入 3 篇");

      await wrapper.get('[data-test="quick-docx-t-done-snap"]').trigger("click");
      await flushPromises();

      expect(downloadArtifactSpy).toHaveBeenCalledWith("t-done-snap", "art-docx-1");
      wrapper.unmount();
    } finally {
      URL.createObjectURL = createUrlOrig;
      URL.revokeObjectURL = revokeUrlOrig;
    }
  });
});
