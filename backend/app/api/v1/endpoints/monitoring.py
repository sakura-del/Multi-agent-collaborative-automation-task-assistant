"""前端异常上报端点（Issue #168）。

`POST /api/v1/telemetry/errors` 免登录可用（白屏/登录失败也可能发生），
携带 Bearer 时尽力解析 user_id 便于按用户归因；请求体在服务层统一脱敏后入库。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import optional_request_user_id
from app.db.session import get_db
from app.services import monitoring_service

router = APIRouter(tags=["monitoring"])

DbDep = Annotated[AsyncSession, Depends(get_db)]


class ClientErrorReportIn(BaseModel):
    """前端全局异常上报请求体（字段长度上限即最终入库上限）。"""

    model_config = ConfigDict(extra="forbid")

    error_type: str = Field(min_length=1, max_length=128, description="异常类型名")
    message: str = Field(min_length=1, max_length=2000, description="异常消息")
    stack: str | None = Field(default=None, max_length=8000, description="堆栈（可截断）")
    route: str | None = Field(default=None, max_length=255, description="前端路由名")
    app_version: str | None = Field(default=None, max_length=64, description="应用版本")
    visitor_id: str | None = Field(
        default=None, min_length=4, max_length=64, description="匿名访客标识"
    )
    context: dict[str, Any] | None = Field(default=None, description="附加上下文（会脱敏）")


class ClientErrorReportOut(BaseModel):
    """上报响应体（只回 accepted，不回传任何内容）。"""

    model_config = ConfigDict(extra="forbid")

    accepted: bool = True


@router.post(
    "/telemetry/errors",
    response_model=ClientErrorReportOut,
    status_code=202,
    summary="上报前端异常（免登录，服务端统一脱敏）",
)
async def report_client_error(
    payload: ClientErrorReportIn,
    request: Request,
    db: DbDep,
) -> ClientErrorReportOut:
    """记录前端未捕获异常；任何入库失败都不影响用户流程（fail-open）。"""
    await monitoring_service.record_client_report(
        db,
        error_type=payload.error_type,
        message=payload.message,
        stack=payload.stack,
        route=payload.route,
        app_version=payload.app_version,
        visitor_id=payload.visitor_id,
        user_id=optional_request_user_id(request),
        context=payload.context,
    )
    return ClientErrorReportOut(accepted=True)
