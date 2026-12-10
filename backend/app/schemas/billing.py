"""计费相关 Pydantic 契约（Phase 2 · 计费套餐）。

## 关键字段语义

| 字段 | 说明 |
| --- | --- |
| `monthly_reviews` | `-1` = 不限（机构版） |
| `reviews_remaining` | `null` = 不限；否则 `max(0, limit - used)` |
| `price_cents` | 分；0 = 免费。**前端除以 100 显示元** |

**为什么用「分」而不是「元」**：浮点金额会出现 `19.99 * 100 = 1998.9999` 这类
精度问题。整型分是支付行业标准做法。
"""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class PlanOut(BaseModel):
    """套餐（公开信息，不含任何用户数据）。"""

    model_config = ConfigDict(from_attributes=True)

    plan_id: str
    name: str
    monthly_reviews: int = Field(description="每月篇数；-1 = 不限")
    max_workspaces: int
    max_seats_per_workspace: int
    allow_api_access: bool
    allow_team: bool
    price_cents: int = Field(description="月费（分）；0 = 免费")
    description: str | None = None
    max_documents_per_task: int = Field(default=50, description="平台模型单次任务文献篇数上限")


class ModelUsageBucket(BaseModel):
    """一个模型来源的任务数与 token 数。"""

    tasks: int = Field(default=0, description="本月任务数")
    tokens: int = Field(default=0, description="本月消耗 token（含失败任务的真实消耗）")


class ModelUsageOut(BaseModel):
    """平台模型 / 自带模型的分账（Issue #15 P2）。

    口径是**任务创建时**的 `is_byok`，不是当前凭据状态：
    凭据删除后，历史 BYOK 任务仍算在 `byok` 里。
    """

    period_key: str = Field(description="用量周期 YYYY-MM（UTC）")
    platform: ModelUsageBucket
    byok: ModelUsageBucket
    total: ModelUsageBucket


class ModelCostRow(BaseModel):
    """一个模型的本月估算成本。

    `total_cost` 为 `null` 表示**未收录单价**（不是免费）；
    前端必须显示「未收录」，并且不能把它算进合计。
    """

    provider: str
    model: str
    is_byok: bool
    model_source: str = Field(
        description="task_snapshot = 任务快照；platform_default = 平台默认模型估算"
    )
    tasks: int
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    input_cost: str | None
    output_cost: str | None
    total_cost: str | None
    input_price_per_mtok: str | None
    output_price_per_mtok: str | None
    priced: bool
    split_estimated: bool = Field(description="输入/输出拆分是否为估算（历史任务）")


class ModelCostOut(BaseModel):
    """按模型单价估算的成本（USD）。

    这是**估算**：不含厂商折扣 / 缓存命中 / 批处理优惠，也不做汇率换算。
    """

    period_key: str
    currency: str = "USD"
    total_cost: str = Field(description="已收录单价部分的合计（USD，6 位小数）")
    unpriced_tokens: int = Field(description="未收录单价的 token，未计入 total_cost")
    split_estimated_tokens: int = Field(description="按输出占比估算拆分的 token")
    models: list[ModelCostRow]


class UsageOut(BaseModel):
    """我的用量 + **当前套餐权益**（2026-10-26 套餐页重设计扩充）。

    前端进度条直接用这三个字段，**不要自己算** —— 口径（自然月、UTC）
    在服务端定义，前端重算必然漂移。

    ## `period_key` 与 `period_end` 不是一回事（别混用）

    | 字段 | 含义 | 例子 |
    | --- | --- | --- |
    | `period_key` | **用量**周期（自然月，篇数按月重置） | `2026-10` |
    | `period_end` | **订阅**到期日（购买日 + N 天） | `2026-11-22` |

    只给 `period_key` 会让用户以为「10 月底才续费」，而订阅可能 11 月就到期。
    免费档没有订阅行 → `period_end` 为 `null`（不是编一个假日期）。
    """

    period_key: str = Field(description="用量周期 YYYY-MM（UTC 年月）")
    reviews_used: int
    monthly_reviews: int = Field(description="本月额度；-1 = 不限")
    reviews_remaining: int | None = Field(default=None, description="剩余篇数；null = 不限")
    plan_id: str
    plan_name: str

    # ===== 当前套餐权益（「当前套餐」卡直接渲染，前端不再自己拼第二份配置）=====
    allow_team: bool = Field(default=False, description="是否含团队协作")
    allow_api_access: bool = Field(default=False, description="是否含开放 API")
    max_workspaces: int = Field(default=0, description="可创建工作区上限")
    max_seats_per_workspace: int = Field(default=0, description="单工作区席位上限")
    price_cents: int = Field(default=0, description="月费（分）；0 = 免费")
    max_documents_per_task: int = Field(default=50, description="平台模型单次任务文献篇数上限")

    # ===== 订阅信息（与用量周期区分）=====
    period_end: datetime | None = Field(default=None, description="订阅到期时间；免费档为 null")
    seats_purchased: int | None = Field(default=None, description="已购席位数；免费档为 null")

    # ===== 模型用量分账（Issue #15 P2）=====
    model_usage: ModelUsageOut = Field(description="平台模型 / 自带模型的 token 与任务数")


class SubscribeRequest(BaseModel):
    """手工开通/变更套餐（仅管理员）。"""

    model_config = ConfigDict(extra="forbid")

    user_id: uuid.UUID = Field(description="目标用户")
    plan_id: str = Field(min_length=1, max_length=32, description="套餐标识")
    note: str | None = Field(default=None, max_length=500, description="开通原因（对账依据）")
    days: int | None = Field(default=None, ge=1, le=3650, description="周期天数；默认 30")
    seats: int = Field(default=1, ge=1, le=1000, description="购买席位数")


class SubscriptionOut(BaseModel):
    """订阅信息。"""

    model_config = ConfigDict(from_attributes=True)

    subscription_id: uuid.UUID
    user_id: uuid.UUID
    plan_id: str
    status: str
    period_start: datetime
    period_end: datetime
    seats_purchased: int
    source: str = Field(description="manual / payment / redeem")
    note: str | None = None


# ===== 兑换码（Issue #167 Phase A：最小可用自助变现）=====


class GenerateRedemptionCodesRequest(BaseModel):
    """批量生成兑换码（仅管理员）。"""

    model_config = ConfigDict(extra="forbid")

    plan_id: str = Field(min_length=1, max_length=32, description="兑换后开通的套餐")
    count: int = Field(default=1, ge=1, le=100, description="本批生成数量（上限 100）")
    duration_days: int = Field(default=30, ge=1, le=3650, description="每张码开通/续期天数")
    expires_at: datetime | None = Field(
        default=None, description="码自身的过期时间；null = 永久有效"
    )
    note: str | None = Field(default=None, max_length=200, description="生成备注（渠道/订单号）")


class RedemptionCodeOut(BaseModel):
    """兑换码记录（**不含明文**，仅掩码）。"""

    model_config = ConfigDict(extra="forbid")

    code_id: uuid.UUID
    code_hint: str
    plan_id: str
    duration_days: int
    status: str = Field(description="unused / redeemed / revoked")
    expires_at: datetime | None = None
    redeemed_by: uuid.UUID | None = None
    redeemed_at: datetime | None = None
    batch_id: str | None = None
    note: str | None = None
    created_at: datetime


class GenerateRedemptionCodesOut(BaseModel):
    """生成结果：明文码只在这里返回一次。"""

    model_config = ConfigDict(extra="forbid")

    batch_id: str
    codes: list[str] = Field(description="明文兑换码，仅本次返回；请立即交予购买人并妥善保存")
    items: list[RedemptionCodeOut]


class RedeemCodeRequest(BaseModel):
    """核销兑换码。"""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=4, max_length=64, description="兑换码明文（大小写/连字符不敏感）")


class RedeemCodeOut(BaseModel):
    """核销结果（最新订阅快照）。"""

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    plan_name: str
    period_start: datetime
    period_end: datetime
    duration_days: int = Field(description="本次兑换增加的时长（含续期天数）")
    source: str = "redeem"
