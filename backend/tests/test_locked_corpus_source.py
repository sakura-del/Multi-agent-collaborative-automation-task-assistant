"""锁定语料文献源与 strict_corpus 证据范围测试（语料锁定计划 §3.3 / §6）。

覆盖：
1. `LockedCorpusSource` 只把合法条目转成 `LiteratureRecord`，缺年份/URL+DOI 的
   条目跳过并记 warning（绝不编造），且**不按 max_results 截断**；
2. `resolve_literature_source` 在 `strict_corpus=True` 时返回锁定语料源
   （优先级高于引用库/离线清单/外部源），并且被 `is_offline_literature_task`
   视为离线（零外呼、默认不做引用核验）；
3. 工作流在 strict_corpus 下把 `locked_document_ids` 透传给证据上下文构建器，
   同时关闭全文抓取 —— 这两处都是「锁定」语义的证据边界。
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any

import pytest

from app.core.exceptions import HumanActionRequiredError
from app.orchestration.services.literature_source import (
    is_offline_literature_task,
    resolve_literature_source,
)
from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow
from app.tools.literature.locked_corpus_source import (
    LockedCorpusSource,
    corpus_item_to_record,
)
from app.tools.literature.models import LiteratureRecord, LiteratureSearch

# ===== 测试替身 =====


def _item(**overrides: Any) -> dict[str, Any]:
    """一条合法语料条目（按需要覆盖字段构造非法条目）。"""
    item: dict[str, Any] = {
        "item_id": "ci_0123456789",
        "title": "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
        "authors": ["Patrick Lewis", "Ethan Perez"],
        "year": 2020,
        "journal": "NeurIPS",
        "doi": "10.48550/arXiv.2005.11401",
        "url": "https://arxiv.org/abs/2005.11401",
        "abstract": "RAG combines parametric and non-parametric memory.",
        "status": "fulltext_ready",
        "doc_id": None,
        "doc_title": None,
    }
    item.update(overrides)
    return item


class _RecordingContextBuilder:
    """记录 build 入参的证据上下文构建器替身。"""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def build(
        self,
        user_id: Any,
        query: str,
        *,
        top_k: int = 8,
        doc_ids: list[uuid.UUID] | None = None,
    ) -> Any:
        self.calls.append(
            {
                "user_id": user_id,
                "query": query,
                "top_k": top_k,
                "doc_ids": doc_ids,
            }
        )
        return SimpleNamespace(evidence=[], insufficient=True, text="", query=query)


# ===== LockedCorpusSource =====


class TestCorpusItemToRecord:
    def test_valid_item_becomes_record(self) -> None:
        record = corpus_item_to_record(_item())
        assert record is not None
        assert isinstance(record, LiteratureRecord)
        assert record.source_id == "ci_0123456789"
        assert record.title.startswith("Retrieval-Augmented Generation")
        assert record.published_at.year == 2020
        assert str(record.source_url).startswith("https://arxiv.org/")

    def test_missing_year_returns_none(self) -> None:
        """缺年份且标识符无法安全推断时跳过：绝不补 1970 之类的占位值。"""
        # arXiv DOI 里的 2005 是编号（2020 年 5 月），不是出版年 → 不推断
        assert corpus_item_to_record(_item(year=None)) is None

    def test_missing_year_inferred_from_cnki_doi(self) -> None:
        """知网 DOI 里的 `.2023.` 可以确定出版年：不能因为 year 缺失就丢文献。"""
        doi = "10.27390/d.cnki.gxbfc.2023.000046"
        record = corpus_item_to_record(_item(year=None, doi=doi, url=f"https://doi.org/{doi}"))
        assert record is not None
        assert record.published_at.year == 2023

    def test_year_out_of_range_returns_none(self) -> None:
        assert corpus_item_to_record(_item(year=1800)) is None

    def test_missing_url_and_doi_returns_none(self) -> None:
        """既无 URL 又无 DOI 则无法核验来源，跳过。"""
        assert corpus_item_to_record(_item(url=None, doi=None)) is None

    def test_doi_used_as_url_when_url_missing(self) -> None:
        record = corpus_item_to_record(_item(url=None, doi="10.1000/xyz"))
        assert record is not None
        assert str(record.source_url) == "https://doi.org/10.1000/xyz"

    def test_missing_item_id_returns_none(self) -> None:
        assert corpus_item_to_record(_item(item_id="")) is None

    def test_accepts_object_like_item(self) -> None:
        """任务配置里是 dict，序列化后的响应模型是对象，两者都要能读。"""
        record = corpus_item_to_record(SimpleNamespace(**_item()))
        assert record is not None


class TestLockedCorpusSearch:
    async def test_returns_all_valid_items_without_truncation(self) -> None:
        """max_results=1 也不能截断：锁定清单是用户确认过的全集。"""
        source = LockedCorpusSource(
            [_item(item_id="ci_a"), _item(item_id="ci_b"), _item(item_id="ci_c")]
        )
        records = await source.search(LiteratureSearch(query="RAG", max_results=1))
        assert len(records) == 3
        assert [record.source_id for record in records] == ["ci_a", "ci_b", "ci_c"]

    async def test_skips_invalid_items_and_warns(self) -> None:
        """非法条目跳过 + warning；合法条目照常返回（不整批失败）。

        issue 体检 P1-1：`capsys` 在与其他测试同跑时捕不到日志——前序测试初始化
        app logging 后 structlog 的 writer 绑定了旧的捕获流；改用 structlog 官方
        的 `capture_logs()`，与全量执行顺序无关。
        """
        from structlog.testing import capture_logs

        source = LockedCorpusSource(
            [
                _item(item_id="ci_ok"),
                _item(item_id="ci_no_year", year=None),
                _item(item_id="ci_no_url", url=None, doi=None),
            ]
        )
        with capture_logs() as logs:
            records = await source.search(LiteratureSearch(query="RAG", max_results=10))
        assert [record.source_id for record in records] == ["ci_ok"]
        assert any(event.get("event") == "locked_corpus_source_skipped_invalid" for event in logs)

    async def test_empty_items_returns_empty(self) -> None:
        source = LockedCorpusSource([])
        assert await source.search(LiteratureSearch(query="RAG", max_results=10)) == []
        assert await LockedCorpusSource(None).search(LiteratureSearch(query="xy")) == []

    async def test_aclose_is_noop(self) -> None:
        await LockedCorpusSource([]).aclose()


# ===== resolve_literature_source / is_offline_literature_task =====


class TestResolveStrictCorpus:
    async def test_strict_corpus_prefers_locked_source(self) -> None:
        """strict_corpus 时返回锁定语料源，即使同时开了引用库/离线清单。"""
        task = SimpleNamespace(
            config={
                "strict_corpus": True,
                "corpus_mode": "manual_collect",
                "corpus_items": [_item(item_id="ci_locked")],
                # 干扰项：开启引用库也不该走 LibraryLiteratureSource（缺 session 会抛错）
                "reference_library": True,
                "offline_dataset": True,
            }
        )
        source = resolve_literature_source(task)
        assert isinstance(source, LockedCorpusSource)
        records = await source.search(LiteratureSearch(query="RAG", max_results=5))
        assert [record.source_id for record in records] == ["ci_locked"]

    def test_strict_corpus_is_offline(self) -> None:
        """strict_corpus 必须被当作离线任务：零外呼 + 默认不做引用核验。"""
        task = SimpleNamespace(config={"strict_corpus": True})
        assert is_offline_literature_task(task) is True

    def test_non_strict_is_not_offline(self) -> None:
        task = SimpleNamespace(config={"corpus_mode": "auto_search"})
        assert is_offline_literature_task(task) is False


# ===== 工作流证据边界 =====


class TestWorkflowStrictCorpusWiring:
    def _workflow(self) -> tuple[LiteratureReviewWorkflow, _RecordingContextBuilder]:
        builder = _RecordingContextBuilder()
        workflow = LiteratureReviewWorkflow(
            context_builder=builder,
            fulltext_service=object(),  # 非 None，用于验证 strict_corpus 会关掉全文抓取
            top_k=4,
        )
        return workflow, builder

    async def test_build_context_passes_locked_document_ids(self) -> None:
        workflow, builder = self._workflow()
        doc_id = uuid.uuid4()
        task = SimpleNamespace(
            user_id=uuid.uuid4(),
            config={"strict_corpus": True, "locked_document_ids": [str(doc_id)]},
        )
        await workflow._build_context(task, "RAG 证据")
        assert builder.calls[0]["doc_ids"] == [doc_id]
        assert builder.calls[0]["top_k"] == 4

    async def test_build_context_without_strict_is_unscoped(self) -> None:
        workflow, builder = self._workflow()
        task = SimpleNamespace(user_id=uuid.uuid4(), config={"strict_corpus": False})
        await workflow._build_context(task, "RAG 证据")
        assert builder.calls[0]["doc_ids"] is None

    async def test_build_context_rejects_broken_locked_ids(self) -> None:
        """锁定清单里的坏 ID 必须报错，不能静默丢弃后放大检索范围。"""
        workflow, _builder = self._workflow()
        task = SimpleNamespace(
            user_id=uuid.uuid4(),
            config={"strict_corpus": True, "locked_document_ids": ["not-a-uuid"]},
        )
        with pytest.raises(HumanActionRequiredError):
            await workflow._build_context(task, "RAG 证据")

    def test_fulltext_disabled_for_strict_corpus(self) -> None:
        workflow, _builder = self._workflow()
        task = SimpleNamespace(
            config={"strict_corpus": True, "full_text": True, "offline_dataset": False}
        )
        assert workflow._fulltext_requested(task) is False

    def test_fulltext_enabled_for_normal_task(self) -> None:
        workflow, _builder = self._workflow()
        task = SimpleNamespace(
            config={"strict_corpus": False, "full_text": True, "offline_dataset": False}
        )
        assert workflow._fulltext_requested(task) is True

    def test_context_query_prefers_chinese_topic(self) -> None:
        """规划检索式可能是英文；上下文检索应优先用中文主题（生产事故 bd3303f4）。"""
        workflow, _builder = self._workflow()
        task = SimpleNamespace(config={"topic": "基于STM32运动手环设计与实现的智能健康监测系统"})
        plan = SimpleNamespace(search_queries=["STM32 microcontroller wristband design"])
        assert workflow._context_query(task, plan, "STM32 microcontroller") == task.config["topic"]

    def test_context_query_falls_back_to_node_query(self) -> None:
        workflow, _builder = self._workflow()
        task = SimpleNamespace(config={"topic": "Smart wristband design"})
        plan = SimpleNamespace(search_queries=["smart wristband design"])
        assert workflow._context_query(task, plan, "STM32 wristband") == "STM32 wristband"

    def test_corpus_records_include_year_inferred_items(self) -> None:
        """锁定清单里的文献（含 year 缺失但 DOI 可推断的）都要能进证据池。"""
        workflow, _builder = self._workflow()
        task = SimpleNamespace(
            config={
                "strict_corpus": True,
                "corpus_items": [
                    _item(item_id="ci_a"),
                    _item(
                        item_id="ci_cnki",
                        year=None,
                        doi="10.27390/d.cnki.gxbfc.2023.000046",
                        url="https://doi.org/10.27390/d.cnki.gxbfc.2023.000046",
                    ),
                ],
            }
        )
        records = workflow._corpus_records(task)
        assert [record.source_id for record in records] == ["ci_a", "ci_cnki"]

    async def test_prepare_node_adds_corpus_metadata_for_write_nodes(self) -> None:
        """写节点直接依赖抽取节点（没有 artifacts）时，锁定语料元数据仍要进证据池。"""
        workflow, _builder = self._workflow()
        task = SimpleNamespace(
            user_id=uuid.uuid4(),
            topic="基于STM32运动手环设计与实现的智能健康监测系统",
            config={
                "strict_corpus": True,
                "corpus_items": [_item(item_id="ci_locked", title="锁定语料文献甲")],
                "locked_document_ids": [],
            },
        )
        prepared = await workflow.prepare_node(
            task,
            {"id": "n7", "type": "write", "title": "撰写章节"},
            dependency_outputs={},
        )
        assert prepared["evidence"], "锁定语料必须产生证据"
        metadata = [item for item in prepared["evidence"] if item.get("kind") == "metadata"]
        assert metadata, "写节点拿不到检索 artifacts 时仍需补锁定语料元数据"
        assert any("锁定语料文献甲" in str(item.get("excerpt", "")) for item in metadata)
