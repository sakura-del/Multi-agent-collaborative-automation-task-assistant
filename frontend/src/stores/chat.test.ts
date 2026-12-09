import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const { toastErrorMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toastError: (...args: unknown[]) => toastErrorMock(...args),
}));

import { conversationApi, parseSseChunk, streamChatMessage } from "@/api/conversations";
import { useChatStore } from "@/stores/chat";

vi.mock("@/api/conversations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/conversations")>();
  return {
    ...actual,
    conversationApi: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      remove: vi.fn(),
      sendMessage: vi.fn(),
      confirmTool: vi.fn(),
      requestStop: vi.fn(),
      capabilities: vi.fn(),
    },
    streamChatMessage: vi.fn().mockResolvedValue(undefined),
  };
});

describe("chat store 并发发送防重（Issue #56）", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("sendMessage 在途期间连点两次只发出一次请求，且不重复追加消息", async () => {
    const store = useChatStore();
    store.detail = {
      id: "conv-1",
      title: "新会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-11-24T00:00:00Z",
      updated_at: "2026-11-24T00:00:00Z",
      messages: [],
    };

    let resolveSend!: (value: unknown) => void;
    vi.mocked(conversationApi.sendMessage).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }) as never,
    );

    const first = store.send("我的套餐还剩几篇？");
    const second = store.send("我的套餐还剩几篇？");

    expect(store.sending).toBe(true);
    expect(conversationApi.sendMessage).toHaveBeenCalledTimes(1);

    resolveSend({
      user_message: {
        id: "m-user-1",
        conversation_id: "conv-1",
        parent_id: null,
        role: "user",
        content: "我的套餐还剩几篇？",
        status: "completed",
        model: null,
        prompt_tokens: 0,
        completion_tokens: 0,
        error: null,
        created_at: "2026-11-24T00:00:01Z",
      },
      assistant_message: {
        id: "m-asst-1",
        conversation_id: "conv-1",
        parent_id: "m-user-1",
        role: "assistant",
        content: "你当前是免费版。",
        status: "pending",
        model: null,
        prompt_tokens: 0,
        completion_tokens: 0,
        error: null,
        created_at: "2026-11-24T00:00:01Z",
      },
    });

    await Promise.all([first, second]);

    expect(conversationApi.sendMessage).toHaveBeenCalledTimes(1);
    expect(streamChatMessage).toHaveBeenCalledTimes(1);
    expect(store.detail.messages).toHaveLength(2);
    expect(store.detail.message_count).toBe(2);
    expect(store.sending).toBe(false);
  });

  it("SSE 断连（network error）时自动回拉服务端已落库回复并清除错误（Issue #58）", async () => {
    const store = useChatStore();
    store.detail = {
      id: "conv-sse-1",
      title: "新会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-11-25T00:00:00Z",
      updated_at: "2026-11-25T00:00:00Z",
      messages: [],
    };

    const userMsg = {
      id: "m-user-sse",
      conversation_id: "conv-sse-1",
      parent_id: null,
      role: "user" as const,
      content: "请用一句话说明什么是 RAG",
      status: "completed" as const,
      model: null,
      prompt_tokens: 0,
      completion_tokens: 0,
      error: null,
      created_at: "2026-11-25T00:00:01Z",
    };
    const pendingAssistant = {
      id: "m-asst-sse",
      conversation_id: "conv-sse-1",
      parent_id: "m-user-sse",
      role: "assistant" as const,
      content: "",
      status: "pending" as const,
      model: null,
      prompt_tokens: 0,
      completion_tokens: 0,
      error: null,
      created_at: "2026-11-25T00:00:01Z",
    };

    vi.mocked(conversationApi.sendMessage).mockResolvedValueOnce({
      user_message: userMsg,
      assistant_message: pendingAssistant,
    });
    vi.mocked(streamChatMessage).mockRejectedValueOnce(new TypeError("network error"));
    vi.mocked(conversationApi.get).mockResolvedValueOnce({
      ...store.detail,
      message_count: 2,
      leaf_id: "m-asst-sse",
      messages: [
        userMsg,
        {
          ...pendingAssistant,
          status: "completed",
          content: "RAG 是检索增强生成，通过先检索外部知识再生成回答来提升准确性。",
        },
      ],
    });

    await store.send("请用一句话说明什么是 RAG");

    expect(conversationApi.get).toHaveBeenCalledWith("conv-sse-1");
    expect(store.error).toBeNull();
    const asst = store.detail.messages.find((item) => item.id === "m-asst-sse");
    expect(asst?.status).toBe("completed");
    expect(asst?.content).toContain("检索增强生成");
  });

  it("SSE 断连且服务端未产出正文时，状态记为 interrupted 并给出可读中文提示（Issue #58）", async () => {
    const store = useChatStore();
    store.detail = {
      id: "conv-sse-2",
      title: "新会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-11-25T00:00:00Z",
      updated_at: "2026-11-25T00:00:00Z",
      messages: [],
    };

    const userMsg = {
      id: "m-user-sse2",
      conversation_id: "conv-sse-2",
      parent_id: null,
      role: "user" as const,
      content: "你好",
      status: "completed" as const,
      model: null,
      prompt_tokens: 0,
      completion_tokens: 0,
      error: null,
      created_at: "2026-11-25T00:00:01Z",
    };
    const pendingAssistant = {
      id: "m-asst-sse2",
      conversation_id: "conv-sse-2",
      parent_id: "m-user-sse2",
      role: "assistant" as const,
      content: "",
      status: "pending" as const,
      model: null,
      prompt_tokens: 0,
      completion_tokens: 0,
      error: null,
      created_at: "2026-11-25T00:00:01Z",
    };

    vi.mocked(conversationApi.sendMessage).mockResolvedValueOnce({
      user_message: userMsg,
      assistant_message: pendingAssistant,
    });
    vi.mocked(streamChatMessage).mockRejectedValueOnce(new TypeError("network error"));
    vi.mocked(conversationApi.get).mockResolvedValue({
      ...store.detail,
      message_count: 2,
      leaf_id: "m-asst-sse2",
      messages: [
        userMsg,
        {
          ...pendingAssistant,
          status: "interrupted",
          content: "",
        },
      ],
    });

    await store.send("你好");

    const asst = store.detail.messages.find((item) => item.id === "m-asst-sse2");
    expect(asst?.status).toBe("interrupted");
    expect(store.error).toContain("流式连接中断");
  });

  it("parseSseChunk 兼容 CRLF（\\r\\n\\r\\n）分隔帧（Issue #58）", () => {
    const deltas: string[] = [];
    let doneCount = 0;
    const tail = parseSseChunk(
      'event: delta\r\ndata: {"text":"你好"}\r\n\r\nevent: done\r\ndata: {"message_id":"m1"}\r\n\r\n',
      {
        onDelta: (text) => deltas.push(text),
        onDone: () => {
          doneCount += 1;
        },
      },
      true,
    );
    expect(deltas).toEqual(["你好"]);
    expect(doneCount).toBe(1);
    expect(tail).toBe("");
  });
});

describe("chat store Wave 1B 乐观更新、竞态保护与流超时", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  function seedConversation(id = "conv-w1b") {
    const store = useChatStore();
    store.detail = {
      id,
      title: "初始会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-12-09T00:00:00Z",
      updated_at: "2026-12-09T00:00:00Z",
      messages: [],
    };
    return store;
  }

  it("send() 0ms 乐观插入用户与思考气泡；请求失败时精准回滚并恢复 activeLeafId", async () => {
    const store = seedConversation();
    store.activeLeafId = "prev-leaf";

    let rejectSend!: (err: Error) => void;
    vi.mocked(conversationApi.sendMessage).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSend = reject;
        }) as never,
    );

    const pendingPromise = store.send("乐观测试问题", undefined, [
      { kind: "document", document_id: "doc-1", title: "paper.pdf" },
    ]);

    // 同步阶段已立刻插入两条乐观消息
    expect(store.detail?.messages).toHaveLength(2);
    expect(store.detail?.messages[0]?.id).toMatch(/^optimistic-user-/);
    expect(store.detail?.messages[0]?.attachments).toHaveLength(1);
    expect(store.detail?.messages[1]?.id).toMatch(/^optimistic-assistant-/);
    expect(store.detail?.messages[1]?.status).toBe("pending");
    expect(store.activeLeafId).toBe(store.detail?.messages[1]?.id);

    rejectSend(new Error("服务暂时不可用"));
    const ok = await pendingPromise;

    expect(ok).toBe(false);
    expect(store.detail?.messages).toHaveLength(0);
    expect(store.activeLeafId).toBe("prev-leaf");
    expect(store.error).toContain("服务暂时不可用");
  });

  it("confirmTool 维护真实锁定态（长耗时防重）且捕获异常并提示而非抛出未捕获拒绝", async () => {
    const store = seedConversation();
    store.detail!.messages = [
      {
        id: "msg-approval",
        conversation_id: "conv-w1b",
        parent_id: null,
        role: "assistant",
        content: "",
        status: "waiting_approval",
        model: null,
        prompt_tokens: 0,
        completion_tokens: 0,
        error: null,
        created_at: "2026-12-09T00:00:00Z",
        tool_calls: [
          {
            id: "tc-1",
            name: "create_task",
            summary: "创建综述任务",
            status: "pending_approval",
            arguments: {},
            result_preview: null,
          },
        ],
        pending_tool: {
          id: "tc-1",
          name: "create_task",
          summary: "创建综述任务",
          arguments: {},
        },
      },
    ];

    let rejectConfirm!: (err: Error) => void;
    vi.mocked(conversationApi.confirmTool).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectConfirm = reject;
        }) as never,
    );

    const p1 = store.confirmTool("msg-approval", true);
    const p2 = store.confirmTool("msg-approval", true);
    expect(store.isConfirmingTool("msg-approval")).toBe(true);
    expect(conversationApi.confirmTool).toHaveBeenCalledTimes(1);

    rejectConfirm(new Error("写操作执行超时"));
    await Promise.all([p1, p2]);

    expect(store.isConfirmingTool("msg-approval")).toBe(false);
    expect(store.error).toContain("写操作执行超时");
    expect(toastErrorMock).toHaveBeenCalledWith("写操作执行超时");
  });

  it("create() 并发防重锁 + open() 竞态序号丢弃慢返回旧会话", async () => {
    const store = useChatStore();
    let resolveCreate!: (val: unknown) => void;
    vi.mocked(conversationApi.create).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }) as never,
    );

    const c1 = store.create("新1");
    const c2 = store.create("新2");
    expect(conversationApi.create).toHaveBeenCalledTimes(1);
    expect(await c2).toBeNull();
    resolveCreate({
      id: "conv-created",
      title: "新1",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-12-09T00:00:00Z",
      updated_at: "2026-12-09T00:00:00Z",
    });
    expect(await c1).toBe("conv-created");

    // 竞态打开：先点 conv-slow，后点 conv-fast，先返回的 conv-fast 后到达的 conv-slow 不得覆盖它
    let resolveSlow!: (val: unknown) => void;
    let resolveFast!: (val: unknown) => void;
    vi.mocked(conversationApi.get)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }) as never,
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFast = resolve;
          }) as never,
      );

    const slowOpen = store.open("conv-slow");
    const fastOpen = store.open("conv-fast");

    resolveFast({
      id: "conv-fast",
      title: "新会话 Fast",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-12-09T00:00:00Z",
      updated_at: "2026-12-09T00:00:00Z",
      messages: [],
    });
    await fastOpen;
    expect(store.detail?.id).toBe("conv-fast");

    resolveSlow({
      id: "conv-slow",
      title: "旧会话 Slow",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-12-09T00:00:00Z",
      updated_at: "2026-12-09T00:00:00Z",
      messages: [],
    });
    await slowOpen;
    expect(store.detail?.id).toBe("conv-fast");
  });

  it("rename / archive / switchBranch 支持乐观更新与失败回滚", async () => {
    const store = seedConversation("conv-1");
    store.detail!.title = "原标题";
    store.conversations = [
      {
        id: "conv-1",
        title: "原标题",
        archived: false,
        message_count: 2,
        leaf_id: "m-2",
        last_message_at: null,
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
      },
    ];
    store.detail!.messages = [
      {
        id: "m-1",
        conversation_id: "conv-1",
        parent_id: null,
        role: "user",
        content: "hi",
        status: "completed",
        model: null,
        prompt_tokens: 0,
        completion_tokens: 0,
        error: null,
        created_at: "2026-12-09T00:00:00Z",
      },
      {
        id: "m-2",
        conversation_id: "conv-1",
        parent_id: null,
        role: "user",
        content: "hi 2",
        status: "completed",
        model: null,
        prompt_tokens: 0,
        completion_tokens: 0,
        error: null,
        created_at: "2026-12-09T00:00:01Z",
      },
    ];
    store.activeLeafId = "m-1";

    // switchBranch 失败回滚
    vi.mocked(conversationApi.update).mockRejectedValueOnce(new Error("保存分支失败"));
    store.switchBranch("m-2");
    expect(store.activeLeafId).toBe("m-2");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.activeLeafId).toBe("m-1");

    // rename 乐观更新 + 失败回滚
    let rejectRename!: (err: Error) => void;
    vi.mocked(conversationApi.update).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRename = reject;
        }) as never,
    );
    const renameP = store.rename("conv-1", "新标题");
    expect(store.conversations[0]?.title).toBe("新标题");
    expect(store.detail?.title).toBe("新标题");
    rejectRename(new Error("重命名失败"));
    expect(await renameP).toBe(false);
    expect(store.conversations[0]?.title).toBe("原标题");
    expect(store.detail?.title).toBe("原标题");

    // archive 乐观移除 + 失败回滚
    let rejectArchive!: (err: Error) => void;
    vi.mocked(conversationApi.update).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectArchive = reject;
        }) as never,
    );
    const archiveP = store.archive("conv-1");
    expect(store.conversations).toHaveLength(0);
    expect(store.detail).toBeNull();
    rejectArchive(new Error("归档失败"));
    expect(await archiveP).toBe(false);
    expect(store.conversations).toHaveLength(1);
    expect(store.detail?.id).toBe("conv-1");
  });

  it("真实 streamChatMessage 空闲读超时触发 StreamIdleTimeoutError 并进入回拉恢复", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      const actual = await vi.importActual<typeof import("@/api/conversations")>(
        "@/api/conversations",
      );
      const cancelMock = vi.fn().mockResolvedValue(undefined);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        body: {
          getReader: () => ({
            read: () => new Promise(() => undefined),
            cancel: cancelMock,
          }),
        },
      } as never);

      const ctrl = new AbortController();
      const promise = actual.streamChatMessage(
        "conv-timeout",
        "msg-timeout",
        {},
        ctrl.signal,
        false,
        false,
        50,
      );
      const assertion = expect(promise).rejects.toThrow("流式连接长时间无响应");
      await vi.advanceTimersByTimeAsync(60);
      await assertion;
      expect(cancelMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });
});
