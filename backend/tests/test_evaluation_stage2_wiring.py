"""Issue #48 Phase 2A 接线测试（确定性、零网络）。

覆盖「报告里的假消融/假指标」六个缺陷中最容易被悄悄改回的部分：
1. vector 画像必须真的跳过 BM25 与重排（否则 baseline_b 与 baseline_c 同结果）；
2. `bm25_top_k=0` 不能被 `or` 吞掉变回默认值；
3. 离线语境下检索查询必须带英文 keywords（否则中文 topic 打英文语料命中率极低）；
4. `offline_manifest` 白名单只允许评测语料目录；
5. qrels 键空间是 `source_id`（qrels.tsv / 语料清单 / artifacts 同键）；
6. 单次运行 metrics 能产出 mrr（此前 reporting 甚至没把 mrr 列进主指标）；
7. 聚合表：检索指标纳入 waiting_human，success 分母包含失败运行。
"""

from __future__ import annotations

import asyncio
import uuid
from types import SimpleNamespace
from typing import Any

import pytest

from app.knowledge.models.document import RetrievalResult
from app.knowledge.services.hybrid_retriever import HybridRetriever
from app.knowledge.services.knowledge_base import KnowledgeBase
from app.knowledge.services.reranker import BaseReranker
from app.orchestration.services.literature_source import resolve_offline_manifest_path
from evaluation.metrics import summarize_run
from evaluation.qrels import relevant_and_graded_for_topic
from evaluation.reporting import (
    PRIMARY_METRICS,
    build_aggregate_table,
    build_significance_table,
)

# ---------------------------------------------------------------------------
# 1-2. 检索链路：vector 模式跳过 BM25/重排；bm25_top_k=0 不被吞
# ---------------------------------------------------------------------------


class _RecordingRetriever:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def search(self, query: str, top_k: int = 10, **kwargs: Any) -> list[Any]:
        self.calls.append({"query": query, "top_k": top_k, **kwargs})
        return [
            RetrievalResult(
                chunk_id=f"chunk-{len(self.calls)}",
                doc_id="doc-1",
                text="hit",
                score=0.9,
            )
        ]


class _RecordingReranker(BaseReranker):
    def __init__(self) -> None:
        self.calls = 0

    def rerank(self, query: str, results: list[Any], top_k: int = 5) -> list[Any]:
        self.calls += 1
        return results[:top_k]


def test_knowledge_base_vector_mode_skips_bm25_and_rerank() -> None:
    retriever = _RecordingRetriever()
    reranker = _RecordingReranker()
    kb = KnowledgeBase(retriever, reranker=reranker)  # type: ignore[arg-type]

    kb.query(
        "rag evaluation",
        top_k=3,
        where={"user_id": "u1"},
        namespace="u1",
        retrieval_mode="vector",
    )

    assert retriever.calls[0]["bm25_top_k"] == 0
    assert reranker.calls == 0


def test_knowledge_base_hybrid_mode_reranks_and_cache_namespace_isolated() -> None:
    retriever = _RecordingRetriever()
    reranker = _RecordingReranker()
    kb = KnowledgeBase(retriever, reranker=reranker)  # type: ignore[arg-type]

    kb.query(
        "rag evaluation",
        top_k=3,
        where={"user_id": "u1"},
        namespace="u1",
        retrieval_mode="hybrid_rerank",
    )
    kb.query(
        "rag evaluation",
        top_k=3,
        where={"user_id": "u1"},
        namespace="u1",
        retrieval_mode="vector",
    )

    # 两种模式都真正打了检索（缓存键包含模式，不会互相污染）。
    assert len(retriever.calls) == 2
    assert retriever.calls[0]["bm25_top_k"] is None
    assert retriever.calls[1]["bm25_top_k"] == 0
    assert reranker.calls == 1


def test_hybrid_retriever_zero_bm25_is_explicit_off() -> None:
    class _Index:
        def __init__(self) -> None:
            self.searches = 0
            self.is_ready = True

        def search(self, *args: Any, **kwargs: Any) -> list[Any]:
            self.searches += 1
            return [
                RetrievalResult(
                    chunk_id="chunk-1",
                    doc_id="doc-1",
                    text="hit",
                    score=0.9,
                )
            ]

    vector_index = _Index()
    bm25_index = _Index()
    retriever = HybridRetriever(vector_store=vector_index, bm25_index=bm25_index)  # type: ignore[arg-type]

    results = retriever.search("query", top_k=5, bm25_top_k=0)

    assert isinstance(results, list)
    assert vector_index.searches == 1
    assert bm25_index.searches == 0


# ---------------------------------------------------------------------------
# 3-4. 离线语料清单白名单
# ---------------------------------------------------------------------------


def test_offline_manifest_whitelist_accepts_eval_corpus() -> None:
    task = SimpleNamespace(config={"offline_manifest": "evaluation/datasets/corpora/ai.json"})
    path = resolve_offline_manifest_path(task)
    assert path is not None and path.name == "ai.json"


def test_offline_manifest_whitelist_outside_path_falls_back_to_default() -> None:
    """越界路径不读取、不抛错，回退内置演示清单（Plan §2.3 口径）。

    `offline_manifest` 是可选增强字段；越界配置若直接抛错，会让存量任务/测试替身
    因为一个可选字段整体失败。回退默认清单 + warning 是安全口径。
    """
    task = SimpleNamespace(config={"offline_manifest": "../../etc/passwd"})
    assert resolve_offline_manifest_path(task) is None


# ---------------------------------------------------------------------------
# 5-7. qrels → metrics → reporting 全链路
# ---------------------------------------------------------------------------


def test_qrels_loads_real_annotation_and_zero_positive_topics_stay_empty() -> None:
    from evaluation.qrels import load_qrels_by_topic

    qrels = load_qrels_by_topic()
    assert qrels, "qrels.tsv 缺失或为空"
    relevant, graded = relevant_and_graded_for_topic(qrels, "ai-rag-eval")
    assert relevant and graded
    # 无正例课题必须返回空正例（指标为 None / 未测量），不能伪造 0 分。
    zero_positive = [
        topic for topic, mapping in qrels.items() if not any(g > 0 for g in mapping.values())
    ]
    assert zero_positive, "qrels metadata 声称有 3 个零正例课题，实际没有"
    empty_relevant, empty_graded = relevant_and_graded_for_topic(qrels, zero_positive[0])
    assert empty_relevant == []
    assert empty_graded == qrels[zero_positive[0]]


def test_summarize_run_produces_mrr_from_source_id_space() -> None:
    record = {
        "markdown": "正文 [E1]。",
        "evidence_count": 2,
        "retrieved_ids": ["2309.15217v2", "2506.06962v3"],
        "relevant_ids": ["2506.06962v3"],
        "qrels": {"2506.06962v3": 2.0, "2309.15217v2": 0.0},
        "cited_chunk_ids": ["c1"],
        "allowed_chunk_ids": ["c1", "c2"],
        "status": "completed",
        "duration_ms": 1000,
        "prompt_tokens": 10,
        "completion_tokens": 5,
        "attempts": 1,
    }
    metrics = summarize_run(record)
    assert metrics["mrr"] == pytest.approx(0.5)
    assert metrics["recall_at_5"] == pytest.approx(1.0)
    assert metrics["error_citation_rate"] == pytest.approx(0.0)


def test_aggregate_includes_waiting_human_retrieval_and_failure_in_success() -> None:
    assert "mrr" in PRIMARY_METRICS
    records = [
        {
            "run_id": "r1",
            "profile": "multi_agent_hybrid_rerank",
            "topic_id": "ai-rag-eval",
            "repetition": 1,
            "status": "completed",
            "metrics": {"recall_at_5": 1.0, "success": 1.0},
        },
        {
            "run_id": "r2",
            "profile": "multi_agent_hybrid_rerank",
            "topic_id": "ai-rag-eval",
            "repetition": 2,
            "status": "waiting_human",
            "metrics": {"recall_at_5": 0.0, "success": 0.0},
        },
        {
            "run_id": "r3",
            "profile": "multi_agent_hybrid_rerank",
            "topic_id": "ai-sec",
            "repetition": 1,
            "status": "failed",
            "metrics": {"success": 0.0},
        },
    ]
    rows = build_aggregate_table(records)
    recall = next(
        row
        for row in rows
        if row["profile"] == "multi_agent_hybrid_rerank" and row["metric"] == "recall_at_5"
    )
    success = next(
        row
        for row in rows
        if row["profile"] == "multi_agent_hybrid_rerank" and row["metric"] == "success"
    )
    assert recall["n"] == 2  # completed + waiting_human 都纳入检索指标
    assert recall["mean"] == pytest.approx(0.5)
    assert success["n"] == 3  # success 分母包含 failed
    assert success["mean"] == pytest.approx(1 / 3)

    significance = build_significance_table(records)
    assert not any(row["baseline"] == "multi_agent_vector_rag" for row in significance)


def test_offline_context_query_joins_english_keywords() -> None:
    from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow

    workflow = LiteratureReviewWorkflow()
    task = SimpleNamespace(
        config={
            "topic": "检索增强生成系统的质量评估方法",
            "keywords": ["retrieval augmented generation quality evaluation metrics"],
            "offline_dataset": True,
        }
    )
    query = workflow._context_query(task, None, "fallback-query")
    assert "检索增强生成" in query
    assert "retrieval augmented generation quality evaluation metrics" in query


def test_offline_manifest_requires_offline_dataset() -> None:
    from app.orchestration.contracts import LiteratureReviewRequest

    with pytest.raises(ValueError, match="offline_manifest"):
        LiteratureReviewRequest(
            topic="测试主题研究",
            keywords=["kw"],
            offline_dataset=False,
            offline_manifest="evaluation/datasets/corpora/ai.json",
        )


def test_siliconflow_reranker_http_error_falls_back_to_rrf_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.knowledge.models.document import RetrievalResult
    from app.knowledge.services import reranker as reranker_module

    def _boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("network down")

    monkeypatch.setattr(reranker_module.httpx, "post", _boom)
    reranker = reranker_module.SiliconFlowReranker(api_key="test-key")
    results = [
        RetrievalResult(
            chunk_id="c1", doc_id="d1", text="one", score=0.9, metadata={}, source="hybrid"
        ),
        RetrievalResult(
            chunk_id="c2", doc_id="d2", text="two", score=0.8, metadata={}, source="hybrid"
        ),
    ]
    out = reranker.rerank("query", results, top_k=2)
    assert [item.chunk_id for item in out] == ["c1", "c2"]


# ---------------------------------------------------------------------------
# 8-10. Issue #48 Phase 2A：doc_id → source_id 映射与 runner 采集口径
# ---------------------------------------------------------------------------


def _corpus_fixture() -> dict[str, dict[str, Any]]:
    return {
        "2309.15217v2": {
            "title": "Ragas: Automated Evaluation of Retrieval Augmented Generation",
            "local_path": "ai-files/02_Ragas_RAG_Evaluation__2309.15217v2.pdf",
        },
        "2506.06962v3": {
            "title": "AR-RAG: Autoregressive Retrieval Augmentation for Image Generation",
            "local_path": "ai-files/01_AR-RAG__2506.06962v3.pdf",
        },
        "2412.05838v1": {
            "title": "Multi-Agent Collaborative RAG",
            "local_path": "ai-files/03_MultiAgent_Collaborative_RAG__2412.05838v1.pdf",
        },
    }


def _doc(
    doc_id: str,
    *,
    title: str = "",
    file_path: str = "",
    status: str = "ready",
    meta: dict[str, Any] | None = None,
) -> Any:
    return SimpleNamespace(
        id=doc_id,
        title=title,
        file_path=file_path,
        index_status=status,
        meta_info=meta or {},
    )


def test_corpus_doc_mapper_matches_meta_arxiv_and_title() -> None:
    from evaluation.qrels import CorpusDocMapper

    documents = [
        _doc("d-meta", meta={"source_id": "2309.15217v2"}),
        _doc("d-arxiv", file_path="/data/01_AR-RAG_2506.06962v3.pdf"),
        _doc("d-title", title="Multi-Agent Collaborative RAG"),
    ]
    mapper = CorpusDocMapper.from_documents(documents, corpora=_corpus_fixture())
    assert mapper.doc_to_source == {
        "d-meta": "2309.15217v2",
        "d-arxiv": "2506.06962v3",
        "d-title": "2412.05838v1",
    }
    assert mapper.missing_source_ids == []


def test_corpus_doc_mapper_counts_only_ready_documents() -> None:
    from evaluation.qrels import CorpusDocMapper

    corpora = {"2309.15217v2": {"title": "Ragas", "local_path": "02_Ragas_2309.15217v2.pdf"}}
    documents = [_doc("d1", title="Ragas", status="indexing")]
    mapper = CorpusDocMapper.from_documents(documents, corpora=corpora)
    assert mapper.doc_to_source == {"d1": "2309.15217v2"}
    # 未完成索引的文档不算「已入库」：预检必须报缺口，避免检索指标静默为 null。
    assert mapper.missing_source_ids == ["2309.15217v2"]


def _run_spec(retrieval_mode: str) -> Any:
    from evaluation.models import AgentMode, EvaluationTopic, ExperimentConfig, RetrievalMode
    from evaluation.runner import RunSpec

    profile_name = (
        "multi_agent_hybrid_rerank" if retrieval_mode == "hybrid_rerank" else "multi_agent_no_rag"
    )
    profile = ExperimentConfig(
        name=profile_name,
        agent_mode=AgentMode.MULTI,
        retrieval_mode=RetrievalMode(retrieval_mode),
        validation_enabled=True,
        review_enabled=True,
    )
    topic = EvaluationTopic(
        topic_id="ai-rag-eval",
        domain="ai",
        topic_zh="检索增强生成系统的质量评估方法",
        query_en="retrieval augmented generation quality evaluation metrics",
        corpus_manifest="evaluation/datasets/corpora/ai.json",
    )
    return RunSpec(run_id="run-1", profile=profile, topic=topic, repetition=1)


class _FakeExecution:
    def __init__(self, snapshot: Any) -> None:
        self._snapshot = snapshot
        self.submitted = 0
        self.approved = 0

    async def submit(self, user_id: Any, request: Any) -> str:
        self.submitted += 1
        return "task-1"

    async def get_snapshot(self, user_id: Any, task_id: str) -> Any:
        return self._snapshot

    async def approve_plan(self, user_id: Any, task_id: str, revision: int) -> None:
        self.approved += 1

    async def events_after(self, user_id: Any, task_id: str, after: int) -> list[Any]:
        return []


def _snapshot_fixture() -> Any:
    def _sub(node_type: str, **payload: Any) -> Any:
        return SimpleNamespace(
            retry_count=0, output={"execution_result": {"node_type": node_type, **payload}}
        )

    return SimpleNamespace(
        status="completed",
        revision=1,
        review_report={"final_markdown": "正文 [E1]。", "stats": {"documents": 4}},
        subtasks=[
            _sub("search", evidence=[], stats={"retrieved_doc_ids": ["doc-a", "doc-b"]}),
            _sub(
                "extract",
                evidence=[],
                stats={
                    "retrieved_doc_ids": ["doc-z"],
                    "allowed_chunk_ids": ["chunk-1", "chunk-2"],
                    "cited_chunk_ids": ["chunk-x"],
                },
            ),
            _sub(
                "write",
                evidence=[
                    {"chunk_id": "chunk-1", "doc_id": "doc-a"},
                    {"chunk_id": "chunk-2", "doc_id": "doc-a"},
                ],
                stats={},
            ),
        ],
    )


def test_task_executor_uses_first_node_ranking_and_write_citations() -> None:
    from evaluation.runner import TaskExecutionExecutor

    executor = TaskExecutionExecutor(
        _FakeExecution(_snapshot_fixture()),
        user_id=uuid.uuid4(),
        timeout=5.0,
        doc_to_source_id={
            "doc-a": "2309.15217v2",
            "doc-b": "2506.06962v3",
            "doc-z": "9999.00000v1",
        },
        qrels_by_topic={"ai-rag-eval": {"2309.15217v2": 2.0, "2506.06962v3": 0.0}},
    )
    outcome = asyncio.run(executor.execute(_run_spec("hybrid_rerank")))
    assert outcome.status == "completed"
    record = outcome.record
    # 检索排名取**首个**非空节点，不能被后续 extract 的顺序污染。
    assert record["retrieved_ids"] == ["2309.15217v2", "2506.06962v3"]
    assert record["relevant_ids"] == ["2309.15217v2"]
    assert record["qrels"] == {"2309.15217v2": 2.0, "2506.06962v3": 0.0}
    # 引用分块只认 write 节点 evidence（error_citation_rate 分母口径）。
    assert record["cited_chunk_ids"] == ["chunk-1", "chunk-2"]
    assert record["allowed_chunk_ids"] == ["chunk-1", "chunk-2"]


def test_task_executor_uses_final_output_when_review_disabled() -> None:
    """`review_enabled=False` 画像没有 review_report，正文要从 final_output 取。"""
    from evaluation.runner import TaskExecutionExecutor

    snapshot = SimpleNamespace(
        status="completed",
        revision=1,
        review_report=None,
        final_output="# 综述标题\n\n本文对比了三种方法 [E1]。",
        subtasks=[SimpleNamespace(retry_count=0, output={})],
    )
    executor = TaskExecutionExecutor(
        _FakeExecution(snapshot),
        user_id=uuid.uuid4(),
        timeout=5.0,
        doc_to_source_id={},
        qrels_by_topic={},
    )
    outcome = asyncio.run(executor.execute(_run_spec("none")))
    assert outcome.status == "completed"
    assert outcome.record["markdown"] == "# 综述标题\n\n本文对比了三种方法 [E1]。"
    assert outcome.record["review"] == {}

    from evaluation.runner import TaskExecutionExecutor

    executor = TaskExecutionExecutor(
        _FakeExecution(_snapshot_fixture()),
        user_id=uuid.uuid4(),
        timeout=5.0,
        doc_to_source_id={"doc-a": "2309.15217v2"},
        qrels_by_topic={"ai-rag-eval": {"2309.15217v2": 2.0}},
    )
    record = asyncio.run(executor.execute(_run_spec("none"))).record
    assert record["retrieved_ids"] == []
    assert record["relevant_ids"] == []
    assert record["qrels"] == {}
