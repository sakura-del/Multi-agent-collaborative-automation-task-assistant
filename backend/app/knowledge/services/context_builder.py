"""owner-scoped 证据上下文构建（Plan 3 Task 2）。

把 `KnowledgeDocumentService.search_for_context()` 的检索结果映射为
`EvidenceContext`：每条证据带稳定的 `[E{n}]` 标记、doc_id/chunk_id 与原文片段，
供 Executor/Validator 在引用校验时回溯（Task 3/4 消费）。

约定：
- owner 过滤由 `search_for_context()` 强制（`where={"user_id": ...}` + 独立 namespace）；
- excerpt 截断到 2000 字符（与 `Evidence` 契约上限一致）；
- 空白片段跳过；非法 UUID / 非法 URL 抛 `ValidationException`，不静默丢弃；
- 证据少于 2 条时 `insufficient=True`，由上层决定是否转人工。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal
from uuid import UUID

from pydantic import ValidationError as PydanticValidationError

from app.core.exceptions import ValidationException
from app.knowledge.services.document_service import KnowledgeDocumentService
from app.orchestration.contracts import Evidence, EvidenceContext, EvidenceLocator

# 与 Evidence.excerpt 的 max_length 保持一致
MAX_EXCERPT_CHARS = 2000


def _locator_from_metadata(meta: Mapping[str, Any]) -> EvidenceLocator | None:
    """从检索结果 metadata 构造原文定位，全空时返回 None 避免制造空对象。"""
    raw_start = meta.get("page_start")
    raw_end = meta.get("page_end")
    page_start = (
        int(raw_start)
        if isinstance(raw_start, int) and not isinstance(raw_start, bool) and raw_start >= 1
        else None
    )
    page_end = (
        int(raw_end)
        if isinstance(raw_end, int) and not isinstance(raw_end, bool) and raw_end >= 1
        else page_start
    )
    section_title = str(meta.get("section_title") or "").strip()[:160] or None
    table_ref = str(meta.get("table_ref") or "").strip()[:64] or None
    if page_start is None and section_title is None and table_ref is None:
        return None
    return EvidenceLocator(
        page_start=page_start,
        page_end=page_end,
        section_title=section_title,
        table_ref=table_ref,
    )


class LiteratureContextBuilder:
    """把 owner-scoped 检索结果组装为可引用的证据上下文。"""

    def __init__(self, knowledge: KnowledgeDocumentService) -> None:
        self.knowledge = knowledge

    async def build(
        self,
        user_id: UUID,
        query: str,
        *,
        top_k: int = 8,
        doc_ids: list[UUID] | None = None,
        retrieval_mode: Literal["vector", "hybrid_rerank"] | None = None,
    ) -> EvidenceContext:
        """检索当前用户的知识库并构建证据上下文。

        ``doc_ids`` 透传给检索层做**严格限定**（语料锁定任务：证据只能来自
        用户确认过的文档）；``None`` 表示不限制（原行为，且不改变既有检索器
        实现的调用签名）。

        ``retrieval_mode`` 透传给知识库（Issue #48 Phase 2A）：``vector`` 画像
        必须真正走「纯向量、不重排」，否则 vector 与 hybrid 两画像结果同源，
        消融实验等于没做。None 表示沿用既有 hybrid_rerank 行为。
        """
        kwargs: dict[str, Any] = {"top_k": top_k}
        if doc_ids is not None:
            kwargs["doc_ids"] = doc_ids
        # 只有显式指定检索模式时才向下透传：None 表示沿用既有实现签名，
        # 这样历史测试替身（未实现该参数）不会被无意打断。
        if retrieval_mode is not None:
            kwargs["retrieval_mode"] = retrieval_mode
        results = await self.knowledge.search_for_context(user_id, query, **kwargs)

        evidence: list[Evidence] = []
        for item in results:
            excerpt = (item.text or "").strip()
            if not excerpt:
                continue
            try:
                doc_id = UUID(str(item.doc_id))
                chunk_id = UUID(str(item.chunk_id))
            except (ValueError, TypeError, AttributeError) as exc:
                raise ValidationException("检索结果缺少合法的文档/分块标识") from exc
            meta = item.metadata or {}
            source_url = meta.get("source_url")
            try:
                evidence.append(
                    Evidence(
                        doc_id=doc_id,
                        chunk_id=chunk_id,
                        source_url=source_url,
                        doc_title=str(meta.get("doc_title") or "").strip() or None,
                        excerpt=excerpt[:MAX_EXCERPT_CHARS],
                        locator=_locator_from_metadata(meta),
                    )
                )
            except PydanticValidationError as exc:
                raise ValidationException("检索结果证据字段不符合 schema") from exc

        text = "\n\n".join(
            f"[E{index}] doc={item.doc_id} chunk={item.chunk_id}\n{item.excerpt}"
            for index, item in enumerate(evidence, start=1)
        )
        return EvidenceContext(
            text=text,
            evidence=evidence,
            insufficient=len(evidence) < 2,
            query=query,
        )
