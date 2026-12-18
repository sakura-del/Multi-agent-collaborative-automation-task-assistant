"""后台管理控制台契约（Issue #12）。

## 与用户侧契约的分工

- 用户侧 `/tasks` 只返回自己的任务，用 `X-Total-Count` 头传总数；
- 管理端要跨用户聚合，**总数直接进 body**（`total` + `items`）——
  管理页同时要看「筛出来多少条」和「全站多少条」，头部传参在这里反而累赘。

## 口径必须写进字段名

管理看板最容易骗人的是「分子分母不一致」：失败率的分母是**已结束**任务
（completed/failed/cancelled），不是全部任务（含在跑的）。所以字段名直接
带口径（`failed_in_window` / `finished_in_window`），前端提示文案与之对齐。
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class AdminUserStats(BaseModel):
    """用户维度（窗口内活跃 = 在窗口内提交过任务的去重用户数）。"""

    model_config = ConfigDict(extra="forbid")

    total: int
    new_in_window: int
    active_in_window: int


class AdminTaskStats(BaseModel):
    """任务维度。`by_status` 是**全站当前分布**（不限窗口）。"""

    model_config = ConfigDict(extra="forbid")

    total: int
    created_in_window: int
    by_status: dict[str, int] = Field(default_factory=dict)
    failed_in_window: int
    finished_in_window: int
    failure_rate: float = Field(ge=0.0, le=1.0)
    pending_action: int


class AdminOverviewOut(BaseModel):
    """后台首页 KPI（一次请求拿全，避免首屏 6 个并发）。"""

    model_config = ConfigDict(extra="forbid")

    days: int
    users: AdminUserStats
    tasks: AdminTaskStats
    tokens_used_in_window: int
    byok_tasks_in_window: int
    byok_ratio: float = Field(ge=0.0, le=1.0)
    active_credentials: int


class AdminTaskRow(BaseModel):
    """跨用户任务行（只读，管理端不提供代操作）。"""

    model_config = ConfigDict(extra="forbid")

    task_id: uuid.UUID
    title: str
    status: str
    owner_id: uuid.UUID
    owner_username: str
    is_byok: bool = False
    model_label: str | None = Field(default=None, description="模型快照的可读标签；平台任务为 None")
    used_tokens: int = 0
    created_at: datetime | None = None
    updated_at: datetime | None = None


class AdminTaskPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    items: list[AdminTaskRow] = Field(default_factory=list)


class AdminUserRow(BaseModel):
    """用户行：含套餐与用量计数（管理端最常问的三个数）。"""

    model_config = ConfigDict(extra="forbid")

    user_id: uuid.UUID
    username: str
    email: str
    role: str
    is_active: bool
    created_at: datetime | None = None
    plan_name: str | None = None
    task_count: int = 0
    credential_count: int = 0


class AdminUserPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    items: list[AdminUserRow] = Field(default_factory=list)


class AdminAuditRow(BaseModel):
    """一条审计记录（只读；metadata 不含敏感值）。"""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    actor_id: uuid.UUID | None = None
    actor_name: str
    action: str
    target_type: str
    target_id: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    ip: str | None = None
    created_at: datetime | None = None


class AdminAuditPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    items: list[AdminAuditRow] = Field(default_factory=list)


class AdminFunnelChannelOut(BaseModel):
    """按推广渠道（utm_source）拆分的漏斗（Issue #168）。

    口径：`utm_source` 为空字符串表示「直接访问/未归因」。
    渠道归因来自前端 `growth.ts` 采集的 UTM（存 sessionStorage 并随事件 meta 上报），
    用户/任务表没有渠道字段——所以这里按 `analytics_event.meta.utm_source` 聚合。
    """

    model_config = ConfigDict(extra="forbid")

    utm_source: str
    visitors: int
    registered_users: int
    task_creators: int
    task_completed_users: int


class AdminFunnelOut(BaseModel):
    """推广转化漏斗统计（Issue #61 P2-10）。"""

    model_config = ConfigDict(extra="forbid")

    days: int
    landing_visitors: int
    demo_views: int
    register_views: int
    registered_users: int
    task_creators: int
    task_completed_users: int
    demo_task_clicks: int
    channels: list[AdminFunnelChannelOut] = Field(
        default_factory=list, description="按 utm_source 分组的渠道漏斗（Issue #168）"
    )


class AdminErrorGroupOut(BaseModel):
    """异常聚合组（Issue #168）：同一 fingerprint 的异常合并显示。"""

    model_config = ConfigDict(extra="forbid")

    fingerprint: str
    source: str = Field(description="上报来源：frontend / backend")
    error_type: str
    message: str
    route: str | None = None
    app_version: str | None = None
    count: int
    first_seen: datetime
    last_seen: datetime


class AdminErrorsOut(BaseModel):
    """异常监控面板响应（Issue #168）。"""

    model_config = ConfigDict(extra="forbid")

    days: int
    total_reports: int
    groups: list[AdminErrorGroupOut] = Field(default_factory=list)


class AdminFeedbackAttachmentOut(BaseModel):
    """后台可见的反馈附件签名视图。"""

    model_config = ConfigDict(extra="forbid")

    id: str
    filename: str
    content_type: str
    kind: Literal["image", "video"]
    size: int
    url: str


class AdminFeedbackRow(BaseModel):
    """用户站内反馈列表行（Issue #61 P2-11）。"""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    user_id: uuid.UUID
    username: str
    email: str
    category: str
    content: str
    page_path: str | None = None
    attachments: list[AdminFeedbackAttachmentOut] = Field(default_factory=list)
    status: str
    created_at: datetime | None = None


class AdminFeedbackPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    items: list[AdminFeedbackRow] = Field(default_factory=list)
