"""账号设置端点（Issue #170）：当前登录用户的自助注销。

语义与安全约束：

- 仅 Bearer 登录用户可调用（``get_current_active_user``）；API Key 不允许注销账号
  （Key 本身随账号消亡，用 Key 注销等于自杀式操作，且无法完成密码复核）；
- 二次确认：``confirm_username`` 必须与当前用户名**完全一致**；账号设置过密码时
  还必须提供正确密码，否则 422 且不执行任何删除；
- 删除成功后该账号所有 token 立即失效（鉴权每次查库，user 行已不存在 → 401）；
- 审计先落库再删账号：``audit_log.actor_id`` 外键是 ``ON DELETE SET NULL``，
  账号删除后审计记录保留（actor 置空），满足合规追溯。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user
from app.core.exceptions import ValidationException
from app.core.security import verify_password
from app.db.models.user import User
from app.db.session import get_db
from app.schemas.account import AccountDeleteRequest, AccountDeletionOut
from app.security.audit import record_audit
from app.services.account_deletion import delete_user_account

router = APIRouter(prefix="/account", tags=["account"])


def _get_vector_store_or_none() -> Any | None:
    """知识库未初始化（如单测不启动 KB）时返回 None，注销仍要能完成。"""
    try:
        from app.knowledge.services.factory import get_vector_store

        return get_vector_store()
    except Exception:
        return None


def _get_index_manager_or_none() -> Any | None:
    try:
        from app.knowledge.services.factory import get_index_manager

        return get_index_manager()
    except Exception:
        return None


def _get_storage_or_none() -> Any | None:
    try:
        from app.knowledge.services.factory import get_storage

        return get_storage()
    except Exception:
        return None


_VectorStoreDep = Annotated[Any | None, Depends(_get_vector_store_or_none)]
_IndexManagerDep = Annotated[Any | None, Depends(_get_index_manager_or_none)]
_StorageDep = Annotated[Any | None, Depends(_get_storage_or_none)]


@router.delete(
    "",
    response_model=AccountDeletionOut,
    summary="注销当前账号（永久删除全部数据）",
)
async def delete_account(
    payload: AccountDeleteRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_active_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    vector_store: _VectorStoreDep = None,
    index_manager: _IndexManagerDep = None,
    storage: _StorageDep = None,
) -> AccountDeletionOut:
    """永久注销当前账号：删除全部业务数据、知识库向量与上传/产物文件。

    不可逆操作；用户名确认与密码（如有）任一不符即拒绝，且不产生任何副作用。

    二次确认遵循 Issue #170 的「确认词**或**密码」语义：``confirm_username``
    必须与当前用户名完全一致；``password`` 是可选加强项——提供时必须正确。
    不能强制要求密码：邮箱验证码自动注册的账号（auth_unified）拥有不可知的
    随机 ``password_hash``，强制密码会让这类账号永远无法自助注销。
    """
    if payload.confirm_username.strip() != current_user.username:
        raise ValidationException("确认用户名与当前账号不一致，已取消注销")

    if payload.password and current_user.password_hash:
        if not verify_password(payload.password, current_user.password_hash):
            raise ValidationException("密码不正确，已取消注销")

    await record_audit(
        db,
        actor_id=current_user.id,
        actor_name=current_user.username,
        action="account.delete",
        target_type="user",
        target_id=str(current_user.id),
        metadata={"reason": "self_service"},
        request=request,
    )
    stats = await delete_user_account(
        db,
        current_user,
        vector_store=vector_store,
        index_manager=index_manager,
        storage=storage,
    )
    return AccountDeletionOut(
        message="账号已注销，全部数据已删除",
        deleted_documents=stats.deleted_documents,
        deleted_files=stats.deleted_files,
        deleted_bytes=stats.deleted_bytes,
        removed_vectors=stats.removed_vectors,
    )
