"""自适应文献检索：过采样 + 三轮扩检 + 分级配额（2026-11-30 计划 §3）。

历史缺陷：检索节点只执行计划里的**第一条**检索式、每条最多 10 篇，
评测集召回只有 0.5%。本模块把检索拆成三轮：

- **R1 精准主检**：多检索式 × 过采样（默认 3×），得到候选池并三级打分；
- **R2 子维度扩检**：仅当 Tier1+Tier2 不够目标篇数时，追加子维度检索式；
- **R3 引文滚雪球**：仍不够时，用当前最高分文献做 1 跳引文扩展
  （复用 OpenAlex 的 referenced_works / cites:）。

关键约束：

1. 不重写去重/重试/限流——检索源、去重、缓存全部复用既有实现；
2. 全部检索失败且池为空 → 上抛 ``UpstreamTemporaryError``（允许工作流走离线回退），
   不能静默返回空列表假装"检索完成"；
3. 部分检索式失败 → 池非空时继续，记 warning 与 stats；
4. 预算超时 → 用已完成的候选池继续，不阻塞任务。
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from app.core.config import AdaptiveRetrievalConfig, get_settings
from app.core.exceptions import UpstreamTemporaryError
from app.core.logging import get_logger
from app.orchestration.services.retrieval_relevance import (
    RelevanceScorer,
    ScoredRecord,
    contains_cjk,
)
from app.tools.literature.models import LiteratureRecord, LiteratureSearch
from app.tools.literature.source_registry import LiteratureSource

logger = get_logger(__name__)

Tier = Literal["core", "supporting"]


@dataclass(frozen=True)
class AdaptiveQuery:
    """一条检索式；``english_query`` 可用于中英分源路由（可选）。"""

    query: str
    kind: Literal["primary", "subtopic"] = "primary"
    english_query: str | None = None


@dataclass(frozen=True)
class AdaptiveSelection:
    """进入最终证据池的一条文献（带相关度、等级与理由）。"""

    record: LiteratureRecord
    relevance: float
    tier: Tier
    reason: str = ""


@dataclass
class AdaptiveRetrievalResult:
    selections: list[AdaptiveSelection]
    stats: dict[str, Any]
    warnings: list[str] = field(default_factory=list)


Searcher = Callable[[AdaptiveQuery, int], Awaitable[list[LiteratureRecord]]]
Snowballer = Callable[[list[LiteratureRecord], int], Awaitable[list[LiteratureRecord]]]
QueryHook = Callable[[str, list[LiteratureRecord]], Awaitable[None]]


def _dedupe_key(record: LiteratureRecord) -> str:
    """去重键：source_id → 规范化 URL → 归一化题名（与多源合并口径一致）。"""
    if record.source_id:
        return f"sid:{record.source_id.casefold()}"
    url = str(record.source_url).rstrip("/").casefold()
    if url:
        return f"url:{url}"
    return f"title:{record.title.strip().casefold()}"


def dedupe_records(records: Sequence[LiteratureRecord]) -> list[LiteratureRecord]:
    """保序去重（OpenAlex/arXiv 跨检索式重复命中很常见）。"""
    seen: set[str] = set()
    merged: list[LiteratureRecord] = []
    for record in records:
        key = _dedupe_key(record)
        if key in seen:
            continue
        seen.add(key)
        merged.append(record)
    return merged


class BilingualSearcher:
    """按查询语言路由到中文源/英文源（同时保留单源兜底）。

    - 查询含中文：优先万方等中文源；同时把同一查询发给英文组
      （OpenAlex 对中文检索式也有召回，历史行为如此，不主动丢）；
    - 查询不含中文：只发英文组；
    - 没有中文源（未配置万方 Key）：中文查询走 fallback 复合源，行为与历史一致。
    """

    def __init__(
        self,
        *,
        chinese: LiteratureSource | None,
        english: LiteratureSource | None,
        fallback: LiteratureSource,
    ) -> None:
        self._chinese = chinese
        self._english = english
        self._fallback = fallback

    async def __call__(self, query: AdaptiveQuery, limit: int) -> list[LiteratureRecord]:
        text = query.query.strip()
        if not text:
            return []
        targets: list[tuple[LiteratureSource, str]] = []
        english_text = (query.english_query or "").strip()
        if contains_cjk(text):
            if self._chinese is not None:
                targets.append((self._chinese, text))
                if self._english is not None:
                    targets.append((self._english, english_text or text))
            else:
                targets.append((self._fallback, text))
        else:
            targets.append((self._english or self._fallback, text))
        if english_text:
            targets.append((self._english or self._fallback, english_text))
        # 同一 (源, 查询) 只调用一次
        unique_targets: list[tuple[LiteratureSource, str]] = []
        seen: set[tuple[int, str]] = set()
        for source, query_text in targets:
            key = (id(source), query_text.casefold())
            if key in seen:
                continue
            seen.add(key)
            unique_targets.append((source, query_text))

        results = await asyncio.gather(
            *(_search_source(source, query_text, limit) for source, query_text in unique_targets),
            return_exceptions=True,
        )
        merged: list[LiteratureRecord] = []
        failures: list[BaseException] = []
        for result in results:
            if isinstance(result, BaseException):
                failures.append(result)
                continue
            merged.extend(result)
        if not merged and failures:
            raise failures[0]
        return dedupe_records(merged)


async def _search_source(
    source: LiteratureSource, query_text: str, limit: int
) -> list[LiteratureRecord]:
    clamped = max(1, min(int(limit), 50))
    return await source.search(LiteratureSearch(query=query_text, max_results=clamped))


class AdaptiveRetriever:
    """三轮自适应检索器（可注入 searcher/scorer/snowballer，单测不碰网络）。"""

    def __init__(
        self,
        *,
        searcher: Searcher,
        scorer: RelevanceScorer,
        settings: AdaptiveRetrievalConfig | None = None,
        snowballer: Snowballer | None = None,
        on_query: QueryHook | None = None,
    ) -> None:
        self._searcher = searcher
        self._scorer = scorer
        self._settings = settings or get_settings().adaptive_retrieval
        self._snowballer = snowballer
        self._on_query = on_query

    async def run(
        self,
        *,
        topic: str,
        primary_queries: Sequence[str],
        subtopic_queries: Sequence[str] = (),
        target_count: int = 15,
    ) -> AdaptiveRetrievalResult:
        started = time.monotonic()
        deadline = started + self._settings.total_timeout_seconds
        target = max(1, int(target_count))
        primary = _clean_queries(primary_queries, self._settings.max_primary_queries)
        subqueries = _clean_queries(subtopic_queries, 3)
        if not primary:
            return AdaptiveRetrievalResult(selections=[], stats=_empty_stats(), warnings=[])

        stats: dict[str, Any] = _empty_stats()
        warnings: list[str] = []
        pool: list[LiteratureRecord] = []
        failures = 0

        oversample = min(
            self._settings.max_candidates,
            max(target * int(self._settings.oversample_ratio), target + 5),
        )
        per_query = _per_query_limit(oversample, len(primary), self._settings)

        # ===== R1 主检 =====
        stats["rounds"] = 1
        for text in primary:
            if time.monotonic() >= deadline:
                warnings.append("adaptive_retrieval_budget_exhausted")
                break
            records, failed = await self._search(AdaptiveQuery(query=text), per_query, deadline)
            failures += failed
            stats["queries"]["total"] += 1
            stats["queries"]["executed"] += 0 if failed else 1
            stats["queries"]["failed"] += failed
            stats["per_query"].append({"query": text, "kind": "primary", "returned": len(records)})
            pool.extend(records)
            await self._record_query(text, records)

        pool = dedupe_records(pool)
        if not pool and failures:
            # 全部主检索式失败：立即上抛，不空跑打分（避免下游把「检索失败」当「检索为空」）。
            raise UpstreamTemporaryError("自适应检索全部失败（所有检索式均未返回结果）")
        scored: list[ScoredRecord] = await self._scorer.score(topic, primary, pool) if pool else []
        selections = self._select(scored, target)
        stats["tier1"] = sum(
            1 for item in scored if item.relevance >= self._settings.tier1_min_relevance
        )
        stats["tier2"] = sum(
            1
            for item in scored
            if self._settings.tier2_min_relevance
            <= item.relevance
            < self._settings.tier1_min_relevance
        )
        stats["discarded"] = len(scored) - len(selections)

        # ===== R2 子维度扩检 =====
        if len(selections) < target and subqueries:
            stats["rounds"] = 2
            for text in subqueries:
                if time.monotonic() >= deadline:
                    warnings.append("adaptive_retrieval_budget_exhausted")
                    break
                records, failed = await self._search(
                    AdaptiveQuery(query=text, kind="subtopic"),
                    max(self._settings.per_query_min_results, target - len(selections)),
                    deadline,
                )
                failures += failed
                stats["queries"]["total"] += 1
                stats["queries"]["executed"] += 0 if failed else 1
                stats["queries"]["failed"] += failed
                stats["per_query"].append(
                    {"query": text, "kind": "subtopic", "returned": len(records)}
                )
                pool.extend(records)
                await self._record_query(text, records)
            pool = dedupe_records(pool)
            scored = await self._scorer.score(topic, [*primary, *subqueries], pool)
            selections = self._select(scored, target)
            stats["candidates"] = len(pool)

        # ===== R3 引文滚雪球 =====
        if len(selections) < target and self._snowballer is not None and stats["rounds"] < 3:
            stats["rounds"] = 3
            seeds = [item.record for item in scored[: self._settings.snowball_seed_count]]
            if seeds and time.monotonic() < deadline:
                needed = max(target - len(selections), 5)
                try:
                    snowball_records = await self._snowballer(seeds, needed)
                except Exception as exc:  # pragma: no cover - 上游失败降级
                    warnings.append("adaptive_retrieval_snowball_failed")
                    logger.warning(
                        "adaptive_retrieval_snowball_failed",
                        error=type(exc).__name__,
                        seeds=len(seeds),
                    )
                    snowball_records = []
                if snowball_records:
                    stats["snowball_returned"] = len(snowball_records)
                    pool.extend(snowball_records)
                    pool = dedupe_records(pool)
                    scored = await self._scorer.score(topic, [*primary, *subqueries], pool)
                    selections = self._select(scored, target)
                stats["candidates"] = len(pool)

        if not pool and failures:
            raise UpstreamTemporaryError("自适应检索全部失败（所有检索式均未返回结果）")
        if failures:
            warnings.append("adaptive_retrieval_partial_failure")

        stats["selected"] = len(selections)
        stats["candidates"] = len(pool)
        stats["positive"] = sum(
            1 for item in scored if item.relevance >= self._settings.tier2_min_relevance
        )
        stats["elapsed_ms"] = int((time.monotonic() - started) * 1000)
        return AdaptiveRetrievalResult(
            selections=selections,
            stats=stats,
            warnings=_dedupe_list(warnings),
        )

    async def _search(
        self, query: AdaptiveQuery, limit: int, deadline: float
    ) -> tuple[list[LiteratureRecord], int]:
        """单条检索式：超预算抛 TimeoutError 前先用已完成结果，异常折成 failed 计数。"""
        remaining = max(0.5, deadline - time.monotonic())
        try:
            records = await asyncio.wait_for(self._searcher(query, limit), timeout=remaining)
        except TimeoutError:
            logger.warning("adaptive_retrieval_query_timeout", query=query.query[:120])
            return [], 1
        except UpstreamTemporaryError:
            return [], 1
        except Exception as exc:  # pragma: no cover - 单源异常不拖垮整轮
            logger.warning(
                "adaptive_retrieval_query_failed",
                query=query.query[:120],
                error=type(exc).__name__,
            )
            return [], 1
        return records, 0

    async def _record_query(self, query: str, records: list[LiteratureRecord]) -> None:
        if self._on_query is None or not records:
            return
        try:
            await self._on_query(query, records)
        except Exception as exc:  # pragma: no cover - 记录失败不影响检索
            logger.warning("adaptive_retrieval_record_failed", error=type(exc).__name__)

    def _select(self, scored: Sequence[ScoredRecord], target: int) -> list[AdaptiveSelection]:
        """Tier1 优先填满；不足时 Tier2 补足；Tier3 与已撤稿永不入选。"""
        usable = [item for item in scored if item.record.is_retracted is not True]
        core = sorted(
            (item for item in usable if item.relevance >= self._settings.tier1_min_relevance),
            key=_rank_key,
        )
        supporting = sorted(
            (
                item
                for item in usable
                if self._settings.tier2_min_relevance
                <= item.relevance
                < self._settings.tier1_min_relevance
            ),
            key=_rank_key,
        )
        selections: list[AdaptiveSelection] = []
        for item in core[:target]:
            selections.append(
                AdaptiveSelection(record=item.record, relevance=item.relevance, tier="core")
            )
        deficit = target - len(selections)
        if deficit > 0:
            for item in supporting[:deficit]:
                selections.append(
                    AdaptiveSelection(
                        record=item.record,
                        relevance=item.relevance,
                        tier="supporting",
                        reason=item.reason,
                    )
                )
        return selections


def _rank_key(item: ScoredRecord) -> tuple[float, int, float]:
    """排序键：相关度降序 → 被引降序（None 视为 0）→ 新文献优先。"""
    return (
        -item.relevance,
        -(item.record.cited_by_count or 0),
        -item.record.published_at.timestamp(),
    )


def _clean_queries(queries: Sequence[str], limit: int) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in queries:
        text = str(raw).strip()
        key = text.casefold()
        if not text or len(text) > 300 or key in seen:
            continue
        seen.add(key)
        cleaned.append(text)
        if len(cleaned) >= limit:
            break
    return cleaned


def _per_query_limit(oversample: int, query_count: int, settings: AdaptiveRetrievalConfig) -> int:
    raw = -(-oversample // max(1, query_count))
    return max(settings.per_query_min_results, min(settings.per_query_max_results, raw))


def _empty_stats() -> dict[str, Any]:
    return {
        "rounds": 0,
        "queries": {"total": 0, "executed": 0, "failed": 0},
        "per_query": [],
        "candidates": 0,
        "tier1": 0,
        "tier2": 0,
        "discarded": 0,
        "selected": 0,
        "positive": 0,
        "snowball_returned": 0,
        "elapsed_ms": 0,
    }


def _dedupe_list(values: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result


__all__ = [
    "AdaptiveQuery",
    "AdaptiveRetrievalResult",
    "AdaptiveRetriever",
    "AdaptiveSelection",
    "BilingualSearcher",
    "dedupe_records",
]
