import { onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from "vue";

import { taskApi } from "@/api/tasks";
import type { TaskSnapshot, TaskSummary } from "@/api/types";
import { isActive, needsUserAction } from "@/utils/task-status";

const MAX_HYDRATED_CARDS = 10;
const MAX_CONCURRENCY = 4;
const ACTIVE_POLL_INTERVAL_MS = 8000;

interface CacheEntry {
  key: string;
  snapshot: TaskSnapshot;
}

function buildCacheKey(task: TaskSummary): string {
  return `${task.task_id}:${task.revision}:${task.status}:${task.updated_at ?? ""}`;
}

function priorityScore(task: TaskSummary): number {
  if (isActive(task.status)) return 0;
  if (needsUserAction(task.status)) return 1;
  if (task.status === "completed") return 2;
  return 3;
}

/**
 * 科研指挥台 Bento 卡片快照受控并发水合器（Stage 3）。
 *
 * - 仅针对当前可见列表按优先级（进行中 > 待我处理 > 已完成 > 其它）水合最多 10 张卡片；
 * - 并发上限锁定为 4，避免一页 20 个任务同时并发请求导致后端或浏览器队列拥塞；
 * - 对进行中任务在页面可见时每 8s 静默轮询刷新子任务进度；单卡失败静默降级。
 */
export function useTaskCardSnapshots(
  visibleTasks: Ref<TaskSummary[]> | ComputedRef<TaskSummary[]>,
) {
  const snapshots = ref<Record<string, TaskSnapshot>>({});
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Set<string>();
  let disposed = false;
  let pollTimer: number | null = null;

  async function fetchOne(task: TaskSummary, force = false): Promise<void> {
    if (disposed) return;
    const key = buildCacheKey(task);
    const cached = cache.get(task.task_id);
    if (!force && cached && cached.key === key) {
      if (!snapshots.value[task.task_id]) {
        snapshots.value = { ...snapshots.value, [task.task_id]: cached.snapshot };
      }
      return;
    }
    if (inFlight.has(task.task_id)) return;
    inFlight.add(task.task_id);
    try {
      const snap = await taskApi.get(task.task_id);
      if (disposed || !snap) return;
      cache.set(task.task_id, { key, snapshot: snap });
      snapshots.value = { ...snapshots.value, [task.task_id]: snap };
    } catch {
      // 单卡快照拉取失败静默降级，卡片保留列表摘要信息
    } finally {
      inFlight.delete(task.task_id);
    }
  }

  async function hydrateBatch(tasks: TaskSummary[], forceActiveOnly = false): Promise<void> {
    if (disposed || tasks.length === 0) return;

    const prioritized = [...tasks]
      .sort((a, b) => priorityScore(a) - priorityScore(b))
      .slice(0, MAX_HYDRATED_CARDS);

    const queue = forceActiveOnly
      ? prioritized.filter((t) => isActive(t.status))
      : prioritized.filter((t) => {
          const cached = cache.get(t.task_id);
          return !cached || cached.key !== buildCacheKey(t);
        });

    if (queue.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(MAX_CONCURRENCY, queue.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!disposed && cursor < queue.length) {
        const index = cursor;
        cursor += 1;
        const target = queue[index];
        if (target) {
          await fetchOne(target, forceActiveOnly);
        }
      }
    });
    await Promise.allSettled(workers);
  }

  function invalidateSnapshot(taskId: string): void {
    cache.delete(taskId);
    const target = visibleTasks.value.find((t) => t.task_id === taskId);
    if (target) {
      void fetchOne(target, true);
    }
  }

  function clearPollTimer(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPolling(): void {
    clearPollTimer();
    const hasActive = visibleTasks.value.some((t) => isActive(t.status));
    if (!hasActive || typeof window === "undefined") return;
    pollTimer = window.setInterval(() => {
      if (disposed || document.visibilityState !== "visible") return;
      void hydrateBatch(visibleTasks.value, true);
    }, ACTIVE_POLL_INTERVAL_MS);
  }

  watch(
    visibleTasks,
    (list) => {
      for (const task of list) {
        const cached = cache.get(task.task_id);
        if (cached && cached.key === buildCacheKey(task) && !snapshots.value[task.task_id]) {
          snapshots.value = { ...snapshots.value, [task.task_id]: cached.snapshot };
        }
      }
      void hydrateBatch(list, false);
      syncPolling();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    disposed = true;
    clearPollTimer();
  });

  return {
    snapshots,
    invalidateSnapshot,
  };
}
