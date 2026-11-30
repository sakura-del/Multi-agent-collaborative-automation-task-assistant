"""自适应检索 · 检索器与工作流接入单元测试（2026-11-30 计划 §3.1/§3.2）。

覆盖：R1 精准主检 / R2 子维度扩检 / R3 引文滚雪球逐级触发、
三级质量池配额（core/supporting/淘汰、撤稿剔除）、去重、
全部失败上抛 UpstreamTemporaryError、中英分源路由，
以及工作流 `_execute_search` 的接入与离线场景回退。
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest

from app.core.config import AdaptiveRetrievalConfig
from app.core.exceptions import UpstreamTemporaryError
from app.orchestration.contracts import PlanNode, TaskPlan
from app.orchestration.services.adaptive_retrieval import (
    AdaptiveQuery,
    AdaptiveRetriever,
    BilingualSearcher,
    dedupe_records,
)
from app.orchestration.services.retrieval_relevance import ScoredRecord
from app.orchestration.workflows import literature_review as literature_review_module
from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow
from app.tools.literature.models import LiteratureRecord, LiteratureSearch


def _record(
    title: str,
    *,
    source_id: str,
    relevance: float = 2.5,
    retracted: bool = False,
) -> LiteratureRecord:
    url = f"https://example.org/{source_id.replace(':', '-')}"
    return LiteratureRecord(
        source_id=source_id,
        title=title,
        abstract="",
        published_at=datetime(2024, 1, 1, tzinfo=UTC),
        source_url=url,
        pdf_url=url,
        is_retracted=True if retracted else None,
    )


def _settings(**overrides: object) -> AdaptiveRetrievalConfig:
    payload: dict[str, object] = {
        "enable_embedding": False,
        "enable_llm_refine": False,
        "snowball_enabled": True,
    }
    payload.update(overrides)
    return AdaptiveRetrievalConfig(**payload)


class _FixedScorer:
    """按记录标题前缀返回固定相关度；记录打分调用次数。"""

    def __init__(self, mapping: dict[str, float] | None = None, default: float = 2.5) -> None:
        self._mapping = mapping or {}
        self._default = default
        self.calls: list[tuple[str, list[str], int]] = []

    async def score(self, topic: str, queries: Any, records: Any) -> list[ScoredRecord]:
        self.calls.append((topic, list(queries), len(records)))
        scored: list[ScoredRecord] = []
        for record in records:
            relevance = next(
                (
                    value
                    for prefix, value in self._mapping.items()
                    if record.title.startswith(prefix)
                ),
                self._default,
            )
            scored.append(
                ScoredRecord(
                    record=record,
                    relevance=relevance,
                    lexical=relevance,
                    embedding=None,
                )
            )
        return scored


class _FakeSearcher:
    """按查询返回固定数量记录；可注入异常。"""

    def __init__(
        self,
        per_query: int = 2,
        *,
        fail: bool = False,
        reuse_source_id: bool = False,
    ) -> None:
        self._per_query = per_query
        self._fail = fail
        self._reuse = reuse_source_id
        self._counter = 0
        self.calls: list[tuple[str, int]] = []

    async def __call__(self, query: AdaptiveQuery, limit: int) -> list[LiteratureRecord]:
        self.calls.append((query.query, limit))
        if self._fail:
            raise UpstreamTemporaryError("upstream down")
        count = min(self._per_query, limit)
        self._counter += 1
        base = f"openalex:q{self._counter}"
        return [
            _record(
                f"{query.query}-hit-{index}",
                source_id="openalex:shared" if self._reuse else f"{base}-{index}",
            )
            for index in range(count)
        ]


class _FakeSource:
    def __init__(self, tag: str) -> None:
        self.tag = tag
        self.calls: list[str] = []
        self._counter = 0

    async def search(self, search: LiteratureSearch) -> list[LiteratureRecord]:
        self.calls.append(search.query)
        self._counter += 1
        return [
            _record(
                f"{self.tag}-{search.query}",
                source_id=f"{self.tag}:{self._counter}",
            )
        ]


@pytest.mark.asyncio
async def test_r1_stops_when_target_reached() -> None:
    searcher = _FakeSearcher(per_query=2)
    scorer = _FixedScorer()
    retriever = AdaptiveRetriever(searcher=searcher, scorer=scorer, settings=_settings())

    outcome = await retriever.run(
        topic="RAG evaluation",
        primary_queries=["RAG evaluation", "retrieval augmented generation"],
        subtopic_queries=["hallucination"],
        target_count=3,
    )

    assert outcome.stats["rounds"] == 1
    assert len(outcome.selections) == 3
    assert {item.tier for item in outcome.selections} == {"core"}
    # 未进入 R2/R3：只执行了两条主检索式
    assert [call[0] for call in searcher.calls] == [
        "RAG evaluation",
        "retrieval augmented generation",
    ]
    assert all(limit >= 10 for _, limit in searcher.calls)
    assert outcome.warnings == []


@pytest.mark.asyncio
async def test_r2_subtopic_expansion_triggers_when_insufficient() -> None:
    searcher = _FakeSearcher(per_query=1)
    scorer = _FixedScorer(default=0.5)
    retriever = AdaptiveRetriever(searcher=searcher, scorer=scorer, settings=_settings())

    outcome = await retriever.run(
        topic="RAG evaluation",
        primary_queries=["RAG evaluation"],
        subtopic_queries=["hallucination", "faithfulness"],
        target_count=3,
    )

    assert outcome.stats["rounds"] == 2
    subtopic_calls = [
        call for call in searcher.calls if call[0] in {"hallucination", "faithfulness"}
    ]
    assert len(subtopic_calls) == 2
    assert outcome.selections == []
    assert outcome.stats["per_query"][-1]["kind"] == "subtopic"


@pytest.mark.asyncio
async def test_r3_snowball_fills_missing_core_records() -> None:
    searcher = _FakeSearcher(per_query=1)
    scorer = _FixedScorer({"RAG evaluation": 0.5}, default=2.5)
    called: list[tuple[list[LiteratureRecord], int]] = []

    async def snowballer(seeds: list[LiteratureRecord], limit: int) -> list[LiteratureRecord]:
        called.append((list(seeds), limit))
        return [
            _record("snowball-core", source_id="openalex:snow-1"),
            _record("snowball-core", source_id="openalex:snow-2"),
        ]

    retriever = AdaptiveRetriever(
        searcher=searcher,
        scorer=scorer,
        settings=_settings(),
        snowballer=snowballer,
    )

    outcome = await retriever.run(
        topic="RAG evaluation",
        primary_queries=["RAG evaluation"],
        target_count=2,
    )

    assert called, "R3 应在不足目标数时触发引文滚雪球"
    assert outcome.stats["rounds"] == 3
    assert len(outcome.selections) == 2
    assert outcome.stats["snowball_returned"] == 2


@pytest.mark.asyncio
async def test_all_queries_failing_raises_upstream_error() -> None:
    searcher = _FakeSearcher(fail=True)
    scorer = _FixedScorer()
    retriever = AdaptiveRetriever(searcher=searcher, scorer=scorer, settings=_settings())

    with pytest.raises(UpstreamTemporaryError):
        await retriever.run(
            topic="RAG evaluation",
            primary_queries=["RAG evaluation"],
            target_count=3,
        )
    assert scorer.calls == []


@pytest.mark.asyncio
async def test_selection_marks_supporting_and_drops_noise_and_retracted() -> None:
    records = [
        _record("core-hit", source_id="openalex:c1"),
        _record("support-hit", source_id="openalex:s1"),
        _record("noise-hit", source_id="openalex:n1"),
        _record("retracted-hit", source_id="openalex:r1", retracted=True),
    ]

    async def searcher(query: AdaptiveQuery, limit: int) -> list[LiteratureRecord]:
        return records

    scorer = _FixedScorer(
        {"core-hit": 2.5, "support-hit": 1.8, "noise-hit": 0.4, "retracted-hit": 2.9}
    )
    retriever = AdaptiveRetriever(searcher=searcher, scorer=scorer, settings=_settings())

    outcome = await retriever.run(
        topic="topic",
        primary_queries=["query"],
        target_count=2,
    )

    titles = [item.record.title for item in outcome.selections]
    assert titles == ["core-hit", "support-hit"]
    assert outcome.selections[0].tier == "core"
    assert outcome.selections[1].tier == "supporting"
    assert outcome.stats["discarded"] >= 1


def test_dedupe_records_prefers_source_id() -> None:
    left = _record("Same title", source_id="openalex:W1")
    right = _record("Same title", source_id="openalex:W1")
    other = _record("Same title", source_id="openalex:W2")
    assert len(dedupe_records([left, right, other])) == 2


@pytest.mark.asyncio
async def test_bilingual_searcher_routes_chinese_to_both_sources() -> None:
    chinese = _FakeSource("wanfang")
    english = _FakeSource("openalex")
    fallback = _FakeSource("fallback")
    searcher = BilingualSearcher(chinese=chinese, english=english, fallback=fallback)

    await searcher(AdaptiveQuery(query="多智能体协作"), 5)

    assert chinese.calls == ["多智能体协作"]
    assert english.calls == ["多智能体协作"]
    assert fallback.calls == []

    await searcher(AdaptiveQuery(query="RAG evaluation"), 5)

    assert english.calls[-1] == "RAG evaluation"
    assert len(chinese.calls) == 1


@pytest.mark.asyncio
async def test_bilingual_searcher_uses_fallback_without_chinese_source() -> None:
    english = _FakeSource("openalex")
    fallback = _FakeSource("fallback")
    searcher = BilingualSearcher(chinese=None, english=english, fallback=fallback)

    await searcher(AdaptiveQuery(query="多智能体协作"), 5)

    assert fallback.calls == ["多智能体协作"]
    assert english.calls == []


@pytest.mark.asyncio
async def test_workflow_execute_search_uses_adaptive_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workflow = object.__new__(LiteratureReviewWorkflow)
    workflow._source = _FakeSource("legacy")  # type: ignore[attr-defined]
    workflow._fulltext_service = None  # type: ignore[attr-defined]
    workflow._screening_recorder = None  # type: ignore[attr-defined]

    searcher = _FakeSearcher(per_query=2)
    monkeypatch.setattr(workflow, "_build_adaptive_searcher", lambda: searcher)
    monkeypatch.setattr(workflow, "_build_adaptive_snowballer", lambda: None)
    monkeypatch.setattr(
        literature_review_module,
        "RelevanceScorer",
        lambda settings=None: _FixedScorer(),
    )

    node = PlanNode(id="n1", type="search", title="检索文献", input={"max_results": 10})
    plan = TaskPlan(
        version=1,
        topic="检索增强生成评测方法",
        research_questions=["RQ1"],
        search_queries=["RAG evaluation", "retrieval augmented generation"],
        acceptance_criteria=["evidence"],
        nodes=[node],
    )
    task = SimpleNamespace(
        id="task-1",
        title="检索增强生成评测方法",
        config={
            "topic": "检索增强生成评测方法",
            "max_documents": 3,
            "full_text": False,
        },
    )

    result = await workflow._execute_search(task, node, plan)

    stats = result.stats["adaptive_retrieval"]
    assert stats["rounds"] == 1
    assert stats["selected"] == 3
    assert len(result.artifacts) == 3
    assert result.warnings == []
    # 走自适应路径时不应再调用一次 legacy 单次检索
    assert workflow._source.calls == []  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_workflow_execute_search_falls_back_to_legacy_offline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workflow = object.__new__(LiteratureReviewWorkflow)
    legacy = _FakeSource("legacy")
    workflow._source = legacy  # type: ignore[attr-defined]
    workflow._fulltext_service = None  # type: ignore[attr-defined]
    workflow._screening_recorder = None  # type: ignore[attr-defined]
    monkeypatch.setattr(
        literature_review_module,
        "RelevanceScorer",
        lambda settings=None: _FixedScorer(),
    )

    node = PlanNode(id="n1", type="search", title="检索文献", input={"max_results": 10})
    plan = TaskPlan(
        version=1,
        topic="检索增强生成评测方法",
        research_questions=["RQ1"],
        search_queries=["RAG evaluation"],
        acceptance_criteria=["evidence"],
        nodes=[node],
    )
    task = SimpleNamespace(
        id="task-2",
        title="检索增强生成评测方法",
        config={"offline_dataset": "tiny", "full_text": False},
    )

    result = await workflow._execute_search(task, node, plan)

    assert "adaptive_retrieval" not in result.stats
    assert legacy.calls == ["RAG evaluation"]
