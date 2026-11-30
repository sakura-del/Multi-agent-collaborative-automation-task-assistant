"""检索结果相关度打分（2026-11-30 自适应检索计划 §3.3）。

三级打分，逐层降级、任何一层失败都 fail-open：

1. **词面覆盖分**（无外呼，必得）：主题词/检索式在标题、摘要、分类里命中的
   加权覆盖率，映射到 0–3 尺度。离线也能用，是兜底分数。
2. **BGE-M3 语义分**（可选）：主题与「标题 + 摘要」的向量余弦相似度，
   按分段线性映射到 0–3。嵌入服务不可用时整层跳过。
3. **边界带 LLM 精判**（可选，仅 1.3–2.3 的条目）：一次批量 prompt 让模型
   复核「这篇文献与主题的相关性」，返回 0–3 与一行理由。模型失败沿用前两级。

为什么不在召回阶段就用 LLM 打全量分：评测集显示每轮 30~120 条候选，
逐条调用会让检索节点成本/延迟失控；边界带精判只覆盖少量模糊条目。
"""

from __future__ import annotations

import asyncio
import inspect
import itertools
import math
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

from app.core.config import AdaptiveRetrievalConfig, get_settings
from app.core.logging import get_logger
from app.tools.literature.models import LiteratureRecord

logger = get_logger(__name__)

RELEVANCE_MAX = 3.0

#: 逐条精判的批量大小（再多会挤占模型上下文）。
_REFINE_BATCH = 20

#: 边界带精判失败的条目沿用前两级分数，不会变成 0 分。
_LLM_REFINE_SYSTEM = (
    "你是文献相关性评审员。给你一个研究主题，以及若干候选文献的题名/摘要片段。"
    "请判断每篇文献与研究主题的相关程度，输出 0~3 的小数（步长 0.1）：\n"
    "3.0 = 直接研究该主题；2.0 = 相关但非核心；1.0 = 仅背景性关联；0 = 无关。\n"
    '只输出严格 JSON 数组：[{"index":0,"score":2.4,"reason":"..."}]，'
    "reason 用不超过 20 字的中文说明，不要输出其他文字。"
)


Embedder = Callable[[list[str]], Awaitable[list[list[float]]] | list[list[float]]]
Refiner = Callable[
    [str, list[tuple[str, str]]],
    Awaitable[dict[int, tuple[float, str]]] | dict[int, tuple[float, str]],
]

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_SPLIT_RE = re.compile(r"[\s,，、;；:：/|()（）\[\]【】<>《》\"'“”‘’]+")


@dataclass(frozen=True)
class ScoredRecord:
    """一条候选文献的打分结果（record + 相关度 + 分解项）。"""

    record: LiteratureRecord
    relevance: float
    lexical: float
    embedding: float | None = None
    refined: float | None = None
    reason: str = ""


def contains_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text))


def normalize_terms(topic: str, queries: Sequence[str]) -> list[str]:
    """从主题 + 检索式抽取去重后的检索词（中文整词、英文整词）。"""
    terms: list[str] = []
    seen: set[str] = set()
    pieces: list[str] = [topic, *queries]
    for piece in pieces:
        for raw in _SPLIT_RE.split(piece):
            term = raw.strip()
            if not term or len(term) < 2:
                continue
            # 中文长串（如「基于STM32的运动手环」）补一层大写/数字锚点，避免整句当词。
            key = term.casefold()
            if key in seen:
                continue
            seen.add(key)
            terms.append(term)
    return terms[:24]


def lexical_relevance(record: LiteratureRecord, terms: Sequence[str]) -> float:
    """词面覆盖分：标题命中权重 1.0、摘要 0.6、分类 0.4，取每条最大命中。"""
    if not terms:
        return 1.0
    title = record.title.casefold()
    abstract = record.abstract.casefold()
    categories = " ".join(record.categories).casefold()
    weight_total = float(len(terms))
    hit_total = 0.0
    for term in terms:
        needle = term.casefold()
        if needle in title:
            hit_total += 1.0
        elif needle in abstract:
            hit_total += 0.6
        elif needle in categories:
            hit_total += 0.4
    coverage = hit_total / weight_total
    return round(min(RELEVANCE_MAX, 0.5 + 2.5 * min(1.0, coverage)), 4)


def _cosine(left: Sequence[float], right: Sequence[float]) -> float:
    if not left or not right or len(left) != len(right):
        return 0.0
    dot = sum(a * b for a, b in zip(left, right, strict=False))
    norm_left = math.sqrt(sum(a * a for a in left))
    norm_right = math.sqrt(sum(b * b for b in right))
    if norm_left <= 0.0 or norm_right <= 0.0:
        return 0.0
    return dot / (norm_left * norm_right)


def similarity_to_relevance(similarity: float) -> float:
    """把 BGE-M3 余弦相似度（经验区间 0.25–0.9）分段线性映射到 0–3。"""
    points: tuple[tuple[float, float], ...] = (
        (0.25, 0.4),
        (0.35, 0.9),
        (0.45, 1.4),
        (0.55, 1.9),
        (0.65, 2.3),
        (0.75, 2.7),
        (0.85, 3.0),
    )
    if similarity <= points[0][0]:
        return points[0][1]
    for (x0, y0), (x1, y1) in itertools.pairwise(points):
        if similarity <= x1:
            ratio = (similarity - x0) / (x1 - x0)
            return round(y0 + (y1 - y0) * ratio, 4)
    return RELEVANCE_MAX


def _record_text(record: LiteratureRecord, *, limit: int = 600) -> str:
    fragment = record.abstract[:limit] if record.abstract else ""
    return f"{record.title}\n{fragment}".strip()


class RelevanceScorer:
    """词面 + 语义 + 边界带 LLM 的混合打分器（所有依赖可注入，便于单测）。"""

    def __init__(
        self,
        *,
        settings: AdaptiveRetrievalConfig | None = None,
        embedder: Embedder | None = None,
        refiner: Refiner | None = None,
    ) -> None:
        self._settings = settings or get_settings().adaptive_retrieval
        self._embedder = embedder
        self._refiner = refiner

    async def score(
        self,
        topic: str,
        queries: Sequence[str],
        records: Sequence[LiteratureRecord],
    ) -> list[ScoredRecord]:
        """对候选池逐条打分；任何一层失败都返回已完成部分的结果。"""
        terms = normalize_terms(topic, queries)
        lexical = [lexical_relevance(record, terms) for record in records]

        semantic: list[float | None] = [None] * len(records)
        if self._settings.enable_embedding and records:
            semantic = await self._embedding_scores(topic, records)

        scored: list[ScoredRecord] = []
        band: list[int] = []
        for index, record in enumerate(records):
            embedding_score = semantic[index]
            if embedding_score is None:
                relevance = lexical[index]
            else:
                relevance = round(0.45 * lexical[index] + 0.55 * embedding_score, 4)
            scored.append(
                ScoredRecord(
                    record=record,
                    relevance=relevance,
                    lexical=lexical[index],
                    embedding=embedding_score,
                )
            )
            if (
                self._settings.enable_llm_refine
                and self._settings.llm_refine_band_low
                <= relevance
                <= self._settings.llm_refine_band_high
            ):
                band.append(index)

        if band:
            await self._refine(topic, scored, band[: self._settings.llm_refine_limit])
        return scored

    # ===== 语义层 =====

    async def _embedding_scores(
        self, topic: str, records: Sequence[LiteratureRecord]
    ) -> list[float | None]:
        embedder = self._embedder or _default_embedder
        texts = [_record_text(record) for record in records]
        try:
            vectors = await _maybe_await(embedder([topic, *texts]))
        except Exception as exc:  # pragma: no cover - 外部服务不可用的兜底分支
            logger.warning(
                "adaptive_retrieval_embedding_failed",
                error=type(exc).__name__,
                records=len(records),
            )
            return [None] * len(records)
        if not isinstance(vectors, list) or len(vectors) != len(records) + 1:
            return [None] * len(records)
        topic_vector = vectors[0]
        return [similarity_to_relevance(_cosine(topic_vector, vector)) for vector in vectors[1:]]

    # ===== LLM 边界带层 =====

    async def _refine(self, topic: str, scored: list[ScoredRecord], indices: Sequence[int]) -> None:
        refiner = self._refiner or _default_refiner
        items = [(scored[index].record.title, scored[index].record.abstract) for index in indices]
        try:
            result = await _maybe_await(refiner(topic, items))
        except Exception as exc:  # pragma: no cover - 模型不可用的兜底分支
            logger.warning(
                "adaptive_retrieval_llm_refine_failed",
                error=type(exc).__name__,
                items=len(items),
            )
            return
        for offset, index in enumerate(indices):
            refined = result.get(offset) if isinstance(result, dict) else None
            if refined is None:
                continue
            score, reason = refined
            score = max(0.0, min(RELEVANCE_MAX, float(score)))
            scored[index] = ScoredRecord(
                record=scored[index].record,
                relevance=round(score, 4),
                lexical=scored[index].lexical,
                embedding=scored[index].embedding,
                refined=score,
                reason=reason,
            )


async def _maybe_await(value: object) -> object:
    """兼容同步/异步注入实现：协程就 await，否则原样返回。"""
    if inspect.isawaitable(value):
        return await value
    return value


async def _default_embedder(texts: list[str]) -> list[list[float]]:
    """默认嵌入实现：懒加载知识库单例，在线程里跑同步 BGE-M3 调用。"""
    from app.knowledge.services.factory import get_embedding_service

    service = get_embedding_service()
    return await asyncio.to_thread(service.embed, texts)


async def _default_refiner(
    topic: str, items: list[tuple[str, str]]
) -> dict[int, tuple[float, str]]:
    """默认边界带精判：一次批量 prompt，失败由调用方 fail-open。"""
    import json

    from app.llm.factory import get_llm_manager
    from app.llm.models import Message, MessageRole

    lines = [f"研究主题：{topic}", "候选文献："]
    for index, (title, abstract) in enumerate(items):
        fragment = abstract[:240] if abstract else "（无摘要）"
        lines.append(f"[{index}] 题名：{title}\n摘要片段：{fragment}")
    prompt = "\n".join(lines)
    response = await get_llm_manager().chat(
        [
            Message(role=MessageRole.SYSTEM, content=_LLM_REFINE_SYSTEM),
            Message(role=MessageRole.USER, content=prompt),
        ],
        temperature=0.0,
        max_tokens=800,
    )
    content = str(response.content or "")
    match = re.search(r"\[.*\]", content, re.DOTALL)
    if match is None:
        return {}
    try:
        payload = json.loads(match.group(0))
    except json.JSONDecodeError:
        return {}
    if not isinstance(payload, list):
        return {}
    result: dict[int, tuple[float, str]] = {}
    for item in payload:
        if not isinstance(item, dict):
            continue
        raw_index = item.get("index")
        score = item.get("score")
        if isinstance(raw_index, bool) or not isinstance(raw_index, int):
            continue
        if not 0 <= raw_index < len(items):
            continue
        if isinstance(score, bool) or not isinstance(score, int | float):
            continue
        reason = str(item.get("reason") or "").strip()[:80]
        result[raw_index] = (float(score), reason)
    return result


__all__ = [
    "RELEVANCE_MAX",
    "RelevanceScorer",
    "ScoredRecord",
    "contains_cjk",
    "lexical_relevance",
    "normalize_terms",
    "similarity_to_relevance",
]
