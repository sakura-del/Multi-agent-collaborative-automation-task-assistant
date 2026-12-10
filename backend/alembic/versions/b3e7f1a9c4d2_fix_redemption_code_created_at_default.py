"""补救 `redemption_code.created_at` 缺少 `server_default`（Issue #167 生产验证发现）。

Revision ID: b3e7f1a9c4d2
Revises: f7c2d4e6a8b1
Create Date: 2026-12-10 19:40:00.000000

## 缺陷

`RedemptionCode` 继承 `Base`，`created_at` / `updated_at` 都由数据库默认值填充
（`server_default=func.now()`）。但 `f7c2d4e6a8b1` 建表时只给 `updated_at` 写了
`server_default`，`created_at` 是裸的 `NOT NULL`。

生产（PostgreSQL）表现：管理员生成兑换码时 ORM INSERT 不包含 `created_at`，
数据库拒绝写入 —— 接口返回 500 `REDEMPTION_CODE_GENERATION_FAILED`，日志里
被误报成「哈希碰撞重试」：

    asyncpg.exceptions.NotNullViolationError:
    null value in column "created_at" of relation "redemption_code" violates not-null constraint

SQLite 单测（`Base.metadata.create_all` 直接按 ORM 建表）有默认值，因此全绿；
只有真实走 Alembic 的库才暴露。

## 修复

1. `f7c2d4e6a8b1` 已直接修正（全新部署直接带默认值）；
2. 本迁移给**已部署库**补默认值，且**幂等**：列已有默认值时跳过
   （全新部署路径会命中跳过，避免 `default already exists` 类错误）。

回归测试见 `tests/test_migration_schema_consistency.py::TestRedemptionCodeMigration`。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b3e7f1a9c4d2"
down_revision: str | None = "f7c2d4e6a8b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _created_at_default_present() -> bool:
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"]: column for column in inspector.get_columns("redemption_code")}
    created_at = columns.get("created_at")
    return created_at is not None and created_at.get("default") is not None


def upgrade() -> None:
    """给 `created_at` 补 `now()` 默认值；幂等（已有默认值则跳过）。"""
    if _created_at_default_present():
        return
    with op.batch_alter_table("redemption_code") as batch:
        batch.alter_column(
            "created_at",
            existing_type=sa.DateTime(timezone=True),
            existing_nullable=False,
            server_default=sa.func.now(),
        )


def downgrade() -> None:
    """回滚默认值；幂等（本来没有默认值时跳过）。"""
    if not _created_at_default_present():
        return
    with op.batch_alter_table("redemption_code") as batch:
        batch.alter_column(
            "created_at",
            existing_type=sa.DateTime(timezone=True),
            existing_nullable=False,
            server_default=None,
        )
