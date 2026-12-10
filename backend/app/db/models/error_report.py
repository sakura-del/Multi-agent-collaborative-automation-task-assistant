"""异常监控上报 ORM 模型（Issue #168）。

设计要点：
- 只存**已脱敏**的异常摘要（服务层写入前统一过 `app.core.error_scrub`）；
- `fingerprint` 用于把「同一处异常」的多次上报聚合为一组，管理员面板按组展示；
- 前端/后端共用一张表，用 `source` 区分，避免引入第二套上报通道；
- `user_id` 外键 SET NULL：删号后异常历史仍保留，不因用户注销丢排障线索。
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base

_JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class ErrorReport(Base):
    """前后端异常上报记录（Issue #168：轻量异常监控）。"""

    __tablename__ = "error_report"
    __table_args__ = (
        Index("ix_error_report_fingerprint_created", "fingerprint", "created_at"),
        Index("ix_error_report_source_created", "source", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    fingerprint: Mapped[str] = mapped_column(
        String(64), nullable=False, comment="聚合指纹（sha256 前 32 位）"
    )
    source: Mapped[str] = mapped_column(
        String(16), nullable=False, comment="上报来源：frontend / backend"
    )
    error_type: Mapped[str] = mapped_column(
        String(128), nullable=False, default="Error", comment="异常类型名"
    )
    message: Mapped[str] = mapped_column(
        Text, nullable=False, default="", comment="脱敏后的异常消息"
    )
    stack: Mapped[str | None] = mapped_column(Text, nullable=True, comment="脱敏后的堆栈")
    route: Mapped[str | None] = mapped_column(
        String(255), nullable=True, comment="前端路由名/后端路由模板"
    )
    method: Mapped[str | None] = mapped_column(String(8), nullable=True, comment="HTTP 方法")
    path: Mapped[str | None] = mapped_column(
        String(255), nullable=True, comment="请求路径（不含查询串）"
    )
    status_code: Mapped[int | None] = mapped_column(
        Integer, nullable=True, comment="响应状态码（后端异常通常为 500）"
    )
    app_version: Mapped[str | None] = mapped_column(String(64), nullable=True, comment="应用版本")
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
        comment="关联用户（未登录为 NULL）",
    )
    visitor_id: Mapped[str | None] = mapped_column(
        String(64), nullable=True, comment="匿名访客标识（前端上报）"
    )
    context: Mapped[dict[str, Any] | None] = mapped_column(
        _JSON_TYPE, nullable=True, comment="脱敏后的附加上下文（路由/UA/组件信息等）"
    )
