"""计费端点（Phase 2 · 计费套餐 Task 5；Issue #167 增补兑换码）。

## 端点

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/billing/usage` | 双通道 | 我的当前套餐与本月用量（含平台/自带模型分账） |
| `GET` | `/billing/usage/cost` | 双通道 | 按模型单价估算成本（USD） |
| `GET` | `/billing/usage/export` | 双通道 | 导出指定月份账单 CSV（汇总 + 明细） |
| `GET` | `/billing/plans` | **公开** | 套餐列表（定价页要用） |
| `POST` | `/billing/subscribe` | **admin only** | 手工开通/变更套餐 |
| `POST` | `/billing/redeem` | 登录用户 | 核销兑换码（Issue #167 Phase A） |
| `POST` | `/billing/redemption-codes` | **admin only** | 批量生成兑换码（明文只返回一次） |
| `GET` | `/billing/redemption-codes` | **admin only** | 兑换码列表（只含掩码，可筛选状态/套餐） |
| `POST` | `/billing/redemption-codes/{id}/revoke` | **admin only** | 作废未使用的兑换码 |

## 为什么 `plans` 是公开的

定价页要在登录前可看（用户先比价再注册）。套餐列表不含任何用户数据。

## 为什么 `subscribe` 只给 admin

普通用户能自己开通 = 免费升级到机构版。Phase A 的自助升级走兑换码：
码由管理员/渠道生成，用户在 `/billing/redeem` 核销——**钱的入口仍由运营控制**。

## 兑换码为什么是独立限流桶

`/billing/redeem` 是登录后可写的端点，必须防「拿一个账号暴力枚举卡密」。
它不属于任务/上传/搜索任何既有类别，所以单独加 `billing_redeem`（10 次/小时/用户或 IP）。
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin_user, get_current_user_or_api_key
from app.billing.export import build_usage_csv
from app.billing.services.plan_service import DEFAULT_PERIOD_DAYS, PlanService
from app.billing.services.redemption_service import RedemptionService
from app.db.models.billing import REDEMPTION_STATUSES, RedemptionCode
from app.db.models.user import User
from app.db.session import get_db
from app.schemas.billing import (
    GenerateRedemptionCodesOut,
    GenerateRedemptionCodesRequest,
    ModelCostOut,
    PlanOut,
    RedeemCodeOut,
    RedeemCodeRequest,
    RedemptionCodeOut,
    SubscribeRequest,
    SubscriptionOut,
    UsageOut,
)
from app.security.audit import record_audit

router = APIRouter(prefix="/billing", tags=["billing"])

#: 用量与套餐列表：双通道（网页 + 开放 API / MCP 都要能查）。
ApiUserDep = Annotated[User, Depends(get_current_user_or_api_key)]
#: 开通套餐：**admin only**（本轮无支付网关，见模块 docstring）。
AdminDep = Annotated[User, Depends(get_current_admin_user)]
DbDep = Annotated[AsyncSession, Depends(get_db)]


def _service(db: AsyncSession) -> PlanService:
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def _factory():  # type: ignore[no-untyped-def]
        yield db

    return PlanService(_factory)  # type: ignore[arg-type]


def _redemption_service(db: AsyncSession) -> RedemptionService:
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def _factory():  # type: ignore[no-untyped-def]
        yield db

    return RedemptionService(_factory)  # type: ignore[arg-type]


def _code_out(row: RedemptionCode) -> RedemptionCodeOut:
    return RedemptionCodeOut(
        code_id=row.id,
        code_hint=row.code_hint,
        plan_id=row.plan_id,
        duration_days=row.duration_days,
        status=row.status,
        expires_at=row.expires_at,
        redeemed_by=row.redeemed_by,
        redeemed_at=row.redeemed_at,
        batch_id=row.batch_id,
        note=row.note,
        created_at=row.created_at,
    )


@router.get("/usage", response_model=UsageOut, summary="我的套餐与本月用量")
async def get_usage(current_user: ApiUserDep, db: DbDep) -> UsageOut:
    """当前套餐 + 本月已用/剩余篇数。

    `reviews_remaining` 为 `null` 表示不限篇数（机构版）。
    前端进度条直接用这三个字段，不要自己算（口径在服务端）。
    """
    service = _service(db)
    usage = await service.get_usage(current_user.id)
    return UsageOut(**usage)  # type: ignore[arg-type]


@router.get("/usage/cost", response_model=ModelCostOut, summary="按模型单价估算成本")
async def get_usage_cost(
    current_user: ApiUserDep,
    db: DbDep,
    period: Annotated[str | None, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")] = None,
) -> ModelCostOut:
    """按模型公开单价估算本月成本（USD）。

    ## 这是估算，不是账单

    - 平台任务没有模型快照，按**平台默认模型**估算（fallback 时会偏）；
    - 历史任务没有输入/输出拆分，按配置的输出占比拆分并标记；
    - 未收录单价的模型不按 0 计，单独返回 `unpriced_tokens`；
    - 不含厂商折扣、缓存命中、批处理优惠，也不做汇率换算。
    """
    service = _service(db)
    data = await service.model_cost_estimate(current_user.id, period_key=period)
    return ModelCostOut(**data)  # type: ignore[arg-type]


@router.get("/usage/export", summary="导出模型用量账单（CSV）")
async def export_usage(
    current_user: ApiUserDep,
    db: DbDep,
    period: Annotated[str | None, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")] = None,
) -> Response:
    """导出指定月份（默认本月）的用量账单。

    ## 为什么是 CSV 而不是 Excel

    不引入 openpyxl 之类的重依赖；CSV 带 BOM，中文 Excel 直接双击不乱码，
    也方便财务/脚本二次处理。

    ## 为什么同时有汇总和明细

    用户看汇总，对账看明细。两者放在同一文件里用「类型」列区分，
    避免两个文件数字对不上。

    ## 鉴权

    与 `/usage` 一致走双通道（JWT / 开放 API Key），但只导出**当前用户**
    自己的任务；管理员也不能借这个端点读别人的账单。
    """
    service = _service(db)
    data = await service.model_usage_export(current_user.id, period_key=period)
    period_key = str(data["period_key"])
    summary = {
        "platform": data["platform"],
        "byok": data["byok"],
        "total": data["total"],
    }
    body = build_usage_csv(period_key, summary, data["rows"])  # type: ignore[arg-type]
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="veripaper-usage-{period_key}.csv"',
            "X-Content-Type-Options": "nosniff",
            # CSV 含用户数据，禁止任何中间层缓存
            "Cache-Control": "no-store",
        },
    )


@router.get("/plans", response_model=list[PlanOut], summary="套餐列表（公开）")
async def list_plans(db: DbDep) -> list[PlanOut]:
    """上架套餐（按价格升序）。**无需鉴权** —— 定价页要能登录前展示。"""
    service = _service(db)
    plans = await service.list_active_plans()
    return [
        PlanOut(
            plan_id=plan.id,
            name=plan.name,
            monthly_reviews=plan.monthly_reviews,
            max_workspaces=plan.max_workspaces,
            max_seats_per_workspace=plan.max_seats_per_workspace,
            allow_api_access=plan.allow_api_access,
            allow_team=plan.allow_team,
            price_cents=plan.price_cents,
            description=plan.description,
            max_documents_per_task=service.max_documents_for_plan(plan.id),
        )
        for plan in plans
    ]


@router.post(
    "/subscribe", response_model=SubscriptionOut, status_code=201, summary="开通/变更套餐（管理员）"
)
async def subscribe(
    payload: SubscribeRequest,
    current_admin: AdminDep,
    db: DbDep,
    request: Request,
) -> SubscriptionOut:
    """手工开通或变更套餐（**仅管理员**）。

    `note` 会落库，用于回答「这个用户的专业版是谁开的、为什么」。
    """
    service = _service(db)
    try:
        subscription = await service.subscribe(
            payload.user_id,
            payload.plan_id,
            note=payload.note or f"由管理员 {current_admin.username} 手工开通",
            days=payload.days or DEFAULT_PERIOD_DAYS,
            seats=payload.seats,
        )
    except ValueError as exc:
        message = str(exc)
        status = 404 if "不存在" in message else 400
        raise HTTPException(status_code=status, detail=message) from exc
    await record_audit(
        db,
        actor_id=current_admin.id,
        actor_name=current_admin.username,
        action="subscription.subscribe",
        target_type="subscription",
        target_id=subscription.id,
        metadata={
            "user_id": str(payload.user_id),
            "plan_id": payload.plan_id,
            "days": payload.days or DEFAULT_PERIOD_DAYS,
            "seats": payload.seats,
        },
        request=request,
    )
    return SubscriptionOut(
        subscription_id=subscription.id,
        user_id=subscription.user_id,
        plan_id=subscription.plan_id,
        status=subscription.status,
        period_start=subscription.period_start,
        period_end=subscription.period_end,
        seats_purchased=subscription.seats_purchased,
        source=subscription.source,
        note=subscription.note,
    )


@router.post("/cancel/{user_id}", status_code=204, summary="取消套餐（管理员）")
async def cancel_subscription(
    user_id: UUID, current_admin: AdminDep, db: DbDep, request: Request
) -> None:
    """取消某用户的订阅（回落免费档）。仅管理员。"""
    service = _service(db)
    await service.cancel(user_id)
    await record_audit(
        db,
        actor_id=current_admin.id,
        actor_name=current_admin.username,
        action="subscription.cancel",
        target_type="subscription",
        target_id=user_id,
        metadata={"user_id": str(user_id)},
        request=request,
    )


# ===== 兑换码（Issue #167 Phase A）=====


@router.post(
    "/redemption-codes",
    response_model=GenerateRedemptionCodesOut,
    status_code=201,
    summary="批量生成兑换码（管理员；明文只返回一次）",
)
async def generate_redemption_codes(
    payload: GenerateRedemptionCodesRequest,
    current_admin: AdminDep,
    db: DbDep,
    request: Request,
) -> GenerateRedemptionCodesOut:
    """批量生成卡密，**明文仅在本响应出现一次**，之后库里只有 SHA-256。

    生成即完成：码生成了就是有效的，作废要走 `POST /redemption-codes/{id}/revoke`。
    """
    service = _redemption_service(db)
    batch_id, rows = await service.generate(
        actor_id=current_admin.id,
        plan_id=payload.plan_id,
        count=payload.count,
        duration_days=payload.duration_days,
        expires_at=payload.expires_at,
        note=payload.note,
    )
    await record_audit(
        db,
        actor_id=current_admin.id,
        actor_name=current_admin.username,
        action="billing.redemption_codes.generate",
        target_type="redemption_code",
        target_id=batch_id,
        metadata={
            "batch_id": batch_id,
            "plan_id": payload.plan_id,
            "count": payload.count,
            "duration_days": payload.duration_days,
            "expires_at": payload.expires_at.isoformat() if payload.expires_at else None,
        },
        request=request,
    )
    return GenerateRedemptionCodesOut(
        batch_id=batch_id,
        codes=[plaintext for plaintext, _row in rows],
        items=[_code_out(row) for _plaintext, row in rows],
    )


@router.get(
    "/redemption-codes",
    response_model=list[RedemptionCodeOut],
    summary="兑换码列表（管理员；只含掩码）",
)
async def list_redemption_codes(
    current_admin: AdminDep,
    db: DbDep,
    status: Annotated[
        str | None, Query(pattern="^(" + "|".join(REDEMPTION_STATUSES) + ")$")
    ] = None,
    plan_id: Annotated[str | None, Query(max_length=32)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[RedemptionCodeOut]:
    """按状态/套餐筛选兑换码；明文不可见（只返回 `code_hint` 掩码）。"""
    service = _redemption_service(db)
    rows, _total = await service.list_codes(
        status=status, plan_id=plan_id, limit=limit, offset=offset
    )
    return [_code_out(row) for row in rows]


@router.post(
    "/redemption-codes/{code_id}/revoke",
    response_model=RedemptionCodeOut,
    summary="作废未使用的兑换码（管理员）",
)
async def revoke_redemption_code(
    code_id: UUID,
    current_admin: AdminDep,
    db: DbDep,
    request: Request,
) -> RedemptionCodeOut:
    """作废未使用的码（已核销/已作废 → 409）。"""
    service = _redemption_service(db)
    row = await service.revoke(code_id)
    await record_audit(
        db,
        actor_id=current_admin.id,
        actor_name=current_admin.username,
        action="billing.redemption_codes.revoke",
        target_type="redemption_code",
        target_id=row.id,
        metadata={"code_hint": row.code_hint, "plan_id": row.plan_id},
        request=request,
    )
    return _code_out(row)


@router.post("/redeem", response_model=RedeemCodeOut, summary="核销兑换码（登录用户）")
async def redeem_code(
    payload: RedeemCodeRequest,
    current_user: ApiUserDep,
    db: DbDep,
    request: Request,
) -> RedeemCodeOut:
    """核销卡密并开通/续期套餐（自助升级）。

    - 同套餐未到期：在当前到期日上顺延（不损失剩余天数）；
    - 换套餐或已到期：旧订阅 cancelled，新建 active 订阅（`source='redeem'`）。

    幂等性：同一张码第二次核销返回 409 `REDEMPTION_CODE_USED`，不会重复加时长。
    """
    service = _redemption_service(db)
    result = await service.redeem(current_user.id, payload.code)
    await record_audit(
        db,
        actor_id=current_user.id,
        actor_name=current_user.username,
        action="billing.redeem",
        target_type="subscription",
        target_id=current_user.id,
        metadata={
            "plan_id": result["plan_id"],
            "duration_days": result["duration_days"],
            "period_end": result["period_end"].isoformat(),
        },
        request=request,
    )
    return RedeemCodeOut(
        plan_id=result["plan_id"],
        plan_name=result["plan_name"],
        period_start=result["period_start"],
        period_end=result["period_end"],
        duration_days=result["duration_days"],
        source=result["source"],
    )


#: 让 `Any` 导入不被 lint 判为未使用（FastAPI 依赖签名里的 `Any`）
__all__ = ["router"]
_ = Any
