"""兑换码服务（Issue #167 Phase A：最小可用自助变现闭环）。

## 目标

用户拿到一张卡密（由管理员/渠道批量生成），在 `/settings/plan` 页面输入后
**自助升级套餐**，不必再等管理员手工开通。Phase A 不接支付网关：
对外销售先走「渠道卖码 → 用户自助核销」，把商业闭环里最缺的
「用户确实升级了」这一段补上；Phase B 再接 Stripe/支付宝回调。

## 安全设计（每条都对应一个攻击面）

| 攻击面 | 做法 |
| --- | --- |
| 数据库泄露 / 备份外流 | 只存 `sha256(规范化码)`，明文只在生成响应里返回一次 |
| 暴力枚举卡密 | 20 位随机（32^12 ≈ 2^60 组合）+ `/billing/redeem` 独立限流（10 次/小时） |
| 并发重放（同一张码两个请求） | `UPDATE ... WHERE status='unused'` + rowcount 判定，PostgreSQL 行锁保证只有一个赢 |
| 先查后改的 TOCTOU | 核销行锁 `SELECT ... FOR UPDATE` 与订阅写入同一事务提交 |
| 半成功（码扣了、套餐没开） | 同一 session 事务；任一步异常整体回滚 |
| 过期/作废码 | 状态机 `unused → redeemed/revoked`，过期时间独立校验 |

## 订阅语义

- 同套餐且未到期 → 在 `period_end` 上顺延 `duration_days`；
- 换套餐/已到期 → 旧 active 订阅置 cancelled，新建 `source='redeem'` 的 active 订阅；
- 始终只有一条 active 订阅（与 `PlanService.subscribe` 的约束一致）。
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import TypedDict

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.exceptions import (
    AppException,
    ConflictException,
    NotFoundException,
    ValidationException,
)
from app.core.logging import get_logger
from app.db.models.billing import (
    Plan,
    RedemptionCode,
    Subscription,
)

logger = get_logger(__name__)

#: 卡密字符集：Crockford Base32（去掉 I/L/O/U，人工抄写不易混）。
CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
CODE_PREFIX = "VP"
CODE_SEGMENTS = 3
CODE_SEGMENT_LEN = 4
CODE_TOTAL_CHARS = len(CODE_PREFIX) + CODE_SEGMENTS * CODE_SEGMENT_LEN  # VP + 12 = 14
MAX_GENERATE_PER_BATCH = 100


class RedemptionCodeInvalid(AppException):
    """码不存在 / 格式不对——不区分提示，避免成为枚举预言机。"""

    status_code = 400
    default_message = "兑换码无效，请核对后重试"
    error_code = "REDEMPTION_CODE_INVALID"


class RedemptionCodeExpired(AppException):
    status_code = 400
    default_message = "兑换码已过期，请联系购买渠道"
    error_code = "REDEMPTION_CODE_EXPIRED"


class RedemptionCodeUsed(ConflictException):
    status_code = 409
    default_message = "兑换码已被使用"
    error_code = "REDEMPTION_CODE_USED"


class RedemptionCodeRevoked(ConflictException):
    status_code = 409
    default_message = "兑换码已作废，请联系购买渠道"
    error_code = "REDEMPTION_CODE_REVOKED"


class RedemptionCodeNotRevocable(ConflictException):
    """已核销的码不能作废（作废也没有意义，钱已经收过）。"""

    status_code = 409
    default_message = "仅未使用的兑换码可作废"
    error_code = "REDEMPTION_CODE_NOT_REVOCABLE"


class RedemptionGenerationFailed(AppException):
    status_code = 500
    default_message = "兑换码生成失败，请重试"
    error_code = "REDEMPTION_CODE_GENERATION_FAILED"


class RedeemResult(TypedDict):
    plan_id: str
    plan_name: str
    period_start: datetime
    period_end: datetime
    duration_days: int
    source: str


def normalize_code(raw: str) -> str:
    """规范化：去空白/连字符、转大写，只保留字母数字。"""
    return "".join(ch for ch in raw.strip().upper() if ch.isalnum())


def hash_code(normalized: str) -> str:
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def generate_plaintext() -> str:
    """生成 `VP-XXXX-XXXX-XXXX` 形式的明文码。"""
    segments = [
        "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_SEGMENT_LEN))
        for _ in range(CODE_SEGMENTS)
    ]
    return "-".join([CODE_PREFIX, *segments])


def mask_code(plaintext: str) -> str:
    normalized = normalize_code(plaintext)
    return f"{CODE_PREFIX}-****-{normalized[-4:]}"


def _as_utc(moment: datetime) -> datetime:
    """SQLite 测试后端可能丢 tzinfo；统一按 UTC 处理。"""
    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


class RedemptionService:
    """兑换码生成、查询、作废与核销。"""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    # ===== 管理员：生成 / 查询 / 作废 =====

    async def generate(
        self,
        *,
        actor_id: uuid.UUID | None,
        plan_id: str,
        count: int,
        duration_days: int,
        expires_at: datetime | None = None,
        note: str | None = None,
    ) -> tuple[str, list[tuple[str, RedemptionCode]]]:
        """批量生成，返回 `(batch_id, [(明文, ORM行), ...])`。

        明文只在此返回值中出现一次，调用方（端点）负责立即返回给管理员。
        """
        if count < 1 or count > MAX_GENERATE_PER_BATCH:
            raise ValidationException(f"单批生成数量需在 1~{MAX_GENERATE_PER_BATCH} 之间")
        normalized_expiry = _as_utc(expires_at) if expires_at is not None else None
        batch_id = str(uuid.uuid4())

        for _attempt in range(3):
            plaintexts: list[str] = []
            seen: set[str] = set()
            while len(plaintexts) < count:
                candidate = generate_plaintext()
                normalized = normalize_code(candidate)
                if normalized in seen:
                    continue
                seen.add(normalized)
                plaintexts.append(candidate)

            async with self._session_factory() as session:
                plan = await session.get(Plan, plan_id)
                if plan is None:
                    raise NotFoundException(f"套餐不存在：{plan_id}", details={"plan_id": plan_id})
                if not plan.is_active:
                    raise ValidationException(
                        f"套餐已下架：{plan_id}", details={"plan_id": plan_id}
                    )

                rows: list[RedemptionCode] = []
                for plaintext in plaintexts:
                    normalized = normalize_code(plaintext)
                    row = RedemptionCode(
                        code_hash=hash_code(normalized),
                        code_hint=mask_code(plaintext),
                        plan_id=plan_id,
                        duration_days=duration_days,
                        status="unused",
                        expires_at=normalized_expiry,
                        created_by=actor_id,
                        batch_id=batch_id,
                        note=note,
                    )
                    session.add(row)
                    rows.append(row)
                try:
                    await session.commit()
                except IntegrityError:
                    # 哈希碰撞概率可忽略；若真发生则整批重生成（事务已回滚）。
                    await session.rollback()
                    logger.warning("redemption_code_hash_collision_retry", batch_id=batch_id)
                    continue
                logger.info(
                    "redemption_codes_generated",
                    batch_id=batch_id,
                    plan_id=plan_id,
                    count=count,
                    actor_id=str(actor_id) if actor_id else None,
                )
                # `created_at` 是 server_default：commit 后需 refresh 才能同步读取，
                # 否则异步 session 会在响应序列化时触发 lazy load（MissingGreenlet）。
                for row in rows:
                    await session.refresh(row)
                return batch_id, list(zip(plaintexts, rows, strict=True))

        raise RedemptionGenerationFailed()

    async def list_codes(
        self,
        *,
        status: str | None = None,
        plan_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[RedemptionCode], int]:
        async with self._session_factory() as session:
            conditions = []
            if status is not None:
                conditions.append(RedemptionCode.status == status)
            if plan_id is not None:
                conditions.append(RedemptionCode.plan_id == plan_id)

            total = await session.scalar(
                select(func.count()).select_from(RedemptionCode).where(*conditions)
            )
            rows = (
                await session.scalars(
                    select(RedemptionCode)
                    .where(*conditions)
                    .order_by(RedemptionCode.created_at.desc(), RedemptionCode.id)
                    .limit(limit)
                    .offset(offset)
                )
            ).all()
            return list(rows), int(total or 0)

    async def revoke(self, code_id: uuid.UUID) -> RedemptionCode:
        async with self._session_factory() as session:
            row = await session.get(RedemptionCode, code_id)
            if row is None:
                raise NotFoundException("兑换码不存在")
            if row.status != "unused":
                raise RedemptionCodeNotRevocable(details={"status": row.status})
            row.status = "revoked"
            await session.commit()
            await session.refresh(row)
            logger.info("redemption_code_revoked", code_id=str(code_id))
            return row

    # ===== 用户：核销 =====

    async def redeem(self, user_id: uuid.UUID, raw_code: str) -> RedeemResult:
        """核销一张卡密并开通/续期套餐。

        失败语义：
        - 400 `REDEMPTION_CODE_INVALID`：码不存在（不区分「格式错」与「查无此码」）；
        - 400 `REDEMPTION_CODE_EXPIRED`：码自身过期；
        - 409 `REDEMPTION_CODE_USED` / `REDEMPTION_CODE_REVOKED`：已被使用/作废。
        """
        normalized = normalize_code(raw_code)
        if len(normalized) != CODE_TOTAL_CHARS:
            raise RedemptionCodeInvalid()
        code_digest = hash_code(normalized)
        now = datetime.now(UTC)

        async with self._session_factory() as session:
            row = await session.scalar(
                select(RedemptionCode)
                .where(RedemptionCode.code_hash == code_digest)
                .with_for_update()
            )
            if row is None:
                raise RedemptionCodeInvalid()
            if row.status == "revoked":
                raise RedemptionCodeRevoked()
            if row.status == "redeemed":
                raise RedemptionCodeUsed()
            if row.expires_at is not None and _as_utc(row.expires_at) <= now:
                raise RedemptionCodeExpired()

            # 条件更新：并发下只有一个事务的 rowcount 为 1（数据库行锁裁决）。
            result = await session.execute(
                update(RedemptionCode)
                .where(RedemptionCode.id == row.id, RedemptionCode.status == "unused")
                .values(status="redeemed", redeemed_by=user_id, redeemed_at=now)
            )
            if getattr(result, "rowcount", 0) != 1:
                await session.rollback()
                raise RedemptionCodeUsed()

            plan = await session.get(Plan, row.plan_id)
            if plan is None:  # 理论上被 FK RESTRICT 挡住；兜底避免「码扣了套餐没开」
                await session.rollback()
                raise RedemptionCodeInvalid()

            duration_days = max(1, int(row.duration_days))
            new_end = now + timedelta(days=duration_days)

            active_subscription = await session.scalar(
                select(Subscription).where(
                    Subscription.user_id == user_id,
                    Subscription.status == "active",
                )
            )
            if active_subscription is not None:
                current_end = _as_utc(active_subscription.period_end)
                if active_subscription.plan_id == row.plan_id and current_end > now:
                    # 同套餐续期：在现有到期日上顺延，不损失剩余天数。
                    active_subscription.period_end = current_end + timedelta(days=duration_days)
                    subscription = active_subscription
                else:
                    active_subscription.status = "cancelled"
                    subscription = Subscription(
                        user_id=user_id,
                        plan_id=row.plan_id,
                        status="active",
                        period_start=now,
                        period_end=new_end,
                        seats_purchased=1,
                        source="redeem",
                        note=f"兑换码核销：{mask_code(normalized)} +{duration_days} 天",
                    )
                    session.add(subscription)
            else:
                subscription = Subscription(
                    user_id=user_id,
                    plan_id=row.plan_id,
                    status="active",
                    period_start=now,
                    period_end=new_end,
                    seats_purchased=1,
                    source="redeem",
                    note=f"兑换码核销：{mask_code(normalized)} +{duration_days} 天",
                )
                session.add(subscription)

            await session.commit()
            await session.refresh(subscription)
            logger.info(
                "redemption_code_redeemed",
                user_id=str(user_id),
                code_id=str(row.id),
                plan_id=row.plan_id,
                duration_days=duration_days,
            )
            return {
                "plan_id": row.plan_id,
                "plan_name": plan.name,
                "period_start": subscription.period_start,
                "period_end": subscription.period_end,
                "duration_days": duration_days,
                "source": subscription.source,
            }
