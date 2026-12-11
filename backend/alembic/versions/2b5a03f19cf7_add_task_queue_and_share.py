"""新增 `task_job`（持久任务队列）与 `task_share_link`（只读分享链接）（Issue #172）。

Revision ID: 2b5a03f19cf7
Revises: e5f1a8c2d3b7
Create Date: 2026-12-11 15:40:00.000000

设计要点：
- `task_job` 让 Web 进程只入队、独立 worker 消费：worker 重启不丢任务；
- `(task_id, action) WHERE status='queued'` 部分唯一索引用于并发入队去重
  （PG/SQLite 都支持部分索引，条件写在两边的方言参数里）；
- `task_share_link` 只存 token 的 SHA-256（不存明文），撤销是 `revoked_at`
  软删除，保证旧链接立即 404 又保留审计痕迹；
- 时间戳列全部带 `server_default=now()`（Issue #167 的 NotNullViolation 教训：
  ORM INSERT 不写 created_at/updated_at，默认值必须在库里）。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "2b5a03f19cf7"
down_revision: str | None = "e5f1a8c2d3b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """创建任务队列表与分享链接表。"""
    op.create_table(
        "task_job",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("task_id", sa.Uuid(), nullable=False, comment="关联任务ID"),
        sa.Column(
            "action",
            sa.String(length=32),
            nullable=False,
            comment="动作：plan/execute/verify_citations/refresh",
        ),
        sa.Column("payload", sa.JSON(), nullable=False, comment="动作参数"),
        sa.Column(
            "status",
            sa.String(length=16),
            nullable=False,
            comment="队列状态 queued/running/succeeded/failed/cancelled",
        ),
        sa.Column("priority", sa.Integer(), nullable=False, comment="优先级（数值越大越先执行）"),
        sa.Column("worker_id", sa.String(length=128), nullable=True, comment="认领 worker"),
        sa.Column("attempts", sa.Integer(), nullable=False, comment="已尝试次数"),
        sa.Column(
            "enqueued_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="入队时间",
        ),
        sa.Column(
            "claimed_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="最近一次认领时间",
        ),
        sa.Column(
            "heartbeat_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="worker 最近心跳时间",
        ),
        sa.Column(
            "finished_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="完成/失败/取消时间",
        ),
        sa.Column("cancel_requested", sa.Boolean(), nullable=False, comment="是否已请求取消"),
        sa.Column("error", sa.Text(), nullable=True, comment="最近一次失败原因"),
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
        sa.ForeignKeyConstraint(["task_id"], ["task.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        comment="持久任务队列（Issue #172）",
    )
    op.create_index("ix_task_job_task_id", "task_job", ["task_id"], unique=False)
    op.create_index(
        "ix_task_job_status_enqueued", "task_job", ["status", "enqueued_at"], unique=False
    )
    op.create_index("ix_task_job_task_status", "task_job", ["task_id", "status"], unique=False)
    op.create_index(
        "uq_task_job_queued_action",
        "task_job",
        ["task_id", "action"],
        unique=True,
        postgresql_where=sa.text("status = 'queued'"),
        sqlite_where=sa.text("status = 'queued'"),
    )

    op.create_table(
        "task_share_link",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("task_id", sa.Uuid(), nullable=False, comment="关联任务ID"),
        sa.Column(
            "token_hash",
            sa.String(length=64),
            nullable=False,
            comment="分享 token 的 SHA-256 十六进制摘要（不存明文）",
        ),
        sa.Column(
            "token_prefix",
            sa.String(length=12),
            nullable=False,
            comment="token 前缀（仅便于管理员排障，不可用于访问）",
        ),
        sa.Column(
            "expires_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="过期时间；空表示长期有效",
        ),
        sa.Column(
            "revoked_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="撤销时间；非空即失效",
        ),
        sa.Column(
            "last_viewed_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="最近一次被访问时间",
        ),
        sa.Column("view_count", sa.Integer(), nullable=False, comment="累计访问次数"),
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
        sa.ForeignKeyConstraint(["task_id"], ["task.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        comment="只读公开分享链接（Issue #172）",
    )
    op.create_index("ix_task_share_link_task_id", "task_share_link", ["task_id"], unique=False)
    op.create_index(
        "ix_task_share_link_token_hash",
        "task_share_link",
        ["token_hash"],
        unique=True,
    )


def downgrade() -> None:
    """删除分享链接表与任务队列表。"""
    op.drop_index("ix_task_share_link_token_hash", table_name="task_share_link")
    op.drop_index("ix_task_share_link_task_id", table_name="task_share_link")
    op.drop_table("task_share_link")
    op.drop_index("uq_task_job_queued_action", table_name="task_job")
    op.drop_index("ix_task_job_task_status", table_name="task_job")
    op.drop_index("ix_task_job_status_enqueued", table_name="task_job")
    op.drop_index("ix_task_job_task_id", table_name="task_job")
    op.drop_table("task_job")
