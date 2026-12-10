"""新增 `error_report` 表：前后端异常上报聚合（Issue #168）。

Revision ID: e5f1a8c2d3b7
Revises: b3e7f1a9c4d2
Create Date: 2026-12-10 21:02:00.000000

设计：
- `fingerprint` 把同一处异常聚合为组（sha256 前 32 位，服务层统一计算）；
- `source` 区分 frontend / backend，管理台一张表即可看两侧告警；
- `user_id` 外键 SET NULL：删号不丢排障线索；
- `created_at` / `updated_at` 与 `Base` 对齐，带 `server_default=now()`
  （Issue #167 的迁移教训：ORM INSERT 不写这两列，默认值必须在库里）。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5f1a8c2d3b7"
down_revision: str | None = "b3e7f1a9c4d2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """创建异常上报表与聚合索引。"""
    op.create_table(
        "error_report",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False, comment="聚合指纹"),
        sa.Column(
            "source", sa.String(length=16), nullable=False, comment="上报来源：frontend / backend"
        ),
        sa.Column("error_type", sa.String(length=128), nullable=False, comment="异常类型名"),
        sa.Column("message", sa.Text(), nullable=False, comment="脱敏后的异常消息"),
        sa.Column("stack", sa.Text(), nullable=True, comment="脱敏后的堆栈"),
        sa.Column("route", sa.String(length=255), nullable=True, comment="路由"),
        sa.Column("method", sa.String(length=8), nullable=True, comment="HTTP 方法"),
        sa.Column("path", sa.String(length=255), nullable=True, comment="请求路径"),
        sa.Column("status_code", sa.Integer(), nullable=True, comment="响应状态码"),
        sa.Column("app_version", sa.String(length=64), nullable=True, comment="应用版本"),
        sa.Column("user_id", sa.Uuid(), nullable=True, comment="关联用户"),
        sa.Column("visitor_id", sa.String(length=64), nullable=True, comment="匿名访客标识"),
        sa.Column(
            "context",
            sa.JSON().with_variant(sa.dialects.postgresql.JSONB(), "postgresql"),
            nullable=True,
            comment="脱敏后的附加上下文",
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="创建时间",
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="更新时间",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_error_report_fingerprint_created",
        "error_report",
        ["fingerprint", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_error_report_source_created",
        "error_report",
        ["source", "created_at"],
        unique=False,
    )
    op.create_index("ix_error_report_user_id", "error_report", ["user_id"], unique=False)


def downgrade() -> None:
    """删除异常上报表。"""
    op.drop_index("ix_error_report_user_id", table_name="error_report")
    op.drop_index("ix_error_report_source_created", table_name="error_report")
    op.drop_index("ix_error_report_fingerprint_created", table_name="error_report")
    op.drop_table("error_report")
