"""轻量漏斗埋点与站内用户反馈端点（Issue #61 P2-10 & P2-11）。"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user
from app.core.logging import get_logger
from app.core.security import TOKEN_TYPE_ACCESS, decode_token
from app.db.models.analytics import AnalyticsEvent, UserFeedback
from app.db.models.user import User
from app.db.session import get_db
from app.services.feedback_storage import (
    MAX_ATTACHMENTS_PER_FEEDBACK,
    FeedbackAttachmentStorage,
)

router = APIRouter(tags=["growth"])
logger = get_logger(__name__)

DbDep = Annotated[AsyncSession, Depends(get_db)]
CurrentUserDep = Annotated[User, Depends(get_current_active_user)]

FunnelEventName = Literal[
    "landing_view",
    "demo_view",
    "register_view",
    "auth_success",
    "task_created",
    "task_completed",
    "demo_task_clicked",
    # Issue #172：只读分享链接的漏斗（创建/访问），衡量传播效果
    "share_created",
    "share_viewed",
]

FeedbackCategory = Literal["bug", "suggestion", "question", "other"]


class AnalyticsEventIn(BaseModel):
    """前端上报的漏斗埋点（严格白名单，防止任意垃圾灌库）。"""

    model_config = ConfigDict(extra="forbid")

    event_name: FunnelEventName
    visitor_id: str = Field(min_length=4, max_length=64)
    path: str | None = Field(default=None, max_length=255)
    meta: dict[str, Any] | None = None


class AnalyticsEventOut(BaseModel):
    accepted: bool = True


class FeedbackAttachmentIn(BaseModel):
    """站内反馈携带的已上传附件引用（兼容透传上传接口返回的 url 字段，落库时自动剥离）。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    filename: str = Field(min_length=1, max_length=180)
    content_type: str = Field(min_length=3, max_length=64)
    kind: Literal["image", "video"]
    size: int = Field(ge=1)
    storage_key: str = Field(min_length=10, max_length=255)
    url: str | None = Field(default=None, max_length=2048)


class FeedbackAttachmentOut(BaseModel):
    """站内反馈附件响应体（含可渲染的短期签名 URL）。"""

    model_config = ConfigDict(extra="forbid")

    id: str
    filename: str
    content_type: str
    kind: Literal["image", "video"]
    size: int
    storage_key: str
    url: str


class FeedbackIn(BaseModel):
    """站内反馈提交请求体。"""

    model_config = ConfigDict(extra="forbid")

    category: FeedbackCategory = "suggestion"
    content: str = Field(min_length=2, max_length=2000)
    page_path: str | None = Field(default=None, max_length=255)
    attachments: list[FeedbackAttachmentIn] = Field(
        default_factory=list, max_length=MAX_ATTACHMENTS_PER_FEEDBACK
    )


class FeedbackOut(BaseModel):
    """站内反馈提交响应体。"""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    category: str
    content: str
    page_path: str | None = None
    attachments: list[FeedbackAttachmentOut] = Field(default_factory=list)
    status: str
    created_at: datetime | None = None


def _optional_user_id(request: Request) -> uuid.UUID | None:
    """从 Bearer 请求头静默解析 user_id；失败返回 None，不阻塞公开埋点。"""
    auth_header = request.headers.get("authorization") or ""
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    if not token:
        return None
    try:
        payload = decode_token(token, expected_type=TOKEN_TYPE_ACCESS)
        sub = payload.get("sub")
        return uuid.UUID(str(sub)) if sub else None
    except Exception:
        return None


@router.post(
    "/analytics/events",
    response_model=AnalyticsEventOut,
    status_code=202,
    summary="上报轻量产品漏斗事件（免登录可用）",
)
async def record_analytics_event(
    payload: AnalyticsEventIn,
    request: Request,
    db: DbDep,
) -> AnalyticsEventOut:
    """记录白名单产品漏斗事件，供管理控制台统计注册/创建/完成转化率。"""
    user_id = _optional_user_id(request)
    row = AnalyticsEvent(
        event_name=payload.event_name,
        visitor_id=payload.visitor_id.strip(),
        user_id=user_id,
        path=payload.path.strip() if payload.path else None,
        meta=payload.meta if isinstance(payload.meta, dict) else None,
    )
    db.add(row)
    await db.commit()
    return AnalyticsEventOut(accepted=True)


def _hydrate_feedback_attachments(
    storage: FeedbackAttachmentStorage, raw_items: list[dict[str, Any]] | None
) -> list[FeedbackAttachmentOut]:
    """为落库的附件元数据签发临时可访问 URL。"""
    if not raw_items:
        return []
    hydrated: list[FeedbackAttachmentOut] = []
    for item in raw_items:
        storage_key = str(item.get("storage_key") or "")
        content_type = str(item.get("content_type") or "application/octet-stream")
        filename = str(item.get("filename") or "attachment")
        kind: Literal["image", "video"] = "video" if item.get("kind") == "video" else "image"
        hydrated.append(
            FeedbackAttachmentOut(
                id=str(item.get("id") or ""),
                filename=filename,
                content_type=content_type,
                kind=kind,
                size=int(item.get("size") or 0),
                storage_key=storage_key,
                url=storage.build_signed_url(storage_key, content_type, filename),
            )
        )
    return hydrated


@router.post(
    "/feedback/attachments",
    response_model=FeedbackAttachmentOut,
    status_code=201,
    summary="上传站内反馈截图或视频附件",
)
async def upload_feedback_attachment(
    current_user: CurrentUserDep,
    file: Annotated[UploadFile, File(...)],
) -> FeedbackAttachmentOut:
    """校验图片（≤10MB）或 MP4/WebM 视频（≤30MB）并受控存储，返回签名预览地址。"""
    storage = FeedbackAttachmentStorage()
    stored = await storage.save(current_user.id, file)
    return FeedbackAttachmentOut(
        id=stored.id,
        filename=stored.filename,
        content_type=stored.content_type,
        kind=stored.kind,
        size=stored.size,
        storage_key=stored.storage_key,
        url=storage.build_signed_url(stored.storage_key, stored.content_type, stored.filename),
    )


@router.get(
    "/feedback/attachments/file",
    response_model=None,
    summary="读取签名授权的站内反馈附件",
)
async def get_feedback_attachment_file(
    key: Annotated[str, Query(min_length=10, max_length=255)],
    expires: Annotated[int, Query()],
    sig: Annotated[str, Query(min_length=32, max_length=128)],
    ct: Annotated[str, Query(min_length=3, max_length=64)],
    name: Annotated[str, Query(min_length=1, max_length=180)],
) -> FileResponse | RedirectResponse:
    """校验短期 HMAC 签名并返回附件流（原生支持 MP4 Range 拖拽）。"""
    storage = FeedbackAttachmentStorage()
    storage.verify_signed_params(key, expires, sig, ct, name)
    if storage.backend == "s3":
        signed_url = storage.build_signed_url(key, ct, name, expires_in=300)
        return RedirectResponse(url=signed_url, status_code=307)
    local_path = storage.resolve_local_file(key)
    return FileResponse(
        path=local_path,
        media_type=ct,
        headers={"Cache-Control": "private, max-age=300"},
    )


@router.post(
    "/feedback",
    response_model=FeedbackOut,
    status_code=201,
    summary="提交站内意见反馈",
)
async def submit_feedback(
    payload: FeedbackIn,
    current_user: CurrentUserDep,
    db: DbDep,
) -> FeedbackOut:
    """登录用户提交站内问题反馈与建议（可选携带截图/MP4 附件）。"""
    storage = FeedbackAttachmentStorage()
    stored_attachments: list[dict[str, Any]] = []
    for item in payload.attachments:
        storage.verify_user_owns_key(current_user.id, item.storage_key)
        stored_attachments.append(item.model_dump(exclude={"url"}))

    row = UserFeedback(
        user_id=current_user.id,
        category=payload.category,
        content=payload.content.strip(),
        page_path=payload.page_path.strip() if payload.page_path else None,
        attachments=stored_attachments or None,
        status="open",
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    logger.info(
        "user_feedback_submitted",
        feedback_id=str(row.id),
        user_id=str(current_user.id),
        category=row.category,
        attachment_count=len(stored_attachments),
    )
    return FeedbackOut(
        id=row.id,
        category=row.category,
        content=row.content,
        page_path=row.page_path,
        attachments=_hydrate_feedback_attachments(storage, row.attachments),
        status=row.status,
        created_at=row.created_at,
    )
