"""重排模型：对混合检索 Top-K 结果进行精排，提升检索精度。

双模式设计（同嵌入服务）：
- 真实模式：基于 FlagEmbedding 加载 BGE-Reranker-large 交叉编码器
- Mock 模式：基于关键词重叠度评分，供 CI 与单元测试使用

重排原理：
交叉编码器将 (query, document) 拼接输入模型，直接输出相关性得分，
比双塔模型（向量检索）的余弦相似度更精确，但计算成本更高。
因此仅对 Top-K（通常 10-20 条）结果重排，平衡精度与延迟。

设计要点：
- 延迟加载：模型在首次 rerank 调用时才加载
- 批量推理：一次传入多对 (query, doc) 减少调用开销
- 得分归一化：重排后得分归一化到 [0, 1] 便于下游阈值过滤
"""

from __future__ import annotations

import os
from abc import ABC, abstractmethod
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.logging import get_logger
from app.knowledge.models.document import RetrievalResult

logger = get_logger(__name__)


class BaseReranker(ABC):
    """重排器抽象基类。"""

    @abstractmethod
    def rerank(
        self,
        query: str,
        results: list[RetrievalResult],
        top_k: int = 5,
    ) -> list[RetrievalResult]:
        """对检索结果重排，返回 top_k 条按相关性降序的结果。"""


class MockReranker(BaseReranker):
    """Mock 重排器：基于关键词重叠度评分。

    供 CI 与单元测试使用，无需下载模型。
    评分逻辑：query 与 doc 的分词重叠比例，归一化到 [0, 1]。
    """

    def rerank(
        self,
        query: str,
        results: list[RetrievalResult],
        top_k: int = 5,
    ) -> list[RetrievalResult]:
        from app.knowledge.services.bm25_index import tokenize

        query_tokens = set(tokenize(query))
        if not query_tokens or not results:
            return results[:top_k]

        scored: list[tuple[RetrievalResult, float]] = []
        for result in results:
            doc_tokens = set(tokenize(result.text))
            if not doc_tokens:
                scored.append((result, 0.0))
                continue
            # Jaccard 相似度：交集 / 并集
            overlap = len(query_tokens & doc_tokens)
            union = len(query_tokens | doc_tokens)
            score = overlap / union if union > 0 else 0.0
            scored.append((result, score))

        # 按重排得分降序
        scored.sort(key=lambda x: x[1], reverse=True)

        return [
            RetrievalResult(
                chunk_id=r.chunk_id,
                doc_id=r.doc_id,
                text=r.text,
                score=s,
                metadata={**r.metadata, "reranked": True},
                source=r.source,
            )
            for r, s in scored[:top_k]
        ]


class BGEReranker(BaseReranker):
    """BGE-Reranker 重排器：基于 FlagEmbedding 交叉编码器。

    模型在首次 rerank 调用时延迟加载。
    """

    def __init__(self, model_name: str | None = None) -> None:
        rag = get_settings().rag
        self._model_name = model_name or rag.reranker_model
        self._model: Any = None

    def _ensure_model(self) -> None:
        """延迟加载模型。"""
        if self._model is None:
            from FlagEmbedding import FlagReranker

            logger.info("loading_reranker_model", model=self._model_name)
            self._model = FlagReranker(self._model_name, use_fp16=True)

    def rerank(
        self,
        query: str,
        results: list[RetrievalResult],
        top_k: int = 5,
    ) -> list[RetrievalResult]:
        if not results:
            return []

        self._ensure_model()

        # 构造 (query, doc) 对
        pairs = [[query, r.text] for r in results]
        # 批量推理，返回相关性得分
        scores = self._model.compute_score(pairs, normalize=True)

        # 单条结果时 compute_score 返回标量，统一为列表
        if isinstance(scores, int | float):
            scores = [float(scores)]
        else:
            scores = [float(s) for s in scores]

        # 按得分降序
        scored = list(zip(results, scores, strict=False))
        scored.sort(key=lambda x: x[1], reverse=True)

        return [
            RetrievalResult(
                chunk_id=r.chunk_id,
                doc_id=r.doc_id,
                text=r.text,
                score=s,
                metadata={**r.metadata, "reranked": True},
                source=r.source,
            )
            for r, s in scored[:top_k]
        ]


class SiliconFlowReranker(BaseReranker):
    """SiliconFlow 托管重排器（Rerank API，OpenAI 兼容）。

    生产镜像按安全审计不安装 FlagEmbedding（重包 + 模型下载），BGE 本机重排
    实际不可用；此前异常被 `create_reranker` 的 try 吞掉后会**静默降级成 Mock**，
    而 Mock 用 Jaccard 词面重合：中文 query 对英文摘要几乎恒为 0 分，等于把
    RRF 结果随机重排。这里改为显式走托管 API，调用失败时退回 RRF 原序并告警，
    绝不假装重排成功。
    """

    def __init__(
        self,
        *,
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        timeout: float | None = None,
    ) -> None:
        rag = get_settings().rag
        self._model = model or rag.siliconflow_rerank_model
        self._api_key = api_key or rag.siliconflow_api_key
        self._base_url = (base_url or rag.siliconflow_base_url).rstrip("/")
        self._timeout = timeout or rag.reranker_timeout_seconds
        if not self._api_key:
            raise RuntimeError("SiliconFlow Rerank 缺少 RAG__SILICONFLOW_API_KEY")

    @property
    def available(self) -> bool:
        return bool(self._api_key)

    def rerank(
        self,
        query: str,
        results: list[RetrievalResult],
        top_k: int = 5,
    ) -> list[RetrievalResult]:
        if not results:
            return []
        try:
            response = httpx.post(
                f"{self._base_url}/rerank",
                headers={"Authorization": f"Bearer {self._api_key}"},
                json={
                    "model": self._model,
                    "query": query,
                    "documents": [r.text for r in results],
                    "top_n": min(top_k, len(results)),
                    "return_documents": False,
                },
                timeout=self._timeout,
            )
            response.raise_for_status()
            payload = response.json()
            items = payload.get("results") or []
            if not isinstance(items, list) or not items:
                raise ValueError("SiliconFlow Rerank 返回空结果")
            scored: list[tuple[RetrievalResult, float]] = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                index = item.get("index")
                score = item.get("relevance_score")
                if not isinstance(index, int) or not isinstance(score, int | float):
                    continue
                if not 0 <= index < len(results):
                    continue
                scored.append((results[index], float(score)))
            if not scored:
                raise ValueError("SiliconFlow Rerank 结果字段不合法")
            scored.sort(key=lambda pair: pair[1], reverse=True)
            return [
                RetrievalResult(
                    chunk_id=r.chunk_id,
                    doc_id=r.doc_id,
                    text=r.text,
                    score=s,
                    metadata={**r.metadata, "reranked": True, "reranker": "siliconflow"},
                    source=r.source,
                )
                for r, s in scored[:top_k]
            ]
        except Exception as exc:  # 网络/配额/格式异常都不能让检索节点崩
            logger.warning(
                "siliconflow_rerank_failed_fallback_rrf", error=str(exc), documents=len(results)
            )
            return results[:top_k]


def _bge_available() -> tuple[bool, str]:
    """检查本机 BGE 重排依赖是否可用（不加载模型，避免 probe 时下载权重）。"""
    try:
        import FlagEmbedding  # noqa: F401  # type: ignore[import-not-found]
    except Exception as exc:  # pragma: no cover - 依赖缺失环境
        return False, str(exc)
    return True, ""


def create_reranker(force_mock: bool | None = None) -> BaseReranker | None:
    """工厂函数：按环境/配置选择重排器；不可用时返回 None（RRF 兜底）。

    选择顺序：
    1. ``force_mock`` / ``RAG_RERANKER_MOCK=1`` → MockReranker（仅测试）；
    2. ``RAG__RERANKER_PROVIDER=siliconflow`` → SiliconFlowReranker；
    3. ``RAG__RERANKER_PROVIDER=bge`` → 先检查 FlagEmbedding 依赖，缺失则告警
       并返回 None（知识库直接用 RRF 融合序，不再静默换 Mock）；
    4. ``none`` → None。
    """
    if force_mock is None:
        force_mock = os.getenv("RAG_RERANKER_MOCK", "0") == "1"

    if force_mock:
        logger.info("using_mock_reranker")
        return MockReranker()

    rag = get_settings().rag
    provider = (rag.reranker_provider or "bge").strip().lower()
    if provider in {"none", "off", "disabled"}:
        logger.info("reranker_disabled_by_config")
        return None
    if provider in {"siliconflow", "sf"}:
        try:
            reranker = SiliconFlowReranker()
        except Exception as exc:
            logger.warning("siliconflow_reranker_unavailable", error=str(exc))
            return None
        logger.info("using_siliconflow_reranker", model=reranker._model)
        return reranker

    available, reason = _bge_available()
    if not available:
        logger.warning(
            "bge_reranker_dependency_missing_fallback_rrf",
            error=reason,
            hint="安装 FlagEmbedding 或设置 RAG__RERANKER_PROVIDER=siliconflow",
        )
        return None
    return BGEReranker()
