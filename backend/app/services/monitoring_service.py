"""异常监控服务：脱敏落库与聚合查询（Issue #168）。

两条写路径：
1. `record_client_report()`——前端异常（`POST /api/v1/telemetry/errors`），走请求内 DB 会话；
2. `record_unhandled_exception()`——后端未捕获异常（FastAPI 全局 Exception handler），
   使用独立会话，避免「异常发生在业务事务里 → 事务已回滚/连接状态未知」时写不进去。

**两条路径都 fail-open**：监控落库失败只记 warning，绝不影响业务响应。
"""

from __future__ import annotations

import traceback
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.error_scrub import fingerprint_of, scrub_context, scrub_text
from app.core.logging import get_logger
from app.db.models.error_report import ErrorReport

logger = get_logger(__name__)

#: 聚合查询单次最多扫描的原始上报数（防止异常风暴把只读接口拖慢）
_MAX_SCAN_ROWS = 10_000


def _limits() -> tuple[int, int]:
    cfg = get_settings().monitoring
    return cfg.max_message_chars, cfg.max_stack_chars


def _build_report(
    *,
    source: str,
    error_type: str | None,
    message: str | None,
    stack: str | None,
    route: str | None,
    method: str | None = None,
    path: str | None = None,
    status_code: int | None = None,
    app_version: str | None = None,
    user_id: uuid.UUID | None = None,
    visitor_id: str | None = None,
    context: dict[str, Any] | None = None,
) -> ErrorReport:
    """构造一条已脱敏的 ErrorReport（不落库）。"""
    max_message, max_stack = _limits()
    type_text = (error_type or "Error").strip()[:128] or "Error"
    message_text = scrub_text(message, max_chars=max_message) or "（无异常消息）"
    stack_text = scrub_text(stack, max_chars=max_stack) or None
    route_text = (route or "").strip()[:255] or None
    return ErrorReport(
        fingerprint=fingerprint_of(
            source=source,
            error_type=type_text,
            message=message_text,
            route=route_text,
        ),
        source=source,
        error_type=type_text,
        message=message_text,
        stack=stack_text,
        route=route_text,
        method=(method or "").strip()[:8] or None,
        path=(path or "").strip()[:255] or None,
        status_code=status_code,
        app_version=(app_version or "").strip()[:64] or None,
        user_id=user_id,
        visitor_id=(visitor_id or "").strip()[:64] or None,
        context=scrub_context(context) if context else None,
    )


async def record_client_report(
    db: AsyncSession,
    *,
    error_type: str,
    message: str,
    stack: str | None,
    route: str | None,
    app_version: str | None,
    visitor_id: str | None,
    user_id: uuid.UUID | None,
    context: dict[str, Any] | None,
) -> None:
    """记录一条前端异常上报；失败只记日志，不向调用方抛错。"""
    if not get_settings().monitoring.enabled:
        return
    report = _build_report(
        source="frontend",
        error_type=error_type,
        message=message,
        stack=stack,
        route=route,
        app_version=app_version,
        visitor_id=visitor_id,
        user_id=user_id,
        context=context,
    )
    try:
        db.add(report)
        await db.commit()
    except Exception as exc:  # pragma: no cover - 数据库故障兜底
        await db.rollback()
        logger.warning("client_error_report_persist_failed", error=str(exc))


async def record_unhandled_exception(exc: Exception, request: Any) -> None:
    """记录后端未捕获异常（独立 DB 会话；任何失败都吞掉）。"""
    if not get_settings().monitoring.enabled:
        return
    try:
        route_obj = request.scope.get("route")
        route_path = getattr(route_obj, "path", None)
        user_id_raw = getattr(request.state, "user_id", None)
        user_id = uuid.UUID(str(user_id_raw)) if user_id_raw else None
        request_id = request.headers.get("x-request-id")
        report = _build_report(
            source="backend",
            error_type=type(exc).__name__,
            message=f"{type(exc).__name__}: {exc}",
            stack="".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
            route=route_path,
            method=request.method,
            path=request.url.path,
            status_code=500,
            app_version=get_settings().app.env,
            user_id=user_id,
            context={"request_id": request_id} if request_id else None,
        )
    except Exception as build_exc:  # pragma: no cover - 构造兜底
        logger.warning("backend_error_report_build_failed", error=str(build_exc))
        return

    try:
        from app.db.session import AsyncSessionLocal

        async with AsyncSessionLocal() as session:
            session.add(report)
            await session.commit()
    except Exception as persist_exc:  # pragma: no cover - 数据库故障兜底
        logger.warning("backend_error_report_persist_failed", error=str(persist_exc))


async def list_error_groups(
    db: AsyncSession,
    *,
    days: int,
    limit: int = 50,
    source: str | None = None,
) -> tuple[int, list[dict[str, Any]]]:
    """按指纹聚合最近 N 天的异常；返回 (上报总数, 分组列表)。"""
    since = datetime.now(UTC) - timedelta(days=days)
    stmt = (
        select(ErrorReport)
        .where(ErrorReport.created_at >= since)
        .order_by(ErrorReport.created_at.desc())
        .limit(_MAX_SCAN_ROWS)
    )
    if source:
        stmt = stmt.where(ErrorReport.source == source)
    rows = (await db.execute(stmt)).scalars().all()

    groups: dict[str, dict[str, Any]] = {}
    for row in rows:
        group = groups.get(row.fingerprint)
        if group is None:
            groups[row.fingerprint] = {
                "fingerprint": row.fingerprint,
                "source": row.source,
                "error_type": row.error_type,
                "message": row.message,
                "route": row.route,
                "app_version": row.app_version,
                "count": 1,
                "first_seen": row.created_at,
                "last_seen": row.created_at,
            }
        else:
            group["count"] += 1
            if row.created_at and group["last_seen"] and row.created_at > group["last_seen"]:
                # 保持「最近一次出现」的消息作为展示样本
                group.update(
                    {
                        "message": row.message,
                        "route": row.route,
                        "app_version": row.app_version,
                        "last_seen": row.created_at,
                    }
                )

    ordered = sorted(
        groups.values(),
        key=lambda g: (g["count"], g["last_seen"] or datetime.min.replace(tzinfo=UTC)),
        reverse=True,
    )
    return len(rows), ordered[:limit]
