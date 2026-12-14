"""声明式综述配图（Issue #106 Phase 2）单元测试。

覆盖方案 §4.1 门禁：
- ``timeline`` 与 ``evidence_heatmap`` 零 LLM 调用、空数据平滑降级；
- ``taxonomy_mermaid`` 节点标签含括号/冒号/引号时正确转义，产出合法 Mermaid 语法；
- 输出确定、契约 ``extra="forbid"``。
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.tools.literature.diagram_builder import (
    BUCKET_ORDER,
    SurveyDiagramItem,
    SurveyDiagramsResponse,
    build_survey_diagrams,
)

BIBLIOGRAPHY = [
    {
        "index": 1,
        "title": "多智能体协作综述",
        "authors": ["张三"],
        "year": 2020,
        "source_id": "ref-mas",
    },
    {
        "index": 2,
        "title": "检索增强生成研究",
        "authors": ["李四"],
        "year": 2023,
        "source_url": "https://doi.org/10.1/rag",
    },
    {
        "index": 3,
        "title": "引用核验方法研究",
        "authors": ["王五"],
        "year": 2024,
        "doi": "10.1/claim",
    },
]

EVIDENCE_MATRIX = {
    "questions": ["证据质量", "成本开销"],
    "cells": [
        {
            "question_index": 0,
            "bucket": "strong",
            "claim_ids": ["c1", "c2"],
            "ref_indices": [0, 1],
            "evidence_kind": "full_text",
            "summary": "强证据",
            "suggested_query": "",
        },
        {
            "question_index": 1,
            "bucket": "gap",
            "claim_ids": [],
            "ref_indices": [],
            "evidence_kind": "none",
            "summary": "研究空白",
            "suggested_query": "补充成本数据",
        },
    ],
}

REPORT = {
    "final_markdown": (
        "## 引言\n\n多智能体协作[1][2]已广泛研究。\n\n" "## 方法（分类）\n\n检索增强方法[3]。"
    ),
    "evidence_matrix": EVIDENCE_MATRIX,
}


def test_returns_three_diagram_kinds() -> None:
    response = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    )

    assert isinstance(response, SurveyDiagramsResponse)
    assert response.task_id == "task-1"
    assert [diagram.kind for diagram in response.diagrams] == [
        "timeline",
        "evidence_heatmap",
        "taxonomy_mermaid",
    ]
    assert all(isinstance(diagram, SurveyDiagramItem) for diagram in response.diagrams)


def test_timeline_groups_and_orders_by_year() -> None:
    response = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    )
    timeline = response.diagrams[0]

    data = timeline.chart_data
    assert data["available"] is True
    assert [bucket["year"] for bucket in data["buckets"]] == [2020, 2023, 2024]
    assert data["total"] == 3
    assert data["min_year"] == 2020
    assert data["max_year"] == 2024
    assert timeline.source_ref_ids == ["ref-mas", "https://doi.org/10.1/rag", "10.1/claim"]


def test_timeline_skips_entries_without_year() -> None:
    bibliography = [{"title": "无年份的预印本"}]
    bibliography.extend(BIBLIOGRAPHY)

    response = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=bibliography
    )
    timeline = response.diagrams[0]

    assert timeline.chart_data["total"] == 3
    assert "无年份的预印本" not in str(timeline.chart_data)


def test_timeline_empty_data_degrades() -> None:
    response = build_survey_diagrams(task_id="task-1", review_report=None, bibliography=[])
    timeline = response.diagrams[0]

    assert timeline.chart_data == {
        "available": False,
        "total": 0,
        "min_year": None,
        "max_year": None,
        "buckets": [],
    }
    assert timeline.source_ref_ids == []


def test_heatmap_builds_full_grid() -> None:
    response = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    )
    heatmap = response.diagrams[1]

    data = heatmap.chart_data
    assert data["available"] is True
    assert data["questions"] == ["证据质量", "成本开销"]
    assert data["buckets"] == list(BUCKET_ORDER)
    assert len(data["cells"]) == 2 * len(BUCKET_ORDER)

    strong = next(
        cell for cell in data["cells"] if cell["question_index"] == 0 and cell["bucket"] == "strong"
    )
    assert strong["count"] == 2
    assert strong["claim_ids"] == ["c1", "c2"]
    assert strong["evidence_kind"] == "full_text"

    missing = next(
        cell for cell in data["cells"] if cell["question_index"] == 1 and cell["bucket"] == "strong"
    )
    assert missing["count"] == 0
    assert data["ref_indices"] == [0, 1]
    assert heatmap.source_ref_ids == ["E0", "E1"]


def test_heatmap_without_matrix_degrades() -> None:
    response = build_survey_diagrams(
        task_id="task-1",
        review_report={"final_markdown": "# 正文"},
        bibliography=[],
    )
    heatmap = response.diagrams[1]

    assert heatmap.chart_data["available"] is False
    assert heatmap.chart_data["cells"] == []
    assert "empty_hint" in heatmap.chart_data


def test_taxonomy_mermaid_structure_and_labels() -> None:
    response = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    )
    taxonomy = response.diagrams[2]
    code = taxonomy.mermaid_code or ""

    assert code.startswith("flowchart LR")
    assert 'ROOT["方法分类树"]' in code
    assert 'S0["引言"]' in code
    assert 'S1["方法（分类）"]' in code
    assert 'R0_0["多智能体协作综述"]' in code
    assert 'REF0["ref-mas"]' in code
    assert taxonomy.chart_data["available"] is True
    assert set(taxonomy.source_ref_ids) <= {
        "ref-mas",
        "https://doi.org/10.1/rag",
        "10.1/claim",
    }
    # 每个标签都在成对双引号内，避免 Mermaid 语法错误
    assert code.count('"') % 2 == 0


def test_taxonomy_escapes_quotes() -> None:
    report = {"final_markdown": '## 章节"引号"\n\n[1]'}
    response = build_survey_diagrams(
        task_id="task-1", review_report=report, bibliography=BIBLIOGRAPHY
    )
    code = response.diagrams[2].mermaid_code or ""

    assert "#quot;" in code
    assert '章节"引号' not in code


def test_taxonomy_long_titles_wrap_instead_of_hard_truncating() -> None:
    """Issue #189：长文献标题折行展示，不再截断成「Retrieval Augmen…」。"""
    bibliography = [
        {
            "index": 1,
            "title": "Ragas: Automated Evaluation of Retrieval Augmented Generation",
            "authors": ["Es"],
            "year": 2023,
            "source_id": "ref-ragas",
        }
    ]
    report = {"final_markdown": "## 评估框架\n\nRAGAS 提出无参考指标[1]。"}

    response = build_survey_diagrams(
        task_id="task-1", review_report=report, bibliography=bibliography
    )
    code = response.diagrams[2].mermaid_code or ""

    assert 'R0_0["Ragas: Automated Evaluation of<br/>Retrieval Augmented Generation"]' in code
    assert "Retrieval Augmen…" not in code
    # 折行后的标签仍在成对双引号内，Mermaid 语法合法
    assert code.count('"') % 2 == 0


def test_taxonomy_label_keeps_three_lines_before_truncating() -> None:
    """Issue #189：80 字符级标题应完整折成三行，不出现省略号。"""
    bibliography = [
        {
            "index": 1,
            "title": (
                "MultiHop-RAG: Benchmarking Retrieval-Augmented Generation " "for Multi-Hop Queries"
            ),
            "authors": ["Tang"],
            "year": 2024,
            "source_id": "ref-multihop",
        }
    ]
    report = {"final_markdown": "## 评估框架\n\n多跳检索评测[1]。"}

    response = build_survey_diagrams(
        task_id="task-1", review_report=report, bibliography=bibliography
    )
    code = response.diagrams[2].mermaid_code or ""

    assert "…" not in code
    assert "MultiHop-RAG: Benchmarking" in code
    assert "Multi-Hop Queries" in code


def test_taxonomy_without_sections_degrades() -> None:
    response = build_survey_diagrams(
        task_id="task-1",
        review_report={"final_markdown": "没有二级标题的正文。"},
        bibliography=BIBLIOGRAPHY,
    )
    taxonomy = response.diagrams[2]

    assert "报告暂无可分类章节" in (taxonomy.mermaid_code or "")


def test_output_is_deterministic() -> None:
    first = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    ).model_dump()
    second = build_survey_diagrams(
        task_id="task-1", review_report=REPORT, bibliography=BIBLIOGRAPHY
    ).model_dump()

    assert first == second


def test_contract_rejects_extra_fields() -> None:
    with pytest.raises(ValidationError):
        SurveyDiagramItem(  # type: ignore[call-arg]
            diagram_id="x",
            kind="timeline",
            title="t",
            unexpected="nope",
        )
