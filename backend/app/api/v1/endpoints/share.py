"""任务只读分享链接端点（Issue #172）。

- 私有端点（需登录、且仅任务所有者）：创建 / 查看状态 / 吊销；
- 公开端点（无需登录）：``GET /share/{token}`` 返回白名单快照。
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user
from app.core.logging import get_logger
from app.db.models.task import Task
from app.db.models.user import User
from app.db.session import get_db
from app.schemas.share import (
    SharedTaskMetaOut,
    SharedTaskOut,
    ShareLinkCreateRequest,
    ShareLinkOut,
)
from app.security.audit import record_audit
from app.services import share_service

logger = get_logger(__name__)

#: 公开读取入口（无鉴权；不在 `/tasks` 下，避免被任务路由/中间件误判）
router = APIRouter(prefix="/share", tags=["share"])

#: 所有者管理入口（挂在 `/tasks` 下，复用任务归属校验习惯）
task_router = APIRouter(prefix="/tasks", tags=["share"])

CurrentUserDep = Annotated[User, Depends(get_current_active_user)]
DbDep = Annotated[AsyncSession, Depends(get_db)]


async def _get_owned_task(db: AsyncSession, task_id: UUID, user: User) -> Task:
    """取任务并校验归属；不存在与非本人一律 404（不泄露任务是否存在）。"""
    task = await db.get(Task, task_id)
    if task is None or task.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="任务不存在")
    return task


@task_router.post(
    "/{task_id}/share",
    response_model=ShareLinkOut,
    status_code=status.HTTP_201_CREATED,
    summary="创建（轮换）任务只读分享链接",
)
async def create_share_link(
    task_id: UUID,
    payload: ShareLinkCreateRequest,
    request: Request,
    current_user: CurrentUserDep,
    db: DbDep,
) -> ShareLinkOut:
    """生成公开只读链接；明文 token 只返回这一次，再次创建会吊销旧链接。"""
    task = await _get_owned_task(db, task_id, current_user)
    result = await share_service.create_share_link(db, task, expires_days=payload.expires_days)
    await record_audit(
        db,
        actor_id=current_user.id,
        actor_name=current_user.username,
        action="task.share.create",
        target_type="task",
        target_id=str(task.id),
        metadata={"expires_days": payload.expires_days},
        request=request,
    )
    return result


@task_router.get(
    "/{task_id}/share",
    response_model=SharedTaskMetaOut,
    summary="查看任务分享链接状态",
)
async def get_share_meta(
    task_id: UUID,
    current_user: CurrentUserDep,
    db: DbDep,
) -> SharedTaskMetaOut:
    task = await _get_owned_task(db, task_id, current_user)
    return await share_service.get_active_share_meta(db, task.id)


@task_router.delete(
    "/{task_id}/share",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="吊销任务分享链接",
)
async def revoke_share_links(
    task_id: UUID,
    request: Request,
    current_user: CurrentUserDep,
    db: DbDep,
) -> None:
    task = await _get_owned_task(db, task_id, current_user)
    revoked = await share_service.revoke_share_links(db, task.id)
    await record_audit(
        db,
        actor_id=current_user.id,
        actor_name=current_user.username,
        action="task.share.revoke",
        target_type="task",
        target_id=str(task.id),
        metadata={"revoked": revoked},
        request=request,
    )


@router.get(
    "/{token}",
    response_model=SharedTaskOut,
    summary="公开只读任务快照（无需登录）",
)
async def get_shared_task(token: str, db: DbDep) -> SharedTaskOut:
    """按 token 读取只读快照；无效/已吊销/已过期统一 404。"""
    snapshot = await share_service.get_public_snapshot(db, token)
    if snapshot is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="分享链接不存在或已失效",
        )
    return snapshot
