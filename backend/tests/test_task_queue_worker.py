"""独立任务 Worker / 持久队列测试（Issue #172）。

覆盖三层：

- ``TaskQueue``（纯 DB）：入队去重、CAS 认领、同任务串行、完成/失败重试、
  取消标记（queued→cancelled、running→cancel_requested）、心跳超时回收、
  排队位置与等待估算、统计；
- ``TaskWorker``（注入 fake execution，不起真实 LLM/KB）：动作分发、成功完成、
  失败落库、取消检测、心跳刷新；
- CLI 健康检查（健康文件新鲜度）。

铁律：零真实 Redis / 外部模型；SQLite 文件库 + 显式建表。
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
import app.worker as worker_module
from app.core.config import QueueConfig
from app.db.base import Base
from app.db.models.task import Task
from app.db.models.task_job import TaskJob
from app.db.models.user import User
from app.orchestration.queue import TaskQueue, worker_sleep


@dataclass
class Env:
    session_factory: async_sessionmaker[Any]
    queue: TaskQueue
    user_id: UUID
    task_ids: list[UUID] = field(default_factory=list)


@pytest.fixture
async def env(tmp_path: Path) -> AsyncIterator[Env]:
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'queue.db').as_posix()}",
        connect_args={"timeout": 10},
    )
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async with session_factory() as session:
        user = User(
            username=f"q-{uuid4().hex[:8]}",
            email=f"q-{uuid4().hex[:8]}@example.com",
            password_hash="x",
        )
        session.add(user)
        await session.flush()
        user_id = user.id
        await session.commit()

    config = QueueConfig(
        poll_interval_ms=20,
        heartbeat_seconds=60,
        stale_after_seconds=60,
        max_attempts=2,
        estimated_job_seconds=10,
        estimated_concurrency=2,
    )
    env = Env(
        session_factory=session_factory,
        queue=TaskQueue(session_factory, config=config),
        user_id=user_id,
    )
    try:
        yield env
    finally:
        await engine.dispose()


async def _add_task(env: Env, *, title: str = "队列测试任务") -> UUID:
    async with env.session_factory() as session:
        task = Task(user_id=env.user_id, title=title, description="desc")
        session.add(task)
        await session.flush()
        task_id = task.id
        await session.commit()
        env.task_ids.append(task_id)
        return task_id


async def _job_row(env: Env, job_id: UUID) -> TaskJob:
    async with env.session_factory() as session:
        row = await session.get(TaskJob, job_id)
        assert row is not None
        return row


async def _set_heartbeat(env: Env, job_id: UUID, seconds_ago: int) -> None:
    async with env.session_factory() as session:
        row = await session.get(TaskJob, job_id)
        assert row is not None
        row.heartbeat_at = datetime.now(UTC) - timedelta(seconds=seconds_ago)
        await session.commit()


# ===== TaskQueue =====


class TestTaskQueue:
    async def test_enqueue_dedupes_same_queued_action(self, env: Env) -> None:
        task_id = await _add_task(env)
        first = await env.queue.enqueue(task_id, "plan", {"base_version": 0})
        second = await env.queue.enqueue(task_id, "plan", {"base_version": 0})
        assert first.id == second.id
        other = await env.queue.enqueue(task_id, "execute", {})
        assert other.id != first.id

    async def test_claim_sets_running_and_blocks_same_task(self, env: Env) -> None:
        task_id = await _add_task(env)
        await env.queue.enqueue(task_id, "plan", {})
        await env.queue.enqueue(task_id, "execute", {})

        claimed = await env.queue.claim("worker-a")
        assert claimed is not None
        assert claimed.task_id == task_id
        # 同任务还有 queued 的 execute，但同任务已有 running → 不能并发认领
        assert await env.queue.claim("worker-b") is None
        row = await _job_row(env, claimed.id)
        assert row.status == "running"
        assert row.worker_id == "worker-a"
        assert row.attempts == 1

    async def test_complete_marks_succeeded(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "plan", {})
        claimed = await env.queue.claim("worker-a")
        assert claimed is not None
        await env.queue.complete(job.id)
        row = await _job_row(env, job.id)
        assert row.status == "succeeded"
        assert row.finished_at is not None

    async def test_fail_retries_then_fails_after_max_attempts(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "plan", {})

        claimed = await env.queue.claim("worker-a")
        assert claimed is not None
        state = await env.queue.fail(job.id, "boom")
        assert state == "queued"
        row = await _job_row(env, job.id)
        assert row.error == "boom"
        assert row.status == "queued"
        assert row.claimed_at is not None

        claimed = await env.queue.claim("worker-a")
        assert claimed is not None
        state = await env.queue.fail(job.id, "boom again")
        assert state == "failed"
        row = await _job_row(env, job.id)
        assert row.status == "failed"

    async def test_request_cancel_queued_marks_cancelled(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "execute", {})
        changed = await env.queue.request_cancel(task_id)
        assert changed == 1
        row = await _job_row(env, job.id)
        assert row.status == "cancelled"

    async def test_request_cancel_running_sets_flag(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "execute", {})
        claimed = await env.queue.claim("worker-a")
        assert claimed is not None
        changed = await env.queue.request_cancel(task_id)
        assert changed == 1
        assert await env.queue.is_cancel_requested(job.id) is True
        row = await _job_row(env, job.id)
        assert row.cancel_requested is True
        assert row.status == "running"

    async def test_recover_stale_requeues_or_fails(self, env: Env) -> None:
        task_a = await _add_task(env, title="a")
        task_b = await _add_task(env, title="b")
        job_a = await env.queue.enqueue(task_a, "plan", {})
        job_b = await env.queue.enqueue(task_b, "plan", {})
        claimed_a = await env.queue.claim("worker-x")
        claimed_b = await env.queue.claim("worker-x")
        assert claimed_a is not None and claimed_b is not None

        # 心跳超时：A 未超过最大尝试次数 → 重新排队；B 手动把 attempts 拉满 → failed
        await _set_heartbeat(env, job_a.id, seconds_ago=3600)
        await _set_heartbeat(env, job_b.id, seconds_ago=3600)
        async with env.session_factory() as session:
            await session.execute(
                text("UPDATE task_job SET attempts = 99 WHERE id = :id"),
                {"id": job_b.id.hex},
            )
            await session.commit()
        recovered = await env.queue.recover_stale()
        assert recovered == 2
        assert (await _job_row(env, job_a.id)).status == "queued"
        assert (await _job_row(env, job_b.id)).status == "failed"

    async def test_positions_and_estimate(self, env: Env) -> None:
        first = await _add_task(env, title="first")
        second = await _add_task(env, title="second")
        await env.queue.enqueue(first, "plan", {})
        await env.queue.enqueue(second, "plan", {})
        positions = await env.queue.positions_for([first, second])
        assert positions[second] == 1
        assert positions[first] == 2
        # 估算 = ceil(ahead * estimated_job_seconds / estimated_concurrency)
        assert env.queue.estimate_wait_seconds(2) == 5
        assert env.queue.estimate_wait_seconds(3) == 10
        assert env.queue.estimate_wait_seconds(1) == 0

    async def test_stats_and_active_task_ids(self, env: Env) -> None:
        task_id = await _add_task(env)
        await env.queue.enqueue(task_id, "plan", {})
        stats = await env.queue.stats()
        assert stats["queued"] == 1
        assert stats["enqueued_total"] == 1
        assert await env.queue.active_task_ids() == []


# ===== TaskWorker（fake execution）=====


class FakeExecution:
    """记录被调用的动作；可选阻塞以测试取消/心跳。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.recover_calls = 0
        self.block_event = asyncio.Event()
        self.cancelled = 0
        self.started = asyncio.Event()

    async def recover(self) -> None:
        self.recover_calls += 1

    async def _plan(self, task_id: UUID, base_version: int = 0) -> None:
        self.calls.append(("plan", {"task_id": task_id, "base_version": base_version}))
        await self._maybe_block()

    async def _execute(self, task_id: UUID) -> None:
        self.calls.append(("execute", {"task_id": task_id}))
        await self._maybe_block()

    async def _run_verify_citations(self, task_id: UUID) -> None:
        self.calls.append(("verify_citations", {"task_id": task_id}))

    async def _refresh(self, refresh_id: UUID) -> None:
        self.calls.append(("refresh", {"refresh_id": refresh_id}))

    async def _maybe_block(self) -> None:
        if self.block_event.is_set():
            self.started.set()
            try:
                await asyncio.sleep(3600)
            except asyncio.CancelledError:
                self.cancelled += 1
                raise


def _make_worker(env: Env, execution: FakeExecution, **kwargs: Any) -> Any:
    return worker_module.TaskWorker(
        concurrency=kwargs.pop("concurrency", 1),
        worker_id=kwargs.pop("worker_id", "w-test"),
        queue=env.queue,
        execution=execution,
        poll_interval_seconds=0.02,
        heartbeat_seconds=kwargs.pop("heartbeat_seconds", 0.05),
        **kwargs,
    )


class TestTaskWorker:
    async def test_run_once_consumes_plan_job(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "plan", {"base_version": 2})
        execution = FakeExecution()
        worker = _make_worker(env, execution)

        handled = await worker.run_once()
        assert handled == 1
        assert execution.recover_calls == 1
        assert execution.calls == [("plan", {"task_id": task_id, "base_version": 2})]
        assert (await _job_row(env, job.id)).status == "succeeded"

    async def test_run_once_fails_unknown_action(self, env: Env) -> None:
        # 模拟被手工写脏的队列行：不在动作白名单时直接失败（不调用任意方法）
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "plan", {})
        async with env.session_factory() as session:
            await session.execute(
                text("UPDATE task_job SET action = 'hack' WHERE id = :id"),
                {"id": job.id.hex},
            )
            await session.commit()
        execution = FakeExecution()
        worker = _make_worker(env, execution)
        await worker.run_once()
        row = await _job_row(env, job.id)
        # 第一次失败只记 attempts 并退回 queued（max_attempts>1 的默认策略）
        assert row.status == "queued"
        assert row.attempts == 1
        await worker.run_once()
        row = await _job_row(env, job.id)
        assert row.status == "failed"
        assert "hack" in (row.error or "")
        assert execution.calls == []

    async def test_cancel_request_stops_running_action(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "execute", {})
        execution = FakeExecution()
        execution.block_event.set()
        worker = _make_worker(env, execution)

        run_task = asyncio.create_task(worker.run_forever())
        try:
            await asyncio.wait_for(execution.started.wait(), timeout=5)
            await env.queue.request_cancel(task_id)
            for _ in range(200):
                row = await _job_row(env, job.id)
                if row.status != "running":
                    break
                await worker_sleep(0.02)
            assert (await _job_row(env, job.id)).status == "cancelled"
            assert execution.cancelled == 1
        finally:
            await worker.shutdown()
            run_task.cancel()
            await asyncio.gather(run_task, return_exceptions=True)

    async def test_heartbeat_refreshes_running_job(self, env: Env) -> None:
        task_id = await _add_task(env)
        job = await env.queue.enqueue(task_id, "execute", {})
        execution = FakeExecution()
        execution.block_event.set()
        worker = _make_worker(env, execution, heartbeat_seconds=0.03)

        run_task = asyncio.create_task(worker.run_forever())
        try:
            await asyncio.wait_for(execution.started.wait(), timeout=5)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                row = await _job_row(env, job.id)
                if row.heartbeat_at is not None:
                    break
                await worker_sleep(0.02)
            assert (await _job_row(env, job.id)).heartbeat_at is not None
        finally:
            await env.queue.request_cancel(task_id)
            await worker.shutdown()
            run_task.cancel()
            await asyncio.gather(run_task, return_exceptions=True)


class TestHealthcheck:
    def test_healthcheck_uses_fresh_file(self, tmp_path: Path, monkeypatch: Any) -> None:
        health = tmp_path / "worker.healthy"
        monkeypatch.setattr(worker_module, "HEALTH_FILE", health)
        assert worker_module.healthcheck() == 1
        health.write_text(str(time.time()), encoding="utf-8")
        assert worker_module.healthcheck() == 0
        old = time.time() - 3600
        import os

        os.utime(health, (old, old))
        assert worker_module.healthcheck() == 1
