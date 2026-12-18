"""为 `user` 表新增 `preferred_locale` 列以持久化界面与通知邮件语言偏好。

Revision ID: b5e9a3d1f4c2
Revises: a4d8f1c2e6b3
Create Date: 2026-12-18 14:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b5e9a3d1f4c2"
down_revision: str | None = "a4d8f1c2e6b3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """在 `user` 表幂等补齐 `preferred_locale` 列。"""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("user"):
        return
    cols = {col["name"] for col in inspector.get_columns("user")}
    if "preferred_locale" in cols:
        return
    op.add_column(
        "user",
        sa.Column(
            "preferred_locale",
            sa.String(length=16),
            nullable=False,
            server_default="zh-CN",
            comment="用户界面语言偏好（zh-CN / en）",
        ),
    )


def downgrade() -> None:
    """幂等移除 `user.preferred_locale` 列。"""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("user"):
        return
    cols = {col["name"] for col in inspector.get_columns("user")}
    if "preferred_locale" not in cols:
        return
    op.drop_column("user", "preferred_locale")
