"""新增 redemption_code 兑换码表（Issue #167 Phase A：最小可用自助变现）。

Revision ID: f7c2d4e6a8b1
Revises: a1f2b3c4d5e6
Create Date: 2026-12-10 18:30:00.000000

## 设计要点（与 ORM 注释一致，迁移里复查一遍）

- 只存 `sha256(规范化码)`，**没有明文列** —— 迁移层也不给泄露留口子；
- `plan_id` 用 RESTRICT：套餐行可以下架（is_active=false）但不能删除，
  否则历史兑换码无法回溯「兑换的是哪个套餐」；
- `redeemed_by` 用 SET NULL：用户注销不应把「这张码已被用过」的事实删掉；
- `code_hash` 唯一约束 + 条件更新（`WHERE status='unused'`）构成防重放双保险。
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

revision = "f7c2d4e6a8b1"
down_revision = "a1f2b3c4d5e6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)

    if inspector.has_table("redemption_code"):
        return

    op.create_table(
        "redemption_code",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("code_hint", sa.String(length=16), nullable=False),
        sa.Column("plan_id", sa.String(length=32), nullable=False),
        sa.Column("duration_days", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("redeemed_by", sa.Uuid(), nullable=True),
        sa.Column("redeemed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("batch_id", sa.String(length=36), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["plan_id"], ["plan.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["redeemed_by"], ["user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["created_by"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code_hash", name="uq_redemption_code_hash"),
    )
    op.create_index("ix_redemption_code_code_hash", "redemption_code", ["code_hash"], unique=False)
    op.create_index("ix_redemption_code_plan_id", "redemption_code", ["plan_id"], unique=False)
    op.create_index("ix_redemption_code_status", "redemption_code", ["status"], unique=False)
    op.create_index(
        "ix_redemption_code_redeemed_by", "redemption_code", ["redeemed_by"], unique=False
    )
    op.create_index("ix_redemption_code_batch_id", "redemption_code", ["batch_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    if not inspector.has_table("redemption_code"):
        return
    op.drop_table("redemption_code")
