"""TASK_JOB：持久任务队列（Issue #172）。

## 为什么需要它

历史实现里，任务规划/执行是 **Web 进程内**的 ``asyncio.create_task``
（``RuntimeContainer.track``）。它能跑，但有两个硬伤：

1. **无法独立扩缩容**：跑 LLM + PDF 渲染的进程和接 HTTP 的进程绑在一起，
   起量后只能整体加机器，且长任务会与请求争抢事件循环；
2. **重启即丢**：``uvicorn --reload`` 或一次发布滚动重启，进程内协程直接消失，
   任务永远停在 running，只能靠 ``TaskExecution.recover()`` 在上线时补救。

本表把「要执行的动作」持久化：Web 进程只负责 **入队**，独立 worker 容器
**认领/心跳/完成/重试**。worker 重启后，``queued`` 行仍在；心跳超时的
``running`` 行由 ``recover_stale`` 回收重新入队。Web 与 worker 共用同一
数据库，不引入 Redis 的假消息可靠性问题（多一个组件就多一处故障点）。

## 状态机

```
queued ──claim──► running ──succeed──► succeeded
  │                 │
  │                 ├──fail(attempts<max)──► queued（重试）
  │                 └──fail(attempts>=max)─► failed
  └──cancel──────► cancelled
  （running 时请求取消 → cancel_requested=True，worker 检测后取消并标记 cancelled）
```

## 与 Task 的关系

``task_job.task_id`` 是外键；同一任务同一时刻最多一个 **running** 行——
否则 pause/resume 的「取消当前执行」语义无法成立。排队中的重复动作
（同 task + action + queued）默认去重，避免 UI 抖动/重试风暴重复入队。
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

#: 合法任务动作：与 ``TaskExecution`` 的各个入口一一对应。
TASK_JOB_ACTIONS: tuple[str, ...] = ("plan", "execute", "verify_citations", "refresh")

#: 合法任务状态。
TASK_JOB_STATUSES: tuple[str, ...] = (
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
)

#: 「还在队列里」的状态：决定任务能否被认领/是否需要展示排队位置。
ACTIVE_JOB_STATUSES: tuple[str, ...] = ("queued", "running")


def utc_now() -> datetime:
    """返回带时区的当前 UTC 时间（与 Base.created_at 的 timezone=True 对齐）。"""
    from datetime import UTC

    return datetime.now(UTC)


class TaskJob(Base):
    """一条待执行/执行中的任务动作（持久队列行）。"""

    __tablename__ = "task_job"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, comment="队列行ID")
    task_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("task.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
        comment="关联任务ID",
    )
    action: Mapped[str] = mapped_column(
        String(32), nullable=False, comment="动作：plan/execute/verify_citations/refresh"
    )
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSON,
        default=dict,
        nullable=False,
        comment="动作参数（如 replan 的 base_version、refresh 的 refresh_id）",
    )
    status: Mapped[str] = mapped_column(
        String(16),
        default="queued",
        nullable=False,
        comment="队列状态 queued/running/succeeded/failed/cancelled",
    )
    priority: Mapped[int] = mapped_column(
        Integer, default=5, nullable=False, comment="优先级（数值越大越先执行）"
    )
    worker_id: Mapped[str | None] = mapped_column(
        String(128), nullable=True, comment="认领该行的 worker 标识"
    )
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="已尝试次数")
    enqueued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
        comment="入队时间",
    )
    claimed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="最近一次认领时间"
    )
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="worker 最近心跳时间"
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="完成/失败/取消时间"
    )
    cancel_requested: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False, comment="是否已请求取消"
    )
    error: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="最近一次失败原因（截断后仅内部排障用）"
    )

    __table_args__ = (
        Index("ix_task_job_status_enqueued", "status", "enqueued_at"),
        Index("ix_task_job_task_status", "task_id", "status"),
        # 同一任务同一动作**排队中**只允许一行：并发入队时靠它兜底去重。
        # 条件唯一索引是「部分索引」，PG/SQLite 均支持。
        Index(
            "uq_task_job_queued_action",
            "task_id",
            "action",
            unique=True,
            postgresql_where=text("status = 'queued'"),
            sqlite_where=text("status = 'queued'"),
        ),
    )

    def __repr__(self) -> str:  # pragma: no cover - 调试辅助
        return (
            f"<TaskJob {self.id} task={self.task_id} action={self.action} "
            f"status={self.status} attempts={self.attempts}>"
        )
