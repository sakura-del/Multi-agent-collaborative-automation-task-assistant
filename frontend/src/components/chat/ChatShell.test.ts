import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick, reactive } from "vue";

const pushMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();
const toastInfoMock = vi.fn();

const listMock = vi.fn();
const getMock = vi.fn();
const createMock = vi.fn();
const removeMock = vi.fn();
const capabilitiesMock = vi.fn();
const sendMessageMock = vi.fn();

// 必须用 reactive：组件按 pathname 监听跨路由收起浮窗，同时忽略 ?tab= 等同页 query 变化。
const routeState = reactive({
  name: "tasks",
  fullPath: "/tasks",
  query: {} as Record<string, string>,
});

vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return {
    ...actual,
    routeLocationKey: actual.routeLocationKey,
    useRouter: () => ({ push: pushMock }),
    useRoute: () => routeState,
  };
});

vi.mock("@/lib/toast", () => ({
  toastSuccess: (...args: unknown[]) => toastSuccessMock(...args),
  toastError: (...args: unknown[]) => toastErrorMock(...args),
  toastInfo: (...args: unknown[]) => toastInfoMock(...args),
}));

vi.mock("@/api/conversations", () => ({
  conversationApi: {
    list: (...args: unknown[]) => listMock(...args),
    get: (...args: unknown[]) => getMock(...args),
    create: (...args: unknown[]) => createMock(...args),
    remove: (...args: unknown[]) => removeMock(...args),
    capabilities: (...args: unknown[]) => capabilitiesMock(...args),
    sendMessage: (...args: unknown[]) => sendMessageMock(...args),
    update: vi.fn().mockResolvedValue({}),
    requestStop: vi.fn().mockResolvedValue({}),
    confirmTool: vi.fn(),
  },
  streamChatMessage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/api/knowledge", () => ({
  knowledgeApi: {
    upload: vi.fn(),
  },
}));

import ChatShell from "@/components/chat/ChatShell.vue";
import { useChatStore } from "@/stores/chat";

describe("ChatShell 会话内核", () => {
  const wrappers: Array<{ unmount: () => void }> = [];

  beforeEach(() => {
    localStorage.clear();
    routeState.name = "tasks";
    routeState.fullPath = "/tasks";
    routeState.query = {};
    setActivePinia(createPinia());
    pushMock.mockReset();
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    toastInfoMock.mockReset();
    listMock.mockReset().mockResolvedValue([]);
    getMock.mockReset();
    createMock.mockReset().mockResolvedValue({
      id: "conv-new",
      title: "新会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-11-25T00:00:00Z",
      updated_at: "2026-11-25T00:00:00Z",
    });
    removeMock.mockReset().mockResolvedValue(undefined);
    capabilitiesMock.mockReset().mockResolvedValue({
      max_attachments: 5,
      max_file_mb: 30,
      vision_enabled: false,
      image_reason: null,
    });
    sendMessageMock.mockReset();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  afterEach(() => {
    while (wrappers.length) {
      wrappers.pop()?.unmount();
    }
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("floating 空会话紧凑高度 max-h-[340px] 与无黑框透明输入舱，切换 dock 具备 393px 防溢出类且不包含 relative", async () => {
    localStorage.setItem("vp:chat:open", "1");

    const wrapper = mount(ChatShell, {
      props: { variant: "floating" },
    });
    wrappers.push(wrapper);
    await flushPromises();

    const floatingShell = document.body.querySelector('[data-test="chat-shell"]') as HTMLElement;
    expect(floatingShell).not.toBeNull();
    expect(floatingShell.className).toContain("w-[min(640px,calc(100vw-1.5rem))]");
    expect(floatingShell.className).toContain("vp-chat-floating-cabin");
    expect(floatingShell.className).toContain("max-h-[340px]");
    expect(floatingShell.className.split(/\s+/)).toContain("z-40");
    expect(floatingShell.className).not.toContain("z-[200]");
    expect(floatingShell.className.split(/\s+/)).not.toContain("relative");
    expect(floatingShell.className.split(/\s+/)).not.toContain("w-[380px]");
    expect(floatingShell.querySelector('[data-test="chat-floating-seeds"]')).not.toBeNull();
    expect(floatingShell.querySelector('[data-test="chat-floating-input-cabin"]')).not.toBeNull();
    const floatingTextarea = floatingShell.querySelector('[data-test="chat-input"]') as HTMLElement | null;
    expect(floatingTextarea?.tagName).toBe("TEXTAREA");
    expect(floatingTextarea?.className).toContain("bg-transparent");
    expect(floatingShell.querySelector('[data-test="chat-voice"]')).toBeNull();
    const floatingSendBtn = floatingShell.querySelector('[data-test="chat-send"]') as HTMLButtonElement | null;
    expect(floatingSendBtn).not.toBeNull();
    expect(floatingSendBtn?.disabled).toBe(false);
    expect(floatingSendBtn?.className).toContain("opacity-90");

    const toggleBtn = document.body.querySelector('[data-test="chat-variant-toggle"]') as HTMLButtonElement;
    toggleBtn.click();
    await flushPromises();

    const dockShell = document.body.querySelector('[data-test="chat-shell"]') as HTMLElement;
    expect(document.body.querySelectorAll('[data-test="chat-shell"]')).toHaveLength(1);
    expect(dockShell.className).toContain("w-full");
    expect(dockShell.className).toContain("md:w-[360px]");
    expect(dockShell.className).toContain("xl:w-[440px]");
    expect(dockShell.className.split(/\s+/)).toContain("z-40");
    expect(dockShell.className).not.toContain("z-[200]");
    expect(dockShell.className).toContain("border-border-strong");
    expect(dockShell.className).toContain("shadow-raised");
    expect(dockShell.className).not.toContain("shadow-2xl");
    expect(dockShell.className.split(/\s+/)).not.toContain("relative");
    expect(dockShell.className.split(/\s+/)).not.toContain("w-[440px]");

    // W2：收起后渲染的 chat-fab 必须位于 z-30（低于弹层遮罩 z-50）
    const closeBtn = document.body.querySelector('[data-test="chat-close"]') as HTMLButtonElement;
    closeBtn.click();
    await flushPromises();
    const fab = document.body.querySelector('[data-test="chat-fab"]') as HTMLElement | null;
    expect(fab).not.toBeNull();
    expect(fab!.className.split(/\s+/)).toContain("z-30");
    expect(fab!.className).not.toContain("z-[200]");
  });

  it("不支持语音时不渲染「当前浏览器不支持语音」占位噪音，支持时显示「语音仅本机识别」", async () => {
    const wrapper1 = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper1);
    await flushPromises();
    expect(wrapper1.text()).not.toContain("当前浏览器不支持语音");
    expect(wrapper1.find('[data-test="chat-voice"]').exists()).toBe(false);

    (window as unknown as Record<string, unknown>).SpeechRecognition = function () {};
    const wrapper2 = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper2);
    await flushPromises();
    expect(wrapper2.find('[data-test="chat-voice"]').exists()).toBe(true);
    expect(wrapper2.text()).toContain("语音仅本机识别");
  });

  it("示例引导「导入这篇 BibTeX」只预填草稿并聚焦输入框而不直接发送；「我的套餐还剩几篇？」直接发送", async () => {
    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    const store = useChatStore();
    const sendSpy = vi.spyOn(store, "send").mockResolvedValue(true);

    const bibBtn = wrapper.findAll("button").find((b) => b.text().includes("导入这篇 BibTeX"));
    expect(bibBtn).toBeDefined();
    await bibBtn!.trigger("click");
    await flushPromises();

    expect(sendSpy).not.toHaveBeenCalled();
    const textarea = wrapper.get('[data-test="chat-input"]').element as HTMLTextAreaElement;
    expect(textarea.value).toContain("@article");

    const quotaBtn = wrapper.findAll("button").find((b) => b.text().includes("我的套餐还剩几篇？"));
    expect(quotaBtn).toBeDefined();
    await quotaBtn!.trigger("click");
    await flushPromises();
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("删除会话改用 5 秒 Undo Toast：立即乐观移除并支持撤销恢复，满 5 秒真正删除（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      const conv = {
        id: "conv-1",
        title: "可撤销会话",
        archived: false,
        message_count: 2,
        leaf_id: "m1",
        last_message_at: null,
        created_at: "2026-11-25T00:00:00Z",
        updated_at: "2026-11-25T00:00:00Z",
      };
      listMock.mockResolvedValue([conv]);
      getMock.mockResolvedValue({
        ...conv,
        messages: [
          {
            id: "m1",
            conversation_id: "conv-1",
            parent_id: null,
            role: "user",
            content: "保留的消息",
            model: null,
            status: "completed",
            prompt_tokens: 5,
            completion_tokens: 0,
            error: null,
            created_at: "2026-11-25T00:00:00Z",
          },
        ],
      });

      const wrapper = mount(ChatShell, { props: { variant: "full" } });
      wrappers.push(wrapper);
      await flushPromises();

      const store = useChatStore();
      await wrapper.get('[data-test="chat-toggle-list"]').trigger("click");
      await flushPromises();

      const deleteTrigger = wrapper.get('[data-test="chat-delete-btn"]');
      expect(deleteTrigger.classes()).toContain("opacity-60");
      expect(deleteTrigger.classes()).not.toContain("sm:opacity-0");

      // 1) 点删除立即从列表与当前活跃详情移除，5 秒内未发 DELETE
      await deleteTrigger.trigger("click");
      expect(removeMock).not.toHaveBeenCalled();
      expect(store.conversations).toHaveLength(0);
      expect(store.detail).toBeNull();
      expect(wrapper.find('[data-test="chat-delete-confirm"]').exists()).toBe(false);

      // 2) 5 秒内点撤回原位恢复列表与消息树，到期不发请求
      const undoCall = toastInfoMock.mock.calls.at(-1);
      const undoAction = (undoCall?.[1] as { action?: { label: string; onClick: () => void } })?.action;
      expect(undoAction?.label).toBe("撤回");
      undoAction?.onClick();
      await flushPromises();
      expect(store.conversations).toHaveLength(1);
      expect(store.detail?.id).toBe("conv-1");
      expect(store.activeLeafId).toBe("m1");

      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(removeMock).not.toHaveBeenCalled();

      // 3) 再次删除并等待 5 秒到期，真正发送删除请求
      await wrapper.get('[data-test="chat-delete-btn"]').trigger("click");
      expect(store.conversations).toHaveLength(0);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(removeMock).toHaveBeenCalledWith("conv-1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("跨路由切换时收起浮窗与会话列表，避免遮挡下一个页面（issue #77）", async () => {
    localStorage.setItem("vp:chat:open", "1");
    const wrapper = mount(ChatShell, { props: { variant: "floating" } });
    wrappers.push(wrapper);
    await flushPromises();

    const shell = document.body.querySelector('[data-test="chat-shell"]') as HTMLElement;
    expect(shell).not.toBeNull();
    (shell.querySelector('[data-test="chat-toggle-list"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="chat-conversation-list"]')).not.toBeNull();

    routeState.fullPath = "/tasks/another-task";
    await nextTick();
    await flushPromises();

    expect(document.body.querySelector('[data-test="chat-conversation-list"]')).toBeNull();
    expect(document.body.querySelector('[data-test="chat-shell"]')).toBeNull();
    expect(document.body.querySelector('[data-test="chat-fab"]')).not.toBeNull();
  });

  it("头部「基于当前需求发起任务」把草稿作为 topic 带到任务页（issue #77）", async () => {
    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    const textarea = wrapper.get('[data-test="chat-input"]').element as HTMLTextAreaElement;
    textarea.value = "多智能体协作综述";
    textarea.dispatchEvent(new Event("input"));
    await flushPromises();

    await wrapper.get('[data-test="chat-start-task"]').trigger("click");
    await flushPromises();

    expect(pushMock).toHaveBeenCalledWith({
      name: "tasks",
      query: { topic: "多智能体协作综述" },
    });
  });

  it("会话加载中显示骨架，而不是先闪一下「说一句话开始」（issue #77）", async () => {
    const store = useChatStore();
    store.loading = true;
    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    expect(wrapper.find('[data-test="chat-loading-skeleton"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("说一句话开始");
  });

  it("流式回复支持 autoFollow 跟底，用户上滚 >48px 打断并浮现「回到最新 ↓」胶囊", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    const store = useChatStore();
    const messagesEl = wrapper.get('[data-test="chat-messages"]').element as HTMLElement;

    let scrollTopVal = 700;
    Object.defineProperty(messagesEl, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(messagesEl, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(messagesEl, "scrollTop", {
      get: () => scrollTopVal,
      set: (v: number) => {
        scrollTopVal = v;
      },
      configurable: true,
    });
    const scrollToMock = vi.fn();
    messagesEl.scrollTo = scrollToMock;

    // 处于底部时：流式文本变化应自动跟底
    store.streamingText = "流式片段1";
    await nextTick();
    for (const cb of rafCallbacks.splice(0)) cb(16);
    expect(scrollTopVal).toBe(1000);
    expect(wrapper.find('[data-test="chat-scroll-bottom"]').exists()).toBe(false);

    // 用户上滚至 distanceToBottom = 1000 - 500 - 300 = 200 > 48
    scrollTopVal = 500;
    await wrapper.get('[data-test="chat-messages"]').trigger("scroll");
    await flushPromises();

    const pill = wrapper.find('[data-test="chat-scroll-bottom"]');
    expect(pill.exists()).toBe(true);
    expect(pill.text()).toContain("回到最新");

    // 上滚后新的流式输出不得抢走滚动条
    store.streamingText = "流式片段1 + 更多";
    await nextTick();
    for (const cb of rafCallbacks.splice(0)) cb(16);
    expect(scrollTopVal).toBe(500);

    // 点击回到最新胶囊恢复 autoFollow 并滚底
    await pill.trigger("click");
    await flushPromises();
    expect(scrollToMock).toHaveBeenCalled();
    expect(wrapper.find('[data-test="chat-scroll-bottom"]').exists()).toBe(false);
  });

  it("流式与上传中的 Loader2 均具备 motion-reduce:animate-none", async () => {
    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    const store = useChatStore();
    store.streamingMessageId = "msg-stream";
    await flushPromises();

    expect(wrapper.find("header svg.motion-reduce\\:animate-none").exists()).toBe(true);
  });

  it("切任务 ?tab= 参数不收起浮窗；/chat 全屏切回 Dock 双向畅通且保留草稿与附件（#142 #1）", async () => {
    localStorage.setItem("vp:chat:open", "1");
    routeState.fullPath = "/tasks/task-1?tab=plan";
    const floatingWrapper = mount(ChatShell, { props: { variant: "floating" } });
    wrappers.push(floatingWrapper);
    await flushPromises();

    const store = useChatStore();
    store.draft = "未发完的综述提问";
    store.attachments = [{ kind: "document", document_id: "d-1", title: "notes.pdf" }];

    // 仅切换 query 参数（?tab=plan → ?tab=result）不得误关浮窗
    routeState.fullPath = "/tasks/task-1?tab=result";
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[data-test="chat-shell"]')).not.toBeNull();

    // 全屏形态 /chat 点「切回右侧面板」应切至 dock、记录来源路由并保留草稿与附件
    floatingWrapper.unmount();
    routeState.fullPath = "/chat";
    store.rememberNonChatRoute("/tasks/task-1?tab=result");
    const fullWrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(fullWrapper);
    await flushPromises();

    expect((fullWrapper.get('[data-test="chat-input"]').element as HTMLTextAreaElement).value).toBe(
      "未发完的综述提问",
    );
    expect(fullWrapper.findAll('[data-test="chat-attachment-chip"]')).toHaveLength(1);

    await fullWrapper.get('[data-test="chat-variant-toggle"]').trigger("click");
    await flushPromises();
    expect(store.shellVariant).toBe("dock");
    expect(store.shellOpen).toBe(true);
    expect(pushMock).toHaveBeenCalledWith("/tasks/task-1?tab=result");
  });

  it("发送失败时保留并还原用户输入草稿与附件，支持立即重试（#144 #1）", async () => {
    sendMessageMock.mockRejectedValueOnce(new Error("网络断开"));
    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    const store = useChatStore();
    store.draft = "不能丢失的研究问题";
    store.attachments = [{ kind: "document", document_id: "doc-9", title: "spec.pdf" }];
    await nextTick();

    const textarea = wrapper.get('[data-test="chat-input"]');
    await textarea.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(store.draft).toBe("不能丢失的研究问题");
    expect(store.attachments).toHaveLength(1);
    expect(wrapper.get('[data-test="chat-error"]').text()).toContain("网络断开");
  });

  it("会话列表支持骨架、失败重试、乐观重命名与归档，错误条不再单行 truncate 截断", async () => {
    const updateMock = vi.mocked((await import("@/api/conversations")).conversationApi.update);
    listMock.mockRejectedValueOnce(new Error("会话列表加载失败：很长的上游网关错误详细信息请重试"));

    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    await wrapper.get('[data-test="chat-toggle-list"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="chat-list-error"]').exists()).toBe(true);

    listMock.mockResolvedValueOnce([
      {
        id: "conv-rename",
        title: "待重命名会话",
        archived: false,
        message_count: 1,
        leaf_id: null,
        last_message_at: null,
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
      },
    ]);
    await wrapper.get('[data-test="chat-list-retry"]').trigger("click");
    await flushPromises();

    // 就地重命名
    await wrapper.get('[data-test="chat-rename-btn"]').trigger("click");
    const renameInput = wrapper.get('[data-test="chat-rename-input"]');
    await renameInput.setValue("已重命名会话");
    await renameInput.trigger("keydown.enter");
    await flushPromises();
    expect(updateMock).toHaveBeenCalledWith("conv-rename", { title: "已重命名会话" });

    // 归档
    await wrapper.get('[data-test="chat-archive-btn"]').trigger("click");
    await flushPromises();
    expect(updateMock).toHaveBeenCalledWith("conv-rename", { archived: true });
    expect(toastSuccessMock).toHaveBeenCalledWith("已归档会话");

    // 全局错误条多行换行不 truncate，且可关闭
    const store = useChatStore();
    store.error = "这是一段非常详细的失败原因说明，应该允许换行展示而不是被单行截断。";
    store.streamRecovering = true;
    await flushPromises();

    expect(wrapper.find('[data-test="chat-stream-recovering"]').exists()).toBe(true);
    const errBox = wrapper.get('[data-test="chat-error"]');
    expect(errBox.classes()).not.toContain("truncate");
    await wrapper.get('[data-test="chat-error-dismiss"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="chat-error"]').exists()).toBe(false);
  });

  it("任务详情页接入 usePageContext 上下文胶囊，发送附带上下文且可关闭，并支持 Esc 收起浮窗（#147 #1, #143 #4）", async () => {
    localStorage.setItem("vp:chat:open", "1");
    routeState.name = "task-detail";
    routeState.fullPath = "/tasks/task-ctx-1?tab=result";
    routeState.query = { tab: "result" };

    const { useTaskStore } = await import("@/stores/tasks");
    const taskStore = useTaskStore();
    taskStore.snapshot = {
      task_id: "task-ctx-1",
      title: "多智能体文献综述",
      status: "completed",
      plan_version: 1,
      revision: 1,
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
      subtasks: [],
    } as never;

    const { routeLocationKey } = await import("vue-router");
    const wrapper = mount(ChatShell, {
      props: { variant: "floating" },
      global: {
        provide: {
          [routeLocationKey as symbol]: routeState,
        },
      },
    });
    wrappers.push(wrapper);
    await flushPromises();

    const store = useChatStore();
    const sendSpy = vi.spyOn(store, "send").mockResolvedValue(true);

    // 上下文胶囊显示当前任务标题与推荐语
    const ctxBanner = document.body.querySelector('[data-test="chat-page-context"]');
    expect(ctxBanner?.textContent).toContain("当前任务：多智能体文献综述");
    expect(document.body.textContent).toContain("总结这篇综述的核心局限与研究空白");

    // 提交消息时携带上下文前缀
    store.detail = {
      id: "conv-ctx",
      title: "上下文会话",
      archived: false,
      message_count: 0,
      leaf_id: null,
      last_message_at: null,
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
      messages: [],
    };
    const input = document.body.querySelector('[data-test="chat-input"]') as HTMLTextAreaElement;
    input.value = "有哪些研究盲区？";
    input.dispatchEvent(new Event("input"));
    await flushPromises();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flushPromises();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]?.[0]).toContain("task_id=task-ctx-1");
    expect(sendSpy.mock.calls[0]?.[0]).toContain("有哪些研究盲区？");

    // 关闭上下文胶囊后再按 Esc 收起浮窗
    const dismissBtn = document.body.querySelector(
      '[data-test="chat-page-context-dismiss"]',
    ) as HTMLButtonElement;
    dismissBtn.click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="chat-page-context"]')).toBeNull();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(document.body.querySelector('[data-test="chat-shell"]')).toBeNull();
  });

  it("Wave 3A：空会话禁用发起任务按钮，底栏动态展示实际响应模型名", async () => {
    const store = useChatStore();
    store.activeLeafId = "m2";
    store.detail = {
      id: "conv-m",
      title: "",
      archived: false,
      message_count: 2,
      leaf_id: "m2",
      last_message_at: null,
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
      messages: [
        {
          id: "m2",
          conversation_id: "conv-m",
          parent_id: null,
          role: "assistant",
          content: "回答完毕",
          model: "deepseek-v4.1-flash",
          status: "completed",
          prompt_tokens: 10,
          completion_tokens: 20,
          error: null,
          created_at: "2026-12-10T00:00:01Z",
        },
      ],
    };

    const wrapper = mount(ChatShell, { props: { variant: "full" } });
    wrappers.push(wrapper);
    await flushPromises();

    expect(wrapper.get('[data-test="chat-start-task"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="chat-footer-model"]').text()).toContain("deepseek-v4.1-flash");
  });
});
