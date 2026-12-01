"""锁定语料文献源：把用户确认的语料清单适配成工作流检索源（零外呼）。

## 为什么需要它

`manual_collect` 模式（2026-11-30 语料锁定计划）下，用户先手工收集一批文献、
上传/配对全文，再确认锁定。确认后检索节点**必须只用这批文献**：任何"补检索"
都会让证据池混入用户没确认过的内容，「锁定」也就名不副实。

## 与其它源的差异

| | 外部检索源 / 引用库 | 锁定语料源 |
| --- | --- | --- |
| 数据来源 | 外部 HTTP / 本地 DB | `task.config["corpus_items"]`（任务配置快照） |
| 数量 | 按 `max_results` 截断 | **不截断**（锁定清单=用户意图，截断等于静默丢文献） |
| 回退 | 失败时回退单源 | **绝不回退**（零外呼；没有可用条目就返回空列表） |

## 不编造

`LiteratureRecord` 冻结要求 `published_at` / `source_url` / `pdf_url` 必填。
语料条目允许只填题名，因此缺**年份**或缺 **URL+DOI** 的条目在这里跳过并记
warning，而不是补 `1970-01-01` 或假 URL —— 编造的题录一旦进入证据池，
引用可核验性就被污染了。
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime
from typing import Any

from pydantic import HttpUrl

from app.core.logging import get_logger
from app.tools.literature.models import LiteratureRecord, LiteratureSearch

logger = get_logger(__name__)

__all__ = ["LockedCorpusSource", "corpus_item_to_record", "infer_year_from_identifiers"]

#: 语料条目接受的年份范围（与 `CorpusItemIn` 契约一致；配置里的历史数据还要再挡一次）
_MIN_YEAR = 1900
_MAX_YEAR = 2100

#: DOI / URL 里常见的四位年份（如 `10.27390/d.cnki.gxbfc.2023.000046`）。
#: 只在条目本身没有 year 时兜底使用；取**最后一个** 19xx/20xx。
_YEAR_RE = re.compile(r"(?<!\d)((?:19|20)\d{2})(?!\d)")

#: 这些标识符里的四位数字不是出版年（arXiv 编号 `2005.11401` 表示 2020 年 5 月），
#: 命中时拒绝推断，避免把编号当成出版年（比缺年份更糟）。
_YEAR_UNSAFE_MARKERS = ("arxiv", "10.48550/")


def infer_year_from_identifiers(doi: str, url: str) -> int | None:
    """从 DOI / URL 等标识符里推断出版年（仅当条目缺 year 时使用）。

    生产案例：万方/知网题录的 year 字段为空，但 DOI 里带 `.2023.`，
    导致 6 条锁定语料只有 5 条进入检索池 —— 少一篇文献比「年份不完美」更严重，
    因此在能确定年份的标识符上兜底，并保持「不编造」：推断不出来仍然跳过。
    """
    for value in (doi, url):
        if not value:
            continue
        lowered = value.casefold()
        if any(marker in lowered for marker in _YEAR_UNSAFE_MARKERS):
            continue
        matches = _YEAR_RE.findall(value)
        if not matches:
            continue
        year = int(matches[-1])
        if _MIN_YEAR <= year <= _MAX_YEAR:
            return year
    return None


def _field(item: Any, name: str, default: Any = None) -> Any:
    """从 dict（任务配置 JSON）或对象（`CorpusItem`）里读字段。"""
    if isinstance(item, Mapping):
        return item.get(name, default)
    return getattr(item, name, default)


def corpus_item_to_record(item: Any) -> LiteratureRecord | None:
    """把一条语料条目转成 `LiteratureRecord`；缺关键字段时返回 None（不编造）。"""
    title = str(_field(item, "title") or "").strip()
    if not title:
        return None

    raw_year = _field(item, "year")
    year: int | None = None
    if isinstance(raw_year, int) and not isinstance(raw_year, bool):
        if _MIN_YEAR <= raw_year <= _MAX_YEAR:
            year = raw_year

    item_id = str(_field(item, "item_id") or "").strip()
    if not item_id:
        # 没有条目 ID 就无法稳定引用（且无法在确认清单里定位），直接跳过
        return None

    doi = str(_field(item, "doi") or "").strip()
    url = str(_field(item, "url") or "").strip()
    if year is None:
        # 缺年份但标识符里能确定年份 → 兜底；推断失败仍按设计跳过（不编造）
        year = infer_year_from_identifiers(doi, url)
        if year is not None:
            logger.info("locked_corpus_year_inferred", item_id=item_id, year=year)
    if year is None:
        return None

    if not url and doi:
        url = f"https://doi.org/{doi}"
    if not url:
        return None

    authors = _field(item, "authors") or []
    abstract = str(_field(item, "abstract") or "")

    try:
        return LiteratureRecord(
            source_id=item_id[:64],
            title=title[:500],
            authors=[str(author) for author in authors][:20],
            abstract=abstract[:4000],
            published_at=datetime(year, 1, 1, tzinfo=UTC),
            source_url=HttpUrl(url),
            pdf_url=HttpUrl(url),
            categories=[],
        )
    except Exception as exc:  # pragma: no cover - 防御性：字段形状异常时不拖垮整条检索
        logger.warning("locked_corpus_record_invalid", item_id=item_id, error=str(exc))
        return None


class LockedCorpusSource:
    """只返回用户锁定语料条目的检索源：零外呼、绝不回退。"""

    def __init__(self, items: Iterable[Any] | None) -> None:
        self._items = list(items or [])

    async def search(self, search: LiteratureSearch) -> list[LiteratureRecord]:
        """把语料条目转成检索结果。

        刻意**不**按 ``search.max_results`` 截断：规划期生成的 ``max_results``
        是给外部检索用的召回窗口，锁定清单是用户确认过的全集，少返回一篇就是
        静默丢文献。非法条目（缺年份/URL/DOI）跳过并给出 warning。
        """
        records: list[LiteratureRecord] = []
        skipped = 0
        for item in self._items:
            record = corpus_item_to_record(item)
            if record is None:
                skipped += 1
                continue
            records.append(record)
        if skipped:
            logger.warning(
                "locked_corpus_source_skipped_invalid",
                skipped=skipped,
                total=len(self._items),
            )
        logger.info(
            "locked_corpus_search",
            returned=len(records),
            requested=search.max_results,
            query=search.query[:120],
        )
        return records

    async def aclose(self) -> None:
        """外部源需要关闭连接；锁定语料源没有资源，保持接口一致。"""
        return None
