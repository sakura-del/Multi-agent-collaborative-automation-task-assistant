"""qrels（相关性标注）加载与键空间工具（Issue #48 Phase 2A）。

## 为什么需要这个模块

`evaluation/runner.py` 此前从不读取 qrels —— 每条记录的 `relevant_ids` 为空，
`metrics.recall_at_5/mrr/ndcg_at_5` 必然全 null，检索类指标等于没测。
而仓库里 `datasets/qrels/qrels.tsv`（15 课题 × 10 文档、27 条正例）早已标注完成，
问题只是「没接上」。

## 键空间

qrels 的 `source_id` 与语料清单（`corpora/*.json` 的 `records[].source_id`、
检索 artifacts 的 `source_id`）**同键**，都是 arXiv 版本号（如 `2309.15217v2`）。
因此 runner 只需把检索节点的 `source_id` 直接与 qrels 对比，不需要再做
`doc_id → source_id` 映射；旧路径里 `evidence.doc_id`（知识库 UUID）**不能**
直接与 qrels 比对（会全部 miss），这正是 `retrieval` 指标为 0 的根因之一。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

#: 默认 qrels 路径（backend/evaluation/datasets/qrels/qrels.tsv）
QRELS_PATH = Path(__file__).resolve().parent / "datasets" / "qrels" / "qrels.tsv"
#: 三领域评测语料清单目录
CORPORA_DIR = Path(__file__).resolve().parent / "datasets" / "corpora"
CORPUS_MANIFESTS = ("ai.json", "software_engineering.json", "education_technology.json")
#: arXiv 版本号（如 2309.15217v2）——与 qrels / 语料清单同键空间
_ARXIV_ID_RE = re.compile(r"(\d{4}\.\d{4,5}(?:v\d+)?)")
_TITLE_NORMALIZE_RE = re.compile(r"[^0-9a-z]+")

__all__ = [
    "CORPORA_DIR",
    "CORPUS_MANIFESTS",
    "QRELS_PATH",
    "CorpusDocMapper",
    "load_corpus_records",
    "load_qrels_by_topic",
    "relevant_and_graded_for_topic",
]


def _normalize_title(value: str) -> str:
    return _TITLE_NORMALIZE_RE.sub("", value.casefold())


def load_corpus_records(
    manifests: tuple[str, ...] = CORPUS_MANIFESTS,
    *,
    corpora_dir: Path | str | None = None,
) -> dict[str, dict[str, Any]]:
    """加载三领域语料清单 → {source_id: record}（30 条记录 / 28 个唯一 source_id）。"""
    base = Path(corpora_dir) if corpora_dir is not None else CORPORA_DIR
    records: dict[str, dict[str, Any]] = {}
    for name in manifests:
        path = base / name
        if not path.is_file():
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        for record in payload.get("records") or []:
            if not isinstance(record, dict):
                continue
            source_id = str(record.get("source_id") or "").strip()
            if source_id:
                records.setdefault(source_id, dict(record))
    return records


@dataclass(frozen=True)
class CorpusDocMapper:
    """`KnowledgeDoc.id → corpus source_id` 的确定性映射（Issue #48 Phase 2A）。

    三种匹配键（优先级从高到低）：
    1. `KnowledgeDoc.meta_info["source_id"]`（`--ensure-corpora` 入库时显式写入）；
    2. 标题/文件路径中的 arXiv 版本号，与语料清单的 `source_id` 对齐；
    3. 归一化标题精确匹配（去除非字母数字、小写）。

    只有 `index_status == "ready"` 的文档才算「已入库」；其余计入
    `missing_source_ids`，供实验预检一次性报出缺口。
    """

    doc_to_source: dict[str, str] = field(default_factory=dict)
    missing_source_ids: list[str] = field(default_factory=list)

    @classmethod
    def from_documents(
        cls,
        documents: list[Any],
        *,
        corpora: dict[str, dict[str, Any]] | None = None,
    ) -> CorpusDocMapper:
        corpus = corpora if corpora is not None else load_corpus_records()
        arxiv_to_source: dict[str, str] = {}
        title_to_source: dict[str, str] = {}
        for source_id, record in corpus.items():
            for key in ("title", "local_path"):
                match = _ARXIV_ID_RE.search(str(record.get(key) or ""))
                if match:
                    arxiv_to_source.setdefault(match.group(1), source_id)
            normalized = _normalize_title(str(record.get("title") or ""))
            if normalized:
                title_to_source.setdefault(normalized, source_id)

        doc_to_source: dict[str, str] = {}
        matched: set[str] = set()
        for doc in documents:
            meta = getattr(doc, "meta_info", None) or {}
            source_id = str(meta.get("source_id") or "").strip()
            if source_id not in corpus:
                arxiv_id = str(meta.get("arxiv_id") or "").strip()
                if not arxiv_id:
                    for candidate in (getattr(doc, "title", ""), getattr(doc, "file_path", "")):
                        match = _ARXIV_ID_RE.search(str(candidate or ""))
                        if match:
                            arxiv_id = match.group(1)
                            break
                source_id = arxiv_to_source.get(arxiv_id, "")
            if source_id not in corpus:
                source_id = title_to_source.get(
                    _normalize_title(str(getattr(doc, "title", "") or "")), ""
                )
            if source_id not in corpus:
                continue
            doc_to_source[str(doc.id)] = source_id
            if getattr(doc, "index_status", None) == "ready":
                matched.add(source_id)

        missing = [source_id for source_id in corpus if source_id not in matched]
        return cls(doc_to_source=doc_to_source, missing_source_ids=missing)

    @classmethod
    async def from_session(cls, session: Any, user_id: Any) -> CorpusDocMapper:
        """从数据库会话读取该用户的知识库文档并构建映射。"""
        from sqlalchemy import select

        from app.db.models.knowledge import KnowledgeDoc

        result = await session.execute(select(KnowledgeDoc).where(KnowledgeDoc.user_id == user_id))
        return cls.from_documents(list(result.scalars().all()))


def load_qrels_by_topic(path: Path | str | None = None) -> dict[str, dict[str, float]]:
    """加载 qrels.tsv → {topic_id: {source_id: grade}}。

    文件缺失时返回空字典而不是抛错：qrels 是**评测增强项**，缺标注只该让检索
    指标变成 null（「未测量」），不能让整个实验矩阵跑不起来。
    """
    target = Path(path) if path is not None else QRELS_PATH
    if not target.is_file():
        return {}
    qrels: dict[str, dict[str, float]] = {}
    with target.open(encoding="utf-8") as handle:
        header = handle.readline().strip().split("\t")
        positions = {name.strip(): index for index, name in enumerate(header)}
        topic_pos = positions.get("topic_id", 0)
        source_pos = positions.get("source_id", 1)
        grade_pos = positions.get("grade", 2)
        for line in handle:
            row = line.rstrip("\n").split("\t")
            if len(row) <= max(topic_pos, source_pos, grade_pos):
                continue
            topic_id = row[topic_pos].strip()
            source_id = row[source_pos].strip()
            if not topic_id or not source_id:
                continue
            try:
                grade = float(row[grade_pos].strip())
            except ValueError:
                continue
            qrels.setdefault(topic_id, {})[source_id] = grade
    return qrels


def relevant_and_graded_for_topic(
    qrels_by_topic: dict[str, dict[str, float]],
    topic_id: str,
) -> tuple[list[str], dict[str, float]]:
    """返回 (正例 source_id 列表, 该课题完整 grade 映射)。

    - 正例 = grade > 0（与标注指南一致：0 = 不相关，1/2 = 相关/高度相关）；
    - 课题没有任何正例（3 个 N/A 课题）时返回空列表与空映射 —— 下游
      `recall_at_5` 会产出 None（未测量），绝不拿「没有正例」冒充 0 分。
    """
    mapping = qrels_by_topic.get(topic_id) or {}
    relevant = [source_id for source_id, grade in mapping.items() if grade > 0]
    return relevant, dict(mapping)
