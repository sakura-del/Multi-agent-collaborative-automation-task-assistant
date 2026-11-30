"""自适应检索 · 相关度打分器单元测试（2026-11-30 计划 §3.3）。

覆盖：词面覆盖分、BGE-M3 相似度映射、混合加权、边界带 LLM 精判、
两层可选依赖失败时 fail-open（不能因为嵌入/模型不可用把候选全打成 0 分）。
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.core.config import AdaptiveRetrievalConfig
from app.orchestration.services.retrieval_relevance import (
    RelevanceScorer,
    contains_cjk,
    lexical_relevance,
    normalize_terms,
    similarity_to_relevance,
)
from app.tools.literature.models import LiteratureRecord


def _record(
    title: str,
    abstract: str = "",
    *,
    source_id: str = "openalex:W1",
) -> LiteratureRecord:
    url = "https://example.org/a"
    return LiteratureRecord(
        source_id=source_id,
        title=title,
        abstract=abstract,
        published_at=datetime(2024, 1, 1, tzinfo=UTC),
        source_url=url,
        pdf_url=url,
    )


def _settings(**overrides: object) -> AdaptiveRetrievalConfig:
    payload: dict[str, object] = {
        "enable_embedding": True,
        "enable_llm_refine": True,
    }
    payload.update(overrides)
    return AdaptiveRetrievalConfig(**payload)


def test_contains_cjk_distinguishes_chinese_and_english() -> None:
    assert contains_cjk("多智能体协作") is True
    assert contains_cjk("RAG evaluation") is False


def test_normalize_terms_splits_queries_and_drops_noise() -> None:
    terms = normalize_terms("多智能体 协作", ["multi agent", "RAG", "多智能体"])
    assert "多智能体" in terms
    assert "multi" in terms
    assert any(term.casefold() == "rag" for term in terms)
    assert terms.count("多智能体") == 1
    assert all(len(term) >= 2 for term in terms)


def test_lexical_relevance_title_hit_beats_abstract_hit() -> None:
    terms = ["rag", "evaluation"]
    title_hit = _record("RAG evaluation benchmark")
    abstract_hit = _record("Benchmark study", "We study RAG evaluation protocols.")
    miss = _record("Cooking recipes", "Nothing related here.")

    assert lexical_relevance(title_hit, terms) > lexical_relevance(abstract_hit, terms)
    assert lexical_relevance(abstract_hit, terms) > lexical_relevance(miss, terms)
    assert lexical_relevance(miss, terms) == pytest.approx(0.5)


def test_similarity_mapping_is_monotonic_and_clamped() -> None:
    values = [similarity_to_relevance(x / 100) for x in range(0, 101, 5)]
    assert values == sorted(values)
    assert values[0] == pytest.approx(0.4)
    assert values[-1] == pytest.approx(3.0)


@pytest.mark.asyncio
async def test_scorer_combines_lexical_with_embedding() -> None:
    async def embedder(texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0] if "RAG" in text else [0.0, 1.0] for text in texts]

    scorer = RelevanceScorer(settings=_settings(enable_llm_refine=False), embedder=embedder)
    records = [
        _record("RAG evaluation benchmark", source_id="openalex:W1"),
        _record("Cooking recipes", source_id="openalex:W2"),
    ]
    scored = await scorer.score("RAG evaluation", ["RAG evaluation"], records)

    assert scored[0].embedding is not None
    assert scored[1].embedding is not None
    assert scored[0].relevance > scored[1].relevance
    assert scored[0].relevance >= scored[0].lexical


@pytest.mark.asyncio
async def test_refiner_is_applied_inside_forced_band() -> None:
    seen: list[tuple[str, list[tuple[str, str]]]] = []

    async def embedder(texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0] for _ in texts]

    async def refiner(topic: str, items: list[tuple[str, str]]) -> dict[int, tuple[float, str]]:
        seen.append((topic, items))
        return {index: (1.1, "边界带复核") for index in range(len(items))}

    scorer = RelevanceScorer(
        settings=_settings(llm_refine_band_low=0.0, llm_refine_band_high=3.0),
        embedder=embedder,
        refiner=refiner,
    )
    records = [_record("RAG evaluation benchmark")]
    scored = await scorer.score("RAG evaluation", ["RAG"], records)

    assert seen, "边界带应触发一次批量精判"
    assert seen[0][0] == "RAG evaluation"
    assert scored[0].refined == pytest.approx(1.1)
    assert scored[0].relevance == pytest.approx(1.1)
    assert scored[0].reason == "边界带复核"


@pytest.mark.asyncio
async def test_embedding_failure_falls_back_to_lexical_score() -> None:
    async def broken_embedder(texts: list[str]) -> list[list[float]]:
        raise RuntimeError("embedding service down")

    scorer = RelevanceScorer(settings=_settings(enable_llm_refine=False), embedder=broken_embedder)
    records = [_record("RAG evaluation benchmark")]
    scored = await scorer.score("RAG evaluation", ["RAG"], records)

    assert scored[0].embedding is None
    assert scored[0].relevance == pytest.approx(scored[0].lexical)
    assert scored[0].relevance > 0.0


@pytest.mark.asyncio
async def test_refiner_failure_keeps_previous_scores() -> None:
    async def embedder(texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0] for _ in texts]

    async def broken_refiner(
        topic: str, items: list[tuple[str, str]]
    ) -> dict[int, tuple[float, str]]:
        raise RuntimeError("llm down")

    scorer = RelevanceScorer(
        settings=_settings(llm_refine_band_low=0.0, llm_refine_band_high=3.0),
        embedder=embedder,
        refiner=broken_refiner,
    )
    records = [_record("RAG evaluation benchmark")]
    scored = await scorer.score("RAG evaluation", ["RAG"], records)

    assert scored[0].refined is None
    assert scored[0].relevance >= 0.5
