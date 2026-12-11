"""账号自助注销的副作用清理（Issue #170）。

注销是**不可逆**操作。本模块把「账号数据彻底删除」拆成三层，顺序固定：

1. **数据库行**：删除 ``user`` 行，其余业务表通过外键 ``ON DELETE CASCADE`` 级联消失。
   生产 PostgreSQL 默认执行级联；SQLite 测试必须先 ``PRAGMA foreign_keys=ON``
   （见 ``tests/test_account_deletion.py``，否则测试会「假绿」——行还在却没级联）。
2. **向量索引**：``knowledge_doc`` 行被级联删除**不会**清理 pgvector / Chroma 里的分块向量，
   因此删除前先取出 ``(doc_id, file_path)``，删库后按 doc_id 调 ``VectorStore.remove_doc``。
   清理失败只记日志，不阻断注销——残留向量没有文档行可指向，检索入口不会返回，
   可由运维重建索引清理（已在 ``delete_user_account`` 文档中说明）。
3. **文件**：上传原文（``upload_root/<user_id>``）、任务产物（``artifact_root/<user_id>``）、
   用户 Word 模板与引用样式目录，整目录删除；S3 后端按 ``knowledge_doc.file_path``
   调 ``DocumentStorage.delete`` 删除对象。

顺序选择「**先删库、后清文件**」：库删除失败时账号还在，文件不能先没；反过来文件
删除失败只会留下孤儿文件（可运维清理），不会出现「账号没了但数据还能用」的中间态。
"""

from __future__ import annotations

import asyncio
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.logging import get_logger
from app.db.models.knowledge import KnowledgeDoc
from app.db.models.user import User

logger = get_logger(__name__)


@dataclass(frozen=True)
class AccountDeletionStats:
    """注销清理的可观测统计（日志 + 响应体回显，便于验收核对）。"""

    deleted_documents: int
    deleted_files: int
    deleted_bytes: int
    removed_vectors: int


def _user_storage_roots(user_id: UUID) -> list[Path]:
    """该用户可能留下文件的所有目录（本地部署；S3 另行按对象键删除）。"""
    settings = get_settings()
    upload_root = Path(settings.app.upload_root)
    artifact_root = Path(settings.app.artifact_root)
    return [
        upload_root / str(user_id),
        artifact_root / str(user_id),
        # 模板/样式目录挂在 artifact_root 的兄弟目录（见 templates.py / citation_styles.py）
        artifact_root.parent / "templates" / str(user_id),
        artifact_root.parent / "csl_styles" / str(user_id),
    ]


def _remove_user_storage(user_id: UUID) -> tuple[int, int]:
    """删除该用户的全部本地文件目录；返回 ``(文件数, 总字节数)``。"""
    files = 0
    total_bytes = 0
    for root in _user_storage_roots(user_id):
        try:
            if not root.exists():
                continue
            for path in root.rglob("*"):
                if path.is_file():
                    files += 1
                    total_bytes += path.stat().st_size
            shutil.rmtree(root, ignore_errors=False)
            logger.info("account_delete_storage_removed", path=str(root))
        except FileNotFoundError:
            # 并发删除/符号链接竞态：目录已不存在即视为完成
            continue
        except OSError as exc:
            # 目录删不掉（权限/占用）不应让注销失败：孤儿文件可运维清理
            logger.warning("account_delete_storage_failed", path=str(root), error=str(exc)[:300])
    return files, total_bytes


async def delete_user_account(
    db: AsyncSession,
    user: User,
    *,
    vector_store: Any | None = None,
    index_manager: Any | None = None,
    storage: Any | None = None,
) -> AccountDeletionStats:
    """删除 ``user`` 账号及其全部数据。

    调用方必须先完成身份二次确认（用户名/密码），本函数不做鉴权。
    ``vector_store`` / ``index_manager`` / ``storage`` 为可选知识库单例：
    未初始化（如单测不启动知识库）时跳过对应清理并记 warning。
    """
    user_id = user.id
    doc_rows = await db.execute(
        select(KnowledgeDoc.id, KnowledgeDoc.file_path).where(KnowledgeDoc.user_id == user_id)
    )
    # 先固化文件信息：删库后 ORM 对象属性会过期，而对应行已不存在
    doc_refs = [(str(row.id), row.file_path) for row in doc_rows]

    await db.delete(user)
    await db.commit()

    removed_vectors = 0
    if vector_store is not None:
        for doc_id, _ in doc_refs:
            try:
                removed_vectors += int(await asyncio.to_thread(vector_store.remove_doc, doc_id))
            except Exception as exc:
                logger.warning(
                    "account_delete_vector_cleanup_failed", doc_id=doc_id, error=str(exc)[:300]
                )
    if index_manager is not None:
        for doc_id, _ in doc_refs:
            try:
                await asyncio.to_thread(index_manager.remove_document, doc_id)
            except Exception as exc:
                logger.warning(
                    "account_delete_index_cleanup_failed", doc_id=doc_id, error=str(exc)[:300]
                )
    if storage is not None:
        for _, file_path in doc_refs:
            if not file_path:
                continue
            try:
                storage.delete(user_id, file_path)
            except Exception as exc:
                logger.warning(
                    "account_delete_object_storage_failed",
                    path=file_path,
                    error=str(exc)[:300],
                )

    deleted_files, deleted_bytes = await asyncio.to_thread(_remove_user_storage, user_id)
    stats = AccountDeletionStats(
        deleted_documents=len(doc_refs),
        deleted_files=deleted_files,
        deleted_bytes=deleted_bytes,
        removed_vectors=removed_vectors,
    )
    logger.info(
        "account_deleted",
        user_id=str(user_id),
        deleted_documents=stats.deleted_documents,
        deleted_files=stats.deleted_files,
        deleted_bytes=stats.deleted_bytes,
        removed_vectors=stats.removed_vectors,
    )
    return stats
