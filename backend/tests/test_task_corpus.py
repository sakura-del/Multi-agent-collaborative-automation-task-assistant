"""语料锁定（人工收集文献）服务与端点测试（语料锁定计划 §3.2 / §3.4 / §6）。

覆盖：
1. `TaskCorpusService.add_items`：归属校验、状态校验、题名/DOI 幂等去重；
2. `match_uploaded_docs`：手动绑定优先、DOI → 题名 → 标题/文件名配对、
   未配对文档回显、跨用户文档拒收；
3. `confirm_and_start`：剔除条目 / 仅摘要准入、写 `strict_corpus` /
   `locked_document_ids` / `document_ids`、调用 `execution.start_planning`；
4. `TaskExecution.submit` 的 manual_collect 分支：创建即 waiting_human、
   写 `_waiting_reason="corpus_upload"`、**不启动规划**；`start_planning`
   再从 waiting_human 推进到 planning 并调度 `_plan`；
5. `KnowledgeDocumentService.search_for_context` 的 `doc_ids` 严格限定
   （先放大召回再过滤、空集合不退化成全库检索）；
6. 4 个语料 HTTP 端点的状态码与错误映射（404 / 400 / 201 / 202）。

本文件使用文件型 SQLite（每个 session 独立连接），与 `test_task_execution.py`
同一模式，不连真实数据库。
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.core.exceptions import NotFoundException, ValidationException
from app.db.base import Base
from app.db.models.knowledge import KnowledgeDoc
from app.db.models.task import Task
from app.db.models.user import User
from app.db.session import get_db
from app.knowledge.models.document import RetrievalResult
from app.knowledge.services.document_service import KnowledgeDocumentService
from app.orchestration.contracts import LiteratureReviewRequest, TaskStatus
from app.orchestration.events import InMemoryEventPublisher
from app.orchestration.runtime import RuntimeContainer
from app.orchestration.services.task_corpus import TaskCorpusService
from app.orchestration.services.task_execution import TaskExecution
from app.schemas.corpus import (
    CorpusAddRequest,
    CorpusConfirmRequest,
    CorpusItemIn,
    CorpusMatchDocsRequest,
)

# ===== 夹具与工具 =====


async def _setup_engine(tmp_path: Path) -> tuple[Any, Any]:
    """文件型 SQLite：每个 session 独立连接，跨 session 断言可见。"""
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'task-corpus.db').as_posix()}",
        connect_args={"timeout": 10},
    )
    async with engine.begin() as connection:
        await connection.exec_driver_sql("PRAGMA journal_mode=WAL")
        await connection.run_sync(Base.metadata.create_all)
    return engine, async_sessionmaker(engine, expire_on_commit=False)


def _manual_config(**extra: Any) -> dict[str, Any]:
    config: dict[str, Any] = {
        "corpus_mode": "manual_collect",
        "trace_id": uuid.uuid4().hex,
        "max_documents": 5,
    }
    config.update(extra)
    return config


async def _create_task(
    factory: Any,
    *,
    user_id: uuid.UUID,
    config: dict[str, Any] | None = None,
    status: str = TaskStatus.WAITING_HUMAN.value,
) -> uuid.UUID:
    async with factory() as session:
        task = Task(
            user_id=user_id,
            title="人工收集语料的文献综述",
            description="测试任务",
            task_type="literature_review",
            status=status,
            config=config if config is not None else _manual_config(),
        )
        session.add(task)
        await session.commit()
        return task.id


async def _create_doc(
    factory: Any,
    *,
    user_id: uuid.UUID,
    title: str,
    file_path: str | None = None,
    meta: dict[str, Any] | None = None,
) -> uuid.UUID:
    async with factory() as session:
        doc = KnowledgeDoc(
            user_id=user_id,
            title=title,
            source="upload",
            doc_type="pdf",
            file_path=file_path,
            meta_info=meta or {},
            index_status="ready",
            chunk_count=1,
        )
        session.add(doc)
        await session.commit()
        return doc.id


async def _load_task(factory: Any, task_id: uuid.UUID) -> Task:
    async with factory() as session:
        task = (await session.execute(select(Task).where(Task.id == task_id))).scalar_one()
        return task


async def _load_config(factory: Any, task_id: uuid.UUID) -> dict[str, Any]:
    task = await _load_task(factory, task_id)
    return dict(task.config or {})


async def _add_corpus_items(
    factory: Any,
    user_id: uuid.UUID,
    task_id: uuid.UUID,
    items: list[CorpusItemIn],
) -> Any:
    async with factory() as session:
        return await TaskCorpusService(session).add_items(
            user_id, task_id, CorpusAddRequest(items=items)
        )


class _RecordingExecution:
    """记录 `start_planning` 调用的 TaskExecution 替身（不跑真实规划）。"""

    def __init__(self) -> None:
        self.started: list[uuid.UUID] = []

    async def start_planning(self, task_id: uuid.UUID) -> None:
        self.started.append(task_id)


def _item(title: str, **overrides: Any) -> CorpusItemIn:
    payload: dict[str, Any] = {"title": title}
    payload.update(overrides)
    return CorpusItemIn(**payload)


# ===== add_items =====


@pytest.mark.asyncio
class TestAddItems:
    async def test_add_items_persists_and_is_idempotent(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            first = await _add_corpus_items(
                factory,
                user_id,
                task_id,
                [
                    _item("Retrieval-Augmented Generation", doi="10.1000/XYZ", year=2020),
                    _item("Attention Is All You Need", year=2017),
                ],
            )
            assert first.total == 2
            assert first.pending_pdf == 2
            assert all(item.item_id.startswith("ci_") for item in first.items)

            # 幂等：题名大小写/标点差异、DOI 带 URL 前缀都算同一条
            second = await _add_corpus_items(
                factory,
                user_id,
                task_id,
                [
                    _item("retrieval augmented  generation", year=2020),
                    _item("新文献", doi="https://doi.org/10.1000/xyz", year=2021),
                ],
            )
            assert second.total == 2

            config = await _load_config(factory, task_id)
            assert len(config["corpus_items"]) == 2
            # 其它 config 键不能被覆盖（任务配置是共享快照）
            assert config["max_documents"] == 5
            assert config["corpus_mode"] == "manual_collect"
        finally:
            await engine.dispose()

    async def test_list_returns_search_terms_from_keywords(self, tmp_path: Path) -> None:
        """语料清单下发「知网/维普检索词」，来源是任务创建时的关键词而不是标题。"""
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(
            factory,
            user_id=user_id,
            config=_manual_config(keywords=["运动手环", "低功耗", "运动手环", ""]),
        )
        try:
            result = await _add_corpus_items(factory, user_id, task_id, [_item("某文献")])
            assert result.search_terms == ["运动手环", "低功耗"]

            async with factory() as session:
                listing = await TaskCorpusService(session).get_corpus(user_id, task_id)
            assert listing.search_terms == ["运动手环", "低功耗"]

            # 没有关键词时返回空列表：绝不拿任务标题冒充检索词
            plain_task = await _create_task(factory, user_id=user_id, config=_manual_config())
            async with factory() as session:
                plain = await TaskCorpusService(session).get_corpus(user_id, plain_task)
            assert plain.search_terms == []
        finally:
            await engine.dispose()

    async def test_add_items_rejects_auto_search_mode(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(
            factory, user_id=user_id, config={"corpus_mode": "auto_search"}
        )
        try:
            with pytest.raises(ValidationException):
                await _add_corpus_items(factory, user_id, task_id, [_item("某文献")])
        finally:
            await engine.dispose()

    async def test_add_items_rejects_wrong_status(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(
            factory,
            user_id=user_id,
            status=TaskStatus.PLANNING.value,
        )
        try:
            with pytest.raises(ValidationException):
                await _add_corpus_items(factory, user_id, task_id, [_item("某文献")])
        finally:
            await engine.dispose()

    async def test_add_items_unknown_task_not_found(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        try:
            with pytest.raises(NotFoundException):
                await _add_corpus_items(factory, uuid.uuid4(), uuid.uuid4(), [_item("x")])
        finally:
            await engine.dispose()

    async def test_add_items_rejects_cross_user(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        owner_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=owner_id)
        try:
            with pytest.raises(NotFoundException):
                await _add_corpus_items(factory, uuid.uuid4(), task_id, [_item("x")])
        finally:
            await engine.dispose()


# ===== match_uploaded_docs =====


@pytest.mark.asyncio
class TestMatchUploadedDocs:
    async def test_matches_by_doi_title_and_similarity(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            await _add_corpus_items(
                factory,
                user_id,
                task_id,
                [
                    _item("Retrieval-Augmented Generation", doi="10.1000/rag", year=2020),
                    _item("Attention Is All You Need", year=2017),
                    _item("A Survey of Retrieval Augmented Generation", year=2023),
                ],
            )
            doi_doc = await _create_doc(
                factory,
                user_id=user_id,
                title="上传文件-1",
                meta={"doi": "https://doi.org/10.1000/RAG"},
            )
            title_doc = await _create_doc(
                factory, user_id=user_id, title="attention is all you need"
            )
            # 走相似度分支：标题既不相等也不互相包含（多了 "A Survey of"）
            similar_doc = await _create_doc(
                factory, user_id=user_id, title="Survey of Retrieval Augmented Generation"
            )
            unrelated_doc = await _create_doc(
                factory, user_id=user_id, title="Unrelated Paper About Databases"
            )

            async with factory() as session:
                result = await TaskCorpusService(session).match_uploaded_docs(
                    user_id,
                    task_id,
                    CorpusMatchDocsRequest(
                        document_ids=[doi_doc, title_doc, similar_doc, unrelated_doc]
                    ),
                )
            matched_by_doc = {
                item.doc_id: item for item in result.matched if item.doc_id is not None
            }
            assert str(doi_doc) in matched_by_doc
            assert str(title_doc) in matched_by_doc
            assert str(similar_doc) in matched_by_doc
            assert result.unmatched_document_ids == [unrelated_doc]

            config = await _load_config(factory, task_id)
            statuses = {item["title"]: item["status"] for item in config["corpus_items"]}
            assert statuses["Retrieval-Augmented Generation"] == "fulltext_ready"
            assert statuses["Attention Is All You Need"] == "fulltext_ready"
        finally:
            await engine.dispose()

    async def test_manual_binding_wins(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            added = await _add_corpus_items(
                factory,
                user_id,
                task_id,
                [_item("Attention Is All You Need", year=2017)],
            )
            item_id = added.items[0].item_id
            auto_doc = await _create_doc(
                factory, user_id=user_id, title="Attention Is All You Need"
            )
            bound_doc = await _create_doc(factory, user_id=user_id, title="手动指定的另一份文件")

            async with factory() as session:
                result = await TaskCorpusService(session).match_uploaded_docs(
                    user_id,
                    task_id,
                    CorpusMatchDocsRequest(
                        document_ids=[auto_doc, bound_doc],
                        manual_bindings={item_id: bound_doc},
                    ),
                )
            assert result.matched[0].doc_id == str(bound_doc)
            assert auto_doc in result.unmatched_document_ids
        finally:
            await engine.dispose()

    async def test_rejects_cross_user_document(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            await _add_corpus_items(factory, user_id, task_id, [_item("某文献")])
            other_doc = await _create_doc(factory, user_id=uuid.uuid4(), title="别人的文档")
            async with factory() as session:
                with pytest.raises(ValidationException):
                    await TaskCorpusService(session).match_uploaded_docs(
                        user_id,
                        task_id,
                        CorpusMatchDocsRequest(document_ids=[other_doc]),
                    )
        finally:
            await engine.dispose()

    async def test_rejects_when_corpus_empty(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            doc = await _create_doc(factory, user_id=user_id, title="文档")
            async with factory() as session:
                with pytest.raises(ValidationException):
                    await TaskCorpusService(session).match_uploaded_docs(
                        user_id,
                        task_id,
                        CorpusMatchDocsRequest(document_ids=[doc]),
                    )
        finally:
            await engine.dispose()


# ===== confirm_and_start =====


@pytest.mark.asyncio
class TestConfirmAndStart:
    async def test_confirm_locks_config_and_starts_planning(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            added = await _add_corpus_items(
                factory,
                user_id,
                task_id,
                [
                    _item("已配全文", year=2020),
                    _item("仅摘要条目", year=2021, abstract="这是摘要内容。"),
                    _item("被剔除条目", year=2022),
                ],
            )
            item_ids = {item.title: item.item_id for item in added.items}
            fulltext_doc = await _create_doc(factory, user_id=user_id, title="已配全文")
            async with factory() as session:
                await TaskCorpusService(session).match_uploaded_docs(
                    user_id,
                    task_id,
                    CorpusMatchDocsRequest(
                        document_ids=[fulltext_doc],
                        manual_bindings={item_ids["已配全文"]: fulltext_doc},
                    ),
                )

            execution = _RecordingExecution()
            async with factory() as session:
                locked = await TaskCorpusService(session).confirm_and_start(
                    user_id,
                    task_id,
                    CorpusConfirmRequest(
                        allow_abstract_only_ids=[item_ids["仅摘要条目"]],
                        remove_item_ids=[item_ids["被剔除条目"]],
                    ),
                    execution=execution,  # type: ignore[arg-type]
                )
            assert locked.total == 2
            assert locked.fulltext_ready == 1
            assert locked.abstract_only == 1
            assert execution.started == [task_id]

            config = await _load_config(factory, task_id)
            assert config["strict_corpus"] is True
            assert config["locked_document_ids"] == [str(fulltext_doc)]
            assert config["document_ids"] == [str(fulltext_doc)]
            assert "corpus_locked_at" in config
            kept_titles = {item["title"] for item in config["corpus_items"]}
            assert kept_titles == {"已配全文", "仅摘要条目"}
        finally:
            await engine.dispose()

    async def test_confirm_requires_abstract_for_abstract_only(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            added = await _add_corpus_items(
                factory, user_id, task_id, [_item("没有摘要的条目", year=2020)]
            )
            item_id = added.items[0].item_id
            async with factory() as session:
                with pytest.raises(ValidationException):
                    await TaskCorpusService(session).confirm_and_start(
                        user_id,
                        task_id,
                        CorpusConfirmRequest(allow_abstract_only_ids=[item_id]),
                        execution=_RecordingExecution(),  # type: ignore[arg-type]
                    )
            # 失败不应改写状态/配置
            config = await _load_config(factory, task_id)
            assert "strict_corpus" not in config
        finally:
            await engine.dispose()

    async def test_confirm_rejects_when_nothing_ready(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(factory, user_id=user_id)
        try:
            await _add_corpus_items(factory, user_id, task_id, [_item("只有题录", year=2020)])
            async with factory() as session:
                with pytest.raises(ValidationException):
                    await TaskCorpusService(session).confirm_and_start(
                        user_id,
                        task_id,
                        CorpusConfirmRequest(),
                        execution=_RecordingExecution(),  # type: ignore[arg-type]
                    )
        finally:
            await engine.dispose()

    async def test_confirm_rejects_non_waiting_task(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        user_id = uuid.uuid4()
        task_id = await _create_task(
            factory,
            user_id=user_id,
            status=TaskStatus.PLANNING.value,
        )
        try:
            async with factory() as session:
                with pytest.raises(ValidationException):
                    await TaskCorpusService(session).confirm_and_start(
                        user_id,
                        task_id,
                        CorpusConfirmRequest(),
                        execution=_RecordingExecution(),  # type: ignore[arg-type]
                    )
        finally:
            await engine.dispose()


# ===== TaskExecution.submit（manual_collect）/ start_planning =====


@pytest.mark.asyncio
class TestManualCollectSubmission:
    async def test_submit_manual_collect_waits_human_without_planning(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        container = RuntimeContainer(
            session_factory=factory,
            event_publisher=InMemoryEventPublisher(),
        )
        execution = TaskExecution(container)
        user_id = uuid.uuid4()
        try:
            task_id = await execution.submit(
                user_id,
                LiteratureReviewRequest(
                    topic="人工收集语料的综述",
                    keywords=["RAG"],
                    corpus_mode="manual_collect",
                ),
            )
            snapshot = await execution.get_snapshot(user_id, task_id)
            assert snapshot.status == TaskStatus.WAITING_HUMAN.value
            assert snapshot.waiting_reason == "corpus_upload"
            assert snapshot.plan is None
            assert snapshot.plan_version == 0
            assert snapshot.subtasks == []

            # 不启动规划：稍等再读仍是 waiting_human，plan_version 仍为 0
            await asyncio.sleep(0.05)
            again = await execution.get_snapshot(user_id, task_id)
            assert again.status == TaskStatus.WAITING_HUMAN.value
            assert again.plan_version == 0

            config = await _load_config(factory, task_id)
            assert config["corpus_mode"] == "manual_collect"
            assert config["_waiting_reason"] == "corpus_upload"
        finally:
            await container.close()
            await engine.dispose()

    async def test_start_planning_tracks_plan_and_clears_reason(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        container = RuntimeContainer(
            session_factory=factory,
            event_publisher=InMemoryEventPublisher(),
        )
        execution = TaskExecution(container)
        user_id = uuid.uuid4()
        try:
            task_id = await execution.submit(
                user_id,
                LiteratureReviewRequest(
                    topic="人工收集语料的综述",
                    keywords=["RAG"],
                    corpus_mode="manual_collect",
                ),
            )
            started: list[uuid.UUID] = []
            done = asyncio.Event()

            async def fake_plan(planning_task_id: uuid.UUID) -> None:
                started.append(planning_task_id)
                done.set()

            execution._plan = fake_plan  # type: ignore[method-assign]
            await execution.start_planning(task_id)
            await asyncio.wait_for(done.wait(), timeout=2.0)

            snapshot = await execution.get_snapshot(user_id, task_id)
            assert started == [task_id]
            assert snapshot.status == TaskStatus.PLANNING.value
            assert snapshot.waiting_reason is None
            config = await _load_config(factory, task_id)
            assert "_waiting_reason" not in config
        finally:
            await container.close()
            await engine.dispose()

    async def test_start_planning_rejects_non_waiting_task(self, tmp_path: Path) -> None:
        engine, factory = await _setup_engine(tmp_path)
        container = RuntimeContainer(
            session_factory=factory,
            event_publisher=InMemoryEventPublisher(),
        )
        execution = TaskExecution(container)
        user_id = uuid.uuid4()
        try:
            task_id = await execution.submit(
                user_id,
                LiteratureReviewRequest(
                    topic="人工收集语料的综述",
                    keywords=["RAG"],
                    corpus_mode="manual_collect",
                ),
            )

            # 先推进一次，再重复确认应当报「不在语料待确认状态」；
            # 打补丁避免真实 _plan 触发 LLM（本用例只验证状态机）
            async def fake_plan(_task_id: uuid.UUID) -> None:
                return None

            execution._plan = fake_plan  # type: ignore[method-assign]
            await execution.start_planning(task_id)
            with pytest.raises(ValidationException):
                await execution.start_planning(task_id)
            with pytest.raises(NotFoundException):
                await execution.start_planning(uuid.uuid4())
        finally:
            await container.close()
            await engine.dispose()


# ===== 知识库检索严格限定 doc_ids =====


class _ScopedDocumentService(KnowledgeDocumentService):
    """只替换检索方法：验证 search_for_context 的过滤与放大召回逻辑。"""

    def __init__(self, results: list[RetrievalResult]) -> None:
        # 不走真实构造（不需要 storage/index_manager/kb）
        self._results = results
        self._db = None
        self.requested_top_k: list[int] = []

    async def search(self, user_id: Any, request: Any) -> list[RetrievalResult]:
        self.requested_top_k.append(request.top_k)
        return list(self._results)


def _hit(doc_id: uuid.UUID, text: str = "证据片段") -> RetrievalResult:
    return RetrievalResult(
        chunk_id=str(uuid.uuid4()),
        doc_id=str(doc_id),
        text=text,
        score=1.0,
        metadata={"doc_title": "文档标题"},
    )


@pytest.mark.asyncio
class TestSearchForContextScoping:
    async def test_filters_results_to_locked_documents(self) -> None:
        target = uuid.uuid4()
        other = uuid.uuid4()
        service = _ScopedDocumentService([_hit(target), _hit(other), _hit(target)])
        results = await service.search_for_context(
            uuid.uuid4(), "RAG 证据", top_k=2, doc_ids=[target]
        )
        assert [item.doc_id for item in results] == [str(target)] * 2
        # 召回窗口必须先放大（top_k=2 → 下限 50），否则锁定文档很容易被挤掉
        assert service.requested_top_k == [50]

    async def test_empty_doc_ids_returns_empty_without_searching(self) -> None:
        service = _ScopedDocumentService([_hit(uuid.uuid4())])
        results = await service.search_for_context(uuid.uuid4(), "RAG 证据", top_k=5, doc_ids=[])
        assert results == []
        assert service.requested_top_k == []

    async def test_without_doc_ids_keeps_original_top_k(self) -> None:
        doc_id = uuid.uuid4()
        service = _ScopedDocumentService([_hit(doc_id)])
        results = await service.search_for_context(uuid.uuid4(), "RAG 证据", top_k=3)
        assert len(results) == 1
        assert service.requested_top_k == [3]

    async def test_expanded_window_respects_schema_cap(self) -> None:
        """放大召回窗口不能超过 `KnowledgeSearchIn.top_k` 契约上限（le=50）。

        生产 n2 节点踩过：top_k=8 → 窗口 80 直接 pydantic 校验失败（任务卡 waiting_human）。
        """
        doc_id = uuid.uuid4()
        service = _ScopedDocumentService([_hit(doc_id)])
        results = await service.search_for_context(
            uuid.uuid4(), "RAG 证据", top_k=8, doc_ids=[doc_id]
        )
        assert [item.doc_id for item in results] == [str(doc_id)]
        assert service.requested_top_k == [50]

    async def test_distributes_chunks_across_locked_documents(self) -> None:
        """锁定语料的每篇文档都要有机会进证据池（生产事故 bd3303f4）。

        单查询只命中一篇文档时，6 篇锁定语料会变成「只引用 1 篇」。轮转取数应保证
        命中结果里每篇文档至少先拿一条，再按检索分序回填。
        """
        doc_a, doc_b, doc_c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        service = _ScopedDocumentService(
            [
                _hit(doc_a),
                _hit(doc_a),
                _hit(doc_a),
                _hit(doc_b),
                _hit(doc_b),
                _hit(doc_c),
            ]
        )
        results = await service.search_for_context(
            uuid.uuid4(), "STM32 运动手环", top_k=3, doc_ids=[doc_a, doc_b, doc_c]
        )
        assert {item.doc_id for item in results} == {str(doc_a), str(doc_b), str(doc_c)}

    async def test_search_provider_forwards_doc_ids(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """`KnowledgeSearchProvider` 必须把 doc_ids 透传给存储层服务。

        语料锁定任务走 RuntimeContainer 的 provider 适配器；漏传会被 SQLAlchemy/
        Python 直接抛 `unexpected keyword argument`（生产 n2 节点踩过）。
        """
        from app.knowledge.services import search_provider as provider_module

        captured: dict[str, Any] = {}

        class _FakeSession:
            async def __aenter__(self) -> _FakeSession:
                return self

            async def __aexit__(self, *_exc: Any) -> bool:
                return False

        class _FakeService:
            def __init__(self, *_args: Any, **_kwargs: Any) -> None:
                pass

            async def search_for_context(
                self,
                _user_id: Any,
                _query: str,
                *,
                top_k: int = 8,
                doc_ids: list[uuid.UUID] | None = None,
            ) -> list[str]:
                captured.update({"top_k": top_k, "doc_ids": doc_ids})
                return ["ok"]

        monkeypatch.setattr(provider_module, "KnowledgeDocumentService", _FakeService)
        monkeypatch.setattr(provider_module, "get_storage", lambda: None)
        monkeypatch.setattr(provider_module, "get_index_manager", lambda: None)
        monkeypatch.setattr(provider_module, "get_kb", lambda: None)
        provider = provider_module.KnowledgeSearchProvider(session_factory=lambda: _FakeSession())  # type: ignore[arg-type]
        locked = [uuid.uuid4(), uuid.uuid4()]
        results = await provider.search_for_context(
            uuid.uuid4(), "RAG 证据", top_k=5, doc_ids=locked
        )
        assert results == ["ok"]
        assert captured == {"top_k": 5, "doc_ids": locked}


# ===== HTTP 端点 =====


@pytest.fixture
def api_env(tmp_path: Path) -> Iterator[Any]:
    """带独立文件型 SQLite 与假规划的 TestClient。"""
    from app.main import app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'corpus-api.db').as_posix()}",
        connect_args={"timeout": 10},
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    state = {"created": False}

    async def override_get_db() -> Any:
        if not state["created"]:
            async with engine.begin() as connection:
                await connection.exec_driver_sql("PRAGMA journal_mode=WAL")
                await connection.run_sync(Base.metadata.create_all)
            state["created"] = True
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    client.__enter__()

    container = RuntimeContainer(
        session_factory=session_factory,
        event_publisher=InMemoryEventPublisher(),
    )
    execution = TaskExecution(container)

    async def fake_plan(_task_id: uuid.UUID) -> None:
        return None

    execution._plan = fake_plan  # type: ignore[method-assign]
    previous_runtime = getattr(app.state, "runtime", None)
    previous_container = getattr(app.state, "container", None)
    app.state.container = container
    app.state.runtime = execution
    client.session_factory = session_factory  # type: ignore[attr-defined]

    yield client

    client.portal.call(container.close)
    client.__exit__(None, None, None)
    app.dependency_overrides.clear()
    app.state.runtime = previous_runtime
    app.state.container = previous_container
    asyncio.run(engine.dispose())


def _register_and_login(client: TestClient, username: str) -> str:
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": "password123",
        },
    )
    resp = client.post(
        "/api/v1/auth/login",
        json={"account": username, "password": "password123"},
    )
    assert resp.status_code == 200, (reg.status_code, reg.text, resp.text)
    return resp.json()["access_token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _user_id_by_name(factory: Any, username: str) -> uuid.UUID:
    async with factory() as session:
        return (
            await session.execute(select(User.id).where(User.username == username))
        ).scalar_one()


class TestCorpusEndpoints:
    def test_corpus_endpoints_happy_path(self, api_env: Any) -> None:
        client: TestClient = api_env
        factory = client.session_factory
        token = _register_and_login(client, "corpus_happy")
        user_id = client.portal.call(_user_id_by_name, factory, "corpus_happy")

        async def _create_task_row() -> uuid.UUID:
            return await _create_task(
                factory,
                user_id=user_id,
                config=_manual_config(keywords=["RAG", "检索增强生成"]),
            )

        task_id = client.portal.call(_create_task_row)

        headers = _auth(token)
        # 1. GET：空清单，但检索词来自任务关键词
        resp = client.get(f"/api/v1/tasks/{task_id}/corpus", headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["total"] == 0
        assert resp.json()["search_terms"] == ["RAG", "检索增强生成"]

        # 2. POST items：追加 + 幂等
        items_payload = {
            "items": [
                {"title": "Retrieval-Augmented Generation", "year": 2020},
                {"title": "Attention Is All You Need", "year": 2017},
            ]
        }
        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/items",
            json=items_payload,
            headers=headers,
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["total"] == 2
        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/items",
            json=items_payload,
            headers=headers,
        )
        assert resp.json()["total"] == 2

        # 3. match-docs：上传文档与条目配对
        async def _create_doc_row() -> uuid.UUID:
            return await _create_doc(
                factory, user_id=user_id, title="Retrieval-Augmented Generation"
            )

        doc_id = client.portal.call(_create_doc_row)
        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/match-docs",
            json={"document_ids": [str(doc_id)]},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["matched"]

        # 4. confirm：锁定并启动规划（假规划，状态推进到 planning）
        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/confirm",
            json={},
            headers=headers,
        )
        assert resp.status_code == 202, resp.text
        assert resp.json()["fulltext_ready"] == 1

        resp = client.get(f"/api/v1/tasks/{task_id}", headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == TaskStatus.PLANNING.value

        async def _read_config() -> dict[str, Any]:
            return await _load_config(factory, task_id)

        config = client.portal.call(_read_config)
        assert config["strict_corpus"] is True
        assert config["locked_document_ids"] == [str(doc_id)]

    def test_corpus_task_not_found_and_cross_user(self, api_env: Any) -> None:
        client: TestClient = api_env
        factory = client.session_factory
        owner_token = _register_and_login(client, "corpus_owner")
        other_token = _register_and_login(client, "corpus_other")
        owner_id = client.portal.call(_user_id_by_name, factory, "corpus_owner")

        async def _create_task_row() -> uuid.UUID:
            return await _create_task(factory, user_id=owner_id)

        task_id = client.portal.call(_create_task_row)

        resp = client.get(f"/api/v1/tasks/{uuid.uuid4()}/corpus", headers=_auth(owner_token))
        assert resp.status_code == 404

        resp = client.get(f"/api/v1/tasks/{task_id}/corpus", headers=_auth(other_token))
        assert resp.status_code == 404

        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/items",
            json={"items": [{"title": "越权追加"}]},
            headers=_auth(other_token),
        )
        assert resp.status_code == 404

    def test_corpus_wrong_status_maps_to_400(self, api_env: Any) -> None:
        client: TestClient = api_env
        factory = client.session_factory
        token = _register_and_login(client, "corpus_badstate")
        user_id = client.portal.call(_user_id_by_name, factory, "corpus_badstate")

        async def _create_task_row() -> uuid.UUID:
            return await _create_task(factory, user_id=user_id, status=TaskStatus.PLANNING.value)

        task_id = client.portal.call(_create_task_row)
        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/items",
            json={"items": [{"title": "状态不对"}]},
            headers=_auth(token),
        )
        assert resp.status_code == 400, resp.text

        resp = client.post(
            f"/api/v1/tasks/{task_id}/corpus/confirm",
            json={},
            headers=_auth(token),
        )
        assert resp.status_code == 400, resp.text
