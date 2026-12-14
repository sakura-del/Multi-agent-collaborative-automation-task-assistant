"""声明式综述配图（Issue #106 Phase 2）。

核心原则：**绝不在后端执行 LLM 生成的任意 Python / matplotlib 代码**。
所有图都由确定性 JSON（``chart_data``）或合法 Mermaid 文本（``mermaid_code``）
描述，前端负责渲染与导出。三类图：

1. ``timeline``：研究演进时间轴 —— 纯确定性聚合 ``bibliography`` 的年份；
2. ``evidence_heatmap``：证据强度与空白热力图 —— 直连 ``evidence_matrix``；
3. ``taxonomy_mermaid``：方法分类树 —— 基于报告章节标题与其引用文献确定性
   生成合法 ``flowchart LR``（不调用 LLM）。

数据契约全部 ``ConfigDict(extra="forbid")``；空数据时返回带空态说明的合法结构，
前端可平滑降级。
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

#: 证据矩阵的强度桶顺序（与 `contracts.EvidenceStrengthBucket` 对齐）。
BUCKET_ORDER: tuple[str, ...] = ("strong", "weak_or_caveat", "conflicting", "gap")
BUCKET_LABELS: dict[str, str] = {
    "strong": "强证据",
    "weak_or_caveat": "弱证据/需限定",
    "conflicting": "存在冲突",
    "gap": "研究空白",
}

_SECTION_RE = re.compile(r"^##\s+(.+?)\s*$", re.MULTILINE)
_CITATION_RE = re.compile(r"\[([0-9][0-9,，\-–\s]*)\]")
_MAX_SECTIONS = 6
_MAX_LEAVES_PER_SECTION = 4
_MAX_LABEL = 48


class TaxonomyNode(BaseModel):
    """分类树节点（3 层以内：根 → 章节 → 代表性文献）。"""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=80)
    ref_ids: list[str] = Field(default_factory=list)
    children: list[TaxonomyNode] = Field(default_factory=list)


class SurveyDiagramItem(BaseModel):
    """单张综述配图：确定性 chart_data 或 Mermaid 源码二选一。"""

    model_config = ConfigDict(extra="forbid")

    diagram_id: str
    kind: Literal["timeline", "evidence_heatmap", "taxonomy_mermaid"]
    title: str
    mermaid_code: str | None = None
    chart_data: dict[str, Any] = Field(default_factory=dict)
    source_ref_ids: list[str] = Field(default_factory=list)


class SurveyDiagramsResponse(BaseModel):
    """任务级配图集合（固定三张，空数据时也返回空态结构）。"""

    model_config = ConfigDict(extra="forbid")

    task_id: str
    diagrams: list[SurveyDiagramItem] = Field(default_factory=list)


def build_survey_diagrams(
    *,
    task_id: str,
    review_report: Mapping[str, Any] | None,
    bibliography: Sequence[Mapping[str, Any]],
) -> SurveyDiagramsResponse:
    """构建三类综述配图（纯确定性，零 LLM 调用、零 DB 写入）。"""
    report = dict(review_report or {})
    timeline_data, timeline_refs = _timeline_spec(bibliography)
    heatmap_data, heatmap_refs = _heatmap_spec(report)
    mermaid_code, taxonomy_refs = _taxonomy_spec(report, bibliography)

    return SurveyDiagramsResponse(
        task_id=task_id,
        diagrams=[
            SurveyDiagramItem(
                diagram_id="timeline",
                kind="timeline",
                title="研究演进时间轴",
                chart_data=timeline_data,
                source_ref_ids=timeline_refs,
            ),
            SurveyDiagramItem(
                diagram_id="evidence-heatmap",
                kind="evidence_heatmap",
                title="证据强度与空白热力图",
                chart_data=heatmap_data,
                source_ref_ids=heatmap_refs,
            ),
            SurveyDiagramItem(
                diagram_id="taxonomy",
                kind="taxonomy_mermaid",
                title="方法分类树",
                mermaid_code=mermaid_code,
                chart_data={"available": bool(mermaid_code)},
                source_ref_ids=taxonomy_refs,
            ),
        ],
    )


# ===== 时间轴 =====


def _timeline_spec(
    bibliography: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], list[str]]:
    buckets: dict[int, list[dict[str, Any]]] = {}
    ref_ids: list[str] = []
    for position, entry in enumerate(bibliography, start=1):
        if not isinstance(entry, Mapping):
            continue
        year = _parse_year(entry.get("year", entry.get("issued_year")))
        if year is None:
            continue
        ref_id = _entry_ref_id(entry, position)
        label = _truncate(_entry_title(entry, position), _MAX_LABEL)
        buckets.setdefault(year, []).append({"label": label, "ref_id": ref_id, "year": year})
        ref_ids.append(ref_id)

    ordered_years = sorted(buckets)
    payload: dict[str, Any] = {
        "available": bool(ordered_years),
        "total": len(ref_ids),
        "min_year": ordered_years[0] if ordered_years else None,
        "max_year": ordered_years[-1] if ordered_years else None,
        "buckets": [
            {"year": year, "count": len(buckets[year]), "items": buckets[year]}
            for year in ordered_years
        ],
    }
    return payload, ref_ids


# ===== 证据矩阵热力图 =====


def _heatmap_spec(review_report: Mapping[str, Any]) -> tuple[dict[str, Any], list[str]]:
    matrix = review_report.get("evidence_matrix")
    if not isinstance(matrix, Mapping):
        return (
            {
                "available": False,
                "questions": [],
                "buckets": list(BUCKET_ORDER),
                "bucket_labels": dict(BUCKET_LABELS),
                "cells": [],
                "empty_hint": "任务报告尚未包含研究空白矩阵。",
            },
            [],
        )

    raw_questions = matrix.get("questions") or []
    questions = [str(question) for question in raw_questions if str(question).strip()][:12]
    raw_cells_value = matrix.get("cells")
    raw_cells: list[Any] = raw_cells_value if isinstance(raw_cells_value, list) else []

    by_key: dict[tuple[int, str], dict[str, Any]] = {}
    ref_indices: list[int] = []
    for cell in raw_cells:
        if not isinstance(cell, Mapping):
            continue
        raw_index = cell.get("question_index")
        if raw_index is None:
            continue
        try:
            question_index = int(raw_index)
        except (TypeError, ValueError):
            continue
        bucket = str(cell.get("bucket") or "")
        if bucket not in BUCKET_ORDER:
            continue
        claim_ids = [str(item) for item in cell.get("claim_ids") or []]
        cell_refs = [int(item) for item in cell.get("ref_indices") or [] if isinstance(item, int)]
        ref_indices.extend(cell_refs)
        by_key[(question_index, bucket)] = {
            "question_index": question_index,
            "bucket": bucket,
            "count": len(claim_ids),
            "claim_ids": claim_ids,
            "ref_indices": cell_refs,
            "summary": str(cell.get("summary") or "")[:200],
            "evidence_kind": str(cell.get("evidence_kind") or "none"),
        }

    cells: list[dict[str, Any]] = []
    for row, _question in enumerate(questions):
        for bucket in BUCKET_ORDER:
            found = by_key.get((row, bucket))
            cells.append(
                found
                if found is not None
                else {
                    "question_index": row,
                    "bucket": bucket,
                    "count": 0,
                    "claim_ids": [],
                    "ref_indices": [],
                    "summary": "",
                    "evidence_kind": "none",
                }
            )

    return (
        {
            "available": True,
            "questions": questions,
            "buckets": list(BUCKET_ORDER),
            "bucket_labels": dict(BUCKET_LABELS),
            "cells": cells,
            "ref_indices": sorted(set(ref_indices)),
        },
        [f"E{index}" for index in sorted(set(ref_indices))],
    )


# ===== 方法分类树（Mermaid） =====


def _taxonomy_spec(
    review_report: Mapping[str, Any],
    bibliography: Sequence[Mapping[str, Any]],
) -> tuple[str, list[str]]:
    markdown = str(review_report.get("final_markdown") or "")
    reference_map = _reference_label_map(bibliography)
    sections = [(match.group(1).strip(), match.end()) for match in _SECTION_RE.finditer(markdown)]
    sections = sections[:_MAX_SECTIONS]

    lines: list[str] = ["flowchart LR", '  ROOT["方法分类树"]']
    source_ref_ids: list[str] = []
    if not sections:
        lines.append('  ROOT --> EMPTY["报告暂无可分类章节"]')
        return "\n".join(lines), source_ref_ids

    for index, (section_title, start) in enumerate(sections):
        section_node = f"S{index}"
        lines.append(f'  ROOT --> {section_node}["{_mermaid_label(section_title)}"]')
        end = sections[index + 1][1] if index + 1 < len(sections) else len(markdown)
        cited = _citation_indices(markdown[start:end])
        leaves: list[tuple[str, str]] = []
        for number in cited:
            ref = reference_map.get(number)
            if ref is not None:
                leaves.append(ref)
        for leaf_index, (ref_id, label) in enumerate(leaves[:_MAX_LEAVES_PER_SECTION]):
            leaf_node = f"R{index}_{leaf_index}"
            lines.append(f'  {section_node} --> {leaf_node}["{_mermaid_label(label)}"]')
            lines.append(f'  {leaf_node} -.-> REF{leaf_index}["{_mermaid_label(ref_id)}"]')
            source_ref_ids.append(ref_id)

    return "\n".join(lines), source_ref_ids


def _reference_label_map(
    bibliography: Sequence[Mapping[str, Any]],
) -> dict[int, tuple[str, str]]:
    mapping: dict[int, tuple[str, str]] = {}
    for position, entry in enumerate(bibliography, start=1):
        if not isinstance(entry, Mapping):
            continue
        raw_index = entry.get("index", position)
        try:
            index = int(raw_index)
        except (TypeError, ValueError):
            index = position
        mapping[index] = (
            _entry_ref_id(entry, index),
            # 不在入口处截断：``_mermaid_label`` 会按 34 单位折成最多三行，
            # 超出才加省略号（Issue #189）。
            _entry_title(entry, index),
        )
    return mapping


def _citation_indices(text: str) -> list[int]:
    numbers: list[int] = []
    for match in _CITATION_RE.finditer(text):
        for part in match.group(1).split(","):
            cleaned = part.strip()
            range_match = re.fullmatch(r"(\d+)\s*[-–]\s*(\d+)", cleaned)
            if range_match:
                start, end = int(range_match.group(1)), int(range_match.group(2))
                if start <= end and end - start <= 50:
                    numbers.extend(range(start, end + 1))
                continue
            if cleaned.isdigit():
                numbers.append(int(cleaned))
    return list(dict.fromkeys(numbers))


# ===== 通用工具 =====


def _entry_ref_id(entry: Mapping[str, Any], fallback: int) -> str:
    for key in ("ref_id", "source_id", "doi", "url", "source_url"):
        value = entry.get(key)
        if value:
            return str(value)
    return f"ref-{fallback}"


def _entry_title(entry: Mapping[str, Any], fallback: int) -> str:
    title = str(entry.get("title") or "").strip()
    return title or f"文献 {fallback}"


def _truncate(text: str, limit: int) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1] + "…"


def _parse_year(value: Any) -> int | None:
    if isinstance(value, int):
        return value if 1800 <= value <= 2200 else None
    match = re.search(r"(1[89]\d{2}|20\d{2}|21\d{2})", str(value or ""))
    return int(match.group(1)) if match else None


def _label_units(text: str) -> int:
    """估算标签显示宽度：半角字符计 1，全角/CJK 字符计 2。"""
    return sum(2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1 for char in text)


def _wrap_mermaid_label(text: str, max_units: int = 34, max_lines: int = 2) -> str:
    """把长标签按词（英文）/ 字符（中文）折行，用 ``<br/>`` 连接。

    Mermaid 的 ``flowchart`` 节点标签支持 HTML 换行；折行后节点宽度可控，
    同时保留完整标题（不再 48 字硬截断）。超过 ``max_lines`` 时末行以省略号收尾。
    """
    lines: list[str] = []
    current = ""
    current_units = 0

    def flush() -> None:
        nonlocal current, current_units
        if current:
            lines.append(current)
            current = ""
            current_units = 0

    for token in text.split(" "):
        token_units = _label_units(token)
        space = 1 if current else 0
        if current_units + space + token_units <= max_units:
            current = f"{current} {token}" if current else token
            current_units += space + token_units
            continue
        flush()
        if token_units <= max_units:
            current = token
            current_units = token_units
            continue
        # 单个词本身超宽（如无空格的中文长句）：按字符硬折。
        chunk = ""
        chunk_units = 0
        for char in token:
            char_units = _label_units(char)
            if chunk_units + char_units > max_units:
                lines.append(chunk)
                chunk = ""
                chunk_units = 0
            chunk += char
            chunk_units += char_units
        current = chunk
        current_units = chunk_units
    flush()
    if len(lines) <= max_lines:
        return "<br/>".join(lines)
    kept = lines[:max_lines]
    kept[-1] = kept[-1].rstrip() + "…"
    return "<br/>".join(kept)


def _mermaid_label(text: str) -> str:
    """把任意文本变成合法的 Mermaid 双引号标签（长文本折行，避免硬截断）。

    分类树节点最多折成三行（约 102 个半角单位）：mermaid 还会按节点宽度再自动换行，
    三行足够容纳绝大多数论文标题，超出才以省略号收尾。
    """
    cleaned = re.sub(r"\s+", " ", str(text)).strip() or "未命名"
    cleaned = cleaned.replace('"', "#quot;")
    cleaned = cleaned.replace("\n", " ")
    return _wrap_mermaid_label(cleaned, max_lines=3)
