"""语料锁定服务：手工收集语料的增删、上传文档配对与确认启动（计划 §3.2）。

## 状态机

```
created ──submit(manual_collect)──▶ waiting_human ──confirm──▶ planning
                                        │
                                        ├─ add_items：追加题录（幂等去重）
                                        └─ match_uploaded_docs：把已上传文档配到条目上
```

## 为什么清单存在 `task.config` 而不是新表

语料清单是**任务级快照**：确认之后它就不再变化，证据范围、可复现性都依赖
「当时锁定的是哪几条」。放 `task.config["corpus_items"]` 与 `document_ids` /
`offline_dataset` 等实验开关同一处，导出/复盘时天然跟着任务走，不需要额外
迁移与联表；代价是查询不方便 —— 但语料只有任务详情页会读，这一代价可接受。

## 配对为什么是「DOI → 题名 → 文件名相似度」

用户上传 PDF 后，`knowledge_doc.title` 通常是文件名（`document_service.upload`
用原始文件名作标题），而题录里是正式题名。所以：
1. DOI 精确匹配最可靠（两边都归一化，去掉 `https://doi.org/` 前缀）；
2. 归一化题名相等/包含次之；
3. 最后用 `difflib.SequenceMatcher` 与「去扩展名文件名」比相似度，阈值 0.72
   —— 实测文件名常带版本/下划线等噪声，比题名短且不全等，阈值再高会大量漏配。
"""

from __future__ import annotations

import difflib
import re
import uuid
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundException, ValidationException
from app.core.logging import get_logger
from app.db.models.knowledge import KnowledgeDoc
from app.db.models.task import Task
from app.db.repositories.task import TaskRepository
from app.orchestration.contracts import TaskStatus
from app.schemas.corpus import (
    CorpusAddRequest,
    CorpusConfirmRequest,
    CorpusItem,
    CorpusListOut,
    CorpusMatchDocsRequest,
    CorpusMatchResultOut,
)

if TYPE_CHECKING:  # pragma: no cover - 仅类型检查，避免运行期耦合
    from app.orchestration.services.task_execution import TaskExecution

logger = get_logger(__name__)

__all__ = ["TaskCorpusService"]

#: 任务配置里的语料清单位置（确认后仍是同一键，只是状态全部落定）
CORPUS_ITEMS_KEY = "corpus_items"
#: 自动配对的题名/文件名相似度阈值
MATCH_THRESHOLD = 0.72

_FILE_SUFFIX_RE = re.compile(r"\.(pdf|docx?|md|markdown|txt)$", re.IGNORECASE)
_NON_WORD_RE = re.compile(r"[^0-9a-z\u4e00-\u9fff]+")
_DOI_PREFIXES = (
    "https://doi.org/",
    "http://doi.org/",
    "https://dx.doi.org/",
    "http://dx.doi.org/",
    "doi:",
)


def _normalize_title(value: str) -> str:
    """题名归一化：小写、去空白与标点、保留中文与字母数字。"""
    return _NON_WORD_RE.sub("", str(value or "").lower())


def _normalize_doi(value: str) -> str:
    text = str(value or "").strip().lower()
    for prefix in _DOI_PREFIXES:
        if text.startswith(prefix):
            text = text[len(prefix) :]
            break
    return text.strip().strip("/")


def _file_stem(value: str) -> str:
    """去掉扩展名后取文件名主体（兼容 posix / windows 路径）。"""
    name = str(value or "").strip().replace("\\", "/")
    if not name:
        return ""
    return _FILE_SUFFIX_RE.sub("", PurePosixPath(name).name).strip()


def _similarity(left: str, right: str) -> float:
    left_norm = _normalize_title(left)
    right_norm = _normalize_title(right)
    if not left_norm or not right_norm:
        return 0.0
    return difflib.SequenceMatcher(None, left_norm, right_norm).ratio()


def _load_items(task: Task) -> list[dict[str, Any]]:
    """读取任务配置里的语料条目（坏形状直接丢弃，不让脏数据阻断读接口）。"""
    config = task.config if isinstance(task.config, dict) else {}
    raw = config.get(CORPUS_ITEMS_KEY) or []
    if not isinstance(raw, list):
        return []
    return [dict(item) for item in raw if isinstance(item, dict)]


def _doc_doi(doc: KnowledgeDoc) -> str:
    meta = doc.meta_info if isinstance(doc.meta_info, dict) else {}
    return _normalize_doi(str(meta.get("doi") or meta.get("DOI") or ""))


def _doc_name_candidates(doc: KnowledgeDoc) -> list[str]:
    """文档侧参与题名匹配的候选字符串（标题 / 原始文件名 / 存储路径文件名）。"""
    candidates = [doc.title or ""]
    meta = doc.meta_info if isinstance(doc.meta_info, dict) else {}
    original_name = meta.get("original_name")
    if isinstance(original_name, str) and original_name.strip():
        candidates.append(_file_stem(original_name))
    if doc.file_path:
        candidates.append(_file_stem(doc.file_path))
    return [item for item in candidates if item]


def _item_to_out(item: dict[str, Any]) -> CorpusItem:
    """配置 dict → 响应模型（缺字段取默认值，历史数据不会让接口 500）。"""
    return CorpusItem(
        item_id=str(item.get("item_id") or ""),
        title=str(item.get("title") or ""),
        authors=[str(author) for author in item.get("authors") or []],
        year=item.get("year"),
        journal=item.get("journal"),
        doi=item.get("doi"),
        url=item.get("url"),
        abstract=item.get("abstract"),
        status=item.get("status") or "pending_pdf",
        doc_id=item.get("doc_id"),
        doc_title=item.get("doc_title"),
    )


def _search_terms(config: dict[str, Any]) -> list[str]:
    """从任务配置读取「去知网/维普检索」的关键词。

    来源是创建任务时写入的 ``keywords``（意图识别或用户手填的检索关键词），
    **不是标题**：manual_collect 任务不启动规划，但关键词在创建时就已经确定。
    做去重（保持首次出现顺序）与长度过滤，避免把空串/超长脏数据透给前端。
    """
    raw = config.get("keywords") or []
    if not isinstance(raw, list):
        return []
    terms: list[str] = []
    seen: set[str] = set()
    for item in raw:
        term = str(item).strip()
        key = term.casefold()
        if not term or len(term) > 100 or key in seen:
            continue
        seen.add(key)
        terms.append(term)
    return terms


def _search_queries(config: dict[str, Any]) -> list[str]:
    """从任务配置读取 AI 生成的分面检索式（``search_queries``）。

    与 ``_search_terms`` 一样属于「创建时就确定」的信息；manual_collect 任务不启动
    规划，因此这些分面只能来自创建页/意图服务写入的 ``config["search_queries"]``。
    非法值一律丢弃，前端会退回关键词兜底。
    """
    raw = config.get("search_queries") or []
    if not isinstance(raw, list):
        return []
    queries: list[str] = []
    seen: set[str] = set()
    for item in raw:
        query = str(item).strip()
        key = query.casefold()
        if not query or len(query) > 300 or key in seen:
            continue
        seen.add(key)
        queries.append(query)
        if len(queries) >= 5:
            break
    return queries


def _list_out(
    items: list[dict[str, Any]],
    *,
    search_terms: list[str] | None = None,
    search_queries: list[str] | None = None,
) -> CorpusListOut:
    statuses = [str(item.get("status") or "pending_pdf") for item in items]
    return CorpusListOut(
        items=[_item_to_out(item) for item in items],
        total=len(items),
        pending_pdf=statuses.count("pending_pdf"),
        fulltext_ready=statuses.count("fulltext_ready"),
        abstract_only=statuses.count("abstract_only"),
        search_terms=list(search_terms or []),
        search_queries=list(search_queries or []),
    )


class TaskCorpusService:
    """任务语料锁定的业务服务（HTTP 端点与测试直接复用）。"""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ===== 内部工具 =====

    async def _lock_owned(self, user_id: UUID, task_id: UUID) -> Task:
        """锁定任务行并校验归属（跨用户统一按 404 处理，不泄露任务存在性）。"""
        repo = TaskRepository(self._session)
        try:
            task = await repo.lock_for_update(task_id)
        except LookupError as exc:
            raise NotFoundException("任务不存在") from exc
        if task.user_id != user_id:
            raise NotFoundException("任务不存在")
        return task

    @staticmethod
    def _require_collecting(task: Task) -> dict[str, Any]:
        """校验任务处于「人工收集语料」等待态，返回其 config。"""
        config = task.config if isinstance(task.config, dict) else {}
        if config.get("corpus_mode") != "manual_collect":
            raise ValidationException("当前任务不是人工收集语料模式")
        if task.status != TaskStatus.WAITING_HUMAN.value:
            raise ValidationException("当前任务不在语料待确认状态", details={"status": task.status})
        return dict(config)

    async def _owned_docs(self, user_id: UUID, document_ids: list[UUID]) -> list[KnowledgeDoc]:
        rows = (
            await self._session.execute(
                select(KnowledgeDoc).where(
                    KnowledgeDoc.id.in_(document_ids),
                    KnowledgeDoc.user_id == user_id,
                )
            )
        ).scalars()
        docs = list(rows)
        found = {doc.id for doc in docs}
        missing = [str(doc_id) for doc_id in document_ids if doc_id not in found]
        if missing:
            # 跨用户文档与不存在文档合并成同一句错误：不暴露「这个 id 属于别人」
            raise ValidationException(
                "文档不存在或不属于当前用户", details={"missing_document_ids": missing}
            )
        return docs

    # ===== 读接口 =====

    async def get_corpus(self, user_id: UUID, task_id: UUID) -> CorpusListOut:
        """读取语料清单（只读，不改状态；任务不存在按 404）。"""
        task = await TaskRepository(self._session).get_for_user(user_id, task_id)
        if task is None:
            raise NotFoundException("任务不存在")
        config = task.config if isinstance(task.config, dict) else {}
        return _list_out(
            _load_items(task),
            search_terms=_search_terms(config),
            search_queries=_search_queries(config),
        )

    # ===== 写接口 =====

    async def add_items(
        self, user_id: UUID, task_id: UUID, request: CorpusAddRequest
    ) -> CorpusListOut:
        """追加语料条目（按归一化题名/DOI 幂等去重），返回追加后的完整清单。"""
        task = await self._lock_owned(user_id, task_id)
        config = self._require_collecting(task)
        items = _load_items(task)

        seen_titles = {_normalize_title(str(item.get("title") or "")) for item in items}
        seen_dois = {_normalize_doi(str(item.get("doi") or "")) for item in items} - {""}
        added = 0
        skipped = 0
        for incoming in request.items:
            title_key = _normalize_title(incoming.title)
            doi_key = _normalize_doi(incoming.doi or "")
            if title_key in seen_titles or (doi_key and doi_key in seen_dois):
                skipped += 1
                continue
            payload = incoming.model_dump()
            payload["item_id"] = f"ci_{uuid.uuid4().hex[:10]}"
            payload["status"] = "pending_pdf"
            payload["doc_id"] = None
            payload["doc_title"] = None
            items.append(payload)
            seen_titles.add(title_key)
            if doi_key:
                seen_dois.add(doi_key)
            added += 1

        task.config = {**config, CORPUS_ITEMS_KEY: items}
        await self._session.commit()
        logger.info(
            "task_corpus_items_added",
            task_id=str(task_id),
            added=added,
            skipped=skipped,
            total=len(items),
        )
        return _list_out(
            items,
            search_terms=_search_terms(config),
            search_queries=_search_queries(config),
        )

    async def match_uploaded_docs(
        self, user_id: UUID, task_id: UUID, request: CorpusMatchDocsRequest
    ) -> CorpusMatchResultOut:
        """把已上传文档与语料条目配对：手动绑定优先，其余自动匹配。"""
        task = await self._lock_owned(user_id, task_id)
        config = self._require_collecting(task)
        items = _load_items(task)
        if not items:
            raise ValidationException("语料清单为空，请先添加语料条目")

        docs = await self._owned_docs(user_id, request.document_ids)
        docs_by_id = {doc.id: doc for doc in docs}
        known_ids = {str(item.get("item_id")) for item in items}
        unknown_bound = sorted(set(request.manual_bindings) - known_ids)
        if unknown_bound:
            raise ValidationException(
                "manual_bindings 引用了不存在的语料条目",
                details={"unknown_item_ids": unknown_bound},
            )
        for item_id, doc_id in request.manual_bindings.items():
            if doc_id not in docs_by_id:
                raise ValidationException(
                    "manual_bindings 绑定的文档不在本次上传列表中",
                    details={"item_id": item_id, "document_id": str(doc_id)},
                )

        # ---- 1. 手动绑定（用户指定优先，覆盖自动匹配结果）----
        bound_docs: set[UUID] = set()
        manual_hits = 0
        for item in items:
            bound_doc_id = request.manual_bindings.get(str(item.get("item_id")))
            if bound_doc_id is None:
                continue
            doc = docs_by_id[bound_doc_id]
            item["status"] = "fulltext_ready"
            item["doc_id"] = str(doc.id)
            item["doc_title"] = doc.title
            bound_docs.add(doc.id)
            manual_hits += 1

        # ---- 2. 自动匹配：DOI → 题名 → 文件名相似度 ----
        for item in items:
            if item.get("status") == "fulltext_ready" and item.get("doc_id"):
                continue
            auto_doc = self._find_doc(item, docs, bound_docs)
            if auto_doc is None:
                continue
            item["status"] = "fulltext_ready"
            item["doc_id"] = str(auto_doc.id)
            item["doc_title"] = auto_doc.title
            bound_docs.add(auto_doc.id)

        task.config = {**config, CORPUS_ITEMS_KEY: items}
        await self._session.commit()

        matched_ids = {str(item.get("doc_id")) for item in items if item.get("doc_id")}
        unmatched = [doc_id for doc_id in request.document_ids if str(doc_id) not in matched_ids]
        matched = [
            _item_to_out(item)
            for item in items
            if item.get("status") == "fulltext_ready" and item.get("doc_id")
        ]
        logger.info(
            "task_corpus_docs_matched",
            task_id=str(task_id),
            documents=len(docs),
            manual=manual_hits,
            matched=len(matched),
            unmatched=len(unmatched),
        )
        return CorpusMatchResultOut(matched=matched, unmatched_document_ids=unmatched)

    @staticmethod
    def _find_doc(
        item: dict[str, Any], docs: list[KnowledgeDoc], bound_docs: set[UUID]
    ) -> KnowledgeDoc | None:
        """为单条语料找最可能的文档（已绑定的文档不重复使用）。"""
        candidates = [doc for doc in docs if doc.id not in bound_docs]
        if not candidates:
            return None

        item_doi = _normalize_doi(str(item.get("doi") or ""))
        if item_doi:
            for doc in candidates:
                if _doc_doi(doc) == item_doi:
                    return doc

        item_title = _normalize_title(str(item.get("title") or ""))
        if item_title:
            for doc in candidates:
                for candidate in _doc_name_candidates(doc):
                    candidate_norm = _normalize_title(candidate)
                    if not candidate_norm:
                        continue
                    # 题名相等，或一方包含另一方（题录常带副标题/期刊信息）
                    if candidate_norm == item_title or (
                        len(candidate_norm) >= 12
                        and (candidate_norm in item_title or item_title in candidate_norm)
                    ):
                        return doc

        best_doc: KnowledgeDoc | None = None
        best_score = 0.0
        for doc in candidates:
            for candidate in _doc_name_candidates(doc):
                score = _similarity(str(item.get("title") or ""), candidate)
                if score > best_score:
                    best_doc, best_score = doc, score
        if best_doc is not None and best_score >= MATCH_THRESHOLD:
            return best_doc
        return None

    async def confirm_and_start(
        self,
        user_id: UUID,
        task_id: UUID,
        request: CorpusConfirmRequest,
        *,
        execution: TaskExecution,
    ) -> CorpusListOut:
        """确认锁定语料并启动规划。

        确认后写入：``strict_corpus=True``、``locked_document_ids``（全文文档）与
        ``document_ids``（沿用既有契约字段，知识库检索严格限定这批文档），
        并从 ``waiting_human`` 推进到 ``planning``（由 ``execution.start_planning``
        发事件、启动后台规划）。
        """
        task = await self._lock_owned(user_id, task_id)
        config = self._require_collecting(task)
        items = _load_items(task)
        if not items:
            raise ValidationException("语料清单为空，无法确认锁定")

        remove_ids = {str(item_id) for item_id in request.remove_item_ids}
        allow_abstract = {str(item_id) for item_id in request.allow_abstract_only_ids}
        kept: list[dict[str, Any]] = []
        for item in items:
            item_id = str(item.get("item_id"))
            if item_id in remove_ids:
                continue
            if item_id in allow_abstract:
                if not str(item.get("abstract") or "").strip():
                    raise ValidationException(
                        "该条目未提供摘要，不能按「仅摘要」锁定",
                        details={"item_id": item_id},
                    )
                item["status"] = "abstract_only"
            kept.append(item)

        locked_doc_ids = [
            str(item.get("doc_id"))
            for item in kept
            if item.get("status") == "fulltext_ready" and item.get("doc_id")
        ]
        # 仅摘要条目保留在清单里（作为 metadata 证据），但不进 locked_document_ids
        evidence_items = [
            item for item in kept if item.get("status") in {"fulltext_ready", "abstract_only"}
        ]
        if not evidence_items:
            raise ValidationException("锁定语料为空：至少需要 1 条已配对全文或允许仅摘要的条目")

        task.config = {
            **config,
            CORPUS_ITEMS_KEY: evidence_items,
            "strict_corpus": True,
            "locked_document_ids": locked_doc_ids,
            "document_ids": list(locked_doc_ids),
            "corpus_locked_at": datetime.now(UTC).isoformat(),
        }
        await self._session.commit()
        logger.info(
            "task_corpus_confirmed",
            task_id=str(task_id),
            locked_fulltext=len(locked_doc_ids),
            abstract_only=sum(
                1 for item in evidence_items if item.get("status") == "abstract_only"
            ),
        )

        # 事务已提交（配置先落库），再推进状态并启动规划：
        # start_planning 会重新加锁读任务，因此必须先 commit 避免读到旧配置。
        await execution.start_planning(task_id)
        return _list_out(
            evidence_items,
            search_terms=_search_terms(config),
            search_queries=_search_queries(config),
        )
