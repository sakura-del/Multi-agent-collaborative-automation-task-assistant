"""只读分享链接服务（Issue #172）。

设计要点：

- **库里只存 SHA-256 哈希**：数据库泄露也无法还原可访问的分享 token；
  明文 token 只在创建响应里返回一次。
- **同一任务只保留一条活跃链接**：再次创建会吊销旧链接（防止分享范围失控）。
- **公开快照白名单字段**：只返回标题/状态/正文/学术元数据，绝不返回 user_id、
  配额、工作区、内部错误等私有信息。
- **浏览计数是尽力而为**：并发自增可能丢计数，但不会影响读取。
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models.share import TaskShareLink
from app.db.models.task import Task
from app.schemas.share import (
    SharedClaimOut,
    SharedReferenceOut,
    SharedTaskMetaOut,
    SharedTaskOut,
    ShareLinkOut,
)

logger = get_logger(__name__)

#: 前端公开分享路由前缀（前端按 `origin + share_path` 拼完整链接）
SHARE_PATH_PREFIX = "/share/"
#: 256 bit 熵；urlsafe 后 43 个字符
TOKEN_BYTES = 32
#: 防御性上限：异常超长 token 直接视为不存在，避免拿巨大字符串算哈希
MAX_TOKEN_LENGTH = 256


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _as_utc(value: datetime | None) -> datetime | None:
    """把数据库返回值归一为 UTC aware 时间。

    SQLite 的 ``DateTime(timezone=True)`` 列读出来可能是 naive datetime，
    直接与 aware 的 ``_utcnow()`` 比较会抛 TypeError；这里统一兜底。
    """
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


async def _revoke_active_links(db: AsyncSession, task_id: UUID) -> int:
    """吊销任务的所有活跃分享链接，返回吊销条数。"""
    result = await db.execute(
        update(TaskShareLink)
        .where(
            TaskShareLink.task_id == task_id,
            TaskShareLink.revoked_at.is_(None),
        )
        .values(revoked_at=_utcnow())
    )
    return int(getattr(result, "rowcount", 0) or 0)


async def create_share_link(
    db: AsyncSession,
    task: Task,
    *,
    expires_days: int | None = None,
) -> ShareLinkOut:
    """创建（并轮换）任务的公开分享链接。"""
    await _revoke_active_links(db, task.id)
    token = secrets.token_urlsafe(TOKEN_BYTES)
    expires_at = _utcnow() + timedelta(days=expires_days) if expires_days is not None else None
    db.add(
        TaskShareLink(
            task_id=task.id,
            token_hash=_hash_token(token),
            token_prefix=token[:12],
            expires_at=expires_at,
        )
    )
    await db.commit()
    logger.info("task_share_link_created", task_id=str(task.id), expires_days=expires_days)
    return ShareLinkOut(
        token=token,
        share_path=f"{SHARE_PATH_PREFIX}{token}",
        expires_at=expires_at,
    )


async def get_active_share_meta(db: AsyncSession, task_id: UUID) -> SharedTaskMetaOut:
    """任务详情页用：当前是否存在活跃分享链接及观看次数。"""
    result = await db.execute(
        select(TaskShareLink)
        .where(
            TaskShareLink.task_id == task_id,
            TaskShareLink.revoked_at.is_(None),
        )
        .order_by(TaskShareLink.created_at.desc())
        .limit(1)
    )
    link = result.scalar_one_or_none()
    expires_at = _as_utc(link.expires_at) if link is not None else None
    if link is None or (expires_at is not None and expires_at <= _utcnow()):
        return SharedTaskMetaOut(exists=False)
    return SharedTaskMetaOut(
        exists=True,
        expires_at=link.expires_at,
        created_at=link.created_at,
        view_count=link.view_count,
    )


async def revoke_share_links(db: AsyncSession, task_id: UUID) -> int:
    """吊销任务的全部活跃分享链接（幂等）。"""
    count = await _revoke_active_links(db, task_id)
    await db.commit()
    if count:
        logger.info("task_share_link_revoked", task_id=str(task_id), count=count)
    return count


def _as_authors(raw: Any) -> list[str]:
    if isinstance(raw, str):
        return [part.strip() for part in raw.split(";") if part.strip()]
    if isinstance(raw, list):
        authors: list[str] = []
        for item in raw:
            if isinstance(item, str) and item.strip():
                authors.append(item.strip())
            elif isinstance(item, dict):
                name = item.get("name") or item.get("literal")
                if isinstance(name, str) and name.strip():
                    authors.append(name.strip())
        return authors
    return []


def _extract_references(review_report: Any) -> list[SharedReferenceOut]:
    """从任务复盘报告的 bibliography 里挑出可公开的学术元数据。"""
    if not isinstance(review_report, dict):
        return []
    bibliography = review_report.get("bibliography")
    if not isinstance(bibliography, list):
        return []
    references: list[SharedReferenceOut] = []
    for offset, item in enumerate(bibliography, start=1):
        if not isinstance(item, dict):
            continue
        raw_year = item.get("year")
        year = raw_year if isinstance(raw_year, int) else None
        venue = item.get("venue") or item.get("journal") or item.get("container_title")
        references.append(
            SharedReferenceOut(
                index=offset,
                title=str(item.get("title") or "").strip(),
                authors=_as_authors(item.get("authors")),
                year=year,
                venue=str(venue) if venue else None,
                doi=str(item["doi"]) if item.get("doi") else None,
                url=str(item["url"]) if item.get("url") else None,
            )
        )
    return references


def _extract_claims(review_report: Any) -> tuple[list[SharedClaimOut], dict[str, int]]:
    """从 review_report 里提取句级核验（公开分享的「句级证据」抽屉）。"""
    if not isinstance(review_report, dict):
        return [], {}
    raw_claims = review_report.get("claim_checks")
    claims: list[SharedClaimOut] = []
    if isinstance(raw_claims, list):
        for item in raw_claims:
            if not isinstance(item, dict):
                continue
            raw_confidence = item.get("confidence")
            raw_cited = item.get("cited_ref_ids")
            raw_locator = item.get("locator")
            claims.append(
                SharedClaimOut(
                    sentence_text=str(item.get("sentence_text") or ""),
                    verdict=str(item.get("verdict") or ""),
                    confidence=(
                        float(raw_confidence)
                        if isinstance(raw_confidence, (int, float))
                        and not isinstance(raw_confidence, bool)
                        else None
                    ),
                    rationale=str(item.get("rationale") or ""),
                    cited_ref_ids=(
                        [str(value) for value in raw_cited] if isinstance(raw_cited, list) else []
                    ),
                    locator=raw_locator if isinstance(raw_locator, dict) else None,
                )
            )
    stats: dict[str, int] = {}
    raw_stats = review_report.get("claim_stats")
    if isinstance(raw_stats, dict):
        for key, value in raw_stats.items():
            if isinstance(value, int) and not isinstance(value, bool):
                stats[str(key)] = value
    if not stats and claims:
        stats = {
            "total": len(claims),
            "supported": sum(1 for claim in claims if claim.verdict == "supported"),
        }
    return claims, stats


async def _task_prisma(db: AsyncSession, task: Task) -> dict[str, Any] | None:
    """任务有 PRISMA 筛选数据时返回派生计数；没有数据/派生失败一律 None。"""
    try:
        # 延迟导入：分享页读路径不因筛选模块的依赖而变重
        from app.knowledge.services.screening_service import ScreeningService

        return await ScreeningService(db).prisma_counts(task.id)
    except Exception:  # pragma: no cover - 分享读取不能因筛选模块异常而 500
        logger.warning("task_share_prisma_failed", task_id=str(task.id))
        return None


async def get_public_snapshot(db: AsyncSession, token: str) -> SharedTaskOut | None:
    """按明文 token 解析公开快照；无效/吊销/过期统一返回 None（对外 404）。"""
    if not token or len(token) > MAX_TOKEN_LENGTH:
        return None
    result = await db.execute(
        select(TaskShareLink).where(TaskShareLink.token_hash == _hash_token(token))
    )
    link = result.scalar_one_or_none()
    if link is None or link.revoked_at is not None:
        return None
    expires_at = _as_utc(link.expires_at)
    if expires_at is not None and expires_at <= _utcnow():
        return None
    task = await db.get(Task, link.task_id)
    if task is None:
        return None

    # 浏览计数尽力而为：失败不影响读取（非关键写路径）
    try:
        link.view_count += 1
        link.last_viewed_at = _utcnow()
        await db.commit()
    except Exception:  # pragma: no cover - 计数失败不阻塞访问
        await db.rollback()
        logger.warning("task_share_view_count_failed", share_id=str(link.id))

    claims, claim_stats = _extract_claims(task.review_report)
    prisma = await _task_prisma(db, task)
    return SharedTaskOut(
        token=token,
        title=task.title,
        status=task.status,
        created_at=task.created_at,
        updated_at=task.updated_at,
        expires_at=link.expires_at,
        final_output=task.final_output or "",
        references=_extract_references(task.review_report),
        claims=claims,
        claim_stats=claim_stats,
        prisma=prisma,
    )
