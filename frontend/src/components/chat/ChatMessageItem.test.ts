import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { routerKey } from "vue-router";

const { toastSuccessMock, renderMermaidBlocksMock } = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  renderMermaidBlocksMock: vi.fn(async () => undefined),
}));
vi.mock("@/lib/toast", () => ({
  toastSuccess: (...args: unknown[]) => toastSuccessMock(...args),
}));
vi.mock("@/utils/chat-markdown", async () => {
  const actual = await vi.importActual<typeof import("@/utils/chat-markdown")>(
    "@/utils/chat-markdown",
  );
  return {
    ...actual,
    renderMermaidBlocks: renderMermaidBlocksMock,
  };
});

import ChatMessageItem from "@/components/chat/ChatMessageItem.vue";
import type { ChatMessage } from "@/api/conversations";

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "msg-1",
    conversation_id: "conv-1",
    parent_id: null,
    role: "assistant",
    content: "这是测试响应正文",
    status: "completed",
    model: "deepseek-v4.1-flash",
    prompt_tokens: 0,
    completion_tokens: 0,
    created_at: "2026-11-25T00:00:00Z",
    attachments: [],
    tool_calls: [],
    pending_tool: null,
    error: null,
    ...overrides,
  };
}

describe("ChatMessageItem 单条消息", () => {
  afterEach(() => {
    toastSuccessMock.mockReset();
    renderMermaidBlocksMock.mockClear();
    vi.restoreAllMocks();
  });

  it("源码不含 <style> 标签，Markdown 保留 .chat-markdown 与 .chat-markdown--user 类", () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/ChatMessageItem.vue"),
      "utf-8",
    );
    expect(source).not.toContain("<style");

    const assistant = mount(ChatMessageItem, {
      props: { message: makeMessage({ role: "assistant", content: "## 标题\n正文" }) },
    });
    expect(assistant.get('[data-test="chat-body-assistant"]').classes()).toContain("chat-markdown");

    const user = mount(ChatMessageItem, {
      props: { message: makeMessage({ role: "user", content: "用户消息" }) },
    });
    const userBody = user.get('[data-test="chat-body-user"]');
    expect(userBody.classes()).toContain("chat-markdown");
    expect(userBody.classes()).toContain("chat-markdown--user");
  });

  it("使用语义化状态色 token 与减动效类（无裸 amber/emerald）", async () => {
    const interrupted = mount(ChatMessageItem, {
      props: { message: makeMessage({ status: "interrupted" }) },
    });
    expect(interrupted.html()).toContain("text-warning");
    expect(interrupted.html()).not.toContain("text-amber-600");

    const streaming = mount(ChatMessageItem, {
      props: {
        message: makeMessage({ status: "streaming" }),
        streamingText: "流式输出中",
      },
    });
    expect(streaming.get('[data-test="chat-streaming-cursor"]').classes()).toContain(
      "motion-reduce:animate-none",
    );

    const approval = mount(ChatMessageItem, {
      props: {
        message: makeMessage({
          status: "waiting_approval",
          tool_calls: [
            {
              id: "t1",
              name: "create_task",
              summary: "创建综述任务",
              status: "pending_approval",
              arguments: {},
              result_preview: null,
            },
          ],
          pending_tool: {
            id: "t1",
            name: "create_task",
            summary: "创建综述任务",
            arguments: {},
          },
        }),
      },
    });
    const timeline = approval.get('[data-test="chat-tool-timeline"]');
    expect(timeline.find("svg.motion-reduce\\:animate-none").exists()).toBe(true);
    expect(approval.html()).not.toContain("text-amber-600");
    expect(approval.html()).not.toContain("text-amber-700");
    await approval.get('[data-test="chat-tool-approve"]').trigger("click");
    expect(approval.emitted("confirmTool")?.[0]).toEqual(["msg-1", true]);
  });

  it("confirmingTool=true 时锁定确认/取消按钮并显示「正在执行 …」，不依赖 800ms 假定时器", () => {
    const wrapper = mount(ChatMessageItem, {
      props: {
        confirmingTool: true,
        message: makeMessage({
          status: "waiting_approval",
          pending_tool: {
            id: "t1",
            name: "create_task",
            summary: "创建综述任务",
            arguments: {},
          },
        }),
      },
    });
    const approve = wrapper.get('[data-test="chat-tool-approve"]');
    const reject = wrapper.get('[data-test="chat-tool-reject"]');
    expect(approve.attributes("disabled")).toBeDefined();
    expect(reject.attributes("disabled")).toBeDefined();
    expect(approve.text()).toContain("正在执行 创建综述任务…");
  });

  it("空正文 pending 展示「思考中…」，空正文 failed 展示可点击重试提示而非冷冰冰的「（空）」", async () => {
    const thinking = mount(ChatMessageItem, {
      props: { message: makeMessage({ content: "", status: "pending" }) },
    });
    expect(thinking.find('[data-test="chat-thinking-placeholder"]').exists()).toBe(true);
    expect(thinking.text()).toContain("思考中");

    const failed = mount(ChatMessageItem, {
      props: { message: makeMessage({ id: "msg-fail", content: "", status: "failed" }) },
    });
    expect(failed.find('[data-test="chat-empty-failed"]').exists()).toBe(true);
    expect(failed.text()).toContain("本次回复未完成");
    await failed.get('[data-test="chat-empty-retry"]').trigger("click");
    expect(failed.emitted("retry")?.[0]).toEqual(["msg-fail"]);
  });

  it("消息操作条触屏可达（opacity-75 + [@media(hover:hover)] 悬停显隐门控）", () => {
    const wrapper = mount(ChatMessageItem, {
      props: { message: makeMessage() },
    });
    const copyBtn = wrapper.get('[data-test="chat-copy"]');
    const toolbar = copyBtn.element.parentElement as HTMLElement;
    expect(toolbar.className).toContain("opacity-75");
    expect(toolbar.className).toContain("[@media(hover:hover)]:opacity-0");
    expect(toolbar.className).toContain("[@media(hover:hover)]:group-hover:opacity-100");
    expect(toolbar.className).toContain("[@media(hover:hover)]:group-focus-within:opacity-100");
  });

  it("复制消息调用 clipboard 与 toastSuccess('已复制')，失败时不误报成功", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const wrapper = mount(ChatMessageItem, {
      props: { message: makeMessage({ content: "待复制正文" }) },
    });

    await wrapper.get('[data-test="chat-copy"]').trigger("click");
    await flushPromises();
    expect(writeTextMock).toHaveBeenCalledWith("待复制正文");
    expect(toastSuccessMock).toHaveBeenCalledWith("已复制");

    toastSuccessMock.mockReset();
    writeTextMock.mockRejectedValueOnce(new Error("Clipboard denied"));
    await wrapper.get('[data-test="chat-copy"]').trigger("click");
    await flushPromises();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("异步 writeText 在组件卸载后 resolve 时不误弹 toast 且不泄漏定时器（探针 7B）", async () => {
    vi.useFakeTimers();
    let resolveCopy!: () => void;
    const writeTextMock = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const wrapper = mount(ChatMessageItem, {
      props: { message: makeMessage({ content: "待复制正文" }) },
    });

    await wrapper.get('[data-test="chat-copy"]').trigger("click");
    wrapper.unmount();
    resolveCopy();
    await flushPromises();

    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it("流式期间跳过 Mermaid 渲染，仅在流式结束且含围栏时触发一次并具备代次守卫（C6）", async () => {
    const mermaidText = "请看图：\n```mermaid\nflowchart TD\n  A-->B\n```";

    // 1. 普通非流式无 Mermaid 围栏：不触发 renderMermaidBlocks
    const plainWrapper = mount(ChatMessageItem, {
      props: { message: makeMessage({ content: "纯 Markdown 段落，没有图" }) },
    });
    await flushPromises();
    expect(renderMermaidBlocksMock).toHaveBeenCalledTimes(0);
    plainWrapper.unmount();

    // 2. 流式期间即使包含 ```mermaid 围栏也不调用 renderMermaidBlocks
    const streamWrapper = mount(ChatMessageItem, {
      props: {
        message: makeMessage({ status: "streaming", content: "" }),
        streamingText: "请看图：\n```mermaid\nflowchart TD\n",
      },
    });
    await flushPromises();
    await streamWrapper.setProps({ streamingText: mermaidText });
    await flushPromises();
    expect(renderMermaidBlocksMock).toHaveBeenCalledTimes(0);

    // 3. 流式结束（streamingText 置为 null，message.content 与末帧一致）必须触发 1 次
    await streamWrapper.setProps({
      message: makeMessage({ status: "completed", content: mermaidText }),
      streamingText: null,
    });
    await flushPromises();
    expect(renderMermaidBlocksMock).toHaveBeenCalledTimes(1);

    // 4. 同轮连续两次非流式变更：旧代次在 nextTick 后被守卫丢弃，仅触发最后一次
    renderMermaidBlocksMock.mockClear();
    void streamWrapper.setProps({
      message: makeMessage({ content: "```mermaid\ngraph LR\n  X-->Y\n```" }),
    });
    await streamWrapper.setProps({
      message: makeMessage({ content: "```mermaid\ngraph LR\n  Y-->Z\n```" }),
    });
    await flushPromises();
    expect(renderMermaidBlocksMock).toHaveBeenCalledTimes(1);
    expect(streamWrapper.text()).toContain("Y-->Z");
    streamWrapper.unmount();
  });

  it("编辑消息支持自动聚焦、Cmd/Ctrl+Enter 提交与 Esc 取消（#143 #4）", async () => {
    const wrapper = mount(ChatMessageItem, {
      attachTo: document.body,
      props: {
        editable: true,
        message: makeMessage({ id: "msg-u1", role: "user", content: "原始提问" }),
      },
    });
    await wrapper.get('[data-test="chat-edit"]').trigger("click");
    await nextTick();
    const textarea = wrapper.get('[data-test="chat-edit-input"]');
    expect(document.activeElement).toBe(textarea.element);

    // 按 Esc 取消编辑
    await textarea.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="chat-edit-input"]').exists()).toBe(false);

    // 重新进入编辑并按 Ctrl+Enter 提交
    await wrapper.get('[data-test="chat-edit"]').trigger("click");
    await nextTick();
    const textarea2 = wrapper.get('[data-test="chat-edit-input"]');
    await textarea2.setValue("修改后的提问");
    await textarea2.trigger("keydown", { key: "Enter", ctrlKey: true });
    expect(wrapper.emitted("editResend")?.[0]).toEqual(["msg-u1", "修改后的提问"]);
    wrapper.unmount();
  });

  it("工具执行成功后渲染直达 Action Card，点击跳转到任务详情或引用库（#148 #6）", async () => {
    const pushMock = vi.fn();
    const wrapper = mount(ChatMessageItem, {
      global: {
        provide: {
          [routerKey as symbol]: { push: pushMock },
        },
      },
      props: {
        message: makeMessage({
          tool_calls: [
            {
              id: "tc-1",
              name: "create_task",
              summary: "创建综述任务",
              status: "ok",
              arguments: {},
              result_preview: '{"task_id":"12345678-1234-1234-1234-123456789abc"}',
            },
            {
              id: "tc-2",
              name: "import_references",
              summary: "导入参考文献",
              status: "ok",
              arguments: {},
              result_preview: "已导入 2 条",
            },
          ],
        }),
      },
    });

    const actions = wrapper.findAll('[data-test="chat-tool-action"]');
    expect(actions).toHaveLength(2);
    expect(actions[0]?.text()).toContain("查看任务规划与进度");
    expect(actions[1]?.text()).toContain("前往引用库查看");

    await actions[0]!.trigger("click");
    expect(pushMock).toHaveBeenCalledWith("/tasks/12345678-1234-1234-1234-123456789abc");
    await actions[1]!.trigger("click");
    expect(pushMock).toHaveBeenCalledWith("/references/library");
  });

  it("Wave 3A：写操作确认卡展示结构化参数预览与影响提示", () => {
    const wrapper = mount(ChatMessageItem, {
      props: {
        message: makeMessage({
          status: "waiting_approval",
          pending_tool: {
            id: "tc-pending",
            name: "create_task",
            summary: "创建新的学术文献综述任务",
            arguments: { topic: "RAG 幻觉治理", max_documents: 30 },
          },
        }),
      },
    });

    expect(wrapper.get('[data-test="chat-tool-args"]').text()).toContain("RAG 幻觉治理");
    expect(wrapper.get('[data-test="chat-tool-args"]').text()).toContain("30");
    expect(wrapper.get('[data-test="chat-tool-consequence"]').text()).toContain("消耗对应模型额度");
  });
});
