"""为 `user_feedback` 表新增 `attachments` JSONB/JSON 列以支持截图与 MP4 录屏附件。

Revision ID: a4d8f1c2e6b3
Revises: 2b5a03f19cf7
Create Date: 2026-12-17 15:45:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4d8f1c2e6b3"
down_revision: str | None = "2b5a03f19cf7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """在 `user_feedback` 表幂等补齐 `attachments` 列。"""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("user_feedback"):
        return
    cols = {col["name"] for col in inspector.get_columns("user_feedback")}
    if "attachments" in cols:
        return
    op.add_column(
        "user_feedback",
        sa.Column(
            "attachments",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=True,
            comment="反馈附件元数据列表（图片/MP4）",
        ),
    )


def downgrade() -> None:
    """幂等移除 `user_feedback.attachments` 列。"""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("user_feedback"):
        return
    cols = {col["name"] for col in inspector.get_columns("user_feedback")}
    if "attachments" not in cols:
        return
    op.drop_column("user_feedback", "attachments")
