import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import { taskApi } from "@/api/tasks";
import type { TaskCreate, TaskEvent, TaskSnapshot, TaskSummary } from "@/api/types";
import { useTaskStore } from "@/stores/tasks";

vi.mock("@/api/tasks", () => ({
  taskApi: {
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    approve: vi.fn(),
    control: vi.fn(),
    events: vi.fn(),
    wsTicket: vi.fn(),
  },
}));

// 事件会话在 Task 5 单测里单独覆盖；此处只验证 store 的接线
const startSpy = vi.fn(
  async (
    _taskId: string,
    _after: number,
    _onEvent: (event: TaskEvent) => void,
    _handlers?: {
      onSnapshot?: (snapshot: unknown) => void;
      onConnectionChange?: (state: "connected" | "reconnecting" | "polling", attempt?: number) => void;
    }
  ) => undefined
);
const stopSpy = vi.fn();
vi.mock("@/services/task-events", () => ({
  createTaskEventSession: () => ({ start: startSpy, stop: stopSpy }),
}));

function snapshot(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    task_id: "task-1",
    status: "waiting_approval",
    title: "文献综述",
    plan_version: 1,
    revision: 3,
    plan: null,
    subtasks: [],
    artifacts: [],
    review_report: null,
    created_at: "2026-10-18T01:00:00Z",
    updated_at: "2026-10-18T01:00:00Z",
    ...overrides,
  };
}

function event(eventId: number, status: string): TaskEvent {
  return {
    event_id: eventId,
    task_id: "task-1",
    subtask_id: null,
    event_type: "subtask_state_transition",
    status,
    occurred_at: "2026-10-18T01:00:01Z",
    payload: {},
  };
}

describe("task store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces a stale snapshot on load", async () => {
    const store = useTaskStore();
    store.snapshot = snapshot({ status: "created", revision: 1 });
    vi.mocked(taskApi.get).mockResolvedValue(snapshot({ status: "running", revision: 5 }));

    await store.load("task-1");

    expect(store.snapshot?.status).toBe("running");
    expect(store.snapshot?.revision).toBe(5);
  });

  it("ignores an event whose event_id is not newer", async () => {
    const store = useTaskStore();
    store.snapshot = snapshot();
    store.applyEvent(event(7, "running"));
    const staleEvents = store.events.length;

    store.applyEvent(event(7, "failed"));
    store.applyEvent(event(3, "failed"));

    expect(store.lastEventId).toBe(7);
    expect(store.snapshot.status).toBe("running");
    expect(store.events).toHaveLength(staleEvents);
  });

  it("applies a newer event to status and lastEventId", () => {
    const store = useTaskStore();
    store.snapshot = snapshot({ status: "waiting_approval" });

    store.applyEvent(event(9, "running"));

    expect(store.lastEventId).toBe(9);
    expect(store.snapshot?.status).toBe("running");
    expect(store.events).toHaveLength(1);
  });

  it("does not overwrite task-level status with subtask validating events (Issue #59)", () => {
    const store = useTaskStore();
    store.snapshot = snapshot({
      status: "running",
      subtasks: [
        {
          node_id: "n1",
          title: "检索核心文献",
          status: "running",
          retry_count: 0,
          started_at: null,
          completed_at: null,
          error: null,
          output: null,
        },
      ],
    });

    store.applyEvent({
      ...event(12, "validating"),
      subtask_id: "sub-1",
      event_type: "subtask_status",
      payload: { node_id: "n1" },
    });

    // 任务级状态必须保持 running，不能闪烁成 validating；子任务自身状态同步为 validating
    expect(store.snapshot?.status).toBe("running");
    expect(store.snapshot?.subtasks[0]?.status).toBe("validating");
  });

  it("does not regress a completed snapshot when replaying historical events (Issue #55)", () => {
    const store = useTaskStore();
    vi.mocked(taskApi.get).mockReset();
    store.snapshot = snapshot({
      status: "completed",
      plan: {
        version: 1,
        topic: "已完成综述",
        research_questions: ["Q1"],
        search_queries: ["RAG"],
        acceptance_criteria: ["可追溯"],
        nodes: [],
      },
      review_report: {
        final_markdown: "# 综述",
        bibliography: [],
        scores: {},
        issues: [],
        stats: {},
      },
    });

    store.applyEvent({ ...event(1, "created"), event_type: "task_created" });
    store.applyEvent({ ...event(2, "waiting_approval"), event_type: "plan_ready" });
    store.applyEvent({ ...event(3, "running"), event_type: "subtask_started" });
    store.applyEvent({ ...event(4, "completed"), event_type: "task_completed" });

    expect(store.snapshot?.status).toBe("completed");
    expect(store.events).toHaveLength(4);
    expect(store.lastEventId).toBe(4);
    expect(taskApi.get).not.toHaveBeenCalled();
  });

  it("creates a task through the API adapter", async () => {
    const store = useTaskStore();
    vi.mocked(taskApi.create).mockResolvedValue({ task_id: "task-9", status: "created" });
    const payload: TaskCreate = { topic: "检索增强生成综述", keywords: ["RAG"] };

    const created = await store.create(payload);

    expect(taskApi.create).toHaveBeenCalledWith(payload);
    expect(created.task_id).toBe("task-9");
  });

  it("approves the plan with the current revision", async () => {
    const store = useTaskStore();
    store.snapshot = snapshot({ revision: 4 });
    vi.mocked(taskApi.approve).mockResolvedValue(snapshot({ status: "running", revision: 4 }));

    await store.approve("task-1");

    expect(taskApi.approve).toHaveBeenCalledWith("task-1", 4);
    expect(store.snapshot?.status).toBe("running");
  });

  it("starts the realtime session while watching and stops it on stopWatching", async () => {
    const store = useTaskStore();
    vi.mocked(taskApi.get).mockResolvedValue(snapshot());

    store.watch("task-1");
    await vi.advanceTimersByTimeAsync(0);

    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(startSpy.mock.calls[0][0]).toBe("task-1");
    expect(startSpy.mock.calls[0][1]).toBe(0); // 从 lastEventId 开始补拉
    expect(store.watching).toBe(true);

    // 会话回调把事件合并进 store
    const onEvent = startSpy.mock.calls[0][2];
    onEvent(event(11, "running"));
    expect(store.lastEventId).toBe(11);
    expect(store.events).toHaveLength(1);

    // onConnectionChange 透传至 store.connectionState，并在 stopWatching 重置
    const handlers = startSpy.mock.calls[0][3];
    expect(store.connectionState).toBe("connected");
    handlers?.onConnectionChange?.("reconnecting", 1);
    expect(store.connectionState).toBe("reconnecting");
    handlers?.onConnectionChange?.("polling");
    expect(store.connectionState).toBe("polling");
    handlers?.onConnectionChange?.("connected");
    expect(store.connectionState).toBe("connected");

    handlers?.onConnectionChange?.("polling");
    store.stopWatching();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(store.watching).toBe(false);
    expect(store.connectionState).toBe("connected");
  });

  it("sends control commands and stores the returned snapshot", async () => {
    const store = useTaskStore();
    store.snapshot = snapshot({ status: "running" });
    vi.mocked(taskApi.control).mockResolvedValue(snapshot({ status: "paused" }));

    await store.control("task-1", { command: "pause" });

    expect(taskApi.control).toHaveBeenCalledWith("task-1", { command: "pause" });
    expect(store.snapshot?.status).toBe("paused");
  });

  it("loads the task list", async () => {
    const store = useTaskStore();
    vi.mocked(taskApi.list).mockResolvedValue({
      items: [
        {
          task_id: "task-1",
          status: "completed",
          title: "文献综述",
          plan_version: 1,
          revision: 9,
          created_at: null,
          updated_at: null,
        },
      ],
      total: 41,
    });

    await store.loadList(3);

    // 分页参数必须真的发出去：第 3 页 = skip 40
    expect(taskApi.list).toHaveBeenCalledWith({
      skip: 40,
      limit: 20,
      status_group: "all",
      q: undefined,
    });
    expect(store.items).toHaveLength(1);
    expect(store.items[0].status).toBe("completed");
    // 总数来自服务端，不是本页条数——否则「全部任务」会显示 1
    expect(store.listTotal).toBe(41);
    expect(store.listPage).toBe(3);
  });

  it("快速切换筛选时丢弃先发后到的过期响应，且 listLoading 保持到最新请求完成（Issue #94）", async () => {
    const store = useTaskStore();
    let resolveFirst!: (value: { items: TaskSummary[]; total: number }) => void;
    let resolveSecond!: (value: { items: TaskSummary[]; total: number }) => void;

    vi.mocked(taskApi.list)
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r; }));

    const firstJob = store.loadList(1, { group: "needs_me", query: "" });
    const secondJob = store.loadList(1, { group: "done", query: "" });

    // 第二次请求先返回
    resolveSecond({
      items: [
        {
          task_id: "done-1",
          status: "completed",
          title: "已完成综述",
          plan_version: 1,
          revision: 1,
          created_at: null,
          updated_at: null,
        },
      ],
      total: 113,
    });
    await secondJob;

    expect(store.listGroup).toBe("done");
    expect(store.listTotal).toBe(113);
    expect(store.items.map((item) => item.task_id)).toEqual(["done-1"]);
    expect(store.listLoading).toBe(false);

    // 第一次请求后返回：不得覆盖最新结果
    resolveFirst({
      items: [
        {
          task_id: "stale-1",
          status: "waiting_approval",
          title: "过期待办",
          plan_version: 1,
          revision: 1,
          created_at: null,
          updated_at: null,
        },
      ],
      total: 23,
    });
    await firstJob;

    expect(store.listGroup).toBe("done");
    expect(store.listTotal).toBe(113);
    expect(store.items.map((item) => item.task_id)).toEqual(["done-1"]);
  });
});
