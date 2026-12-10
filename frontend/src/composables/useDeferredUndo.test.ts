import { defineComponent } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import { useDeferredUndo } from "./useDeferredUndo";

function mountUndoHost() {
  let controller!: ReturnType<typeof useDeferredUndo>;
  const Host = defineComponent({
    setup() {
      controller = useDeferredUndo();
      return () => null;
    },
  });
  const wrapper = mount(Host);
  return { wrapper, controller };
}

describe("useDeferredUndo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("5 秒内不触发 commit；满 5 秒自动执行真实提交", async () => {
    const { wrapper, controller } = mountUndoHost();
    const commit = vi.fn().mockResolvedValue(undefined);
    const onUndo = vi.fn();

    controller.schedule({
      key: "item-1",
      commit,
      onUndo,
    });

    expect(controller.hasPending("item-1")).toBe(true);
    vi.advanceTimersByTime(4999);
    await flushPromises();
    expect(commit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await flushPromises();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
    expect(controller.hasPending("item-1")).toBe(false);
    wrapper.unmount();
  });

  it("5 秒内调用 undo() 立即恢复并取消 commit", async () => {
    const { wrapper, controller } = mountUndoHost();
    const commit = vi.fn().mockResolvedValue(undefined);
    const onUndo = vi.fn();

    const handle = controller.schedule({
      key: "item-1",
      commit,
      onUndo,
    });

    vi.advanceTimersByTime(2500);
    expect(handle.undo()).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(controller.hasPending("item-1")).toBe(false);

    // 二次撤回返回 false 且不会触发 commit
    expect(handle.undo()).toBe(false);
    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(commit).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("commit 抛错时触发 onCommitError 回调", async () => {
    const { wrapper, controller } = mountUndoHost();
    const commit = vi.fn().mockRejectedValue(new Error("网络断开"));
    const onUndo = vi.fn();
    const onCommitError = vi.fn();

    controller.schedule({
      key: "item-1",
      commit,
      onUndo,
      onCommitError,
    });

    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(onCommitError).toHaveBeenCalledTimes(1);
    expect((onCommitError.mock.calls[0]?.[0] as Error).message).toBe("网络断开");
    wrapper.unmount();
  });

  it("组件卸载或 beforeunload 时自动 flushAll 挂起提交", async () => {
    const { wrapper, controller } = mountUndoHost();
    const commitA = vi.fn().mockResolvedValue(undefined);
    const commitB = vi.fn().mockResolvedValue(undefined);

    controller.schedule({ key: "a", commit: commitA, onUndo: vi.fn() });
    controller.schedule({ key: "b", commit: commitB, onUndo: vi.fn() });
    expect(controller.hasPending()).toBe(true);

    wrapper.unmount();
    await flushPromises();
    expect(commitA).toHaveBeenCalledTimes(1);
    expect(commitB).toHaveBeenCalledTimes(1);
    expect(controller.hasPending()).toBe(false);
  });

  it("同一 key 重复调度会取消旧定时器，仅执行最后一次提交", async () => {
    const { wrapper, controller } = mountUndoHost();
    const firstCommit = vi.fn().mockResolvedValue(undefined);
    const secondCommit = vi.fn().mockResolvedValue(undefined);

    controller.schedule({ key: "same", commit: firstCommit, onUndo: vi.fn() });
    vi.advanceTimersByTime(3000);
    controller.schedule({ key: "same", commit: secondCommit, onUndo: vi.fn() });

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(firstCommit).not.toHaveBeenCalled();
    expect(secondCommit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(3000);
    await flushPromises();
    expect(firstCommit).not.toHaveBeenCalled();
    expect(secondCommit).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});
