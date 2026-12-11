"""TASK_SHARE_LINK：已完成任务的只读公开分享链接（Issue #172）。

## 为什么独立成表而不是在 task 上加字段

- 一个任务可能被反复生成链接（撤销后重建），字段只能存一条；
- 需要逐条审计：谁在什么时间看过、生成过几次；
- 撤销是**软删除**（``revoked_at``）而不是删行——保留「曾经存在过」的证据，
  同时让旧链接立即 404。

## 安全模型

- 数据库**只存 token 的 SHA-256 哈希**（不存明文）。即便数据库泄漏，攻击者
  也拿不到可用的分享链接；明文 token 只在创建响应里出现一次。
- 链接粒度是**任务级**（一个任务一条 active 链接），不暴露 task_id、user_id、
  邮箱、工作区、模型 BYOK 等任何私密字段；详情接口只返回脱敏投影。
- 撤销后 ``revoked_at`` 非空 → 解析直接 404（即使猜中 token 也不可用）。
- 访问计数与最近访问时间用于页尾 CTA 的转化分析；每次解析 +1。
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class TaskShareLink(Base):
    """一条只读分享链接（token 哈希 + 生命周期）。"""

    __tablename__ = "task_share_link"

    id: Mapped[uuid.UUID] = mapped_column(
        primary_key=True, default=uuid.uuid4, comment="分享链接ID"
    )
    task_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("task.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
        comment="关联任务ID",
    )
    token_hash: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        unique=True,
        index=True,
        comment="分享 token 的 SHA-256 十六进制摘要（不存明文）",
    )
    token_prefix: Mapped[str] = mapped_column(
        String(12),
        nullable=False,
        comment="token 前缀（仅便于管理员排障，不可用于访问）",
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="过期时间；空表示长期有效"
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="撤销时间；非空即失效"
    )
    last_viewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="最近一次被访问时间"
    )
    view_count: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False, comment="累计访问次数"
    )

    def __repr__(self) -> str:  # pragma: no cover - 调试辅助
        state = "revoked" if self.revoked_at else "active"
        return f"<TaskShareLink task={self.task_id} {state} views={self.view_count}>"
