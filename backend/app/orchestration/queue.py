"""持久任务队列（Issue #172）：Web 进程与 worker 共享 DB 的轻量队列。

设计取舍（为什么不是 Redis 队列 / 为什么不是 Celery）：

- 项目已经有 PostgreSQL（任务/审计数据都在这里），再引入 Redis Streams 或
  Celery + broker 只会多一个故障点；而「任务动作」数量级是「每分钟几十条」，
  数据库轮询完全够用。
- 关键可靠性诉求是 **worker 重启不丢任务**：持久表天然满足，而进程内
  ``asyncio.create_task`` 不满足。
- ``queued`` 行用部分唯一索引 ``(task_id, action) WHERE status='queued'``
  去重，避免 UI 抖动/重试风暴把同一动作重复入队。

对外 API 尽量小：``enqueue`` / ``claim`` / ``heartbeat`` / ``complete`` /
``fail`` / ``request_cancel`` / ``recover_stale`` / ``positions_for``。
worker 循环在 ``app/worker.py``，本模块不启动任何后台协程，便于单测。
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError

from app.core.config import QueueConfig
from app.core.logging import get_logger
from app.db.models.task_job import ACTIVE_JOB_STATUSES, TASK_JOB_ACTIONS, TaskJob

logger = get_logger(__name__)


def _utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True, slots=True)
class ClaimedJob:
    """worker 认领到的一条任务动作（脱离 ORM 会话的只读快照）。"""

    id: uuid.UUID
    task_id: uuid.UUID
    action: str
    payload: dict[str, Any]
    attempts: int


class TaskQueue:
    """任务队列的门面（所有方法都自己开关会话，可在 Web / worker 复用）。"""

    def __init__(
        self,
        session_factory: Any,
        *,
        config: QueueConfig,
        enabled: bool | None = None,
    ) -> None:
        self._session_factory = session_factory
        self.config = config
        self.enabled = config.enabled if enabled is None else enabled

    # ===== 生产端 =====

    async def enqueue(
        self,
        task_id: uuid.UUID,
        action: str,
        payload: Mapping[str, Any] | None = None,
        *,
        priority: int | None = None,
    ) -> uuid.UUID | None:
        """写入一条待执行动作；同一任务同一动作已在排队时复用旧行。

        返回队列行 id；队列关闭时返回 ``None``（调用方回退进程内执行）。
        """
        if not self.enabled:
            return None
        if action not in TASK_JOB_ACTIONS:
            raise ValueError(f"未知任务动作：{action!r}")
        now = _utc_now()
        body = dict(payload or {})
        async with self._session_factory() as session:
            if self.config.dedupe_queued:
                existing = await session.scalar(
                    select(TaskJob.id)
                    .where(
                        TaskJob.task_id == task_id,
                        TaskJob.action == action,
                        TaskJob.status == "queued",
                    )
                    .limit(1)
                )
                if existing is not None:
                    return existing
            row = TaskJob(
                task_id=task_id,
                action=action,
                payload=body,
                status="queued",
                priority=self.config.priority_default if priority is None else priority,
                enqueued_at=now,
                heartbeat_at=None,
            )
            session.add(row)
            try:
                await session.commit()
            except IntegrityError:
                # 并发入队撞上部分唯一索引：回滚后复用已存在的那一行。
                await session.rollback()
                existing = await session.scalar(
                    select(TaskJob.id).where(
                        TaskJob.task_id == task_id,
                        TaskJob.action == action,
                        TaskJob.status == "queued",
                    )
                )
                if existing is None:
                    raise
                return existing
            await session.refresh(row)
            logger.info(
                "task_job_enqueued",
                job_id=str(row.id),
                task_id=str(task_id),
                action=action,
                priority=row.priority,
            )
            return row.id

    # ===== worker 端 =====

    async def claim(self, worker_id: str) -> ClaimedJob | None:
        """认领一条可执行动作。

        - 只认领 ``queued``；
        - **同一任务同一时刻只允许一个 running 行**（用应用层查询兜底——
          SQLite 不支持 ``SELECT ... FOR UPDATE SKIP LOCKED``，而生产 PG 上
          条件 UPDATE 的比较并交换（CAS）已足够避免双执行）；
        - 条件 UPDATE 的 ``rowcount`` 是最终仲裁者，CAS 失败就换下一条。
        """
        if not self.enabled:
            return None
        now = _utc_now()
        async with self._session_factory() as session:
            candidate_ids = list(
                (
                    await session.execute(
                        select(TaskJob.id)
                        .where(TaskJob.status == "queued")
                        .order_by(
                            TaskJob.priority.desc(),
                            TaskJob.enqueued_at.asc(),
                            TaskJob.id.asc(),
                        )
                        .limit(20)
                    )
                )
                .scalars()
                .all()
            )
            for job_id in candidate_ids:
                job = await session.get(TaskJob, job_id)
                if job is None or job.status != "queued":
                    continue
                running_same_task = await session.scalar(
                    select(TaskJob.id)
                    .where(
                        TaskJob.task_id == job.task_id,
                        TaskJob.status == "running",
                    )
                    .limit(1)
                )
                if running_same_task is not None:
                    continue
                result = await session.execute(
                    update(TaskJob)
                    .where(TaskJob.id == job_id, TaskJob.status == "queued")
                    .values(
                        status="running",
                        worker_id=worker_id,
                        claimed_at=now,
                        heartbeat_at=now,
                        cancel_requested=False,
                        attempts=TaskJob.attempts + 1,
                    )
                )
                if int(getattr(result, "rowcount", 0) or 0) != 1:
                    await session.rollback()
                    continue
                await session.commit()
                await session.refresh(job)
                return ClaimedJob(
                    id=job.id,
                    task_id=job.task_id,
                    action=job.action,
                    payload=dict(job.payload or {}),
                    attempts=job.attempts,
                )
        return None

    async def heartbeat(self, job_ids: Iterable[uuid.UUID]) -> int:
        """批量刷新 running 任务心跳（worker 主循环周期性调用）。"""
        ids = list(job_ids)
        if not ids or not self.enabled:
            return 0
        async with self._session_factory() as session:
            result = await session.execute(
                update(TaskJob)
                .where(TaskJob.id.in_(ids), TaskJob.status == "running")
                .values(heartbeat_at=_utc_now())
            )
            await session.commit()
            return int(getattr(result, "rowcount", 0) or 0)

    async def complete(self, job_id: uuid.UUID) -> None:
        async with self._session_factory() as session:
            await session.execute(
                update(TaskJob)
                .where(TaskJob.id == job_id, TaskJob.status == "running")
                .values(status="succeeded", finished_at=_utc_now(), error=None)
            )
            await session.commit()

    async def fail(self, job_id: uuid.UUID, error: str) -> str:
        """标记失败：未到最大次数则重新排队，否则转 ``failed``。

        返回处理后的状态，便于 worker 日志与测试断言。
        """
        truncated = error[-2000:]
        async with self._session_factory() as session:
            job = await session.get(TaskJob, job_id)
            if job is None:
                return "missing"
            now = _utc_now()
            if job.cancel_requested:
                job.status = "cancelled"
                job.finished_at = now
            elif job.attempts < self.config.max_attempts:
                job.status = "queued"
                job.worker_id = None
                job.claimed_at = None
                job.heartbeat_at = None
                job.error = truncated
                job.enqueued_at = now
            else:
                job.status = "failed"
                job.finished_at = now
                job.error = truncated
            await session.commit()
            return job.status

    async def request_cancel(self, task_id: uuid.UUID) -> int:
        """请求取消该任务的所有队列工作：排队中的直接取消，运行中的打标记。"""
        if not self.enabled:
            return 0
        now = _utc_now()
        async with self._session_factory() as session:
            queued = await session.execute(
                update(TaskJob)
                .where(TaskJob.task_id == task_id, TaskJob.status == "queued")
                .values(status="cancelled", finished_at=now)
            )
            running = await session.execute(
                update(TaskJob)
                .where(TaskJob.task_id == task_id, TaskJob.status == "running")
                .values(cancel_requested=True)
            )
            await session.commit()
            return int(getattr(queued, "rowcount", 0) or 0) + int(
                getattr(running, "rowcount", 0) or 0
            )

    async def recover_stale(self) -> int:
        """回收心跳超时的 running 行：未超次数重新排队，超次数转 failed。"""
        if not self.enabled:
            return 0
        cutoff = _utc_now() - timedelta(seconds=self.config.stale_after_seconds)
        now = _utc_now()
        async with self._session_factory() as session:
            requeued = await session.execute(
                update(TaskJob)
                .where(
                    TaskJob.status == "running",
                    TaskJob.heartbeat_at.is_not(None),
                    TaskJob.heartbeat_at < cutoff,
                    TaskJob.attempts < self.config.max_attempts,
                )
                .values(
                    status="queued",
                    worker_id=None,
                    claimed_at=None,
                    heartbeat_at=None,
                    enqueued_at=now,
                    error="worker heartbeat timeout, requeued",
                )
            )
            failed = await session.execute(
                update(TaskJob)
                .where(
                    TaskJob.status == "running",
                    TaskJob.heartbeat_at.is_not(None),
                    TaskJob.heartbeat_at < cutoff,
                    TaskJob.attempts >= self.config.max_attempts,
                )
                .values(
                    status="failed",
                    finished_at=now,
                    error="worker heartbeat timeout, attempts exhausted",
                )
            )
            await session.commit()
            total = int(getattr(requeued, "rowcount", 0) or 0) + int(
                getattr(failed, "rowcount", 0) or 0
            )
            if total:
                logger.warning("task_jobs_stale_recovered", count=total)
            return total

    async def is_cancel_requested(self, job_id: uuid.UUID) -> bool:
        async with self._session_factory() as session:
            value = await session.scalar(
                select(TaskJob.cancel_requested).where(TaskJob.id == job_id)
            )
            return bool(value)

    # ===== 查询端（Web 展示排队位置 / 运维统计） =====

    async def positions_for(self, task_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, int]:
        """返回 ``{task_id: 位次}``（1 = 队首）；不在排队中的任务不出现。"""
        if not self.enabled:
            return {}
        wanted = set(task_ids)
        if not wanted:
            return {}
        ranked = (
            select(
                TaskJob.task_id.label("task_id"),
                func.row_number()
                .over(
                    order_by=(
                        TaskJob.priority.desc(),
                        TaskJob.enqueued_at.asc(),
                        TaskJob.id.asc(),
                    )
                )
                .label("position"),
            )
            .where(TaskJob.status == "queued")
            .subquery()
        )
        async with self._session_factory() as session:
            rows = await session.execute(
                select(ranked.c.task_id, ranked.c.position).where(ranked.c.task_id.in_(wanted))
            )
            return {row.task_id: int(row.position) for row in rows}

    async def position(self, task_id: uuid.UUID) -> int | None:
        """单个任务的排队位次；不在排队中返回 ``None``。"""
        return (await self.positions_for([task_id])).get(task_id)

    async def position_with_session(self, session: Any, task_id: uuid.UUID) -> int | None:
        """在**调用方已开启的会话**里计算位次（快照构造时避免再开会话）。

        为什么单独提供：Web 快照接口本身有事务未提交，另开一个会话在 SQLite
        （单连接 StaticPool）下会与当前事务互相干扰；复用同一会话安全。
        """
        if not self.enabled:
            return None
        ranked = (
            select(
                TaskJob.task_id.label("task_id"),
                func.row_number()
                .over(
                    order_by=(
                        TaskJob.priority.desc(),
                        TaskJob.enqueued_at.asc(),
                        TaskJob.id.asc(),
                    )
                )
                .label("position"),
            )
            .where(TaskJob.status == "queued")
            .subquery()
        )
        row = (
            await session.execute(select(ranked.c.position).where(ranked.c.task_id == task_id))
        ).scalar_one_or_none()
        return int(row) if row is not None else None

    def estimate_wait_seconds(self, position: int) -> int:
        """按位次估算等待秒数（粗粒度提示，不保证准确）。"""
        if position <= 1:
            return 0
        concurrency = max(1, int(getattr(self.config, "estimated_concurrency", 2)))
        ahead = position - 1
        return round(ahead * self.config.estimated_job_seconds / concurrency)

    async def has_active_job(self, task_id: uuid.UUID) -> bool:
        async with self._session_factory() as session:
            found = await session.scalar(
                select(TaskJob.id)
                .where(
                    TaskJob.task_id == task_id,
                    TaskJob.status.in_(ACTIVE_JOB_STATUSES),
                )
                .limit(1)
            )
            return found is not None

    async def active_task_ids(self) -> set[uuid.UUID]:
        async with self._session_factory() as session:
            rows = await session.execute(
                select(TaskJob.task_id).where(TaskJob.status.in_(ACTIVE_JOB_STATUSES)).distinct()
            )
            return set(rows.scalars().all())

    async def stats(self) -> dict[str, int]:
        """按状态统计队列规模（健康检查/管理台用）。"""
        async with self._session_factory() as session:
            rows = await session.execute(
                select(TaskJob.status, func.count()).group_by(TaskJob.status)
            )
            return {row[0]: int(row[1]) for row in rows}

    async def cleanup_finished(self, retention_days: int = 7) -> int:
        """清理 N 天前结束的终态行，避免队列表无限增长。"""
        if retention_days <= 0:
            return 0
        cutoff = _utc_now() - timedelta(days=retention_days)
        async with self._session_factory() as session:
            result = await session.execute(
                delete(TaskJob).where(
                    TaskJob.status.in_(("succeeded", "failed", "cancelled")),
                    TaskJob.finished_at.is_not(None),
                    TaskJob.finished_at < cutoff,
                )
            )
            await session.commit()
            return int(getattr(result, "rowcount", 0) or 0)


async def worker_sleep(seconds: float) -> None:
    """测试可 monkeypatch 的睡眠封装（worker 主循环使用）。"""
    await asyncio.sleep(seconds)
