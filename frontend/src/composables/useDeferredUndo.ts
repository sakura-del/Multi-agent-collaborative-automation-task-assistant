import { getCurrentInstance, onBeforeUnmount, onScopeDispose } from "vue";

export interface DeferredUndoOptions {
  /** 用于同目标去重的唯一键。 */
  key: string;
  /** 延迟提交毫秒数，默认 5000ms。 */
  delayMs?: number;
  /** 倒计时结束或页面离开前真正执行提交的函数。 */
  commit: () => Promise<void> | void;
  /** 用户在倒计时内撤回时的恢复回调。 */
  onUndo: () => void;
  /** 提交失败时的兜底错误回调（通常用于恢复列表并提示错误）。 */
  onCommitError?: (error: unknown) => void;
}

export interface DeferredUndoHandle {
  /** 在延迟提交触发前撤回；成功撤回返回 true，已提交则返回 false。 */
  undo: () => boolean;
  /** 立即触发该条目的真实提交。 */
  flushNow: () => Promise<void>;
}

interface PendingEntry {
  timer: ReturnType<typeof setTimeout>;
  commit: () => Promise<void> | void;
  onUndo: () => void;
  onCommitError?: (error: unknown) => void;
}

/**
 * 延迟提交与 5 秒可撤回控制器（Undo over Confirmation）：
 * - 先在前端乐观移除目标，等待 delayMs（默认 5000ms）再真正发 DELETE；
 * - 倒计时内点击撤回会取消定时器并调用 onUndo 原位恢复，不发破坏性请求；
 * - 组件卸载或浏览器 beforeunload 时自动 flushAll，避免尚未落库的删除静默丢失。
 */
export function useDeferredUndo() {
  const pending = new Map<string, PendingEntry>();

  async function executeCommit(key: string): Promise<void> {
    const entry = pending.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(key);
    try {
      await entry.commit();
    } catch (error) {
      entry.onCommitError?.(error);
    }
  }

  /** 调度一条可撤回的延迟提交任务。 */
  function schedule(options: DeferredUndoOptions): DeferredUndoHandle {
    const { key, delayMs = 5000, commit, onUndo, onCommitError } = options;
    cancel(key);

    const timer = setTimeout(() => {
      void executeCommit(key);
    }, delayMs);

    pending.set(key, { timer, commit, onUndo, onCommitError });

    return {
      undo: () => {
        const entry = pending.get(key);
        if (!entry) return false;
        clearTimeout(entry.timer);
        pending.delete(key);
        entry.onUndo();
        return true;
      },
      flushNow: () => executeCommit(key),
    };
  }

  /** 静默取消指定 key 的挂起任务并清理定时器。 */
  function cancel(key: string): void {
    const entry = pending.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(key);
  }

  /** 立即冲刷所有挂起的延迟提交（用于卸载或页面关闭前保底落库）。 */
  function flushAll(): void {
    const keys = Array.from(pending.keys());
    for (const key of keys) {
      void executeCommit(key);
    }
  }

  /** 检查指定 key 或全局是否存在待提交任务。 */
  function hasPending(key?: string): boolean {
    if (key !== undefined) {
      return pending.has(key);
    }
    return pending.size > 0;
  }

  const onBeforeUnload = () => {
    flushAll();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", onBeforeUnload);
  }

  const cleanup = () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", onBeforeUnload);
    }
    flushAll();
  };

  if (getCurrentInstance()) {
    onBeforeUnmount(cleanup);
  } else {
    onScopeDispose(cleanup);
  }

  return {
    schedule,
    cancel,
    flushAll,
    hasPending,
  };
}
