"""知识文档服务：上传持久化与 RAG 索引的事务编排。

职责（事务所有者）：
- ingest：受控存储 → 创建 KnowledgeDoc(indexing) → 解析/分块 → 写双索引
  → 持久化 DocChunk/VectorIndex → index_status=ready，单事务提交
- delete：owner 校验后同步移除双索引、物理文件与 ORM 行
- list / stats / search：owner-scoped 查询（检索强制 user_id 过滤）
- rebuild_bm25：从持久化的 ready 分块重建 BM25 内存索引（启动恢复）

失败语义：索引阶段任一环节失败 → 移除部分索引与临时文件 →
文档标记 failed → 提交 → 抛 ValidationException（数据库保留失败记录供排查）。
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

from fastapi import UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.exceptions import NotFoundException, ValidationException
from app.core.logging import get_logger
from app.db.models.knowledge import DocChunk, KnowledgeDoc, VectorIndex
from app.db.repositories.knowledge import KnowledgeRepository
from app.knowledge.models.document import ChunkStrategy, RetrievalResult, TextChunk
from app.knowledge.services.document_storage import DocumentStorage
from app.knowledge.services.index_manager import IndexManager
from app.knowledge.services.knowledge_base import KnowledgeBase
from app.knowledge.services.reference_linker import ReferenceLinker, doi_from_ref_id
from app.schemas.knowledge import KnowledgeSearchIn

logger = get_logger(__name__)

# 存储扩展名 → ORM doc_type 映射
_EXT_TO_DOC_TYPE: dict[str, str] = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".md": "markdown",
    ".markdown": "markdown",
    ".txt": "txt",
}

_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)

#: 文件名式标题的常见噪声：下载序号前缀、知网/万方式的「_2024.12345」尾部编号、扩展名。
_FILENAME_EXT_RE = re.compile(r"\.(?:pdf|docx?|md|markdown|txt|caj)$", re.IGNORECASE)
_FILENAME_LEADING_INDEX_RE = re.compile(r"^(?:\d{1,3}[_\-\s]+|\d{4}_)")
_FILENAME_TRAILING_ID_RE = re.compile(r"(?:__|_|-)\d{4}\.\d{4,5}(?:v\d+)?$")
_FILENAME_SEPARATOR_RE = re.compile(r"[_\s]+")

#: PDF 元数据里没有信息量的标题（下载器 / Office 默认值）。
_USELESS_EMBEDDED_TITLES = frozenset(
    {
        "untitled",
        "无标题",
        "未命名",
        "未命名文档",
        "document",
        "new document",
        "新建文档",
        "microsoft word",
    }
)


def looks_like_filename_title(value: str) -> bool:
    """判断标题是否「文件名式」（Issue #78 #1）。

    以 `2024_XXX.pdf`、`Attention_Is_All_You_Need` 这类下载文件名为代表：
    带扩展名、下载序号前缀、`_2024.12345` 尾部编号，或下划线连写且无空格。
    """
    text = (value or "").strip()
    if not text:
        return True
    if _FILENAME_EXT_RE.search(text):
        return True
    if _FILENAME_LEADING_INDEX_RE.match(text):
        return True
    if _FILENAME_TRAILING_ID_RE.search(text):
        return True
    return "_" in text and " " not in text


def clean_filename_title(value: str, *, fallback: str = "") -> str:
    """把「文件名式」标题清洗成可读题名（Issue #78 #1）。

    只处理文件名特征明显的输入；正常人工标题（含中文空格）原样返回，
    避免误伤 `2024 年……` 这类合法的数字开头标题。
    """
    text = (value or "").strip()
    if not text:
        return fallback
    if not looks_like_filename_title(text):
        return text[:256].strip()
    cleaned = _FILENAME_EXT_RE.sub("", text).strip()
    cleaned = _FILENAME_LEADING_INDEX_RE.sub("", cleaned)
    cleaned = _FILENAME_TRAILING_ID_RE.sub("", cleaned)
    cleaned = _FILENAME_SEPARATOR_RE.sub(" ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._-")
    if not cleaned:
        return fallback
    return cleaned[:256].strip()


def _usable_embedded_title(value: str) -> bool:
    """PDF 元数据标题是否可用（Issue #78 #1）。"""
    text = (value or "").strip()
    if not 4 <= len(text) <= 256:
        return False
    if "\n" in text or "\r" in text:
        return False
    if text.lower().strip(" ._-") in _USELESS_EMBEDDED_TITLES:
        return False
    # Office/下载器常见的 `<软件名> - 文件名` 前缀，不是真实题名
    if text.lower().startswith(("microsoft word", "microsoft powerpoint", "adobe acrobat")):
        return False
    if looks_like_filename_title(text):
        return False
    # 至少包含一个字母或汉字才有信息量（排除纯数字/编号标题）
    return re.search(r"[A-Za-z\u4e00-\u9fff]", text) is not None


def pdf_metadata_title(path: Path) -> str | None:
    """读取 PDF 内嵌元数据标题；不可用或读取失败时返回 None。

    PyMuPDF 只在真正需要时懒导入，且任何异常都降级为 None —— 元数据标题只是
    锦上添花，不能影响上传主流程。
    """
    try:
        import fitz
    except Exception:  # pragma: no cover - 依赖缺失时静默降级
        return None
    try:
        with fitz.open(path) as document:
            metadata = document.metadata or {}
        title = str(metadata.get("title") or "").strip()
    except Exception:
        logger.debug("knowledge_doc_pdf_metadata_unavailable", path=str(path))
        return None
    if not _usable_embedded_title(title):
        return None
    return title[:256]


def resolve_retrieval_ids(
    results: list[RetrievalResult],
    mapping: dict[str, tuple[str, str]],
) -> list[RetrievalResult]:
    """把检索结果的 chunk_id 解析为可回溯的 DocChunk/Doc UUID（Plan 3 证据链）。

    - 已经是 UUID 的结果（如 BM25 路径）原样保留；
    - 索引侧合成 id（Chroma/BGE 分块 id）按 `chroma_id → (chunk_id, doc_id)` 映射替换；
    - 映射缺失的结果直接丢弃：无法回溯到存储行的片段不能作为证据。
    """
    resolved: list[RetrievalResult] = []
    for item in results:
        if _UUID_RE.match(str(item.chunk_id)) and _UUID_RE.match(str(item.doc_id)):
            resolved.append(item)
            continue
        mapped = mapping.get(str(item.chunk_id))
        if mapped is None:
            continue
        resolved.append(replace(item, chunk_id=mapped[0], doc_id=mapped[1]))
    return resolved


def _round_robin_by_doc(items: list[RetrievalResult], limit: int) -> list[RetrievalResult]:
    """按文档轮转挑选检索结果，保证锁定语料的每篇文档都有代表证据。

    生产事故（任务 bd3303f4）：单一英文查询只命中 6 篇中文文献中一篇的英文参考文献
    段，导致「上传了 6 篇、成稿只引用 1 篇」。锁定语料场景下检索分高的文档不能把
    名额全部占满 —— 先每篇取一条，再按原顺序回溯补足到 ``limit``。
    """
    if limit <= 0 or not items:
        return []
    buckets: dict[str, list[RetrievalResult]] = {}
    for item in items:
        buckets.setdefault(str(item.doc_id), []).append(item)
    ordered: list[RetrievalResult] = []
    while len(ordered) < limit:
        progressed = False
        for bucket in buckets.values():
            if not bucket:
                continue
            ordered.append(bucket.pop(0))
            progressed = True
            if len(ordered) >= limit:
                break
        if not progressed:
            break
    return ordered


def extract_locator_metadata(position: Any, chunk_meta: Any) -> dict[str, Any]:
    """从 `DocChunk.position` / `chunk_meta` 提取标量定位字段，供索引与检索透传。"""
    meta: dict[str, Any] = {}
    if isinstance(position, dict):
        raw_start = position.get("page_start")
        raw_end = position.get("page_end")
        if isinstance(raw_start, int) and not isinstance(raw_start, bool) and raw_start >= 1:
            meta["page_start"] = raw_start
            if isinstance(raw_end, int) and not isinstance(raw_end, bool) and raw_end >= 1:
                meta["page_end"] = raw_end
            else:
                meta["page_end"] = raw_start
    if isinstance(chunk_meta, dict):
        raw_section = chunk_meta.get("section_title")
        if isinstance(raw_section, str) and raw_section.strip():
            meta["section_title"] = raw_section.strip()[:160]
        raw_table = chunk_meta.get("table_ref")
        if isinstance(raw_table, str) and raw_table.strip():
            meta["table_ref"] = raw_table.strip()[:64]
    return meta


class KnowledgeDocumentService:
    """知识文档事务编排服务。"""

    def __init__(
        self,
        db: AsyncSession,
        *,
        storage: DocumentStorage,
        index_manager: IndexManager,
        kb: KnowledgeBase,
    ) -> None:
        self._db = db
        self._repo = KnowledgeRepository(db)
        self._storage = storage
        self._mgr = index_manager
        self._kb = kb
        # 本次 submit_upload 是否复用了窗口内的同名文档（2026-12-02 发版体检 P1-1）：
        # 复用文档已经索引过/正在索引，HTTP 端点不应再排队一次后台索引，
        # 否则同一批分块会被重复写入 vector_index（chroma_id 唯一约束报错）。
        self.last_upload_reused = False
        settings = get_settings()
        self._embedding_model = settings.rag.embedding_model

    async def ingest(
        self,
        user_id: UUID,
        upload: UploadFile,
        *,
        title: str,
        strategy: ChunkStrategy,
        ref_id: str | None = None,
    ) -> KnowledgeDoc:
        """上传并索引文档（同步语义）：提交上传后立即处理，供测试与内部复用。

        真实 HTTP 上传端点应改用 `submit_upload()` + 后台 `process_document()`：
        解析/分块/embedding 是重活，放在请求内会超过 Cloudflare 边缘 100s 上限，
        浏览器收到无 CORS 头的错误页 → 报「网络连接中断」，而服务端仍在继续跑。
        """
        doc = await self.submit_upload(
            user_id, upload, title=title, strategy=strategy, ref_id=ref_id
        )
        return await self._process_document(doc, user_id, strategy=strategy)

    async def submit_upload(
        self,
        user_id: UUID,
        upload: UploadFile,
        *,
        title: str,
        strategy: ChunkStrategy,
        ref_id: str | None = None,
    ) -> KnowledgeDoc:
        """接收上传：受控存储 + 引用库关联 + 落库（`index_status="indexing"`）。

        只做 IO 很快的一步，提交后立即返回；解析/分块/写索引由
        `process_document()` 在后台完成。

        `ref_id` 是可选的上传提示（计划 Task B1）：命中引用库条目时把 `ref_id` /
        `doi` 写进 `meta_info`，Phase B 的全文补全据此把 OA 正文挂到引用库那一条
        文献上。匹配失败不影响上传，只是不写关联字段。
        """
        # 0. 标题清洗：下载器给的 `2024_XXX.pdf` / `Attention_Is_All_You_Need` 类
        #    文件名直接入库会污染参考文献（Issue #78 #1）。只清洗文件名特征明显的
        #    输入，正常人工标题保持原样。
        title = clean_filename_title(title, fallback=title.strip() or "未命名文档")

        # 1. 同名文档去重：上传响应在网络中断时会丢失，客户端自动重试可能让同一
        #    份文件落库多次（2026-12-01 生产事故：6 篇文献被重试成 20+ 条重复）。
        #    窗口内同名文档直接复用已有记录，不再重复存储/解析/embedding。
        recent = await self._find_recent_duplicate(user_id, title)
        if recent is not None:
            self.last_upload_reused = True
            logger.info(
                "knowledge_doc_upload_reused",
                doc_id=str(recent.id),
                user_id=str(user_id),
                title=title,
            )
            return recent

        # 2. 受控存储（路径穿越/签名/大小校验）
        stored = await self._storage.save(user_id, upload)
        doc_type = _EXT_TO_DOC_TYPE.get(stored.extension, "txt")
        # PDF 内嵌元数据标题通常比下载文件名更接近真实论文题名（Issue #78 #1）
        if doc_type == "pdf":
            embedded_title = pdf_metadata_title(stored.path)
            if embedded_title:
                logger.info(
                    "knowledge_doc_title_from_pdf_metadata",
                    doc_id=str(stored.doc_uuid),
                    pdf_title=embedded_title,
                )
                title = embedded_title
        doc_id_str = str(stored.doc_uuid)
        ref_hint = ref_id.strip() if ref_id else None
        doi_hint = doi_from_ref_id(ref_hint)

        # 2. 关联引用库条目（ref_id 精确 → 归一化 DOI → 归一化标题）
        linked = await ReferenceLinker(self._db).match(
            user_id,
            ref_id=ref_hint,
            doi=doi_hint,
            title=title,
        )
        meta_info: dict[str, Any] = {
            "original_name": stored.original_name,
            "file_size": stored.size,
        }
        if linked is not None:
            # 计划 Task B1 约定：命中后原样写回条目 ref_id 与 DOI（无 DOI 时为 None）
            meta_info["ref_id"] = linked.ref_id
            meta_info["doi"] = linked.doi or doi_hint

        # 3. 创建索引中的文档记录（先提交，后台任务用独立会话读得到）
        doc = KnowledgeDoc(
            id=stored.doc_uuid,
            user_id=user_id,
            title=title,
            source="upload",
            doc_type=doc_type,
            # as_posix()：S3 模式下 path 是对象键，Windows 的 `\` 会让 key 变形
            file_path=stored.path.as_posix(),
            index_status="indexing",
            chunk_count=0,
            meta_info=meta_info,
        )
        self._db.add(doc)
        await self._db.commit()
        await self._db.refresh(doc)
        logger.info(
            "knowledge_doc_upload_accepted",
            doc_id=doc_id_str,
            user_id=str(user_id),
            file_size=stored.size,
        )
        return doc

    async def _find_recent_duplicate(self, user_id: UUID, title: str) -> KnowledgeDoc | None:
        """窗口内是否存在同一用户的同名上传文档（用于重试幂等）。"""
        window = get_settings().knowledge.upload_dedupe_window_seconds
        if window <= 0 or not title.strip():
            return None
        cutoff = datetime.now(UTC) - timedelta(seconds=window)
        stmt = (
            select(KnowledgeDoc)
            .where(
                KnowledgeDoc.user_id == user_id,
                KnowledgeDoc.title == title,
                KnowledgeDoc.source == "upload",
                KnowledgeDoc.created_at >= cutoff,
                KnowledgeDoc.index_status != "failed",
            )
            .order_by(KnowledgeDoc.created_at.desc())
            .limit(1)
        )
        result = await self._db.execute(stmt)
        return result.scalar_one_or_none()

    async def process_document(
        self,
        doc_id: UUID,
        user_id: UUID,
        *,
        strategy: ChunkStrategy,
    ) -> KnowledgeDoc:
        """解析、分块并写入双索引（后台任务入口）；失败标记 failed 并抛异常。"""
        doc = await self._repo.get_for_user(user_id, doc_id)
        if doc is None:
            raise NotFoundException("文档不存在")
        return await self._process_document(doc, user_id, strategy=strategy)

    async def _process_document(
        self,
        doc: KnowledgeDoc,
        user_id: UUID,
        *,
        strategy: ChunkStrategy,
    ) -> KnowledgeDoc:
        """对已落库的文档执行解析/分块/写索引（不负责查库）。"""
        doc_id_str = str(doc.id)
        if not doc.file_path:
            raise ValidationException("文档缺少存储路径，无法索引")

        # 4. 解析 + 分块 + 写双索引（CPU/模型密集，放线程池避免阻塞事件循环）
        try:
            # 解析器只认本地文件：S3 后端在 localize 里下载到临时文件，退出即删除。
            # local 后端直接返回原路径，行为与改造前一致。
            async with self._storage.localize(doc.file_path) as local_path:
                _, chunks = await asyncio.to_thread(
                    self._mgr.prepare_document,
                    str(local_path),
                    doc_id=doc_id_str,
                    strategy=strategy,
                    metadata={"user_id": str(user_id)},
                )
            if not chunks:
                raise ValidationException("未能从文档中提取出文本内容")
            await asyncio.to_thread(self._mgr.index_chunks, chunks)

            # 4. 持久化分块行
            chunk_rows: list[DocChunk] = []
            for chunk in chunks:
                position: dict[str, Any] = {
                    "start_offset": getattr(chunk, "start_offset", 0),
                    "end_offset": getattr(chunk, "end_offset", 0),
                }
                if "page_start" in chunk.metadata:
                    position["page_start"] = chunk.metadata["page_start"]
                    position["page_end"] = chunk.metadata.get(
                        "page_end", chunk.metadata["page_start"]
                    )
                chunk_meta: dict[str, Any] = {}
                if chunk.metadata.get("section_title"):
                    chunk_meta["section_title"] = chunk.metadata["section_title"]
                if chunk.metadata.get("table_ref"):
                    chunk_meta["table_ref"] = chunk.metadata["table_ref"]
                row = DocChunk(
                    doc_id=doc.id,
                    chunk_index=chunk.metadata.get("chunk_index", 0),
                    content=chunk.text,
                    char_count=len(chunk.text),
                    position=position,
                    chunk_meta=chunk_meta or None,
                )
                self._db.add(row)
                chunk_rows.append(row)
            await self._db.flush()

            # 5. 持久化向量索引条目（与 Chroma 中的向量一一对应）
            for chunk, row in zip(chunks, chunk_rows, strict=True):
                self._db.add(
                    VectorIndex(
                        chunk_id=row.id,
                        doc_id=doc.id,
                        collection_name=self._mgr.collection_name,
                        chroma_id=chunk.chunk_id,
                        embedding_model=self._embedding_model,
                        vector_dim=self._mgr.embedding_dimension,
                        has_bm25_index=True,
                        indexed_at=datetime.now(UTC),
                    )
                )

            # 6. 索引完成
            doc.index_status = "ready"
            doc.chunk_count = len(chunks)
            await self._db.commit()
            await self._db.refresh(doc)
            logger.info(
                "knowledge_doc_ingested",
                doc_id=doc_id_str,
                user_id=str(user_id),
                chunks=len(chunks),
            )
            return doc
        except Exception as exc:
            await self._mark_failed(doc, user_id, exc)
            if isinstance(exc, ValidationException):
                raise
            raise ValidationException(f"文档索引失败：{exc}") from exc

    async def _mark_failed(self, doc: KnowledgeDoc, user_id: UUID, exc: Exception) -> None:
        """失败收尾：移除已写入的索引与物理文件，把文档标记为 failed 并记录原因。

        后台任务失败时没有请求级事务可回滚，必须显式清理，避免留下
        「failed 但向量索引里有残留 / 文件占用存储」的脏状态。
        """
        doc_id_str = str(doc.id)
        try:
            await asyncio.to_thread(self._mgr.remove_document, doc_id_str)
        except Exception as cleanup_exc:  # pragma: no cover - 清理失败不掩盖原始异常
            logger.warning(
                "knowledge_doc_cleanup_index_failed", doc_id=doc_id_str, error=str(cleanup_exc)
            )
        if doc.file_path:
            try:
                self._storage.delete(user_id, doc.file_path)
            except Exception as cleanup_exc:  # pragma: no cover - 同上
                logger.warning(
                    "knowledge_doc_cleanup_file_failed", doc_id=doc_id_str, error=str(cleanup_exc)
                )
        await self._db.rollback()
        fresh = await self._repo.get_for_user(user_id, doc.id)
        if fresh is not None:
            meta = dict(fresh.meta_info or {})
            meta["error"] = str(exc)[:500]
            fresh.meta_info = meta
            fresh.index_status = "failed"
            fresh.chunk_count = 0
            # 文件已删除：保留 file_path 会让后续「下载/删除」指向不存在的对象
            fresh.file_path = None
            await self._db.commit()
        logger.error("knowledge_doc_ingest_failed", doc_id=doc_id_str, error=str(exc))

    async def delete(self, user_id: UUID, doc_id: UUID) -> KnowledgeDoc:
        """删除文档：owner 校验 → 移除双索引 → 删物理文件 → 删 ORM 行。"""
        doc = await self._repo.get_for_user(user_id, doc_id)
        if doc is None:
            raise NotFoundException("文档不存在")

        removed = await asyncio.to_thread(self._mgr.remove_document, str(doc.id))
        if doc.file_path:
            self._storage.delete(user_id, doc.file_path)

        await self._repo.delete(doc)
        await self._db.commit()
        # 只失效该用户的检索缓存，不影响其他用户
        self._kb.invalidate_cache(str(user_id))
        logger.info(
            "knowledge_doc_deleted", doc_id=str(doc.id), user_id=str(user_id), removed=removed
        )
        return doc

    async def list_documents(self, user_id: UUID) -> list[KnowledgeDoc]:
        """列出用户名下文档。

        方法名不使用 `list`：它会遮蔽内置类型，使同类的 `-> list[...]` 注解
        被解析成方法引用（mypy `valid-type` 报错）。
        """
        """列出用户文档。"""
        return await self._repo.list_for_user(user_id)

    async def get_document(self, user_id: UUID, doc_id: UUID) -> KnowledgeDoc:
        """取单个文档（含归属校验）；不存在或不属于该用户一律 404 语义。"""
        doc = await self._repo.get_for_user(user_id, doc_id)
        if doc is None:
            raise NotFoundException("文档不存在")
        return doc

    async def stats(self, user_id: UUID) -> tuple[int, int]:
        """统计用户文档数与分块数。"""
        return await self._repo.stats_for_user(user_id)

    async def index_health(self, user_id: UUID) -> dict[str, Any]:
        """计算该用户知识库的**真实**索引健康状态（2026-10-23）。

        ## 为什么需要它

        `/knowledge/stats` 原先把两个 ready 标志硬编码为 `True`。那是把
        「未知」伪装成「就绪」—— 本会话已因同类谎言（数据库说向量就绪、
        Chroma 只有 4 条）导致向量检索静默失效，最后靠实验异常才追查到。

        现在一切来自可验证的事实：

        - `vector_index_ready`：向量索引行数 == 分块数，且分块数 > 0；
        - `bm25_index_ready`：进程内 BM25 索引确实就绪（查不到就报 False）。

        `index_failed_count` / `indexing_count` 供页面提示「哪些需要你处理」。
        """
        total_docs, total_chunks = await self._repo.stats_for_user(user_id)
        vector_rows = await self._repo.vector_rows_for_user(user_id)
        status_counts = await self._repo.index_status_counts_for_user(user_id)

        # 向量索引完整：有分块，且每个分块都有对应的向量索引行
        vector_ready = total_chunks > 0 and vector_rows == total_chunks

        return {
            "total_docs": total_docs,
            "total_chunks": total_chunks,
            "vector_index_ready": vector_ready,
            "bm25_index_ready": self._bm25_ready(),
            "vector_index_rows": vector_rows,
            "index_failed_count": status_counts.get("failed", 0),
            "indexing_count": status_counts.get("indexing", 0),
        }

    @staticmethod
    def _bm25_ready() -> bool:
        """进程内 BM25 索引是否**确实**就绪。

        取不到索引管理器（未初始化）时返回 False —— 「确认不了」不能显示成
        「就绪」，否则又回到硬编码 `True` 的老问题。
        """
        try:
            from app.knowledge.services.factory import get_index_manager

            return bool(get_index_manager().get_stats().bm25_index_ready)
        except Exception:  # 未初始化 / 实现差异：一律视为「无法确认」
            return False

    async def search(self, user_id: UUID, request: KnowledgeSearchIn) -> list[RetrievalResult]:
        """检索：强制 user_id 过滤 + namespace 缓存隔离。"""
        return self._kb.query(
            request.query,
            top_k=request.top_k,
            where={"user_id": str(user_id)},
            namespace=str(user_id),
            skip_cache=request.skip_cache,
            skip_rerank=request.skip_rerank,
            retrieval_mode=request.retrieval_mode,
        )

    async def search_for_context(
        self,
        user_id: UUID,
        query: str,
        *,
        top_k: int = 8,
        doc_ids: list[UUID] | None = None,
        retrieval_mode: Literal["vector", "hybrid_rerank"] | None = None,
    ) -> list[RetrievalResult]:
        """证据上下文检索入口（Plan 3 Task 2）：与 search 同一 owner 隔离语义。

        检索后把索引侧 chunk_id 解析为存储行 UUID（`VectorIndex.chroma_id` 映射），
        保证每条证据都能回溯到 `DocChunk` / `KnowledgeDoc`。

        ``doc_ids`` 非 None 时**严格限定**只返回这些文档的分块（语料锁定任务）：
        索引层的 ``where`` 只支持 user 过滤，没法按文档集合过滤，所以先把召回窗口
        放大到 ``top_k × 10``（下限 50、上限 200）再在应用层过滤 —— 锁定文档通常
        只占用户知识库的一小部分，用原始 top_k 直接查很可能一条都命不中。
        过滤必须在 `_attach_storage_ids` 之后：未解析前 doc_id 可能还是索引侧串。
        """
        if doc_ids is None:
            results = await self.search(
                user_id,
                KnowledgeSearchIn(query=query, top_k=top_k, retrieval_mode=retrieval_mode),
            )
            resolved = await self._attach_storage_ids(results)
            return await self._backfill_locator_metadata(resolved)

        allowed = {str(doc_id) for doc_id in doc_ids}
        if not allowed:
            # 锁定语料但没有任何全文文档：返回空证据（由上层标记 insufficient），
            # 绝不退化成「搜整个知识库」——那会违反锁定语义。
            return []
        # 召回窗口放大：锁定文档只占用户知识库一小部分，原始 top_k 很容易一条都命不中。
        # 上限受 `KnowledgeSearchIn.top_k` 契约约束（le=50），所以这里最多放到 50。
        expanded_top_k = min(max(top_k * 10, 50), 50)
        results = await self.search(
            user_id,
            KnowledgeSearchIn(query=query, top_k=expanded_top_k, retrieval_mode=retrieval_mode),
        )
        resolved = await self._attach_storage_ids(results)
        matched = [item for item in resolved if str(item.doc_id) in allowed]
        # 锁定语料任务的核心承诺是「每篇锁定文献都该有机会进证据池」：
        # 单一查询往往只命中一篇文档（生产事故 bd3303f4：英文查询只命中一篇论文的
        # 英文参考文献段，6 篇锁定语料只有 1 篇被引用）。因此按文档轮转取 chunk，
        # 先保证覆盖面，再按原检索分序在文档内排序。
        filtered = _round_robin_by_doc(matched, top_k)
        return await self._backfill_locator_metadata(filtered)

    async def _attach_storage_ids(
        self,
        results: list[RetrievalResult],
    ) -> list[RetrievalResult]:
        """按 `VectorIndex.chroma_id` 映射把结果 id 换成存储层 UUID。"""
        pending = [item.chunk_id for item in results if not _UUID_RE.match(str(item.chunk_id))]
        if not pending:
            return results
        rows = (
            await self._db.execute(
                select(VectorIndex.chroma_id, VectorIndex.chunk_id, VectorIndex.doc_id).where(
                    VectorIndex.chroma_id.in_(pending)
                )
            )
        ).all()
        mapping = {
            str(chroma_id): (str(chunk_id), str(doc_id)) for chroma_id, chunk_id, doc_id in rows
        }
        return resolve_retrieval_ids(results, mapping)

    async def _backfill_locator_metadata(
        self,
        results: list[RetrievalResult],
    ) -> list[RetrievalResult]:
        """若检索结果缺少定位或文档标题，从 `DocChunk` 与 `KnowledgeDoc` 批量回填。"""
        pending_ids: list[UUID] = []
        seen: set[UUID] = set()
        pending_doc_ids: list[UUID] = []
        seen_docs: set[UUID] = set()
        for item in results:
            meta = item.metadata or {}
            if not meta.get("doc_title") and _UUID_RE.match(str(item.doc_id)):
                did = UUID(str(item.doc_id))
                if did not in seen_docs:
                    seen_docs.add(did)
                    pending_doc_ids.append(did)
            if any(k in meta for k in ("page_start", "section_title", "table_ref")):
                continue
            if not _UUID_RE.match(str(item.chunk_id)):
                continue
            cid = UUID(str(item.chunk_id))
            if cid not in seen:
                seen.add(cid)
                pending_ids.append(cid)
        if self._db is None or (not pending_ids and not pending_doc_ids):
            return results

        by_id: dict[str, dict[str, Any]] = {}
        if pending_ids:
            rows = (
                await self._db.execute(
                    select(DocChunk.id, DocChunk.position, DocChunk.chunk_meta).where(
                        DocChunk.id.in_(pending_ids)
                    )
                )
            ).all()
            for chunk_id, position, chunk_meta in rows:
                loc = extract_locator_metadata(position, chunk_meta)
                if loc:
                    by_id[str(chunk_id)] = loc

        doc_titles: dict[str, str] = {}
        if pending_doc_ids:
            doc_rows = (
                await self._db.execute(
                    select(KnowledgeDoc.id, KnowledgeDoc.title).where(
                        KnowledgeDoc.id.in_(pending_doc_ids)
                    )
                )
            ).all()
            for doc_id, title in doc_rows:
                clean = str(title or "").strip()
                if clean:
                    doc_titles[str(doc_id)] = clean

        if not by_id and not doc_titles:
            return results

        enriched: list[RetrievalResult] = []
        for item in results:
            extra: dict[str, Any] = dict(by_id.get(str(item.chunk_id)) or {})
            doc_title = doc_titles.get(str(item.doc_id))
            if doc_title:
                extra["doc_title"] = doc_title
            if not extra:
                enriched.append(item)
                continue
            merged = {**extra, **(item.metadata or {})}
            enriched.append(replace(item, metadata=merged))
        return enriched

    async def rebuild_bm25(self) -> int:
        """从持久化的 ready 分块重建 BM25 内存索引（启动恢复场景）。"""
        rows = (
            await self._db.execute(
                select(DocChunk, KnowledgeDoc.user_id)
                .join(KnowledgeDoc, KnowledgeDoc.id == DocChunk.doc_id)
                .where(KnowledgeDoc.index_status == "ready")
            )
        ).all()
        chunks: list[TextChunk] = []
        for chunk, user_id in rows:
            meta: dict[str, Any] = {"user_id": str(user_id), "chunk_index": chunk.chunk_index}
            meta.update(extract_locator_metadata(chunk.position, chunk.chunk_meta))
            chunks.append(
                TextChunk(
                    chunk_id=str(chunk.id),
                    doc_id=str(chunk.doc_id),
                    text=chunk.content,
                    metadata=meta,
                )
            )
        count = await asyncio.to_thread(self._mgr.rebuild_bm25_from_chunks, chunks)
        logger.info("bm25_rebuilt", chunks=count)
        return count
