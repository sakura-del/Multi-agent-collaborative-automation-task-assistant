"""后台管理控制台（Issue #12）：全站 KPI + 跨用户任务/用户列表。

## 只读原则

管理端**只读**：不代用户改任务、不代删数据。需要人工处置时走用户侧已有的
控制命令（pause/resume/cancel/replan），保持「谁能操作谁负责」的审计边界。
唯一例外是已有的 BYOK 看板与套餐开通（各自独立端点）。

## 为什么 KPI 一次请求返回

首页 6 张卡如果各发一个请求，首屏要等 6 个 RTT，且数字之间自然不同步
（用户数比任务数晚 300ms → 看着像 bug）。聚合在一个事务里查，数字同快照。

## 为什么按 `created_at` 而不是 `completed_at` 划窗口

「这周失败率」的直觉是「这周提交的任务里失败了多少」，而不是「这周完成的
任务里失败了多少」——后者会把积压的旧任务算进来，且周一早上分母接近 0。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin_user
from app.db.models.analytics import AnalyticsEvent, UserFeedback
from app.db.models.audit import AuditLog
from app.db.models.billing import Plan, Subscription
from app.db.models.llm_credential import LLMCredential
from app.db.models.task import Task
from app.db.models.user import User
from app.db.session import get_db
from app.schemas.admin_console import (
    AdminAuditPage,
    AdminAuditRow,
    AdminErrorGroupOut,
    AdminErrorsOut,
    AdminFeedbackAttachmentOut,
    AdminFeedbackPage,
    AdminFeedbackRow,
    AdminFunnelChannelOut,
    AdminFunnelOut,
    AdminOverviewOut,
    AdminTaskPage,
    AdminTaskRow,
    AdminTaskStats,
    AdminUserPage,
    AdminUserRow,
    AdminUserStats,
)
from app.services import monitoring_service

router = APIRouter(prefix="/admin/console", tags=["admin"])

AdminDep = Annotated[User, Depends(get_current_admin_user)]
DbDep = Annotated[AsyncSession, Depends(get_db)]

#: 已结束状态（失败率分母）
_FINISHED = ("completed", "failed", "cancelled")
#: 需要人处理的状态（首页「待处理」卡）
_PENDING = ("waiting_approval", "waiting_human")


@router.get("/overview", response_model=AdminOverviewOut, summary="后台 KPI 概览")
async def overview(
    _admin: AdminDep,
    db: DbDep,
    days: Annotated[int, Query(ge=1, le=90, description="统计窗口（天）")] = 7,
) -> AdminOverviewOut:
    since = datetime.now(UTC) - timedelta(days=days)

    users_total = await db.scalar(select(func.count()).select_from(User)) or 0
    users_new = (
        await db.scalar(select(func.count()).select_from(User).where(User.created_at >= since)) or 0
    )
    users_active = (
        await db.scalar(
            select(func.count(func.distinct(Task.user_id))).where(Task.created_at >= since)
        )
        or 0
    )

    tasks_total = await db.scalar(select(func.count()).select_from(Task)) or 0
    tasks_window = (
        await db.scalar(select(func.count()).select_from(Task).where(Task.created_at >= since)) or 0
    )
    status_rows = (await db.execute(select(Task.status, func.count()).group_by(Task.status))).all()
    by_status = {str(status): int(count) for status, count in status_rows}

    failed_window = (
        await db.scalar(
            select(func.count())
            .select_from(Task)
            .where(Task.status == "failed", Task.created_at >= since)
        )
        or 0
    )
    finished_window = (
        await db.scalar(
            select(func.count())
            .select_from(Task)
            .where(Task.status.in_(_FINISHED), Task.created_at >= since)
        )
        or 0
    )
    pending_action = (
        await db.scalar(select(func.count()).select_from(Task).where(Task.status.in_(_PENDING)))
        or 0
    )

    tokens_window = (
        await db.scalar(
            select(func.coalesce(func.sum(Task.used_tokens), 0)).where(Task.created_at >= since)
        )
        or 0
    )
    byok_window = (
        await db.scalar(
            select(func.count())
            .select_from(Task)
            .where(Task.is_byok.is_(True), Task.created_at >= since)
        )
        or 0
    )
    active_credentials = (
        await db.scalar(
            select(func.count()).select_from(LLMCredential).where(LLMCredential.status == "active")
        )
        or 0
    )

    return AdminOverviewOut(
        days=days,
        users=AdminUserStats(
            total=users_total, new_in_window=users_new, active_in_window=users_active
        ),
        tasks=AdminTaskStats(
            total=tasks_total,
            created_in_window=tasks_window,
            by_status=by_status,
            failed_in_window=failed_window,
            finished_in_window=finished_window,
            failure_rate=(failed_window / finished_window) if finished_window else 0.0,
            pending_action=pending_action,
        ),
        tokens_used_in_window=int(tokens_window),
        byok_tasks_in_window=byok_window,
        byok_ratio=(byok_window / tasks_window) if tasks_window else 0.0,
        active_credentials=active_credentials,
    )


def _model_label(snapshot: Any) -> str | None:
    """快照 → 可读标签；平台任务（无快照）返回 None。"""
    if not isinstance(snapshot, dict):
        return None
    name = str(snapshot.get("name") or "").strip()
    model = str(snapshot.get("model") or "").strip()
    if name and model:
        return f"{name}（{model}）"
    return name or model or None


@router.get("/tasks", response_model=AdminTaskPage, summary="跨用户任务列表（只读）")
async def list_all_tasks(
    _admin: AdminDep,
    db: DbDep,
    status: Annotated[str | None, Query(max_length=32, description="单状态筛选")] = None,
    q: Annotated[str | None, Query(max_length=100, description="标题关键词")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminTaskPage:
    base = select(Task, User.username).join(User, User.id == Task.user_id)
    count_query = select(func.count()).select_from(Task).join(User, User.id == Task.user_id)
    if status:
        base = base.where(Task.status == status)
        count_query = count_query.where(Task.status == status)
    if q:
        pattern = f"%{q.strip()}%"
        base = base.where(Task.title.ilike(pattern))
        count_query = count_query.where(Task.title.ilike(pattern))

    total = int(await db.scalar(count_query) or 0)
    rows = (
        await db.execute(base.order_by(Task.created_at.desc()).offset(offset).limit(limit))
    ).all()
    items = [
        AdminTaskRow(
            task_id=task.id,
            title=task.title,
            status=task.status,
            owner_id=task.user_id,
            owner_username=username,
            is_byok=bool(task.is_byok),
            model_label=_model_label(task.model_snapshot),
            used_tokens=int(task.used_tokens or 0),
            created_at=task.created_at,
            updated_at=task.updated_at,
        )
        for task, username in rows
    ]
    return AdminTaskPage(total=total, items=items)


@router.get("/users", response_model=AdminUserPage, summary="用户列表（只读）")
async def list_users(
    _admin: AdminDep,
    db: DbDep,
    q: Annotated[str | None, Query(max_length=100, description="用户名/邮箱关键词")] = None,
    role: Annotated[Literal["admin", "user"] | None, Query(description="角色筛选")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminUserPage:
    # 套餐名（同一用户同时只有一条 active 订阅，见 Subscription 模型）
    active_plan = (
        select(Subscription.user_id.label("user_id"), Plan.name.label("plan_name"))
        .join(Plan, Plan.id == Subscription.plan_id)
        .where(Subscription.status == "active")
        .subquery()
    )
    task_counts = (
        select(Task.user_id.label("user_id"), func.count().label("task_count"))
        .group_by(Task.user_id)
        .subquery()
    )
    cred_counts = (
        select(LLMCredential.user_id.label("user_id"), func.count().label("credential_count"))
        .group_by(LLMCredential.user_id)
        .subquery()
    )

    base = (
        select(
            User,
            active_plan.c.plan_name,
            func.coalesce(task_counts.c.task_count, 0),
            func.coalesce(cred_counts.c.credential_count, 0),
        )
        .outerjoin(active_plan, active_plan.c.user_id == User.id)
        .outerjoin(task_counts, task_counts.c.user_id == User.id)
        .outerjoin(cred_counts, cred_counts.c.user_id == User.id)
    )
    count_base = select(func.count()).select_from(User)
    if q:
        pattern = f"%{q.strip()}%"
        cond = User.username.ilike(pattern) | User.email.ilike(pattern)
        base = base.where(cond)
        count_base = count_base.where(cond)
    if role:
        base = base.where(User.role == role)
        count_base = count_base.where(User.role == role)

    total = int(await db.scalar(count_base) or 0)
    rows = (
        await db.execute(base.order_by(User.created_at.desc()).offset(offset).limit(limit))
    ).all()
    items = [
        AdminUserRow(
            user_id=user.id,
            username=user.username,
            email=user.email,
            role=user.role,
            is_active=bool(user.is_active),
            created_at=user.created_at,
            plan_name=plan_name,
            task_count=int(task_count or 0),
            credential_count=int(credential_count or 0),
        )
        for user, plan_name, task_count, credential_count in rows
    ]
    return AdminUserPage(total=total, items=items)


@router.get("/audit", response_model=AdminAuditPage, summary="审计日志（只读）")
async def list_audit(
    _admin: AdminDep,
    db: DbDep,
    action: Annotated[
        str | None, Query(max_length=64, description="动作键，如 credential.create")
    ] = None,
    target_type: Annotated[str | None, Query(max_length=32)] = None,
    actor: Annotated[str | None, Query(max_length=64, description="操作者用户名关键词")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminAuditPage:
    """关键操作留痕（凭据/计费），按时间倒序。"""
    base: Select[Any] = select(AuditLog)
    count_query: Select[Any] = select(func.count()).select_from(AuditLog)
    filters = []
    if action:
        filters.append(AuditLog.action == action)
    if target_type:
        filters.append(AuditLog.target_type == target_type)
    if actor:
        filters.append(AuditLog.actor_name.ilike(f"%{actor.strip()}%"))
    for cond in filters:
        base = base.where(cond)
        count_query = count_query.where(cond)

    total = int(await db.scalar(count_query) or 0)
    rows = (
        (await db.execute(base.order_by(AuditLog.created_at.desc()).offset(offset).limit(limit)))
        .scalars()
        .all()
    )
    return AdminAuditPage(
        total=total,
        items=[
            AdminAuditRow(
                id=row.id,
                actor_id=row.actor_id,
                actor_name=row.actor_name,
                action=row.action,
                target_type=row.target_type,
                target_id=row.target_id,
                metadata=row.metadata_json or {},
                ip=row.ip,
                created_at=row.created_at,
            )
            for row in rows
        ],
    )


@router.get("/funnel", response_model=AdminFunnelOut, summary="推广漏斗统计（只读）")
async def get_funnel(
    _admin: AdminDep,
    db: DbDep,
    days: Annotated[int, Query(ge=1, le=90, description="统计窗口（天）")] = 7,
) -> AdminFunnelOut:
    """统计最近 N 天内「落地页访客 → 注册页 → 建号 → 建任务 → 任务完成」漏斗。"""
    since = datetime.now(UTC) - timedelta(days=days)

    async def _distinct_visitors(event_name: str) -> int:
        val = await db.scalar(
            select(func.count(func.distinct(AnalyticsEvent.visitor_id))).where(
                AnalyticsEvent.event_name == event_name,
                AnalyticsEvent.created_at >= since,
            )
        )
        return int(val or 0)

    landing_visitors = await _distinct_visitors("landing_view")
    demo_views = await _distinct_visitors("demo_view")
    register_views = await _distinct_visitors("register_view")
    demo_task_clicks = await _distinct_visitors("demo_task_clicked")

    registered_users = int(
        await db.scalar(select(func.count()).select_from(User).where(User.created_at >= since)) or 0
    )
    task_creators = int(
        await db.scalar(
            select(func.count(func.distinct(Task.user_id))).where(Task.created_at >= since)
        )
        or 0
    )
    task_completed_users = int(
        await db.scalar(
            select(func.count(func.distinct(Task.user_id))).where(
                Task.status == "completed",
                Task.created_at >= since,
            )
        )
        or 0
    )

    # 渠道拆解（Issue #168）：用户/任务表没有渠道字段，归因只能来自
    # analytics_event.meta["utm_source"]（前端 growth.ts 采集并与每个事件一起上报）。
    # 一次查询后在内存分组：近期事件量级小（7 天几百条），分开查反而 4 次往返。
    channel_events = ("landing_view", "auth_success", "task_created", "task_completed")
    channel_rows = (
        await db.execute(
            select(
                AnalyticsEvent.event_name,
                AnalyticsEvent.visitor_id,
                AnalyticsEvent.user_id,
                AnalyticsEvent.meta,
            )
            .where(
                AnalyticsEvent.created_at >= since,
                AnalyticsEvent.event_name.in_(channel_events),
            )
            .order_by(AnalyticsEvent.created_at.desc())
            .limit(20_000)
        )
    ).all()
    buckets: dict[str, dict[str, set[str]]] = {}
    for event_name, visitor_id, user_id, meta in channel_rows:
        source = ""
        if isinstance(meta, dict) and meta.get("utm_source"):
            source = str(meta["utm_source"]).strip()[:64]
        bucket = buckets.setdefault(
            source,
            {
                "visitors": set(),
                "registered_users": set(),
                "task_creators": set(),
                "task_completed_users": set(),
            },
        )
        if event_name == "landing_view" and visitor_id:
            bucket["visitors"].add(str(visitor_id))
        elif event_name == "auth_success" and user_id:
            bucket["registered_users"].add(str(user_id))
        elif event_name == "task_created" and user_id:
            bucket["task_creators"].add(str(user_id))
        elif event_name == "task_completed" and user_id:
            bucket["task_completed_users"].add(str(user_id))
    channels = sorted(
        (
            AdminFunnelChannelOut(
                utm_source=source,
                visitors=len(bucket["visitors"]),
                registered_users=len(bucket["registered_users"]),
                task_creators=len(bucket["task_creators"]),
                task_completed_users=len(bucket["task_completed_users"]),
            )
            for source, bucket in buckets.items()
        ),
        key=lambda item: (item.visitors, item.registered_users),
        reverse=True,
    )

    return AdminFunnelOut(
        days=days,
        landing_visitors=landing_visitors,
        demo_views=demo_views,
        register_views=register_views,
        registered_users=registered_users,
        task_creators=task_creators,
        task_completed_users=task_completed_users,
        demo_task_clicks=demo_task_clicks,
        channels=channels,
    )


@router.get("/errors", response_model=AdminErrorsOut, summary="异常聚合面板（只读，Issue #168）")
async def list_errors(
    _admin: AdminDep,
    db: DbDep,
    days: Annotated[int, Query(ge=1, le=90, description="统计窗口（天）")] = 7,
    source: Annotated[
        Literal["frontend", "backend"] | None,
        Query(description="按上报来源过滤；不传则前后端合并"),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200, description="最多返回多少个聚合组")] = 50,
) -> AdminErrorsOut:
    """按 fingerprint 聚合最近 N 天的前后端异常；消息/堆栈入库前已脱敏。"""
    total_reports, groups = await monitoring_service.list_error_groups(
        db, days=days, limit=limit, source=source
    )
    return AdminErrorsOut(
        days=days,
        total_reports=total_reports,
        groups=[AdminErrorGroupOut(**group) for group in groups],
    )


@router.get("/feedback", response_model=AdminFeedbackPage, summary="站内用户反馈列表（只读）")
async def list_feedback(
    _admin: AdminDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminFeedbackPage:
    """按创建时间倒序返回用户提交的站内反馈。"""
    total = int(await db.scalar(select(func.count()).select_from(UserFeedback)) or 0)
    rows = (
        await db.execute(
            select(UserFeedback, User.username, User.email)
            .join(User, User.id == UserFeedback.user_id)
            .order_by(UserFeedback.created_at.desc())
            .offset(offset)
            .limit(limit)
        )
    ).all()
    from app.services.feedback_storage import FeedbackAttachmentStorage

    storage = FeedbackAttachmentStorage()
    items: list[AdminFeedbackRow] = []
    for fb, username, email in rows:
        attachments_out: list[AdminFeedbackAttachmentOut] = []
        for raw_att in fb.attachments or []:
            key = str(raw_att.get("storage_key") or "")
            ct = str(raw_att.get("content_type") or "application/octet-stream")
            fname = str(raw_att.get("filename") or "attachment")
            kind: Literal["image", "video"] = "video" if raw_att.get("kind") == "video" else "image"
            attachments_out.append(
                AdminFeedbackAttachmentOut(
                    id=str(raw_att.get("id") or ""),
                    filename=fname,
                    content_type=ct,
                    kind=kind,
                    size=int(raw_att.get("size") or 0),
                    url=storage.build_signed_url(key, ct, fname),
                )
            )
        items.append(
            AdminFeedbackRow(
                id=fb.id,
                user_id=fb.user_id,
                username=username,
                email=email,
                category=fb.category,
                content=fb.content,
                page_path=fb.page_path,
                attachments=attachments_out,
                status=fb.status,
                created_at=fb.created_at,
            )
        )
    return AdminFeedbackPage(total=total, items=items)
