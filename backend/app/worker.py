"""独立任务 Worker（Issue #172）：从持久队列消费任务动作的进程。

## 它解决什么问题

Web 进程不再自己跑「规划 / 执行 / 刷新」这些几十秒到几分钟的长流程，而是把
动作写入 ``task_job`` 表；本进程用 ``TaskWorker`` 轮询认领并执行：

```
Web (uvicorn) ──enqueue──► task_job ──claim──► worker（本进程）──► TaskExecution
                                     ▲ 心跳/重试/取消标记
```

- **可独立扩缩容**：``docker compose up -d --scale worker=N`` 增加消费能力，
  Web 进程数不受影响；
- **重启不丢任务**：``queued`` 行在库里；运行中的行由心跳超时机制回收；
- **优雅停机**：SIGTERM 后不再认领新任务，运行中的任务取消并把行退回
  ``queued``（未超次数）或 ``failed``，下次启动继续。

## 用法

```bash
python -m app.worker --concurrency 2            # 常驻
python -m app.worker --once                     # 跑完当前队列即退出（E2E/冒烟）
python -m app.worker --healthcheck              # 健康检查（容器 HEALTHCHECK 用）
```

环境变量沿用 ``QUEUE__*``（见 ``QueueConfig``）；``--concurrency`` 覆盖并发数。
"""

from __future__ import annotations

import argparse
import asyncio
import os
import signal
import socket
import sys
import time
from pathlib import Path
from typing import Any
from uuid import UUID

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.db.models.task_job import TASK_JOB_ACTIONS
from app.orchestration.queue import ClaimedJob, TaskQueue, worker_sleep

logger = get_logger(__name__)

#: 健康检查文件：worker 主循环每次 tick 刷新其 mtime（容器 HEALTHCHECK 读它）。
HEALTH_FILE = Path(os.environ.get("WORKER_HEALTH_FILE", "/tmp/veripaper-worker.healthy"))


async def _run_action(execution: Any, job: ClaimedJob) -> Any:
    """把队列行映射到 ``TaskExecution`` 的私有入口。

    只允许白名单动作，防止历史脏行诱导调用任意方法（队列表若被手工写脏，
    也只能落在这四个既有入口上）。
    """
    action = job.action
    if action not in TASK_JOB_ACTIONS:
        raise ValueError(f"未知任务动作：{action!r}")
    payload = job.payload or {}
    if action == "plan":
        base_version = int(payload.get("base_version") or 0)
        return await execution._plan(job.task_id, base_version=base_version)
    if action == "execute":
        return await execution._execute(job.task_id)
    if action == "verify_citations":
        return await execution._run_verify_citations(job.task_id)
    if action == "refresh":
        raw_refresh_id = payload.get("refresh_id")
        if not raw_refresh_id:
            raise ValueError("refresh 动作缺少 refresh_id")
        return await execution._refresh(UUID(str(raw_refresh_id)))
    raise ValueError(f"未知任务动作：{action!r}")  # pragma: no cover


async def build_worker_runtime(queue: TaskQueue) -> tuple[Any, Any]:
    """构建 worker 侧运行时（与 Web 相同的容器/执行服务，但不含 HTTP）。

    与 ``app.main.lifespan`` 的差异：不注册路由、不启动定时重跑调度器
    （排期由 Web 进程持有即可；worker 只消费动作）。
    """
    from app.api.v1.endpoints.tasks import build_quota_service
    from app.db.session import AsyncSessionLocal
    from app.knowledge.services.document_service import KnowledgeDocumentService
    from app.knowledge.services.factory import (
        get_index_manager,
        get_kb,
        get_storage,
        init_kb,
    )
    from app.knowledge.services.search_provider import KnowledgeSearchProvider
    from app.orchestration.runtime import RuntimeContainer
    from app.orchestration.services.task_execution import TaskExecution

    init_kb()
    try:
        async with AsyncSessionLocal() as session:
            service = KnowledgeDocumentService(
                session,
                storage=get_storage(),
                index_manager=get_index_manager(),
                kb=get_kb(),
            )
            await service.rebuild_bm25()
    except Exception as exc:  # 首次启动表未建 / 库为空时不阻塞 worker
        logger.warning("worker_bm25_rebuild_skipped", error=str(exc))

    from app.main import _restore_custom_styles
    from app.tools.csl.styles import StyleRegistry

    style_registry = StyleRegistry()
    try:
        await _restore_custom_styles(style_registry)
    except Exception as exc:  # 自定义样式文件损坏/表不存在时降级
        logger.warning("worker_custom_style_restore_skipped", error=str(exc))

    container = RuntimeContainer(
        knowledge_query=KnowledgeSearchProvider(), style_registry=style_registry
    )
    await container.start()
    execution = TaskExecution(container, quota_service=build_quota_service(), queue=queue)
    return container, execution


class TaskWorker:
    """从 ``task_job`` 认领并执行任务动作的异步 worker。"""

    def __init__(
        self,
        *,
        concurrency: int = 2,
        worker_id: str | None = None,
        queue: TaskQueue | None = None,
        execution: Any | None = None,
        container: Any | None = None,
        poll_interval_seconds: float | None = None,
        heartbeat_seconds: float | None = None,
        shutdown_grace_seconds: float = 30.0,
    ) -> None:
        from app.db.session import AsyncSessionLocal

        settings = get_settings()
        self._queue = queue or TaskQueue(AsyncSessionLocal, config=settings.queue)
        self._worker_id = worker_id or f"{socket.gethostname()}-{os.getpid()}"
        self._concurrency = max(1, int(concurrency))
        self._execution = execution
        self._container = container
        self._poll_interval = (
            settings.queue.poll_interval_ms / 1000.0
            if poll_interval_seconds is None
            else poll_interval_seconds
        )
        self._heartbeat_interval = (
            float(settings.queue.heartbeat_seconds)
            if heartbeat_seconds is None
            else heartbeat_seconds
        )
        self._shutdown_grace = shutdown_grace_seconds
        self._shutdown = asyncio.Event()
        self._active: dict[UUID, asyncio.Task[None]] = {}
        self._last_heartbeat = 0.0
        self._last_stale_recovery = 0.0
        self._started = False

    # ===== 生命周期 =====

    async def start(self) -> None:
        """构建运行时（若未注入）并执行一次启动恢复。"""
        if self._started:
            return
        if self._execution is None:
            self._container, self._execution = await build_worker_runtime(self._queue)
        # 启动恢复：先回收僵尸 running 行，再把 DB 里「规划中/执行中但无活跃任务」
        # 的任务重新入队（TaskExecution.recover 对队列模式是幂等入队）。
        try:
            await self._queue.recover_stale()
        except Exception as exc:  # pragma: no cover - 恢复失败不应阻塞消费
            logger.warning("worker_recover_stale_failed", error=str(exc))
        try:
            await self._execution.recover()
        except Exception as exc:  # pragma: no cover
            logger.warning("worker_task_recover_failed", error=str(exc))
        self._last_stale_recovery = time.monotonic()
        self._started = True

    async def run_forever(self) -> None:
        """常驻消费循环，直到收到 SIGTERM/SIGINT。"""
        await self.start()
        self._install_signal_handlers()
        logger.info(
            "worker_started",
            worker_id=self._worker_id,
            concurrency=self._concurrency,
            queue_kind=get_settings().queue.kind,
        )
        try:
            while not self._shutdown.is_set():
                await self._recover_stale_if_due()
                await self._fill_slots()
                await self._heartbeat_if_due()
                self._write_health()
                await worker_sleep(self._poll_interval)
        finally:
            await self.shutdown()

    async def _recover_stale_if_due(self) -> None:
        """周期性回收心跳超时的僵尸 running 行。

        只在启动时回收不够：worker 被 SIGKILL/宿主宕机后，刚重启的 worker 看到
        心跳尚未超时，之后如果没有新的 worker 启动就再也没人认领。常驻循环里按
        ``stale_after_seconds / 2``（≥30s）周期回收一次。
        """
        interval = max(30.0, float(get_settings().queue.stale_after_seconds) / 2.0)
        now = time.monotonic()
        if now - self._last_stale_recovery < interval:
            return
        self._last_stale_recovery = now
        try:
            recovered = await self._queue.recover_stale()
        except Exception as exc:  # pragma: no cover - 回收失败不应中断消费
            logger.warning("worker_periodic_recover_failed", error=str(exc))
            return
        if recovered:
            logger.info("worker_periodic_recovered_stale", recovered=recovered)

    async def run_once(self) -> int:
        """跑完当前可认领的任务后退出（E2E/冒烟/CLI ``--once`` 用）。

        返回本轮处理（认领过）的 job 数。
        """
        await self.start()
        handled = 0
        while True:
            before = len(self._active)
            await self._fill_slots()
            if not self._active:
                break
            handled += max(0, len(self._active) - before)
            await asyncio.gather(*self._active.values(), return_exceptions=True)
            self._active.clear()
            await self._heartbeat_if_due(force=True)
        await self.shutdown()
        return handled

    async def shutdown(self) -> None:
        """优雅停机：停止认领 → 等待进行中任务 → 超时则取消并退回队列。"""
        self._shutdown.set()
        pending = [task for task in self._active.values() if not task.done()]
        if pending:
            logger.info("worker_shutdown_waiting", worker_id=self._worker_id, active=len(pending))
            _done, still_pending = await asyncio.wait(pending, timeout=self._shutdown_grace)
            for task in still_pending:
                task.cancel()
            if still_pending:
                await asyncio.wait(still_pending, timeout=10)
        if self._container is not None:
            try:
                await self._container.close()
            except Exception:  # pragma: no cover - 关闭失败不影响退出
                logger.warning("worker_container_close_failed")

    def _install_signal_handlers(self) -> None:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                loop.add_signal_handler(sig, self._shutdown.set)
            except (NotImplementedError, RuntimeError):  # pragma: no cover - Windows
                signal.signal(sig, lambda *_: self._shutdown.set())

    # ===== 消费循环 =====

    async def _fill_slots(self) -> None:
        while len(self._active) < self._concurrency and not self._shutdown.is_set():
            job = await self._queue.claim(self._worker_id)
            if job is None:
                return
            task = asyncio.create_task(self._run_job(job), name=f"task-job-{job.id}")
            self._active[job.id] = task

            def _on_done(_task: asyncio.Task[Any], job_id: UUID = job.id) -> None:
                self._active.pop(job_id, None)

            task.add_done_callback(_on_done)

    async def _run_job(self, job: ClaimedJob) -> None:
        """执行一个动作；异常 → 按重试策略处理；取消 → 标记并退回/取消。"""
        assert self._execution is not None
        action_task = asyncio.create_task(
            _run_action(self._execution, job), name=f"task-job-{job.id}-action"
        )
        try:
            # 边等边看取消标记：Web 的「暂停/取消」只写 DB 标记，worker 必须
            # 主动检测（不能依赖断开连接，因为 worker 与用户之间没有连接）。
            while True:
                done, _ = await asyncio.wait({action_task}, timeout=max(0.05, self._poll_interval))
                if done:
                    break
                if await self._queue.is_cancel_requested(job.id):
                    action_task.cancel()
                    await asyncio.gather(action_task, return_exceptions=True)
                    raise asyncio.CancelledError()
                if self._shutdown.is_set():
                    action_task.cancel()
                    await asyncio.gather(action_task, return_exceptions=True)
                    raise asyncio.CancelledError()
            action_task.result()
        except asyncio.CancelledError:
            status = await self._queue.fail(
                job.id,
                "cancelled" if await self._queue.is_cancel_requested(job.id) else "worker shutdown",
            )
            logger.info(
                "task_job_cancelled",
                job_id=str(job.id),
                task_id=str(job.task_id),
                action=job.action,
                status=status,
            )
            return
        except Exception as exc:
            status = await self._queue.fail(job.id, f"{type(exc).__name__}: {exc}")
            logger.warning(
                "task_job_failed",
                job_id=str(job.id),
                task_id=str(job.task_id),
                action=job.action,
                attempts=job.attempts,
                status=status,
                error=f"{type(exc).__name__}: {exc}",
            )
            return
        await self._queue.complete(job.id)
        logger.info(
            "task_job_succeeded",
            job_id=str(job.id),
            task_id=str(job.task_id),
            action=job.action,
            attempts=job.attempts,
        )

    async def _heartbeat_if_due(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and (now - self._last_heartbeat) < self._heartbeat_interval:
            return
        self._last_heartbeat = now
        job_ids = list(self._active)
        if job_ids:
            try:
                await self._queue.heartbeat(job_ids)
            except Exception:  # pragma: no cover - 心跳失败不致命（超时会重试）
                logger.warning("worker_heartbeat_failed")

    @staticmethod
    def _write_health() -> None:
        try:
            HEALTH_FILE.parent.mkdir(parents=True, exist_ok=True)
            HEALTH_FILE.write_text(str(time.time()), encoding="utf-8")
        except OSError:  # pragma: no cover - 只读文件系统下忽略
            pass


def healthcheck() -> int:
    """容器 HEALTHCHECK：健康文件在 3 个心跳周期内被刷新过才算健康。"""
    timeout_seconds = max(30.0, float(get_settings().queue.heartbeat_seconds) * 3)
    try:
        age = time.time() - HEALTH_FILE.stat().st_mtime
    except OSError:
        return 1
    return 0 if age <= timeout_seconds else 1


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="VeriPaper 独立任务 Worker（Issue #172）")
    parser.add_argument("--concurrency", type=int, default=2, help="并发消费数（默认 2）")
    parser.add_argument("--worker-id", default="", help="worker 标识（默认主机名 + pid）")
    parser.add_argument("--once", action="store_true", help="跑完当前队列后退出")
    parser.add_argument("--healthcheck", action="store_true", help="健康检查模式")
    return parser


async def _amain(args: argparse.Namespace) -> int:
    configure_logging()
    worker = TaskWorker(
        concurrency=args.concurrency,
        worker_id=args.worker_id or None,
    )
    if args.once:
        handled = await worker.run_once()
        logger.info("worker_once_done", handled=handled)
        return 0
    await worker.run_forever()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.healthcheck:
        return healthcheck()
    return asyncio.run(_amain(args))


if __name__ == "__main__":  # pragma: no cover - CLI 入口
    sys.exit(main())
