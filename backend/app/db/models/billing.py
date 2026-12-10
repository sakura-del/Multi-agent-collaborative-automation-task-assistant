"""PLAN / SUBSCRIPTION / USAGE_COUNTER / REDEMPTION_CODE：计费套餐与自助升级（Issue #167）。

## 核心设计：篇数为主，token 为辅

现有配额是「按 **UTC 日** 扣 token」，套餐是「按 **月** 篇数」。两者并存会
**双轨打架**（用户买了 100 篇/月，某天跑 3 篇却撞日 token 上限）。所以：

| 维度 | 角色 | 存储 | 面向用户 |
| --- | --- | --- | --- |
| **篇数（月）** | **准入控制（主）** | 数据库（`usage_counter`） | ✅ 是销售单位 |
| **token（日）** | **成本护栏（辅）** | Redis（既有 `QuotaService`） | ❌ 不宣传 |

**为什么篇数用数据库而 token 用 Redis**：

- 篇数是**收钱依据**，必须持久、可审计、可与 `task` 表对账。
  Redis 丢了就是「用户说 3 篇、系统说 5 篇」的纠纷；
- token 是**成本护栏**，精度要求低（分钟级滞后可接受），Redis 的原子计数更快。

## 为什么套餐是表而不是代码常量

定价会变、会有促销档、机构版要定制。写死在代码里每次改价都要发版，
且**历史订阅无法回溯「当时买的是什么」**。

`is_active=false` 表示下架，但**不删行** —— 删掉会让历史订阅的 `plan_id`
指向不存在的套餐。

## 为什么一个用户只能有一条 active 订阅

多条 active 会让「这个月还能跑几篇」无法判定。
升级 = 旧订阅 `cancelled` + 新订阅 `active`（同一事务，由服务层保证）。

数据库层用**部分唯一索引**（`WHERE status='active'`）兜底；
SQLite 不支持部分索引语法差异，服务层 + 测试保证。

## 自然月边界

`period_key` 是 `YYYY-MM`（**UTC** 年月）。选自然月而非订阅周期：
边界简单、可预测、与用户认知一致。订阅周期跨月时**不做按比例折算**
（10-15 订阅则 10 月享全月额度）—— 这是有意的简化，已写进 runbook。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

#: 无订阅用户回落的套餐（**不建订阅行**：避免统计被免费行污染）。
DEFAULT_PLAN_ID = "free"

#: 合法订阅状态。
SUBSCRIPTION_STATUSES: tuple[str, ...] = ("active", "expired", "cancelled")

#: 合法订阅来源（`payment` 为未来接支付网关预留）。
SUBSCRIPTION_SOURCES: tuple[str, ...] = ("manual", "payment", "redeem")
"""订阅来源：manual=管理员手工开通，payment=支付网关，redeem=兑换码核销（Issue #167）。"""

REDEMPTION_STATUSES: tuple[str, ...] = ("unused", "redeemed", "revoked")
"""兑换码状态：unused=可核销，redeemed=已核销，revoked=管理员作废。"""

#: 篇数「不限」的哨兵值（与 `quota.daily_token_limit=-1` 同风格）。
UNLIMITED_REVIEWS = -1


def period_key_for(moment: datetime | None = None) -> str:
    """返回 `YYYY-MM`（**UTC** 年月）。

    **必须按 UTC**：本地时区会让月初/月末边界不一致
    （UTC+8 的 11-01 07:30 在 UTC 还是 10-31，应算 10 月）。
    """
    current = moment or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    return current.astimezone(UTC).strftime("%Y-%m")


#: 四个套餐的种子数据（对齐路线图 §7「建议档位」+ Issue #61 P0-3 新号体验额度）。
#:
#: | 套餐 | 篇数/月 | 团队 | API | 价格 |
#: | --- | --- | --- | --- | --- |
#: | free | 3 | ❌ | ❌ | ¥0 |
#: | student | 10 | ✅ | ❌ | ¥19 |
#: | pro | 50 | ✅ | ✅ | ¥69 |
#: | institution | 不限 | ✅ | ✅ | ¥1999 |
#:
#: **免费档必须可控**：送 3 篇体验完整综述，同时在业务层对平台模型施加单次最多 15 篇上限。
#: **API 只给专业档及以上**：脚本刷任务的成本风险远高于网页。
SEED_PLANS: list[dict[str, Any]] = [
    {
        "id": "free",
        "name": "免费版",
        "monthly_reviews": 3,
        "max_workspaces": 0,
        "max_seats_per_workspace": 0,
        "allow_api_access": False,
        "allow_team": False,
        "price_cents": 0,
        "description": "每月 3 篇综述（平台模型单次最多 15 篇文献），含 GB/T 7714—2025 引用与 Markdown/DOCX 导出",
    },
    {
        "id": "student",
        "name": "学生版",
        "monthly_reviews": 10,
        "max_workspaces": 1,
        "max_seats_per_workspace": 3,
        "allow_api_access": False,
        "allow_team": True,
        "price_cents": 1900,
        "description": "每月 10 篇，支持团队协作与导师批注（3 席位）",
    },
    {
        "id": "pro",
        "name": "专业版",
        "monthly_reviews": 50,
        "max_workspaces": 5,
        "max_seats_per_workspace": 10,
        "allow_api_access": True,
        "allow_team": True,
        "price_cents": 6900,
        "description": "每月 50 篇，开放 API 与 MCP 接入（10 席位）",
    },
    {
        "id": "institution",
        "name": "机构版",
        "monthly_reviews": UNLIMITED_REVIEWS,
        "max_workspaces": 100,
        "max_seats_per_workspace": 200,
        "allow_api_access": True,
        "allow_team": True,
        "price_cents": 199_900,
        "description": "篇数不限，按席位计价，支持统一身份与审计",
    },
]


class Plan(Base):
    """套餐定义（**配置化**：改价不发版、历史订阅可回溯）。"""

    __tablename__ = "plan"

    id: Mapped[str] = mapped_column(
        String(32), primary_key=True, comment="套餐标识（语义化字符串，如 free/pro）"
    )
    name: Mapped[str] = mapped_column(String(64), nullable=False, comment="展示名")
    monthly_reviews: Mapped[int] = mapped_column(
        Integer, nullable=False, comment="每月篇数；-1 = 不限"
    )
    max_workspaces: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, comment="可创建工作区数"
    )
    max_seats_per_workspace: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, comment="单工作区席位上限"
    )
    allow_api_access: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, comment="是否可用开放 API / MCP"
    )
    allow_team: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, comment="是否可用团队工作区"
    )
    price_cents: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, comment="月费（分）；0 = 免费"
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True, comment="展示用说明")
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, comment="是否上架（下架不删行）"
    )


class Subscription(Base):
    """用户订阅（同一用户同时只有一条 `active`）。"""

    __tablename__ = "subscription"

    __table_args__ = (
        # 部分唯一索引由迁移创建（PostgreSQL `WHERE status='active'`）；
        # 这里声明普通索引以保持 ORM 与迁移一致
        UniqueConstraint("id", name="uq_subscription_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, comment="订阅ID")
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
        comment="订阅用户ID",
    )
    plan_id: Mapped[str] = mapped_column(
        ForeignKey("plan.id", ondelete="RESTRICT"),
        index=True,
        nullable=False,
        comment="套餐ID（下架套餐仍可解析）",
    )
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="active", comment="active/expired/cancelled"
    )
    # ⚠️ 必须 `DateTime(timezone=True)`：迁移建的是 timestamptz，而写入用的是
    # `datetime.now(UTC)`（aware）。若 ORM 声明成 naive DateTime，asyncpg 会报
    # `can't subtract offset-naive and offset-aware datetimes` —— 本地 SQLite
    # 不校验时区，所以单测全绿、**只有真实 PostgreSQL 才炸**（已踩）。
    period_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="计费周期开始"
    )
    period_end: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, comment="计费周期结束"
    )
    seats_purchased: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, comment="购买席位数（个人版=1）"
    )
    source: Mapped[str] = mapped_column(
        String(16), nullable=False, default="manual", comment="manual/payment"
    )
    note: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="手工开通记录（谁开的、为什么）"
    )


class UsageCounter(Base):
    """月度篇数计数（**计费依据**，必须持久可审计）。"""

    __tablename__ = "usage_counter"

    __table_args__ = (
        UniqueConstraint("user_id", "period_key", name="uq_usage_counter_user_period"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, comment="记录ID")
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
        comment="用户ID",
    )
    period_key: Mapped[str] = mapped_column(
        String(8), nullable=False, index=True, comment="周期 YYYY-MM（UTC 年月）"
    )
    reviews_used: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, comment="本期已用篇数"
    )


class RedemptionCode(Base):
    """套餐兑换码（卡密）——Phase A 最小可用自助变现（Issue #167）。

    ## 为什么只存哈希

    数据库泄露、备份外流或只读账号被滥用时，明文码等价于可消费的钱。
    生成时只把明文返回一次（管理端），库中存 `sha256(规范化码)`；
    管理端后续只能看到掩码 `code_hint`，**没有任何接口能再取回明文**。

    ## 防重放 / 防并发

    1. `code_hash` 唯一索引：同一张卡不可能被两个用户「各核销一次」；
    2. 核销用条件更新 `UPDATE ... WHERE status='unused'` 并检查 `rowcount`：
       PostgreSQL 行锁保证并发请求里只有一个真正改成功，输家得到 409；
       不依赖应用层内存锁（多 worker 下无效）。

    ## 为什么核销与订阅写入同一事务

    「码已核销但套餐没生效」是用户最不能接受的失败形态（付了钱没货）。
    两件事在同一个 session/事务里提交，任何一步失败都回滚。

    ## 周期语义

    同套餐且未过期 → 在当前 `period_end` 上**顺延** `duration_days`；
    换套餐或已过期 → 旧订阅置 `cancelled`，新建 `source='redeem'` 的 active 订阅
    （与 `PlanService.subscribe` 的「单一 active」约束一致）。
    """

    __tablename__ = "redemption_code"

    __table_args__ = (UniqueConstraint("code_hash", name="uq_redemption_code_hash"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, comment="记录ID")
    code_hash: Mapped[str] = mapped_column(
        String(64), nullable=False, index=True, comment="SHA-256(规范化明文码)，不存明文"
    )
    code_hint: Mapped[str] = mapped_column(
        String(16), nullable=False, comment="掩码（如 VP-****-ABCD），仅用于管理端辨识"
    )
    plan_id: Mapped[str] = mapped_column(
        ForeignKey("plan.id", ondelete="RESTRICT"),
        index=True,
        nullable=False,
        comment="兑换后开通的套餐ID",
    )
    duration_days: Mapped[int] = mapped_column(
        Integer, nullable=False, default=30, comment="开通/续期天数"
    )
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="unused",
        index=True,
        comment="unused/redeemed/revoked",
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="码自身过期时间；null=永久有效"
    )
    redeemed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True, index=True, comment="核销用户ID"
    )
    redeemed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, comment="核销时间"
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), nullable=True, comment="生成人（管理员）"
    )
    batch_id: Mapped[str | None] = mapped_column(
        String(36), nullable=True, index=True, comment="同批生成标识（便于整批追溯）"
    )
    note: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="生成备注（渠道/活动/订单号）"
    )
